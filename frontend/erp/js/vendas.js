let vendasList = [];
let termoBuscaVendas = '';
let verTodasVendas = true;
let historicoListaRequestSeq = 0;
let historicoDetalheRequestSeq = 0;
let historicoDetalheId = null;

function loadVendas() {
    const requestSeq = ++historicoListaRequestSeq;
    $('#page-content').html('<div data-historico-vendas class="alert alert-info">Confirmando o estado fiscal e carregando o histórico...</div>');
    let url = `${API_URL}/vendas`;
    const params = [];

    if (termoBuscaVendas) {
        params.push(`busca=${encodeURIComponent(termoBuscaVendas)}`);
    }
    if (verTodasVendas) {
        params.push('todas=1');
    }

    // O backend resolve o F12 global e sanitiza os dados de histórico.
    if (params.length) {
        url += '?' + params.join('&');
    }

    const Perf = window.PerformanceMonitor;
    const loadOp = Perf?.start?.('vendas:list-load', { todas: !!verTodasVendas });
    $.ajax({ url, method: 'GET' })
        .done(function(vendas) {
            if (requestSeq !== historicoListaRequestSeq) {
                if (loadOp) Perf.end(loadOp, { outcome: 'stale' });
                return;
            }
            vendasList = vendas || [];
            if (loadOp) {
                Perf.end(loadOp, {
                    records: vendasList.length,
                    responseBytesApprox: Perf.approximateBytes?.(vendasList) ?? null
                });
            }
            renderVendas(vendasList);
        })
        .fail(function(xhr) {
            if (requestSeq !== historicoListaRequestSeq) {
                if (loadOp) Perf.end(loadOp, { outcome: 'stale' });
                return;
            }
            if (loadOp) Perf.end(loadOp, { outcome: 'error' });
            const mensagem = xhr && xhr.status === 503
                ? 'Não foi possível confirmar o estado global do F12. Os dados do histórico foram invalidados.'
                : 'Erro ao carregar histórico de vendas. Os dados anteriores foram removidos.';
            $('#page-content').html(`<div data-historico-vendas class="alert alert-danger">${mensagem}</div>`);
            historicoDetalheRequestSeq += 1;
            const corpoDetalhe = document.querySelector('#vendaModal .modal-body');
            if (corpoDetalhe) corpoDetalhe.innerHTML = `<div class="alert alert-danger mb-0">${mensagem}</div>`;
        });
}

function historicoVendasEstaVisivel() {
    return Boolean(document.querySelector(
        '#page-content #buscaHistoricoVendas, #page-content [data-historico-vendas]'
    ));
}

function atualizarHistoricoVendaAposF12() {
    if (!historicoVendasEstaVisivel()) {
        historicoListaRequestSeq += 1;
        return;
    }
    const vendaId = historicoDetalheId;
    loadVendas();
    if (vendaId == null) return;
    historicoDetalheRequestSeq += 1;
    const modalEl = document.getElementById('vendaModal');
    const instancia = modalEl && window.bootstrap && bootstrap.Modal
        ? bootstrap.Modal.getInstance(modalEl)
        : null;
    if (modalEl && instancia && modalEl.classList.contains('show')) {
        $(modalEl).one('hidden.bs.modal', function() {
            modalEl.remove();
            viewVenda(vendaId);
        });
        instancia.hide();
        return;
    }
    if (modalEl) modalEl.remove();
    viewVenda(vendaId);
}

document.addEventListener('cds:modo-fiscal-alterado', atualizarHistoricoVendaAposF12);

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
    const Perf = window.PerformanceMonitor;
    const renderOp = Perf?.start?.('vendas:render-total', { records: vendas.length });
    const vendaComEstadoFiscal = vendas.find((venda) => typeof venda.modo_fiscal_ativo === 'boolean');
    const modoFiscal = vendaComEstadoFiscal ? vendaComEstadoFiscal.modo_fiscal_ativo : null;
    const shell = (typeof CdsPageShell !== 'undefined' && CdsPageShell.renderHeader)
        ? CdsPageShell.renderHeader({
            page: 'vendas',
            toolbarHtml: `
                <label class="form-check-label text-nowrap small mb-0">
                    <input type="checkbox" class="form-check-input me-1" id="verTodasVendasCheck" onchange="toggleVerTodasVendas()" ${verTodasVendas ? 'checked' : ''}>
                    Ver todas
                </label>
                <button class="btn btn-primary btn-sm" onclick="loadVendas()"><i class="fas fa-sync"></i> Atualizar</button>
            `
        })
        : '';

    const html = `
        ${shell}
        <div class="card">
            <div class="card-header d-flex justify-content-between align-items-center">
                <div><i class="fas fa-history"></i> Histórico de Vendas</div>
            </div>
            <div class="card-body">
                <div class="d-flex justify-content-between align-items-center flex-wrap gap-2 mb-2">
                    <small class="text-muted">${vendas.length} venda(s) encontrada(s) — ${modoFiscal === null ? 'visão definida pelo F12 global' : (modoFiscal ? 'totais fiscais' : 'totais comerciais')}</small>
                    ${!verTodasVendas ? '<small class="text-warning"><i class="fas fa-filter"></i> Exibindo apenas vendas de hoje</small>' : ''}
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
                            ${vendas.map(v => {
                                const total = typeof montarHtmlTotalHistoricoVenda === 'function'
                                    ? montarHtmlTotalHistoricoVenda(v, v.total)
                                    : formatCurrency(v.total);
                                return `
                                <tr>
                                    <td>${v.id || '-'}</td>
                                    <td>${escapeHtml(v.codigo || '-')}${v.nfe_numero ? ` <span class="badge bg-info" title="NF-e vinculada">NF-e</span>` : ''}${typeof montarBadgeNfceHistorico === 'function' ? montarBadgeNfceHistorico(v) : ''}</td>
                                    <td>${formatDate(v.data_venda || v.created_at)}</td>
                                    <td>${escapeHtml(v.cliente_nome || 'Não informado')}</td>
                                    <td>${total}</td>
                                    <td class="historico-venda-forma">${typeof montarHtmlPagamentosHistoricoVenda === 'function' ? montarHtmlPagamentosHistoricoVenda(v) : rotuloFormaPagamento(v.forma_pagamento)}</td>
                                    <td>${rotuloStatusVenda(v.status, v)}</td>
                                    <td class="historico-venda-acoes-col">${montarHtmlAcoesHistoricoVenda(v)}</td>
                                </tr>
                            `}).join('') || '<tr><td colspan="8" class="text-center">Nenhuma venda encontrada.</td></tr>'}
                        </tbody>
                    </table>
                </div>
            </div>
        </div>
    `;

    $('#page-content').html(html);
    if (renderOp) {
        Perf.end(renderOp, {
            nodesAfter: document.getElementById('page-content')?.querySelectorAll('*').length || 0
        });
    }
}

function viewVenda(id) {
    const requestSeq = ++historicoDetalheRequestSeq;
    historicoDetalheId = Number(id);
    const corpoAtual = document.querySelector('#vendaModal .modal-body');
    if (corpoAtual) corpoAtual.innerHTML = '<div class="alert alert-info mb-0">Confirmando o estado fiscal e atualizando os detalhes...</div>';
    $.ajax({ url: `${API_URL}/vendas/${id}`, method: 'GET' })
        .done(function(venda) {
            if (requestSeq !== historicoDetalheRequestSeq) return;
            showVendaModal(venda);
        })
        .fail(function(xhr) {
            if (requestSeq !== historicoDetalheRequestSeq) return;
            const mensagem = xhr && xhr.status === 503
                ? 'Não foi possível confirmar o estado global do F12. Os detalhes foram invalidados.'
                : 'Erro ao carregar detalhes da venda. Os dados anteriores foram removidos.';
            const corpo = document.querySelector('#vendaModal .modal-body');
            if (corpo) corpo.innerHTML = `<div class="alert alert-danger mb-0">${mensagem}</div>`;
            showNotification(mensagem, 'danger');
        });
}

function rotuloModoVendaItem(item) {
    const tipo = String(item?.tipo_venda || '').toUpperCase();
    if (tipo === 'UNIDADE' || item?.modo_venda === 'unidade') return 'Unidade';
    return 'Peso';
}

function formatarQuantidadeVendaItem(item) {
    const tipo = String(item?.tipo_venda || '').toUpperCase();
    if (tipo === 'UNIDADE' || item?.modo_venda === 'unidade') {
        return `${Math.round(Number(item.quantidade || 0))} UN`;
    }
    const unidade = String(item?.unidade || '').toUpperCase();
    const quantidade = Number(item?.quantidade || 0);
    return unidade ? `${quantidade} ${unidade}` : String(quantidade);
}

function formatarQuantidadeEstoqueKg(item) {
    const kg = Number(item?.quantidade_fiscal || 0) + Number(item?.quantidade_nao_fiscal || 0);
    if (kg <= 0) return '—';
    return `${kg.toFixed(3).replace('.', ',')} KG`;
}

function showVendaModal(venda) {
    const f12Fiscal = venda.modo_fiscal_ativo !== false;
    const itens = filtrarItensHistoricoVenda(venda);
    const totalExibido = obterTotalExibicaoHistoricoVenda(venda, itens);
    const mostrarNaoFiscal = !f12Fiscal && exibirCupomNaoFiscalHistorico(venda);
    const blocoNfe = typeof montarHtmlNfeVinculadaHistorico === 'function'
        ? montarHtmlNfeVinculadaHistorico(venda)
        : '';

    const itensHtml = itens.map(item => `
        <tr>
            <td>${item.produto_id || '-'}</td>
            <td>${escapeHtml(item.produto_nome || '-')}</td>
            <td>${rotuloModoVendaItem(item)}</td>
            <td>${formatCurrency(item.preco_unitario)}</td>
            <td>${formatarQuantidadeVendaItem(item)}</td>
            <td>${Number(item.quantidade_fiscal ?? 0).toFixed(3).replace('.', ',')}</td>
            ${f12Fiscal ? '' : `<td>${Number(item.quantidade_nao_fiscal ?? 0).toFixed(3).replace('.', ',')}</td>`}
            <td>${f12Fiscal
                ? `${Number(item.quantidade_fiscal ?? 0).toFixed(3).replace('.', ',')} KG`
                : formatarQuantidadeEstoqueKg(item)}</td>
            <td>${formatCurrency(item.valor_fiscal ?? 0)}</td>
            ${f12Fiscal ? '' : `<td>${formatCurrency(item.valor_nao_fiscal ?? 0)}</td>`}
            <td>${formatCurrency(item.subtotal)}</td>
        </tr>`).join('') || `<tr><td colspan="${f12Fiscal ? 9 : 11}" class="text-center">Nenhum item encontrado.</td></tr>`;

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
                            <div class="${f12Fiscal ? 'col-sm-6' : 'col-sm-4'}"><strong>Total:</strong> ${typeof montarHtmlTotalHistoricoVenda === 'function' ? montarHtmlTotalHistoricoVenda(venda, totalExibido) : formatCurrency(totalExibido)}</div>
                            ${f12Fiscal ? '' : `<div class="col-sm-4"><strong>Desconto:</strong> ${formatCurrency(venda.desconto)}</div>`}
                            <div class="${f12Fiscal ? 'col-sm-6' : 'col-sm-4'}"><strong>Status:</strong> ${rotuloStatusVenda(venda.status, venda)}</div>
                        </div>
                        <div class="row mb-3">
                            <div class="col-12 venda-detalhe-pagamentos">
                                <strong>Pagamento:</strong>
                                <div id="vendaDetalhePagamentos">${typeof montarHtmlPagamentosHistoricoVenda === 'function' ? montarHtmlPagamentosHistoricoVenda(venda) : rotuloFormaPagamento(venda.forma_pagamento)}</div>
                            </div>
                        </div>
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
                        ${(typeof moduloFiscalDisponivelHistorico === 'function' ? moduloFiscalDisponivelHistorico() : (typeof fiscalHabilitado === 'function' && fiscalHabilitado())) && vendaPossuiNfceAutorizada(venda) ? `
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
                                        <th>Modo</th>
                                        <th>Preço</th>
                                        <th>Qtd Venda</th>
                                        <th>Qtd Fiscal (KG)</th>
                                        ${f12Fiscal ? '' : '<th>Qtd Não Fiscal (KG)</th>'}
                                        <th>Estoque (KG)</th>
                                        <th>Valor Fiscal</th>
                                        ${f12Fiscal ? '' : '<th>Valor Não Fiscal</th>'}
                                        <th>Subtotal</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    ${itensHtml}
                                </tbody>
                            </table>
                        </div>
                        ${typeof montarHtmlDevolucoesHistoricoVenda === 'function' ? montarHtmlDevolucoesHistoricoVenda(venda, itens) : ''}
                    </div>
                    <div class="modal-footer">
                        ${mostrarNaoFiscal ? `
                        <button type="button" class="btn btn-warning" onclick="reimprimirCupomNaoFiscalHistorico(${venda.id})">
                            <i class="fas fa-receipt"></i> Reimprimir cupom não fiscal
                        </button>` : ''}
                        ${(typeof moduloFiscalDisponivelHistorico === 'function' ? moduloFiscalDisponivelHistorico() : (typeof fiscalHabilitado === 'function' && fiscalHabilitado())) && vendaPossuiNfceAutorizada(venda) ? `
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
    const modalEl = document.getElementById('vendaModal');
    modalEl.addEventListener('hidden.bs.modal', function() {
        if (historicoDetalheId === Number(venda.id)) historicoDetalheId = null;
    }, { once: true });
    const vendaModal = new bootstrap.Modal(modalEl);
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

function rotuloStatusVenda(status, venda) {
    if (typeof vendaHistoricoCancelada === 'function' && vendaHistoricoCancelada(venda || { status })) {
        return 'Cancelada (não realizada)';
    }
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

function extrairMensagemErroResposta(dados, status) {
    return dados?.mensagem || dados?.error || `Erro ao cancelar venda (HTTP ${status}).`;
}

function cancelarVendaNaoFiscal(vendaId) {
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

        modal.hide();

        try {
            const resposta = await fetch(
                `${API_URL}/vendas/cancelar/${vendaId}`,
                {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'Authorization': `Bearer ${localStorage.getItem('token')}`
                    },
                    body: JSON.stringify(montarPayloadCancelamentoVenda(motivo))
                }
            );

            const dados = await resposta.json().catch(() => ({}));

            if (!resposta.ok || !dados.sucesso) {
                throw new Error(extrairMensagemErroResposta(dados, resposta.status));
            }

            showNotification(
                'Venda cancelada com sucesso.',
                'success'
            );

            loadVendas();

        } catch (error) {
            showNotification(
                error.message,
                'danger'
            );
        }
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

        alert(
`VENDA INTERNA: #${data.venda_id}
NFC-e SEFAZ: ${data.nfce_numero ? '#' + data.nfce_numero : 'Não emitida'}
SITUAÇÃO FISCAL: ${data.nfce_situacao_fiscal || 'DESCONHECIDA'}
STATUS DA TENTATIVA: ${data.nfce_status || 'Não informado'}

TEF:
Transação: ${data.tef_transacao_id || 'Não possui TEF'}
Adquirente: ${data.tef_adquirente || '-'}
Bandeira: ${data.tef_bandeira || '-'}
NSU: ${data.tef_nsu || '-'}
Autorização: ${data.tef_autorizacao || '-'}`
        );

    } catch (error) {
        console.error('Erro resumo venda:', error);
        showNotification(error.message || 'Erro ao buscar resumo.', 'danger');
    }
}
