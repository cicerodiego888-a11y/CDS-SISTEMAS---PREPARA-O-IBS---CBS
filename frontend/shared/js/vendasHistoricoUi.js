/**
 * Histórico de Vendas — mostra o recorte fiscal do fluxo da venda quando F12 está ativo.
 */

function escapeHtmlHistoricoVenda(text) {
    if (text === undefined || text === null) return '';
    return String(text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

const CDS_TEF65_VENDA_ALVO = 102;
const CDS_TEF65_TEF_ALVO = 18;
const CDS_TEF65_FRASE_CONFIRMACAO =
    'CONFIRMO RECONCILIACAO TEF65 TEF18 VENDA102 CREDITO';

function historicoVendaModoFiscalAtivo(venda) {
    if (venda && typeof venda.modo_fiscal_ativo === 'boolean') {
        return venda.modo_fiscal_ativo;
    }
    if (typeof modoFiscalAtivoSistema === 'function') {
        return modoFiscalAtivoSistema() === true;
    }
    return typeof localStorage !== 'undefined'
        && localStorage.getItem('pdv_modo_fiscal_ativo') === '1';
}

function itemPossuiParteFiscalHistorico(item) {
    return Number(item?.quantidade_fiscal ?? 0) > 0 || Number(item?.valor_fiscal ?? 0) > 0;
}

function filtrarItensHistoricoVenda(venda) {
    const itens = Array.isArray(venda?.itens) ? venda.itens : [];
    if (!historicoVendaModoFiscalAtivo(venda)) return itens;
    return itens.filter(itemPossuiParteFiscalHistorico).map((item) => {
        const fiscal = { ...item };
        if (item.quantidade_fiscal != null) fiscal.quantidade = Number(item.quantidade_fiscal || 0);
        if (item.valor_fiscal != null) fiscal.subtotal = Number(item.valor_fiscal || 0);
        delete fiscal.quantidade_nao_fiscal;
        delete fiscal.valor_nao_fiscal;
        return fiscal;
    });
}

function obterTotalExibicaoHistoricoVenda(venda) {
    if (historicoVendaModoFiscalAtivo(venda)) {
        return Number(venda?.valor_fiscal ?? venda?.total ?? 0);
    }
    return Number(venda?.total || 0);
}

function rotuloTipoRecebimentoHistorico(tipo) {
    const t = String(tipo || '').toLowerCase().trim();
    if (t === 'a' || t === 'fiscal' || t === 'recebimento_a') return 'Recebimento A';
    if (t === 'b' || t === 'nao_fiscal' || t === 'recebimento_b') return 'Recebimento B';
    return '';
}

function rotuloFormaPagamentoHistoricoFallback(value) {
    const mapa = {
        dinheiro: 'Dinheiro',
        pix: 'PIX',
        cartao_credito: 'Cartão crédito',
        cartao_debito: 'Cartão débito',
        boleto: 'Boleto',
        transferencia: 'Transferência',
        cheque: 'Cheque',
        credito: 'Crédito',
        prazo: 'A prazo',
        misto: 'Misto'
    };
    const chave = String(value || '').toLowerCase().trim();
    return mapa[chave] || (value ? String(value) : '-');
}

function formatarMoedaPagamentoHistorico(n) {
    if (typeof formatCurrency === 'function') return formatCurrency(n);
    const num = Number(n || 0);
    return 'R$ ' + num.toFixed(2).replace('.', ',');
}

function textoLinhaPagamentoHistorico(p, rotuloForma, fmt) {
    const forma = escapeHtmlHistoricoVenda(rotuloForma(p.forma_pagamento));
    const tipo = p.rotulo_recebimento
        || rotuloTipoRecebimentoHistorico(p.grupo_recebimento || p.tipo_recebimento);
    const valor = fmt(p.valor);
    if (tipo) return `${forma} (${escapeHtmlHistoricoVenda(tipo)}): ${valor}`;
    return `${forma}: ${valor}`;
}

function montarHtmlPagamentosHistoricoVenda(venda) {
    const modoFiscalAtivo = historicoVendaModoFiscalAtivo(venda);
    const pagamentos = Array.isArray(venda?.pagamentos) ? venda.pagamentos : [];
    const pags = pagamentos.filter((pagamento) => {
        const status = String(pagamento.status || 'aprovado').toLowerCase().trim();
        if (['cancelado', 'cancelada', 'estornado', 'estornada'].includes(status)) return false;
        if (!modoFiscalAtivo) return true;
        const grupo = String(pagamento.grupo_recebimento || pagamento.tipo_recebimento || '').toLowerCase().trim();
        return ['a', 'fiscal', 'recebimento_a'].includes(grupo);
    });
    const fmt = formatarMoedaPagamentoHistorico;
    const rotuloForma = typeof rotuloFormaPagamento === 'function'
        ? rotuloFormaPagamento
        : rotuloFormaPagamentoHistoricoFallback;
    if (!pags.length) {
        const forma = escapeHtmlHistoricoVenda(rotuloForma(venda && venda.forma_pagamento));
        if (venda && venda.total != null && venda.total !== '') {
            return `<div class="venda-pagamentos-exibicao">${forma}: ${fmt(obterTotalExibicaoHistoricoVenda(venda))}</div>`;
        }
        return `<div class="venda-pagamentos-exibicao">${forma}</div>`;
    }
    const ordemTipo = function (p) {
        const t = String(p.grupo_recebimento || p.tipo_recebimento || p.rotulo_recebimento || '').toLowerCase().trim();
        if (t === 'a' || t === 'fiscal' || t.indexOf('recebimento a') >= 0) return 0;
        if (t === 'b' || t === 'nao_fiscal' || t.indexOf('recebimento b') >= 0) return 1;
        return 2;
    };
    const ordenados = pags.slice().sort(function (a, b) {
        return ordemTipo(a) - ordemTipo(b);
    });
    const linhas = ordenados.map((p) => (
        `<div class="venda-pagamento-linha">${textoLinhaPagamentoHistorico(p, rotuloForma, fmt)}</div>`
    )).join('');
    const total = pags.reduce((soma, pagamento) => soma + Number(pagamento.valor || 0), 0);
    const avisoCancelada = vendaHistoricoCancelada(venda)
        ? '<div class="text-warning">venda cancelada</div>'
        : '';
    return `<div class="venda-pagamentos-exibicao" id="${venda && venda.id != null ? `vendaPagamentosExibicao${venda.id}` : ''}">${avisoCancelada}${linhas}<div class="small text-muted">Total de recebimentos ativos: ${fmt(total)}</div></div>`;
}

function vendaHistoricoCancelada(venda) {
    return String(venda?.status || '').toLowerCase() === 'cancelada'
        || Number(venda?.cancelada || 0) === 1;
}

function vendaHistoricoEstornada(venda) {
    return Number(venda?.estornada) === 1 || venda?.estornada === true;
}

function montarBadgeEstornoHistorico(venda) {
    if (!vendaHistoricoEstornada(venda)) return '';
    return ' <span class="badge bg-warning text-dark" title="O pagamento desta venda foi estornado na maquineta">Estornada</span>';
}

function montarHtmlTotalHistoricoVenda(venda, total = obterTotalExibicaoHistoricoVenda(venda)) {
    if (vendaHistoricoCancelada(venda)) {
        return '<span class="text-muted">Cancelada — não realizada</span>';
    }
    return formatarMoedaPagamentoHistorico(total);
}

function montarHtmlDevolucoesHistoricoVenda(venda, itens = []) {
    const devolucoes = Array.isArray(venda?.devolucoes) ? venda.devolucoes : [];
    const modoFiscalAtivo = historicoVendaModoFiscalAtivo(venda);
    const devolucoesExibidas = devolucoes
        .filter((d) => !modoFiscalAtivo || Number(d.quantidade_fiscal || 0) > 0)
        .map((d) => {
            const quantidade = modoFiscalAtivo
                ? Number(d.quantidade_fiscal || 0)
                : Number(d.quantidade || 0);
            const valor = modoFiscalAtivo
                ? Number(d.valor_devolvido ?? (Number(d.valor_unitario || 0) * quantidade))
                : Number(d.valor_total ?? d.valor_devolvido ?? 0);
            return { quantidade, valor };
        });
    if (!devolucoesExibidas.length) return '';
    const linhas = devolucoesExibidas.map(({ quantidade, valor }) => (
        `<li>${quantidade} item(ns) — ${formatarMoedaPagamentoHistorico(valor)}</li>`
    ));
    const totalDevolvido = devolucoesExibidas.reduce((soma, devolucao) => soma + devolucao.valor, 0);
    const quantidadeOriginal = (itens || []).reduce((soma, item) => soma + Number(item.quantidade || 0), 0);
    const unidade = (itens || []).find((item) => item.unidade)?.unidade || 'UN';
    return `<div class="venda-devolucoes-historico"><strong>Devoluções</strong><div>Quantidade original: ${quantidadeOriginal} ${escapeHtmlHistoricoVenda(unidade)}</div><ul>${linhas.join('')}</ul><div class="small text-muted">Total devolvido: ${formatarMoedaPagamentoHistorico(totalDevolvido)}</div></div>`;
}

function exibirCupomNaoFiscalHistorico(venda) {
    return typeof vendaPossuiCupomNaoFiscal === 'function' && vendaPossuiCupomNaoFiscal(venda);
}

function moduloFiscalDisponivelHistorico() {
    if (typeof fiscalHabilitado === 'function') return fiscalHabilitado();
    if (typeof implantacaoPermiteFiscal === 'function') return implantacaoPermiteFiscal();
    return false;
}

function situacaoNfceHistorico(venda) {
    const canonica = String(venda?.nfce_situacao_fiscal || '').trim().toUpperCase();
    if (canonica) return canonica;

    if (!venda?.nfce_id && !venda?.nfce_numero && !venda?.nfce_status) return 'SEM_DOCUMENTO';
    return 'DESCONHECIDA';
}

function montarBadgeNfceHistorico(venda) {
    const situacao = situacaoNfceHistorico(venda);
    const badges = {
        AUTORIZADA: ['bg-success', 'NFC-e', 'NFC-e autorizada'],
        REJEITADA: ['bg-danger', 'NFC-e rejeitada', 'Tentativa de NFC-e rejeitada'],
        CANCELADA: ['bg-secondary', 'NFC-e cancelada', 'NFC-e autorizada e posteriormente cancelada'],
        DUPLICIDADE_PENDENTE: ['bg-warning text-dark', 'NFC-e — verificar', 'Duplicidade fiscal: consulta/recuperação necessária'],
        PENDENTE: ['bg-info text-dark', 'NFC-e pendente', 'NFC-e sem resultado fiscal definitivo'],
        ERRO: ['bg-danger', 'NFC-e com erro', 'Tentativa de NFC-e com erro'],
        DESCONHECIDA: ['bg-secondary', 'NFC-e — desconhecida', 'Situação fiscal não reconhecida']
    };
    const badge = badges[situacao];
    if (!badge) return '';
    return ` <span class="badge ${badge[0]}" title="${escapeHtmlHistoricoVenda(badge[2])}">${escapeHtmlHistoricoVenda(badge[1])}</span>`;
}

function vendaHistoricoTemCupomFiscal(venda) {
    if (!moduloFiscalDisponivelHistorico()) return false;
    if (!venda) return false;
    return situacaoNfceHistorico(venda) === 'AUTORIZADA';
}

function vendaHistoricoTemNfe(venda) {
    if (!moduloFiscalDisponivelHistorico()) return false;
    if (!venda) return false;
    if (venda.nfe_id || venda.nfe_numero || venda.nfe_chave) return true;
    const st = String(venda.nfe_status || '').toLowerCase();
    return st === 'autorizada' || st === 'autorizado';
}

function vendaHistoricoTemCupomNaoFiscal(venda) {
    if (!venda) return false;
    if (typeof vendaPossuiCupomNaoFiscal === 'function') {
        return vendaPossuiCupomNaoFiscal(venda);
    }
    if (Number(venda.valor_nao_fiscal || 0) > 0) return true;
    if (typeof vendaPossuiNfceAutorizada === 'function' && vendaPossuiNfceAutorizada(venda)) {
        return false;
    }
    return Number(venda.valor_fiscal || 0) === 0 && Number(venda.total || 0) > 0;
}

function montarHtmlNfeVinculadaHistorico(venda) {
    if (!vendaHistoricoTemNfe(venda)) return '';
    const num = venda.nfe_numero ? ` nº <strong>${escapeHtmlHistoricoVenda(String(venda.nfe_numero))}</strong>` : '';
    const chave = venda.nfe_chave
        ? `<div class="small text-muted mt-1">Chave: ${escapeHtmlHistoricoVenda(venda.nfe_chave)}</div>`
        : '';
    const proto = venda.nfe_protocolo
        ? `<div class="small text-muted">Protocolo: ${escapeHtmlHistoricoVenda(venda.nfe_protocolo)}</div>`
        : '';
    const id = Number(venda.id);
    return `
        <div class="alert alert-info py-2 mb-3">
            <div class="d-flex flex-wrap align-items-center justify-content-between gap-2">
                <div>
                    <i class="fas fa-file-invoice"></i>
                    <strong>NF-e vinculada</strong> (parcela fiscal)${num}
                    ${chave}${proto}
                    <div class="small mt-1">A venda abaixo permanece com a operação comercial completa.</div>
                </div>
                <button type="button" class="btn btn-sm btn-outline-primary" onclick="abrirDanfeNfeHistorico(${id})">
                    <i class="fas fa-external-link-alt"></i> Abrir DANFE NF-e
                </button>
            </div>
        </div>`;
}

function baixarTextoXmlNfce(nomeArquivo, conteudo) {
    const blob = new Blob([conteudo || ''], { type: 'application/xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = nomeArquivo;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function copiarTextoXmlNfce(texto) {
    const valor = String(texto || '');
    if (!valor.trim()) {
        if (typeof showNotification === 'function') showNotification('XML vazio.', 'warning');
        return;
    }
    try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(valor);
        } else {
            const ta = document.createElement('textarea');
            ta.value = valor;
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            ta.remove();
        }
        if (typeof showNotification === 'function') showNotification('XML copiado.', 'success');
    } catch (_) {
        if (typeof showNotification === 'function') {
            showNotification('Não foi possível copiar o XML.', 'danger');
        }
    }
}

function visualizarXmlNfce(nfceId) {
    const id = Number(nfceId);
    if (!id) {
        if (typeof showNotification === 'function') {
            showNotification('NFC-e não disponível para visualizar o XML.', 'warning');
        }
        return;
    }
    const base = typeof API_URL !== 'undefined' ? API_URL : '/api';
    const ajax = typeof $ !== 'undefined' && $.ajax
        ? $.ajax.bind($)
        : null;
    if (!ajax) {
        window.open(`${base}/fiscal/notas/${id}`, '_blank', 'noopener');
        return;
    }
    ajax({
        url: `${base}/fiscal/notas/${id}`,
        method: 'GET',
        success(nota) {
            const xmlEnviado = String(nota.xml_enviado || '');
            const xmlRetorno = String(nota.xml_retorno || '');
            const xmlAutorizado = String(nota.xml_autorizado || '');
            if (!xmlEnviado && !xmlRetorno && !xmlAutorizado) {
                if (typeof showNotification === 'function') {
                    showNotification('XML não disponível para esta NFC-e.', 'warning');
                }
                return;
            }
            const chave = String(nota.chave_acesso || nota.id || id);
            const titulo = `XML NFC-e #${nota.id || id}${nota.status ? ` · ${nota.status}` : ''}`;
            const modalHtml = `
                <div class="modal fade" id="modalVisualizarXmlNfce" tabindex="-1">
                    <div class="modal-dialog modal-xl modal-dialog-scrollable">
                        <div class="modal-content">
                            <div class="modal-header">
                                <h5 class="modal-title">${escapeHtmlHistoricoVenda(titulo)}</h5>
                                <button type="button" class="btn-close" data-bs-dismiss="modal"></button>
                            </div>
                            <div class="modal-body">
                                <div class="mb-2 small text-muted">
                                    Chave: ${escapeHtmlHistoricoVenda(nota.chave_acesso || '-')}
                                </div>
                                <h6 class="d-flex align-items-center justify-content-between gap-2">
                                    <span>XML enviado</span>
                                    <span>
                                        <button type="button" class="btn btn-sm btn-outline-secondary" id="btnCopiarXmlNfceEnviado">Copiar</button>
                                        <button type="button" class="btn btn-sm btn-outline-primary" id="btnBaixarXmlNfceEnviado">Baixar</button>
                                    </span>
                                </h6>
                                <textarea class="form-control font-monospace mb-3" rows="12" readonly id="txtXmlNfceEnviado">${escapeHtmlHistoricoVenda(xmlEnviado)}</textarea>
                                <h6 class="d-flex align-items-center justify-content-between gap-2">
                                    <span>XML de retorno (SEFAZ)</span>
                                    <span>
                                        <button type="button" class="btn btn-sm btn-outline-secondary" id="btnCopiarXmlNfceRetorno">Copiar</button>
                                        <button type="button" class="btn btn-sm btn-outline-primary" id="btnBaixarXmlNfceRetorno">Baixar</button>
                                    </span>
                                </h6>
                                <textarea class="form-control font-monospace" rows="10" readonly id="txtXmlNfceRetorno">${escapeHtmlHistoricoVenda(xmlRetorno)}</textarea>
                                ${xmlAutorizado ? `
                                <hr>
                                <h6 class="d-flex align-items-center justify-content-between gap-2">
                                    <span>XML autorizado processado (nfeProc)</span>
                                    <span>
                                        <button type="button" class="btn btn-sm btn-outline-secondary" id="btnCopiarXmlNfceAutorizado">Copiar</button>
                                        <button type="button" class="btn btn-sm btn-outline-primary" id="btnBaixarXmlNfceAutorizado">Baixar</button>
                                    </span>
                                </h6>
                                <textarea class="form-control font-monospace" rows="12" readonly id="txtXmlNfceAutorizado">${escapeHtmlHistoricoVenda(xmlAutorizado)}</textarea>
                                ` : `
                                <div class="alert alert-warning small mt-3 mb-0">
                                    XML autorizado processado indisponível: a evidência SEFAZ não pôde ser validada.
                                </div>
                                `}
                            </div>
                        </div>
                    </div>
                </div>`;
            const host = document.getElementById('modal-container')
                || document.getElementById('pdv-modal-container');
            if (host && typeof $ !== 'undefined') {
                $(host).html(modalHtml);
            } else {
                document.body.insertAdjacentHTML('beforeend', modalHtml);
            }
            const bind = (btnId, fn) => {
                const el = document.getElementById(btnId);
                if (el) el.addEventListener('click', fn);
            };
            bind('btnCopiarXmlNfceEnviado', () => copiarTextoXmlNfce(xmlEnviado));
            bind('btnBaixarXmlNfceEnviado', () => baixarTextoXmlNfce(`NFCe-${chave}-enviado.xml`, xmlEnviado));
            bind('btnCopiarXmlNfceRetorno', () => copiarTextoXmlNfce(xmlRetorno));
            bind('btnBaixarXmlNfceRetorno', () => baixarTextoXmlNfce(`NFCe-${chave}-retorno.xml`, xmlRetorno));
            bind('btnCopiarXmlNfceAutorizado', () => copiarTextoXmlNfce(xmlAutorizado));
            bind('btnBaixarXmlNfceAutorizado', () => baixarTextoXmlNfce(`NFCe-${chave}-autorizada.xml`, xmlAutorizado));
            const modalEl = document.getElementById('modalVisualizarXmlNfce');
            if (modalEl && window.bootstrap && bootstrap.Modal) {
                bootstrap.Modal.getOrCreateInstance(modalEl).show();
            } else if (typeof $ !== 'undefined') {
                $('#modalVisualizarXmlNfce').modal('show');
            }
        },
        error(xhr) {
            const msg = (xhr && xhr.responseJSON && xhr.responseJSON.error)
                || 'Erro ao buscar XML da NFC-e.';
            if (typeof showNotification === 'function') showNotification(msg, 'danger');
        }
    });
}

function abrirDanfeNfeHistorico(vendaId) {
    if (!moduloFiscalDisponivelHistorico()) {
        if (typeof showNotification === 'function') {
            showNotification('Módulo não contratado.', 'warning');
        }
        return;
    }
    const base = (typeof API_URL !== 'undefined' ? API_URL : '/api');
    window.open(`${base}/faturamento/vendas/${vendaId}/danfe`, '_blank', 'noopener');
}

function montarHtmlAcoesHistoricoVenda(venda, opcoes = {}) {
    const incluirDevolucao = opcoes.incluirDevolucao !== false;
    const id = Number(venda.id);
    const dropdownId = `acoesVenda${id}`;
    const cancelada = String(venda.status || '').toLowerCase() === 'cancelada'
        || Number(venda.cancelada || 0) === 1;

    const temFiscal = vendaHistoricoTemCupomFiscal(venda);
    const temNaoFiscal = vendaHistoricoTemCupomNaoFiscal(venda);
    const temNfe = vendaHistoricoTemNfe(venda);
    const nfceNumero = venda.nfce_numero ? ` #${venda.nfce_numero}` : '';
    const tipoCupom = temFiscal ? 'fiscal' : (temNaoFiscal ? 'nao_fiscal' : null);

    const blocoImpressao = tipoCupom ? `
        <li><hr class="dropdown-divider my-1"></li>
        <li>
            <button
                type="button"
                class="dropdown-item py-2"
                onclick="${tipoCupom === 'fiscal' ? `reimprimirCupomFiscalHistorico(${id})` : `reimprimirCupomNaoFiscalHistorico(${id})`}"
            >
                <i class="${tipoCupom === 'fiscal' ? 'fas fa-print' : 'fas fa-receipt'} fa-fw me-2 text-muted"></i>
                ${tipoCupom === 'fiscal'
                    ? `Reimprimir cupom fiscal${escapeHtmlHistoricoVenda(nfceNumero)}`
                    : 'Reimprimir cupom não fiscal'}
            </button>
        </li>
    ` : '';

    const blocoNfe = temNfe ? `
        <li><hr class="dropdown-divider my-1"></li>
        <li>
            <button type="button" class="dropdown-item py-2" onclick="abrirDanfeNfeHistorico(${id})">
                <i class="fas fa-file-invoice fa-fw me-2 text-muted"></i>Abrir DANFE NF-e
            </button>
        </li>
    ` : '';

    const blocoOperacional = !cancelada ? `
        <li><hr class="dropdown-divider my-1"></li>
        ${incluirDevolucao ? `
        <li>
            <button type="button" class="dropdown-item py-2" onclick="abrirDevolucaoVenda(${id})">
                <i class="fas fa-undo fa-fw me-2 text-muted"></i>Devolução parcial
            </button>
        </li>` : ''}
        <li>
            <button type="button" class="dropdown-item py-2 text-danger" onclick="cancelarVendaNaoFiscal(${id})">
                <i class="fas fa-times fa-fw me-2"></i>Cancelar venda
            </button>
        </li>
    ` : '';

    return `
        <div class="historico-venda-acoes">
            <button
                type="button"
                class="btn btn-sm btn-outline-primary"
                onclick="viewVenda(${id})"
                title="Ver detalhes"
            >
                <i class="fas fa-eye"></i>
            </button>
            <div class="dropdown d-inline-block">
                <button
                    type="button"
                    class="btn btn-sm btn-outline-secondary historico-venda-acoes-menu"
                    id="${dropdownId}"
                    data-bs-toggle="dropdown"
                    data-bs-boundary="viewport"
                    aria-expanded="false"
                    title="Mais ações"
                >
                    <i class="fas fa-ellipsis-v"></i>
                </button>
                <ul class="dropdown-menu dropdown-menu-end historico-venda-acoes-dropdown shadow-sm" aria-labelledby="${dropdownId}">
                    <li>
                        <button type="button" class="dropdown-item py-2" onclick="viewVenda(${id})">
                            <i class="fas fa-eye fa-fw me-2 text-muted"></i>Ver detalhes
                        </button>
                    </li>
                    <li>
                        <button type="button" class="dropdown-item py-2" onclick="verResumoVendaFiscalTEF(${id})">
                            <i class="fas fa-file-alt fa-fw me-2 text-muted"></i>Resumo NFC-e / TEF
                        </button>
                    </li>
                    ${id === CDS_TEF65_VENDA_ALVO
                        && Number(venda.tef_transacao_id) === CDS_TEF65_TEF_ALVO ? `
                    <li><hr class="dropdown-divider my-1"></li>
                    <li>
                        <button type="button" class="dropdown-item py-2 text-warning"
                            onclick="event.preventDefault();event.stopPropagation();abrirReconciliacaoTef65Historico()">
                            <i class="fas fa-clipboard-check fa-fw me-2"></i>
                            Reconciliação administrativa TEF-65 — venda 102 / TEF 18
                        </button>
                    </li>` : ''}
                    ${Number(venda.tef_transacao_id) || String(venda.forma_pagamento || '').toLowerCase().indexOf('cartao') >= 0 ? `
                    <li>
                        <button type="button" class="dropdown-item py-2 btn-estorno-tef-menu"
                            data-venda-id="${id}"
                            data-tef-id="${Number(venda.tef_transacao_id) || ''}"
                            title="Estorno da transação TEF aprovada"
                            onclick="event.preventDefault();event.stopPropagation();acionarEstornoTefHistorico(${id},${Number(venda.tef_transacao_id) || 'null'})">
                            <i class="fas fa-credit-card fa-fw me-2 text-muted"></i><span class="est-menu-rotulo">Estorno TEF</span>
                        </button>
                    </li>` : ''}
                    ${Number(venda.nfce_id) ? `
                    <li>
                        <button type="button" class="dropdown-item py-2" onclick="visualizarXmlNfce(${Number(venda.nfce_id)})">
                            <i class="fas fa-code fa-fw me-2 text-muted"></i>Visualizar XML
                        </button>
                    </li>` : ''}
                    ${blocoImpressao}
                    ${blocoNfe}
                    ${blocoOperacional}
                </ul>
            </div>
        </div>
    `;
}

function abrirReconciliacaoTef65Historico() {
    const modalId = 'modalReconciliacaoTef65Historico';
    const existente = document.getElementById(modalId);
    if (existente) existente.remove();

    const html = `
        <div class="modal fade" id="${modalId}" tabindex="-1" aria-hidden="true">
            <div class="modal-dialog modal-dialog-centered">
                <div class="modal-content">
                    <div class="modal-header bg-warning">
                        <h5 class="modal-title">Reconciliação administrativa TEF-65</h5>
                        <button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Fechar"></button>
                    </div>
                    <div class="modal-body">
                        <div class="alert alert-warning small">
                            Ação exclusiva para a aprovação persistida da venda 102 / TEF 18,
                            crédito de R$ 1,00. O servidor validará pagamento, recebimento,
                            comprovantes e logs antes de alterar somente o ledger TEF-28.
                        </div>
                        <p class="small mb-2">
                            Não inicia cobrança, CRT, EST ou DLL; não altera venda, NFC-e,
                            pagamento, recebimento nem lease. O permit consumido não será reutilizado.
                        </p>
                        <label class="form-label small" for="txtFraseReconciliacaoTef65Historico">
                            Digite a frase oficial exatamente:
                        </label>
                        <code class="d-block mb-2 user-select-all">${CDS_TEF65_FRASE_CONFIRMACAO}</code>
                        <input type="text" class="form-control mb-3"
                            id="txtFraseReconciliacaoTef65Historico" autocomplete="off">
                        <div class="form-check">
                            <input class="form-check-input" type="checkbox"
                                id="chkConfirmarReconciliacaoTef65Historico">
                            <label class="form-check-label small"
                                for="chkConfirmarReconciliacaoTef65Historico">
                                Confirmo reconciliar somente o ledger administrativo da TEF 18 / venda 102.
                            </label>
                        </div>
                        <div id="msgReconciliacaoTef65Historico" class="small mt-3"
                            role="status" aria-live="polite"></div>
                    </div>
                    <div class="modal-footer">
                        <button type="button" class="btn btn-secondary" data-bs-dismiss="modal">Fechar</button>
                        <button type="button" class="btn btn-warning"
                            id="btnConfirmarReconciliacaoTef65Historico">
                            Confirmar reconciliação TEF-65
                        </button>
                    </div>
                </div>
            </div>
        </div>`;
    const host = document.getElementById('modal-container')
        || document.getElementById('pdv-modal-container')
        || document.body;
    host.insertAdjacentHTML('beforeend', html);

    const modalEl = document.getElementById(modalId);
    const modal = window.bootstrap && bootstrap.Modal
        ? bootstrap.Modal.getOrCreateInstance(modalEl)
        : null;
    if (modal) modal.show();
    else if (typeof $ !== 'undefined') $(`#${modalId}`).modal('show');
    else {
        modalEl.remove();
        if (typeof showNotification === 'function') {
            showNotification('Modal de confirmação TEF-65 indisponível.', 'danger');
        }
        return;
    }

    const btn = document.getElementById('btnConfirmarReconciliacaoTef65Historico');
    const mensagem = document.getElementById('msgReconciliacaoTef65Historico');
    btn.addEventListener('click', async () => {
        const confirmado = document.getElementById(
            'chkConfirmarReconciliacaoTef65Historico'
        )?.checked === true;
        const frase = String(document.getElementById(
            'txtFraseReconciliacaoTef65Historico'
        )?.value || '').trim();
        if (!confirmado) {
            if (mensagem) mensagem.textContent = 'Marque a confirmação explícita do operador.';
            return;
        }
        if (frase !== CDS_TEF65_FRASE_CONFIRMACAO) {
            if (mensagem) mensagem.textContent = 'A frase não corresponde à confirmação oficial TEF-65.';
            return;
        }
        if (btn.disabled) return;

        btn.disabled = true;
        if (mensagem) mensagem.textContent = 'Validando autorização e evidências persistidas…';
        const token = localStorage.getItem('token') || sessionStorage.getItem('token') || '';
        const endpoint = `${typeof API_URL !== 'undefined' ? API_URL : '/api'}`
            + '/tef/homologacao-tef28/reconciliar-credito-tef65';
        const payload = {
            venda_id: CDS_TEF65_VENDA_ALVO,
            transacao_id: CDS_TEF65_TEF_ALVO,
            confirmacao_explicita_operador: true,
            confirmacao_reconciliacao: frase
        };

        const enviar = async (senhaAdmin) => {
            const body = senhaAdmin ? { ...payload, senha_admin: senhaAdmin } : payload;
            const response = await fetch(endpoint, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                    Accept: 'application/json'
                },
                body: JSON.stringify(body)
            });
            const data = await response.json().catch(() => ({}));
            return { response, data };
        };

        try {
            let resultado = await enviar(null);
            if (resultado.response.status === 403
                && resultado.data.requer_senha_admin === true) {
                if (typeof window.solicitarSenhaAdministrador !== 'function') {
                    throw new Error('Autorização administrativa indisponível nesta tela.');
                }
                const senha = await window.solicitarSenhaAdministrador({
                    titulo: 'Autorização administrativa TEF-65',
                    mensagem: 'Informe a senha do administrador para reconciliar somente o ledger TEF-28.'
                });
                resultado = await enviar(senha);
            }

            const { response, data } = resultado;
            if (!response.ok || data.sucesso !== true || data.ok !== true) {
                throw new Error(data.mensagem || data.error || data.codigo
                    || `Reconciliação recusada (HTTP ${response.status}).`);
            }

            const estadoSlot = data.slot?.estado || 'não informado';
            const estadoPermit = data.slot?.fases?.PAGAMENTO?.status || 'não informado';
            const lease = data.lease?.estado || 'pendente de verificação no processo proprietário';
            if (mensagem) {
                mensagem.innerHTML = `<span class="text-success">
                    Reconciliação TEF-65 aplicada. Slot crédito: <code>${escapeHtmlHistoricoVenda(estadoSlot)}</code>;
                    permit de pagamento: <code>${escapeHtmlHistoricoVenda(estadoPermit)}</code> (não reutilizável).
                    Lease: <code>${escapeHtmlHistoricoVenda(lease)}</code>. Nenhuma operação financeira foi iniciada.
                </span>`;
            }
            btn.textContent = 'Reconciliação aplicada';
            if (typeof showNotification === 'function') {
                showNotification('Reconciliação TEF-65 aplicada ao ledger.', 'success');
            }
        } catch (error) {
            if (mensagem) {
                mensagem.innerHTML = `<span class="text-danger">${escapeHtmlHistoricoVenda(
                    error && error.message ? error.message : error
                )}</span>`;
            }
            btn.disabled = false;
            if (typeof showNotification === 'function') {
                showNotification(error.message || 'Reconciliação TEF-65 recusada.', 'danger');
            }
        }
    });
}

/** TEF-32 — caminho canônico da UI EST (compartilhado PDV/ERP). */
const CDS_TEF_ESTORNO_UI_SRC = '/pdv/js/pdvTefEstornoUi.js';
let cdsTefEstornoUiPromise = null;

function cdsTefEstornoUiDisponivel() {
    return typeof window.abrirEstornoTefPdvSeguro === 'function'
        || typeof window.abrirEstornoTefPdv === 'function';
}

function carregarScriptTefEstornoUiHistorico() {
    if (cdsTefEstornoUiDisponivel()) {
        return Promise.resolve(true);
    }
    if (cdsTefEstornoUiPromise) return cdsTefEstornoUiPromise;

    cdsTefEstornoUiPromise = new Promise((resolve, reject) => {
        const boot = (typeof window !== 'undefined' && window.CDS_BOOT_ID)
            ? String(window.CDS_BOOT_ID)
            : String(Date.now());
        const src = `${CDS_TEF_ESTORNO_UI_SRC}?cdsBoot=${encodeURIComponent(boot)}`;
        const existente = document.querySelector(`script[data-cds-tef-estorno-ui="1"]`);
        if (existente) {
            existente.addEventListener('load', () => resolve(cdsTefEstornoUiDisponivel()), { once: true });
            existente.addEventListener('error', () => {
                cdsTefEstornoUiPromise = null;
                reject(new Error(`Falha ao carregar ${CDS_TEF_ESTORNO_UI_SRC}`));
            }, { once: true });
            return;
        }
        const script = document.createElement('script');
        script.src = src;
        script.async = false;
        script.dataset.cdsTefEstornoUi = '1';
        script.onload = () => resolve(cdsTefEstornoUiDisponivel());
        script.onerror = () => {
            cdsTefEstornoUiPromise = null;
            script.remove();
            reject(new Error(`Falha ao carregar ${CDS_TEF_ESTORNO_UI_SRC}`));
        };
        document.head.appendChild(script);
    });
    return cdsTefEstornoUiPromise;
}

/**
 * TEF-32 — clique do menu EST no histórico.
 * Garante carga da UI e abre diagnóstico (mesmo bloqueado). Não inicia EST sozinho.
 */
function acionarEstornoTefHistorico(vendaId, tefTransacaoId) {
    const opcoes = {
        tefTransacaoId: tefTransacaoId != null && tefTransacaoId !== ''
            ? Number(tefTransacaoId)
            : null
    };
    const abrir = () => {
        if (typeof window.abrirEstornoTefPdvSeguro === 'function') {
            return window.abrirEstornoTefPdvSeguro(vendaId, opcoes);
        }
        if (typeof window.abrirEstornoTefPdv === 'function') {
            return window.abrirEstornoTefPdv(vendaId, opcoes);
        }
        const msg = 'UI EST não carregada (pdvTefEstornoUi.js).';
        if (typeof showNotification === 'function') showNotification(msg, 'danger');
        else alert(msg);
        return null;
    };

    if (cdsTefEstornoUiDisponivel()) {
        return abrir();
    }

    return carregarScriptTefEstornoUiHistorico()
        .then((ok) => {
            if (!ok) throw new Error('pdvTefEstornoUi.js carregou sem exportar abrirEstornoTefPdv.');
            return abrir();
        })
        .catch((err) => {
            console.error('[Histórico EST]', err);
            const msg = err && err.message ? err.message : 'Falha ao carregar UI EST.';
            if (typeof showNotification === 'function') showNotification(msg, 'danger');
            else alert(msg);
            return null;
        });
}

window.montarHtmlPagamentosHistoricoVenda = montarHtmlPagamentosHistoricoVenda;
window.montarHtmlAcoesHistoricoVenda = montarHtmlAcoesHistoricoVenda;
window.historicoVendaModoFiscalAtivo = historicoVendaModoFiscalAtivo;
window.filtrarItensHistoricoVenda = filtrarItensHistoricoVenda;
window.obterTotalExibicaoHistoricoVenda = obterTotalExibicaoHistoricoVenda;
window.vendaHistoricoCancelada = vendaHistoricoCancelada;
window.vendaHistoricoEstornada = vendaHistoricoEstornada;
window.montarBadgeEstornoHistorico = montarBadgeEstornoHistorico;
window.montarHtmlTotalHistoricoVenda = montarHtmlTotalHistoricoVenda;
window.montarHtmlDevolucoesHistoricoVenda = montarHtmlDevolucoesHistoricoVenda;
window.exibirCupomNaoFiscalHistorico = exibirCupomNaoFiscalHistorico;
window.moduloFiscalDisponivelHistorico = moduloFiscalDisponivelHistorico;
window.vendaHistoricoTemNfe = vendaHistoricoTemNfe;
window.montarHtmlNfeVinculadaHistorico = montarHtmlNfeVinculadaHistorico;
window.abrirDanfeNfeHistorico = abrirDanfeNfeHistorico;
window.acionarEstornoTefHistorico = acionarEstornoTefHistorico;
window.abrirReconciliacaoTef65Historico = abrirReconciliacaoTef65Historico;
window.carregarScriptTefEstornoUiHistorico = carregarScriptTefEstornoUiHistorico;
window.visualizarXmlNfce = visualizarXmlNfce;
