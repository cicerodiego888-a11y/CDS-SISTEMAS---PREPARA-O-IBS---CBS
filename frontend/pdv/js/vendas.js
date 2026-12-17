let vendasList = [];
let termoBuscaVendas = '';
let verTodasVendas = true;
/** 'historico' = reimpressão/geral | 'minhas' = só do operador logado */
let vendasListagemModo = 'historico';
let vendasListRequestSequence = 0;
let vendaDetailRequestSequence = 0;

function loadVendas(opcoes = {}) {
    if (opcoes && opcoes.modo === 'minhas') {
        vendasListagemModo = 'minhas';
        verTodasVendas = true; // período completo, mas só deste operador
    } else if (opcoes && opcoes.modo === 'historico') {
        vendasListagemModo = 'historico';
    }

    const requestSequence = ++vendasListRequestSequence;
    let url = `${API_URL}/vendas`;
    const params = [];

    if (termoBuscaVendas) {
        params.push(`busca=${encodeURIComponent(termoBuscaVendas)}`);
    }
    if (verTodasVendas) {
        params.push('todas=1');
    }
    if (vendasListagemModo === 'minhas') {
        params.push('minhas=1');
    }

    if (params.length) {
        url += '?' + params.join('&');
    }

    $.ajax({ url, method: 'GET' })
        .done(function(vendas) {
            if (requestSequence !== vendasListRequestSequence) return;
            vendasList = vendas || [];
            renderVendas(vendasList);
        })
        .fail(function(xhr) {
            if (requestSequence !== vendasListRequestSequence) return;
            const mensagem = xhr && xhr.status === 503
                ? 'Não foi possível confirmar o estado global do F12.'
                : (xhr && xhr.status === 403
                    ? (xhr.responseJSON && xhr.responseJSON.error) || 'Sem permissão para listar vendas.'
                    : 'Erro ao carregar histórico de vendas.');
            $('#page-content').html(`<div class="alert alert-danger">${mensagem}</div>`);
        });
}

if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('cds:modo-fiscal-alterado', () => {
        if (document.querySelector('#buscaHistoricoVendas')) loadVendas();
    });
}

function buscarVendasHistorico() {
    termoBuscaVendas = $('#buscaHistoricoVendas').val().trim();
    loadVendas();
}

function limparBuscaVendasHistorico() {
    termoBuscaVendas = '';
    $('#buscaHistoricoVendas').val('');
    loadVendas();
}

function toggleVerTodasVendas() {
    verTodasVendas = !verTodasVendas;
    loadVendas();
}

function renderVendas(vendas) {
    const modoFiscalAtivo = typeof historicoVendaModoFiscalAtivo === 'function'
        && historicoVendaModoFiscalAtivo(vendas[0]);
    const soMinhas = vendasListagemModo === 'minhas';
    const titulo = soMinhas
        ? '<i class="fas fa-user-tag"></i> Minhas Vendas'
        : '<i class="fas fa-receipt"></i> Histórico de Vendas';
    const html = `
        <div class="card">
            <div class="card-header d-flex justify-content-between align-items-center">
                <div>${titulo}</div>
                <div class="d-flex gap-2 align-items-center">
                    ${soMinhas ? '' : `
                    <label class="form-check-label text-nowrap" style="font-size:14px;">
                        <input type="checkbox" class="form-check-input me-1" id="verTodasVendasCheck" onchange="toggleVerTodasVendas()" ${verTodasVendas ? 'checked' : ''}>
                        Ver todas
                    </label>`}
                    <button class="btn btn-primary btn-sm" onclick="loadVendas()"><i class="fas fa-sync"></i> Atualizar</button>
                </div>
            </div>
            <div class="card-body">
                <div class="d-flex justify-content-between align-items-center flex-wrap gap-2 mb-2">
                    <small class="text-muted">${vendas.length} venda(s) encontrada(s) — ${modoFiscalAtivo ? 'totais fiscais' : 'totais comerciais'}</small>
                    ${soMinhas
                        ? '<small class="text-info"><i class="fas fa-lock"></i> Somente vendas feitas por você</small>'
                        : (!verTodasVendas ? '<small class="text-warning"><i class="fas fa-filter"></i> Exibindo apenas vendas de hoje</small>' : '')}
                </div>
                <div class="row mb-3">
                    <div class="col-md-8">
                        <input
                            type="text"
                            id="buscaHistoricoVendas"
                            class="form-control"
                            placeholder="Buscar por ID, código, cliente, forma de pagamento ou status..."
                            value="${escapeHtml(termoBuscaVendas)}"
                            onkeydown="if(event.key === 'Enter') buscarVendasHistorico()"
                        >
                    </div>
                    <div class="col-md-4 d-flex gap-2">
                        <button class="btn btn-success" onclick="buscarVendasHistorico()">
                            <i class="fas fa-search"></i> Buscar
                        </button>
                        <button class="btn btn-secondary" onclick="limparBuscaVendasHistorico()">
                            <i class="fas fa-times"></i> Limpar
                        </button>
                    </div>
                </div>

                <div class="table-responsive historico-vendas-tabela">
                    <table class="table table-striped table-hover">
                        <thead>
                            <tr>
                                <th>ID</th>
                                <th>Código</th>
                                <th>Data</th>
                                <th>Cliente</th>
                                <th>Total</th>
                                <th>Forma</th>
                                <th>Status</th>
                                <th class="historico-venda-acoes-col">Ações</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${vendas.map(v => `
                                <tr>
                                    <td>${v.id || '-'}</td>
                                    <td>${escapeHtml(v.codigo || '-')}${v.nfe_numero ? ` <span class="badge bg-info" title="NF-e vinculada">NF-e</span>` : ''}${typeof montarBadgeNfceHistorico === 'function' ? montarBadgeNfceHistorico(v) : ''}</td>
                                    <td>${formatDate(v.data_venda || v.created_at)}</td>
                                    <td>${escapeHtml(v.cliente_nome || 'Não informado')}</td>
                                    <td>${formatCurrency(v.total)}</td>
                                    <td class="historico-venda-forma">${typeof montarHtmlPagamentosHistoricoVenda === 'function' ? montarHtmlPagamentosHistoricoVenda(v) : rotuloFormaPagamento(v.forma_pagamento)}</td>
                                    <td>${rotuloStatusVenda(v.status)}${typeof montarBadgeEstornoHistorico === 'function' ? montarBadgeEstornoHistorico(v) : ''}</td>
                                    <td class="historico-venda-acoes-col">${montarHtmlAcoesHistoricoVenda(v, { incluirDevolucao: false })}</td>
                                </tr>
                            `).join('') || '<tr><td colspan="8" class="text-center">Nenhuma venda encontrada.</td></tr>'}
                        </tbody>
                    </table>
                </div>
            </div>
        </div>
    `;

    $('#page-content').html(html);
    if (typeof atualizarRotulosMenuEstornoHistorico === 'function') {
        atualizarRotulosMenuEstornoHistorico().catch(() => {});
    }
}

function viewVenda(id) {
    const requestSequence = ++vendaDetailRequestSequence;
    $.ajax({ url: `${API_URL}/vendas/${id}`, method: 'GET' })
        .done(function(venda) {
            if (requestSequence !== vendaDetailRequestSequence) return;
            showVendaModal(venda);
        })
        .fail(function() {
            if (requestSequence !== vendaDetailRequestSequence) return;
            showNotification('Erro ao carregar detalhes da venda.', 'danger');
        });
}

function showVendaModal(venda) {
    const f12Fiscal = historicoVendaModoFiscalAtivo(venda);
    const itens = filtrarItensHistoricoVenda(venda);
    const totalExibido = obterTotalExibicaoHistoricoVenda(venda, itens);
    const mostrarNaoFiscal = !f12Fiscal && exibirCupomNaoFiscalHistorico(venda);
    const blocoDevolucoes = typeof montarHtmlDevolucoesHistoricoVenda === 'function'
        ? montarHtmlDevolucoesHistoricoVenda(venda, itens)
        : '';
    const blocoNfe = typeof montarHtmlNfeVinculadaHistorico === 'function'
        ? montarHtmlNfeVinculadaHistorico(venda)
        : '';

    const itensHtml = itens.map(item => `
        <tr>
            <td>${item.produto_id || '-'}</td>
            <td>${escapeHtml(item.produto_nome || '-')}</td>
            <td>${formatCurrency(item.preco_unitario)}</td>
            <td>${Number(item.quantidade || 0)}</td>
            <td>${formatCurrency(item.subtotal)}</td>
        </tr>
    `).join('') || `<tr><td colspan="5" class="text-center">Nenhum item encontrado.</td></tr>`;

    const modalHtml = `
        <div class="modal fade" id="vendaModal" tabindex="-1" aria-labelledby="vendaModalLabel" aria-hidden="true">
            <div class="modal-dialog modal-xl modal-dialog-scrollable">
                <div class="modal-content">
                    <div class="modal-header">
                        <h5 class="modal-title" id="vendaModalLabel">Venda ${escapeHtml(venda.codigo || String(venda.id))}</h5>
                        <button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Fechar"></button>
                    </div>
                    <div class="modal-body">
                        <div class="row mb-3">
                            <div class="col-sm-4"><strong>ID:</strong> ${venda.id || '-'}</div>
                            <div class="col-sm-4"><strong>Data:</strong> ${formatDate(venda.data_venda || venda.created_at)}</div>
                            <div class="col-sm-4"><strong>Cliente:</strong> ${escapeHtml(venda.cliente_nome || 'Não informado')}</div>
                        </div>
                        <div class="row mb-3">
                            <div class="col-sm-4"><strong>Total:</strong> ${typeof montarHtmlTotalHistoricoVenda === 'function' ? montarHtmlTotalHistoricoVenda(venda, totalExibido) : formatCurrency(totalExibido)}</div>
                            ${f12Fiscal ? '' : `<div class="col-sm-4"><strong>Desconto:</strong> ${formatCurrency(venda.desconto)}</div>`}
                            <div class="col-sm-4"><strong>Status:</strong> ${rotuloStatusVenda(venda.status)}${typeof montarBadgeEstornoHistorico === 'function' ? montarBadgeEstornoHistorico(venda) : ''}</div>
                        </div>
                        <div class="row mb-3">
                            <div class="col-12 venda-detalhe-pagamentos">
                                <strong>Pagamento:</strong>
                                <div id="vendaDetalhePagamentos">${typeof montarHtmlPagamentosHistoricoVenda === 'function' ? montarHtmlPagamentosHistoricoVenda(venda) : rotuloFormaPagamento(venda.forma_pagamento)}</div>
                            </div>
                        </div>
                        ${blocoDevolucoes}
                        <div class="row mb-3">
                            <div class="col-sm-4"><strong>Documento:</strong> ${escapeHtml(venda.documento || '-')}</div>
                            <div class="col-sm-4"><strong>Número de itens:</strong> ${itens.length}</div>
                        </div>
                        ${venda.pedido_id ? `
                        <div class="alert alert-secondary py-2 mb-3">
                            <i class="fas fa-clipboard-list"></i>
                            Pedido vinculado: <strong>#${escapeHtml(String(venda.pedido_id))}</strong>
                        </div>` : ''}
                        ${blocoNfe}
                        ${(typeof moduloFiscalDisponivelHistorico === 'function' ? moduloFiscalDisponivelHistorico() : false) && vendaPossuiNfceAutorizada(venda) ? `
                        <div class="alert alert-success py-2 mb-3">
                            <i class="fas fa-receipt"></i>
                            NFC-e autorizada${venda.nfce_numero ? ` — nota <strong>#${escapeHtml(String(venda.nfce_numero))}</strong>` : ''}
                        </div>` : ''}
                        ${mostrarNaoFiscal ? `
                        <div class="alert alert-warning py-2 mb-3">
                            <i class="fas fa-file-invoice"></i>
                            Comprovante não fiscal disponível${Number(venda.valor_nao_fiscal || 0) > 0 ? ` — R$ ${Number(venda.valor_nao_fiscal).toFixed(2).replace('.', ',')}` : ''}
                        </div>` : ''}
                        <div class="table-responsive">
                            <table class="table table-sm table-bordered">
                                <thead>
                                    <tr>
                                        <th>ID Produto</th>
                                        <th>Produto</th>
                                        <th>Preço</th>
                                        <th>Quantidade</th>
                                        <th>Subtotal</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    ${itensHtml}
                                </tbody>
                            </table>
                        </div>
                    </div>
                    <div class="modal-footer">
                        ${mostrarNaoFiscal ? `
                        <button type="button" class="btn btn-warning" onclick="reimprimirCupomNaoFiscalHistorico(${venda.id})">
                            <i class="fas fa-receipt"></i> Reimprimir cupom não fiscal
                        </button>` : ''}
                        ${(typeof moduloFiscalDisponivelHistorico === 'function' ? moduloFiscalDisponivelHistorico() : false) && vendaPossuiNfceAutorizada(venda) ? `
                        <button type="button" class="btn btn-success" onclick="reimprimirCupomFiscalHistorico(${venda.id})">
                            <i class="fas fa-print"></i> Reimprimir cupom fiscal
                        </button>` : ''}
                        ${typeof vendaHistoricoTemNfe === 'function' && vendaHistoricoTemNfe(venda) ? `
                        <button type="button" class="btn btn-info" onclick="abrirDanfeNfeHistorico(${venda.id})">
                            <i class="fas fa-file-invoice"></i> DANFE NF-e
                        </button>` : ''}
                        <button type="button" class="btn btn-secondary" data-bs-dismiss="modal">Fechar</button>
                    </div>
                </div>
            </div>
        </div>
    `;

    $('#modal-container').html(modalHtml);
    const vendaModal = new bootstrap.Modal(document.getElementById('vendaModal'));
    vendaModal.show();
}

function rotuloFormaPagamento(value) {
    const mapa = {
        dinheiro: 'Dinheiro',
        pix: 'PIX',
        cartao_credito: 'Cartão crédito',
        cartao_debito: 'Cartão débito',
        boleto: 'Boleto',
        transferencia: 'Transferência',
        cheque: 'Cheque',
        credito: 'Crédito',
        prazo: 'A prazo'
    };
    return mapa[value] || (value ? String(value) : '-');
}

function rotuloStatusVenda(status) {
    const mapa = {
        concluida: 'Concluída',
        pendente: 'Pendente',
        cancelada: 'Cancelada'
    };
    return mapa[status] || (status ? String(status) : '-');
}

function escapeHtml(text) {
    if (text === undefined || text === null) return '';
    return String(text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

function montarPayloadCancelamentoVenda(motivo) {
    const payload = { motivo };
    if (typeof getTerminalRequestData === 'function') {
        return getTerminalRequestData(payload);
    }
    if (Number.isInteger(window.terminalId) && window.terminalId > 0) {
        payload.terminal_id = window.terminalId;
    }
    return payload;
}

async function cancelarVendaNaoFiscal(vendaId) {
    // Se cancelamento comercial estiver bloqueado por TEF aprovada, abrir Estorno TEF.
    try {
        const token = localStorage.getItem('token') || sessionStorage.getItem('token') || '';
        const avalResp = await fetch(`${API_URL}/vendas/${vendaId}/cancelamento/avaliacao`, {
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }
        });
        const aval = await avalResp.json().catch(() => ({}));
        if (avalResp.ok && aval.cancelar_venda_permitido === false) {
            const codigo = aval.bloqueio?.codigo || '';
            if (codigo === 'TEF_APROVADA_SEM_ESTORNO_CONFIRMADO'
                || codigo === 'TEF_PENDENTE_EXIGE_RECONCILIACAO'
                || codigo === 'TEF_ESTORNO_INCONCLUSIVO'
                || codigo === 'DIVERGENCIA_COMERCIAL_FINANCEIRA') {
                showNotification(
                    aval.mensagem || aval.bloqueio?.mensagem
                      || 'Cancelamento comercial bloqueado. Use Estorno TEF para reverter a transação aprovada.',
                    'warning'
                );
                if (typeof acionarEstornoTefHistorico === 'function') {
                    acionarEstornoTefHistorico(
                        vendaId,
                        aval.tef_integridade?.tefs?.[0]?.id || null
                    );
                } else if (typeof abrirEstornoTefPdvSeguro === 'function') {
                    abrirEstornoTefPdvSeguro(vendaId, {
                        tefTransacaoId: aval.tef_integridade?.tefs?.[0]?.id || null
                    });
                } else if (typeof abrirEstornoTefPdv === 'function') {
                    abrirEstornoTefPdv(vendaId, {
                        tefTransacaoId: aval.tef_integridade?.tefs?.[0]?.id || null
                    });
                } else {
                    showNotification('UI EST não carregada (pdvTefEstornoUi.js).', 'danger');
                }
                return;
            }
        }
    } catch (e) {
        console.warn('Avaliação cancelamento TEF-25:', e);
    }

    // Usar modal customizado em vez de prompt() para compatibilidade com Electron
    const modalHtml = `
        <div class="modal fade" id="modalCancelarVenda" tabindex="-1" aria-hidden="true">
            <div class="modal-dialog modal-dialog-centered">
                <div class="modal-content">
                    <div class="modal-header bg-danger text-white">
                        <h5 class="modal-title">Cancelar Venda #${vendaId}</h5>
                        <button type="button" class="btn-close btn-close-white" data-bs-dismiss="modal" aria-label="Fechar"></button>
                    </div>
                    <div class="modal-body">
                        <div class="alert alert-warning">
                            <i class="fas fa-exclamation-triangle"></i>
                            Atenção: Esta ação irá devolver os produtos ao estoque.
                        </div>
                        <div class="mb-3">
                            <label for="motivoCancelamento" class="form-label fw-bold">Motivo do cancelamento:</label>
                            <textarea id="motivoCancelamento" class="form-control" rows="3" placeholder="Descreva o motivo do cancelamento (mínimo 15 caracteres se houver NFC-e)..."></textarea>
                            <small class="text-muted">Para vendas com NFC-e autorizada, o motivo precisa ter pelo menos 15 caracteres.</small>
                        </div>
                    </div>
                    <div class="modal-footer">
                        <button type="button" class="btn btn-secondary" data-bs-dismiss="modal">Voltar</button>
                        <button type="button" class="btn btn-danger" id="btnConfirmarCancelamento">
                            <i class="fas fa-times"></i> Confirmar Cancelamento
                        </button>
                    </div>
                </div>
            </div>
        </div>
    `;

    // Remover modal anterior se existir
    const modalAnterior = document.getElementById('modalCancelarVenda');
    if (modalAnterior) {
        modalAnterior.remove();
    }

    // Adicionar modal ao DOM
    const modalContainer = document.createElement('div');
    modalContainer.innerHTML = modalHtml;
    document.body.appendChild(modalContainer);

    // Inicializar e mostrar modal
    const modal = new bootstrap.Modal(document.getElementById('modalCancelarVenda'));
    modal.show();

    // Focar no textarea
    setTimeout(() => {
        document.getElementById('motivoCancelamento').focus();
    }, 100);

    // Handler do botão confirmar
    document.getElementById('btnConfirmarCancelamento').addEventListener('click', async () => {
        const motivo = document.getElementById('motivoCancelamento').value.trim();

        const validacaoMotivo = validarMotivoTexto(motivo);
        if (!validacaoMotivo.valido) {
            showNotification(validacaoMotivo.erro, 'warning');
            return;
        }

        const botao = document.getElementById('btnConfirmarCancelamento');
        await PdvCancelamentoSefazUi.executar(vendaId, botao, async () => {
            modal.hide();
            try {
                const enviar = async (senhaAdmin) => {
                    const base = montarPayloadCancelamentoVenda(motivo);
                    if (senhaAdmin) base.senha_admin = senhaAdmin;
                    return fetch(
                        `${API_URL}/vendas/cancelar/${vendaId}`,
                        {
                            method: 'POST',
                            headers: {
                                'Content-Type': 'application/json',
                                'Authorization': `Bearer ${localStorage.getItem('token')}`
                            },
                            body: JSON.stringify(base)
                        }
                    );
                };

                let resposta = await enviar(null);
                let preview = await resposta.clone().json().catch(() => ({}));
                if (resposta.status === 403 && preview && preview.requer_senha_admin === true) {
                    if (typeof window.solicitarSenhaAdministrador !== 'function') {
                        throw new Error('Autorização administrativa indisponível nesta tela.');
                    }
                    const senhaAdmin = await window.solicitarSenhaAdministrador({
                        titulo: 'Autorização para cancelar venda',
                        mensagem: 'Operador sem permissão de cancelamento. Informe a senha de um administrador.'
                    });
                    resposta = await enviar(senhaAdmin);
                }

                const dados = await PdvCancelamentoSefazUi.obterResultado(resposta);
                showNotification('Venda cancelada com sucesso.', 'success');
                loadVendas();
                return dados;
            } catch (error) {
                if (error && error.message === 'Operação cancelada.') {
                    showNotification('Autorização cancelada. Venda não cancelada.', 'info');
                    return null;
                }
                showNotification(PdvCancelamentoSefazUi.mensagemErro(error), 'danger');
                return null;
            }
        });
    });
}

async function verResumoVendaFiscalTEF(vendaId) {
    try {
        const token = localStorage.getItem('token') || sessionStorage.getItem('token') || '';
        const response = await fetch(`${API_URL}/tef/venda/${vendaId}/resumo`, {
            method: 'GET',
            headers: {
                'Authorization': `Bearer ${token}`,
                'Accept': 'application/json'
            }
        });
        const data = await response.json().catch(() => ({}));

        if (response.status === 401) {
            throw new Error(data.error || 'Acesso negado. Faça login novamente.');
        }
        if (response.status === 403) {
            throw new Error(data.error || 'Token inválido ou expirado. Faça login novamente.');
        }
        if (!response.ok) {
            throw new Error(data.error || 'Erro ao buscar resumo da venda.');
        }

        const valorVenda = Number(data.venda_total);
        const valorFmt = Number.isFinite(valorVenda)
            ? valorVenda.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
            : '-';
        const rotuloForma = (forma) => {
            const f = String(forma || '').toLowerCase();
            if (f.includes('debito') || f.includes('débito')) return 'Débito';
            if (f.includes('credito') || f.includes('crédito')) return 'Crédito';
            if (f.includes('pix')) return 'PIX';
            return forma || 'TEF';
        };
        const fmtValor = (v) => {
            const n = Number(v);
            return Number.isFinite(n)
                ? n.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
                : '-';
        };
        const tefs = Array.isArray(data.tefs) && data.tefs.length
            ? data.tefs
            : (data.tef_transacao_id
                ? [{
                    tef_transacao_id: data.tef_transacao_id,
                    tef_adquirente: data.tef_adquirente,
                    tef_bandeira: data.tef_bandeira,
                    tef_nsu: data.tef_nsu,
                    tef_autorizacao: data.tef_autorizacao
                }]
                : []);
        const blocoTef = tefs.length === 0
            ? 'TEF:\nNão possui TEF'
            : tefs.map((t, i) => {
                const titulo = tefs.length > 1
                    ? `TEF ${i + 1}/${tefs.length} — ${rotuloForma(t.forma_pagamento)}`
                    : 'TEF';
                return `${titulo}
Transação: ${t.tef_transacao_id || '-'}
Valor: ${fmtValor(t.valor)}
Adquirente: ${t.tef_adquirente || '-'}
Bandeira: ${t.tef_bandeira || '-'}
NSU: ${t.tef_nsu || '-'}
Autorização: ${t.tef_autorizacao || '-'}`;
            }).join('\n\n');
        alert(
`VENDA INTERNA: #${data.venda_id}
VALOR DA VENDA: ${valorFmt}
NFC-e SEFAZ: ${data.nfce_numero ? '#' + data.nfce_numero : 'Não emitida'}
SITUAÇÃO FISCAL: ${data.nfce_situacao_fiscal || 'DESCONHECIDA'}
STATUS DA TENTATIVA: ${data.nfce_status || 'Não informado'}

${blocoTef}`
        );

    } catch (error) {
        console.error('Erro resumo venda:', error);
        showNotification(error.message || 'Erro ao buscar resumo.', 'danger');
    }
}
