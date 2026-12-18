let carrinho = [];
let produtosDisponiveis = [];
/** Feature flag MIP no PDV (Sprint 05). OFF = identificação local legada. */
let pdvMipHabilitado = true; // Sprint 09 — MIP é o motor oficial do PDV (sem flag)
let formaPagamentoSelecionada = null;
let clienteSelecionado = null;
let clientesResultados = [];
let vendaPrazoInfo = null;
let vendaEmProcessamento = false;
let pdvClockInterval = null;
let caixaAberto = false;
let pagamentoFiscalAtual = null;
let pagamentosMistos = [];
let formaPagamentoSelecionadaPDV = null;
/** TEF-CREDITO-UI-01 — parcelas escolhidas no modal do crédito simples (1–12). */
let parcelasCreditoSelecionadasPDV = 1;
/** Valor recebido em dinheiro (modal de troco) — fonte oficial para persistência/cupom */
let valorRecebidoDinheiroPDV = null;
let supervisorAuthToken = null;
let terminalId = null;
let terminalHostname = null;
/** Escolha explícita do operador: emitir NFC-e nesta venda (null = ainda não definido). */
let pdvEmitirFiscalNaVenda = null;
let pdvChaveIdempotenciaVenda = null;
let pdvAssinaturaIdempotenciaVenda = null;

function novaChaveIdempotenciaVenda() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
        return `pdv-venda-${window.crypto.randomUUID()}`;
    }
    if (window.crypto && typeof window.crypto.getRandomValues === 'function') {
        const bytes = new Uint8Array(16);
        window.crypto.getRandomValues(bytes);
        return `pdv-venda-${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`;
    }
    return `pdv-venda-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function anexarChaveIdempotenciaVenda(payload) {
    const { idempotency_key: chaveInformada, ...payloadBase } = payload;
    const assinatura = JSON.stringify(payloadBase);
    if (chaveInformada && !pdvChaveIdempotenciaVenda) {
        pdvChaveIdempotenciaVenda = chaveInformada;
        pdvAssinaturaIdempotenciaVenda = assinatura;
    }
    if (!pdvChaveIdempotenciaVenda || pdvAssinaturaIdempotenciaVenda !== assinatura) {
        pdvChaveIdempotenciaVenda = novaChaveIdempotenciaVenda();
        pdvAssinaturaIdempotenciaVenda = assinatura;
    }
    return { ...payloadBase, idempotency_key: pdvChaveIdempotenciaVenda };
}

function limparChaveIdempotenciaVenda() {
    pdvChaveIdempotenciaVenda = null;
    pdvAssinaturaIdempotenciaVenda = null;
}

function resetarContextoNovaVendaPdv() {
    limparChaveIdempotenciaVenda();
    window.__pdvVendaAguardandoTefId = null;
    window.__pdvSeqAguardaConfirmacaoMultiTef = null;
    if (typeof limparCpfConsumidorVendaPdv === 'function') {
        limparCpfConsumidorVendaPdv();
    } else if (typeof limparCpfPinpadVendaPdv === 'function') {
        limparCpfPinpadVendaPdv();
    } else {
        window.__pdvCpfConsumidorVenda = null;
        window.__pdvCpfPinpadIdentificacao = null;
    }
    if (typeof limparMarcaComposicaoSequencialEletronicaPdv === 'function') {
        limparMarcaComposicaoSequencialEletronicaPdv();
    }
    if (window.PdvSeqMultiTefProtecao
        && typeof window.PdvSeqMultiTefProtecao.limparHint === 'function') {
        window.PdvSeqMultiTefProtecao.limparHint();
    }
    if (window.PdvPix07RecuperacaoVenda
        && typeof window.PdvPix07RecuperacaoVenda.limparRecuperacao === 'function') {
        window.PdvPix07RecuperacaoVenda.limparRecuperacao();
    } else {
        window.__pdvPix07Recuperacao = null;
    }
}

/** Expõe o carrinho para módulos PDV (entrega, widgets) — `let` não cria window.carrinho. */
function sincronizarCarrinhoGlobalPdv() {
    window.carrinho = carrinho;
}
window.obterCarrinhoPdv = function obterCarrinhoPdv() {
    return carrinho;
};
sincronizarCarrinhoGlobalPdv();

const PDV_VENDA_ABERTA_PREFIXO = 'cds_pdv_venda_aberta';
const PDV_VENDA_ABERTA_TTL_MS = 36 * 60 * 60 * 1000;

function chaveVendaAbertaPdv() {
    let uid = 'anon';
    try {
        const user = JSON.parse(localStorage.getItem('user') || '{}');
        uid = user.id || user.username || 'anon';
    } catch (_) { /* ignore */ }
    return `${PDV_VENDA_ABERTA_PREFIXO}:${uid}`;
}

function snapshotVendaAbertaPdv() {
    const descontoEl = document.getElementById('descontoPdv');
    const acrescimoEl = document.getElementById('acrescimoPdv');
    const formaEl = document.getElementById('formaPagamentoPdv');
    const vendaIdPersistida = Number(
        (pdvSessaoPagamentoSequencial
            && typeof pdvSessaoPagamentoSequencial.obterVendaId === 'function'
            && pdvSessaoPagamentoSequencial.obterVendaId())
        || window.__pdvVendaAguardandoTefId
        || 0
    ) || null;
    const fase = (vendaIdPersistida || (typeof document !== 'undefined'
        && document.getElementById('modalPagamentoPDV')
        && document.getElementById('modalPagamentoPDV').classList.contains('show')))
        ? 'recebimento'
        : 'carrinho';
    return {
        v: 2,
        ts: Date.now(),
        carrinho: Array.isArray(carrinho) ? carrinho : [],
        clienteSelecionado: clienteSelecionado || null,
        formaPagamentoSelecionada: formaPagamentoSelecionada || null,
        vendaPrazoInfo: vendaPrazoInfo || null,
        pdvEmitirFiscalNaVenda: pdvEmitirFiscalNaVenda,
        pagamentosMistos: Array.isArray(pagamentosMistos) ? pagamentosMistos : [],
        desconto: descontoEl ? Number(descontoEl.value) || 0 : 0,
        acrescimo: acrescimoEl ? Number(acrescimoEl.value) || 0 : 0,
        formaPagamentoPdv: formaEl ? formaEl.value : '',
        pdvTipoVenda: window.pdvTipoVenda || 'BALCAO',
        pdvEntregaConfigurada: window.pdvEntregaConfigurada === true,
        vendaId: vendaIdPersistida,
        fase,
        // DESTAXA-CPF-04 — CPF único da venda (mesmo campo fiscal cpf_cnpj_nota)
        cpf_cnpj_nota: (typeof obterCpfConsumidorVendaPdv === 'function'
            ? obterCpfConsumidorVendaPdv()
            : null) || window.__pdvCpfConsumidorVenda || null
    };
}

function persistirVendaAbertaPdv() {
    try {
        if (typeof localStorage === 'undefined') return;
        const snap = snapshotVendaAbertaPdv();
        if (!Array.isArray(snap.carrinho) || snap.carrinho.length === 0) {
            localStorage.removeItem(chaveVendaAbertaPdv());
            return;
        }
        localStorage.setItem(chaveVendaAbertaPdv(), JSON.stringify(snap));
    } catch (_) { /* quota / modo privado */ }
}

function limparVendaAbertaPersistidaPdv() {
    try {
        if (typeof localStorage !== 'undefined') {
            localStorage.removeItem(chaveVendaAbertaPdv());
        }
    } catch (_) { /* ignore */ }
}

function restaurarVendaAbertaPdv() {
    if (Array.isArray(carrinho) && carrinho.length > 0) return false;
    try {
        const raw = localStorage.getItem(chaveVendaAbertaPdv());
        if (!raw) return false;
        const snap = JSON.parse(raw);
        if (!snap || !Array.isArray(snap.carrinho) || snap.carrinho.length === 0) {
            limparVendaAbertaPersistidaPdv();
            return false;
        }
        if (snap.ts && (Date.now() - Number(snap.ts)) > PDV_VENDA_ABERTA_TTL_MS) {
            limparVendaAbertaPersistidaPdv();
            return false;
        }
        carrinho = snap.carrinho;
        if (Array.isArray(carrinho)) {
            carrinho.forEach((item) => {
                if (!item || typeof item !== 'object') return;
                if (typeof PDVItemCompositionService !== 'undefined'
                    && typeof PDVItemCompositionService.garantirLinhaId === 'function') {
                    PDVItemCompositionService.garantirLinhaId(item);
                } else if (!item.linha_id) {
                    item.linha_id = 'L' + Date.now() + '_' + Math.floor(Math.random() * 1e6);
                }
            });
        }
        clienteSelecionado = snap.clienteSelecionado || null;
        formaPagamentoSelecionada = snap.formaPagamentoSelecionada || null;
        vendaPrazoInfo = snap.vendaPrazoInfo || null;
        pdvEmitirFiscalNaVenda = snap.pdvEmitirFiscalNaVenda != null ? snap.pdvEmitirFiscalNaVenda : null;
        pagamentosMistos = Array.isArray(snap.pagamentosMistos) ? snap.pagamentosMistos : [];
        if (snap.cpf_cnpj_nota || snap.cpfConsumidor) {
            const doc = String(snap.cpf_cnpj_nota || snap.cpfConsumidor || '').replace(/\D/g, '');
            if (doc.length === 11) {
                window.__pdvCpfConsumidorVenda = doc;
                window.__pdvCpfPinpadIdentificacao = doc;
            }
        }
        window.__cdsPdvSnapshotRestaurado = snap;
        sincronizarCarrinhoGlobalPdv();
        return true;
    } catch (_) {
        return false;
    }
}

function aplicarUiVendaRestauradaPdv() {
    const snap = window.__cdsPdvSnapshotRestaurado;
    if (!snap) return;
    window.__cdsPdvSnapshotRestaurado = null;
    if (snap.desconto != null && $('#descontoPdv').length) {
        $('#descontoPdv').val(snap.desconto);
    }
    if (snap.acrescimo != null && $('#acrescimoPdv').length) {
        $('#acrescimoPdv').val(snap.acrescimo);
    }
    if (snap.formaPagamentoPdv && $('#formaPagamentoPdv').length) {
        $('#formaPagamentoPdv').val(snap.formaPagamentoPdv);
    }
    if (snap.clienteSelecionado) {
        clienteSelecionado = snap.clienteSelecionado;
        if (typeof selecionarCliente === 'function') {
            selecionarCliente(snap.clienteSelecionado);
        }
    }
    if (snap.pdvTipoVenda) {
        window.pdvTipoVenda = snap.pdvTipoVenda;
    }
    if (snap.pdvEntregaConfigurada && window.PdvVendaEntrega) {
        window.pdvEntregaConfigurada = true;
        if (typeof PdvVendaEntrega.atualizarBotaoEntrega === 'function') {
            PdvVendaEntrega.atualizarBotaoEntrega();
        }
    }
    if (typeof obterCpfConsumidorVendaPdv === 'function' && obterCpfConsumidorVendaPdv()
        && typeof atualizarBadgeCpfConsumidorPdv === 'function') {
        atualizarBadgeCpfConsumidorPdv(obterCpfConsumidorVendaPdv());
    }
    calcularTotal();
    showNotification('Venda em andamento restaurada.', 'info');
}

window.persistirVendaAbertaPdv = persistirVendaAbertaPdv;

function motorPrecoAtacadoDisponivel() {
    return typeof MotorPrecoAtacado !== 'undefined';
}

function obterPrecoBaseItemPdv(item, produto) {
    const vendaUnidade = item && itemVendaPorUnidade(item);
    if (vendaUnidade) {
        return Number(item?.preco_base || produto?.preco_unidade || item?.preco_unitario || 0);
    }
    return Number(item?.preco_base || produto?.preco_venda || item?.preco_unitario || 0);
}

function aplicarCalculoMotorItemPdv(item, opcoes = {}) {
    if (!motorPrecoAtacadoDisponivel()) {
        throw new Error('MotorPrecoAtacado indisponível');
    }
    const produto = produtosDisponiveis.find((p) => Number(p.id) === Number(item.id));
    const precoBase = Number(opcoes.precoOriginal ?? obterPrecoBaseItemPdv(item, produto));
    const qtd = Number(opcoes.quantidade ?? item.quantidade ?? 0);
    let calc;

    if (opcoes.precoUnitarioInformado != null && Number.isFinite(Number(opcoes.precoUnitarioInformado))) {
        calc = MotorPrecoAtacado.calcularLinhaPrecoUnitarioInformado({
            precoOriginal: precoBase,
            quantidade: qtd,
            precoUnitarioInformado: Number(opcoes.precoUnitarioInformado)
        });
    } else {
        calc = MotorPrecoAtacado.calcularLinhaDescontoPercentual({
            precoOriginal: precoBase,
            quantidade: qtd,
            percentualDesconto: Number(opcoes.percentualDesconto ?? item.desconto_percentual ?? 0)
        });
    }

    item.preco_base = precoBase;
    item.preco_unitario = calc.precoUnitarioInterno;
    item.desconto_percentual = calc.percentualDesconto;
    item.desconto_valor = Number(MotorPrecoAtacado.arredondarMoeda(calc.valorDesconto || 0));
    item.subtotal = calc.totalInterno;
    item.subtotal_exibicao = calc.total;
    return calc;
}

function operadorPodeAplicarDescontoSemSenha() {
    if (typeof usuarioEhSupervisor === 'function') {
        return usuarioEhSupervisor();
    }
    try {
        const u = JSON.parse(localStorage.getItem('user') || '{}');
        const perfil = String(u.perfil || u.nivel || '').trim().toUpperCase();
        return u.role === 'admin' || ['SUPER_ADMIN', 'ADMIN', 'SUPERVISOR'].includes(perfil);
    } catch (_) {
        return false;
    }
}

function vendaTemDescontoManualPdv() {
    const descontoVenda = Math.max(0, Number($('#descontoPdv').val()) || 0);
    if (descontoVenda > 0) return true;
    return (carrinho || []).some((item) => Number(item.desconto_manual || 0) === 1
        && Number(item.desconto_valor || item.desconto_percentual || 0) > 0);
}

/**
 * Descontos manuais: ADMIN/SUPERVISOR/SUPER_ADMIN aplicam direto;
 * demais operadores precisam de senha de administrador/supervisor.
 */
function garantirAutorizacaoDesconto(onAuthorized, onCancel) {
    if (operadorPodeAplicarDescontoSemSenha() || supervisorAuthToken) {
        if (typeof onAuthorized === 'function') onAuthorized();
        return;
    }
    mostrarModalAutorizacaoSupervisor(onAuthorized, onCancel);
}

function obterDescontoValorItemPdv(item, produto) {
    if (item == null) return 0;
    if (item.desconto_valor != null && Number.isFinite(Number(item.desconto_valor))) {
        return Math.max(0, Math.round(Number(item.desconto_valor) * 100) / 100);
    }
    const precoBase = obterPrecoBaseItemPdv(item, produto);
    const qtd = Number(item.quantidade || 0);
    const pct = Number(item.desconto_percentual || 0);
    const bruto = precoBase * qtd;
    const valor = bruto > 0 ? (bruto * pct) / 100 : 0;
    return Math.max(0, Math.round(valor * 100) / 100);
}

function precoUnitarioExibicaoItemPdv(item) {
    if (motorPrecoAtacadoDisponivel()) {
        return MotorPrecoAtacado.formatarPrecoExibicao(item.preco_unitario).toFixed(2);
    }
    return Number(item.preco_unitario || 0).toFixed(2);
}

function sincronizarTerminalGlobalsPdv() {
    window.terminalId = terminalId;
    window.terminalHostname = terminalHostname;
    window.terminalNome = terminalNome;
}
function obterTerminalIdPdv() {
    if (Number.isInteger(terminalId) && terminalId > 0) {
        return terminalId;
    }
    if (Number.isInteger(window.terminalId) && window.terminalId > 0) {
        return window.terminalId;
    }
    return null;
}

function parseValorMonetarioPdv(valor) {
    if (typeof window.CdsPoliticaMonetaria?.parseMoedaBr === 'function') {
        return window.CdsPoliticaMonetaria.parseMoedaBr(valor);
    }
    if (valor == null || valor === '') return 0;
    if (typeof valor === 'number') return Number.isFinite(valor) ? valor : 0;
    const texto = String(valor).trim().replace(/\s/g, '');
    const temVirgula = texto.includes(',');
    const temPonto = texto.includes('.');
    let normalizado = texto;
    if (temVirgula && temPonto) {
        normalizado = texto.lastIndexOf(',') > texto.lastIndexOf('.')
            ? texto.replace(/\./g, '').replace(',', '.')
            : texto.replace(/,/g, '');
    } else if (temVirgula) {
        normalizado = texto.replace(',', '.');
    }
    const n = Number(normalizado);
    return Number.isFinite(n) ? n : 0;
}

/**
 * Valor entregue em dinheiro: prioriza o confirmado no modal de troco,
 * depois o campo da sidebar e campos legados.
 */
function obterValorRecebidoDinheiroPdv() {
    if (valorRecebidoDinheiroPDV != null && Number(valorRecebidoDinheiroPDV) > 0) {
        return Number(valorRecebidoDinheiroPDV);
    }
    const candidatos = [
        $('#valorRecebidoPDV').val(),
        $('#valorRecebido').val(),
        $('#valor-recebido').val(),
        $('#nao-fiscal-valor-recebido').val()
    ];
    for (const c of candidatos) {
        const n = parseValorMonetarioPdv(c);
        if (n > 0) return n;
    }
    return 0;
}

function registrarValorRecebidoDinheiroPdv(valor, totalVenda) {
    const recebido = parseValorMonetarioPdv(valor);
    const total = parseValorMonetarioPdv(totalVenda);
    valorRecebidoDinheiroPDV = recebido;
    if ($('#valorRecebidoPDV').length) {
        $('#valorRecebidoPDV').val(recebido > 0 ? recebido.toFixed(2) : '');
    }
    if (typeof calcularTrocoPDV === 'function') {
        try { calcularTrocoPDV(); } catch (_) { /* ignore */ }
    }
    const troco = recebido > total ? Math.round((recebido - total) * 100) / 100 : 0;
    return { valor_recebido: recebido, troco };
}

function getTerminalRequestData(body = {}, fallback = {}) {
    const id = obterTerminalIdPdv()
        || Number(fallback.terminal_id || fallback.terminalId || 0)
        || null;
    if (Number.isInteger(id) && id > 0) {
        body.terminal_id = id;
        if (!Number.isInteger(terminalId) || terminalId <= 0) {
            terminalId = id;
            sincronizarTerminalGlobalsPdv();
        }
    }
    const sessaoId = Number(
        body.caixa_sessao_id
        || fallback.caixa_sessao_id
        || fallback.caixaSessaoId
        || 0
    );
    if (Number.isInteger(sessaoId) && sessaoId > 0 && body.caixa_sessao_id == null) {
        body.caixa_sessao_id = sessaoId;
    }
    const operadorId = Number(
        body.operador_id
        || fallback.operador_id
        || fallback.operadorId
        || 0
    );
    if (Number.isInteger(operadorId) && operadorId > 0 && body.operador_id == null) {
        body.operador_id = operadorId;
    }
    return body;
}

/** Garante terminal registrado antes de rotas PDV multi-caixa; aceita fallback da venda. */
async function garantirPayloadCaixaPdv(body = {}, fallback = {}) {
    if (!obterTerminalIdPdv() && typeof autoRegistrarTerminal === 'function') {
        try {
            await autoRegistrarTerminal();
        } catch (_) { /* fallback abaixo */ }
    }
    return getTerminalRequestData({ ...body }, fallback || {});
}

function getTerminalRequestQuery(params = {}) {
    const id = obterTerminalIdPdv();
    if (id) {
        params.terminal_id = id;
    }
    return params;
}

function buildTerminalQueryString(params = {}) {
    const query = getTerminalRequestQuery(params);
    const search = new URLSearchParams(query).toString();
    return search ? `?${search}` : '';
}

function normalizarTexto(texto) {
    return String(texto || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .normalize('NFC')
        .toLowerCase();
}

// Buscar promoção ativa de um produto
async function buscarPromocaoAtivaProduto(produtoId) {
    try {
        const response = await fetch(`${API_URL}/produtos/${produtoId}/promocao-ativa`, {
            method: 'GET',
            headers: {
                Authorization: 'Bearer ' + (localStorage.getItem('token') || '')
            }
        });

        if (!response.ok) return null;
        const promocao = await response.json();
        return promocao;
    } catch (e) {
        console.warn(`Erro ao buscar promoção para produto ${produtoId}:`, e);
        return null;
    }
}

function normalizarProdutoPdvLista(produtos) {
    return Array.isArray(produtos) ? produtos.map(p => ({
        ...p,
        saldo_fiscal: Number(p.saldo_fiscal ?? 0),
        saldo_nao_fiscal: Number(p.saldo_nao_fiscal ?? 0),
        estoque_atual: (Number(p.saldo_fiscal ?? 0) + Number(p.saldo_nao_fiscal ?? 0))
            || Number(p.estoque_atual || 0),
        preco_venda: Number(p.preco_venda || 0),
        ncm: String(p.ncm != null ? p.ncm : '').trim(),
        permite_venda_unidade: Number(p.permite_venda_unidade ?? 0) === 1 ? 1 : 0,
        peso_medio_unidade: Number(p.peso_medio_unidade ?? 0),
        preco_unidade: Number(p.preco_unidade ?? 0)
    })) : [];
}

function produtoPermiteEscolhaVendaUnidade(produto) {
    return produtoUsaConversaoUnidadesPdv(produto)
        && Number(produto?.permite_venda_unidade ?? 0) === 1;
}

const TIPO_VENDA_PESO = 'PESO';
const TIPO_VENDA_UNIDADE = 'UNIDADE';

/** UX-01 — destaque visual do carrinho (somente UI) */
let pdvLinhaDestaqueIndex = null;
let pdvLinhaDestaqueTimer = null;
let pdvTotalAnimIndex = null;
let pdvTotalAnimTimer = null;

function destacarLinhaCarrinho(index) {
    if (index == null || index < 0) return;
    pdvLinhaDestaqueIndex = Number(index);
    if (pdvLinhaDestaqueTimer) clearTimeout(pdvLinhaDestaqueTimer);
    pdvLinhaDestaqueTimer = setTimeout(() => {
        pdvLinhaDestaqueIndex = null;
        $('#tabelaItensVendaPdv tr.pdv-item-recem').removeClass('pdv-item-recem');
    }, 2000);
}

function animarTotalLinhaCarrinho(index) {
    if (index == null || index < 0) return;
    pdvTotalAnimIndex = Number(index);
    if (pdvTotalAnimTimer) clearTimeout(pdvTotalAnimTimer);
    pdvTotalAnimTimer = setTimeout(() => {
        pdvTotalAnimIndex = null;
        $('#tabelaItensVendaPdv .pdv-total-flash').removeClass('pdv-total-flash');
    }, 700);
}

function normalizarTipoVendaItem(item) {
    const tipo = String(item?.tipo_venda || '').toUpperCase();
    if (tipo === TIPO_VENDA_UNIDADE) return TIPO_VENDA_UNIDADE;
    if (tipo === TIPO_VENDA_PESO) return TIPO_VENDA_PESO;
    if (item?.modo_venda === 'unidade') return TIPO_VENDA_UNIDADE;
    return TIPO_VENDA_PESO;
}

function tipoVendaEhUnidade(tipoVenda) {
    const tipo = String(tipoVenda || '').toUpperCase();
    return tipo === TIPO_VENDA_UNIDADE || tipoVenda === 'unidade';
}

function itemVendaPorUnidade(item) {
    return normalizarTipoVendaItem(item) === TIPO_VENDA_UNIDADE;
}

function apresentacaoVendaSelecionada(opcoes) {
    const ap = opcoes?.apresentacaoVenda;
    if (!ap || Number(ap.ativa ?? 1) !== 1 || Number(ap.venda ?? 1) !== 1) return null;
    const fator = Number(ap.quantidade || ap.quantidade_por_embalagem || 0);
    if (!(fator > 0)) return null;
    return {
        apresentacao_id: ap.id || null,
        fator_conversao: fator,
        unidade_comercial: ap.tipo || ap.unidade_comercial || '',
        unidade_base: ap.unidade || ''
    };
}

function obterQuantidadeEstoqueParaVenda(produto, quantidadeVenda, tipoVenda = TIPO_VENDA_PESO) {
    if (tipoVendaEhUnidade(tipoVenda)) {
        const pesoMedio = Number(produto?.peso_medio_unidade ?? 0);
        return Number(quantidadeVenda || 0) * pesoMedio;
    }
    return Number(quantidadeVenda || 0);
}

function formatarVendaUnidadeConsulta(produto) {
    if (!produtoUsaConversaoUnidadesPdv(produto)) {
        return 'NÃO';
    }
    return Number(produto?.permite_venda_unidade ?? 0) === 1 ? 'SIM' : 'NÃO';
}

function obterPrecoVendaConsultaPdv(produto) {
    const preco = Number(produto?.preco_venda || 0);
    const temPromocao = produto?.tem_promocao === 1 || produto?.tem_promocao === true;
    const precoPromocional = Number(produto?.preco_promocional || 0);
    return temPromocao && precoPromocional > 0 ? precoPromocional : preco;
}

function formatarPrecoUnidadeConsulta(produto) {
    const precoUnidade = Number(produto?.preco_unidade ?? 0);
    if (Number(produto?.permite_venda_unidade ?? 0) === 1 && precoUnidade > 0) {
        return formatCurrency(precoUnidade);
    }
    const precoVenda = obterPrecoVendaConsultaPdv(produto);
    return precoVenda > 0 ? formatCurrency(precoVenda) : formatCurrency(0);
}

function formatarPesoKgPdv(valor) {
    const n = Math.round(Number(valor || 0) * 1000) / 1000;
    return n.toFixed(3).replace('.', ',');
}

function montarPreviewCalculoVendaUnidade(produto, quantidadeUnidades) {
    const qtd = Math.max(0, Math.round(Number(quantidadeUnidades || 0)));
    const pesoMedio = Number(produto?.peso_medio_unidade ?? 0);
    const precoUnidade = Number(produto?.preco_unidade ?? 0);
    return {
        qtd,
        pesoMedio,
        pesoTotalKg: qtd * pesoMedio,
        precoUnidade,
        valorTotal: qtd * precoUnidade
    };
}

function renderTextoPreviewEstoqueKg(produto, quantidadeUnidades) {
    const calc = montarPreviewCalculoVendaUnidade(produto, quantidadeUnidades);
    if (calc.qtd <= 0 || calc.pesoMedio <= 0) {
        return '—';
    }
    return `${calc.qtd} × ${formatarPesoKgPdv(calc.pesoMedio)} = ${formatarPesoKgPdv(calc.pesoTotalKg)} kg`;
}

function renderTextoPreviewValorUnidade(produto, quantidadeUnidades) {
    const calc = montarPreviewCalculoVendaUnidade(produto, quantidadeUnidades);
    if (calc.qtd <= 0 || calc.precoUnidade <= 0) {
        return '—';
    }
    return `${calc.qtd} × ${formatCurrency(calc.precoUnidade)} = ${formatCurrency(calc.valorTotal)}`;
}

function atualizarPreviewVendaUnidadeModal(produto) {
    const input = document.getElementById('inputQuantidadeProduto');
    if (!input) return;

    const qtd = Math.max(0, Math.round(Number(parseQuantidadePdv(input.value) || 0)));
    const elKg = document.getElementById('previewVendaUnidadeKg');
    const elValor = document.getElementById('previewVendaUnidadeValor');

    if (elKg) {
        elKg.textContent = renderTextoPreviewEstoqueKg(produto, qtd);
    }
    if (elValor) {
        elValor.textContent = renderTextoPreviewValorUnidade(produto, qtd);
    }
}

function pdvModoFiscalQueryParam() {
    return pdvModoFiscalAtivo() ? '1' : '0';
}

/** B = item_fiscal explícito 0. Ausência/null segue o padrão A (COALESCE=1). */
function pdvProdutoEhNaoFiscal(produto) {
    if (!produto) return false;
    const bruto = produto.item_fiscal;
    if (bruto === undefined || bruto === null || bruto === '') return false;
    return Number(bruto) === 0;
}

function pdvProdutoPermitidoNoModoAtual(produto) {
    return !!produto;
}

function filtrarCatalogoPdvModoAtual(lista) {
    return (Array.isArray(lista) ? lista : []).filter(pdvProdutoPermitidoNoModoAtual);
}

function urlProdutosPdv() {
    return `${API_URL}/produtos?modo_fiscal=0`;
}

function sincronizarProdutosDisponiveisGlobal() {
    window.produtosDisponiveis = produtosDisponiveis;
}

let catalogoVersaoPdvAtual = null;

function definirCatalogoPdv(produtos) {
    produtosDisponiveis = filtrarCatalogoPdvModoAtual(normalizarProdutoPdvLista(produtos));
    sincronizarProdutosDisponiveisGlobal();
    const maxId = (produtosDisponiveis || []).reduce((m, p) => Math.max(m, Number(p.id) || 0), 0);
    catalogoVersaoPdvAtual = String(maxId);
}

function produtoCatalogoPdvOperacional(produto) {
    if (!produto || produto.id == null) return false;
    return Object.prototype.hasOwnProperty.call(produto, 'estoque_atual')
        || Object.prototype.hasOwnProperty.call(produto, 'saldo_fiscal')
        || Object.prototype.hasOwnProperty.call(produto, 'controla_estoque');
}

/** Total operacional F+NF (busca/F1 não pode tratar como 0 se houver qualquer saldo). */
function pdvTotalSaldosProduto(produto) {
    const fiscal = Number(produto?.saldo_fiscal ?? 0);
    const naoFiscal = Number(produto?.saldo_nao_fiscal ?? 0);
    const soma = fiscal + naoFiscal;
    if (soma > 1e-9) return soma;
    return Number(produto?.estoque_atual ?? 0);
}

/**
 * Busca F1/MIB às vezes devolve saldos zerados. Não pode sobrescrever
 * catálogo que já tem F ou NF positivo — exceto quando o incoming vem de
 * GET /produtos/:id (saldosOficiais), cujo zero é real (ex.: após baixa).
 */
function mesclarProdutoCatalogoPdv(existente, incoming, opcoes = {}) {
    if (!existente) return incoming;
    if (!incoming) return existente;
    const base = { ...existente, ...incoming };
    const totalIn = pdvTotalSaldosProduto(incoming);
    const totalEx = pdvTotalSaldosProduto(existente);
    if (opcoes && opcoes.saldosOficiais === true) {
        base.saldo_fiscal = Number(incoming.saldo_fiscal ?? 0);
        base.saldo_nao_fiscal = Number(incoming.saldo_nao_fiscal ?? 0);
        base.estoque_atual = base.saldo_fiscal + base.saldo_nao_fiscal;
        base.reservado_fiscal = Number(incoming.reservado_fiscal ?? existente.reservado_fiscal ?? 0);
        base.reservado_nao_fiscal = Number(incoming.reservado_nao_fiscal ?? existente.reservado_nao_fiscal ?? 0);
    } else if (totalIn <= 1e-9 && totalEx > 1e-9) {
        base.saldo_fiscal = Number(existente.saldo_fiscal ?? 0);
        base.saldo_nao_fiscal = Number(existente.saldo_nao_fiscal ?? 0);
        base.estoque_atual = Number(existente.estoque_atual ?? totalEx);
    } else if (totalIn > 1e-9) {
        base.saldo_fiscal = Number(incoming.saldo_fiscal ?? 0);
        base.saldo_nao_fiscal = Number(incoming.saldo_nao_fiscal ?? 0);
        base.estoque_atual = totalIn;
        if (incoming.reservado_fiscal !== undefined || incoming.reservado_nao_fiscal !== undefined) {
            base.reservado_fiscal = Number(incoming.reservado_fiscal ?? existente.reservado_fiscal ?? 0);
            base.reservado_nao_fiscal = Number(incoming.reservado_nao_fiscal ?? existente.reservado_nao_fiscal ?? 0);
        }
    }
    return base;
}

function upsertProdutoNoCatalogoPdv(produto, opcoes = {}) {
    if (!produto || produto.id == null) return null;
    const [normalizado] = normalizarProdutoPdvLista([produto]);
    const lista = Array.isArray(produtosDisponiveis) ? produtosDisponiveis.slice() : [];
    const idx = lista.findIndex((p) => Number(p.id) === Number(normalizado.id));
    if (!pdvProdutoPermitidoNoModoAtual(normalizado)) {
        if (idx >= 0) {
            lista.splice(idx, 1);
            produtosDisponiveis = lista;
            sincronizarProdutosDisponiveisGlobal();
        }
        return null;
    }
    if (idx >= 0) {
        const [mesclado] = normalizarProdutoPdvLista([
            mesclarProdutoCatalogoPdv(lista[idx], normalizado, opcoes)
        ]);
        lista[idx] = mesclado;
    } else {
        lista.unshift(normalizado);
    }
    produtosDisponiveis = lista;
    sincronizarProdutosDisponiveisGlobal();
    const maxId = lista.reduce((m, p) => Math.max(m, Number(p.id) || 0), 0);
    if (maxId > Number(catalogoVersaoPdvAtual || 0)) {
        catalogoVersaoPdvAtual = String(maxId);
    }
    return lista[idx >= 0 ? idx : 0];
}

function refletirPrecosAtualizadosNoCatalogoPdv(itens) {
    for (const item of Array.isArray(itens) ? itens : []) {
        if (item?.atualizar_preco_cadastro !== true || String(item.tipo_preco || '').toLowerCase() === 'atacado') {
            continue;
        }
        const produto = produtosDisponiveis.find((p) => Number(p.id) === Number(item.produto_id));
        if (!produto) continue;

        const campo = String(item.tipo_venda || '').toUpperCase() === TIPO_VENDA_UNIDADE
            ? 'preco_unidade'
            : 'preco_venda';
        const atualizado = { ...produto, [campo]: Number(item.preco_unitario) };
        upsertProdutoNoCatalogoPdv(atualizado);
        if (window.CdsCatalogoProdutoSync
            && typeof window.CdsCatalogoProdutoSync.publicarProdutoSalvo === 'function') {
            window.CdsCatalogoProdutoSync.publicarProdutoSalvo(atualizado);
        }
    }
}

let recarregarCatalogoPdvInflight = null;
let recarregarCatalogoPdvTimer = null;

function recarregarCatalogoPdv(opcoes = {}) {
    if (recarregarCatalogoPdvInflight && opcoes.forcar !== true) {
        return recarregarCatalogoPdvInflight;
    }
    if (recarregarCatalogoPdvInflight && opcoes.forcar === true) {
        recarregarCatalogoPdvInflight.abort();
    }

    const requisicao = $.ajax({
        url: urlProdutosPdv(),
        method: 'GET',
        cache: false
    }).done(function (produtos) {
        definirCatalogoPdv(produtos);
    }).always(function () {
        if (recarregarCatalogoPdvInflight === requisicao) {
            recarregarCatalogoPdvInflight = null;
        }
    });
    recarregarCatalogoPdvInflight = requisicao;
    return requisicao;
}

function atualizarPdvAposModoFiscal() {
    const atualizarResultadosVisiveis = function () {
        if (typeof atualizarCarrinho === 'function') {
            atualizarCarrinho();
        }

        const resultados = $('#resultadoConsultaProdutosPDV');
        if (resultados.length && resultados.is(':visible')) {
            buscarProdutosConsultaPDV();
        }
    };

    const requisicao = typeof recarregarCatalogoPdv === 'function'
        ? recarregarCatalogoPdv({ forcar: true })
        : null;
    if (requisicao && typeof requisicao.done === 'function') {
        requisicao.done(atualizarResultadosVisiveis);
    } else {
        atualizarResultadosVisiveis();
    }
}
window.atualizarPdvAposModoFiscal = atualizarPdvAposModoFiscal;

function agendarRecarregarCatalogoPdv() {
    clearTimeout(recarregarCatalogoPdvTimer);
    recarregarCatalogoPdvTimer = setTimeout(function () {
        recarregarCatalogoPdv();
    }, 250);
}

async function garantirProdutoNoCatalogoPdv(produtoOuId, opcoes = {}) {
    const id = produtoOuId && typeof produtoOuId === 'object'
        ? produtoOuId.id
        : produtoOuId;
    if (id == null || id === '') {
        return produtoOuId && typeof produtoOuId === 'object' ? produtoOuId : null;
    }

    const forcar = opcoes.forcarAtualizacao === true;
    const cached = encontrarProdutoPorIdPdv(id);
    const cacheComEstoque = cached
        && produtoCatalogoPdvOperacional(cached)
        && pdvTotalSaldosProduto(cached) > 1e-9;

    // Cache com saldos zerados (poluído pela busca F1) não serve — hidratar de novo.
    if (!forcar && cacheComEstoque && pdvProdutoPermitidoNoModoAtual(cached)) {
        return cached;
    }

    try {
        const token = localStorage.getItem('token') || '';
        const response = await fetch(`${API_URL}/produtos/${id}?modo_fiscal=0`, {
            method: 'GET',
            cache: 'no-store',
            headers: { Authorization: 'Bearer ' + token }
        });
        if (response.ok) {
            const completo = await response.json();
            if (completo && completo.id) {
                if (!pdvProdutoPermitidoNoModoAtual(completo)) {
                    return null;
                }
                upsertProdutoNoCatalogoPdv(completo, { saldosOficiais: true });
                return encontrarProdutoPorIdPdv(completo.id) || completo;
            }
        }
    } catch (err) {
        console.warn('[PDV] Falha ao hidratar produto recém-cadastrado:', err && err.message);
    }

    if (produtoOuId && typeof produtoOuId === 'object' && produtoOuId.id) {
        if (!pdvProdutoPermitidoNoModoAtual(produtoOuId)) {
            return null;
        }
        upsertProdutoNoCatalogoPdv(produtoOuId);
        return encontrarProdutoPorIdPdv(produtoOuId.id) || produtoOuId;
    }
    if (cached && !pdvProdutoPermitidoNoModoAtual(cached)) {
        return null;
    }
    return cached || null;
}

function inicializarSincronizacaoCatalogoPdv() {
    if (window.__cdsCatalogoPdvSyncInit) return;
    window.__cdsCatalogoPdvSyncInit = true;

    const aplicarProdutoSalvo = function (msg) {
        if (!msg || msg.tipo !== 'produto-salvo') return;
        if (msg.produto) {
            upsertProdutoNoCatalogoPdv(msg.produto);
            garantirProdutoNoCatalogoPdv(msg.produto);
        }
        agendarRecarregarCatalogoPdv();
    };

    if (window.CdsCatalogoProdutoSync && typeof CdsCatalogoProdutoSync.ouvir === 'function') {
        CdsCatalogoProdutoSync.ouvir(aplicarProdutoSalvo);
    }

    window.addEventListener('focus', function () {
        hidratarUltimoProdutoCatalogoPdv();
        agendarRecarregarCatalogoPdv();
        if (typeof currentPage === 'undefined' || currentPage === 'pdv') {
            focarCampoCodigo({ limpar: false });
        }
    });
    document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'visible') {
            hidratarUltimoProdutoCatalogoPdv();
            agendarRecarregarCatalogoPdv();
            if (typeof currentPage === 'undefined' || currentPage === 'pdv') {
                focarCampoCodigo({ limpar: false });
            }
        }
    });

    if (!window.__cdsCatalogoPdvPollTimer) {
        window.__cdsCatalogoPdvPollTimer = setInterval(verificarVersaoCatalogoPdv, 2500);
    }
}

function hidratarUltimoProdutoCatalogoPdv() {
    if (!window.CdsCatalogoProdutoSync || typeof CdsCatalogoProdutoSync.consumirUltimoProdutoSalvo !== 'function') {
        return;
    }
    const ultimo = CdsCatalogoProdutoSync.consumirUltimoProdutoSalvo();
    if (ultimo && ultimo.produto) {
        upsertProdutoNoCatalogoPdv(ultimo.produto);
        garantirProdutoNoCatalogoPdv(ultimo.produto);
    }
}

function verificarVersaoCatalogoPdv() {
    const token = localStorage.getItem('token') || '';
    if (!token || typeof API_URL === 'undefined') return;
    fetch(`${API_URL}/produtos/catalogo-versao?modo_fiscal=0`, {
        method: 'GET',
        cache: 'no-store',
        headers: { Authorization: 'Bearer ' + token }
    }).then(function (response) {
        if (!response.ok) return null;
        return response.json();
    }).then(function (data) {
        if (!data) return;
        const maxIdServidor = Number(data.max_id || 0);
        const maxIdLocal = Number(catalogoVersaoPdvAtual || 0);
        if (maxIdServidor > maxIdLocal) {
            catalogoVersaoPdvAtual = String(maxIdServidor);
            hidratarUltimoProdutoCatalogoPdv();
            recarregarCatalogoPdv();
        }
    }).catch(function () { /* offline */ });
}

window.upsertProdutoNoCatalogoPdv = upsertProdutoNoCatalogoPdv;
window.recarregarCatalogoPdv = recarregarCatalogoPdv;
window.garantirProdutoNoCatalogoPdv = garantirProdutoNoCatalogoPdv;
window.pdvPermitirTransferenciaNaoFiscalFiscal = pdvPermitirTransferenciaNaoFiscalFiscal;
window.pdvPermitirEditarPrecoUnitario = pdvPermitirEditarPrecoUnitario;

function loadPDV() {
    console.log('Carregando PDV...');

    inicializarContextoTerminalPdv();
    inicializarSincronizacaoCatalogoPdv();
    carregarFlagTransferenciaNaoFiscalFiscalPdv();
    carregarFlagEditarPrecoUnitarioPdv();
    const vendaSemEstoquePronta = carregarFlagVendaSemEstoquePdv();
    carregarFlagExigirNcmCadastroPdv();
    carregarFlagImprimirCupomPdv();
    carregarFlagComposicaoItensPdv();

    $.ajax({
        url: urlProdutosPdv(),
        method: 'GET',
        cache: false,
        success: function(produtos) {
            Promise.resolve(vendaSemEstoquePronta).then(function () {
                definirCatalogoPdv(produtos);
                console.log('[PDV] Identificação: MIP oficial → fallback legado');
                inicializarPDV();
            });
        },
        error: function(xhr) {
            console.error('Erro ao carregar produtos:', xhr);
            Promise.resolve(vendaSemEstoquePronta).then(function () {
                definirCatalogoPdv([]);
                inicializarPDV();
                showNotification('Erro ao carregar produtos do PDV.', 'danger');
            });
        }
    });
}

/**
 * Sprint 09 — flag global não controla mais o PDV (MIP é oficial).
 * Mantida como no-op compatível para chamadas legadas.
 * @returns {Promise<boolean>}
 */
function carregarFlagMipPdv() {
    pdvMipHabilitado = true;
    console.log('[PDV] MIP oficial (produto_identidade_enabled ignorada no PDV)');
    return Promise.resolve(true);
}

/**
 * Identifica produto via MIP (backend) — porta oficial do PDV.
 * Sprint EQUIPAMENTOS 03/RC1: etiqueta nunca vai completa ao MIP — só o PLU do Motor.
 * @param {string} codigo
 * @param {Object} [opcoes]
 * @param {boolean} [opcoes.aposMotorEquipamentos]
 * @returns {Promise<Object>}
 */
async function identificarProdutoViaMip(codigo, opcoes = {}) {
    const token = localStorage.getItem('token') || '';
    const contexto = { origem: 'pdv', modoFiscal: pdvModoFiscalAtivo() };

    if (!opcoes.aposMotorEquipamentos) {
        if (window.PDV_ETIQUETA_LAYOUT) {
            contexto.layoutStrategy = String(window.PDV_ETIQUETA_LAYOUT);
        }
        if (window.PDV_BALANCA_EQUIPAMENTO_ID) {
            contexto.equipamentoId = Number(window.PDV_BALANCA_EQUIPAMENTO_ID);
        }
    } else {
        contexto.origem = 'pdv_apos_motor_equipamentos';
        contexto.tipoEsperado = 'PLU';
    }

    const url = `${API_URL}/produtos/identificar`;
    const payloadEnviado = { codigo: String(codigo || '').trim(), contexto };

    const response = await fetch(url, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer ' + token
        },
        body: JSON.stringify(payloadEnviado)
    });

    const statusHttp = response.status;
    const body = await response.json().catch(function() { return {}; });

    if (!response.ok) {
        throw new Error(body.error || ('HTTP ' + statusHttp));
    }

    if (pdvModoFiscalAtivo() && pdvProdutoEhNaoFiscal(body.produto)) {
        return { ...body, encontrado: false, produto: null, produtoId: null, fallbackLegado: true };
    }

    return body;
}

/** RC1 — auditoria estruturada somente Homologação / Debug (nunca produção). */
function pdvAuditoriaEquipamentosHabilitada() {
    try {
        if (window.PDV_HOMOLOGACAO === true || window.PDV_DEBUG === true) return true;
        if (localStorage.getItem('pdv_homologacao') === '1') return true;
        if (localStorage.getItem('pdv_debug') === '1') return true;
        if (sessionStorage.getItem('pdv_homologacao') === '1') return true;
        if (sessionStorage.getItem('pdv_debug') === '1') return true;
    } catch (_) { /* ignore */ }
    return false;
}

function pdvAuditoriaEquipamentos(evento, dados) {
    if (!pdvAuditoriaEquipamentosHabilitada()) return;
    const registro = {
        canal: 'EQUIPAMENTOS_RC1',
        evento: String(evento || 'fluxo'),
        timestamp: new Date().toISOString(),
        ...dados
    };
    try {
        if (!Array.isArray(window.__PDV_AUDIT_EQUIPAMENTOS)) {
            window.__PDV_AUDIT_EQUIPAMENTOS = [];
        }
        window.__PDV_AUDIT_EQUIPAMENTOS.push(registro);
        if (window.__PDV_AUDIT_EQUIPAMENTOS.length > 100) {
            window.__PDV_AUDIT_EQUIPAMENTOS.shift();
        }
    } catch (_) { /* ignore */ }
    // eslint-disable-next-line no-console
    console.info('[PDV AUDIT EQUIPAMENTOS]', registro);
}

/**
 * Interpretação oficial da etiqueta no Motor de Equipamentos (RC1).
 * Sem layout ativo → mensagem amigável, sem interpretar.
 * @param {string} codigoEan13
 * @returns {Promise<Object>}
 */
async function interpretarEtiquetaViaMotorEquipamentos(codigoEan13) {
    const token = localStorage.getItem('token') || '';
    const payload = {
        codigo: String(codigoEan13 || '').replace(/\D/g, '')
    };
    if (window.PDV_BALANCA_EQUIPAMENTO_ID) {
        payload.equipamento_id = Number(window.PDV_BALANCA_EQUIPAMENTO_ID);
    }

    const t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();

    const response = await fetch(`${API_URL}/equipamentos/etiquetas/interpretar`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer ' + token
        },
        body: JSON.stringify(payload)
    });

    const body = await response.json().catch(function() { return {}; });
    const tempoTotalHttpMs = ((typeof performance !== 'undefined' && performance.now)
        ? performance.now()
        : Date.now()) - t0;

    if (!response.ok) {
        throw new Error(body.error || ('HTTP ' + response.status));
    }

    body._tempoHttpMotorMs = Number(tempoTotalHttpMs.toFixed(3));
    return body;
}

function encontrarProdutoPorIdPdv(produtoId) {
    return (produtosDisponiveis || []).find(function(p) {
        return Number(p.id) === Number(produtoId);
    }) || null;
}

// Auto-registrar terminal no backend (somente app PDV dedicado)
const HEARTBEAT_TERMINAL_MS = 2 * 60 * 1000;
const TIMEOUT_REGISTRO_TERMINAL_MS = 10000;
let intervaloHeartbeatTerminal = null;
let tentativasRegistroTerminal = 0;
let terminalNome = '';
let inicializacaoContextoTerminalPromise = null;
let inicializadorContextoTerminal = null;

function deveRegistrarTerminalPdv() {
    if (window.CDS_MODULE === 'pdv') return true;
    const path = String(window.location.pathname || '');
    return path === '/pdv' || path.startsWith('/pdv/');
}

function registrarTerminalOfflineSync() {
    if (!terminalHostname || !deveRegistrarTerminalPdv()) return;
    const url = `${API_URL}/terminais/auto/offline?hostname=${encodeURIComponent(terminalHostname)}&origem=pdv`;
    if (typeof navigator.sendBeacon === 'function') {
        navigator.sendBeacon(url);
        return;
    }
    fetch(url, { method: 'GET', keepalive: true }).catch(() => {});
}

if (!window.__cdsTerminalOfflineRegistrado) {
    window.__cdsTerminalOfflineRegistrado = true;
    window.addEventListener('pagehide', function () {
        persistirVendaAbertaPdv();
        registrarTerminalOfflineSync();
    });
    window.addEventListener('beforeunload', function () {
        persistirVendaAbertaPdv();
        registrarTerminalOfflineSync();
    });
}

function obterUsuarioLogadoPdv() {
    try {
        const user = JSON.parse(localStorage.getItem('user') || '{}');
        return {
            usuario_id: user.id || null,
            usuario_nome: String(user.nome || user.username || '').trim()
        };
    } catch (e) {
        return { usuario_id: null, usuario_nome: '' };
    }
}

function aguardarHostnameTerminalPdv(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function armazenarHostnameTerminalPdv(hostname) {
    terminalHostname = String(hostname || '').trim();
    if (!terminalHostname) return null;
    try {
        sessionStorage.setItem('cds_estacao_hostname', terminalHostname);
    } catch (error) {
        console.warn('Não foi possível armazenar o hostname da estação:', error.message);
    }
    sincronizarTerminalGlobalsPdv();
    return terminalHostname;
}

async function resolverHostnameTerminalPdv() {
    const emElectron = typeof estaEmElectron === 'function'
        ? estaEmElectron()
        : Boolean(window.electronAPI);

    for (let tentativa = 0; tentativa < 16; tentativa += 1) {
        if (window.electronAPI && typeof window.electronAPI.getTerminalInfo === 'function') {
            try {
                const info = window.electronAPI.getTerminalInfo();
                if (info && info.hostname) {
                    return armazenarHostnameTerminalPdv(info.hostname);
                }
            } catch (error) {
                console.warn('Não foi possível obter o hostname pelo preload:', error.message);
            }
        }

        if (typeof resolverHostnameEstacao === 'function') {
            try {
                const hostname = await resolverHostnameEstacao();
                if (hostname) return armazenarHostnameTerminalPdv(hostname);
            } catch (error) {
                console.warn('Não foi possível resolver o hostname da estação:', error.message);
            }
        }

        if (terminalHostname) return terminalHostname;
        if (!emElectron || tentativa === 15) break;
        tentativasRegistroTerminal = tentativa + 1;
        await aguardarHostnameTerminalPdv(500);
    }

    return null;
}

function requisitarRegistroTerminalPdv(hostname) {
    return new Promise((resolve, reject) => {
        const headers = {};
        const token = localStorage.getItem('token');
        if (token) headers.Authorization = `Bearer ${token}`;

        const usuario = obterUsuarioLogadoPdv();
        const requisicao = $.ajax({
            url: `${API_URL}/terminais/auto`,
            method: 'GET',
            timeout: TIMEOUT_REGISTRO_TERMINAL_MS,
            data: {
                hostname,
                origem: 'pdv',
                usuario_id: usuario.usuario_id || undefined,
                usuario_nome: usuario.usuario_nome || undefined
            },
            headers
        });

        requisicao.done(resolve);
        requisicao.fail((xhr, textStatus, errorThrown) => {
            const timeout = textStatus === 'timeout';
            const error = new Error(
                timeout
                    ? 'Tempo excedido ao registrar o terminal no backend.'
                    : `Falha ao registrar o terminal no backend (HTTP ${xhr.status || 0}).`
            );
            error.code = timeout
                ? 'TERMINAL_REGISTRO_TIMEOUT'
                : 'TERMINAL_REGISTRO_FALHOU';
            error.status = Number(xhr.status) || 0;
            if (errorThrown && !timeout) error.causa = String(errorThrown);
            reject(error);
        });
    });
}

function aplicarContextoTerminalPdv(contexto) {
    const terminal = contexto.terminal;
    terminalId = contexto.terminalId;
    terminalHostname = contexto.hostname;
    terminalNome = String(terminal.nome || terminal.hostname || '').trim();

    try {
        if (terminalHostname && !terminalHostname.startsWith('pdv-')) {
            localStorage.setItem('cds_pdv_hostname_preferido', terminalHostname);
        }
        if (contexto.caixaId) {
            localStorage.setItem('cds_pdv_caixa_id', String(contexto.caixaId));
        } else {
            localStorage.removeItem('cds_pdv_caixa_id');
        }
    } catch (error) {
        console.warn('Não foi possível atualizar o cache local do terminal:', error.message);
    }

    if (typeof atualizarContextoTerminalAtual === 'function') {
        atualizarContextoTerminalAtual(terminal);
    }
    sincronizarTerminalGlobalsPdv();
    console.info('[PDV] Terminal registrado:', {
        terminalId,
        caixaId: contexto.caixaId,
        hostname: terminalHostname
    });

    try {
        window.dispatchEvent(new CustomEvent('cds:terminal-registrado', {
            detail: { terminalId, caixaId: contexto.caixaId }
        }));
    } catch (error) {
        console.warn('Não foi possível publicar o contexto do terminal:', error.message);
    }
    if (typeof atualizarRotuloTerminalPdvSidebar === 'function') {
        atualizarRotuloTerminalPdvSidebar();
    }
    if (typeof verificarStatusCaixa === 'function') {
        verificarStatusCaixa();
    }
}

function limparContextoTerminalPdv() {
    terminalId = null;
    if (typeof atualizarContextoTerminalAtual === 'function') {
        atualizarContextoTerminalAtual(null);
    }
    sincronizarTerminalGlobalsPdv();
}

function obterInicializadorContextoTerminalPdv() {
    if (inicializadorContextoTerminal) return inicializadorContextoTerminal;
    if (!window.TerminalContextBootstrap) {
        throw new Error('O inicializador de contexto do terminal não foi carregado.');
    }

    inicializadorContextoTerminal = window.TerminalContextBootstrap.criarInicializador({
        resolverHostname: resolverHostnameTerminalPdv,
        registrarTerminal: requisitarRegistroTerminalPdv,
        aplicarContexto: aplicarContextoTerminalPdv,
        timeoutMs: TIMEOUT_REGISTRO_TERMINAL_MS
    });
    return inicializadorContextoTerminal;
}

function garantirHeartbeatTerminalPdv() {
    if (intervaloHeartbeatTerminal) return;
    intervaloHeartbeatTerminal = setInterval(() => {
        autoRegistrarTerminal();
    }, HEARTBEAT_TERMINAL_MS);
}

function autoRegistrarTerminal() {
    if (!deveRegistrarTerminalPdv()) {
        return Promise.resolve({ ok: false, code: 'MODULO_NAO_PDV' });
    }

    garantirHeartbeatTerminalPdv();
    try {
        return obterInicializadorContextoTerminalPdv().inicializar().then((contexto) => {
            tentativasRegistroTerminal = 0;
            return contexto;
        }).catch((error) => {
            limparContextoTerminalPdv();
            console.warn(
                '[PDV] Falha ao inicializar contexto do terminal:',
                error.code || 'TERMINAL_REGISTRO_FALHOU',
                error.message
            );
            return {
                ok: false,
                code: error.code || 'TERMINAL_REGISTRO_FALHOU',
                error
            };
        });
    } catch (error) {
        limparContextoTerminalPdv();
        console.error('[PDV] Falha ao preparar o inicializador do terminal:', error);
        return Promise.resolve({
            ok: false,
            code: 'TERMINAL_INICIALIZADOR_INDISPONIVEL',
            error
        });
    }
}

function inicializarContextoTerminalPdv() {
    if (!deveRegistrarTerminalPdv()) {
        return Promise.resolve({ ok: false, code: 'MODULO_NAO_PDV' });
    }
    if (!inicializacaoContextoTerminalPromise) {
        inicializacaoContextoTerminalPromise = autoRegistrarTerminal();
    }
    return inicializacaoContextoTerminalPromise;
}
window.inicializarContextoTerminalPdv = inicializarContextoTerminalPdv;

function terminalPdvRegistrado() {
    return Number.isInteger(terminalId) && terminalId > 0;
}

function aguardarTerminalPdv(callback, tentativas = 0) {
    if (terminalPdvRegistrado()) {
        callback(true);
        return;
    }
    if (tentativas >= 40) {
        callback(false);
        return;
    }
    setTimeout(() => aguardarTerminalPdv(callback, tentativas + 1), 500);
}

window.terminalPdvRegistrado = terminalPdvRegistrado;
window.aguardarTerminalPdv = aguardarTerminalPdv;
window.sincronizarTerminalGlobalsPdv = sincronizarTerminalGlobalsPdv;
sincronizarTerminalGlobalsPdv();

function nomePerfilUsuario(usuario) {
    const perfil = String(usuario?.perfil || usuario?.nivel || usuario?.permissao || '')
        .trim()
        .toUpperCase();

    if (perfil === 'SUPER_ADMIN') return 'SUPER ADMIN';
    if (perfil === 'ADMIN') return 'ADMIN';
    if (perfil === 'OPERADOR' || perfil === 'USUARIO') return 'OPERADOR';

    return perfil || 'USUÁRIO';
}

function mostrarModalAutorizacaoSupervisor(onAuthorized, onCancel) {
    $('#modal-container').html(`
        <div class="modal fade" id="supervisorAuthModal" tabindex="-1" aria-hidden="true">
            <div class="modal-dialog modal-sm modal-dialog-centered">
                <div class="modal-content border-0 shadow">
                    <div class="modal-header bg-primary">
                        <h5 class="modal-title text-white mb-0">Autorização de Desconto</h5>
                        <button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Fechar"></button>
                    </div>
                    <div class="modal-body">
                        <p class="mb-3">Somente administrador ou supervisor pode aplicar desconto. Informe a senha de autorização.</p>
                        <div class="mb-3">
                            <label for="supervisorUsername" class="form-label">Usuário</label>
                            <input type="text" class="form-control" id="supervisorUsername" autocomplete="username">
                        </div>
                        <div class="mb-3">
                            <label for="supervisorPassword" class="form-label">Senha</label>
                            <input type="password" class="form-control" id="supervisorPassword" autocomplete="current-password">
                        </div>
                        <div id="supervisorAuthError" class="text-danger small mb-2" style="display:none;"></div>
                        <div class="d-grid gap-2">
                            <button type="button" class="btn btn-primary" id="supervisorAuthSubmit">Autorizar</button>
                            <button type="button" class="btn btn-secondary" data-bs-dismiss="modal" id="supervisorAuthCancel">Cancelar</button>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    `);

    const modalEl = document.getElementById('supervisorAuthModal');
    const modal = new bootstrap.Modal(modalEl, { backdrop: 'static' });
    let autorizado = false;
    modal.show();

    modalEl.addEventListener('hidden.bs.modal', function onHidden() {
        modalEl.removeEventListener('hidden.bs.modal', onHidden);
        if (!autorizado && typeof onCancel === 'function') {
            onCancel();
        }
    });

    $('#supervisorAuthSubmit').off('click').on('click', async function() {
        const username = $('#supervisorUsername').val().trim();
        const password = $('#supervisorPassword').val().trim();
        const errorEl = $('#supervisorAuthError');

        errorEl.hide();

        if (!username || !password) {
            errorEl.text('Informe usuário e senha.').show();
            return;
        }

        try {
            const response = await fetch(`${API_URL}/auth/supervisor/authorize`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({ username, password })
            });

            const data = await response.json();

            if (!response.ok) {
                errorEl.text(data?.error || 'Erro ao autorizar supervisão.').show();
                return;
            }

            supervisorAuthToken = data.token;
            autorizado = true;
            modal.hide();

            if (typeof onAuthorized === 'function') {
                onAuthorized();
            }
        } catch (error) {
            errorEl.text('Falha na autorização. Tente novamente.').show();
            console.error('Erro de autorização de supervisor:', error);
        }
    });
}

function ehBloqueioPreAutorizacaoTef(data = {}, httpStatus = 0) {
    if (data.autorizacaoIniciada === false) {
        return true;
    }
    const codigo = String(data.codigo || data.errorCode || '').toUpperCase();
    if (codigo === 'TEF_CONTEXTO_FISCAL_AUSENTE' || codigo.indexOf('TEF_CONTEXTO_') === 0) {
        return true;
    }
    // TEF-14 — ambiente Destaxa/tabela EMV (pré-CRT, sem tentativa financeira)
    if (codigo.indexOf('DESTAXA_AMBIENTE_') === 0) {
        return true;
    }
    if (data.tipo_erro === 'pre_crt_ambiente' || data.tipo_erro === 'pre_condicao') {
        if (data.transactionAttempted === false) {
            return true;
        }
    }
    if (Number(httpStatus) === 403 && /venda persistida|valor válido|contexto fiscal/i.test(String(data.error || data.mensagem || ''))) {
        return true;
    }
    return false;
}

function notificarAutorizacaoTefNaoIniciada(ModalTef, data = {}) {
    if (ModalTef && typeof ModalTef.notificar === 'function') {
        ModalTef.notificar({
            tipo: 'AUTORIZACAO_NAO_INICIADA',
            codigo: data.codigo || 'TEF_CONTEXTO_FISCAL_AUSENTE',
            mensagem: data.mensagem || data.error || data.message || null,
            fonte: 'local'
        });
    }
    // Pré-CRT / gate: encerra SSE e fecha o modal — toast já explica o bloqueio.
    if (ModalTef && typeof ModalTef._fecharStream === 'function') {
        ModalTef._fecharStream();
    }
    if (ModalTef && typeof ModalTef.fechar === 'function') {
        ModalTef.fechar(true);
    } else if (ModalTef && typeof ModalTef.encerrar === 'function') {
        ModalTef.encerrar();
    }
}

function respostaTefBloqueioPreAuth(data = {}, idempotencyKey = null) {
    return {
        sucesso: false,
        aprovado: false,
        autorizacaoIniciada: false,
        status: 'bloqueado',
        codigo: data.codigo || 'TEF_CONTEXTO_FISCAL_AUSENTE',
        mensagem: data.error || data.mensagem || 'A autorização TEF exige uma venda persistida e um valor válido.',
        idempotency_key: idempotencyKey,
        retryAllowed: false
    };
}

async function persistirVendaAguardandoTefPdv(dadosVenda) {
    // Preserva intenção fiscal (emitir_fiscal / fluxo_venda). Persistência aguardando
    // TEF não emite NFC-e; a emissão ocorre só após confirmar-tef.
    // Endpoint legado unitário — sem contrato sequencial (COR-03).
    const payload = anexarChaveIdempotenciaVenda({
        ...dadosVenda,
        aguardar_autorizacao_tef: true,
        emitir_fiscal: dadosVenda && dadosVenda.emitir_fiscal === true,
        fluxo_venda: dadosVenda && dadosVenda.emitir_fiscal === true
            ? 'fiscal'
            : (dadosVenda && dadosVenda.fluxo_venda) || 'nao_fiscal',
        origem: 'PDV'
    });
    const terminalPayload = typeof getTerminalRequestData === 'function'
        ? getTerminalRequestData(payload)
        : payload;
    const response = await fetch(`${API_URL}/vendas`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${localStorage.getItem('token') || ''}`
        },
        body: JSON.stringify(terminalPayload)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        const erro = new Error(data.error || data.mensagem || 'Falha ao persistir venda antes do TEF.');
        erro.codigo = data.codigo || 'VENDA_AGUARDANDO_TEF_FALHA';
        erro.payload = data;
        throw erro;
    }
    return data;
}

/** COR-03 — persistência sequencial via contrato/entrada explícita (stamp server-side). */
async function persistirVendaAguardandoTefSequencialPdv(dadosVenda) {
    // COR-07: não inventar valor_fiscal = total. Exige composição (PDV/Motor) no payload;
    // o backend recalcula com o Motor oficial e rejeita divergência.
    const valorFiscalInformado = Number(dadosVenda && dadosVenda.valor_fiscal);
    const valorNaoFiscalInformado = Number(dadosVenda && dadosVenda.valor_nao_fiscal);
    const temFiscal = Number.isFinite(valorFiscalInformado) && valorFiscalInformado >= 0;
    const temNaoFiscal = Number.isFinite(valorNaoFiscalInformado) && valorNaoFiscalInformado >= 0;
    const payload = anexarChaveIdempotenciaVenda({
        ...dadosVenda,
        aguardar_autorizacao_tef: true,
        contrato_recebimento: 'SEQ_02_PAGAMENTO_SEQUENCIAL_PDV',
        forma_pagamento: (dadosVenda && dadosVenda.forma_pagamento) || 'misto',
        valor_fiscal: temFiscal ? valorFiscalInformado : undefined,
        valor_nao_fiscal: temNaoFiscal ? valorNaoFiscalInformado : undefined,
        emitir_fiscal: dadosVenda && dadosVenda.emitir_fiscal === true,
        fluxo_venda: dadosVenda && dadosVenda.emitir_fiscal === true
            ? 'fiscal'
            : (dadosVenda && dadosVenda.fluxo_venda) || 'nao_fiscal',
        origem: 'PDV',
        pagamentos: Array.isArray(dadosVenda && dadosVenda.pagamentos) ? dadosVenda.pagamentos : []
    });
    const terminalPayload = typeof getTerminalRequestData === 'function'
        ? getTerminalRequestData(payload)
        : payload;
    const response = await fetch(`${API_URL}/vendas/aguardando-tef-sequencial`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${localStorage.getItem('token') || ''}`
        },
        body: JSON.stringify(terminalPayload)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        const erro = new Error(data.error || data.mensagem || 'Falha ao persistir venda sequencial antes do TEF.');
        erro.codigo = data.codigo || 'VENDA_AGUARDANDO_TEF_SEQUENCIAL_FALHA';
        erro.payload = data;
        throw erro;
    }
    return data;
}

async function recomporComposicaoFiscalSequencialPdv(vendaId, opcoes = {}) {
    const id = Number(vendaId);
    if (!Number.isInteger(id) || id <= 0) {
        throw new Error('venda_id inválido para recomposição sequencial.');
    }
    const pagamentos = pdvSessaoPagamentoSequencial
        && typeof pdvSessaoPagamentoSequencial.exportarPagamentosParaPrecalculoFiscal === 'function'
        ? pdvSessaoPagamentoSequencial.exportarPagamentosParaPrecalculoFiscal()
        : [];
    const payload = await garantirPayloadCaixaPdv({
        origem: 'PDV',
        recebimentos_dinheiro: pagamentos,
        operacao_inconclusiva_idempotency_key: opcoes.idempotency_key || null
    }, opcoes);
    if (!payload.terminal_id && !payload.caixa_sessao_id) {
        const erro = new Error(
            'terminal_id é obrigatório no modo multi-caixa. Aguarde o registro do terminal ou reinicie o PDV.'
        );
        erro.codigo = 'TERMINAL_ID_OBRIGATORIO';
        throw erro;
    }
    const response = await fetch(`${API_URL}/vendas/${id}/recompor-composicao-sequencial`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${localStorage.getItem('token') || ''}`
        },
        body: JSON.stringify(payload)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        const erro = new Error(data.error || data.mensagem || 'Falha ao recompor composição fiscal sequencial.');
        erro.codigo = data.codigo || 'RECOMPOSICAO_SEQUENCIAL_FALHOU';
        erro.payload = data;
        throw erro;
    }
    return data;
}

async function confirmarVendaComTefPdv(vendaId, retornoTef, opcoes = {}) {
    // COR-01/COR-02: composição sequencial multi-TEF pendente — bloqueia legado.
    // COR-02: rehidrata proteção a partir do backend se o window foi perdido (F5).
    if (opcoes.sequencial !== true) {
        await garantirProtecaoSequencialMultiTefPdv(vendaId);
        // Débito/crédito/PIX do valor inteiro reutiliza a venda sequencial.
        // A proteção só permanece quando há mais de um TEF aprovado.
        // Um único pagamento integral segue para o servidor, que encerra a proteção.
        const marcaSeq = window.__pdvSeqAguardaConfirmacaoMultiTef;
        if (marcaSeq
            && marcaSeq.ativo === true
            && Number(marcaSeq.vendaId) === Number(vendaId)
            && marcaSeq.ehMultiTefAprovado !== true) {
            window.__pdvSeqAguardaConfirmacaoMultiTef = null;
        }
        const bloqueioSeq = obterBloqueioConfirmacaoLegadoSequencialPdv(vendaId);
        if (bloqueioSeq && bloqueioSeq.bloqueado) {
            const erro = new Error(
                bloqueioSeq.mensagem
                || 'Composição sequencial com TEF parcial aguarda confirmação multi-TEF (S3). Finalização legada bloqueada.'
            );
            erro.codigo = bloqueioSeq.codigo || 'SEQ_AGUARDA_CONFIRMACAO_MULTI_TEF';
            if (typeof showNotification === 'function') {
                showNotification(erro.message, 'warning');
            }
            throw erro;
        }
    }
    const tefObj = montarObjetoTEF(retornoTef || {});
    const emitirFiscal = opcoes.emitir_fiscal === true
        || opcoes.emitirFiscal === true
        || String(opcoes.fluxo_venda || '').toLowerCase() === 'fiscal';
    // DESTAXA-CPF-12 — reenvia CPF na confirmação (cobre F5 após persistência F10).
    const cpfConfirmacao = typeof obterCpfConsumidorVendaPdv === 'function'
        ? obterCpfConsumidorVendaPdv()
        : (window.__pdvCpfConsumidorVenda || null);
    let body = {
        origem: 'PDV',
        sequencial: opcoes.sequencial === true,
        confirmacao_multi_tef: opcoes.sequencial === true,
        tef_transacao_id: tefObj.transacao_id,
        nsu: tefObj.nsu,
        autorizacao: tefObj.autorizacao,
        bandeira: tefObj.bandeira,
        adquirente: tefObj.adquirente,
        tef: tefObj,
        emitir_fiscal: emitirFiscal,
        fluxo_venda: emitirFiscal ? 'fiscal' : 'nao_fiscal',
        cpf_cnpj_nota: cpfConfirmacao || null
    };
    if (typeof getTerminalRequestData === 'function') {
        body = getTerminalRequestData(body);
    }
    const response = await fetch(`${API_URL}/vendas/${Number(vendaId)}/confirmar-tef`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${localStorage.getItem('token') || ''}`
        },
        body: JSON.stringify(body)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        const erro = new Error(data.error || data.mensagem || 'Falha ao confirmar venda com TEF.');
        erro.codigo = data.codigo || 'VENDA_CONFIRMAR_TEF_FALHA';
        erro.payload = data;
        throw erro;
    }
    return data;
}

async function cancelarVendaAguardandoTefPdv(vendaId) {
    if (!vendaId) return null;
    // COR-02: cancelamento explícito de aguardando TEF é legítimo — não bloqueado pela marca.
    try {
        let body = { origem: 'PDV', motivo: 'recusa_tef_confirmada' };
        if (typeof getTerminalRequestData === 'function') {
            body = getTerminalRequestData(body);
        }
        const response = await fetch(`${API_URL}/vendas/${Number(vendaId)}/cancelar-aguardando-tef`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${localStorage.getItem('token') || ''}`
            },
            body: JSON.stringify(body)
        });
        const data = await response.json().catch(() => ({}));
        if (response.ok) {
            limparProtecaoSequencialMultiTefAposCancelamentoPdv(vendaId);
        }
        return data;
    } catch (_) {
        return null;
    }
}

async function liberarFormaPagamentoTefPdv(vendaId, tefTransacaoId = null, opcoes = {}) {
    if (!vendaId) return { sucesso: false, podeNovaCobranca: false, httpStatus: 0 };
    try {
        const body = await garantirPayloadCaixaPdv({
            origem: 'PDV',
            tef_transacao_id: tefTransacaoId,
            cancelar_venda: false
        }, opcoes);
        const response = await fetch(`${API_URL}/vendas/${Number(vendaId)}/liberar-forma-tef`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${localStorage.getItem('token') || ''}`
            },
            body: JSON.stringify(body)
        });
        const data = await response.json().catch(() => ({ sucesso: false }));
        return {
            ...data,
            sucesso: data.sucesso === true || response.ok,
            podeNovaCobranca: data.podeNovaCobranca === true,
            httpStatus: response.status,
            codigo: data.codigo || null,
            error: data.error || null
        };
    } catch (_) {
        return { sucesso: false, podeNovaCobranca: false, httpStatus: 0, codigo: 'TEF_NETWORK' };
    }
}

function logCancelarTentativaTefPdv(payload = {}) {
    try {
        console.info('[TEF][cancelar-tentativa]', {
            tentativa: payload.tentativa || null,
            estadoAnterior: payload.estadoAnterior || null,
            acao: payload.acao || null,
            endpoint: payload.endpoint || null,
            httpStatus: payload.httpStatus != null ? payload.httpStatus : null,
            resultado: payload.resultado || null,
            estadoPosterior: payload.estadoPosterior || null,
            motivoBloqueio: payload.motivoBloqueio || null,
            vendaId: payload.vendaId || null,
            tefTransacaoId: payload.tefTransacaoId || null
            // sem PAN, senha, track ou dados de cartão
        });
    } catch (_) { /* ignore */ }
}

function classificarTentativaTefPdv(data = {}, meta = {}) {
    const Tent = window.TefTentativaEstado;
    if (Tent && typeof Tent.classificarTentativa === 'function') {
        return Tent.classificarTentativa(data, meta);
    }
    return {
        estado: 'UNKNOWN',
        podeNovaCobranca: false,
        mensagemChave: 'DESCONHECIDO'
    };
}

function mensagemTentativaTefPdv(classificacao) {
    const Tent = window.TefTentativaEstado;
    if (Tent && typeof Tent.mensagemOperador === 'function') {
        return Tent.mensagemOperador(classificacao);
    }
    return 'Resultado desconhecido — não tente cobrar novamente; verifique a operação.';
}

function liberarIdentidadeTentativaTefPdv() {
    const Idem = window.TefIdempotencia;
    if (Idem && typeof Idem.limpar === 'function') {
        Idem.limpar();
    }
}

function obterParcelasCreditoSelecionadasPDV() {
    const CreditoUi = window.PdvCreditoParcelas;
    if (CreditoUi && typeof CreditoUi.validarQuantidadeParcelas === 'function') {
        const validas = CreditoUi.validarQuantidadeParcelas(parcelasCreditoSelecionadasPDV);
        if (validas != null) return validas;
    }
    const n = Math.trunc(Number(parcelasCreditoSelecionadasPDV));
    if (Number.isInteger(n) && n >= 1 && n <= 12) return n;
    return 1;
}

function obterParcelasParaTefPdv(tipoOuForma) {
    const tipo = String(tipoOuForma || '').toLowerCase();
    if (tipo.includes('credito')) {
        return obterParcelasCreditoSelecionadasPDV();
    }
    return 1;
}

function liberarFormaPagamentoLocalPdv(opcoes = {}) {
    formaPagamentoSelecionada = null;
    formaPagamentoSelecionadaPDV = null;
    parcelasCreditoSelecionadasPDV = 1;
    pagamentosMistos = [];
    pagamentoFiscalAtual = null;
    vendaEmProcessamento = false;
    liberarIdentidadeTentativaTefPdv();
    try {
        $('#formaPagamentoPdv').val('');
    } catch (_) { /* ignore */ }
    if (opcoes.silencioso === true) return;
    showNotification(
        'Forma de pagamento liberada. A venda e os itens foram preservados — escolha outra modalidade.',
        'info'
    );
}

function preservarVendaParaNovaTentativaPdv(vendaId) {
    const id = Number(vendaId);
    if (!Number.isInteger(id) || id <= 0) return;
    window.__pdvVendaUnitariaReusoId = id;
    window.__pdvVendaAguardandoTefId = id;
    liberarIdentidadeTentativaTefPdv();
}

function oferecerNovaTentativaPagamentoPdv(vendaId) {
    const id = Number(vendaId);
    if (!Number.isInteger(id) || id <= 0) return;
    const anterior = document.getElementById('pdv-nova-tentativa-pagamento');
    if (anterior) anterior.remove();
    const barra = document.createElement('div');
    barra.id = 'pdv-nova-tentativa-pagamento';
    barra.className = 'alert alert-warning';
    barra.style.cssText = 'position:fixed;top:72px;right:16px;z-index:2000;max-width:440px;';
    const texto = document.createElement('div');
    texto.textContent = 'Pagamento não realizado. Nenhuma cobrança foi confirmada. A venda foi preservada e você pode tentar novamente.';
    const botao = document.createElement('button');
    botao.type = 'button';
    botao.className = 'btn btn-sm btn-primary mt-2';
    botao.textContent = 'Tentar pagamento novamente';
    botao.addEventListener('click', () => {
        const confirmado = window.confirm(
            'Iniciar uma nova tentativa nesta mesma venda? Nada será cobrado até você confirmar a forma de pagamento.'
        );
        if (!confirmado) return;
        barra.remove();
        preservarVendaParaNovaTentativaPdv(id);
        if (typeof abrirTelaPagamento === 'function') abrirTelaPagamento();
    });
    barra.appendChild(texto);
    barra.appendChild(botao);
    document.body.appendChild(barra);
}

window.__pdvCancelarTentativaTef = async function __pdvCancelarTentativaTef() {
    if (window.__pdvCancelarTentativaTefEmAndamento) {
        showNotification('Cancelamento já em andamento. Aguarde o pinpad/TEF responder...', 'info');
        return;
    }
    window.__pdvCancelarTentativaTefEmAndamento = true;
    const ModalTef = window.PdvTefProcessamentoModal;
    try {
        const vendaId = window.__pdvVendaAguardandoTefId || null;
        const snap = ModalTef && typeof ModalTef.snapshot === 'function' ? ModalTef.snapshot() : null;
        const tefId = (snap && snap.transacaoId)
            || window.__pdvTefTransacaoIdAtual
            || null;
        const modalidadeSnap = String(
            (snap && (snap.modalidade || snap.tipo)) || ''
        ).toLowerCase();
        const ehPixEmAndamento = modalidadeSnap.includes('pix')
            || Boolean(window.__pdvTefModalidadePix === true);

        // PIX: sem confirm bloqueante (no Electron parece que o botão “não faz nada”
        // enquanto o TX_CONTINUE do QR segura a UI). Cartão mantém confirmação.
        if (!ehPixEmAndamento) {
            const ok = window.confirm(
                'Cancelar somente esta tentativa de pagamento?\nA venda e os produtos serão preservados.'
            );
            if (!ok) return;
        }
        const estadoAnterior = snap
            ? {
                etapa: snap.etapa,
                mensagem: snap.mensagem,
                resultadoFinanceiro: snap.resultadoFinanceiro,
                verificando: snap.verificando === true,
                bloqueioRecuperacao: snap.bloqueioRecuperacao === true
            }
            : null;
        const endpoint = vendaId
            ? `${API_URL}/vendas/${Number(vendaId)}/liberar-forma-tef`
            : null;

        logCancelarTentativaTefPdv({
            tentativa: tefId || 'sem-tef-id',
            estadoAnterior,
            acao: 'CANCELAR_TENTATIVA',
            endpoint,
            vendaId,
            tefTransacaoId: tefId
        });

        // Tentativa ainda não iniciada / sem venda persistida: encerrar só o visual local.
        if (!vendaId) {
            if (ModalTef && typeof ModalTef.notificar === 'function') {
                ModalTef.notificar({
                    tipo: 'CANCELAR_TENTATIVA',
                    financialState: 'CONFIRMED_CANCELLED',
                    forcarOperador: true,
                    fonte: 'local'
                });
            }
            liberarFormaPagamentoLocalPdv();
            if (ModalTef && typeof ModalTef.fechar === 'function') {
                ModalTef.fechar(true);
            }
            logCancelarTentativaTefPdv({
                tentativa: tefId || 'sem-tef-id',
                estadoAnterior,
                acao: 'CANCELAR_TENTATIVA',
                resultado: 'NOT_STARTED_LOCAL',
                estadoPosterior: 'CONFIRMED_CANCELLED',
                vendaId: null
            });
            return;
        }

        // DESTAXA-PIX-15 / Teste 17 — PIX em andamento: abort FINALIZE(9) antes de liberar forma.
        if (ehPixEmAndamento && tefId) {
            showNotification('Cancelando pagamento... Aguarde o pinpad.', 'info');
            if (ModalTef && typeof ModalTef.notificar === 'function') {
                ModalTef.notificar({
                    tipo: 'PROCESSANDO',
                    mensagem: 'Cancelando pagamento... Aguarde o pinpad liberar a leitura do QR.',
                    fonte: 'local'
                });
            }
            if (typeof ModalTef?.marcarCancelamentoEmAndamento === 'function') {
                ModalTef.marcarCancelamentoEmAndamento(true);
            }
            let abortRes = null;
            try {
                const abortResp = await fetch(`${API_URL}/tef/abortar-pix`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Authorization: `Bearer ${localStorage.getItem('token') || ''}`
                    },
                    body: JSON.stringify({
                        transacao_id: tefId,
                        venda_id: vendaId
                    })
                });
                abortRes = await abortResp.json().catch(() => ({}));
                abortRes.httpStatus = abortResp.status;
            } catch (abortErr) {
                abortRes = {
                    ok: false,
                    cancelConfirmed: false,
                    podeNovaCobranca: false,
                    financialState: 'UNKNOWN',
                    estado: 'FALHA_COMUNICACAO',
                    codigo: 'TEF_NETWORK',
                    error: abortErr.message || 'Falha de rede no abort PIX',
                    httpStatus: 0
                };
            }

            logCancelarTentativaTefPdv({
                tentativa: tefId,
                estadoAnterior,
                acao: 'ABORTAR_PIX_FINALIZE9',
                endpoint: `${API_URL}/tef/abortar-pix`,
                httpStatus: abortRes.httpStatus,
                resultado: abortRes.codigo || abortRes.estado,
                vendaId,
                tefTransacaoId: tefId
            });

            if (abortRes.cancelConfirmed === true) {
                showNotification('Pagamento cancelado.', 'success');
                if (ModalTef && typeof ModalTef.notificar === 'function') {
                    ModalTef.notificar({
                        tipo: 'CANCELAR_TENTATIVA',
                        financialState: 'CONFIRMED_CANCELLED',
                        forcarOperador: true,
                        fonte: 'local'
                    });
                }
                const liberaAposAbort = await liberarFormaPagamentoTefPdv(vendaId, tefId);
                if (liberaAposAbort.podeNovaCobranca === true) {
                    liberarFormaPagamentoLocalPdv();
                }
                if (ModalTef && typeof ModalTef.fechar === 'function') {
                    ModalTef.fechar(true);
                }
                return;
            }

            if (abortRes.estado === 'PAGAMENTO_APROVADO'
                || abortRes.financialState === 'CONFIRMED_SUCCESS') {
                showNotification(
                    'Pagamento PIX foi aprovado — não é possível cancelar esta tentativa. Use estorno/devolução se necessário.',
                    'warning'
                );
                if (ModalTef && typeof ModalTef.notificar === 'function') {
                    ModalTef.notificar({
                        tipo: 'APROVADO',
                        financialState: 'CONFIRMED_SUCCESS',
                        forcarOperador: true,
                        fonte: 'local'
                    });
                }
                return;
            }

            if (abortRes.estado === 'NEGADO' || abortRes.financialState === 'CONFIRMED_DENIED') {
                showNotification('Pagamento PIX negado', 'warning');
                if (ModalTef && typeof ModalTef.notificar === 'function') {
                    ModalTef.notificar({
                        tipo: 'NEGADO',
                        financialState: 'CONFIRMED_DENIED',
                        forcarOperador: true,
                        fonte: 'local'
                    });
                }
                if (abortRes.podeLiberarVenda === true) {
                    const liberaNeg = await liberarFormaPagamentoTefPdv(vendaId, tefId);
                    if (liberaNeg.podeNovaCobranca === true) {
                        liberarFormaPagamentoLocalPdv();
                    }
                }
                return;
            }

            // Aguardando o ciclo QR (TX_CONTINUE ainda na DLL): manter cancelamento ativo.
            if (abortRes.codigo === 'TEF_CONTINUIDADE_EM_EXECUCAO'
                || abortRes.aguardandoCiclo === true
                || abortRes.estado === 'CANCELAMENTO_SOLICITADO') {
                window.__pdvCancelarPixAguardandoCiclo = true;
                showNotification(
                    'Cancelamento enviado. Aguarde o pinpad concluir a etapa atual do QR...',
                    'info'
                );
                if (ModalTef && typeof ModalTef.notificar === 'function') {
                    ModalTef.notificar({
                        tipo: 'PROCESSANDO',
                        mensagem: 'Cancelamento enviado — aguardando o pinpad liberar a leitura do QR...',
                        fonte: 'local'
                    });
                }
                if (typeof ModalTef?.marcarCancelamentoEmAndamento === 'function') {
                    ModalTef.marcarCancelamentoEmAndamento(true);
                }
                return;
            }

            // UNKNOWN / timeout / falha / gate TL — não liberar nova cobrança.
            showNotification(
                'Verificando pagamento anterior... Aguarde antes de tentar novamente.',
                'warning'
            );
            try {
                console.warn('[DESTAXA-PIX-15] abort inconclusivo', abortRes);
            } catch (_) { /* ignore */ }
            if (ModalTef && typeof ModalTef.notificar === 'function') {
                ModalTef.notificar({
                    tipo: 'BLOQUEIO_UNKNOWN_FINAL',
                    codigo: abortRes.codigo || 'PIX_ABORT_INCONCLUSIVO',
                    financialState: 'UNKNOWN',
                    inconclusivo: true,
                    bloqueioRecuperacao: true,
                    finalizarConsulta: true,
                    forcarOperador: true,
                    fonte: 'local'
                });
            }
            return;
        }

        // PIX sem transacaoId ainda: não silenciar — orientar e manter tentativa.
        if (ehPixEmAndamento && !tefId) {
            showNotification(
                'Aguarde o vínculo da transação PIX (QR) antes de cancelar, ou feche e tente de novo.',
                'warning'
            );
            return;
        }

        const libera = await liberarFormaPagamentoTefPdv(vendaId, tefId);
        const classificacao = classificarTentativaTefPdv({
            financialState: libera.estado || libera.financialState,
            status: libera.status_tef || libera.status,
            codigo: libera.codigo,
            error: libera.error,
            mensagem: libera.message || libera.error,
            inconclusivo: libera.codigo === 'TEF_RESULTADO_DESCONHECIDO'
        }, {
            httpStatus: libera.httpStatus,
            networkError: libera.httpStatus === 0
        });

        // Pagamento aprovado: não remover localmente — exige estorno oficial.
        if (
            libera.codigo === 'TEF_APROVADO_EXIGE_ESTORNO'
            || classificacao.estado === 'CONFIRMED_SUCCESS'
        ) {
            showNotification(
                libera.error
                    || 'Pagamento aprovado — use o fluxo oficial de cancelamento/estorno financeiro.',
                'warning'
            );
            if (ModalTef && typeof ModalTef.notificar === 'function') {
                ModalTef.notificar({
                    tipo: 'APROVADO',
                    financialState: 'CONFIRMED_SUCCESS',
                    fonte: 'local',
                    forcarOperador: true
                });
            }
            logCancelarTentativaTefPdv({
                tentativa: tefId,
                estadoAnterior,
                acao: 'CANCELAR_TENTATIVA',
                endpoint,
                httpStatus: libera.httpStatus,
                resultado: libera.codigo || 'TEF_APROVADO_EXIGE_ESTORNO',
                estadoPosterior: 'CONFIRMED_SUCCESS',
                motivoBloqueio: 'aprovado_exige_estorno',
                vendaId,
                tefTransacaoId: tefId
            });
            return;
        }

        // Liberação confirmada pelo backend: forma liberada, nova identidade, fecha modal.
        if (libera.podeNovaCobranca === true) {
            const statusTef = String(libera.status_tef || '').toLowerCase();
            const estadoLiberado = (
                classificacao.estado === 'CONFIRMED_DECLINED'
                || statusTef === 'negado'
                || statusTef === 'erro'
            )
                ? 'CONFIRMED_DENIED'
                : 'CONFIRMED_CANCELLED';
            if (ModalTef && typeof ModalTef.notificar === 'function') {
                ModalTef.notificar({
                    tipo: estadoLiberado === 'CONFIRMED_DENIED' ? 'NEGADO' : 'CANCELAR_TENTATIVA',
                    financialState: estadoLiberado,
                    forcarOperador: true,
                    fonte: 'local'
                });
            }
            liberarFormaPagamentoLocalPdv();
            // Débito/crédito/PIX: limpa vínculo TEF-28 da tentativa cancelada.
            try {
                const Hom28 = window.PdvTef28Homologacao;
                const slotCancel = Hom28 && typeof Hom28.slotIdParaTipo === 'function'
                    ? Hom28.slotIdParaTipo(modalidadeSnap || formaPagamentoSelecionadaPDV)
                    : null;
                if (slotCancel && Hom28 && typeof Hom28.prepararSlotNovaCobrancaTef28 === 'function') {
                    Hom28.prepararSlotNovaCobrancaTef28(slotCancel, Number(vendaId) + 1).catch(() => {});
                }
            } catch (_) { /* ignore */ }
            if (ModalTef && typeof ModalTef.fechar === 'function') {
                ModalTef.fechar(true);
            }
            logCancelarTentativaTefPdv({
                tentativa: tefId,
                estadoAnterior,
                acao: 'CANCELAR_TENTATIVA',
                endpoint,
                httpStatus: libera.httpStatus,
                resultado: 'LIBERADO',
                estadoPosterior: estadoLiberado,
                vendaId,
                tefTransacaoId: tefId
            });
            return;
        }

        // UNKNOWN / pendente / recuperação: não apaga tentativa, não libera cobrança.
        if (
            libera.codigo === 'TEF_RESULTADO_DESCONHECIDO'
            || classificacao.estado === 'UNKNOWN'
            || classificacao.estado === 'RECOVERY_REQUIRED'
            || classificacao.estado === 'IN_PROGRESS'
            || libera.podeNovaCobranca === false
        ) {
            const msgFinal = 'Resultado ainda desconhecido. A tentativa permanece bloqueada para evitar cobrança duplicada.';
            const isFalhaHttp = libera.httpStatus === 0 || (libera.httpStatus >= 500);
            showNotification(
                libera.error || (isFalhaHttp
                    ? 'Falha ao cancelar a tentativa. O estado financeiro foi preservado.'
                    : msgFinal),
                isFalhaHttp ? 'danger' : 'warning'
            );
            if (ModalTef && typeof ModalTef.notificar === 'function') {
                ModalTef.notificar({
                    tipo: 'BLOQUEIO_UNKNOWN_FINAL',
                    codigo: libera.codigo || 'TEF_RESULTADO_DESCONHECIDO',
                    financialState: 'UNKNOWN',
                    inconclusivo: true,
                    bloqueioRecuperacao: true,
                    finalizarConsulta: true,
                    forcarOperador: true,
                    fonte: 'local'
                });
            }
            if (ModalTef && typeof ModalTef._fecharStream === 'function') {
                ModalTef._fecharStream();
            }
            logCancelarTentativaTefPdv({
                tentativa: tefId,
                estadoAnterior,
                acao: 'CANCELAR_TENTATIVA',
                endpoint,
                httpStatus: libera.httpStatus,
                resultado: libera.codigo || classificacao.estado || 'UNKNOWN',
                estadoPosterior: 'BLOQUEIO_UNKNOWN_FINAL',
                motivoBloqueio: isFalhaHttp
                    ? 'endpoint_falhou_estado_seguro'
                    : 'resultado_desconhecido_bloqueia_nova_cobranca',
                vendaId,
                tefTransacaoId: tefId
            });
            return;
        }
    } finally {
        window.__pdvCancelarTentativaTefEmAndamento = false;
        try {
            if (!window.__pdvCancelarPixAguardandoCiclo
                && window.PdvTefProcessamentoModal
                && typeof window.PdvTefProcessamentoModal.marcarCancelamentoEmAndamento === 'function') {
                window.PdvTefProcessamentoModal.marcarCancelamentoEmAndamento(false);
            }
        } catch (_) { /* ignore */ }
    }
};

async function processarPagamentoTEF(tipo, valor, parcelas = 1, opcoes = {}) {
    const Idem = window.TefIdempotencia;
    const ModalTef = window.PdvTefProcessamentoModal;
    let idempotencyKey = null;
    let envioIniciado = false;

    try {
        if (window.__tefPagamentoEmAndamento) {
            showNotification('Já existe um pagamento TEF em andamento.', 'warning');
            return null;
        }

        window.__tefPagamentoEmAndamento = true;

        const tipoTef = TefFluxoPagamento.normalizarTipoTef(tipo);
        const ehPixTef = TefFluxoPagamento.ehPagamentoPixTef(tipoTef);
        const parcelasTef = Number(parcelas || 1);
        const valorTef = Number(valor);
        const vendaIdRaw = opcoes.venda_id != null ? opcoes.venda_id : opcoes.vendaId;
        const vendaId = Number(vendaIdRaw);
        const vendaIdValido = Number.isInteger(vendaId) && vendaId > 0;

        if (!vendaIdValido || !(valorTef > 0) || !Number.isFinite(valorTef)) {
            notificarAutorizacaoTefNaoIniciada(ModalTef, {
                codigo: 'TEF_CONTEXTO_FISCAL_AUSENTE',
                mensagem: 'Autorização não iniciada: é necessário persistir a venda com valor válido antes do TEF.'
            });
            showNotification(
                'Autorização não iniciada: é necessário persistir a venda com valor válido antes do TEF.',
                'warning'
            );
            return respostaTefBloqueioPreAuth({
                codigo: 'TEF_CONTEXTO_FISCAL_AUSENTE',
                error: 'A autorização TEF exige uma venda persistida e um valor válido.'
            }, null);
        }

        window.__pdvTefModalidadePix = ehPixTef === true;

        // TEF-28: confirmação do operador ANTES do modal de processamento/SSE e
        // antes de marcar idempotência como enviada. Evita travar o PDV (Electron
        // compartilha processo com o backend) com modal+SSE abertos sob window.confirm.
        let flagsTef28 = {};
        const Hom28 = window.PdvTef28Homologacao;
        if (Hom28 && typeof Hom28.prepararPagamentoHomologacaoTef28 === 'function'
            && Hom28.slotIdParaTipo(tipoTef)) {
            const prep28 = await Hom28.prepararPagamentoHomologacaoTef28({
                tipo: tipoTef,
                valor: valorTef,
                vendaId
            });
            if (!prep28.ok) {
                const msgOperador = (typeof Hom28.mensagemOperadorBloqueioTef28 === 'function')
                    ? Hom28.mensagemOperadorBloqueioTef28(prep28.codigo, prep28.mensagem)
                    : (prep28.mensagem || 'Não foi possível iniciar o pagamento eletrônico.');
                notificarAutorizacaoTefNaoIniciada(ModalTef, {
                    codigo: prep28.codigo,
                    mensagem: msgOperador
                });
                showNotification(msgOperador, 'warning');
                return respostaTefBloqueioPreAuth({
                    codigo: prep28.codigo || 'TEF28_BLOQUEADO',
                    error: msgOperador
                }, null);
            }
            if (prep28.usarTef28) {
                flagsTef28 = {
                    confirmacao_manual_operador: true,
                    slot_id: prep28.slot_id,
                    tef28_slot_id: prep28.slot_id
                };
            }
        }

        if (ModalTef && typeof ModalTef.iniciar === 'function') {
            ModalTef.iniciar({
                valor: valorTef,
                modalidade: tipoTef,
                tipo: tipoTef,
                apiUrl: API_URL,
                token: localStorage.getItem('token') || '',
                terminal: localStorage.getItem('terminalNome') || localStorage.getItem('nomeTerminal') || 'Terminal TEF'
            });
        }

        const identidade = Idem && typeof Idem.obterOuCriarChave === 'function'
            ? Idem.obterOuCriarChave({
                tipo: tipoTef,
                valor: valorTef,
                parcelas: parcelasTef,
                venda_id: vendaIdValido ? vendaId : null,
                idempotency_key: opcoes.idempotency_key || null,
                novaOperacao: opcoes.novaOperacao === true
            })
            : {
                chave: opcoes.idempotency_key
                    || `pdv-op-fallback-${tipoTef}-${valorTef.toFixed(2)}-v${vendaId}`,
                reutilizada: Boolean(opcoes.idempotency_key)
            };

        idempotencyKey = identidade.chave;

        if (identidade.reutilizada && Idem?.snapshot?.()?.estado === 'inconclusivo') {
            showNotification(
                'Reutilizando a mesma operação TEF (timeout/inconclusivo). Não inicie outra cobrança.',
                'warning'
            );
        } else {
            showNotification(
                ehPixTef ? 'Gerando PIX TEF...' : 'Processando pagamento TEF...',
                'info'
            );
        }

        console.log('CHAMANDO TEF:', {
            tipo,
            tipoTef,
            valor: valorTef,
            parcelas: parcelasTef,
            idempotencyKey,
            chaveReutilizada: identidade.reutilizada === true
        });

        if (Idem && typeof Idem.marcarEnviado === 'function') {
            Idem.marcarEnviado(idempotencyKey);
        }

        envioIniciado = true;

        let response;
        try {
            response = await fetch(`${API_URL}/tef/pagar`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${localStorage.getItem('token') || ''}`
                },
                body: JSON.stringify({
                    tipo: tipoTef,
                    valor: valorTef,
                    parcelas: parcelasTef,
                    venda_id: vendaId,
                    idempotency_key: idempotencyKey,
                    ...flagsTef28
                })
            });
        } catch (networkError) {
            if (Idem && typeof Idem.registrarResultado === 'function') {
                Idem.registrarResultado(idempotencyKey, {
                    codigo: 'TEF_NETWORK',
                    status: 'pendente',
                    retryAllowed: false
                }, { networkError: true, httpStatus: 0 });
            }
            if (ModalTef && typeof ModalTef.notificar === 'function') {
                ModalTef.notificar({
                    tipo: 'ERRO_COMUNICACAO',
                    codigo: 'TEF_NETWORK',
                    financialState: 'UNKNOWN',
                    inconclusivo: true,
                    fonte: 'local'
                });
            }
            showNotification(
                'Falha de rede após envio TEF. Não tente outro pagamento: a operação pode estar em andamento. Use a mesma tentativa.',
                'warning'
            );
            return {
                sucesso: false,
                aprovado: false,
                status: 'pendente',
                codigo: 'TEF_NETWORK',
                mensagem: networkError.message || 'Falha de rede TEF',
                idempotency_key: idempotencyKey,
                inconclusivo: true,
                retryAllowed: false
            };
        }

        let data = await response.json().catch(() => ({}));
        data.idempotency_key = data.idempotency_key || idempotencyKey;
        if (ModalTef && typeof ModalTef.notificar === 'function'
          && (data.transacao_id != null || data.transacaoId != null)) {
            window.__pdvTefTransacaoIdAtual = data.transacao_id || data.transacaoId;
            ModalTef.notificar({
                tipo: 'VINCULO_IDENTIDADE',
                transacaoId: data.transacao_id || data.transacaoId,
                fonte: 'local'
            });
        }
        // Teste 17: se o cancelamento ficou aguardando o ciclo QR, aplicar o desfecho do /tef/pagar.
        if (window.__pdvCancelarPixAguardandoCiclo === true) {
            window.__pdvCancelarPixAguardandoCiclo = false;
            try {
                if (ModalTef && typeof ModalTef.marcarCancelamentoEmAndamento === 'function') {
                    ModalTef.marcarCancelamentoEmAndamento(false);
                }
            } catch (_) { /* ignore */ }
            if (data.abortQrPix === true || data.cancelConfirmed === true
                || String(data.status || '').toLowerCase() === 'cancelado'
                || data.financialState === 'CONFIRMED_CANCELLED') {
                showNotification('Pagamento cancelado.', 'success');
                if (ModalTef && typeof ModalTef.notificar === 'function') {
                    ModalTef.notificar({
                        tipo: 'CANCELAR_TENTATIVA',
                        financialState: 'CONFIRMED_CANCELLED',
                        forcarOperador: true,
                        fonte: 'local'
                    });
                }
                if (ModalTef && typeof ModalTef.fechar === 'function') {
                    ModalTef.fechar(true);
                }
            }
        }

        console.log('RETORNO TEF:', data);

        // MRT-22 — ciclo CRT com COLETA/OPCAO: mesma chave / mesma transação / sem novo /tef/pagar
        const Cont = window.PdvTefContinuidade;
        if (Cont && typeof Cont.ehContinuidade === 'function' && Cont.ehContinuidade(data)) {
            showNotification('TEF solicita informação adicional do operador...', 'info');
            // DESTAXA-PIX-14 — disponibilizar preferência QR ao contexto (evita default silencioso).
            let pixQrLocalExibicaoCtx = opcoes.pixQrLocalExibicao != null
                ? opcoes.pixQrLocalExibicao
                : null;
            if (pixQrLocalExibicaoCtx == null) {
                try {
                    const cfgResp = await fetch(`${API_URL}/tef/configuracao`, {
                        method: 'GET',
                        headers: { Authorization: `Bearer ${localStorage.getItem('token') || ''}` }
                    });
                    if (cfgResp.ok) {
                        const cfgData = await cfgResp.json().catch(() => null);
                        if (cfgData && cfgData.pixQrLocalExibicao != null) {
                            pixQrLocalExibicaoCtx = cfgData.pixQrLocalExibicao;
                        }
                    } else {
                        console.warn(
                            '[DESTAXA-PIX-14] GET /tef/configuracao HTTP',
                            cfgResp.status,
                            '— continuidade usará fallback PINPAD se necessário'
                        );
                    }
                } catch (cfgErr) {
                    console.warn(
                        '[DESTAXA-PIX-14] falha ao ler preferência QR para continuidade',
                        cfgErr && cfgErr.message
                    );
                }
            }
            data = await Cont.conduzirContinuidade(data, {
                apiUrl: API_URL,
                token: localStorage.getItem('token') || '',
                idempotencyKey,
                vendaId,
                valor: valorTef,
                modalidade: tipoTef,
                tipo: tipoTef,
                vendaCodigo: opcoes.vendaCodigo
                    || opcoes.venda_codigo
                    || (vendaIdValido ? String(vendaId) : null),
                pixQrLocalExibicao: pixQrLocalExibicaoCtx
            });
            data.idempotency_key = data.idempotency_key || idempotencyKey;
            console.log('RETORNO TEF APÓS CONTINUIDADE:', data);
        }

        if (Idem && typeof Idem.registrarResultado === 'function') {
            Idem.registrarResultado(idempotencyKey, data, { httpStatus: response.status });
        }

        if (response.status === 409 && data.codigo === 'TRANSACAO_DUPLICADA') {
            const classificacaoDup = classificarTentativaTefPdv(data, { httpStatus: 409 });
            const aprovadoDup = classificacaoDup.estado === 'CONFIRMED_SUCCESS'
                || data.aprovado === true
                || data.sucesso === true
                || data.status === 'aprovado';
            if (aprovadoDup) {
                showNotification('Pagamento TEF já autorizado.', 'info');
                return data;
            }
            if (classificacaoDup.estado === 'UNKNOWN' || String(data.status || '').toLowerCase() === 'pendente') {
                if (ModalTef && typeof ModalTef.notificar === 'function') {
                    ModalTef.notificar({
                        tipo: 'TIMEOUT',
                        financialState: 'UNKNOWN',
                        inconclusivo: true,
                        transacaoId: data.transacao_id || data.transacaoId || null,
                        fonte: 'local'
                    });
                }
                showNotification(mensagemTentativaTefPdv(classificacaoDup), 'warning');
                return { ...data, inconclusivo: true, retryAllowed: false, classificacaoTentativa: classificacaoDup };
            }
            if (classificacaoDup.podeNovaCobranca) {
                liberarIdentidadeTentativaTefPdv();
                if (ModalTef && typeof ModalTef.notificar === 'function') {
                    ModalTef.notificar({
                        tipo: classificacaoDup.estado === 'CONFIRMED_CANCELLED' ? 'CANCELADO' : 'NEGADO',
                        financialState: classificacaoDup.estado === 'CONFIRMED_CANCELLED'
                            ? 'CONFIRMED_CANCELLED'
                            : 'CONFIRMED_DENIED',
                        transacaoId: data.transacao_id || data.transacaoId || null,
                        fonte: 'local'
                    });
                }
                showNotification(mensagemTentativaTefPdv(classificacaoDup), 'warning');
                return {
                    ...data,
                    sucesso: false,
                    aprovado: false,
                    status: data.status || 'negado',
                    retryAllowed: false,
                    podeNovaCobranca: true,
                    classificacaoTentativa: classificacaoDup
                };
            }
            throw new Error(data.mensagem || 'Transação TEF duplicada.');
        }

        // 202 = continuidade já tratada acima; demais !ok
        if (!response.ok && response.status !== 202) {
            if (ehBloqueioPreAutorizacaoTef(data, response.status)) {
                notificarAutorizacaoTefNaoIniciada(ModalTef, data);
                showNotification(
                    data.error || data.mensagem || 'Autorização não iniciada.',
                    'warning'
                );
                return respostaTefBloqueioPreAuth(data, idempotencyKey);
            }
            const codigoHttp = String(data.codigo || '').toUpperCase();
            if (codigoHttp === 'VALIDACAO_FISCAL_FALHOU') {
                liberarIdentidadeTentativaTefPdv();
                notificarAutorizacaoTefNaoIniciada(ModalTef, data);
                const detalheErros = Array.isArray(data.erros) && data.erros.length
                    ? ` ${data.erros.join(' · ')}`
                    : '';
                showNotification(
                    (data.mensagem || 'Validação fiscal falhou.') + detalheErros,
                    'warning'
                );
                return {
                    ...data,
                    sucesso: false,
                    aprovado: false,
                    autorizacaoIniciada: false,
                    podeNovaCobranca: true,
                    retryAllowed: false,
                    idempotency_key: idempotencyKey
                };
            }
            const classificacao = Idem && typeof Idem.classificarResposta === 'function'
                ? Idem.classificarResposta(data, { httpStatus: data.httpStatus || response.status })
                : null;
            const classificacaoFinanceira = classificarTentativaTefPdv(data, { httpStatus: response.status });
            const resultadoEstruturado = data.permite_nova_tentativa === true
                || classificacaoFinanceira.mensagemChave === 'NAO_REALIZADO'
                || classificacaoFinanceira.estado === 'UNKNOWN'
                || classificacaoFinanceira.estado === 'RECOVERY_REQUIRED'
                || classificacaoFinanceira.estado === 'CONFIRMED_DECLINED'
                || classificacaoFinanceira.estado === 'CONFIRMED_CANCELLED'
                || classificacaoFinanceira.estado === 'CONFIRMED_SUCCESS'
                || data.inconclusivo === true
                || Boolean(data.status);
            if (!resultadoEstruturado) {
                throw new Error(data.error || data.mensagem || 'Erro ao processar TEF.');
            }
            const naoRealizadoHttp = classificacaoFinanceira.mensagemChave === 'NAO_REALIZADO'
                || data.permite_nova_tentativa === true;
            if (!naoRealizadoHttp && (classificacao?.inconclusivo || data.inconclusivo === true
                || classificacaoFinanceira.estado === 'UNKNOWN'
                || classificacaoFinanceira.estado === 'RECOVERY_REQUIRED')) {
                if (ModalTef && typeof ModalTef.notificar === 'function') {
                    ModalTef.notificar({
                        tipo: 'TIMEOUT',
                        codigo: data.codigo || 'TIMEOUT',
                        financialState: data.financialState || 'UNKNOWN',
                        inconclusivo: true,
                        transacaoId: data.transacao_id || data.transacaoId || null,
                        fonte: 'local'
                    });
                }
                showNotification('Aguardar reconciliação. Nenhuma nova cobrança.', 'warning');
                return { ...data, inconclusivo: true, retryAllowed: false, idempotency_key: idempotencyKey };
            }
        }

        const aprovado = data.aprovado === true
            || data.sucesso === true
            || data.status === 'aprovado';

        if (!aprovado) {
            const codigo = String(data.codigo || '').toUpperCase();
            // Continuidade pendente de operador (sem timeout) não vira "inconclusivo financeiro"
            if (Cont && Cont.ehContinuidade(data)) {
                if (ModalTef && typeof ModalTef.notificar === 'function') {
                    ModalTef.notificar({ tipo: 'PROCESSANDO', codigo: data.codigo || '99', transacaoId: data.transacao_id || data.transacaoId || null, fonte: 'local' });
                }
                showNotification(
                    data.mensagem || 'TEF ainda aguarda continuidade. Não inicie outra cobrança.',
                    'warning'
                );
                return { ...data, retryAllowed: false, idempotency_key: idempotencyKey };
            }
            const classificacaoTentativa = classificarTentativaTefPdv(data, { httpStatus: response.status });
            if (classificacaoTentativa.estado === 'UNKNOWN' || classificacaoTentativa.estado === 'RECOVERY_REQUIRED') {
                if (ModalTef && typeof ModalTef.notificar === 'function') {
                    ModalTef.notificar({
                        tipo: 'TIMEOUT',
                        codigo,
                        financialState: 'UNKNOWN',
                        inconclusivo: true,
                        transacaoId: data.transacao_id || data.transacaoId || null,
                        fonte: 'local'
                    });
                }
                showNotification(mensagemTentativaTefPdv(classificacaoTentativa), 'warning');
                return {
                    ...data,
                    inconclusivo: true,
                    retryAllowed: false,
                    podeNovaCobranca: false,
                    idempotency_key: idempotencyKey,
                    classificacaoTentativa
                };
            }
            if (
                classificacaoTentativa.estado === 'CONFIRMED_CANCELLED'
                || classificacaoTentativa.estado === 'CONFIRMED_DECLINED'
            ) {
                liberarIdentidadeTentativaTefPdv();
                if (ModalTef && typeof ModalTef.notificar === 'function') {
                    ModalTef.notificar({
                        tipo: classificacaoTentativa.estado === 'CONFIRMED_CANCELLED' ? 'CANCELADO' : 'NEGADO',
                        codigo,
                        financialState: classificacaoTentativa.estado === 'CONFIRMED_CANCELLED'
                            ? 'CONFIRMED_CANCELLED'
                            : 'CONFIRMED_DENIED',
                        transacaoId: data.transacao_id || data.transacaoId || null,
                        fonte: 'local'
                    });
                }
                // PIX/cartão recusado: não deixar modal/backdrop travar o PDV.
                if (typeof pdvDestravarUiAposDesfechoTef === 'function') {
                    pdvDestravarUiAposDesfechoTef();
                } else if (ModalTef && typeof ModalTef.encerrar === 'function') {
                    try { ModalTef.encerrar(); } catch (_) { /* ignore */ }
                }
                showNotification(
                    classificacaoTentativa.mensagemChave === 'NAO_REALIZADO'
                        ? mensagemTentativaTefPdv(classificacaoTentativa)
                        : (data.mensagem || mensagemTentativaTefPdv(classificacaoTentativa)),
                    'warning'
                );
                return {
                    ...data,
                    sucesso: false,
                    aprovado: false,
                    status: data.status || (classificacaoTentativa.estado === 'CONFIRMED_CANCELLED' ? 'cancelado' : 'negado'),
                    podeNovaCobranca: true,
                    retryAllowed: false,
                    idempotency_key: idempotencyKey,
                    classificacaoTentativa
                };
            }
            if (ModalTef && typeof ModalTef.notificar === 'function') {
                ModalTef.notificar({
                    tipo: 'NEGADO',
                    codigo,
                    financialState: 'CONFIRMED_DENIED',
                    transacaoId: data.transacao_id || data.transacaoId || null,
                    fonte: 'local'
                });
            }
            liberarIdentidadeTentativaTefPdv();
            if (typeof pdvDestravarUiAposDesfechoTef === 'function') {
                pdvDestravarUiAposDesfechoTef();
            }
            return {
                ...data,
                sucesso: false,
                aprovado: false,
                podeNovaCobranca: true,
                mensagem: data.mensagem || mensagemTentativaTefPdv({ estado: 'CONFIRMED_DECLINED' }),
                idempotency_key: idempotencyKey
            };
        }

        if (ModalTef && typeof ModalTef.notificar === 'function') {
            ModalTef.notificar({
                tipo: 'APROVADO',
                financialState: 'CONFIRMED_SUCCESS',
                codigo: data.codigo || '00',
                transacaoId: data.transacao_id || data.transacaoId || null,
                fonte: 'local'
            });
        }

        // PIX: o QR já foi exibido no modal TEF durante a continuidade.
        // Não abrir modalPixTefPDV após aprovação — ele nasce em #modal-container
        // e fica atrás do modal TEF (body), bloqueando "Continuar venda" e a
        // Persistência/Conclusão da venda.
        if (ehPixTef && ModalTef && typeof ModalTef.ocultarQrPix === 'function') {
            ModalTef.ocultarQrPix();
        }

        showNotification(ehPixTef ? 'PIX TEF aprovado.' : 'Pagamento TEF aprovado.', 'success');

        // TEF-IMPRESSÃO-01 — arma sequência lojista→portador→DANFE na impressora do PDV.
        // Não usa ESC/POS USB separado; DANFE só após NFC-e (quando fiscal).
        try {
            const txPrintId = data.transacao_id || data.transacaoId || null;
            const Cont = window.ImpressaoContinuaTefDanfe;
            if (txPrintId && Cont && typeof Cont.armarAposTef === 'function') {
                const aguardarDanfe = opcoes.emitir_fiscal === true
                    || opcoes.emitirFiscal === true
                    || window.pdvEmitirFiscalNaVenda === true
                    || String(opcoes.fluxo_venda || '').toLowerCase() === 'fiscal';
                const arm = await Cont.armarAposTef({
                    vendaId: vendaIdValido ? vendaId : (opcoes.venda_id || opcoes.vendaId || null),
                    transacaoId: Number(txPrintId),
                    aguardarDanfe
                });
                console.log('[IMPRESSAO-CONTINUA] pós-TEF', arm && arm.codigo);
            } else if (!txPrintId) {
                console.warn('Impressão TEF omitida: transacaoId ausente após aprovação.');
            }
        } catch (printError) {
            console.error('Erro impressão contínua TEF:', printError);
        }

        return data;

    } catch (error) {
        console.error('Erro TEF:', error);
        if (Idem && idempotencyKey && typeof Idem.registrarResultado === 'function') {
            Idem.registrarResultado(
                idempotencyKey,
                { codigo: 'TEF_ERRO', status: 'erro', mensagem: error.message },
                { falhaAntesEnvio: !envioIniciado }
            );
        }
        try {
            const ModalTefErr = window.PdvTefProcessamentoModal;
            if (ModalTefErr && typeof ModalTefErr.notificar === 'function') {
                ModalTefErr.notificar({
                    tipo: 'TIMEOUT',
                    codigo: 'TEF_ERRO',
                    financialState: 'UNKNOWN',
                    fonte: 'local',
                    mensagem: error.message || 'Erro ao processar TEF.'
                });
            }
        } catch (_) { /* ignore */ }
        if (typeof pdvDestravarUiAposDesfechoTef === 'function') {
            pdvDestravarUiAposDesfechoTef();
        }
        showNotification(error.message || 'Erro ao processar TEF.', 'danger');
        return null;
    } finally {
        window.__tefPagamentoEmAndamento = false;
        try { reativarAtalhosRecebimentoSeAbertoPdv(); } catch (_) { /* ignore */ }
    }
}

function rotuloFormaRecebimentoNaoFiscal(forma) {
    const f = String(forma || '').toLowerCase().trim();
    if (f === 'pix') return 'PIX';
    if (f === 'dinheiro' || f === 'cash' || f === 'especie' || f === 'espécie') return 'Dinheiro';
    if (f.includes('credito') || f === 'credito') return 'Cartão de Crédito';
    if (f.includes('debito') || f === 'debito') return 'Cartão de Débito';
    if (f === 'cartao' || f.includes('cartao')) return 'Cartão';
    if (f === 'prazo') return 'A Prazo';
    return forma ? String(forma) : '—';
}

function isFormaDinheiroNaoFiscal(forma) {
    const f = String(forma || '').toLowerCase().trim();
    return f === 'dinheiro' || f === 'cash' || f === 'especie' || f === 'espécie';
}

/** Mapeia forma TEF/checkout para as 3 opções do modal B (pix | dinheiro | cartao). */
function normalizarFormaNaoFiscalUi(forma) {
    const f = String(forma || '')
        .toLowerCase()
        .trim()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');
    if (!f) return 'cartao';
    if (f === 'pix' || f === 'pix_tef' || f.includes('pix')) return 'pix';
    if (f === 'dinheiro' || f === 'cash' || f === 'especie') return 'dinheiro';
    if (
        f === 'cartao'
        || f.includes('cartao')
        || f.includes('credito')
        || f.includes('debito')
        || f === 'credito'
        || f === 'debito'
    ) {
        return 'cartao';
    }
    return 'cartao';
}

/**
 * Resolve a única forma já escolhida para a parcela não fiscal.
 * Retorna null apenas se não for possível inferir (mantém seletor legado).
 */
function resolverFormaPagamentoNaoFiscalConhecida(opcoes = {}) {
    const mistos = Array.isArray(opcoes.pagamentosMistos) ? opcoes.pagamentosMistos : [];
    if (mistos.length > 0) {
        const formas = mistos
            .map((p) => String(p.forma_pagamento || p.forma || '').toLowerCase().trim())
            .filter(Boolean);
        const unicas = [...new Set(formas)];
        if (unicas.length === 1) return unicas[0];
        const dinheiro = mistos.find((p) => isFormaDinheiroNaoFiscal(p.forma_pagamento || p.forma));
        if (dinheiro) return String(dinheiro.forma_pagamento || dinheiro.forma).toLowerCase().trim();
    }

    const candidata = String(
        opcoes.formaPagamento
        || opcoes.forma_pagamento
        || formaPagamentoSelecionadaPDV
        || ''
    ).toLowerCase().trim();

    if (candidata && candidata !== 'misto') return candidata;
    return null;
}

/**
 * Recebimento B: sempre permite trocar a forma (PIX / Dinheiro / Cartão).
 * Padrão = mesma modalidade do TEF (A), ou a pré-definida do checkout.
 */
function abrirModalPagamentoNaoFiscal(valor, onConfirm, onCancel, formaPredefinida) {
    const valorNum = Number(valor || 0);
    const formaBruta = formaPredefinida
        ? String(formaPredefinida).toLowerCase().trim()
        : resolverFormaPagamentoNaoFiscalConhecida({
            pagamentosMistos,
            formaPagamento: formaPagamentoSelecionadaPDV
        });
    const formaInicial = normalizarFormaNaoFiscalUi(
        formaBruta
        || (typeof obterFormaPagamentoFiscal === 'function' ? obterFormaPagamentoFiscal() : '')
        || 'cartao'
    );

    if (valorNum <= 0) {
        if (typeof onConfirm === 'function') {
            onConfirm({
                forma_pagamento: formaInicial,
                valor: 0
            });
        }
        return;
    }

    const corpoConfirmacao = `
            <p class="mb-2 fw-semibold text-dark">Cobrança da parte <u>não fiscal</u> da venda.</p>
            <p class="text-muted mb-2">Recebimento A (TEF) já encerrado. Confirme ou altere a forma do Recebimento B.</p>
            <h4 class="text-center mb-3">Valor a cobrar: ${formatCurrency(valorNum)}</h4>
            <div class="mb-2">
                <small class="text-muted d-block mb-2">Forma de recebimento (padrão = TEF)</small>
                <div class="payment-methods d-flex flex-wrap gap-2 justify-content-center">
                    <button type="button" class="nao-fiscal-method-btn btn btn-outline-primary" data-pagamento="pix">PIX</button>
                    <button type="button" class="nao-fiscal-method-btn btn btn-outline-primary" data-pagamento="dinheiro">Dinheiro</button>
                    <button type="button" class="nao-fiscal-method-btn btn btn-outline-primary" data-pagamento="cartao">Cartão</button>
                </div>
            </div>
            <div id="nao-fiscal-dinheiro-area" style="display:none;" class="mt-3 p-3 bg-light rounded">
                <label for="nao-fiscal-valor-recebido" class="form-label fw-bold">Valor Recebido:</label>
                <input type="number" step="0.01" class="form-control form-control-lg text-end" id="nao-fiscal-valor-recebido" placeholder="0,00">
                <div class="mt-2">
                    <span class="fw-bold text-success">Troco: </span>
                    <span id="nao-fiscal-troco">${formatCurrency(0)}</span>
                </div>
            </div>
        `;

    const modalHtml = `
        <div class="modal fade" id="pagamentoNaoFiscalModal" tabindex="-1" aria-hidden="true" data-bs-backdrop="static" data-bs-keyboard="false">
            <div class="modal-dialog modal-dialog-centered">
                <div class="modal-content border-warning">
                    <div class="modal-header bg-warning-subtle">
                        <h5 class="modal-title">Cobrança não fiscal — Recebimento B</h5>
                        <button type="button" class="btn-close" data-bs-dismiss="modal"></button>
                    </div>
                    <div class="modal-body">
                        ${corpoConfirmacao}
                    </div>
                    <div class="modal-footer">
                        <button type="button" class="btn btn-secondary" data-bs-dismiss="modal">Cancelar</button>
                        <button type="button" class="btn btn-warning" id="confirmar-pagamento-nao-fiscal">Confirmar cobrança B</button>
                    </div>
                </div>
            </div>
        </div>
    `;

    $('#modal-container').html(modalHtml);

    const modalEl = document.getElementById('pagamentoNaoFiscalModal');
    const modal = new bootstrap.Modal(modalEl);
    let formaSelecionada = formaInicial;
    let confirmado = false;

    function atualizarTrocoNaoFiscal() {
        const recebido = parseFloat($('#nao-fiscal-valor-recebido').val()) || 0;
        const troco = Math.max(0, recebido - valorNum);
        $('#nao-fiscal-troco').text(formatCurrency(troco));
    }

    function selecionarFormaNaoFiscal(tipo) {
        const normalizada = normalizarFormaNaoFiscalUi(tipo);
        formaSelecionada = normalizada;
        $('.nao-fiscal-method-btn').removeClass('active btn-primary').addClass('btn-outline-primary');
        $(`.nao-fiscal-method-btn[data-pagamento="${normalizada}"]`)
            .removeClass('btn-outline-primary')
            .addClass('active btn-primary');

        if (isFormaDinheiroNaoFiscal(normalizada)) {
            $('#nao-fiscal-dinheiro-area').show();
            $('#nao-fiscal-valor-recebido').val(valorNum.toFixed(2));
            atualizarTrocoNaoFiscal();
        } else {
            $('#nao-fiscal-dinheiro-area').hide();
        }
    }

    modalEl.addEventListener('hidden.bs.modal', function handler() {
        modalEl.removeEventListener('hidden.bs.modal', handler);
        $(document).off('keydown.recebimentoBModal');
        $('#nao-fiscal-valor-recebido').off('keydown.recebimentoB');
        if (!confirmado && typeof onCancel === 'function') {
            onCancel();
        }
    }, { once: true });

    $('.nao-fiscal-method-btn').off('click').on('click', function () {
        selecionarFormaNaoFiscal($(this).data('pagamento'));
    });

    $('#nao-fiscal-valor-recebido').off('input').on('input', atualizarTrocoNaoFiscal);

    function confirmarPagamentoNaoFiscal() {
        if (confirmado) return;
        if (isFormaDinheiroNaoFiscal(formaSelecionada)) {
            const $recebido = $('#nao-fiscal-valor-recebido');
            if ($recebido.length) {
                const recebido = parseFloat($recebido.val()) || 0;
                if (recebido + 0.009 < valorNum) {
                    showNotification('Valor recebido insuficiente.', 'warning');
                    return;
                }
            }
        }

        confirmado = true;
        $(document).off('keydown.recebimentoBModal');
        $('#nao-fiscal-valor-recebido').off('keydown.recebimentoB');
        modal.hide();
        if (typeof onConfirm === 'function') {
            onConfirm({
                forma_pagamento: formaSelecionada,
                valor: valorNum,
                valor_recebido: isFormaDinheiroNaoFiscal(formaSelecionada)
                    ? (parseFloat($('#nao-fiscal-valor-recebido').val()) || valorNum)
                    : undefined
            });
        }
    }

    $('#confirmar-pagamento-nao-fiscal').off('click').on('click', confirmarPagamentoNaoFiscal);
    $('#nao-fiscal-valor-recebido').off('keydown.recebimentoB').on('keydown.recebimentoB', function (e) {
        if (e.key === 'Enter' || e.which === 13) {
            e.preventDefault();
            confirmarPagamentoNaoFiscal();
        }
    });
    $(document).off('keydown.recebimentoBModal').on('keydown.recebimentoBModal', function (e) {
        if ((e.key !== 'Enter' && e.which !== 13) || !$('#pagamentoNaoFiscalModal').hasClass('show')) {
            return;
        }
        if ($(e.target).is('textarea')) return;
        e.preventDefault();
        confirmarPagamentoNaoFiscal();
    });

    modal.show();
    selecionarFormaNaoFiscal(formaInicial);
    if (isFormaDinheiroNaoFiscal(formaInicial)) {
        setTimeout(() => $('#nao-fiscal-valor-recebido').trigger('focus'), 50);
    } else {
        setTimeout(() => $('#confirmar-pagamento-nao-fiscal').trigger('focus'), 50);
    }
}

function abrirModalConfirmacaoFiscalManual(valor, onConfirm, onCancel) {
    const valorNum = Number(valor || 0);

    if (valorNum <= 0) {
        if (typeof onConfirm === 'function') {
            onConfirm();
        }
        return;
    }

    const modalHtml = `
        <div class="modal fade" id="confirmacaoFiscalManualModal" tabindex="-1" aria-hidden="true">
            <div class="modal-dialog">
                <div class="modal-content">
                    <div class="modal-header">
                        <h5 class="modal-title">Confirmação de Recebimento A</h5>
                        <button type="button" class="btn-close" data-bs-dismiss="modal"></button>
                    </div>
                    <div class="modal-body">
                        <p class="mb-2">Recebimento A</p>
                        <h4 class="text-center mb-0">Valor: ${formatCurrency(valorNum)}</h4>
                    </div>
                    <div class="modal-footer">
                        <button type="button" class="btn btn-secondary" data-bs-dismiss="modal">Cancelar</button>
                        <button type="button" class="btn btn-primary" id="confirmar-recebimento-fiscal-manual">Confirmar</button>
                    </div>
                </div>
            </div>
        </div>
    `;

    $('#modal-container').html(modalHtml);

    const modalEl = document.getElementById('confirmacaoFiscalManualModal');
    const modal = new bootstrap.Modal(modalEl);
    let confirmado = false;

    modalEl.addEventListener('hidden.bs.modal', function handler() {
        modalEl.removeEventListener('hidden.bs.modal', handler);
        if (!confirmado && typeof onCancel === 'function') {
            onCancel();
        }
    }, { once: true });

    function confirmarRecebimentoFiscalManual() {
        if (confirmado) return;
        confirmado = true;
        $(document).off('keydown.recebimentoA');
        modal.hide();
        if (typeof onConfirm === 'function') {
            onConfirm();
        }
    }

    $('#confirmar-recebimento-fiscal-manual').off('click').on('click', confirmarRecebimentoFiscalManual);
    $(document).off('keydown.recebimentoA').on('keydown.recebimentoA', function (e) {
        if ((e.key !== 'Enter' && e.which !== 13) || !$('#confirmacaoFiscalManualModal').hasClass('show')) {
            return;
        }
        if ($(e.target).is('textarea')) return;
        e.preventDefault();
        confirmarRecebimentoFiscalManual();
    });

    modalEl.addEventListener('hidden.bs.modal', function limparAtalho() {
        modalEl.removeEventListener('hidden.bs.modal', limparAtalho);
        $(document).off('keydown.recebimentoA');
    }, { once: true });

    modal.show();
}

async function obterModoConfirmacaoFiscal() {
    try {
        const response = await fetch(`${API_URL}/configuracoes-avancadas/confirmacao-fiscal`, {
            method: 'GET',
            headers: {
                Authorization: `Bearer ${localStorage.getItem('token') || ''}`
            }
        });

        if (!response.ok) {
            return 'TEF';
        }

        const data = await response.json();
        const modo = String(data.modo_confirmacao_fiscal || 'TEF').toUpperCase().trim();
        return modo === 'MANUAL' ? 'MANUAL' : 'TEF';
    } catch (error) {
        console.error('Erro ao obter modo de confirmação fiscal:', error);
        return 'TEF';
    }
}

/** Cache curto: evita GET /tef/fluxo-pdv a cada abertura do Recebimento. */
let pdvTefHabilitadoCache = { valor: null, em: 0 };
const PDV_TEF_HABILITADO_CACHE_MS = 60000;

async function obterTefHabilitadoConfig(opcoes) {
    const propagarErro = opcoes && opcoes.propagarErro === true;
    const forcar = opcoes && opcoes.forcar === true;
    const agora = Date.now();
    if (!forcar
        && pdvTefHabilitadoCache.valor !== null
        && (agora - pdvTefHabilitadoCache.em) < PDV_TEF_HABILITADO_CACHE_MS) {
        return pdvTefHabilitadoCache.valor === true;
    }
    try {
        const response = await fetch(`${API_URL}/tef/fluxo-pdv`, {
            method: 'GET',
            headers: {
                Authorization: `Bearer ${localStorage.getItem('token')}`
            }
        });
        if (!response.ok) {
            if (propagarErro) {
                throw new Error(`Consulta de configuração TEF falhou (HTTP ${response.status}).`);
            }
            return false;
        }
        const fluxo = await response.json();
        const habilitado = fluxo.tefHabilitado === true;
        pdvTefHabilitadoCache = { valor: habilitado, em: Date.now() };
        return habilitado;
    } catch (error) {
        console.error('Erro ao verificar configuração TEF:', error);
        if (propagarErro) throw error;
        return false;
    }
}

function pagamentoMistoExigeTef(pagamentos) {
    return (pagamentos || []).some((pagamento) =>
        formaPagamentoUsaTEF(normalizarFormaPagamentoTEF(pagamento.forma_pagamento))
    );
}

async function confirmarRecebimentoFiscalManual(valorFiscal) {
    await new Promise((resolve, reject) => {
        abrirModalConfirmacaoFiscalManual(
            valorFiscal,
            resolve,
            () => reject(new Error('Recebimento A cancelado.'))
        );
    });
}

function decidirFluxoRecebimentosAB(valorA, valorB, opcoes) {
    opcoes = opcoes || {};
    const totalComercial = Math.round(Number(
        opcoes.totalComercial != null ? opcoes.totalComercial : (Number(valorA || 0) + Number(valorB || 0))
    ) * 100) / 100;
    const fluxoFiscal = opcoes.fluxoVendaFiscal === true;

    if (!fluxoFiscal) {
        const b = totalComercial > 0
            ? totalComercial
            : Math.round(Number(valorB || 0) * 100) / 100;
        return {
            fluxoVenda: 'nao_fiscal',
            valorA: 0,
            valorB: b,
            abrirA: false,
            abrirB: b > 0,
            somenteA: false,
            somenteB: b > 0,
            mista: false,
            ordem: b > 0 ? ['B'] : []
        };
    }

    const a = Math.round(Number(valorA || 0) * 100) / 100;
    const b = Math.round(Number(valorB || 0) * 100) / 100;
    const abrirA = a > 0;
    const abrirB = b > 0;
    const ordem = [];
    if (abrirA) ordem.push('A');
    if (abrirB) ordem.push('B');
    return {
        fluxoVenda: 'fiscal',
        valorA: a,
        valorB: b,
        abrirA,
        abrirB,
        somenteA: abrirA && !abrirB,
        somenteB: !abrirA && abrirB,
        mista: abrirA && abrirB,
        ordem
    };
}

async function confirmarRecebimentoB(valorB) {
    const valor = Math.round(Number(valorB || 0) * 100) / 100;
    if (!(valor > 0)) return;
    const formaNaoFiscal = resolverFormaPagamentoNaoFiscalConhecida({
        pagamentosMistos,
        formaPagamento: formaPagamentoSelecionadaPDV
    });
    await new Promise((resolve, reject) => {
        abrirModalPagamentoNaoFiscal(
            valor,
            resolve,
            () => reject(new Error('Recebimento B cancelado.')),
            formaNaoFiscal
        );
    });
}

if (typeof window !== 'undefined') {
    window.decidirFluxoRecebimentosAB = decidirFluxoRecebimentosAB;
}

function distribuirQuantidadeVendaLocal(quantidadeVendida, saldoFiscal, saldoNaoFiscal, vendaFiscal = false, opcoes = {}) {
    quantidadeVendida = Number(quantidadeVendida || 0);
    saldoFiscal = Number(saldoFiscal || 0);
    saldoNaoFiscal = Number(saldoNaoFiscal || 0);
    const priorizarFiscal = vendaFiscal === true;
    const opts = opcoes && typeof opcoes === 'object' ? opcoes : {};
    const itemFiscal = Number(opts.itemFiscal) !== 0;

    if (opts.semControleEstoque === true) {
        const quantidadeFiscal = itemFiscal ? quantidadeVendida : 0;
        return {
            sucesso: true,
            quantidadeFiscal,
            quantidadeNaoFiscal: quantidadeVendida - quantidadeFiscal,
            estoqueTotal: 0
        };
    }

    const estoqueTotal = saldoFiscal + saldoNaoFiscal;
    let quantidadeFiscal;
    let quantidadeNaoFiscal;

    if (quantidadeVendida > estoqueTotal) {
        if (!pdvVendaSemEstoquePermitida(opts.produto)) {
            return {
                sucesso: false,
                estoqueTotal
            };
        }
        // Excedente da venda sem estoque (item_fiscal + E-Comprometido) só é decidido pelo motor do backend.
        return {
            sucesso: false,
            distribuicaoOficialNecessaria: true,
            estoqueTotal
        };
    }

    if (priorizarFiscal) {
        quantidadeFiscal = Math.min(quantidadeVendida, saldoFiscal);
        quantidadeNaoFiscal = quantidadeVendida - quantidadeFiscal;
    } else {
        quantidadeNaoFiscal = Math.min(quantidadeVendida, saldoNaoFiscal);
        quantidadeFiscal = quantidadeVendida - quantidadeNaoFiscal;
    }

    return {
        sucesso: true,
        quantidadeFiscal,
        quantidadeNaoFiscal
    };
}

function calcularDistribuicaoFiscalLocal(itens, vendaFiscal = false) {
    let totalFiscal = 0;
    let totalNaoFiscal = 0;
    const itensDistribuidos = [];

    for (const item of itens) {
        const produto = produtosDisponiveis.find(
            (p) => Number(p.id) === Number(item.produto_id || item.id)
        );
        const disponivel = pdvSaldosDisponiveisMotorProduto(produto || {});
        const qtdVenda = Number(item.quantidade || 0);
        const qtdEstoque = item.quantidade_estoque != null && item.quantidade_estoque !== ''
            ? Number(item.quantidade_estoque)
            : qtdVenda;
        const controlaEstoque = produtoControlaEstoquePdv(produto);
        let saldoFiscalMotor = disponivel.saldo_fiscal;
        let saldoNaoFiscalMotor = disponivel.saldo_nao_fiscal;
        const intentTransf = Number(item.transferencia_nao_fiscal_para_fiscal || 0);
        if (controlaEstoque && intentTransf > 0) {
            const prep = calcularTransferenciaNaoFiscalParaFiscalPdv({
                quantidade: qtdEstoque,
                saldoFiscal: saldoFiscalMotor,
                saldoNaoFiscal: saldoNaoFiscalMotor
            });
            if (prep.podeTransferir) {
                saldoFiscalMotor = prep.saldoFiscal + prep.quantidadeTransferir;
                saldoNaoFiscalMotor = prep.saldoNaoFiscal - prep.quantidadeTransferir;
            }
        }
        const resultado = distribuirQuantidadeVendaLocal(
            qtdEstoque,
            saldoFiscalMotor,
            saldoNaoFiscalMotor,
            vendaFiscal,
            {
                semControleEstoque: !controlaEstoque,
                itemFiscal: Number(produto && produto.item_fiscal) !== 0,
                produto
            }
        );

        if (!resultado.sucesso) {
            return {
                sucesso: false,
                error: resultado.distribuicaoOficialNecessaria
                    ? `Não foi possível obter a distribuição fiscal oficial para ${produto?.nome || 'produto'} (venda sem estoque). Verifique a conexão com o servidor e tente novamente.`
                    : `Saldo insuficiente para ${produto?.nome || 'produto'}. Disponível: ${resultado.estoqueTotal}`
            };
        }

        const centavos = (v) => Math.round((Number(v || 0) + Number.EPSILON) * 100);
        const precoUnitario = Number(item.preco_unitario_interno || item.preco_unitario || 0);
        const subtotalVenda = item.subtotal != null && item.subtotal !== ''
            ? Number(item.subtotal)
            : Number((qtdVenda * precoUnitario).toFixed(2));
        const centavosLinha = Math.max(0, centavos(subtotalVenda));
        let centavosFiscal;
        if (resultado.quantidadeNaoFiscal <= 1e-9) {
            centavosFiscal = centavosLinha;
        } else if (resultado.quantidadeFiscal <= 1e-9) {
            centavosFiscal = 0;
        } else if (qtdEstoque > 0 && qtdEstoque !== qtdVenda) {
            centavosFiscal = centavos(subtotalVenda * (resultado.quantidadeFiscal / qtdEstoque));
        } else {
            centavosFiscal = centavos(resultado.quantidadeFiscal * precoUnitario);
        }
        centavosFiscal = Math.max(0, Math.min(centavosLinha, centavosFiscal));
        const valorFiscal = centavosFiscal / 100;
        const valorNaoFiscal = (centavosLinha - centavosFiscal) / 100;

        totalFiscal += valorFiscal;
        totalNaoFiscal += valorNaoFiscal;

        itensDistribuidos.push({
            produto_id: item.produto_id || item.id,
            quantidade_fiscal: resultado.quantidadeFiscal,
            quantidade_nao_fiscal: resultado.quantidadeNaoFiscal,
            valor_fiscal: valorFiscal,
            valor_nao_fiscal: valorNaoFiscal
        });
    }

    return {
        sucesso: true,
        valor_fiscal: Number(totalFiscal.toFixed(2)),
        valor_nao_fiscal: Number(totalNaoFiscal.toFixed(2)),
        itens: itensDistribuidos
    };
}

/**
 * TEF-MIXED-PAYMENT-02: grava parcelas do Motor nos itens comerciais
 * antes de persistir (TEF aguardando / venda). Sem isso, o backend
 * promovia quantidade/subtotal comercial a fiscal e o XML misturava NF.
 */
function aplicarDistribuicaoFiscalNosItensPdv(itensComerciais, distribuicaoItens) {
    const fila = new Map();
    for (const d of (distribuicaoItens || [])) {
        const id = Number(d && d.produto_id);
        if (!Number.isFinite(id)) continue;
        if (!fila.has(id)) fila.set(id, []);
        fila.get(id).push(d);
    }
    return (itensComerciais || []).map((item) => {
        const id = Number(item.produto_id != null ? item.produto_id : item.id);
        const lista = fila.get(id) || [];
        const d = lista.shift();
        if (!d) return item;
        const qf = Number(d.quantidade_fiscal || 0);
        const qnf = Number(d.quantidade_nao_fiscal || 0);
        const vf = Math.round((Number(d.valor_fiscal || 0) + Number.EPSILON) * 100) / 100;
        const vnf = Math.round((Number(d.valor_nao_fiscal || 0) + Number.EPSILON) * 100) / 100;
        return {
            ...item,
            quantidade_fiscal: qf,
            quantidade_nao_fiscal: qnf,
            valor_fiscal: vf,
            valor_nao_fiscal: vnf,
            item_fiscal: qf > 0 && vf > 0 ? 1 : 0
        };
    });
}

/**
 * Pré-cálculo fiscal (Hotfix 3.11A + RC7.10.1): envia pagamentos e
 * desconto/acréscimo para o backend aplicar Valor Fiscal Líquido oficial.
 * Não converte / não resume o vetor — payload original do operador.
 */
async function precalcularDistribuicaoFiscalVenda(
    itens,
    vendaFiscal = false,
    pagamentos = [],
    desconto = 0,
    acrescimo = 0
) {
    const pagamentosPayload = Array.isArray(pagamentos) ? pagamentos : [];
    try {
        const response = await fetch(`${API_URL}/vendas/pre-calcular-distribuicao`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${localStorage.getItem('token') || ''}`
            },
            body: JSON.stringify(getTerminalRequestData({
                itens,
                emitir_fiscal: vendaFiscal,
                pagamentos: pagamentosPayload,
                desconto: Number(desconto || 0),
                acrescimo: Number(acrescimo || 0)
            }))
        });

        const data = await response.json().catch(() => ({}));

        if (response.ok && data.sucesso) {
            return { ...data, liquido_aplicado_backend: true };
        }

        if (!response.ok && data.error) {
            return { sucesso: false, error: data.error };
        }
    } catch (error) {
        console.warn('Falha na API pre-calcular-distribuicao, usando cálculo local:', error);
    }

    return calcularDistribuicaoFiscalLocal(itens, vendaFiscal);
}

/**
 * Fallback local — espelho do cálculo oficial backend/services/vendas/valorFiscalLiquido.js
 * (RC7.10.1). Usado só se o pré-cálculo remoto falhar.
 */
function aplicarDescontoProporcionalDistribuicao(distribuicao, subtotal, desconto, acrescimo = 0) {
    const brutoFiscal = Number(distribuicao?.valor_fiscal || 0);
    const brutoNaoFiscal = Number(distribuicao?.valor_nao_fiscal || 0);
    const subtotalNum = Number(subtotal || 0) > 0
        ? Number(subtotal || 0)
        : Math.round((brutoFiscal + brutoNaoFiscal) * 100) / 100;
    const descontoNum = Math.max(0, Number(desconto || 0));
    const acrescimoNum = Math.max(0, Number(acrescimo || 0));
    const totalLiquido = Math.max(0, Math.round((subtotalNum - descontoNum + acrescimoNum) * 100) / 100);

    if (subtotalNum <= 0 || (descontoNum <= 0 && acrescimoNum <= 0) || totalLiquido === subtotalNum) {
        return {
            valor_fiscal: brutoFiscal,
            valor_nao_fiscal: brutoNaoFiscal
        };
    }

    const fator = totalLiquido / subtotalNum;
    let valorFiscal = Math.round(brutoFiscal * fator * 100) / 100;
    let valorNaoFiscal = Math.round(brutoNaoFiscal * fator * 100) / 100;
    const diff = Math.round((totalLiquido - valorFiscal - valorNaoFiscal) * 100) / 100;

    if (diff !== 0) {
        if (valorFiscal >= valorNaoFiscal) {
            valorFiscal = Math.round((valorFiscal + diff) * 100) / 100;
        } else {
            valorNaoFiscal = Math.round((valorNaoFiscal + diff) * 100) / 100;
        }
    }

    return {
        valor_fiscal: valorFiscal,
        valor_nao_fiscal: valorNaoFiscal
    };
}

async function processarVendaFiscalManual(dadosVenda, valorFiscal) {
    try {
        await confirmarRecebimentoFiscalManual(valorFiscal);
        pagamentoFiscalAtual = { manual: true, valor: valorFiscal };
        return { sucesso: true };
    } catch (error) {
        console.error('Erro na confirmação fiscal manual:', error);
        pagamentoFiscalAtual = null;
        return { sucesso: false, erro: error.message };
    }
}

async function processarVendaFiscalNaoFiscal(dadosVenda, totalFiscal) {
    try {
        const formaFiscal = obterFormaPagamentoFiscal();
        const retorno = await processarPagamentoTEF(
            formaFiscal,
            totalFiscal,
            obterParcelasParaTefPdv(formaFiscal)
        );

        if (!retorno || !(retorno.aprovado || retorno.sucesso || retorno.status === 'aprovado')) {
            throw new Error('Recebimento A não aprovado.');
        }

        pagamentoFiscalAtual = retorno;

        dadosVenda.pagamentoFiscal = {
            valor: totalFiscal,
            nsu: retorno.nsu,
            autorizacao: retorno.autorizacao,
            transacao_id: retorno.transacao_id
        };

        return { sucesso: true, tefFiscal: retorno };
    } catch (error) {
        console.error('Erro ao processar Recebimento A:', error);
        pagamentoFiscalAtual = null;
        return { sucesso: false, erro: error.message };
    }
}

function normalizarFormaPagamentoTEF(forma) {
    return TefFluxoPagamento.normalizarFormaPagamentoTEF(forma);
}

function formaPagamentoUsaTEF(forma) {
    return TefFluxoPagamento.formaPagamentoUsaTEF(forma);
}

function formaPagamentoGravacaoFiscalPDV(forma) {
    return TefFluxoPagamento.formaPagamentoGravacaoFiscal(forma);
}

function deveEnviarPagamentosProcessadosPdv(totalFiscal, totalNaoFiscal) {
    return Number(totalFiscal || 0) > 0 && Number(totalNaoFiscal || 0) <= 0;
}

function pdvVendaMistaFiscalNaoFiscal(totalFiscal, totalNaoFiscal) {
    return Number(totalFiscal || 0) > 0 && Number(totalNaoFiscal || 0) > 0;
}

function anexarTefAoPrimeiroPagamento(pagamentos, tef) {
    if (!tef || !Array.isArray(pagamentos) || pagamentos.length === 0) {
        return pagamentos;
    }
    return pagamentos.map((pagamento, indice) => {
        if (indice !== 0) return pagamento;
        const tefObj = typeof tef === 'object' ? tef : { transacao_id: tef };
        return {
            ...pagamento,
            tef_transacao_id: tefObj.transacao_id || pagamento.tef_transacao_id,
            nsu: tefObj.nsu || pagamento.nsu,
            autorizacao: tefObj.autorizacao || pagamento.autorizacao,
            bandeira: tefObj.bandeira || pagamento.bandeira,
            adquirente: tefObj.adquirente || pagamento.adquirente,
            tef: {
                ...(pagamento.tef || {}),
                ...tefObj,
                transacao_id: tefObj.transacao_id || pagamento.tef_transacao_id
            }
        };
    });
}

function normalizarPagamentosSemTef(pagamentos) {
    return (pagamentos || [])
        .filter((pagamento) => Number(pagamento.valor) > 0)
        .map((pagamento) => {
            const pagamentoSemTef = { ...pagamento };
            delete pagamentoSemTef.tef_transacao_id;
            delete pagamentoSemTef.tef;
            delete pagamentoSemTef.nsu;
            delete pagamentoSemTef.autorizacao;
            delete pagamentoSemTef.bandeira;
            delete pagamentoSemTef.adquirente;
            return {
                ...pagamentoSemTef,
                forma_pagamento: normalizarFormaPagamentoTEF(pagamento.forma_pagamento),
                valor: Number(pagamento.valor)
            };
        });
}

async function concluirPagamentoNaoFiscalVenda(vendaId, pagamentoOuLista, emitirFiscal = false) {
    if (!obterTerminalIdPdv()) {
        throw new Error('Terminal não registrado. Aguarde o registro do PDV ou reinicie a aplicação.');
    }

    // COR-02: pagamento não fiscal não pode concluir composição multi-TEF pendente.
    await garantirProtecaoSequencialMultiTefPdv(vendaId);
    const bloqueioNf = obterBloqueioConfirmacaoLegadoSequencialPdv(vendaId);
    if (bloqueioNf && bloqueioNf.bloqueado) {
        const erro = new Error(
            bloqueioNf.mensagem
            || 'Composição sequencial multi-TEF pendente — pagamento não fiscal bloqueado até S3.'
        );
        erro.codigo = bloqueioNf.codigo || 'SEQ_AGUARDA_CONFIRMACAO_MULTI_TEF';
        if (typeof showNotification === 'function') {
            showNotification(erro.message, 'warning');
        }
        throw erro;
    }

    const pagamentos = Array.isArray(pagamentoOuLista)
        ? pagamentoOuLista
        : (pagamentoOuLista ? [pagamentoOuLista] : []);

    const response = await fetch(`${API_URL}/vendas/${vendaId}/pagamento-nao-fiscal`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${localStorage.getItem('token')}`
        },
        body: JSON.stringify(getTerminalRequestData({
            pagamentos,
            emitir_fiscal: emitirFiscal
        }))
    });

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
        throw new Error(data.error || 'Erro ao registrar pagamento não fiscal.');
    }

    return data;
}

async function obterSaldoPagamentoNaoFiscalVenda(vendaId) {
    const response = await fetch(
        `${API_URL}/vendas/${vendaId}/pagamento-nao-fiscal${buildTerminalQueryString()}`,
        {
        headers: {
            'Authorization': `Bearer ${localStorage.getItem('token')}`
        }
    }
    );

    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
        throw new Error(data.error || 'Erro ao consultar pagamento não fiscal da venda.');
    }

    return data;
}

function fiscalAutorizadaParaImpressao(fiscal) {
    if (!fiscal || typeof fiscal !== 'object') {
        return false;
    }

    if (fiscal.status === 'sem_itens_fiscais') {
        return false;
    }

    if (fiscal.success === false) {
        return false;
    }

    return fiscal.status === 'autorizada' || fiscal.reused === true;
}

function processarFiscalPosPagamentoPosVenda(vendaId, resultado) {
    pagamentoFiscalAtual = null;
    const fiscal = resultado?.fiscal;
    const Cont = window.ImpressaoContinuaTefDanfe;

    if (fiscal?.status === 'sem_itens_fiscais') {
        showNotification(
            fiscal.message || 'Venda sem itens fiscais. NFC-e não necessária.',
            'info'
        );
        if (Cont && typeof Cont.aposSemDanfeAutorizado === 'function') {
            Cont.aposSemDanfeAutorizado({ vendaId }).catch(() => {});
        }
        return;
    }

    if (fiscal?.success === false) {
        showNotification(fiscal.message || 'Erro ao emitir NFC-e.', 'danger');
        mostrarModalErroNFCe(vendaId, fiscal.message || 'NFC-e não autorizada.');
        // TEF-IMPRESSÃO-01 — sem DANFE autorizado: imprime só vias TEF pendentes.
        if (Cont && typeof Cont.aposSemDanfeAutorizado === 'function') {
            Cont.aposSemDanfeAutorizado({ vendaId }).catch(() => {});
        }
        return;
    }

    if (fiscalAutorizadaParaImpressao(fiscal)) {
        showNotification('NFC-e autorizada pela SEFAZ!', 'success');
        imprimirDANFEFiscal(vendaId, { automatico: true });
        return;
    }

    showNotification('Venda finalizada. Emitindo NFC-e...', 'info');
    mostrarModalProcessandoNFCe(vendaId);
    setTimeout(() => emitirNFCeVenda(vendaId), 300);
}

function pdvVendaRespostaQuitada(response) {
    return String(response && response.status_pagamento ? response.status_pagamento : '')
        .toLowerCase()
        .trim() === 'quitada';
}

/**
 * TEF-MIXED-03 — após Recebimento A (TEF), continua para B se houver saldo NF.
 * Não marca a UI como quitada enquanto B pendente.
 */
function continuarAposRecebimentoATefPdv({
    conf,
    vendaId,
    dados,
    fluxoAB,
    ModalTef,
    total,
    desconto,
    itensParaCupom
}) {
    const id = Number((conf && (conf.venda_id || conf.id)) || vendaId || 0);
    const statusPag = String(conf && conf.status_pagamento ? conf.status_pagamento : '')
        .toLowerCase()
        .trim();
    const valorNf = Number(
        (conf && conf.valor_nao_fiscal != null)
            ? conf.valor_nao_fiscal
            : (dados && dados.valor_nao_fiscal != null ? dados.valor_nao_fiscal : 0)
    );
    const abrirB = Boolean(fluxoAB && fluxoAB.abrirB) || valorNf > 0;
    // Após TEF (A): se há NF, SEMPRE segue para B — mesmo se o conf vier "quitada" por bug antigo.
    const precisaRecebimentoB = id > 0
        && (statusPag === 'aguardando_nao_fiscal' || abrirB || valorNf > 0)
        && statusPag !== 'cancelada'
        && statusPag !== 'cancelado';

    if (ModalTef && typeof ModalTef.notificar === 'function') {
        ModalTef.notificar({
            tipo: 'TEF_VINCULADO',
            vendaId: id,
            tefVinculada: true,
            fonte: 'local'
        });
    }

    refletirPrecosAtualizadosNoCatalogoPdv(dados && dados.itens);
    limparChaveIdempotenciaVenda();
    pagamentoFiscalAtual = null;

    if (precisaRecebimentoB) {
        // Encerra o TEF (A) antes de cobrar o Recebimento B.
        try {
            if (ModalTef && typeof ModalTef.encerrar === 'function') {
                ModalTef.encerrar();
            } else if (ModalTef && typeof ModalTef.fechar === 'function') {
                ModalTef.fechar(true);
            }
        } catch (_) { /* ignore */ }

        const valorBFmt = Number(valorNf || (fluxoAB && fluxoAB.valorB) || 0)
            .toFixed(2)
            .replace('.', ',');
        showNotification(
            `Recebimento A (TEF) encerrado. Iniciando Recebimento B: R$ ${valorBFmt}`,
            'info',
            12000
        );

        const opcoesB = {
            emitirFiscal: Boolean(dados && dados.emitir_fiscal),
            // TEF-MIXED-04: intenções não TEF do checkout para reconciliar no B.
            pagamentosCheckout: Array.isArray(dados && dados.pagamentos) && dados.pagamentos.length
                ? dados.pagamentos
                : (Array.isArray(pagamentosMistos) ? pagamentosMistos : [])
        };
        // Aguarda o hide do Bootstrap para o modal B não ficar atrás do TEF.
        setTimeout(() => {
            iniciarFluxoPosVendaComNaoFiscal(id, opcoesB);
        }, 400);
        return { continuouParaB: true, vendaId: id };
    }

    if (ModalTef && typeof ModalTef.notificar === 'function') {
        ModalTef.notificar({
            tipo: 'VENDA_CONCLUIDA',
            vendaId: id,
            tefVinculada: true,
            fonte: 'local'
        });
    }

    // Encerra TEF ANTES da NFC-e/cupom — evita overlay fantasma sem clique no PDV.
    try {
        if (ModalTef && typeof ModalTef.encerrar === 'function') {
            ModalTef.encerrar();
        }
    } catch (_) { /* ignore */ }

    // Unitário (crédito/débito/PIX): rearme TEF-28 igual ao sequencial.
    try {
        const Hom28 = window.PdvTef28Homologacao;
        const tipoRearme = formaPagamentoSelecionadaPDV
            || (dados && (dados.forma_pagamento || dados.forma))
            || null;
        const slotRearme = Hom28 && typeof Hom28.slotIdParaTipo === 'function'
            ? Hom28.slotIdParaTipo(tipoRearme)
            : null;
        if (slotRearme && Hom28 && typeof Hom28.rearmarCobrancaSlotTef28 === 'function') {
            Hom28.rearmarCobrancaSlotTef28(slotRearme).catch(() => {});
        }
    } catch (_) { /* ignore */ }

    vendaEmProcessamento = false;
    // 1º limpa UI (TEF/recebimento). 2º NFC-e — senão finalizarPosVenda mata o modal fiscal
    // no meio e deixa backdrop invisível (não dá para fazer a 2ª venda).
    if (typeof finalizarPosVenda === 'function') {
        finalizarPosVenda();
    }
    if (dados && dados.emitir_fiscal) {
        setTimeout(() => processarFiscalPosPagamentoPosVenda(id, conf), 120);
    } else if (itensParaCupom) {
        imprimirCupomNaoFiscal(id, {
            ...dados,
            itens: itensParaCupom
        }, total, desconto, { automatico: true });
    } else {
        imprimirCupomNaoFiscal(id, {
            ...dados,
            itens: dados && dados.itens
        }, total, desconto, { automatico: true });
    }
    showNotification('Venda finalizada com sucesso.', 'success');
    return { continuouParaB: false, vendaId: id };
}

function iniciarFluxoPosVendaComNaoFiscal(vendaId, opcoes = {}) {
    const processarFiscalPosPagamento =
        opcoes.processarFiscalPosPagamento || processarFiscalPosPagamentoPosVenda;
    const RecB = window.PdvReconciliacaoRecebimentoB || null;

    obterSaldoPagamentoNaoFiscalVenda(vendaId)
        .then(async function(info) {
            if (pdvVendaRespostaQuitada(info) || Number(info.saldo_pendente) <= 0) {
                finalizarPosVenda();
                vendaEmProcessamento = false;
                showNotification('Venda finalizada com sucesso.', 'success');
                return;
            }

            const valorPendente = Number(
                info.saldo_pendente ??
                info.valor_nao_fiscal ??
                0
            );
            const emitirFiscal = opcoes.emitirFiscal === true
                || (opcoes.emitirFiscal !== false && pdvEmitirFiscalNaVenda === true);

            const checkout = Array.isArray(opcoes.pagamentosCheckout) && opcoes.pagamentosCheckout.length
                ? opcoes.pagamentosCheckout
                : (Array.isArray(pagamentosMistos) ? pagamentosMistos : []);

            let recon = {
                pagamentosParaPersistir: [],
                saldoRestante: valorPendente,
                cobreIntegralmente: false
            };
            if (RecB && typeof RecB.extrairParcelasNaoTefCheckout === 'function') {
                const intencoes = RecB.extrairParcelasNaoTefCheckout(checkout);
                recon = RecB.reconciliarParcelasNaoTefParaSaldo(intencoes, valorPendente);
            }

            const finalizarBOk = async function(resultado) {
                finalizarPosVenda();
                vendaEmProcessamento = false;
                setTimeout(() => processarFiscalPosPagamento(vendaId, resultado), 120);
                showNotification('Venda finalizada com sucesso.', 'success');
            };

            // Sempre EXIBE a cobrança do Recebimento B após o TEF (A).
            // Intenções do checkout só pré-preenchem o modal — nunca POST silencioso
            // (venda #43 gravou B em 1s sem o operador ver a tela).
            const loteBase = Array.isArray(recon.pagamentosParaPersistir)
                ? recon.pagamentosParaPersistir.slice()
                : [];
            const saldoModal = Number(valorPendente);
            const cobreIntegral = Boolean(recon.cobreIntegralmente && loteBase.length);
            // Padrão B = mesma forma do TEF (A); operador pode trocar no modal.
            const formaTefA = (typeof obterFormaPagamentoFiscal === 'function'
                ? obterFormaPagamentoFiscal()
                : '')
                || (pagamentoFiscalAtual && (pagamentoFiscalAtual.tipo || pagamentoFiscalAtual.forma_pagamento))
                || formaPagamentoSelecionadaPDV
                || '';
            const formaCheckout = loteBase.length === 1
                ? loteBase[0].forma_pagamento
                : resolverFormaPagamentoNaoFiscalConhecida({
                    pagamentosMistos: checkout.length ? checkout : pagamentosMistos,
                    formaPagamento: formaPagamentoSelecionadaPDV
                });
            const formaPre = normalizarFormaNaoFiscalUi(formaTefA || formaCheckout || 'cartao');

            const valorBFmt = saldoModal.toFixed(2).replace('.', ',');
            showNotification(
                `Cobrança não fiscal (Recebimento B): R$ ${valorBFmt}. Confirme para concluir a venda.`,
                'warning',
                15000
            );

            abrirModalPagamentoNaoFiscal(
                saldoModal,
                async function(pagamento) {
                    try {
                        let lote = [pagamento];
                        if (cobreIntegral) {
                            // Forma escolhida no modal (padrão TEF; operador pode ter trocado).
                            lote = [{
                                forma_pagamento: normalizarFormaNaoFiscalUi(
                                    (pagamento && pagamento.forma_pagamento)
                                    || formaPre
                                    || 'cartao'
                                ),
                                valor: saldoModal
                            }];
                        } else if (RecB && typeof RecB.montarLoteRecebimentoB === 'function') {
                            const montado = RecB.montarLoteRecebimentoB(
                                loteBase,
                                pagamento,
                                valorPendente
                            );
                            if (!montado.ok) {
                                throw new Error(montado.mensagem || 'Recebimento B divergente.');
                            }
                            lote = montado.lote;
                        } else if (loteBase.length) {
                            lote = loteBase.concat([pagamento]);
                        }
                        const resultado = await concluirPagamentoNaoFiscalVenda(
                            vendaId,
                            lote,
                            emitirFiscal
                        );
                        await finalizarBOk(resultado);
                    } catch (error) {
                        vendaEmProcessamento = false;
                        showNotification(
                            error.message || 'Erro ao registrar pagamento não fiscal.',
                            'danger',
                            12000
                        );
                    }
                },
                function() {
                    vendaEmProcessamento = false;
                    finalizarPosVenda();
                    showNotification(
                        `Venda #${vendaId} aguardando cobrança não fiscal (Recebimento B).`,
                        'warning',
                        12000
                    );
                },
                formaPre
            );
        })
        .catch(function(error) {
            vendaEmProcessamento = false;
            const msg = error && error.message
                ? error.message
                : 'Erro ao consultar pagamento não fiscal.';
            console.error('[PDV] Recebimento B — falha ao consultar saldo NF:', error);
            showNotification(
                `Recebimento B (venda #${vendaId}): ${msg}`,
                'danger',
                12000
            );
        });
}

/** Retoma Recebimento B de venda já em aguardando_nao_fiscal (ex.: modal TEF travou). */
function retomarRecebimentoBPdv(vendaId, opcoes = {}) {
    const id = Number(vendaId || 0);
    if (!(id > 0)) {
        showNotification('Informe a venda para retomar o Recebimento B.', 'warning');
        return;
    }
    vendaEmProcessamento = true;
    try {
        const ModalTef = window.PdvTefProcessamentoModal;
        if (ModalTef && typeof ModalTef.encerrar === 'function') ModalTef.encerrar();
        else if (ModalTef && typeof ModalTef.fechar === 'function') ModalTef.fechar(true);
    } catch (_) { /* ignore */ }
    setTimeout(() => {
        iniciarFluxoPosVendaComNaoFiscal(id, {
            emitirFiscal: opcoes.emitirFiscal !== false,
            pagamentosCheckout: Array.isArray(opcoes.pagamentosCheckout) ? opcoes.pagamentosCheckout : []
        });
    }, 150);
}

if (typeof window !== 'undefined') {
    window.retomarRecebimentoBPdv = retomarRecebimentoBPdv;
}


async function renderizarQrPixTefNoElemento(el, { copiaCola, pngBase64 } = {}) {
    if (!el) return;
    if (pngBase64) {
        const src = String(pngBase64).startsWith('data:')
            ? pngBase64
            : `data:image/png;base64,${pngBase64}`;
        el.innerHTML = `<img src="${src}" alt="QR PIX TEF" style="width:280px;height:280px;max-width:100%;">`;
        return;
    }
    const texto = String(copiaCola || '').trim();
    if (!texto) {
        el.innerHTML = `
            <div class="text-center text-muted py-4">
                <div style="font-size:2.5rem;line-height:1;">&#9641;</div>
                <small class="d-block mt-2">Aguardando QR Code PIX TEF da Destaxa</small>
            </div>`;
        return;
    }
    try {
        const req = (typeof window !== 'undefined' && typeof window.require === 'function')
            ? window.require
            : (typeof require === 'function' ? require : null);
        const QRCode = req ? req('qrcode') : null;
        if (QRCode && typeof QRCode.toDataURL === 'function') {
            const url = await QRCode.toDataURL(texto, { width: 280, margin: 1, errorCorrectionLevel: 'M' });
            el.innerHTML = `<img src="${url}" alt="QR PIX TEF" style="width:280px;height:280px;max-width:100%;">`;
            return;
        }
    } catch (err) {
        console.warn('QR PIX TEF: falha ao renderizar com qrcode', err);
    }
    el.innerHTML = `<div class="small text-break p-2 border rounded bg-light">${texto}</div>`;
}

async function mostrarModalPixTefPDV(data, valor) {
    const copiaCola = data.pix_copia_cola
        || data.payloadRetorno?.pix_copia_cola
        || data.payload_retorno?.pix_copia_cola
        || data.acao?.pix_copia_cola
        || '';
    const pngBase64 = data.pix_qr_png_base64
        || data.payloadRetorno?.pix_qr_png_base64
        || data.payload_retorno?.pix_qr_png_base64
        || data.acao?.pix_qr_png_base64
        || '';
    const txid = data.txid
        || data.autorizacao
        || data.payloadRetorno?.txid
        || '';

    return new Promise((resolve) => {
        $('#modal-container').html(`
            <div class="modal fade" id="modalPixTefPDV" tabindex="-1" data-bs-backdrop="static">
                <div class="modal-dialog modal-dialog-centered" style="max-width:420px;">
                    <div class="modal-content border-0 shadow" style="border-radius:12px;overflow:hidden;">
                        <div class="modal-header text-white py-2 px-3" style="background:#0f766e;">
                            <div>
                                <h6 class="modal-title mb-0 fw-bold">PIX TEF</h6>
                                <small class="opacity-75" style="font-size:0.75rem;">Destaxa / V$Pague — QR na tela do PDV</small>
                            </div>
                        </div>
                        <div class="modal-body p-3 text-center">
                            <div class="mb-2" style="color:#0f766e;font-weight:700;font-size:1.4rem;">
                                R$ ${Number(valor).toFixed(2).replace('.', ',')}
                            </div>
                            <div id="pixTefQrCanvasPDV" class="border rounded p-2 mb-2 d-flex align-items-center justify-content-center" style="min-height:180px;background:#f8fafc;"></div>
                            ${txid ? `<div class="small text-muted mb-2">txid: <code>${txid}</code></div>` : ''}
                            <label class="form-label small text-start w-100 mb-1">Pix Copia e Cola</label>
                            <textarea id="pixTefCopiaColaPDV" class="form-control form-control-sm" rows="3" readonly style="font-size:0.7rem;">${copiaCola || ''}</textarea>
                            <button type="button" class="btn btn-sm btn-outline-secondary mt-2" id="btnCopiarPixTefPDV">Copiar código PIX</button>
                        </div>
                        <div class="modal-footer py-2">
                            <button type="button" class="btn btn-success w-100" id="btnFecharPixTefPDV">Continuar venda</button>
                        </div>
                    </div>
                </div>
            </div>
        `);

        const modalEl = document.getElementById('modalPixTefPDV');
        const modal = new bootstrap.Modal(modalEl);
        renderizarQrPixTefNoElemento(document.getElementById('pixTefQrCanvasPDV'), {
            copiaCola,
            pngBase64
        });

        $('#btnCopiarPixTefPDV').on('click', function() {
            const texto = $('#pixTefCopiaColaPDV').val();
            if (navigator.clipboard && texto) {
                navigator.clipboard.writeText(texto);
                showNotification('Código PIX copiado.', 'success');
            }
        });

        $('#btnFecharPixTefPDV').on('click', function() {
            modal.hide();
            resolve();
        });

        modalEl.addEventListener('hidden.bs.modal', () => resolve(), { once: true });
        modal.show();
    });
}

function obterFormaPagamentoFiscal() {
    const forma = formaPagamentoSelecionadaPDV || $('#formaPagamentoPdv').val() || 'cartao';
    return normalizarFormaPagamentoTEF(forma);
}

function montarObjetoTEF(retornoTef) {
    return {
        transacao_id: retornoTef.transacao_id || retornoTef.tef_transacao_id,
        provedor: retornoTef.provedor,
        adquirente: retornoTef.adquirente,
        bandeira: retornoTef.bandeira,
        nsu: retornoTef.nsu,
        autorizacao: retornoTef.autorizacao,
        codigo_transacao: retornoTef.codigo_transacao,
        comprovante_cliente: retornoTef.comprovante_cliente,
        comprovante_estabelecimento: retornoTef.comprovante_estabelecimento,
        cnpj_credenciadora: retornoTef.cnpj_credenciadora,
        // TEF-15: rastreio da operação (não usar valor/ordem para associar)
        idempotency_key: retornoTef.idempotency_key || null,
        operation_id: retornoTef.operation_id || null,
        estado_vinculo: retornoTef.estado_vinculo || retornoTef.vinculo?.estado_vinculo || null,
        venda_id: retornoTef.venda_id != null ? retornoTef.venda_id : null
    };
}

async function processarPagamentosMistosTEF(pagamentos, opcoes = {}) {
    const pagamentosProcessados = [];
    const tefHabilitado = await obterTefHabilitadoConfig();
    const vendaId = opcoes.venda_id != null ? opcoes.venda_id : opcoes.vendaId;

    for (const pagamento of pagamentos) {
        const formaNormalizada = normalizarFormaPagamentoTEF(pagamento.forma_pagamento);
        const valorPagamento = Number(pagamento.valor || 0);

        if (valorPagamento <= 0) {
            continue;
        }

        if (!formaPagamentoUsaTEF(formaNormalizada) || !tefHabilitado) {
            pagamentosProcessados.push(pagamento);
            continue;
        }

        const parcelasTef = formaNormalizada.includes('credito')
            ? Math.max(1, Math.trunc(Number(pagamento.parcelas) || 1))
            : 1;

        const retornoTef = await processarPagamentoTEF(
            TefFluxoPagamento.normalizarTipoTef(formaNormalizada),
            valorPagamento,
            parcelasTef,
            { venda_id: vendaId }
        );

        if (!retornoTef || !(retornoTef.aprovado || retornoTef.sucesso || retornoTef.status === 'aprovado')) {
            throw new Error(`Pagamento TEF não aprovado para ${pagamento.forma_pagamento}.`);
        }

        const tef = montarObjetoTEF(retornoTef);

        pagamentosProcessados.push({
            ...pagamento,
            forma_pagamento: formaPagamentoGravacaoFiscalPDV(formaNormalizada),
            valor: valorPagamento,
            tef_transacao_id: retornoTef.transacao_id,
            tef,
            nsu: retornoTef.nsu,
            autorizacao: retornoTef.autorizacao,
            bandeira: retornoTef.bandeira,
            adquirente: retornoTef.adquirente
        });
    }

    return pagamentosProcessados;
}

function inicializarPDV() {
    const usuarioLogado = JSON.parse(localStorage.getItem('user') || '{}');
    const nomeOperador = usuarioLogado.nome || usuarioLogado.username || 'Usuário';
    const perfilOperador = nomePerfilUsuario(usuarioLogado);

    $('#operadorPdv').text(`Operador: ${nomeOperador} - ${perfilOperador}`);

    if (typeof aplicarModoFiscalPdv === 'function') {
        aplicarModoFiscalPdv();
    }

    const vendaRestaurada = restaurarVendaAbertaPdv();

    verificarStatusCaixa();
    atualizarCarrinho();
    iniciarRelogioPDV();
    bindEventosPDV();
    if (vendaRestaurada) {
        aplicarUiVendaRestauradaPdv();
        atualizarCarrinho();
    }
    // DESTAXA-CPF-07 — CPF só sob solicitação do operador (F5); sem modal automático.
    // COR-02: rehidrata proteção multi-TEF após F5/reentrada (hint + backend).
    // Depois oferece continuar venda em recebimento (queda de energia / reinício).
    Promise.resolve()
        .then(() => rehidratarProtecaoSequencialMultiTefPdv())
        .then(() => oferecerRetomadaVendaRecebimentoPdv())
        .catch((err) => {
            console.warn('SEQ-02-COR-02: falha ao rehidratar/retomar venda', err);
        })
        .then(() => consultarCentralRecuperacaoPdv())
        .catch((err) => {
            console.warn('REC-01: falha ao consultar vendas interrompidas', err);
        });
    hidratarUltimoProdutoCatalogoPdv();

    if (window.PdvAppearancePanel && typeof PdvAppearancePanel.mountOnPdv === 'function') {
        PdvAppearancePanel.mountOnPdv();
    }

    // Sprint 1 — infraestrutura de widgets do rodapé
    if (window.PdvFooterWidgets && typeof PdvFooterWidgets.init === 'function') {
        PdvFooterWidgets.init();
    }
    // Sprint 3 — ativa widget Entregas / Prestação (somente se módulo ligado)
    if (window.PdvPrestacaoEntrega && typeof PdvPrestacaoEntrega.init === 'function') {
        PdvPrestacaoEntrega.init();
    }

    // UX-01 — botão Entrega (visível só com módulo + itens)
    if (window.PdvVendaEntrega && typeof PdvVendaEntrega.initUi === 'function') {
        PdvVendaEntrega.initUi();
    }

    focarCampoCodigo();

    // Verificar status do caixa a cada 30 segundos
    setInterval(verificarStatusCaixa, 30000);
}

// Verificar status do caixa
function verificarStatusCaixa() {
    const consultar = () => {
        $.ajax({
            url: `${API_URL}/caixa/aberto`,
            method: 'GET',
            cache: false,
            data: getTerminalRequestQuery(),
            success: function(caixa) {
                caixaAberto = !!caixa;
                atualizarStatusCaixaUI();
            },
            error: function(xhr) {
                if (xhr.status === 400 && !terminalPdvRegistrado()) {
                    return;
                }
                caixaAberto = false;
                atualizarStatusCaixaUI();
            }
        });
    };

    if (typeof aguardarTerminalPdv === 'function' && typeof terminalPdvRegistrado === 'function') {
        aguardarTerminalPdv((registrado) => {
            if (registrado) consultar();
        });
        return;
    }

    consultar();
}

// Atualizar UI do status do caixa
function atualizarStatusCaixaUI() {
    const statusEl = $('#statusCaixaPdv');
    const btnFinalizar = $('#btnFinalizarVendaPdv');

    if (!statusEl.length) {
        return;
    }
    const statusAnterior = statusEl.hasClass('caixa-aberto');

    if (caixaAberto) {
        statusEl.text('🟢 Caixa Aberto');
        statusEl.removeClass('caixa-fechado').addClass('caixa-aberto');
        btnFinalizar.prop('disabled', carrinho.length === 0);
        // Mostrar notificação apenas quando mudar de fechado para aberto
        if (!statusAnterior && statusEl.data('inicializado')) {
            showNotification('Caixa aberto! Pronto para vender.', 'success');
        }
    } else {
        statusEl.text('🔴 Caixa Fechado');
        statusEl.removeClass('caixa-aberto').addClass('caixa-fechado');
        btnFinalizar.prop('disabled', true);
        // Mostrar notificação apenas quando mudar de aberto para fechado
        if (statusAnterior) {
            showNotification('Caixa fechado. Abra o caixa antes de vender.', 'warning');
        }
    }
    statusEl.data('inicializado', true);
}


// ============================================
// MODO FISCAL PDV - USADO PELO F12
// ============================================
function pdvModoFiscalAtivo() {
    if (typeof modoFiscalAtivoSistema === 'function') {
        return modoFiscalAtivoSistema();
    }
    return localStorage.getItem('pdv_modo_fiscal_ativo') === '1';
}
window.pdvModoFiscalAtivo = pdvModoFiscalAtivo;

let pdvFlagTransferenciaNaoFiscalFiscal = false;
let pdvFlagEditarPrecoUnitario = false;
let pdvFlagVendaSemEstoque = false;
let pdvFlagExigirNcmCadastro = false;
let pdvFlagImprimirCupom = true;
/** @type {'UNIFICAR'|'SEPARAR'|'AUTOMATICO'} */
let pdvModoComposicaoItens = 'UNIFICAR';

function pdvPermitirTransferenciaNaoFiscalFiscal() {
    return pdvFlagTransferenciaNaoFiscalFiscal === true;
}

function pdvPermitirEditarPrecoUnitario() {
    return pdvFlagEditarPrecoUnitario === true;
}

function pdvUsuarioPodeAtualizarCadastroProduto() {
    try {
        const usuario = JSON.parse(localStorage.getItem('user') || '{}');
        const perfil = String(usuario.perfil || usuario.nivel || '').trim().toUpperCase();
        const permissoes = Array.isArray(usuario.permissoes) ? usuario.permissoes : [];
        return usuario.role === 'admin'
            || usuario.role === 'supervisor'
            || ['ADMIN', 'SUPER_ADMIN'].includes(perfil)
            || permissoes.includes('produtos');
    } catch (erro) {
        console.error('Não foi possível verificar a permissão de atualização cadastral no PDV.', erro);
        return false;
    }
}

function pdvPermitirVendaSemEstoque() {
    return pdvFlagVendaSemEstoque === true;
}

function pdvExigirNcmCadastroAtivo() {
    return pdvFlagExigirNcmCadastro === true;
}

function pdvImprimirCupomAtivo() {
    return pdvFlagImprimirCupom !== false;
}
window.pdvImprimirCupomAtivo = pdvImprimirCupomAtivo;

function pdvObterModoComposicaoItens() {
    if (typeof PDVItemCompositionService !== 'undefined'
        && typeof PDVItemCompositionService.normalizarModo === 'function') {
        return PDVItemCompositionService.normalizarModo(pdvModoComposicaoItens);
    }
    const v = String(pdvModoComposicaoItens || 'UNIFICAR').toUpperCase();
    if (v === 'SEPARAR' || v === 'AUTOMATICO') return v;
    return 'UNIFICAR';
}
window.pdvObterModoComposicaoItens = pdvObterModoComposicaoItens;

function atualizarBotaoCupomPdv() {
    const btn = document.getElementById('btnImprimirCupomPdv');
    if (!btn) return;
    const ativo = pdvImprimirCupomAtivo();
    btn.setAttribute('aria-pressed', ativo ? 'true' : 'false');
    btn.title = ativo
        ? 'Impressão de cupom ATIVADA (clique para desativar)'
        : 'Impressão de cupom DESATIVADA (clique para ativar)';
    btn.innerHTML = ativo
        ? '<i class="fas fa-print"></i> <span class="d-none d-lg-inline">Cupom ON</span>'
        : '<i class="fas fa-print"></i> <span class="d-none d-lg-inline">Cupom OFF</span>';
    btn.classList.toggle('btn-cupom-pdv-off', !ativo);
}

function carregarFlagTransferenciaNaoFiscalFiscalPdv() {
    const token = localStorage.getItem('token') || '';
    if (!token || typeof API_URL === 'undefined') {
        pdvFlagTransferenciaNaoFiscalFiscal = false;
        return;
    }
    fetch(`${API_URL}/configuracoes/pdv_permitir_transferencia_nao_fiscal_fiscal`, {
        method: 'GET',
        cache: 'no-store',
        headers: { Authorization: 'Bearer ' + token }
    }).then(function (response) {
        if (!response.ok) return { permitido: false };
        return response.json();
    }).then(function (data) {
        pdvFlagTransferenciaNaoFiscalFiscal = data && data.permitido === true;
    }).catch(function () {
        pdvFlagTransferenciaNaoFiscalFiscal = false;
    });
}

function carregarFlagEditarPrecoUnitarioPdv() {
    const token = localStorage.getItem('token') || '';
    if (!token || typeof API_URL === 'undefined') {
        pdvFlagEditarPrecoUnitario = false;
        return;
    }
    fetch(`${API_URL}/configuracoes/pdv_permitir_editar_preco_unitario`, {
        method: 'GET',
        cache: 'no-store',
        headers: { Authorization: 'Bearer ' + token }
    }).then(function (response) {
        if (!response.ok) return { permitido: false };
        return response.json();
    }).then(function (data) {
        const anterior = pdvFlagEditarPrecoUnitario;
        pdvFlagEditarPrecoUnitario = data && data.permitido === true;
        if (anterior !== pdvFlagEditarPrecoUnitario && typeof atualizarCarrinho === 'function') {
            atualizarCarrinho();
        }
    }).catch(function () {
        pdvFlagEditarPrecoUnitario = false;
    });
}

function carregarFlagVendaSemEstoquePdv() {
    const token = localStorage.getItem('token') || '';
    if (!token || typeof API_URL === 'undefined') {
        pdvFlagVendaSemEstoque = false;
        return Promise.resolve(false);
    }
    return fetch(`${API_URL}/configuracoes/empresa_permite_venda_sem_estoque`, {
        method: 'GET',
        cache: 'no-store',
        headers: { Authorization: 'Bearer ' + token }
    }).then(function (response) {
        if (!response.ok) return { permitido: false };
        return response.json();
    }).then(function (data) {
        pdvFlagVendaSemEstoque = data && data.permitido === true;
        return pdvFlagVendaSemEstoque;
    }).catch(function () {
        pdvFlagVendaSemEstoque = false;
        return false;
    });
}

function carregarFlagExigirNcmCadastroPdv() {
    const token = localStorage.getItem('token') || '';
    if (!token || typeof API_URL === 'undefined') {
        pdvFlagExigirNcmCadastro = false;
        return;
    }
    fetch(`${API_URL}/configuracoes/pdv_exigir_ncm_cadastro`, {
        method: 'GET',
        cache: 'no-store',
        headers: { Authorization: 'Bearer ' + token }
    }).then(function (response) {
        if (!response.ok) return { permitido: false };
        return response.json();
    }).then(function (data) {
        pdvFlagExigirNcmCadastro = data && data.permitido === true;
    }).catch(function () {
        pdvFlagExigirNcmCadastro = false;
    });
}

function carregarFlagImprimirCupomPdv() {
    const token = localStorage.getItem('token') || '';
    if (!token || typeof API_URL === 'undefined') {
        pdvFlagImprimirCupom = true;
        atualizarBotaoCupomPdv();
        return;
    }
    fetch(`${API_URL}/configuracoes/pdv_imprimir_cupom`, {
        method: 'GET',
        cache: 'no-store',
        headers: { Authorization: 'Bearer ' + token }
    }).then(function (response) {
        if (!response.ok) return { permitido: true };
        return response.json();
    }).then(function (data) {
        pdvFlagImprimirCupom = !(data && data.valor === 'DESATIVADO') && data.permitido !== false;
        atualizarBotaoCupomPdv();
    }).catch(function () {
        pdvFlagImprimirCupom = true;
        atualizarBotaoCupomPdv();
    });
}

function carregarFlagComposicaoItensPdv() {
    const token = localStorage.getItem('token') || '';
    if (!token || typeof API_URL === 'undefined') {
        pdvModoComposicaoItens = 'UNIFICAR';
        return;
    }
    fetch(`${API_URL}/configuracoes/pdv_composicao_itens`, {
        method: 'GET',
        cache: 'no-store',
        headers: { Authorization: 'Bearer ' + token }
    }).then(function (response) {
        if (!response.ok) return { valor: 'UNIFICAR' };
        return response.json();
    }).then(function (data) {
        const valor = data && data.valor != null ? data.valor : 'UNIFICAR';
        pdvModoComposicaoItens = pdvObterModoComposicaoItensCall(valor);
    }).catch(function () {
        pdvModoComposicaoItens = 'UNIFICAR';
    });
}

function pdvObterModoComposicaoItensCall(valor) {
    if (typeof PDVItemCompositionService !== 'undefined'
        && typeof PDVItemCompositionService.normalizarModo === 'function') {
        return PDVItemCompositionService.normalizarModo(valor);
    }
    const v = String(valor || 'UNIFICAR').toUpperCase();
    if (v === 'SEPARAR' || v === 'AUTOMATICO') return v;
    return 'UNIFICAR';
}

function alternarImpressaoCupomPdv() {
    const token = localStorage.getItem('token') || '';
    if (!token || typeof API_URL === 'undefined') return;
    const valor = pdvImprimirCupomAtivo() ? 'DESATIVADO' : 'ATIVADO';
    fetch(`${API_URL}/configuracoes/pdv_imprimir_cupom`, {
        method: 'PUT',
        cache: 'no-store',
        headers: {
            Authorization: 'Bearer ' + token,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({ valor })
    }).then(function (response) {
        return response.json().then(function (data) {
            return { ok: response.ok, data: data || {} };
        });
    }).then(function (res) {
        if (!res.ok) {
            throw new Error(res.data.error || res.data.erro || 'Não foi possível alterar a impressão.');
        }
        pdvFlagImprimirCupom = res.data.permitido === true;
        atualizarBotaoCupomPdv();
        showNotification(
            pdvFlagImprimirCupom
                ? 'Impressão de cupom ATIVADA.'
                : 'Impressão de cupom DESATIVADA.',
            'success'
        );
    }).catch(function (err) {
        showNotification(err.message || 'Erro ao alterar impressão de cupom.', 'danger');
    });
}

function pdvNcmDigitos(ncm) {
    return String(ncm == null ? '' : ncm).replace(/\D/g, '');
}

function pdvNcmValido(ncm) {
    const d = pdvNcmDigitos(ncm);
    return d.length === 8 && d !== '00000000';
}

function pdvDeveInformarNcm(produto) {
    if (!pdvExigirNcmCadastroAtivo()) return false;
    if (typeof implantacaoPermiteFiscal === 'function' && !implantacaoPermiteFiscal()) {
        return false;
    }
    return !pdvNcmValido(produto && produto.ncm);
}

function copiarTextoSimplesPdv(texto, mensagemOk) {
    const valor = String(texto || '').trim();
    if (!valor) {
        showNotification('Não há nome para copiar.', 'warning');
        return;
    }
    const ok = () => showNotification(mensagemOk || 'Copiado.', 'success');
    const fallback = () => {
        const area = document.createElement('textarea');
        area.value = valor;
        area.setAttribute('readonly', '');
        area.style.position = 'fixed';
        area.style.left = '-9999px';
        document.body.appendChild(area);
        area.select();
        try {
            document.execCommand('copy');
            ok();
        } catch (_) {
            showNotification('Não foi possível copiar o nome.', 'danger');
        }
        area.remove();
    };
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        navigator.clipboard.writeText(valor).then(ok).catch(fallback);
        return;
    }
    fallback();
}

function abrirModalNcmProdutoPdv(produto, callback) {
    $('#modalNcmProdutoPdv').remove();
    const nomeProduto = String(produto && produto.nome ? produto.nome : '').trim()
        || 'Este produto';
    const nomeExibicao = produto && produto.nome ? nomeExibicaoProdutoConsultaPdv(produto) : nomeProduto;
    const ncmInicial = pdvNcmDigitos(produto && produto.ncm).slice(0, 8);
    const html = `
        <div class="modal fade" id="modalNcmProdutoPdv" tabindex="-1" data-bs-backdrop="static" data-bs-keyboard="false">
            <div class="modal-dialog modal-dialog-centered" style="max-width: 420px;">
                <div class="modal-content">
                    <div class="modal-body py-4">
                        <div class="d-flex align-items-start gap-2 mb-2">
                            <p class="mb-0 fw-bold flex-grow-1">${escapeHtml(nomeExibicao)} não tem NCM.</p>
                            <button type="button" class="btn btn-outline-secondary btn-sm py-0 px-2"
                                id="btnCopiarNomeNcmPdv" title="Copiar nome para buscar o NCM" tabindex="-1">
                                <i class="fas fa-copy"></i>
                            </button>
                        </div>
                        <p class="mb-3 text-muted small">Informe o NCM (8 dígitos) para incluir na venda. O cadastro será atualizado.</p>
                        <label class="form-label" for="inputNcmProdutoPdv">NCM</label>
                        <input type="text" class="form-control text-center" id="inputNcmProdutoPdv"
                            inputmode="numeric" autocomplete="off" spellcheck="false" enterkeyhint="done"
                            placeholder="00000000" value="${escapeHtml(ncmInicial)}"
                            style="font-size: 1.35rem; letter-spacing: 0.18em; font-variant-numeric: tabular-nums;">
                        <div class="text-muted small text-end mt-1" id="hintNcmProdutoPdv">${ncmInicial.length}/8</div>
                    </div>
                    <div class="modal-footer justify-content-center py-2">
                        <button type="button" class="btn btn-secondary" id="btnNcmProdutoPdvNao">Não</button>
                        <button type="button" class="btn btn-primary" id="btnNcmProdutoPdvSim">Sim</button>
                    </div>
                </div>
            </div>
        </div>
    `;
    $('body').append(html);
    const modalEl = document.getElementById('modalNcmProdutoPdv');
    const modal = new bootstrap.Modal(modalEl);
    let decidido = false;
    const obterInputNcm = () => document.getElementById('inputNcmProdutoPdv');
    const aplicarDigitosNcm = (valor) => {
        const input = obterInputNcm();
        if (!input) return '';
        const digitos = pdvNcmDigitos(valor).slice(0, 8);
        input.value = digitos;
        const hint = document.getElementById('hintNcmProdutoPdv');
        if (hint) hint.textContent = `${digitos.length}/8`;
        return digitos;
    };
    const focarInputNcm = () => {
        const input = obterInputNcm();
        if (!input) return;
        input.focus({ preventScroll: true });
    };
    const lerNcm = () => pdvNcmDigitos(obterInputNcm() ? obterInputNcm().value : '');
    const onKeydownCaptura = (e) => {
        if (!document.getElementById('modalNcmProdutoPdv') || decidido) return;
        const input = obterInputNcm();
        if (e.key === 'Enter') {
            e.preventDefault();
            e.stopPropagation();
            if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
            confirmar();
            return;
        }
        if (e.key === 'Escape' || e.key === 'Esc') {
            e.preventDefault();
            e.stopPropagation();
            if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
            finalizar(null);
            return;
        }
        if (!input) return;
        if (e.key === 'Backspace' || e.key === 'Delete') {
            if (document.activeElement !== input) {
                e.preventDefault();
                e.stopPropagation();
                if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
                const atual = lerNcm();
                aplicarDigitosNcm(e.key === 'Backspace' ? atual.slice(0, -1) : '');
                focarInputNcm();
            }
            return;
        }
        if (/^[0-9]$/.test(e.key)) {
            e.preventDefault();
            e.stopPropagation();
            if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
            aplicarDigitosNcm(lerNcm() + e.key);
            focarInputNcm();
        }
    };
    const finalizar = (ncm) => {
        if (decidido) return;
        decidido = true;
        document.removeEventListener('keydown', onKeydownCaptura, true);
        modal.hide();
        if (typeof callback === 'function') callback(ncm);
    };
    const confirmar = () => {
        const ncm = lerNcm();
        if (!pdvNcmValido(ncm)) {
            showNotification('Informe um NCM com 8 dígitos.', 'warning');
            focarInputNcm();
            return;
        }
        finalizar(ncm);
    };
    $('#btnNcmProdutoPdvSim').off('click').on('click', function (e) {
        e.preventDefault();
        e.stopImmediatePropagation();
        confirmar();
    });
    $('#btnNcmProdutoPdvNao').off('click').on('click', function (e) {
        e.preventDefault();
        e.stopImmediatePropagation();
        finalizar(null);
    });
    $('#btnCopiarNomeNcmPdv').off('mousedown click').on('mousedown', function (e) {
        e.preventDefault();
        e.stopPropagation();
    }).on('click', function (e) {
        e.preventDefault();
        e.stopImmediatePropagation();
        copiarTextoSimplesPdv(nomeProduto, 'Nome copiado. Cole na busca do NCM.');
        setTimeout(focarInputNcm, 0);
    });
    $('#inputNcmProdutoPdv').off('input.ncmPdv paste.ncmPdv blur.ncmPdv').on('input.ncmPdv paste.ncmPdv', function () {
        aplicarDigitosNcm(this.value);
    }).on('blur.ncmPdv', function () {
        if (decidido || !document.getElementById('modalNcmProdutoPdv')) return;
        setTimeout(focarInputNcm, 0);
    });
    document.addEventListener('keydown', onKeydownCaptura, true);
    $(modalEl).off('shown.bs.modal.ncmPdv').on('shown.bs.modal.ncmPdv', function () {
        aplicarDigitosNcm(obterInputNcm() ? obterInputNcm().value : ncmInicial);
        focarInputNcm();
        setTimeout(focarInputNcm, 50);
        setTimeout(focarInputNcm, 160);
    });
    $(modalEl).off('hidden.bs.modal.ncmPdv').on('hidden.bs.modal.ncmPdv', function () {
        document.removeEventListener('keydown', onKeydownCaptura, true);
        $('#modalNcmProdutoPdv').remove();
        if (!decidido && typeof callback === 'function') {
            decidido = true;
            callback(null);
        }
    });
    modal.show();
}

function sincronizarNcmCadastroProdutoPdv(produto, ncm, callback) {
    const produtoId = Number(produto && produto.id || 0);
    const ncmDigitos = pdvNcmDigitos(ncm);
    const done = typeof callback === 'function' ? callback : function () {};
    if (!produtoId || !pdvNcmValido(ncmDigitos) || typeof API_URL === 'undefined') {
        done(false);
        return;
    }
    const token = localStorage.getItem('token') || '';
    $.ajax({
        url: `${API_URL}/produtos/${produtoId}`,
        method: 'PUT',
        contentType: 'application/json',
        headers: { Authorization: 'Bearer ' + token },
        data: JSON.stringify({ ncm: ncmDigitos })
    }).done(function (atualizado) {
        let noCatalogo = null;
        if (atualizado && atualizado.id != null) {
            noCatalogo = upsertProdutoNoCatalogoPdv(atualizado);
        } else {
            noCatalogo = upsertProdutoNoCatalogoPdv(Object.assign({}, produto, { ncm: ncmDigitos }));
        }
        showNotification('NCM atualizado no cadastro do produto.', 'success');
        done(true, noCatalogo || Object.assign({}, produto, { ncm: ncmDigitos }));
    }).fail(function (xhr) {
        showNotification(
            (xhr.responseJSON && xhr.responseJSON.error) || 'Não foi possível atualizar o NCM no cadastro.',
            'danger'
        );
        done(false);
    });
}

function pdvResolverSaldosProduto(produto) {
    let item = produto || {};
    if (typeof enriquecerProdutoComCacheEstoque === 'function') {
        item = enriquecerProdutoComCacheEstoque(item);
    }

    const saldoFiscal = Number(item.saldo_fiscal ?? 0);
    let saldoNaoFiscal = Number(item.saldo_nao_fiscal ?? 0);

    if (item.saldo_nao_fiscal === undefined || item.saldo_nao_fiscal === null) {
        const cached = (produtosDisponiveis || []).find(
            (p) => String(p.id) === String(item.id ?? item.produto_id)
        );
        if (cached) {
            saldoNaoFiscal = Number(cached.saldo_nao_fiscal ?? 0);
        }
    }

    return {
        saldo_fiscal: saldoFiscal,
        saldo_nao_fiscal: saldoNaoFiscal,
        estoque_atual: saldoFiscal + saldoNaoFiscal
    };
}

function round3TransferenciaPdv(n) {
    return Math.round(Number(n || 0) * 1000) / 1000;
}

function calcularTransferenciaNaoFiscalParaFiscalPdv({ quantidade, saldoFiscal, saldoNaoFiscal } = {}) {
    const q = round3TransferenciaPdv(quantidade);
    const sf = round3TransferenciaPdv(saldoFiscal);
    const snf = round3TransferenciaPdv(saldoNaoFiscal);
    const estoqueAtual = round3TransferenciaPdv(sf + snf);
    const deficitFiscal = round3TransferenciaPdv(Math.max(0, q - sf));
    const estoqueInsuficiente = q > estoqueAtual + 1e-9;
    const podeTransferir = !estoqueInsuficiente
        && deficitFiscal > 1e-9
        && snf + 1e-9 >= deficitFiscal;
    return {
        quantidade: q,
        saldoFiscal: sf,
        saldoNaoFiscal: snf,
        estoqueAtual,
        deficitFiscal,
        estoqueInsuficiente,
        devePerguntar: podeTransferir,
        podeTransferir,
        quantidadeTransferir: podeTransferir ? deficitFiscal : 0
    };
}

function pdvSaldosComTransferenciasPendentes(produto, excluirIndex) {
    const base = pdvSaldosDisponiveisMotorProduto(produto);
    let sf = Number(base.saldo_fiscal || 0);
    let snf = Number(base.saldo_nao_fiscal || 0);
    const produtoId = Number(produto?.id ?? produto?.produto_id);
    (typeof carrinho !== 'undefined' && Array.isArray(carrinho) ? carrinho : []).forEach((item, idx) => {
        if (excluirIndex != null && idx === excluirIndex) return;
        if (Number(item.id) !== produtoId) return;
        const t = Number(item.transferencia_nao_fiscal_para_fiscal || 0);
        if (t > 0) {
            sf += t;
            snf -= t;
        }
    });
    return {
        saldo_fiscal: round3TransferenciaPdv(sf),
        saldo_nao_fiscal: round3TransferenciaPdv(snf),
        estoque_atual: round3TransferenciaPdv(sf + snf)
    };
}

function pdvAnalisarTransferenciaEstoque(produto, quantidadeEstoque, opcoes = {}) {
    const semPergunta = {
        quantidade: Number(quantidadeEstoque || 0),
        devePerguntar: false,
        podeTransferir: false,
        quantidadeTransferir: 0,
        deficitFiscal: 0
    };
    if (!pdvPermitirTransferenciaNaoFiscalFiscal()) {
        return semPergunta;
    }
    const modoFiscal = Object.prototype.hasOwnProperty.call(opcoes || {}, 'modoFiscal')
        ? opcoes.modoFiscal === true
        : (typeof pdvModoFiscalAtivo === 'function' && pdvModoFiscalAtivo());
    if (!modoFiscal) {
        return semPergunta;
    }
    if (!produtoControlaEstoquePdv(produto)) {
        return semPergunta;
    }
    const saldos = pdvSaldosComTransferenciasPendentes(produto, opcoes.excluirIndex);
    return calcularTransferenciaNaoFiscalParaFiscalPdv({
        quantidade: quantidadeEstoque,
        saldoFiscal: saldos.saldo_fiscal,
        saldoNaoFiscal: saldos.saldo_nao_fiscal
    });
}

function abrirModalTransferirEstoquePdv(callback) {
    $('#modalTransferirEstoquePdv').remove();
    const html = `
        <div class="modal fade" id="modalTransferirEstoquePdv" tabindex="-1" data-bs-backdrop="static" data-bs-keyboard="false">
            <div class="modal-dialog modal-sm modal-dialog-centered">
                <div class="modal-content">
                    <div class="modal-body text-center py-4">
                        <p class="mb-0 fw-bold fs-5">Transferir estoque?</p>
                        <small class="text-muted">← → para escolher · Enter para confirmar</small>
                    </div>
                    <style>
                        #modalTransferirEstoquePdv .modal-footer .btn:focus {
                            outline: 3px solid #212529;
                            outline-offset: 2px;
                        }
                    </style>
                    <div class="modal-footer justify-content-center py-2">
                        <button type="button" class="btn btn-secondary" id="btnTransferirEstoqueNao">NÃO</button>
                        <button type="button" class="btn btn-primary" id="btnTransferirEstoqueSim">SIM</button>
                    </div>
                </div>
            </div>
        </div>
    `;
    $('body').append(html);
    const modalEl = document.getElementById('modalTransferirEstoquePdv');
    const modal = new bootstrap.Modal(modalEl);
    let decidido = false;
    let abertoEm = 0;
    const onKeydownCaptura = (e) => {
        if (!document.getElementById('modalTransferirEstoquePdv')) return;
        if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') {
            e.preventDefault();
            e.stopPropagation();
            // Enter do leitor de código de barras logo na abertura não decide a pergunta.
            if (e.repeat || !abertoEm || Date.now() - abertoEm < 400) return;
            const selecionado = document.activeElement;
            if (selecionado === document.getElementById('btnTransferirEstoqueSim')) {
                finalizar(true);
            } else if (selecionado === document.getElementById('btnTransferirEstoqueNao')) {
                finalizar(false);
            }
            return;
        }
        if (e.key === 'Escape' || e.key === 'Esc') {
            e.preventDefault();
            e.stopPropagation();
            finalizar(false);
            return;
        }
        if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
            e.preventDefault();
            e.stopPropagation();
            const btnNao = document.getElementById('btnTransferirEstoqueNao');
            const btnSim = document.getElementById('btnTransferirEstoqueSim');
            const alvo = document.activeElement === btnNao ? btnSim : btnNao;
            if (alvo) alvo.focus({ preventScroll: true });
        }
    };
    const finalizar = (sim) => {
        if (decidido) return;
        decidido = true;
        document.removeEventListener('keydown', onKeydownCaptura, true);
        modal.hide();
        if (typeof callback === 'function') callback(sim === true);
    };
    $('#btnTransferirEstoqueSim').off('click').on('click', function (e) {
        e.preventDefault();
        e.stopImmediatePropagation();
        finalizar(true);
    });
    $('#btnTransferirEstoqueNao').off('click').on('click', function (e) {
        e.preventDefault();
        e.stopImmediatePropagation();
        finalizar(false);
    });
    document.addEventListener('keydown', onKeydownCaptura, true);
    $(modalEl).off('shown.bs.modal.transferir').on('shown.bs.modal.transferir', function () {
        const btnNao = document.getElementById('btnTransferirEstoqueNao');
        if (btnNao) btnNao.focus({ preventScroll: true });
        abertoEm = Date.now();
    });
    $(modalEl).off('hidden.bs.modal.transferir').on('hidden.bs.modal.transferir', function () {
        document.removeEventListener('keydown', onKeydownCaptura, true);
        $('#modalTransferirEstoquePdv').remove();
        if (!decidido && typeof callback === 'function') {
            decidido = true;
            callback(false);
        }
        focarCampoCodigo({ limpar: true });
    });
    modal.show();
}

function produtoControlaEstoquePdv(produto) {
    if (produto == null) return true;
    if (
        produto.controla_estoque === undefined
        || produto.controla_estoque === null
        || produto.controla_estoque === ''
    ) {
        return true;
    }
    return Number(produto.controla_estoque) !== 0;
}

/**
 * Disponibilidade operacional A/B (espelho de saldosDisponiveisMotorFxNf no backend):
 * disponível = max(0, saldo − reservado). Saldo físico continua em pdvResolverSaldosProduto
 * (exibição F12 / bloqueio "zerados").
 */
function pdvSaldosDisponiveisMotorProduto(produto) {
    const item = produto || {};
    const fisico = pdvResolverSaldosProduto(item);
    let reservadoFiscal = item.reservado_fiscal;
    let reservadoNaoFiscal = item.reservado_nao_fiscal;
    if ((reservadoFiscal == null || reservadoNaoFiscal == null)
        && typeof produtosDisponiveis !== 'undefined' && Array.isArray(produtosDisponiveis)) {
        const cached = produtosDisponiveis.find(
            (p) => String(p.id) === String(item.id ?? item.produto_id)
        );
        if (cached) {
            if (reservadoFiscal == null) reservadoFiscal = cached.reservado_fiscal;
            if (reservadoNaoFiscal == null) reservadoNaoFiscal = cached.reservado_nao_fiscal;
        }
    }
    const resF = Math.max(0, Number(reservadoFiscal || 0));
    const resNf = Math.max(0, Number(reservadoNaoFiscal || 0));
    const saldoFiscal = Math.max(0, Number(fisico.saldo_fiscal || 0) - resF);
    const saldoNaoFiscal = Math.max(0, Number(fisico.saldo_nao_fiscal || 0) - resNf);
    return {
        saldo_fiscal: saldoFiscal,
        saldo_nao_fiscal: saldoNaoFiscal,
        estoque_atual: saldoFiscal + saldoNaoFiscal,
        fisico
    };
}

function pdvProdutoSemSaldoControlado(produto) {
    if (!produtoControlaEstoquePdv(produto)) return false;
    const saldos = pdvResolverSaldosProduto(produto);
    return Number(saldos.saldo_fiscal || 0) <= 1e-9
        && Number(saldos.saldo_nao_fiscal || 0) <= 1e-9;
}

function pdvMensagemProdutoSemSaldo(produto) {
    const nome = produto && produto.nome ? String(produto.nome) : 'Este produto';
    return `${nome} não tem saldo (fiscal e não fiscal zerados). Não é possível inserir na venda.`;
}

function formatarSaldoPdvMensagem(valor) {
    const n = Number(valor || 0);
    if (typeof formatarQuantidadePdv === 'function') {
        try {
            return formatarQuantidadePdv(n);
        } catch (_) { /* fallback */ }
    }
    return String(n);
}

function abrirModalVendaSemEstoquePdv(produto, detalhe, callback) {
    $('#modalVendaSemEstoquePdv').remove();
    const nome = escapeHtml(produto && produto.nome ? produto.nome : 'Este produto');
    const disponivel = formatarSaldoPdvMensagem(detalhe && detalhe.disponivel);
    const html = `
        <div class="modal fade" id="modalVendaSemEstoquePdv" tabindex="-1" data-bs-backdrop="static" data-bs-keyboard="false">
            <div class="modal-dialog modal-sm modal-dialog-centered">
                <div class="modal-content">
                    <div class="modal-body text-center py-4">
                        <p class="mb-2 fw-bold fs-5">${nome} não tem estoque.</p>
                        <p class="mb-3 text-muted small">Disponível: ${escapeHtml(disponivel)}</p>
                        <p class="mb-0">Deseja continuar?</p>
                    </div>
                    <div class="modal-footer justify-content-center py-2">
                        <button type="button" class="btn btn-secondary" id="btnVendaSemEstoqueNao">Não</button>
                        <button type="button" class="btn btn-primary" id="btnVendaSemEstoqueSim">Sim</button>
                    </div>
                </div>
            </div>
        </div>
    `;
    $('body').append(html);
    const modalEl = document.getElementById('modalVendaSemEstoquePdv');
    const modal = new bootstrap.Modal(modalEl);
    let decidido = false;
    const onKeydownCaptura = (e) => {
        if (!document.getElementById('modalVendaSemEstoquePdv')) return;
        if (e.key === 'Enter') {
            e.preventDefault();
            e.stopPropagation();
            finalizar(true);
            return;
        }
        if (e.key === 'Escape' || e.key === 'Esc') {
            e.preventDefault();
            e.stopPropagation();
            finalizar(false);
        }
    };
    const finalizar = (sim) => {
        if (decidido) return;
        decidido = true;
        document.removeEventListener('keydown', onKeydownCaptura, true);
        modal.hide();
        if (typeof callback === 'function') callback(sim === true);
    };
    $('#btnVendaSemEstoqueSim').off('click').on('click', function (e) {
        e.preventDefault();
        e.stopImmediatePropagation();
        finalizar(true);
    });
    $('#btnVendaSemEstoqueNao').off('click').on('click', function (e) {
        e.preventDefault();
        e.stopImmediatePropagation();
        finalizar(false);
    });
    document.addEventListener('keydown', onKeydownCaptura, true);
    $(modalEl).off('shown.bs.modal.vendaSemEstoque').on('shown.bs.modal.vendaSemEstoque', function () {
        const btnSim = document.getElementById('btnVendaSemEstoqueSim');
        if (btnSim) btnSim.focus({ preventScroll: true });
    });
    $(modalEl).off('hidden.bs.modal.vendaSemEstoque').on('hidden.bs.modal.vendaSemEstoque', function () {
        document.removeEventListener('keydown', onKeydownCaptura, true);
        $('#modalVendaSemEstoquePdv').remove();
        if (!decidido && typeof callback === 'function') {
            decidido = true;
            callback(false);
        }
    });
    modal.show();
}

function pdvCategoriaElegivelVendaSemEstoque(produto) {
    let nome = produto && (produto.categoria_nome || produto.categoria);
    if (nome && typeof nome === 'object') nome = nome.nome;
    const categoria = String(nome || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .trim()
        .toLowerCase();
    return categoria === 'acougue'
        || categoria.startsWith('acougue ')
        || categoria === 'hortifruti'
        || categoria === 'horti fruti'
        || categoria.startsWith('hortifruti ');
}

function pdvVendaSemEstoquePermitida(produto) {
    return pdvPermitirVendaSemEstoque() && pdvCategoriaElegivelVendaSemEstoque(produto);
}

function validarEstoqueVenda(produto, quantidade, modoFiscal) {
    if (!produtoControlaEstoquePdv(produto)) {
        return { sucesso: true };
    }

    const disponivel = pdvSaldosDisponiveisMotorProduto(produto);
    const saldos = disponivel.fisico;
    const saldoFiscal = Number(saldos.saldo_fiscal || 0);
    const saldoNaoFiscal = Number(saldos.saldo_nao_fiscal || 0);
    const saldoTotal = Number(disponivel.estoque_atual || 0);

    // F=0 e NF=0: bloqueia só se VENDA SEM ESTOQUE estiver desativada.
    if (saldoFiscal <= 1e-9 && saldoNaoFiscal <= 1e-9 && !pdvVendaSemEstoquePermitida(produto)) {
        return {
            sucesso: false,
            semSaldoTotal: true,
            disponivel: 0,
            mensagem: pdvMensagemProdutoSemSaldo(produto)
        };
    }

    // Inclusão usa o motor F+NF. F12 não bloqueia produto só com saldo NF.
    if (quantidade > saldoTotal + 1e-9) {
        const resultado = {
            sucesso: false,
            disponivel: saldoTotal,
            mensagem:
`Saldo insuficiente.

Disponível: ${saldoTotal}`
        };
        if (pdvVendaSemEstoquePermitida(produto)) {
            resultado.confirmarSemEstoque = true;
        }
        return resultado;
    }

    return { sucesso: true };
}

function pdvValidarEstoqueVenda(produto, quantidade) {
    return validarEstoqueVenda(produto, quantidade, pdvModoFiscalAtivo());
}

function pdvPodeIniciarInclusaoProduto(produto) {
    if (!produtoControlaEstoquePdv(produto)) {
        return { sucesso: true };
    }
    if (pdvProdutoSemSaldoControlado(produto) && !pdvVendaSemEstoquePermitida(produto)) {
        return {
            sucesso: false,
            semSaldoTotal: true,
            disponivel: 0,
            mensagem: pdvMensagemProdutoSemSaldo(produto)
        };
    }
    const saldos = pdvResolverSaldosProduto(produto);
    if (Number(saldos.estoque_atual || 0) > 1e-9) {
        return { sucesso: true };
    }
    const resultado = pdvValidarEstoqueVenda(produto, 1);
    if (resultado && resultado.confirmarSemEstoque) {
        return { sucesso: true, confirmarSemEstoque: true };
    }
    return resultado;
}

function pdvNotificarBloqueioInclusaoProduto(produto) {
    const resultado = pdvPodeIniciarInclusaoProduto(produto);
    if (!resultado.sucesso) {
        const mensagem = resultado.semSaldoTotal
            ? (resultado.mensagem || pdvMensagemProdutoSemSaldo(produto))
            : (produto?.nome && resultado.mensagem
                ? resultado.mensagem.replace('Saldo insuficiente.', `Saldo insuficiente para ${produto.nome}.`)
                : (resultado.mensagem || 'Saldo insuficiente.'));
        showNotification(mensagem, 'danger');
        return false;
    }
    return true;
}

function pdvNotificarEstoqueInsuficiente(produto, quantidade) {
    const resultado = pdvValidarEstoqueVenda(produto, quantidade);
    if (resultado.sucesso || resultado.confirmarSemEstoque) {
        return true;
    }
    const mensagem = resultado.semSaldoTotal
        ? (resultado.mensagem || pdvMensagemProdutoSemSaldo(produto))
        : (produto?.nome
            ? resultado.mensagem.replace('Saldo insuficiente.', `Saldo insuficiente para ${produto.nome}.`)
            : resultado.mensagem);
    showNotification(mensagem, 'danger');
    return false;
}

function pdvEstoqueDisponivel(produto) {
    const saldos = pdvResolverSaldosProduto(produto);
    if (pdvModoFiscalAtivo()) {
        return Number(saldos.saldo_fiscal || 0);
    }
    return Number(saldos.estoque_atual || 0);
}

function pdvRotuloEstoque(produto) {
    const saldos = pdvResolverSaldosProduto(produto);
    const fiscal = Number(saldos.saldo_fiscal || 0);
    if (pdvModoFiscalAtivo()) {
        return String(fiscal);
    }
    const naoFiscal = Number(saldos.saldo_nao_fiscal || 0);
    const total = Number(saldos.estoque_atual || (fiscal + naoFiscal));
    return `F: ${fiscal} | NF: ${naoFiscal} | Total: ${total}`;
}

function aplicarModoFiscalPdv() {
    if (typeof aplicarModoFiscalGlobal === 'function') {
        aplicarModoFiscalGlobal();
        return;
    }

    const ativo = pdvModoFiscalAtivo();
    document.body.classList.toggle('modo-fiscal-ativo', ativo);

    const faixa = document.getElementById('faixaSistemaFiscalPdv');
    if (faixa) {
        const permiteFiscal = typeof implantacaoPermiteFiscal !== 'function' || implantacaoPermiteFiscal();
        faixa.style.display = permiteFiscal ? 'block' : 'none';
        faixa.classList.toggle('faixa-sistema-fiscal--ativo', !!ativo);
        faixa.classList.toggle('faixa-sistema-fiscal--off', !ativo);
        faixa.setAttribute('aria-label', ativo ? 'Sistema fiscal ativo' : 'Sistema fiscal inativo');
    }

    const btnFinalizar = document.getElementById('btnFinalizarVendaPdv');
    if (btnFinalizar) {
        const titulo = btnFinalizar.querySelector('.btn-finalizar-titulo');
        if (!titulo) {
            btnFinalizar.textContent = ativo ? 'Emitir NFC-e' : 'Finalizar Venda';
        }
    }

    if (typeof atualizarBarraModoFiscalSidebar === 'function') {
        atualizarBarraModoFiscalSidebar();
    }

    if (typeof recarregarCatalogoPdv === 'function') {
        recarregarCatalogoPdv();
    }
}

function alternarModoFiscalPdv() {
    if (typeof implantacaoPermiteFiscal === 'function' && !implantacaoPermiteFiscal()) {
        if (typeof showNotification === 'function') {
            showNotification('Emissão fiscal desabilitada para o tipo de implantação configurado.', 'warning');
        }
        return;
    }

    if (typeof alternarModoFiscalGlobal === 'function') {
        alternarModoFiscalGlobal();
        return;
    }

    const novoValor = pdvModoFiscalAtivo() ? '0' : '1';
    localStorage.setItem('pdv_modo_fiscal_ativo', novoValor);
    aplicarModoFiscalPdv();
}

function focarCampoCodigo(opcoes) {
    const opts = opcoes && typeof opcoes === 'object' ? opcoes : {};
    const limpar = opts.limpar !== false;
    const forcar = opts.forcar === true;

    setTimeout(() => {
        if (document.querySelector('.modal.show')) return;
        if (document.getElementById('modalTransferirEstoquePdv')) return;
        if (document.getElementById('modalNcmProdutoPdv')) return;
        if (document.getElementById('inputNcmProdutoPdv')) return;

        const Focus = window.UIFocusManager;
        const ativo = document.activeElement;
        if (!forcar && Focus && typeof Focus.isEditingElement === 'function' && Focus.isEditingElement(ativo)) {
            const id = ativo && ativo.id;
            if (id && id !== 'buscaProdutoPdv') return;
            if (ativo && ativo.closest && ativo.closest('#tabelaItensVendaPdv')) return;
            if (ativo && ativo.classList && (
              ativo.classList.contains('quantidade-item')
              || ativo.classList.contains('percentual-item')
              || ativo.classList.contains('desconto-valor-item')
              || ativo.classList.contains('valor-item')
            )) return;
        }

        const input = $('#buscaProdutoPdv');
        if (!input.length) return;

        if (limpar) {
            input.val('');
            try {
                if (window.PdvBuscaProduto && typeof PdvBuscaProduto.fechar === 'function') {
                    PdvBuscaProduto.fechar();
                } else {
                    $('#listaProdutosPdv').empty();
                }
            } catch (_) { /* ignore */ }
        }

        input.trigger('focus');
        const el = input.get(0);
        if (el && typeof el.select === 'function') {
            try { el.select(); } catch (_) { /* ignore */ }
        }
    }, 80);
}



function obterNomeOperador() {
    try {
        const user = JSON.parse(localStorage.getItem('user') || '{}');
        return user.nome || user.username || 'Usuário';
    } catch (e) {
        return 'Usuário';
    }
}

function iniciarRelogioPDV() {
    atualizarDataHoraPdv();

    if (pdvClockInterval) {
        clearInterval(pdvClockInterval);
    }

    pdvClockInterval = setInterval(atualizarDataHoraPdv, 1000);
}

function atualizarDataHora() {
    atualizarDataHoraPdv();
}

/** Modal de recebimento/TEF ativo: atalhos 1–5 da venda têm prioridade sobre o shell PDV/ERP. */
function pdvModalRecebimentoOuTefAberto() {
    if (window.__pdvRecebimentoAtalhosAtivos === true) return true;
    if (document.getElementById('modalValorSeqPDV')) return true;
    const ids = [
        'modalPagamentoPDV',
        'pdv-tef-processamento-modal',
        'pagamentoModal'
    ];
    for (let i = 0; i < ids.length; i += 1) {
        const el = document.getElementById(ids[i]);
        if (el && (el.classList.contains('show') || el.classList.contains('showing'))) return true;
    }
    try {
        if (document.querySelector('.modal.show[id^="tef-cont-"]')) return true;
    } catch (_) { /* ignore */ }
    return false;
}

/** Só fecha o recebimento quando a ação é deliberada (cancelar / concluir / delegar). */
function autorizarFechamentoModalRecebimentoPdv() {
    window.__pdvSeqFechamentoAutorizado = true;
}

function pdvTefModalProgressoVisivel() {
    const el = document.getElementById('pdv-tef-processamento-modal');
    if (!el) return false;
    if (el.classList.contains('show')) return true;
    try {
        const cs = window.getComputedStyle(el);
        return Boolean(cs
            && cs.display !== 'none'
            && cs.visibility !== 'hidden'
            && Number(cs.opacity || 1) > 0.05);
    } catch (_) {
        return false;
    }
}

/**
 * Progresso TEF "em voo" para a UI: só quando há sessão/modal ativos.
 * Flag HTTP sozinha com modal já fechado não pode travar Enter/F10/overlays.
 */
function pdvTefProgressoEmVoo() {
    const ModalTef = window.PdvTefProcessamentoModal;
    const snap = ModalTef && typeof ModalTef.snapshot === 'function' ? ModalTef.snapshot() : null;
    if (snap
        && snap.concluido !== true
        && snap.permitirNovaTentativa !== true
        && snap.autorizacaoNaoIniciada !== true
        && snap.bloqueioRecuperacao !== true) {
        const etapa = String(snap.etapa || '');
        if (snap.indeterminado === true
            || snap.verificando === true
            || etapa === 'ENVIANDO'
            || etapa === 'AGUARDANDO_COMUNICACAO'
            || etapa === 'AGUARDANDO_CARTAO'
            || etapa === 'PROCESSANDO') {
            return true;
        }
    }
    return window.__tefPagamentoEmAndamento === true && pdvTefModalProgressoVisivel();
}

/** Backdrop/atalhos/pointer-events órfãos após TEF — sem matar HTTP em curso. */
function pdvLimparUiOperacionalTravada(motivo) {
    try {
        if (window.__pdvRecebimentoAtalhosAtivos === true) {
            const rec = typeof pdvObterModalRecebimentoEl === 'function'
                ? pdvObterModalRecebimentoEl()
                : document.getElementById('modalPagamentoPDV');
            if (!rec || !rec.classList.contains('show')) {
                removerAtalhosModalRecebimentoPdv();
            }
        }
    } catch (_) { /* ignore */ }

    if (pdvTefProgressoEmVoo()) {
        pdvReexibirProgressoTefSeEmVoo();
        return false;
    }

    try {
        const tefEl = document.getElementById('pdv-tef-processamento-modal');
        if (tefEl && !pdvTefModalProgressoVisivel()) {
            tefEl.classList.remove('show', 'showing');
            tefEl.style.display = 'none';
            tefEl.setAttribute('aria-hidden', 'true');
        }
    } catch (_) { /* ignore */ }

    try { pdvRemoverModaisRecebimentoFantasmaPdv(); } catch (_) { /* ignore */ }

    const algumShow = Boolean(document.querySelector('.modal.show'));
    try {
        const backs = Array.from(document.querySelectorAll('.modal-backdrop'));
        if (!algumShow) {
            backs.forEach((b) => b.remove());
            document.body.classList.remove('modal-open');
            document.body.style.removeProperty('overflow');
            document.body.style.removeProperty('padding-right');
            document.body.style.removeProperty('pointer-events');
        } else if (backs.length > 1) {
            backs.slice(0, -1).forEach((b) => b.remove());
            document.body.style.removeProperty('pointer-events');
        } else {
            document.body.style.removeProperty('pointer-events');
        }
    } catch (_) { /* ignore */ }

    if (vendaEmProcessamento
        && !algumShow
        && window.__tefPagamentoEmAndamento !== true) {
        vendaEmProcessamento = false;
    }

    if (motivo) {
        try { console.info('[PDV-UI] limpeza operacional', { motivo }); } catch (_) { /* ignore */ }
    }
    return true;
}
window.pdvLimparUiOperacionalTravada = pdvLimparUiOperacionalTravada;

function pdvReexibirProgressoTefSeEmVoo() {
    if (!pdvTefProgressoEmVoo()) return false;
    const ModalTef = window.PdvTefProcessamentoModal;
    if (ModalTef && typeof ModalTef.reexibir === 'function') {
        try { return ModalTef.reexibir() === true; } catch (_) { return false; }
    }
    return false;
}

function instalarGuardFechamentoRecebimentoPdv(modalElement) {
    if (!modalElement) return;
    window.__pdvSeqFechamentoAutorizado = false;
    $(modalElement).off('hide.bs.modal.pdvSeqGuard').on('hide.bs.modal.pdvSeqGuard', function (e) {
        if (window.__pdvSeqFechamentoAutorizado === true) {
            window.__pdvSeqFechamentoAutorizado = false;
            return;
        }
        // Cobrança no pinpad: o recebimento não pode cair e devolver o PDV.
        if (pdvTefProgressoEmVoo() || pdvSessaoPagamentoSequencial) {
            e.preventDefault();
            pdvReexibirProgressoTefSeEmVoo();
            return false;
        }
    });
}

/** Normaliza tecla do teclado principal e do numérico (4 / Numpad4). */
function pdvTeclaRecebimentoNormalizada(e) {
    if (!e) return '';
    const key = String(e.key || '');
    if (/^[1-5]$/.test(key)) return key;
    const code = String(e.code || '');
    const m = /^(?:Digit|Numpad)([1-5])$/.exec(code);
    return m ? m[1] : '';
}

function bindEventosPDV() {
    $(document).off('keydown.pdvAtalhos').on('keydown.pdvAtalhos', function(e) {
        if (e.key === 'F1') {
            e.preventDefault();
            e.stopPropagation();
            abrirConsultaProdutosPdvDoCampoBusca();
        }
        if (e.key === 'F4') {
            e.preventDefault();
            e.stopPropagation();
            if (carrinho.length > 0) {
                const ultimoIndex = carrinho.length - 1;
                const input = $(`.quantidade-item[data-index="${ultimoIndex}"]`);
                if (input.length) {
                    input.trigger('focus');
                    input[0].select();
                }
            } else {
                showNotification('Nenhum item para alterar quantidade.', 'warning');
            }
        }
        // DESTAXA-CPF-07 — F5 estava livre no PDV; atalho de CPF do consumidor.
        if (e.key === 'F5') {
            e.preventDefault();
            e.stopPropagation();
            if (pdvModalRecebimentoOuTefAberto()) return;
            if (document.querySelector('.modal.show')) return;
            void solicitarCpfConsumidorManualPdv();
            return;
        }
        // Com modal de recebimento aberto, F7/F8 do shell não devem disparar.
        if (e.key === 'F7') {
            if (pdvModalRecebimentoOuTefAberto()) return;
            e.preventDefault();
            e.stopPropagation();
            abrirFechamentoCaixa();
        }
        if (e.key === 'F8') {
            if (pdvModalRecebimentoOuTefAberto()) return;
            e.preventDefault();
            e.stopPropagation();
            garantirAutorizacaoDesconto(
                () => $('#descontoPdv').trigger('focus'),
                () => showNotification('Desconto exige autorização de administrador ou supervisor.', 'warning')
            );
        }
        if (e.key === 'F9') {
            e.preventDefault();
            e.stopPropagation();
            const entregaAtiva = window.PdvVendaEntrega
                && typeof PdvVendaEntrega.moduloEntregaAtivo === 'function'
                && PdvVendaEntrega.moduloEntregaAtivo();
            const btnEntrega = document.getElementById('btnVendaEntregaPdv');
            if (entregaAtiva && btnEntrega && !btnEntrega.disabled) {
                btnEntrega.click();
            }
        }
        if (e.key === 'F10') {
            e.preventDefault();
            e.stopPropagation();
            // Mesmo fluxo do botão Finalizar (balcão)
            document.getElementById('btnFinalizarVendaPdv')?.click();
        }
        if (e.key === 'Escape') {
            if (document.body.classList.contains('menu-open')) {
                e.preventDefault();
                e.stopPropagation();
                fecharMenuPdv();
                return;
            }
            if (window.PdvBuscaProduto && PdvBuscaProduto.estaAberto()) {
                e.preventDefault();
                e.stopPropagation();
                PdvBuscaProduto.fechar();
                return;
            }
            // TEF fantasma / travado após erro: ESC derruba TEF e devolve o Recebimento.
            const tefElEsc = document.getElementById('pdv-tef-processamento-modal');
            let tefVisivelEsc = false;
            try {
                if (tefElEsc) {
                    const cs = window.getComputedStyle(tefElEsc);
                    tefVisivelEsc = tefElEsc.classList.contains('show')
                        || (cs && cs.display !== 'none' && cs.visibility !== 'hidden');
                }
            } catch (_) { /* ignore */ }
            if (tefVisivelEsc || window.__tefPagamentoEmAndamento === true) {
                e.preventDefault();
                e.stopPropagation();
                if (typeof pdvDestravarUiAposDesfechoTef === 'function') {
                    pdvDestravarUiAposDesfechoTef();
                }
                reativarAtalhosRecebimentoSeAbertoPdv();
                return;
            }
            // Recebimento ativo: preferir atalho em capture; se morreu após erro, ESC fecha aqui.
            if (pdvModalRecebimentoOuTefAberto()) {
                if (window.__pdvRecebimentoAtalhosAtivos !== true) {
                    e.preventDefault();
                    e.stopPropagation();
                    try {
                        if (window.PdvRecebimentoSequencialUi
                            && typeof window.PdvRecebimentoSequencialUi.cancelarTela === 'function') {
                            window.PdvRecebimentoSequencialUi.cancelarTela();
                        } else {
                            autorizarFechamentoModalRecebimentoPdv();
                            fecharModalPagamentoPdvSeAberto();
                        }
                    } catch (_) { /* ignore */ }
                }
                return;
            }
            const modalAberto = $('.modal.show').last();
            if (modalAberto.length) {
                e.preventDefault();
                e.stopPropagation();
                modalAberto.modal('hide');
                return;
            }
            if (e.target && typeof e.target.closest === 'function' && e.target.closest('.modal')) {
                e.preventDefault();
                e.stopPropagation();
                return;
            }
            e.preventDefault();
            e.stopPropagation();
            cancelarVendaAtual();
        }
    });

    if (window.PdvBuscaProduto && typeof PdvBuscaProduto.inicializar === 'function') {
        PdvBuscaProduto.inicializar();
    } else {
        $('#buscaProdutoPdv').off('keypress').on('keypress', function(e) {
            if (e.which === 13) {
                const codigo = $(this).val().trim();
                if (codigo) {
                    adicionarProdutoPorCodigo(codigo);
                    $(this).val('');
                }
            }
        });

        $('#btnBuscarProdutoPdv').off('click').on('click', function() {
            abrirConsultaProdutosPdvDoCampoBusca();
        });
    }

    $('#btnLimparVendaPdv').off('click').on('click', limparCarrinho);
    $('#btnCancelarVendaPdv').off('click').on('click', cancelarVendaAtual);
    // UX-01: F10 / Finalizar = sempre balcão (fluxo original)
    $('#btnFinalizarVendaPdv').off('click').on('click', function () {
        abrirTelaPagamento();
    });
    $('#btnVendaEntregaPdv').off('click').on('click', function () {
        if (window.PdvVendaEntrega && typeof PdvVendaEntrega.aoClicarBotaoEntrega === 'function') {
            PdvVendaEntrega.aoClicarBotaoEntrega();
            return;
        }
        if (window.PdvVendaEntrega && typeof PdvVendaEntrega.abrirModalVendaEntrega === 'function') {
            PdvVendaEntrega.abrirModalVendaEntrega();
        }
    });
    $('#btnFechamentoCaixaPdv').off('click').on('click', abrirFechamentoCaixa);

    $('#btnImprimirCupomPdv').off('click').on('click', function () {
        alternarImpressaoCupomPdv();
    });
    atualizarBotaoCupomPdv();

    $('#btnCalculadoraPdv').off('click').on('click', function() {
        $('#pdvCalculadoraFlutuante').toggleClass('d-none');
    });
    $('#btnFecharCalculadoraPdv').off('click').on('click', function() {
        $('#pdvCalculadoraFlutuante').addClass('d-none');
    });

    $('#formaPagamentoPdv').off('change').on('change', function () {
        if ($(this).val() === 'misto') {
            abrirPagamentoMisto();
        } else {
            pagamentosMistos = [];
        }
        aoAlterarFormaPagamento();
    });
    $('#formaPagamentoPdv').val('');

    // Busca de cliente para venda a prazo (sidebar)
    $('#clienteBuscaPrazo').off('input').on('input', function() {
        const termo = normalizarTexto($(this).val()).trim();
        if (termo.length < 2) {
            $('#clientePrazoSugestoes').empty().hide();
            $('#clientePrazoId').val('');
            return;
        }

        $.ajax({
            url: `${API_URL}/clientes`,
            method: 'GET',
            success: function(clientes) {
                const filtrados = (clientes || []).filter(c =>
                    normalizarTexto(c.nome).includes(termo) ||
                    String(c.cpf_cnpj || '').replace(/\D/g, '').includes(termo.replace(/\D/g, ''))
                );

                if (filtrados.length === 0) {
                    $('#clientePrazoSugestoes').html('<div class="list-group-item" style="font-size:0.8rem;">Nenhum cliente encontrado</div>').show();
                    return;
                }

                $('#clientePrazoSugestoes').html(
                    filtrados.map(c => `
                        <button type="button" class="list-group-item list-group-item-action" data-id="${c.id}" data-nome="${escapeHtml(c.nome || '')}" style="font-size:0.8rem; padding:4px 8px;">
                            ${escapeHtml(c.nome || '')}${c.cpf_cnpj ? ' - ' + formatarCpfCnpj(c.cpf_cnpj) : ''}
                        </button>
                    `).join('')
                ).show();
            },
            error: function() {
                $('#clientePrazoSugestoes').empty().hide();
            }
        });
    });

    $(document).off('click.prazoSugestao').on('click.prazoSugestao', '#clientePrazoSugestoes button', function() {
        const id = $(this).data('id');
        const nome = $(this).data('nome');
        $('#clientePrazoId').val(id);
        $('#clienteBuscaPrazo').val(nome);
        $('#clientePrazoSugestoes').empty().hide();
        $('#clientePrazoSelecionado').show();
        $('#clientePrazoNome').text(nome);
        clienteSelecionado = { id: Number(id), nome: String(nome) };
    });

    $('#btnRemoverClientePrazo').off('click').on('click', function() {
        $('#clientePrazoId').val('');
        $('#clienteBuscaPrazo').val('');
        $('#clientePrazoSelecionado').hide();
        $('#clientePrazoNome').text('');
        clienteSelecionado = null;
        setTimeout(() => $('#clienteBuscaPrazo').trigger('focus'), 50);
    });

    $('#clienteBusca').off('input').on('input', async function () {
        const termo = $(this).val().trim();
        if (termo.length < 2) {
            $('#clienteResultados').empty();
            return;
        }

        try {
            const token = localStorage.getItem('token');
            const resposta = await fetch(`${API_URL}/clientes/buscar?termo=${encodeURIComponent(termo)}`, {
                headers: {
                    'Authorization': `Bearer ${token}`
                }
            });
            if (!resposta.ok) {
                throw new Error(`Erro ao buscar clientes: ${resposta.status}`);
            }
            const clientes = await resposta.json();
            renderizarResultadosClientes(clientes);
        } catch (error) {
            console.error('Erro ao buscar clientes:', error);
        }
    });
    $('#clienteResultados').off('click').on('click', '.cliente-item', function() {
        const clienteId = Number($(this).data('id'));
        const cliente = clientesResultados.find(c => Number(c.id) === clienteId);
        if (cliente) {
            selecionarCliente(cliente);
        }
    });

    // Calculadora PDV
    let calcExpression = '';
    const calcDisplay = $('#calcDisplay');

    $('.calc-btn').off('click').on('click', function() {
        const valor = String($(this).data('value'));

        if (valor === 'C') {
            calcExpression = '';
            calcDisplay.text('0');
        } else if (valor === '=') {
            if (calcExpression) {
                try {
                    // Avaliar expressão matemática de forma segura
                    const resultado = Function('"use strict"; return (' + calcExpression + ')')();
                    calcDisplay.text(resultado.toLocaleString('pt-BR', { maximumFractionDigits: 2 }));
                    calcExpression = String(resultado);
                } catch (e) {
                    calcDisplay.text('Erro');
                    calcExpression = '';
                }
            }
        } else {
            // Números e operadores
            if (calcExpression === '' && ['/', '*', '+', '-'].includes(valor)) {
                // Não começar com operador
                return;
            }
            calcExpression += valor;
            calcDisplay.text(calcExpression);
        }

        // Após clicar em =, focar no campo de busca
        if (valor === '=') {
            setTimeout(() => {
                $('#buscaProdutoPdv').trigger('focus');
            }, 100);
        }
    });

    $('#acrescimoPdv').off('input').on('input', function() {
        calcularTotal();
        calcularTrocoPDV();
    });

    $('#descontoPdv')
        .off('input.descontoPdv change.descontoPdv focus.descontoPdv')
        .on('focus.descontoPdv', function() {
            $(this).data('valor-antes', $(this).val());
        })
        .on('change.descontoPdv', function() {
            const $input = $(this);
            const valorAntes = parseFloat($input.data('valor-antes')) || 0;
            let valor = parseFloat($input.val()) || 0;
            if (valor < 0) valor = 0;
            if (valor <= 0) {
                $input.val(0);
                calcularTotal();
                calcularTrocoPDV();
                return;
            }
            garantirAutorizacaoDesconto(
                () => {
                    $input.val(valor);
                    calcularTotal();
                    calcularTrocoPDV();
                },
                () => {
                    $input.val(valorAntes);
                    calcularTotal();
                    calcularTrocoPDV();
                    showNotification('Desconto não autorizado.', 'warning');
                }
            );
        })
        .on('input.descontoPdv', function() {
            // Recalcula só visualmente; a autorização ocorre no change.
            calcularTotal();
            calcularTrocoPDV();
        });

    $('#valorRecebidoPDV').off('input').on('input', calcularTrocoPDV);

    aoAlterarFormaPagamento();
}

function aoAlterarFormaPagamento() {
    const formaPagamento = $('#formaPagamentoPdv').val();
    const boxCliente = $('#pdvClienteBox');
    const boxDinheiro = $('#pdvDinheiroBox');

    // Esconde tudo primeiro
    boxCliente.hide();
    boxDinheiro.hide();

    if (formaPagamento === 'dinheiro') {
        boxDinheiro.show();
        calcularTrocoPDV();

        setTimeout(() => {
            const input = $('#valorRecebidoPDV');
            if (input.length) input.trigger('focus');
        }, 100);
    }

    if (formaPagamento === 'prazo') {
        boxCliente.show();

        // Padrão: 30 dias a partir de hoje
        const hoje = new Date();
        const vencimentoPadrao = new Date(hoje.getFullYear(), hoje.getMonth(), hoje.getDate() + 30);

        if (!$('#dataVencimentoPrazo').val()) {
            $('#dataVencimentoPrazo').val(vencimentoPadrao.toISOString().split('T')[0]);
        }

        if (!$('#parcelasPrazo').val() || $('#parcelasPrazo').val() === '0') {
            $('#parcelasPrazo').val(1);
        }

        setTimeout(() => {
            $('#clienteBuscaPrazo').trigger('focus');
        }, 100);
    } else {
        limparCamposPrazo();
    }
}

function limparCamposPrazo() {
    $('#clientePrazoId').val('');
    $('#clienteBuscaPrazo').val('');
    $('#clientePrazoSugestoes').empty().hide();
    $('#clientePrazoSelecionado').hide();
    $('#clientePrazoNome').text('');
    $('#dataVencimentoPrazo').val('');
    $('#parcelasPrazo').val(1);
    clienteSelecionado = null;
}

function calcularTrocoPDV() {
    const total = calcularTotalValor();
    const recebido = parseFloat($('#valorRecebidoPDV').val()) || 0;
    const troco = Math.max(0, recebido - total);

    $('#trocoPDV').text(formatCurrency(troco));
}

function renderizarResultadosClientes(clientes) {
    clientesResultados = Array.isArray(clientes) ? clientes : [];
    const container = $('#clienteResultados');

    if (!clientesResultados.length) {
        container.html('<div class="cliente-item">Nenhum cliente encontrado</div>');
        return;
    }

    container.html(clientesResultados.map(cliente => `
        <div class="cliente-item" data-id="${cliente.id}">
            <strong>${escapeHtml(cliente.nome)}</strong><br>
            <small>${formatarCpfCnpj(cliente.cpf_cnpj) || ''}${cliente.telefone ? ' - ' + escapeHtml(cliente.telefone) : ''}</small>
        </div>
    `).join(''));
}

function selecionarCliente(cliente) {
    clienteSelecionado = cliente;
    $('#clienteSelecionado').show();
    $('#clienteSelecionadoNome').text(`${cliente.nome}${cliente.cpf_cnpj ? ' - ' + formatarCpfCnpj(cliente.cpf_cnpj) : ''}`);
    $('#clienteBusca').val(cliente.nome);
    $('#clienteResultados').empty();
}

function removerClienteSelecionado() {
    clienteSelecionado = null;
    $('#clienteSelecionado').hide();
    $('#clienteSelecionadoNome').text('');
    $('#clienteBusca').val('');
    $('#clienteResultados').empty();
}

function abrirCadastroCliente() {
    if (typeof showClienteModal === 'function') {
        showClienteModal();
    } else {
        showNotification('Cadastro de cliente não disponível no momento.', 'warning');
    }
}

/** URL segura da foto do produto (somente visual; sem data: / javascript:). */
function urlImagemProdutoPdv(path) {
    const valor = String(path || '').trim();
    if (!valor) return '';
    if (/^(javascript|vbscript|data):/i.test(valor)) return '';
    if (/^https?:\/\//i.test(valor)) return valor;
    return valor.startsWith('/') ? valor : `/${valor}`;
}

function htmlMiniaturaProdutoPdv(produto, nomeProduto) {
    const src = urlImagemProdutoPdv(produto?.imagem_principal);
    if (!src) return '';
    const alt = escapeHtml(nomeProduto || produto?.nome || 'Produto');
    const srcSafe = escapeHtml(src);
    return `<img
        class="pdv-produto-miniatura"
        src="${srcSafe}"
        alt="${alt}"
        title="Ampliar foto"
        loading="lazy"
        decoding="async"
        data-imagem-src="${srcSafe}"
      >`;
}

function garantirOverlayFotoProdutoPdv() {
    let overlay = document.getElementById('pdvFotoProdutoOverlay');
    if (overlay) return overlay;

    overlay = document.createElement('div');
    overlay.id = 'pdvFotoProdutoOverlay';
    overlay.className = 'pdv-foto-overlay';
    overlay.hidden = true;
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', 'Foto do produto');
    overlay.innerHTML = `
      <button type="button" class="pdv-foto-fechar" aria-label="Fechar">
        <i class="fas fa-times" aria-hidden="true"></i>
      </button>
      <div class="pdv-foto-dialog">
        <img class="pdv-foto-grande" alt="Foto do produto" draggable="false">
      </div>
    `;
    document.body.appendChild(overlay);

    overlay.addEventListener('click', (ev) => {
        if (ev.target === overlay || ev.target.closest('.pdv-foto-fechar')) {
            fecharFotoProdutoPdv();
        }
    });

    const imgGrande = overlay.querySelector('.pdv-foto-grande');
    if (imgGrande) {
        imgGrande.addEventListener('click', (ev) => ev.stopPropagation());
    }

    return overlay;
}

function fecharFotoProdutoPdv() {
    const overlay = document.getElementById('pdvFotoProdutoOverlay');
    if (!overlay) return;
    overlay.hidden = true;
    overlay.classList.remove('is-open');
    const img = overlay.querySelector('.pdv-foto-grande');
    if (img) {
        img.removeAttribute('src');
        img.alt = 'Foto do produto';
    }
    document.removeEventListener('keydown', pdvFotoProdutoEscHandler, true);
}

function pdvFotoProdutoEscHandler(ev) {
    if (ev.key === 'Escape' || ev.key === 'Esc') {
        ev.preventDefault();
        ev.stopPropagation();
        fecharFotoProdutoPdv();
    }
}

function abrirFotoProdutoPdv(src, altTexto) {
    const url = urlImagemProdutoPdv(src);
    if (!url) return;

    const overlay = garantirOverlayFotoProdutoPdv();
    const img = overlay.querySelector('.pdv-foto-grande');
    if (img) {
        img.src = url;
        img.alt = String(altTexto || 'Foto do produto');
    }
    overlay.hidden = false;
    overlay.classList.add('is-open');
    document.addEventListener('keydown', pdvFotoProdutoEscHandler, true);
    const btnFechar = overlay.querySelector('.pdv-foto-fechar');
    if (btnFechar) btnFechar.focus({ preventScroll: true });
}

function renderCarrinhoItens() {
    if (!Array.isArray(carrinho) || carrinho.length === 0) {
        return '<tr><td colspan="8" class="text-center vazio">Nenhum item no carrinho</td></tr>';
    }

    return carrinho.map((item, index) => {
        const produto = produtosDisponiveis.find(p => Number(p.id) === Number(item.id));
        const vendaUnidade = itemVendaPorUnidade(item);
        const refQuantidade = produto || { unidade: item.unidade };
        const decimal = vendaUnidade ? false : quantidadeUsaDecimaisPdv(refQuantidade);
        const unidade = vendaUnidade ? 'UN' : String(produto?.unidade || item.unidade || 'UN').toUpperCase();
        const descontoValorItem = obterDescontoValorItemPdv(item, produto);
        const descontoPctItem = Number(item.desconto_percentual || 0);
        const temDesconto = descontoValorItem > 0 || descontoPctItem > 0;
        const classesLinha = [];
        if (temDesconto) classesLinha.push('table-warning');
        if (typeof pdvLinhaDestaqueIndex === 'number' && index === pdvLinhaDestaqueIndex) {
            classesLinha.push('pdv-item-recem');
        }
        const classe = classesLinha.join(' ');
        const descontoAtacadoValor = Number(item.desconto_atacado || 0);
        const badgeDescontoAtacado = descontoAtacadoValor > 0
            ? `<div class="pdv-produto-meta text-success">Atacado: -${formatCurrency(descontoAtacadoValor)}</div>`
            : '';
        const modoAtacadoBadge = item.tipo_preco === 'atacado' ? `<span class="badge bg-secondary">ATACADO</span>` : '';
        const infoVendaUnidade = vendaUnidade && produto
            ? `<div class="pdv-produto-meta text-muted">
                    ${renderTextoPreviewEstoqueKg(produto, item.quantidade)}<br>
                    ${renderTextoPreviewValorUnidade(produto, item.quantidade)}
               </div>`
            : '';
        const classeTotal = (typeof pdvTotalAnimIndex === 'number' && index === pdvTotalAnimIndex)
            ? 'col-total pdv-total-linha pdv-total-flash'
            : 'col-total pdv-total-linha';

        const extrasHtml = [badgeDescontoAtacado, modoAtacadoBadge, infoVendaUnidade]
            .filter(Boolean)
            .join('');
        const nomeExibicaoItem = nomeExibicaoProdutoConsultaPdv(item);
        const miniaturaHtml = htmlMiniaturaProdutoPdv(produto, nomeExibicaoItem);

        return `
            <tr ${classe ? `class="${classe}"` : ''} data-item-index="${index}">
                <td class="col-qtd">
                    <input type="${decimal ? 'text' : 'number'}"
                           class="form-control form-control-sm quantidade-item"
                           value="${vendaUnidade ? String(Math.round(Number(item.quantidade || 0))) : formatarQuantidadePdv(item.quantidade, refQuantidade)}"
                           min="${decimal ? '0.001' : '1'}"
                           step="${decimal ? '0.001' : '1'}"
                           inputmode="${decimal ? 'decimal' : 'numeric'}"
                           data-index="${index}">
                </td>
                <td class="col-un"><span class="pdv-unidade-badge">${escapeHtml(unidade)}</span></td>
                <td class="col-produto">
                    <div class="pdv-produto-cell">
                      ${miniaturaHtml}
                      <div class="pdv-produto-texto">
                        <span class="pdv-produto-nome">${escapeHtml(nomeExibicaoItem)}</span>
                        ${extrasHtml ? `<div class="pdv-produto-extras">${extrasHtml}</div>` : ''}
                      </div>
                    </div>
                </td>
                <td class="col-unit">
                    ${pdvPermitirEditarPrecoUnitario()
                        ? `<input type="number"
                               class="form-control form-control-sm valor-item"
                               value="${Number(precoUnitarioExibicaoItemPdv(item) || 0).toFixed(2)}"
                               min="0.01"
                               step="0.01"
                               inputmode="decimal"
                               readonly
                               title="Clique para alterar o preço unitário desta venda"
                               data-index="${index}">`
                        : `<span class="pdv-unitario-valor">${String(precoUnitarioExibicaoItemPdv(item)).replace('.', ',')}</span>`}
                </td>
                <td class="col-desc-pct">
                    <input type="number"
                           class="form-control form-control-sm percentual-item"
                           value="${descontoPctItem.toFixed(2)}"
                           min="0"
                           max="100"
                           step="0.01"
                           inputmode="decimal"
                           title="Desconto em %"
                           data-index="${index}">
                </td>
                <td class="col-desc-rs">
                    <input type="number"
                           class="form-control form-control-sm desconto-valor-item"
                           value="${Number(descontoValorItem || 0).toFixed(2)}"
                           min="0"
                           step="0.01"
                           inputmode="decimal"
                           title="Desconto em R$"
                           data-index="${index}">
                </td>
                <td class="${classeTotal}"><span class="pdv-total-valor">${formatCurrency(valorLinhaCarrinhoPdv(item))}</span></td>
                <td class="col-acao">
                    <button type="button" class="btn btn-sm btn-outline-danger item-remover" data-index="${index}" title="Remover">
                        <i class="fas fa-trash"></i>
                    </button>
                </td>
            </tr>
        `;
    }).join('');
}

function escapeHtml(text) {
    if (!text) return '';
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}

function codigoEhBalanca(codigo) {
    return /^2\d{12}$/.test(String(codigo || '').trim());
}

function parseMGV6ScaleEan13Pdv(codigo) {
    if (typeof parseMGV6ScaleEan13 === 'function') {
        return parseMGV6ScaleEan13(codigo);
    }
    if (typeof ParseMGV6ScaleEan13 !== 'undefined'
        && ParseMGV6ScaleEan13
        && typeof ParseMGV6ScaleEan13.parseMGV6ScaleEan13 === 'function') {
        return ParseMGV6ScaleEan13.parseMGV6ScaleEan13(codigo);
    }
    return null;
}

function montarParseMotorMGV6(parsed) {
    return {
        sucesso: true,
        semLayoutAtivo: false,
        resultado: {
            plu: String(parsed.plu),
            pluRaw: parsed.itemCode,
            valorTotal: Number(parsed.total) / 100,
            peso: null,
            tipoPayload: 'VALOR',
            layoutId: 'MGV6_SCALE_EAN13'
        },
        layout: { preset_id: 'MGV6_SCALE_EAN13' }
    };
}

function unidadeEhKg(produto) {
    return String(produto?.unidade || '').toLowerCase() === 'kg';
}

function produtoUsaConversaoUnidadesPdv(produto) {
    if (typeof window.produtoUsaConversaoUnidades === 'function') {
        return window.produtoUsaConversaoUnidades(produto);
    }
    if (typeof window.produtoEhFracionado === 'function') {
        return window.produtoEhFracionado(produto);
    }
    return Number(produto?.produto_fracionado ?? produto?.vendido_por_peso ?? 0) === 1;
}

/** @deprecated Alias legado — use produtoUsaConversaoUnidadesPdv */
function produtoFracionado(produto) {
    return produtoUsaConversaoUnidadesPdv(produto);
}

function permiteQuantidadeDecimal(produto) {
    return quantidadeUsaDecimaisPdv(produto);
}

function quantidadeUsaDecimaisPdv(produto) {
    return produtoUsaConversaoUnidadesPdv(produto) || unidadeEhKg(produto);
}

/** @deprecated Use quantidadeUsaDecimaisPdv */
function quantidadeUsaTresCasas(produto) {
    return quantidadeUsaDecimaisPdv(produto);
}

function parseQuantidadePdv(valor) {
    const texto = String(valor ?? '').trim();
    if (!texto) return NaN;
    let normalizado = texto;
    if (texto.includes(',')) {
        normalizado = texto.replace(/\./g, '').replace(',', '.');
    }
    const numero = parseFloat(normalizado);
    return Number.isFinite(numero) ? numero : NaN;
}

function normalizarQuantidadePdv(quantidade, produto) {
    const qtd = Number(quantidade || 0);
    if (!Number.isFinite(qtd) || qtd <= 0) return 0;
    if (quantidadeUsaDecimaisPdv(produto)) {
        return Number(qtd.toFixed(3));
    }
    return Math.round(qtd);
}

/** Quantidade KG de etiqueta — 3 casas para preservar total (valor ÷ preço). */
function normalizarQuantidadeEtiquetaPdv(quantidade) {
    const qtd = Number(quantidade || 0);
    if (!Number.isFinite(qtd) || qtd <= 0) return 0;
    return Number(qtd.toFixed(3));
}

function formatarQuantidadePdv(quantidade, produto) {
    const qtd = Number(quantidade || 0);
    if (!Number.isFinite(qtd)) return '0';
    if (produto && quantidadeUsaDecimaisPdv(produto)) {
        return qtd.toFixed(3).replace('.', ',');
    }
    return String(Math.round(qtd));
}

function formatarPesoEtiquetaPdv(peso) {
    const qtd = Number(peso || 0);
    if (!Number.isFinite(qtd)) return '0';
    return qtd.toFixed(3).replace('.', ',').replace(/,?0+$/, '').replace(/,$/, '') || '0';
}

/**
 * Monta quantidade/total a partir do retorno do Motor (VALOR ou PESO).
 * Não altera o preço cadastrado do produto.
 */
function calcularItemEtiquetaBalancaPdv(produto, metaMotor) {
    const precoUnitario = Number(produto?.preco_venda || 0);
    const tipoPayload = String(metaMotor?.tipoPayload || '').toUpperCase();
    const valorEtiqueta = metaMotor?.valorTotal != null ? Number(metaMotor.valorTotal) : null;
    const pesoEtiqueta = metaMotor?.peso != null ? Number(metaMotor.peso) : null;

    if (!(precoUnitario > 0)) {
        return { ok: false, mensagem: `Preço por KG inválido para ${produto?.nome || 'produto'}.` };
    }

    // Layout PESO: quantidade = peso da etiqueta; total = qtd × preço cadastrado
    if (tipoPayload === 'PESO') {
        const quantidade = normalizarQuantidadeEtiquetaPdv(pesoEtiqueta);
        if (!(quantidade > 0)) {
            return { ok: false, mensagem: `Peso inválido na etiqueta para ${produto?.nome || 'produto'}.` };
        }
        const subtotal = Number((quantidade * precoUnitario).toFixed(2));
        return {
            ok: true,
            tipoPayload: 'PESO',
            quantidade,
            precoUnitario,
            subtotal,
            valorEtiqueta: null,
            mensagemExtra: ` - Peso: ${formatarPesoEtiquetaPdv(quantidade)} KG`
        };
    }

    // Layout VALOR: quantidade = valor ÷ preço; total = valor impresso na etiqueta
    if (!(valorEtiqueta != null && Number.isFinite(valorEtiqueta) && valorEtiqueta > 0)) {
        // Fallback: se o Motor só trouxe peso
        if (pesoEtiqueta != null && Number.isFinite(pesoEtiqueta) && pesoEtiqueta > 0) {
            const quantidade = normalizarQuantidadeEtiquetaPdv(pesoEtiqueta);
            const subtotal = Number((quantidade * precoUnitario).toFixed(2));
            return {
                ok: true,
                tipoPayload: 'PESO',
                quantidade,
                precoUnitario,
                subtotal,
                valorEtiqueta: null,
                mensagemExtra: ` - Peso: ${formatarPesoEtiquetaPdv(quantidade)} KG`
            };
        }
        return {
            ok: false,
            mensagem: `Não foi possível obter valor/peso da etiqueta para ${produto?.nome || 'produto'}.`
        };
    }

    const quantidade = normalizarQuantidadeEtiquetaPdv(valorEtiqueta / precoUnitario);
    if (!(quantidade > 0)) {
        return { ok: false, mensagem: `Não foi possível calcular o peso da etiqueta para ${produto?.nome || 'produto'}.` };
    }

    return {
        ok: true,
        tipoPayload: 'VALOR',
        quantidade,
        precoUnitario,
        subtotal: Number(valorEtiqueta.toFixed(2)),
        valorEtiqueta: Number(valorEtiqueta.toFixed(2)),
        mensagemExtra: ` - Peso: ${formatarPesoEtiquetaPdv(quantidade)} KG - Total: ${formatCurrency(valorEtiqueta)}`
    };
}

/**
 * @deprecated RC1 — NÃO USAR. Etiquetas passam apenas pelo Motor de Equipamentos.
 * Mantida apenas para evitar quebra de referências externas; o hot-path do PDV não a chama.
 */
function interpretarCodigoBalanca(codigo) {
    const limpo = String(codigo || '').replace(/\D/g, '');

    if (!codigoEhBalanca(limpo)) return null;

    return {
        codigoProduto: limpo.substring(1, 6),
        valorTotal: Number(limpo.substring(6, 12)) / 100,
        codigoOriginal: limpo
    };
}

function normalizarCodigoProduto(codigo) {
    return String(codigo || '').replace(/\D/g, '').replace(/^0+/, '') || String(codigo || '').trim();
}

/**
 * Variantes de PLU para lookup local no PDV (00 / 000039 / 39…).
 * Espelha a lógica do backend (variantesPlu) sem depender do MIP.
 */
function variantesCodigoPluPdv(pluRaw) {
    const digits = String(pluRaw ?? '').replace(/\D/g, '');
    if (!digits) return [];
    const stripped = digits.replace(/^0+/, '') || '0';
    const out = new Set([digits, stripped]);
    for (let len = 1; len <= 10; len += 1) {
        out.add(stripped.padStart(len, '0'));
    }
    return [...out];
}

/**
 * Localiza produto pesável no cache do PDV pelo PLU da etiqueta (inclui zeros à esquerda).
 * Ex.: etiqueta 2000039005708 → pluRaw 000039 → produto codigo/PLU 000039.
 */
function encontrarProdutoPorPluBalanca(plu, pluRaw) {
    if (!Array.isArray(produtosDisponiveis) || !produtosDisponiveis.length) return null;

    const candidatos = new Set();
    if (pluRaw != null && String(pluRaw).trim() !== '') {
        variantesCodigoPluPdv(pluRaw).forEach((v) => candidatos.add(v));
    }
    if (plu != null && String(plu).trim() !== '') {
        variantesCodigoPluPdv(plu).forEach((v) => candidatos.add(v));
    }
    if (!candidatos.size) return null;

    const canonico = (valor) => {
        const digits = String(valor ?? '').replace(/\D/g, '');
        if (!digits) return '';
        return digits.replace(/^0+/, '') || '0';
    };

    return produtosDisponiveis.find((p) => {
        const campos = [p.plu, p.codigo, p.codigo_barras];
        for (const campo of campos) {
            if (campo == null || String(campo).trim() === '') continue;
            const raw = String(campo).trim();
            const digits = raw.replace(/\D/g, '');
            const strip = canonico(raw);
            if (candidatos.has(raw) || (digits && candidatos.has(digits)) || (strip && candidatos.has(strip))) {
                return true;
            }
            for (const cand of candidatos) {
                if (strip && strip === canonico(cand)) return true;
            }
        }
        return false;
    }) || null;
}

function encontrarProdutoPorCodigoExato(termo) {
    const busca = normalizarTexto(termo);
    const buscaNumerica = normalizarCodigoProduto(termo);

    return produtosDisponiveis.find(p => {
        const codigo = normalizarTexto(p.codigo);
        const codigoBarras = normalizarTexto(p.codigo_barras);
        const codigoNumerico = normalizarCodigoProduto(p.codigo);
        const barrasNumerico = normalizarCodigoProduto(p.codigo_barras);

        return (
            (codigo && codigo === busca) ||
            (codigoBarras && codigoBarras === busca) ||
            (codigoNumerico && codigoNumerico === buscaNumerica) ||
            (barrasNumerico && barrasNumerico === buscaNumerica) ||
            String(p.id) === buscaNumerica
        );
    });
}

function encontrarProdutoPorCodigoOuNome(termo) {
    const busca = normalizarTexto(termo);
    const buscaNumerica = normalizarCodigoProduto(termo);

    return produtosDisponiveis.find(p => {
        const codigo = normalizarTexto(p.codigo);
        const codigoBarras = normalizarTexto(p.codigo_barras);
        const nome = normalizarTexto(p.nome);

        const codigoNumerico = normalizarCodigoProduto(p.codigo);
        const barrasNumerico = normalizarCodigoProduto(p.codigo_barras);

        return (
            (codigo && codigo === busca) ||
            (codigoBarras && codigoBarras === busca) ||
            (codigoNumerico && codigoNumerico === buscaNumerica) ||
            (barrasNumerico && barrasNumerico === buscaNumerica) ||
            (nome && nome.includes(busca))
        );
    });
}

function obterPrecoAtacado(produto, produtoId, quantidadeTotal, precoBase) {
    try {
        let faixas = [];
        $.ajax({ url: `${API_URL}/produtos/${produtoId}/atacado`, method: 'GET', async: false, headers: { Authorization: 'Bearer ' + (localStorage.getItem('token') || '') }, success: function(res) { faixas = res || []; } });

        if (!Array.isArray(faixas) || faixas.length === 0) {
            return { preco: precoBase, descontoAtacado: 0, isAtacado: false, faixaId: null };
        }

        let escolhida = null;
        faixas.forEach(f => {
            const qmin = Number(f.quantidade_minima || 0);
            if (quantidadeTotal >= qmin) {
                if (!escolhida || qmin > Number(escolhida.quantidade_minima || 0)) escolhida = f;
            }
        });

        if (!escolhida) return { preco: precoBase, descontoAtacado: 0, isAtacado: false, faixaId: null };

        const precoAtacado = Number(escolhida.preco_atacado || 0);
        if (precoAtacado <= 0) return { preco: precoBase, descontoAtacado: 0, isAtacado: false, faixaId: null };

        if (!motorPrecoAtacadoDisponivel()) {
            return { preco: precoBase, descontoAtacado: 0, isAtacado: false, faixaId: null };
        }

        const calc = MotorPrecoAtacado.calcularLinhaAtacadoFaixa({
            precoVenda: Number(produto.preco_venda || precoBase),
            precoAtacado,
            quantidade: quantidadeTotal
        });
        const precoAplicado = Math.min(Number(precoBase), calc.precoUnitarioInterno);
        const linha = MotorPrecoAtacado.calcularLinhaPrecoUnitarioInformado({
            precoOriginal: Number(produto.preco_venda || precoBase),
            quantidade: quantidadeTotal,
            precoUnitarioInformado: precoAplicado
        });

        return {
            preco: precoAplicado,
            descontoAtacado: calc.descontoAtacado,
            isAtacado: precoAplicado < Number(precoBase),
            subtotal: linha.total,
            faixaId: Number(escolhida.id)
        };
    } catch (err) {
        console.error('Não foi possível resolver a faixa de atacado para o preço do PDV.', err);
        return { preco: precoBase, descontoAtacado: 0, isAtacado: false, faixaId: null };
    }
}

function adicionarItemNoCarrinho(produto, quantidade, precoUnitario, mensagemExtra = '', promocao = null, opcoes = {}) {
    const tipoVenda = normalizarTipoVendaItem(opcoes);
    const etiquetaBalanca = opcoes && opcoes.etiquetaBalanca && typeof opcoes.etiquetaBalanca === 'object'
        ? opcoes.etiquetaBalanca
        : null;
    const subtotalEtiquetaFixo = etiquetaBalanca && etiquetaBalanca.subtotalFixo != null
        ? Number(etiquetaBalanca.subtotalFixo)
        : null;

    if (tipoVendaEhUnidade(tipoVenda)) {
        quantidade = Math.max(0, Math.round(Number(quantidade || 0)));
        precoUnitario = Number(produto.preco_unidade ?? precoUnitario ?? 0);
    } else if (etiquetaBalanca) {
        // Etiqueta: 3 casas + preço cadastrado (sem promoção/atacado)
        quantidade = normalizarQuantidadeEtiquetaPdv(quantidade);
        precoUnitario = Number(precoUnitario || produto.preco_venda || 0);
        promocao = null;
    } else {
        quantidade = normalizarQuantidadePdv(quantidade, produto);
        precoUnitario = Number(precoUnitario || 0);
    }

    if (quantidade <= 0 || precoUnitario <= 0) {
        showNotification('Quantidade ou preço inválido.', 'warning');
        return;
    }

    const quantidadeEstoque = obterQuantidadeEstoqueParaVenda(produto, quantidade, tipoVenda);
    if (tipoVendaEhUnidade(tipoVenda) && quantidadeEstoque <= 0) {
        showNotification('Peso médio da unidade não configurado para este produto.', 'warning');
        return;
    }

    const precoCandidatoComposicao = promocao && !tipoVendaEhUnidade(tipoVenda) && !etiquetaBalanca
        ? Number(promocao.preco_promocional || precoUnitario)
        : precoUnitario;
    const candidatoComposicao = {
        id: produto.id,
        produto_id: produto.id,
        tipo_venda: tipoVenda,
        preco_unitario: precoCandidatoComposicao,
        tipo_preco: 'varejo',
        desconto_percentual: promocao && !tipoVendaEhUnidade(tipoVenda) && !etiquetaBalanca
            ? Number(promocao.desconto_percentual || 0)
            : 0,
        desconto_valor: 0,
        desconto_manual: 0,
        promocao_id: promocao?.id || null,
        desconto_atacado: 0,
        preco_manual: 0,
        etiqueta_balanca: etiquetaBalanca,
        subtotal_fixo: subtotalEtiquetaFixo
    };
    const modoComposicao = pdvObterModoComposicaoItens();
    let decisaoComposicao;
    if (typeof PDVItemCompositionService !== 'undefined'
        && typeof PDVItemCompositionService.decidirComposicao === 'function') {
        decisaoComposicao = PDVItemCompositionService.decidirComposicao(
            carrinho,
            candidatoComposicao,
            modoComposicao
        );
    } else {
        const existenteFallback = modoComposicao === 'SEPARAR'
            ? null
            : carrinho.find((item) =>
                Number(item.id) === Number(produto.id) && normalizarTipoVendaItem(item) === tipoVenda
            );
        decisaoComposicao = existenteFallback
            ? {
                acao: 'UNIFICAR',
                linhaExistente: existenteFallback,
                index: carrinho.indexOf(existenteFallback),
                linha_id: existenteFallback.linha_id || ('L' + Date.now())
            }
            : {
                acao: 'CRIAR',
                linhaExistente: null,
                index: -1,
                linha_id: 'L' + Date.now()
            };
    }
    const itemExistentePre = decisaoComposicao.acao === 'UNIFICAR' ? decisaoComposicao.linhaExistente : null;

    const qtdJaNoCarrinho = (typeof PDVItemCompositionService !== 'undefined'
        && typeof PDVItemCompositionService.somarQuantidadeProduto === 'function')
        ? PDVItemCompositionService.somarQuantidadeProduto(carrinho, produto.id, tipoVenda)
        : carrinho
            .filter((item) => Number(item.id) === Number(produto.id) && normalizarTipoVendaItem(item) === tipoVenda)
            .reduce((acc, item) => acc + Number(item.quantidade || 0), 0);
    const quantidadeTotalPrevistaBruta = Number(qtdJaNoCarrinho) + Number(quantidade);
    const quantidadeTotalPrevista = tipoVendaEhUnidade(tipoVenda)
        ? quantidadeTotalPrevistaBruta
        : (etiquetaBalanca
            ? normalizarQuantidadeEtiquetaPdv(quantidadeTotalPrevistaBruta)
            : Number(quantidadeTotalPrevistaBruta.toFixed(3)));
    const quantidadeEstoqueValidacao = obterQuantidadeEstoqueParaVenda(produto, quantidadeTotalPrevista, tipoVenda);

    const analiseTransferencia = pdvAnalisarTransferenciaEstoque(produto, quantidadeEstoqueValidacao, {
        modoFiscal: pdvModoFiscalAtivo()
    });
    if (analiseTransferencia.devePerguntar && opcoes.transferenciaResposta == null) {
        abrirModalTransferirEstoquePdv(function (sim) {
            adicionarItemNoCarrinho(produto, quantidade, precoUnitario, mensagemExtra, promocao, {
                ...opcoes,
                transferenciaResposta: sim === true,
                quantidadeTransferir: analiseTransferencia.quantidadeTransferir
            });
        });
        return;
    }

    if (pdvDeveInformarNcm(produto) && opcoes.ncmInformadoNoPdv !== true) {
        abrirModalNcmProdutoPdv(produto, function (ncmDigitado) {
            if (!ncmDigitado) {
                focarCampoCodigo({ limpar: true });
                return;
            }
            sincronizarNcmCadastroProdutoPdv(produto, ncmDigitado, function (ok, produtoAtualizado) {
                if (!ok) {
                    focarCampoCodigo({ limpar: true });
                    return;
                }
                adicionarItemNoCarrinho(
                    produtoAtualizado || Object.assign({}, produto, { ncm: ncmDigitado }),
                    quantidade,
                    precoUnitario,
                    mensagemExtra,
                    promocao,
                    { ...opcoes, ncmInformadoNoPdv: true }
                );
            });
        });
        return;
    }

    const recusouTransferencia = opcoes.transferenciaResposta === false;
    const pendingAtual = Number(itemExistentePre?.transferencia_nao_fiscal_para_fiscal || 0);
    const adicionalTransferencia = !recusouTransferencia
        && opcoes.transferenciaResposta === true
        && analiseTransferencia.podeTransferir
        ? Number(analiseTransferencia.quantidadeTransferir || 0)
        : 0;
    const quantidadeTransferirLinha = round3TransferenciaPdv(pendingAtual + adicionalTransferencia);

    const idxLinha = itemExistentePre ? carrinho.indexOf(itemExistentePre) : -1;
    const saldosBase = pdvSaldosComTransferenciasPendentes(
        produto,
        idxLinha >= 0 ? idxLinha : undefined
    );
    const produtoParaValidar = quantidadeTransferirLinha > 0
        ? {
            ...produto,
            saldo_fiscal: Number(saldosBase.saldo_fiscal || 0) + quantidadeTransferirLinha,
            saldo_nao_fiscal: Number(saldosBase.saldo_nao_fiscal || 0) - quantidadeTransferirLinha
        }
        : produto;

    const qtdEstoqueChecagem = quantidadeEstoqueValidacao;
    const validacaoEstoque = pdvValidarEstoqueVenda(produtoParaValidar, qtdEstoqueChecagem);
    if (validacaoEstoque.semSaldoTotal) {
        pdvNotificarEstoqueInsuficiente(produtoParaValidar, qtdEstoqueChecagem);
        return;
    }
    if (validacaoEstoque.confirmarSemEstoque && !validacaoEstoque.semSaldoTotal && opcoes.vendaSemEstoqueConfirmada !== true) {
        abrirModalVendaSemEstoquePdv(produto, validacaoEstoque, function (sim) {
            if (!sim) {
                focarCampoCodigo({ limpar: true });
                return;
            }
            adicionarItemNoCarrinho(produto, quantidade, precoUnitario, mensagemExtra, promocao, {
                ...opcoes,
                vendaSemEstoqueConfirmada: true
            });
        });
        return;
    }
    if (!pdvNotificarEstoqueInsuficiente(produtoParaValidar, qtdEstoqueChecagem)) {
        return;
    }

    const precoPromocional = promocao && !tipoVendaEhUnidade(tipoVenda) && !etiquetaBalanca
        ? Number(promocao.preco_promocional || precoUnitario)
        : precoUnitario;
    const percentualPromocao = promocao && !tipoVendaEhUnidade(tipoVenda) && !etiquetaBalanca
        ? Number(promocao.desconto_percentual || 0)
        : 0;

    // calcula preco final considerando promoção primeiro, depois atacado (se mais vantajoso)
    let precoFinal = precoPromocional;
    let descontoAtacadoItem = 0;
    let faixaAtacadoItem = null;

    const itemExistente = decisaoComposicao.acao === 'UNIFICAR' ? decisaoComposicao.linhaExistente : null;

    if (itemExistente) {
        if (typeof PDVItemCompositionService !== 'undefined'
            && typeof PDVItemCompositionService.garantirLinhaId === 'function') {
            PDVItemCompositionService.garantirLinhaId(itemExistente);
        } else if (!itemExistente.linha_id) {
            itemExistente.linha_id = decisaoComposicao.linha_id || ('L' + Date.now());
        }

        const novaQuantidadeBruta = Number(itemExistente.quantidade) + quantidade;
        const novaQuantidade = tipoVendaEhUnidade(tipoVenda)
            ? novaQuantidadeBruta
            : (etiquetaBalanca
                ? normalizarQuantidadeEtiquetaPdv(novaQuantidadeBruta)
                : Number(novaQuantidadeBruta.toFixed(3)));
        const novaQuantidadeEstoque = obterQuantidadeEstoqueParaVenda(
            produto,
            quantidadeTotalPrevista,
            tipoVenda
        );

        if (opcoes.vendaSemEstoqueConfirmada !== true) {
            const validacaoTotal = pdvValidarEstoqueVenda(produtoParaValidar, novaQuantidadeEstoque);
            if (validacaoTotal.confirmarSemEstoque) {
                abrirModalVendaSemEstoquePdv(produto, validacaoTotal, function (sim) {
                    if (!sim) {
                        focarCampoCodigo({ limpar: true });
                        return;
                    }
                    adicionarItemNoCarrinho(produto, quantidade, precoUnitario, mensagemExtra, promocao, {
                        ...opcoes,
                        vendaSemEstoqueConfirmada: true
                    });
                });
                return;
            }
        }
        if (!pdvNotificarEstoqueInsuficiente(produtoParaValidar, novaQuantidadeEstoque)) {
            return;
        }

        // reavaliar preço atacado com a nova quantidade total (nunca em etiqueta de balança)
            if (!etiquetaBalanca && !tipoVendaEhUnidade(tipoVenda) && Number(produto.venda_atacado || 0) === 1) {
                const atac = obterPrecoAtacado(produto, produto.id, novaQuantidade, precoFinal);
                precoFinal = atac.preco;
                descontoAtacadoItem = atac.descontoAtacado;
                faixaAtacadoItem = atac.faixaId;
                itemExistente.tipo_preco = atac.isAtacado ? 'atacado' : 'varejo';
                itemExistente.faixa_atacado_id = atac.isAtacado ? atac.faixaId : null;
            }

        const precoBase = tipoVendaEhUnidade(tipoVenda)
            ? Number(produto.preco_unidade || precoFinal)
            : Number(produto.preco_venda || precoFinal);
        if (motorPrecoAtacadoDisponivel()) {
            aplicarCalculoMotorItemPdv(itemExistente, {
                precoOriginal: precoBase,
                quantidade: novaQuantidade,
                precoUnitarioInformado: precoFinal
            });
        } else {
            itemExistente.preco_unitario = precoFinal;
            itemExistente.desconto_percentual = precoBase > 0 ? Number(((1 - precoFinal / precoBase) * 100).toFixed(2)) : 0;
            itemExistente.subtotal = Number((novaQuantidade * precoFinal).toFixed(2));
        }

        itemExistente.quantidade = novaQuantidade;
        itemExistente.promocao_id = promocao?.id || null;
        itemExistente.desconto_atacado = descontoAtacadoItem;
        itemExistente.tipo_venda = tipoVenda;
        itemExistente.transferencia_nao_fiscal_para_fiscal = quantidadeTransferirLinha;
        if (etiquetaBalanca) {
            itemExistente.etiqueta_balanca = etiquetaBalanca;
        }
        if (subtotalEtiquetaFixo != null && Number.isFinite(subtotalEtiquetaFixo)) {
            itemExistente.subtotal = Number((Number(itemExistente.subtotal || 0) + subtotalEtiquetaFixo).toFixed(2));
        }
    } else {
        // avaliar atacado para quantidade inicial (nunca em etiqueta de balança)
            if (!etiquetaBalanca && !tipoVendaEhUnidade(tipoVenda) && Number(produto.venda_atacado || 0) === 1) {
                const atac = obterPrecoAtacado(produto, produto.id, quantidade, precoFinal);
                precoFinal = atac.preco;
                descontoAtacadoItem = atac.descontoAtacado;
                faixaAtacadoItem = atac.faixaId;
            }

            const precoBase = tipoVendaEhUnidade(tipoVenda)
                ? Number(produto.preco_unidade || precoFinal)
                : Number(produto.preco_venda || precoFinal);

            const qtdCarrinho = tipoVendaEhUnidade(tipoVenda)
                ? quantidade
                : (etiquetaBalanca ? normalizarQuantidadeEtiquetaPdv(quantidade) : Number(quantidade.toFixed(3)));

            const novoItem = {
                linha_id: decisaoComposicao.linha_id
                    || (typeof PDVItemCompositionService !== 'undefined'
                        && typeof PDVItemCompositionService.gerarLinhaId === 'function'
                        ? PDVItemCompositionService.gerarLinhaId()
                        : ('L' + Date.now())),
                id: produto.id,
                nome: produto.nome,
                quantidade: qtdCarrinho,
                preco_unitario: precoFinal,
                preco_base: precoBase,
                desconto_percentual: 0,
                desconto_valor: 0,
                desconto_manual: 0,
                promocao_id: promocao?.id || null,
                desconto_atacado: descontoAtacadoItem,
                tipo_preco: (Number(produto.venda_atacado || 0) === 1 && descontoAtacadoItem > 0) ? 'atacado' : 'varejo',
                faixa_atacado_id: descontoAtacadoItem > 0 ? faixaAtacadoItem : null,
                subtotal: 0,
                item_fiscal: Number(produto.item_fiscal || 0),
                tipo_venda: tipoVenda,
                transferencia_nao_fiscal_para_fiscal: quantidadeTransferirLinha,
                ...(apresentacaoVendaSelecionada(opcoes) || {})
            };
            if (etiquetaBalanca) {
                novoItem.etiqueta_balanca = etiquetaBalanca;
            }
            if (subtotalEtiquetaFixo != null && Number.isFinite(subtotalEtiquetaFixo)) {
                novoItem.subtotal_fixo = subtotalEtiquetaFixo;
            }

            if (subtotalEtiquetaFixo != null && Number.isFinite(subtotalEtiquetaFixo)) {
                novoItem.subtotal = Number(subtotalEtiquetaFixo.toFixed(2));
            } else if (motorPrecoAtacadoDisponivel()) {
                aplicarCalculoMotorItemPdv(novoItem, {
                    precoOriginal: precoBase,
                    quantidade: qtdCarrinho,
                    precoUnitarioInformado: precoFinal
                });
            } else {
                novoItem.subtotal = Number((qtdCarrinho * precoFinal).toFixed(2));
            }

            carrinho.push(novoItem);
    }

    const idxDestaque = itemExistente
        ? carrinho.indexOf(itemExistente)
        : carrinho.length - 1;
    // Nova venda após entrega configurada → volta o texto padrão do botão
    if (window.PdvVendaEntrega && typeof PdvVendaEntrega.estaConfigurada === 'function'
        && PdvVendaEntrega.estaConfigurada()) {
        window.pdvEntregaConfigurada = false;
        if (typeof PdvVendaEntrega.definirTipoVendaUi === 'function') {
            PdvVendaEntrega.definirTipoVendaUi('BALCAO');
        }
    }
    destacarLinhaCarrinho(idxDestaque);
    atualizarCarrinho();
    const msgDesconto = percentualPromocao > 0 ? ` (Promoção -${percentualPromocao}%)` : '';
    showNotification(`${nomeExibicaoProdutoConsultaPdv(produto)} adicionado ao carrinho${msgDesconto}${mensagemExtra}.`, 'success');
    focarCampoCodigo({ limpar: true });
}

function abrirModalModoVendaProduto(produto, callback) {
    $('#modalModoVendaProduto').remove();

    const modalHtml = `
        <div class="modal fade" id="modalModoVendaProduto" tabindex="-1">
            <div class="modal-dialog modal-sm modal-dialog-centered">
                <div class="modal-content">
                    <div class="modal-header py-2">
                        <h6 class="modal-title">Como deseja vender?</h6>
                        <button type="button" class="btn-close" data-bs-dismiss="modal"></button>
                    </div>
                    <div class="modal-body">
                        <p class="mb-3 fw-bold">${escapeHtml(produto.nome ? nomeExibicaoProdutoConsultaPdv(produto) : 'Produto')}</p>
                        <div class="form-check mb-2">
                            <input class="form-check-input" type="radio" name="modoVendaProduto" id="modoVendaPeso" value="PESO" checked>
                            <label class="form-check-label" for="modoVendaPeso">Peso</label>
                        </div>
                        <div class="form-check">
                            <input class="form-check-input" type="radio" name="modoVendaProduto" id="modoVendaUnidade" value="UNIDADE">
                            <label class="form-check-label" for="modoVendaUnidade">Unidade</label>
                        </div>
                    </div>
                    <div class="modal-footer py-2">
                        <button type="button" class="btn btn-secondary" data-bs-dismiss="modal">Cancelar</button>
                        <button type="button" class="btn btn-primary" id="btnConfirmarModoVendaProduto">Continuar</button>
                    </div>
                </div>
            </div>
        </div>
    `;

    $('body').append(modalHtml);

    const modalEl = document.getElementById('modalModoVendaProduto');
    const modal = new bootstrap.Modal(modalEl);
    let continuando = false;
    modal.show();

    const confirmar = () => {
        const modo = $('input[name="modoVendaProduto"]:checked').val() || TIPO_VENDA_PESO;
        continuando = true;
        modal.hide();
        callback(modo);
    };

    $('#btnConfirmarModoVendaProduto').off('click').on('click', confirmar);
    modalEl.addEventListener('hidden.bs.modal', function onHidden() {
        modalEl.removeEventListener('hidden.bs.modal', onHidden);
        $('#modalModoVendaProduto').remove();
        // Ao continuar, o próximo modal (quantidade) assume o foco
        if (!continuando) {
            focarCampoCodigo({ limpar: true });
        }
    }, { once: true });
}

function pdvSepararItensAtivo() {
    return pdvObterModoComposicaoItens() === 'SEPARAR';
}

function continuarAdicionarProdutoPdv(produto, promocao, tipoVenda = TIPO_VENDA_PESO) {
    if (tipoVendaEhUnidade(tipoVenda)) {
        const qtdTeste = obterQuantidadeEstoqueParaVenda(produto, 1, TIPO_VENDA_UNIDADE);
        const qtdMin = qtdTeste > 0 ? qtdTeste : 0.001;
        if (produtoControlaEstoquePdv(produto) && !pdvNotificarEstoqueInsuficiente(produto, qtdMin)) {
            return;
        }

        if (pdvSepararItensAtivo()) {
            adicionarItemNoCarrinho(
                produto,
                1,
                Number(produto.preco_unidade || 0),
                ' - 1 un.',
                null,
                { tipo_venda: TIPO_VENDA_UNIDADE }
            );
            return;
        }

        abrirModalQuantidadeProduto(produto, function (quantidade) {
            adicionarItemNoCarrinho(
                produto,
                quantidade,
                Number(produto.preco_unidade || 0),
                ` - ${quantidade} un.`,
                null,
                { tipo_venda: TIPO_VENDA_UNIDADE }
            );
        }, { tipo_venda: TIPO_VENDA_UNIDADE });
        return;
    }

    if (permiteQuantidadeDecimal(produto)) {
        const unidade = String(produto.unidade || 'UN').toUpperCase();
        abrirModalQuantidadeProduto(produto, function (qtd) {
            const extra = unidadeEhKg(produto)
                ? ` - Peso: ${formatarQuantidadePdv(qtd, produto)} KG`
                : ` - Qtd: ${formatarQuantidadePdv(qtd, produto)} ${unidade}`;
            adicionarItemNoCarrinho(
                produto,
                qtd,
                Number(produto.preco_venda || 0),
                extra,
                promocao,
                { tipo_venda: TIPO_VENDA_PESO }
            );
        });
        return;
    }

    if (pdvSepararItensAtivo()) {
        adicionarItemNoCarrinho(
            produto,
            1,
            Number(produto.preco_venda || 0),
            '',
            promocao,
            { tipo_venda: TIPO_VENDA_PESO }
        );
        return;
    }

    abrirModalQuantidadeProduto(produto, function (quantidade) {
        adicionarItemNoCarrinho(
            produto,
            quantidade,
            Number(produto.preco_venda || 0),
            '',
            promocao,
            { tipo_venda: TIPO_VENDA_PESO }
        );
    });
}

function iniciarFluxoAdicionarProdutoPdv(produto, promocao) {
    if (produtoPermiteEscolhaVendaUnidade(produto)) {
        abrirModalModoVendaProduto(produto, function (tipoVenda) {
            continuarAdicionarProdutoPdv(produto, promocao, tipoVenda);
        });
        return;
    }

    continuarAdicionarProdutoPdv(produto, promocao, TIPO_VENDA_PESO);
}

function adicionarProdutoPorCodigo(codigo) {
    if (!codigo || !codigo.trim()) return;
    try { pdvLimparUiOperacionalTravada('antes-codigo'); } catch (_) { /* ignore */ }

    // DEBUG 01 — rastreamento PLU (temporário)
    console.log('[PDV] Código recebido:', String(codigo).trim());

    if (!Array.isArray(produtosDisponiveis) || produtosDisponiveis.length === 0) {
        console.log('[PDV DEBUG] INTERRUPÇÃO: produtosDisponiveis vazio — não chama MIP nem legado');
        showNotification('Nenhum produto disponível para venda.', 'warning');
        return;
    }

    const codigoDigitado = String(codigo).trim();

    // Sprint 09 — MIP primeiro; legado só como fallback
    console.log('[PDV] Chamando ProdutoIdentidadeService (via /produtos/identificar)');
    adicionarProdutoPorCodigoViaMip(codigoDigitado);
}

/**
 * Caminho legado — cache local (fallback Sprint 09).
 * RC1: etiquetas de balança NUNCA passam pelo parser legado.
 */
function adicionarProdutoPorCodigoLegado(codigoDigitado) {
    // RC1 — etiquetas só pelo Motor de Equipamentos
    if (codigoEhBalanca(codigoDigitado)) {
        showNotification('Nenhuma balança configurada para o PDV.', 'warning');
        return;
    }

    const produtoEncontrado = encontrarProdutoPorCodigoExato(codigoDigitado);

    if (!produtoEncontrado || !pdvProdutoPermitidoNoModoAtual(produtoEncontrado)) {
        showNotification(`Produto não encontrado: ${codigoDigitado}`, 'danger');
        return;
    }

    Promise.resolve(garantirProdutoNoCatalogoPdv(produtoEncontrado)).then(function (hidratado) {
        const produto = hidratado || produtoEncontrado;
        const validacaoMinima = pdvPodeIniciarInclusaoProduto(produto);
        if (!validacaoMinima.sucesso) {
            showNotification(validacaoMinima.mensagem, 'danger');
            return;
        }

        buscarPromocaoAtivaProduto(produto.id).then(promocao => {
            iniciarFluxoAdicionarProdutoPdv(produto, promocao);
        });
    });
}

/**
 * Porta oficial MIP + Motor Equipamentos (RC1).
 * Etiqueta: Motor → layout ativo? → Parser → MIP(PLU) → carrinho
 * Sem layout ativo: mensagem amigável e encerra (sem parser legado).
 */
async function adicionarProdutoPorCodigoViaMip(codigoDigitado) {
    let resultado = null;
    let parseMotor = null;
    let codigoParaMip = String(codigoDigitado || '').trim();
    const ehEtiqueta = codigoEhBalanca(codigoParaMip);
    const t0Total = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    let consultas = 0;
    let tempoMotorMs = 0;
    let tempoParserMs = 0;
    let tempoMipMs = 0;

    const nowMs = () => ((typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now());

    try {
        const mgv6 = parseMGV6ScaleEan13Pdv(codigoParaMip);
        if (mgv6 && mgv6.ok === false) {
            showNotification('Etiqueta MGV6 inválida (dígito verificador).', 'warning');
            return;
        }
        if (mgv6 && mgv6.ok === true) {
            parseMotor = montarParseMotorMGV6(mgv6);
            codigoParaMip = String(mgv6.plu);
            consultas += 1;
            const t0Mip = nowMs();
            resultado = await identificarProdutoViaMip(codigoParaMip, { aposMotorEquipamentos: true });
            tempoMipMs = Number((nowMs() - t0Mip).toFixed(3));
        } else if (ehEtiqueta) {
            consultas += 1;
            const t0Motor = nowMs();
            parseMotor = await interpretarEtiquetaViaMotorEquipamentos(codigoParaMip);
            const metricas = parseMotor.metricas || {};
            tempoMotorMs = Number(metricas.tempoMotorMs != null ? metricas.tempoMotorMs : (nowMs() - t0Motor));
            tempoParserMs = Number(metricas.tempoParserMs || 0);

            if (parseMotor.semLayoutAtivo) {
                pdvAuditoriaEquipamentos('sem_layout_ativo', {
                    codigo: codigoParaMip,
                    resultado: 'BLOQUEADO',
                    mensagem: parseMotor.mensagem,
                    tempoMotorMs,
                    tempoParserMs: 0,
                    tempoMipMs: 0,
                    tempoTotalMs: Number((nowMs() - t0Total).toFixed(3)),
                    quantidadeConsultas: consultas,
                    layoutUtilizado: null,
                    pluExtraido: null
                });
                showNotification('Nenhuma balança configurada para o PDV.', 'warning');
                return;
            }

            // PLU "0" / "00" / "0000" são válidos — não usar truthiness frouxa
            const pluMotor = parseMotor.resultado && parseMotor.resultado.plu;
            const pluRawMotor = parseMotor.resultado && parseMotor.resultado.pluRaw;
            const pluOk = pluMotor === 0
                || (pluMotor != null && String(pluMotor).replace(/\D/g, '').length > 0)
                || (pluRawMotor != null && String(pluRawMotor).replace(/\D/g, '').length > 0);
            if (!parseMotor.sucesso || !parseMotor.resultado || !pluOk) {
                pdvAuditoriaEquipamentos('parser_falhou', {
                    codigo: codigoParaMip,
                    resultado: 'FALHA_PARSER',
                    mensagem: parseMotor.mensagem || null,
                    tempoMotorMs,
                    tempoParserMs,
                    tempoMipMs: 0,
                    tempoTotalMs: Number((nowMs() - t0Total).toFixed(3)),
                    quantidadeConsultas: consultas,
                    layoutUtilizado: parseMotor.layout && parseMotor.layout.preset_id
                        ? parseMotor.layout.preset_id
                        : null,
                    pluExtraido: null
                });
                showNotification(
                    parseMotor.mensagem || 'Não foi possível interpretar a etiqueta no Motor de Equipamentos.',
                    'warning'
                );
                return;
            }

            // Preferir pluRaw (com zeros) para achar cadastro 00 / 0000
            codigoParaMip = String(
                (pluRawMotor != null && String(pluRawMotor).trim() !== '')
                    ? pluRawMotor
                    : pluMotor
            );
            consultas += 1;
            const t0Mip = nowMs();
            resultado = await identificarProdutoViaMip(codigoParaMip, { aposMotorEquipamentos: true });
            tempoMipMs = Number((nowMs() - t0Mip).toFixed(3));
        } else {
            consultas += 1;
            const t0Mip = nowMs();
            resultado = await identificarProdutoViaMip(codigoParaMip);
            tempoMipMs = Number((nowMs() - t0Mip).toFixed(3));
        }
    } catch (err) {
        pdvAuditoriaEquipamentos('erro_fluxo', {
            codigo: String(codigoDigitado || ''),
            resultado: 'ERRO',
            mensagem: err && err.message ? err.message : String(err),
            tempoMotorMs,
            tempoParserMs,
            tempoMipMs,
            tempoTotalMs: Number((nowMs() - t0Total).toFixed(3)),
            quantidadeConsultas: consultas,
            layoutUtilizado: parseMotor && parseMotor.layout ? parseMotor.layout.preset_id : null,
            pluExtraido: parseMotor && parseMotor.resultado ? parseMotor.resultado.plu : null
        });
        if (ehEtiqueta) {
            showNotification(
                (err && err.message) || 'Falha ao processar etiqueta no Motor de Equipamentos.',
                'danger'
            );
            return;
        }
        adicionarProdutoPorCodigoLegado(codigoDigitado);
        return;
    }

    const layoutId = (parseMotor && parseMotor.layout && parseMotor.layout.preset_id)
        || (parseMotor && parseMotor.resultado && parseMotor.resultado.layoutId)
        || null;
    const pluExtraido = parseMotor && parseMotor.resultado ? parseMotor.resultado.plu : null;
    const pluRawExtraido = parseMotor && parseMotor.resultado ? parseMotor.resultado.pluRaw : null;

    /** Fallback local quando MIP off/não acha — etiqueta já interpretada pelo Motor */
    const resolverEtiquetaNoCacheLocal = () => {
        if (!ehEtiqueta || !parseMotor || !parseMotor.resultado) return null;
        return encontrarProdutoPorPluBalanca(parseMotor.resultado.plu, parseMotor.resultado.pluRaw);
    };

    if (resultado && resultado.habilitado === false) {
        if (ehEtiqueta) {
            const local = resolverEtiquetaNoCacheLocal();
            if (local && local.id) {
                resultado = {
                    encontrado: true,
                    habilitado: false,
                    produtoId: local.id,
                    produto: local,
                    fallbackLegado: true,
                    strategy: 'CACHE_PLU_PDV'
                };
                pdvAuditoriaEquipamentos('fallback_plu_local_mip_off', {
                    codigo: String(codigoDigitado || ''),
                    resultado: 'OK_CACHE',
                    produtoId: local.id,
                    pluExtraido,
                    pluRaw: pluRawExtraido,
                    tempoMotorMs,
                    tempoParserMs,
                    tempoMipMs,
                    tempoTotalMs: Number((nowMs() - t0Total).toFixed(3)),
                    quantidadeConsultas: consultas,
                    layoutUtilizado: layoutId
                });
            } else {
                showNotification(`Produto não encontrado: PLU ${codigoParaMip}`, 'danger');
                pdvAuditoriaEquipamentos('mip_desabilitado', {
                    codigo: String(codigoDigitado || ''),
                    resultado: 'MIP_OFF',
                    tempoMotorMs, tempoParserMs, tempoMipMs,
                    tempoTotalMs: Number((nowMs() - t0Total).toFixed(3)),
                    quantidadeConsultas: consultas,
                    layoutUtilizado: layoutId,
                    pluExtraido
                });
                return;
            }
        } else {
            adicionarProdutoPorCodigoLegado(codigoDigitado);
            return;
        }
    }

    if (!resultado || !resultado.encontrado) {
        pdvAuditoriaEquipamentos('produto_nao_encontrado', {
            codigo: String(codigoDigitado || ''),
            resultado: 'NAO_ENCONTRADO',
            tempoMotorMs, tempoParserMs, tempoMipMs,
            tempoTotalMs: Number((nowMs() - t0Total).toFixed(3)),
            quantidadeConsultas: consultas,
            layoutUtilizado: layoutId,
            pluExtraido
        });
        if (ehEtiqueta) {
            const local = resolverEtiquetaNoCacheLocal();
            if (local && local.id) {
                resultado = {
                    encontrado: true,
                    produtoId: local.id,
                    produto: local,
                    fallbackLegado: true,
                    strategy: 'CACHE_PLU_PDV'
                };
                pdvAuditoriaEquipamentos('fallback_plu_local', {
                    codigo: String(codigoDigitado || ''),
                    resultado: 'OK_CACHE',
                    produtoId: local.id,
                    pluExtraido,
                    pluRaw: pluRawExtraido
                });
            } else {
                showNotification(`Produto não encontrado: PLU ${codigoParaMip}`, 'danger');
                return;
            }
        } else {
            adicionarProdutoPorCodigoLegado(codigoDigitado);
            return;
        }
    }

    const noCache = encontrarProdutoPorIdPdv(resultado.produtoId);
    const produto = noCache
        || (resultado.produto && resultado.produto.id
            ? encontrarProdutoPorIdPdv(resultado.produto.id)
            : null)
        || resultado.produto;

    if (!produto || !produto.id) {
        if (ehEtiqueta) {
            const local = resolverEtiquetaNoCacheLocal();
            if (local && local.id) {
                // usa local abaixo
                Object.assign(resultado, { produtoId: local.id, produto: local });
            } else {
                showNotification(`Produto não encontrado: PLU ${codigoParaMip}`, 'danger');
                return;
            }
        } else {
            adicionarProdutoPorCodigoLegado(codigoDigitado);
            return;
        }
    }

    const produtoFinal = (produto && produto.id)
        ? produto
        : (resultado.produto && resultado.produto.id ? resultado.produto : null);

    if (!produtoFinal || !produtoFinal.id) {
        if (ehEtiqueta) {
            showNotification(`Produto não encontrado: PLU ${codigoParaMip}`, 'danger');
            return;
        }
        adicionarProdutoPorCodigoLegado(codigoDigitado);
        return;
    }

    if (!pdvProdutoPermitidoNoModoAtual(produtoFinal)) {
        showNotification(
            ehEtiqueta
                ? `Produto não encontrado: PLU ${codigoParaMip}`
                : `Produto não encontrado: ${codigoDigitado}`,
            'danger'
        );
        return;
    }

    const produtoCarrinho = (await garantirProdutoNoCatalogoPdv(produtoFinal)) || produtoFinal;

    const veioDoMotor = Boolean(parseMotor && parseMotor.resultado);

    if (veioDoMotor) {
        if (!unidadeEhKg(produtoCarrinho)) {
            showNotification(`O produto ${produtoCarrinho.nome} não está cadastrado como KG.`, 'warning');
            return;
        }

        const calc = calcularItemEtiquetaBalancaPdv(produtoCarrinho, parseMotor.resultado || {});
        if (!calc.ok) {
            showNotification(calc.mensagem, 'danger');
            return;
        }

        pdvAuditoriaEquipamentos('carrinho_etiqueta', {
            codigo: String(codigoDigitado || ''),
            resultado: 'OK',
            produtoId: produtoCarrinho.id,
            produtoNome: produtoCarrinho.nome,
            tipoPayload: calc.tipoPayload,
            quantidade: calc.quantidade,
            valorTotal: calc.subtotal,
            precoUnitario: calc.precoUnitario,
            tempoMotorMs,
            tempoParserMs,
            tempoMipMs,
            tempoTotalMs: Number((nowMs() - t0Total).toFixed(3)),
            quantidadeConsultas: consultas,
            layoutUtilizado: layoutId,
            pluExtraido
        });

        // Sem promoção/atacado: total da etiqueta (VALOR) ou peso × preço (PESO)
        const validacaoEtiqueta = pdvPodeIniciarInclusaoProduto(produtoCarrinho);
        if (!validacaoEtiqueta.sucesso) {
            showNotification(validacaoEtiqueta.mensagem, 'danger');
            return;
        }

        adicionarItemNoCarrinho(
            produtoCarrinho,
            calc.quantidade,
            calc.precoUnitario,
            calc.mensagemExtra,
            null,
            {
                etiquetaBalanca: {
                    tipoPayload: calc.tipoPayload,
                    subtotalFixo: calc.tipoPayload === 'VALOR' ? calc.subtotal : null
                }
            }
        );
        return;
    }

    const validacaoMinima = pdvPodeIniciarInclusaoProduto(produtoCarrinho);
    if (!validacaoMinima.sucesso) {
        showNotification(validacaoMinima.mensagem, 'danger');
        return;
    }

    pdvAuditoriaEquipamentos('carrinho_normal', {
        codigo: String(codigoDigitado || ''),
        resultado: 'OK',
        produtoId: produtoCarrinho.id,
        tempoMipMs,
        tempoTotalMs: Number((nowMs() - t0Total).toFixed(3)),
        quantidadeConsultas: consultas,
        layoutUtilizado: null,
        pluExtraido: null
    });

    buscarPromocaoAtivaProduto(produtoCarrinho.id).then(function(promocao) {
        iniciarFluxoAdicionarProdutoPdv(produtoCarrinho, promocao);
    });
}

function atualizarQuantidade(index, quantidade, opcoes = {}) {
    const item = carrinho[index];

    if (!item) return;

    const produto = produtosDisponiveis.find(p => Number(p.id) === Number(item.id));
    if (!produto) {
        showNotification('Produto do carrinho não encontrado no cadastro.', 'danger');
        return;
    }

    const vendaUnidade = itemVendaPorUnidade(item);
    const novaQuantidade = vendaUnidade
        ? Math.max(0, Math.round(Number(parseQuantidadePdv(quantidade) || 0)))
        : normalizarQuantidadePdv(parseQuantidadePdv(quantidade), produto);

    if (Number.isNaN(novaQuantidade) || novaQuantidade <= 0) {
        removerItemCarrinho(index);
        return;
    }

    const quantidadeEstoque = vendaUnidade
        ? obterQuantidadeEstoqueParaVenda(produto, novaQuantidade, 'unidade')
        : novaQuantidade;

    if (vendaUnidade && quantidadeEstoque <= 0) {
        showNotification('Peso médio da unidade não configurado para este produto.', 'warning');
        atualizarCarrinho();
        return;
    }

    const validacaoEstoque = pdvValidarEstoqueVenda(produto, quantidadeEstoque);
    if (validacaoEstoque.semSaldoTotal) {
        pdvNotificarEstoqueInsuficiente(produto, quantidadeEstoque);
        atualizarCarrinho();
        return;
    }
    if (validacaoEstoque.confirmarSemEstoque && !validacaoEstoque.semSaldoTotal && opcoes.vendaSemEstoqueConfirmada !== true) {
        abrirModalVendaSemEstoquePdv(produto, validacaoEstoque, function (sim) {
            if (!sim) {
                atualizarCarrinho();
                focarCampoCodigo({ limpar: true });
                return;
            }
            atualizarQuantidade(index, quantidade, { vendaSemEstoqueConfirmada: true });
        });
        return;
    }

    if (!pdvNotificarEstoqueInsuficiente(produto, quantidadeEstoque)) {
        atualizarCarrinho();
        return;
    }

    // reavaliar preço atacado quando a quantidade mudar
    let precoAplicado = Number(item.preco_unitario || 0);
    let descontoAtacadoItem = Number(item.desconto_atacado || 0);
    if (!vendaUnidade && !item.etiqueta_balanca && Number(produto.venda_atacado || 0) === 1) {
        const atac = obterPrecoAtacado(produto, produto.id, novaQuantidade, precoAplicado);
        precoAplicado = atac.preco;
        descontoAtacadoItem = atac.descontoAtacado;
        item.tipo_preco = atac.isAtacado ? 'atacado' : 'varejo';
        item.faixa_atacado_id = atac.isAtacado ? atac.faixaId : null;
    }

    item.quantidade = novaQuantidade;
    item.desconto_atacado = Number((descontoAtacadoItem || 0).toFixed(2));
    const precoBase = obterPrecoBaseItemPdv(item, produto);

    if (motorPrecoAtacadoDisponivel()) {
        aplicarCalculoMotorItemPdv(item, {
            precoOriginal: precoBase,
            quantidade: novaQuantidade,
            precoUnitarioInformado: precoAplicado
        });
    } else {
        item.preco_unitario = precoAplicado;
        item.desconto_percentual = precoBase > 0 ? Number(((1 - precoAplicado / precoBase) * 100).toFixed(2)) : 0;
        item.desconto_valor = Number(((precoBase * novaQuantidade * Number(item.desconto_percentual || 0)) / 100).toFixed(2));
        item.subtotal = Number((item.preco_unitario * novaQuantidade).toFixed(2));
    }
    animarTotalLinhaCarrinho(index);
    atualizarCarrinho();
    focarCampoCodigo({ limpar: true });
}

function atualizarPercentual(index, percentual) {
    const item = carrinho[index];
    if (!item) return;

    const produto = produtosDisponiveis.find(p => Number(p.id) === Number(item.id));
    const precoBase = obterPrecoBaseItemPdv(item, produto);
    if (precoBase <= 0) return;

    if (motorPrecoAtacadoDisponivel()) {
        aplicarCalculoMotorItemPdv(item, {
            precoOriginal: precoBase,
            quantidade: item.quantidade,
            percentualDesconto: Number(percentual || 0)
        });
    } else {
        const pct = Number(percentual || 0);
        const qtd = Number(item.quantidade || 0);
        const bruto = Number((precoBase * qtd).toFixed(2));
        const valorDesc = Number(((bruto * pct) / 100).toFixed(2));
        const precoAplicado = Number((precoBase * (1 - pct / 100)).toFixed(2));
        item.desconto_percentual = Number(pct.toFixed(2));
        item.desconto_valor = valorDesc;
        item.preco_unitario = precoAplicado > 0 ? precoAplicado : 0.01;
        item.preco_base = precoBase;
        item.subtotal = Number((item.preco_unitario * qtd).toFixed(2));
    }

    animarTotalLinhaCarrinho(index);
    atualizarCarrinho();
    focarCampoCodigo({ limpar: true });
}

function atualizarDescontoValor(index, valorDesconto) {
    const item = carrinho[index];
    if (!item) return;

    const produto = produtosDisponiveis.find(p => Number(p.id) === Number(item.id));
    const precoBase = obterPrecoBaseItemPdv(item, produto);
    if (precoBase <= 0) return;

    const qtd = Number(item.quantidade || 0);
    const bruto = precoBase * qtd;
    const desc = Math.min(Math.max(0, Number(valorDesconto || 0)), bruto);

    if (motorPrecoAtacadoDisponivel() && typeof MotorPrecoAtacado.calcularLinhaDescontoValor === 'function') {
        const calc = MotorPrecoAtacado.calcularLinhaDescontoValor({
            precoOriginal: precoBase,
            quantidade: qtd,
            valorDesconto: desc
        });
        item.preco_base = precoBase;
        item.preco_unitario = calc.precoUnitarioInterno;
        item.desconto_percentual = calc.percentualDesconto;
        item.desconto_valor = Number(MotorPrecoAtacado.arredondarMoeda(calc.valorDesconto || 0));
        item.subtotal = calc.totalInterno;
        item.subtotal_exibicao = calc.total;
    } else {
        const pct = bruto > 0 ? Number(((desc / bruto) * 100).toFixed(4)) : 0;
        const totalLiq = Number((bruto - desc).toFixed(2));
        item.preco_base = precoBase;
        item.desconto_percentual = pct;
        item.desconto_valor = Number(desc.toFixed(2));
        item.preco_unitario = qtd > 0 ? Number((totalLiq / qtd).toFixed(6)) : precoBase;
        item.subtotal = totalLiq;
    }

    item.desconto_manual = desc > 0 ? 1 : 0;
    animarTotalLinhaCarrinho(index);
    atualizarCarrinho();
    focarCampoCodigo({ limpar: true });
}

function aplicarDescontoPercentualComAuth(index, percentual, $input, valorAnterior) {
    const pct = Math.max(0, Math.min(100, Number(percentual || 0)));
    if (pct <= 0) {
        const item = carrinho[index];
        if (item) item.desconto_manual = 0;
        atualizarPercentual(index, 0);
        return;
    }
    garantirAutorizacaoDesconto(
        () => {
            const item = carrinho[index];
            if (item) item.desconto_manual = 1;
            atualizarPercentual(index, pct);
        },
        () => {
            if ($input && $input.length) $input.val(Number(valorAnterior || 0).toFixed(2));
            showNotification('Desconto não autorizado.', 'warning');
        }
    );
}

function abrirModalPrecoUnitarioPdv(index) {
    const item = carrinho[index];
    if (!item || !pdvPermitirEditarPrecoUnitario()) return;

    const modalEl = document.getElementById('modalPrecoUnitarioPdv');
    if (!modalEl) {
        console.error('[PDV] modalPrecoUnitarioPdv ausente do DOM — recarregue o PDV.');
        if (typeof showNotification === 'function') {
            showNotification('Modal de preço unitário indisponível. Recarregue o PDV.', 'danger');
        }
        return;
    }

    const contexto = String(item.tipo_preco || 'varejo').toLowerCase();
    const podeAtualizarCadastro = pdvUsuarioPodeAtualizarCadastroProduto()
        && ['varejo', 'atacado'].includes(contexto);

    $('#modalPrecoUnitarioPdvNome').text(item.nome || 'Produto');
    $('#modalPrecoUnitarioPdvAtual').val(precoUnitarioExibicaoItemPdv(item));
    $('#modalPrecoUnitarioPdvNovo').val(precoUnitarioExibicaoItemPdv(item));
    $('#modalPrecoUnitarioPdvCheckbox')
        .prop('checked', false)
        .prop('disabled', !podeAtualizarCadastro);
    $('#modalPrecoUnitarioPdvAjuda').text(
        podeAtualizarCadastro
            ? 'Com a opção marcada, o preço é gravado agora no cadastro do produto.'
            : 'Você pode alterar o preço desta venda, mas não possui permissão para atualizar o cadastro.'
    );
    $('#modalPrecoUnitarioPdv')
        .off('shown.bs.modal.pdvPreco')
        .on('shown.bs.modal.pdvPreco', function focarNovoPreco() {
            const inputNovo = document.getElementById('modalPrecoUnitarioPdvNovo');
            if (!inputNovo) return;
            inputNovo.focus();
            try { inputNovo.select(); } catch (_) { /* ignore */ }
        })
        .data('item-index', index)
        .modal('show');
}

function confirmarModalPrecoUnitarioPdv() {
    const modal = $('#modalPrecoUnitarioPdv');
    if (!modal.hasClass('show')) return;
    const index = Number(modal.data('item-index'));
    const valor = parseValorMonetarioPdv($('#modalPrecoUnitarioPdvNovo').val());
    if (!Number.isFinite(valor) || valor <= 0) {
        showNotification('Informe um preço unitário maior que zero.', 'warning');
        $('#modalPrecoUnitarioPdvNovo').trigger('focus');
        return;
    }
    const atualizarCadastro = $('#modalPrecoUnitarioPdvCheckbox').prop('checked') === true
        && !$('#modalPrecoUnitarioPdvCheckbox').prop('disabled');
    if (!atualizarCadastro) {
        atualizarPrecoUnitario(index, valor, false);
        modal.modal('hide');
        return;
    }
    if (modal.data('gravando-cadastro') === true) return;

    const item = carrinho[index];
    if (!item) return;
    modal.data('gravando-cadastro', true);
    $.ajax({
        url: `${API_URL}/vendas/preco-cadastro`,
        method: 'POST',
        contentType: 'application/json',
        headers: { Authorization: 'Bearer ' + (localStorage.getItem('token') || '') },
        data: JSON.stringify({
            produto_id: Number(item.id),
            preco_unitario: valor,
            quantidade: Number(item.quantidade || 0),
            tipo_preco: item.tipo_preco || 'varejo',
            tipo_venda: item.tipo_venda || '',
            faixa_atacado_id: item.faixa_atacado_id || null
        })
    }).done(function () {
        atualizarPrecoUnitario(index, valor, false);
        refletirPrecosAtualizadosNoCatalogoPdv([{
            atualizar_preco_cadastro: true,
            produto_id: Number(item.id),
            preco_unitario: valor,
            tipo_preco: item.tipo_preco || 'varejo',
            tipo_venda: item.tipo_venda || ''
        }]);
        showNotification('Preço atualizado no cadastro do produto.', 'success');
        modal.modal('hide');
    }).fail(function (xhr) {
        const mensagem = xhr?.responseJSON?.error || 'Não foi possível atualizar o cadastro do produto.';
        showNotification(mensagem, 'danger');
    }).always(function () {
        modal.data('gravando-cadastro', false);
    });
}

function atualizarPrecoUnitario(index, valor, atualizarCadastro = false) {
    const item = carrinho[index];
    if (!item) return;

    const produto = produtosDisponiveis.find(p => Number(p.id) === Number(item.id));
    const precoUnitario = typeof parseValorMonetarioPdv === 'function'
        ? parseValorMonetarioPdv(valor)
        : Number(valor || 0);
    if (precoUnitario <= 0) return;

    // O preço informado é o preço praticado nesta linha; o cadastro é opcional.
    if (pdvPermitirEditarPrecoUnitario()) {
        const precoReferencia = obterPrecoBaseItemPdv(item, produto);
        item.atualizar_preco_cadastro = atualizarCadastro === true;
        item.preco_unitario = Number(precoUnitario.toFixed(2));
        item.preco_base = item.preco_unitario;
        item.desconto_percentual = 0;
        item.desconto_valor = 0;
        item.desconto_manual = 0;
        item.desconto_atacado = item.tipo_preco === 'atacado'
            ? Number(Math.max(0, (precoReferencia - item.preco_unitario) * Number(item.quantidade || 0)).toFixed(2))
            : 0;
        item.subtotal = Number((item.preco_unitario * Number(item.quantidade || 0)).toFixed(2));
        // Sempre alinhar exibição — senão o total (e o F10) pode continuar no valor antigo.
        item.subtotal_exibicao = item.subtotal;
        animarTotalLinhaCarrinho(index);
        atualizarCarrinho();
        focarCampoCodigo({ limpar: true });
        return;
    }

    const precoBase = obterPrecoBaseItemPdv(item, produto);
    if (precoBase <= 0) return;

    if (motorPrecoAtacadoDisponivel()) {
        aplicarCalculoMotorItemPdv(item, {
            precoOriginal: precoBase,
            quantidade: item.quantidade,
            precoUnitarioInformado: precoUnitario
        });
    } else {
        const percentual = Number(((1 - precoUnitario / precoBase) * 100).toFixed(2));
        item.desconto_percentual = percentual;
        item.preco_unitario = precoUnitario;
        item.preco_base = precoBase;
        item.subtotal = Number((precoUnitario * Number(item.quantidade || 0)).toFixed(2));
    }

    animarTotalLinhaCarrinho(index);
    atualizarCarrinho();
    focarCampoCodigo({ limpar: true });
}

function removerItemCarrinho(index) {
    const item = carrinho[index];
    if (!item) return;

    const finish = () => {
        carrinho.splice(index, 1);
        atualizarCarrinho();
        showNotification(`${nomeExibicaoProdutoConsultaPdv(item)} removido do carrinho.`, 'info');
        focarCampoCodigo({ limpar: true });
    };

    const $tr = $(`#tabelaItensVendaPdv tr[data-item-index="${index}"]`);
    if ($tr.length && !(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches)) {
        $tr.addClass('pdv-item-removido');
        setTimeout(finish, 200);
        return;
    }
    finish();
}

function limparCarrinho() {
    if (carrinho.length === 0) {
        resetarContextoNovaVendaPdv();
        if (window.PdvVendaEntrega && typeof PdvVendaEntrega.limparEstadoEntregaUi === 'function') {
            PdvVendaEntrega.limparEstadoEntregaUi();
        }
        focarCampoCodigo({ limpar: true });
        return;
    }
    if (!window.confirm('Tem certeza que deseja limpar todo o carrinho?')) return;

    const vendaAguardando = Number(window.__pdvVendaAguardandoTefId || 0);
    carrinho = [];
    formaPagamentoSelecionada = null;
    vendaPrazoInfo = null;
    clienteSelecionado = null;
    resetarContextoNovaVendaPdv();
    if (vendaAguardando > 0 && typeof cancelarVendaAguardandoTefPdv === 'function') {
        cancelarVendaAguardandoTefPdv(vendaAguardando).catch(() => {});
    }
    if (window.TefIdempotencia && typeof window.TefIdempotencia.marcarNovaVenda === 'function') {
        window.TefIdempotencia.marcarNovaVenda();
    }
    $('#descontoPdv').val(0);
    $('#formaPagamentoPdv').val('');
    $('#pdvClienteBox').hide();
    $('#pdvDinheiroBox').hide();
    limparCamposPrazo();
    if (window.PdvVendaEntrega && typeof PdvVendaEntrega.limparEstadoEntregaUi === 'function') {
        PdvVendaEntrega.limparEstadoEntregaUi();
    }
    atualizarCarrinho();
    focarCampoCodigo({ limpar: true });
    limparVendaAbertaPersistidaPdv();
    showNotification('Carrinho limpo com sucesso.', 'info');
}

function atualizarCarrinho() {
    sincronizarCarrinhoGlobalPdv();
    const tbody = $('#tabelaItensVendaPdv');
    if (tbody.length) {
        const el = tbody[0];
        const Focus = window.UIFocusManager;
        const html = renderCarrinhoItens();
        const aplicar = () => { tbody.html(html); };

        // Remonta o carrinho, mas se o usuário estiver no meio da edição,
        // restaura o foco no campo equivalente (sem reaplicar valor antigo).
        if (Focus && typeof Focus.withPreservedFocus === 'function') {
            Focus.withPreservedFocus(el, aplicar, { restoreValue: false });
        } else {
            aplicar();
        }

        tbody.off('click', '.item-remover').on('click', '.item-remover', function() {
            const index = $(this).data('index');
            removerItemCarrinho(index);
        });

        tbody.off('click', '.pdv-produto-miniatura').on('click', '.pdv-produto-miniatura', function(ev) {
            ev.preventDefault();
            ev.stopPropagation();
            if (typeof ev.stopImmediatePropagation === 'function') {
                ev.stopImmediatePropagation();
            }
            const src = this.getAttribute('data-imagem-src') || this.getAttribute('src');
            const alt = this.getAttribute('alt') || 'Foto do produto';
            abrirFotoProdutoPdv(src, alt);
            return false;
        });

        tbody.off('change').on('change', '.quantidade-item', function() {
            const index = $(this).data('index');
            const item = carrinho[index];
            const produto = item ? produtosDisponiveis.find(p => Number(p.id) === Number(item.id)) : null;
            let novaQtd = parseQuantidadePdv($(this).val());
            if (isNaN(novaQtd) || novaQtd <= 0) {
                removerItemCarrinho(index);
            } else {
                atualizarQuantidade(index, novaQtd);
            }
        });

        tbody.on('change', '.percentual-item', function() {
            const index = $(this).data('index');
            const $input = $(this);
            const valorAnterior = Number(carrinho[index]?.desconto_percentual || 0);
            let percentual = parseFloat($input.val());
            if (isNaN(percentual) || percentual < 0) {
                atualizarCarrinho();
                return;
            }
            aplicarDescontoPercentualComAuth(index, percentual, $input, valorAnterior);
        });

        tbody.on('change', '.desconto-valor-item', function() {
            const index = $(this).data('index');
            const $input = $(this);
            const valorAnterior = obterDescontoValorItemPdv(carrinho[index]);
            let valor = parseFloat($input.val());
            if (isNaN(valor) || valor < 0) {
                atualizarCarrinho();
                return;
            }
            valor = Math.round(valor * 100) / 100;
            if (valor <= 0) {
                atualizarDescontoValor(index, 0);
                return;
            }
            garantirAutorizacaoDesconto(
                () => atualizarDescontoValor(index, valor),
                () => {
                    $input.val(Number(valorAnterior || 0).toFixed(2));
                    showNotification('Desconto não autorizado.', 'warning');
                }
            );
        });

        tbody.off('click.pdvPreco', '.valor-item').on('click.pdvPreco', '.valor-item', function() {
            const index = $(this).data('index');
            abrirModalPrecoUnitarioPdv(index);
        });

        tbody.off('keydown.pdvPreco', '.valor-item').on('keydown.pdvPreco', '.valor-item', function(evento) {
            if (evento.key !== 'Enter' && evento.key !== ' ') return;
            evento.preventDefault();
            abrirModalPrecoUnitarioPdv($(this).data('index'));
        });

        $('#modalPrecoUnitarioPdvConfirmar').off('click.pdvPreco').on('click.pdvPreco', function() {
            confirmarModalPrecoUnitarioPdv();
        });

        $('#modalPrecoUnitarioPdv').off('keydown.pdvPreco').on('keydown.pdvPreco', function(evento) {
            if (evento.key !== 'Enter' && evento.which !== 13) return;
            if (evento.target && evento.target.id === 'modalPrecoUnitarioPdvCancelar') return;
            evento.preventDefault();
            evento.stopPropagation();
            confirmarModalPrecoUnitarioPdv();
        });

        $('#modalPrecoUnitarioPdvCancelar').off('click.pdvPreco').on('click.pdvPreco', function() {
            $('#modalPrecoUnitarioPdv').modal('hide');
        });
    }

    calcularTotal();

    const total = calcularTotalValor();
    // Só habilita finalizar se caixa aberto E houver itens no carrinho
    $('#btnFinalizarVendaPdv').prop('disabled', !caixaAberto || carrinho.length === 0 || total <= 0);
    $('#btnCancelarVendaPdv').prop('disabled', carrinho.length === 0);
    if (window.PdvVendaEntrega && typeof PdvVendaEntrega.atualizarBotaoEntrega === 'function') {
        PdvVendaEntrega.atualizarBotaoEntrega();
    }
    persistirVendaAbertaPdv();
}

function centavosPdv(valor) {
    if (typeof CdsPoliticaMonetaria !== 'undefined' && typeof CdsPoliticaMonetaria.toCents === 'function') {
        return CdsPoliticaMonetaria.toCents(Number(valor || 0));
    }
    return Math.round((Number(valor || 0) + Number.EPSILON) * 100);
}

/** Valor da linha em R$ (2 casas): o mesmo exibido na linha e enviado como subtotal do item. */
function valorLinhaCarrinhoPdv(item) {
    const qtd = Number(item && item.quantidade || 0);
    const preco = Number(item && item.preco_unitario || 0);
    const descontoValor = Number(item && item.desconto_valor || 0);
    const descontoPct = Number(item && item.desconto_percentual || 0);
    const calculado = Math.max(0, Math.round((qtd * preco - descontoValor) * 100) / 100);
    const bruto = item && item.subtotal_exibicao != null && item.subtotal_exibicao !== ''
        ? Number(item.subtotal_exibicao)
        : (item && item.subtotal != null && item.subtotal !== '' ? Number(item.subtotal) : null);
    const explicito = Number.isFinite(bruto) ? bruto : null;
    if (explicito == null || (explicito === 0 && calculado > 0 && descontoValor === 0 && descontoPct === 0)) {
        return calculado;
    }
    if (motorPrecoAtacadoDisponivel() && item.subtotal_exibicao != null && item.subtotal_exibicao !== '') {
        return Number(item.subtotal_exibicao);
    }
    return explicito;
}

/**
 * Preço interno (6 casas) que reproduz o valor da linha. Etiqueta de valor mantém o
 * preço/kg impresso em preco_unitario; o interno passa a ser valor ÷ quantidade.
 */
function precoInternoCoerenteLinhaPdv(item, quantidade, valorLinha) {
    const interno = Number(item.preco_unitario || 0);
    const qtd = Number(quantidade || 0);
    if (!(qtd > 0)) return interno;
    const reproduzido = MotorPrecoAtacado.arredondarMoeda(MotorPrecoAtacado.arredondarInterno(interno * qtd));
    if (centavosPdv(reproduzido) === centavosPdv(valorLinha)) return interno;
    return MotorPrecoAtacado.arredondarInterno(valorLinha / qtd);
}

function calcularSubtotal() {
    const centavos = carrinho.reduce((acc, item) => acc + centavosPdv(valorLinhaCarrinhoPdv(item)), 0);
    return centavos / 100;
}

function calcularTotalValor() {
    const subtotal = calcularSubtotal();
    const desconto = parseFloat($('#descontoPdv').val()) || 0;
    const acrescimo = parseFloat($('#acrescimoPdv').val()) || 0;
    return Math.max(0, subtotal - desconto + acrescimo);
}

function obterTotalVendaPDV() {
    return Math.round(calcularTotalValor() * 100) / 100;
}

function calcularTotal() {
    const subtotal = calcularSubtotal();
    const total = calcularTotalValor();
    $('#subtotalPdv').text(formatCurrency(subtotal));
    // exibe desconto atacado (informativo)
    const descontoAtacadoTotal = carrinho.reduce((acc, it) => acc + (Number(it.desconto_atacado || 0)), 0);
    $('#descontoAtacadoPdv').text(formatCurrency(descontoAtacadoTotal));
    // exibe quantidade de itens
    const quantidadeItens = carrinho.reduce((acc, it) => acc + Number(it.quantidade || 0), 0);
    $('#itensPdv').text(quantidadeItens);
    $('#totalPdv').text(formatCurrency(total));

    calcularTrocoPDV();
}

function abrirModalPagamento(onConfirm) {
    if (carrinho.length === 0) {
        showNotification('Adicione itens ao carrinho antes de finalizar a venda.', 'warning');
        return;
    }

    const total = calcularTotalValor();
    if (total <= 0) {
        showNotification('O total da venda deve ser maior que zero.', 'warning');
        return;
    }

    const modalHtml = `
        <div class="modal fade" id="pagamentoModal" tabindex="-1" aria-hidden="true">
            <div class="modal-dialog">
                <div class="modal-content">
                    <div class="modal-header">
                        <h5 class="modal-title">Forma de Pagamento</h5>
                        <button type="button" class="btn-close" data-bs-dismiss="modal"></button>
                    </div>
                    <div class="modal-body">
                        <h4 class="text-center mb-3">Total: ${formatCurrency(total)}</h4>

                        <div class="payment-methods mb-3 d-flex flex-wrap gap-2">
                            <button type="button" class="payment-method-btn btn btn-outline-primary" data-pagamento="dinheiro">Dinheiro</button>
                            <button type="button" class="payment-method-btn btn btn-outline-primary" data-pagamento="cartao_credito">Cartão Crédito</button>
                            <button type="button" class="payment-method-btn btn btn-outline-primary" data-pagamento="cartao_debito">Cartão Débito</button>
                            <button type="button" class="payment-method-btn btn btn-outline-primary" data-pagamento="pix">PIX</button>
                            <button type="button" class="payment-method-btn btn btn-outline-primary" data-pagamento="prazo">A Prazo</button>
                        </div>

                        <div id="troco-area" style="display:none;" class="mt-4 p-3 bg-light rounded">
                            <div class="mb-3">
                                <label for="valor-recebido" class="form-label fw-bold">Valor Recebido:</label>
                                <input type="number" step="0.01" class="form-control form-control-lg text-end" id="valor-recebido" placeholder="0,00" autofocus>
                            </div>
                            <div class="mt-3 p-2 bg-white rounded border-2 border-success">
                                <div class="d-flex justify-content-between align-items-center">
                                    <span class="fw-bold">Total:</span>
                                    <span style="font-size:1.2rem;">${formatCurrency(total)}</span>
                                </div>
                                <div class="d-flex justify-content-between align-items-center mt-2">
                                    <span class="fw-bold text-success">Troco:</span>
                                    <span id="troco" style="font-size:1.5rem; color:#198754; font-weight:bold;">R$ 0,00</span>
                                </div>
                            </div>
                            <small class="text-muted d-block mt-2">💡 Dica: Digite o valor e pressione <kbd>Enter</kbd> para confirmar</small>
                        </div>

                        <div id="prazo-area" style="display:none;" class="mt-3 position-relative">
                            <div class="mb-2">
                                <label for="cliente-prazo-busca">Cliente *</label>
                                <input type="text" class="form-control" id="cliente-prazo-busca" placeholder="Digite o nome do cliente">
                                <input type="hidden" id="cliente-prazo-id">
                                <div id="cliente-prazo-sugestoes" class="list-group position-absolute w-100" style="z-index: 9999; display:none;"></div>
                            </div>
                            <div class="mb-2">
                                <label for="parcelas-prazo">Quantidade de Parcelas *</label>
                                <input type="number" min="1" max="24" class="form-control" id="parcelas-prazo" value="1">
                            </div>
                            <div class="mb-2">
                                <label for="primeiro-vencimento-prazo">Primeiro Vencimento *</label>
                                <input type="date" class="form-control" id="primeiro-vencimento-prazo">
                            </div>
                        </div>
                    </div>
                    <div class="modal-footer">
                        <button type="button" class="btn btn-secondary" data-bs-dismiss="modal">Cancelar</button>
                        <button type="button" class="btn btn-primary" id="confirmar-pagamento">Confirmar Pagamento</button>
                    </div>
                </div>
            </div>
        </div>
    `;

    $('#modal-container').html(modalHtml);

    const modalEl = document.getElementById('pagamentoModal');
    const modal = new bootstrap.Modal(modalEl);
    modal.show();

    formaPagamentoSelecionada = null;
    vendaPrazoInfo = null;

    $('.payment-method-btn').off('click').on('click', function() {
        selecionarPagamento($(this).data('pagamento'));
    });

    $('#confirmar-pagamento').off('click').on('click', function() {
        confirmarPagamento(modalEl, onConfirm);
    });

    $('#valor-recebido').off('input').on('input', calcularTroco);

    const formaPagamentoAtual = $('#formaPagamentoPdv').val();
    if (formaPagamentoAtual === 'dinheiro') {
        setTimeout(() => selecionarPagamento('dinheiro'), 0);
    }
}

function selecionarPagamento(tipo) {
    formaPagamentoSelecionada = tipo;

    $('.payment-method-btn').removeClass('active btn-primary').addClass('btn-outline-primary');
    $(`.payment-method-btn[data-pagamento="${tipo}"]`).removeClass('btn-outline-primary').addClass('active btn-primary');

    if (tipo === 'dinheiro') {
        $('#troco-area').show();
        $('#prazo-area').hide();
        $('#valor-recebido').val('');
        calcularTroco();
        // Foco automático no campo de valor recebido após pequeno delay
        setTimeout(() => {
            const valorInput = $('#valor-recebido');
            if (valorInput.length) {
                valorInput.trigger('focus');
                valorInput.off('keypress').on('keypress', function(e) {
                    if (e.which === 13) { // Enter
                        e.preventDefault();
                        document.getElementById('confirmar-pagamento').click();
                    }
                });
            }
        }, 100);
    } else if (tipo === 'prazo') {
        $('#troco-area').hide();
        $('#prazo-area').show();

        const hoje = new Date();
        const primeiroVencimento = new Date(hoje.getFullYear(), hoje.getMonth() + 1, hoje.getDate());
        $('#primeiro-vencimento-prazo').val(primeiroVencimento.toISOString().split('T')[0]);

        $('#cliente-prazo-busca').off('input').on('input', function() {
            const termo = normalizarTexto($(this).val()).trim();
            if (termo.length < 2) {
                $('#cliente-prazo-sugestoes').empty().hide();
                $('#cliente-prazo-id').val('');
                return;
            }

            $.ajax({
                url: `${API_URL}/clientes`,
                method: 'GET',
                success: function(clientes) {
                    const filtrados = (clientes || []).filter(c =>
                        normalizarTexto(c.nome).includes(termo) ||
                        String(c.cpf_cnpj || '').replace(/\D/g, '').includes(termo.replace(/\D/g, ''))
                    );

                    if (filtrados.length === 0) {
                        $('#cliente-prazo-sugestoes').html('<div class="list-group-item">Nenhum cliente encontrado</div>').show();
                        return;
                    }

                    $('#cliente-prazo-sugestoes').html(
                        filtrados.map(c => `
                            <button type="button" class="list-group-item list-group-item-action" data-id="${c.id}" data-nome="${escapeHtml(c.nome || '')}">
                                ${escapeHtml(c.nome || '')}${c.cpf_cnpj ? ' - ' + formatarCpfCnpj(c.cpf_cnpj) : ''}
                            </button>
                        `).join('')
                    ).show();
                },
                error: function() {
                    $('#cliente-prazo-sugestoes').empty().hide();
                }
            });
        });

        $(document).off('click.sugestaoCliente').on('click.sugestaoCliente', '#cliente-prazo-sugestoes button', function() {
            $('#cliente-prazo-id').val($(this).data('id'));
            $('#cliente-prazo-busca').val($(this).data('nome'));
            $('#cliente-prazo-sugestoes').empty().hide();
        });
    } else {
        $('#troco-area').hide();
        $('#prazo-area').hide();
    }
}

function calcularTroco() {
    const total = calcularTotalValor();
    const recebido = parseFloat($('#valor-recebido').val()) || 0;
    const troco = Math.max(0, recebido - total);
    $('#troco').text(formatCurrency(troco));
}

function confirmarPagamento(modalEl, onConfirm) {
    if (!formaPagamentoSelecionada) {
        showNotification('Selecione uma forma de pagamento.', 'warning');
        return;
    }

    if (formaPagamentoSelecionada === 'dinheiro') {
        const recebido = parseFloat($('#valor-recebido').val()) || 0;
        const total = calcularTotalValor();
        if (recebido < total) {
            showNotification('Valor recebido insuficiente.', 'danger');
            return;
        }
    }

    if (formaPagamentoSelecionada === 'prazo') {
        const clienteId = parseInt($('#cliente-prazo-id').val(), 10);
        const parcelas = parseInt($('#parcelas-prazo').val(), 10) || 1;
        const primeiroVencimento = $('#primeiro-vencimento-prazo').val();

        if (!clienteId) {
            showNotification('Selecione o cliente da venda a prazo.', 'danger');
            return;
        }
        if (parcelas < 1) {
            showNotification('Quantidade de parcelas inválida.', 'danger');
            return;
        }
        if (!primeiroVencimento) {
            showNotification('Informe o primeiro vencimento.', 'danger');
            return;
        }

        vendaPrazoInfo = {
            cliente_id: clienteId,
            parcelas,
            primeiro_vencimento: primeiroVencimento,
            cliente_nome: $('#cliente-prazo-busca').val().trim()
        };
    } else {
        vendaPrazoInfo = null;
    }

    const instancia = bootstrap.Modal.getInstance(modalEl);
    if (document.activeElement) {
        document.activeElement.blur();
    }
    if (instancia) instancia.hide();

    if (typeof onConfirm === 'function') {
        onConfirm();
    } else {
        executarFinalizacaoVenda();
    }
}

function abrirModalDecisaoFiscal(skipPagamento = false) {
    if (vendaEmProcessamento) {
        showNotification('A venda já está sendo processada.', 'warning');
        return;
    }

    // Verificar se caixa está aberto
    if (!caixaAberto) {
        showNotification('🔴 Caixa fechado. Abra o caixa antes de vender.', 'danger');
        return;
    }

    if (!Array.isArray(carrinho) || carrinho.length === 0) {
        showNotification('Adicione itens ao carrinho antes de finalizar.', 'warning');
        return;
    }

    const formaPagamento = $('#formaPagamentoPdv').val();

    if (!formaPagamento) {
        showNotification('Selecione uma forma de pagamento.', 'warning');
        return;
    }

    const desconto = parseFloat($('#descontoPdv').val()) || 0;
    const subtotal = calcularSubtotal();
    const total = Math.round((Math.max(0, subtotal - desconto)) * 100) / 100;

    if (total <= 0) {
        showNotification('O total final da venda é inválido.', 'warning');
        return;
    }

    if (formaPagamento === 'dinheiro') {
        const recebido = parseFloat($('#valorRecebidoPDV').val()) || 0;

        if (recebido <= 0) {
            showNotification('Informe o valor recebido em dinheiro.', 'warning');
            $('#valorRecebidoPDV').trigger('focus');
            return;
        }

        if (recebido < total) {
            showNotification('O valor recebido é menor que o total da venda.', 'danger');
            $('#valorRecebidoPDV').trigger('focus');
            return;
        }
    }

    if (formaPagamento === 'prazo') {
        const clienteIdPrazo = clienteSelecionado?.id || Number($('#clientePrazoId').val()) || null;
        if (!clienteIdPrazo) {
            showNotification('Para venda a prazo, selecione um cliente.', 'warning');
            $('#clienteBuscaPrazo').trigger('focus');
            return;
        }
        const parcelas = Number($('#parcelasPrazo').val()) || 1;
        if (parcelas < 1) {
            showNotification('A quantidade de parcelas deve ser no mínimo 1.', 'warning');
            $('#parcelasPrazo').trigger('focus');
            return;
        }
        const dataVenc = $('#dataVencimentoPrazo').val();
        if (!dataVenc) {
            showNotification('Informe a data do primeiro vencimento.', 'warning');
            $('#dataVencimentoPrazo').trigger('focus');
            return;
        }
    }

    const clienteId = clienteSelecionado?.id || vendaPrazoInfo?.cliente_id || Number($('#clientePrazoId').val()) || null;

    formaPagamentoSelecionadaPDV = formaPagamentoSelecionadaPDV || formaPagamento;
    prosseguirFinalizacaoConformeModoFiscal(formaPagamento);
}

/**
 * F12 ativo → venda fiscal (CPF/NFC-e). F12 desativado → venda não fiscal direta.
 * Sem modal de escolha manual.
 */
function prosseguirFinalizacaoConformeModoFiscal(formaPagamentoOverride) {
    const forma = formaPagamentoOverride || formaPagamentoSelecionadaPDV;

    if (typeof implantacaoPermiteFiscal === 'function' && !implantacaoPermiteFiscal()) {
        pdvEmitirFiscalNaVenda = false;
        executarFinalizacaoVenda(false, null, forma);
        return;
    }

    if (pdvModoFiscalAtivo()) {
        pdvEmitirFiscalNaVenda = true;
        mostrarModalCpfCnpjNota();
        return;
    }

    pdvEmitirFiscalNaVenda = false;
    executarFinalizacaoVenda(false, null, forma);
}

function mostrarModalDecisaoFiscal() {
    prosseguirFinalizacaoConformeModoFiscal();
}

window.prosseguirFinalizacaoConformeModoFiscal = prosseguirFinalizacaoConformeModoFiscal;
window.mostrarModalDecisaoFiscal = mostrarModalDecisaoFiscal;
window.renderizarQrPixTefNoElemento = renderizarQrPixTefNoElemento;

function limparCpfCnpj(valor) {
    return String(valor || '').replace(/\D/g, '');
}

function validarCpfCnpjNota(valor) {
    const doc = limparCpfCnpj(valor);

    if (!doc) return true;

    return doc.length === 11 || doc.length === 14;
}

/**
 * DESTAXA-CPF-04 — CPF único do consumidor (PinPad ou Teclado → vendas.cpf_cnpj_nota).
 * Alias PinPad (__pdvCpfPinpadIdentificacao) mantido por compatibilidade CPF-02.
 */
function calcularDigitoVerificadorCpfPdv(base, pesos) {
    let soma = 0;
    for (let i = 0; i < pesos.length; i += 1) {
        soma += Number(base.charAt(i)) * pesos[i];
    }
    const resto = (soma * 10) % 11;
    return resto === 10 ? 0 : resto;
}

function validarCpfComDigitosVerificadoresPdv(valor) {
    const cpf = limparCpfCnpj(valor);
    if (cpf.length !== 11) return false;
    if (/^(\d)\1{10}$/.test(cpf)) return false;
    const d1 = calcularDigitoVerificadorCpfPdv(cpf.slice(0, 9), [10, 9, 8, 7, 6, 5, 4, 3, 2]);
    const d2 = calcularDigitoVerificadorCpfPdv(cpf.slice(0, 9) + String(d1), [11, 10, 9, 8, 7, 6, 5, 4, 3, 2]);
    return cpf === cpf.slice(0, 9) + String(d1) + String(d2);
}

function limparCpfConsumidorVendaPdv() {
    window.__pdvCpfConsumidorVenda = null;
    window.__pdvCpfPinpadIdentificacao = null;
    const el = document.getElementById('pdvCpfConsumidorBox') || document.getElementById('pdvCpfPinpadBox');
    if (el) el.style.display = 'none';
    const txt = document.getElementById('pdvCpfConsumidorTexto') || document.getElementById('pdvCpfPinpadTexto');
    if (txt) txt.textContent = '';
    try { persistirVendaAbertaPdv(); } catch (_) { /* ignore */ }
}

function limparCpfPinpadVendaPdv() {
    limparCpfConsumidorVendaPdv();
}

function obterCpfConsumidorVendaPdv() {
    const digitos = limparCpfCnpj(
        window.__pdvCpfConsumidorVenda || window.__pdvCpfPinpadIdentificacao
    );
    return digitos.length === 11 && validarCpfComDigitosVerificadoresPdv(digitos) ? digitos : null;
}

function obterCpfPinpadVendaPdv() {
    return obterCpfConsumidorVendaPdv();
}

function atualizarBadgeCpfConsumidorPdv(digitos) {
    let box = document.getElementById('pdvCpfConsumidorBox') || document.getElementById('pdvCpfPinpadBox');
    if (!box) {
        // Visível no painel direito (antes de FINALIZAR) — não ancorar em #pdvClienteBox (display:none).
        const ancora = document.getElementById('btnFinalizarVendaPdv')
            || document.querySelector('.total-pdv')
            || document.querySelector('aside')
            || document.body;
        box = document.createElement('div');
        box.id = 'pdvCpfConsumidorBox';
        box.className = 'linha-resumo mt-2 mb-2 px-2 py-2 border rounded bg-light';
        box.setAttribute('role', 'status');
        box.innerHTML = '<span class="me-1">CPF na nota:</span>'
            + '<strong id="pdvCpfConsumidorTexto" class="me-2"></strong>'
            + '<button type="button" class="btn btn-link btn-sm p-0 ms-1" id="btnEditarCpfConsumidorPdv">Alterar</button> '
            + '<button type="button" class="btn btn-link btn-sm p-0 text-danger" id="btnRemoverCpfConsumidorPdv">Remover</button>';
        if (ancora && ancora.parentNode && ancora.id === 'btnFinalizarVendaPdv') {
            ancora.parentNode.insertBefore(box, ancora);
        } else if (ancora && ancora.parentNode && ancora.classList.contains('total-pdv')) {
            ancora.parentNode.insertBefore(box, ancora.nextSibling);
        } else if (ancora) {
            ancora.appendChild(box);
        }
    }
    box.style.display = '';
    const txt = document.getElementById('pdvCpfConsumidorTexto') || document.getElementById('pdvCpfPinpadTexto');
    if (txt) {
        txt.textContent = digitos.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4');
    }
    const btnEdit = document.getElementById('btnEditarCpfConsumidorPdv');
    const btnRem = document.getElementById('btnRemoverCpfConsumidorPdv');
    if (btnEdit) {
        btnEdit.onclick = () => { void solicitarCpfConsumidorManualPdv({ forcar: true }); };
    }
    if (btnRem) {
        btnRem.onclick = () => {
            limparCpfConsumidorVendaPdv();
            showNotification('CPF removido da venda.', 'info');
        };
    }
}

function associarCpfConsumidorVendaPdv(cpf) {
    const digitos = limparCpfCnpj(cpf);
    if (!validarCpfComDigitosVerificadoresPdv(digitos)) return false;
    window.__pdvCpfConsumidorVenda = digitos;
    window.__pdvCpfPinpadIdentificacao = digitos;
    atualizarBadgeCpfConsumidorPdv(digitos);
    try { persistirVendaAbertaPdv(); } catch (_) { /* ignore */ }
    return true;
}

function associarCpfPinpadVendaPdv(cpf) {
    return associarCpfConsumidorVendaPdv(cpf);
}

async function carregarConfigCpfConsumidorPdv() {
    if (window.__pdvCpfConsumidorConfigCache
        && (Date.now() - Number(window.__pdvCpfConsumidorConfigCache.ts || 0)) < 30000) {
        return window.__pdvCpfConsumidorConfigCache.data;
    }
    try {
        const response = await fetch(`${API_URL}/configuracoes/pdv_solicitar_cpf_consumidor`, {
            headers: { Authorization: `Bearer ${localStorage.getItem('token') || ''}` }
        });
        const data = await response.json().catch(() => ({}));
        const cfg = {
            solicitar: data && data.solicitar === true,
            modalidade: data && data.modalidade === 'TECLADO' ? 'TECLADO' : 'PINPAD'
        };
        window.__pdvCpfConsumidorConfigCache = { ts: Date.now(), data: cfg };
        return cfg;
    } catch (_) {
        return { solicitar: false, modalidade: 'PINPAD' };
    }
}

function mostrarModalColetaCpfTecladoPdv(fecharOferta) {
    if (document.getElementById('cpfTecladoModal')) return;
    $('#modal-container').append(`
        <div class="modal fade" id="cpfTecladoModal" tabindex="-1" aria-hidden="true">
            <div class="modal-dialog modal-sm modal-dialog-centered">
                <div class="modal-content border-0 shadow">
                    <div class="modal-header bg-secondary text-white">
                        <h5 class="modal-title mb-0">CPF do consumidor</h5>
                        <button type="button" class="btn-close btn-close-white" data-bs-dismiss="modal"></button>
                    </div>
                    <div class="modal-body">
                        <label class="form-label">Digite o CPF</label>
                        <input type="text" id="cpfTecladoInput" class="form-control" maxlength="14" autocomplete="off">
                        <small class="text-muted d-block mt-2">11 dígitos com validação. Pode dispensar.</small>
                        <div class="d-grid gap-2 mt-3">
                            <button type="button" class="btn btn-primary" id="btnCpfTecladoConfirmar">Confirmar</button>
                            <button type="button" class="btn btn-outline-secondary" id="btnCpfTecladoDispensar">Dispensar</button>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    `);
    const modalEl = document.getElementById('cpfTecladoModal');
    const modal = new bootstrap.Modal(modalEl);
    modal.show();
    const fechar = () => {
        modal.hide();
        setTimeout(() => { try { modalEl.remove(); } catch (_) { /* ignore */ } }, 300);
        if (typeof fecharOferta === 'function') fecharOferta();
    };
    $('#cpfTecladoInput').trigger('focus');
    $('#btnCpfTecladoDispensar').off('click').on('click', () => {
        limparCpfConsumidorVendaPdv();
        fechar();
        focarCampoCodigo({ limpar: true });
    });
    $('#btnCpfTecladoConfirmar').off('click').on('click', () => {
        const raw = $('#cpfTecladoInput').val();
        if (!validarCpfComDigitosVerificadoresPdv(raw)) {
            showNotification('CPF inválido. Informe 11 dígitos válidos.', 'warning');
            $('#cpfTecladoInput').trigger('focus');
            return;
        }
        associarCpfConsumidorVendaPdv(raw);
        showNotification('CPF informado.', 'success');
        fechar();
        focarCampoCodigo({ limpar: true });
    });
}

/**
 * DESTAXA-CPF-07 — acionamento manual (F5 / Alterar).
 * Usa a modalidade da config do proprietário, sem confirmação intermediária.
 */
async function solicitarCpfConsumidorManualPdv(opcoes = {}) {
    if (pdvModalRecebimentoOuTefAberto && pdvModalRecebimentoOuTefAberto()) return;
    if (!opcoes.forcar && document.querySelector('.modal.show')) return;

    window.__pdvCpfConsumidorConfigCache = null;
    const cfg = await carregarConfigCpfConsumidorPdv();
    if (!cfg || cfg.solicitar !== true) {
        showNotification('Identificação de CPF do consumidor está desabilitada.', 'info');
        return;
    }
    if (cfg.modalidade === 'TECLADO') {
        mostrarModalColetaCpfTecladoPdv();
        return;
    }
    await coletarCpfPinpadComConfirmacaoPdv();
}

function formatarCpfExibicaoPdv(digitos) {
    const d = String(digitos || '').replace(/\D/g, '');
    if (d.length !== 11) return d;
    return d.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4');
}

/**
 * Fecha modal Bootstrap sem remover o DOM no meio da animação
 * (evita classList null em _hideModal / _isAnimated).
 */
function fecharModalBootstrapSeguroPdv(modalEl, instancia) {
    return new Promise((resolve) => {
        let concluido = false;
        const finalizar = () => {
            if (concluido) return;
            concluido = true;
            try {
                const inst = instancia || (window.bootstrap && bootstrap.Modal.getInstance(modalEl));
                if (inst) {
                    try { inst.dispose(); } catch (_) { /* ignore */ }
                }
            } catch (_) { /* ignore */ }
            try { if (modalEl && modalEl.parentNode) modalEl.remove(); } catch (_) { /* ignore */ }
            try {
                if (!document.querySelector('.modal.show')) {
                    document.querySelectorAll('.modal-backdrop').forEach((b) => {
                        try { b.remove(); } catch (_) { /* ignore */ }
                    });
                    document.body.classList.remove('modal-open');
                    document.body.style.removeProperty('padding-right');
                    document.body.style.removeProperty('overflow');
                }
            } catch (_) { /* ignore */ }
            resolve();
        };

        if (!modalEl) {
            finalizar();
            return;
        }

        const aindaVisivel = modalEl.classList.contains('show')
            || modalEl.classList.contains('showing');
        if (!aindaVisivel) {
            finalizar();
            return;
        }

        modalEl.addEventListener('hidden.bs.modal', finalizar, { once: true });
        try {
            const inst = instancia || (window.bootstrap && bootstrap.Modal.getInstance(modalEl));
            if (inst) inst.hide();
            else finalizar();
        } catch (_) {
            finalizar();
        }
        setTimeout(finalizar, 600);
    });
}

/**
 * Coleta PinPad (CPF-02) e só associa após CONFIRMAR no computador.
 * Não inventa confirmação na DLL/PinPad.
 */
async function coletarCpfPinpadComConfirmacaoPdv() {
    // Limpa leftovers de tentativa anterior (evita early-return e race Bootstrap).
    const leftoverAguardando = document.getElementById('cpfPinpadAguardandoModal');
    const leftoverConfirm = document.getElementById('cpfPinpadConfirmacaoModal');
    if (leftoverAguardando) {
        await fecharModalBootstrapSeguroPdv(
            leftoverAguardando,
            window.bootstrap && bootstrap.Modal.getInstance(leftoverAguardando)
        );
    }
    if (leftoverConfirm) {
        await fecharModalBootstrapSeguroPdv(
            leftoverConfirm,
            window.bootstrap && bootstrap.Modal.getInstance(leftoverConfirm)
        );
    }

    $('#modal-container').append(`
        <div class="modal fade" id="cpfPinpadAguardandoModal" tabindex="-1" aria-hidden="true"
             data-bs-backdrop="static" data-bs-keyboard="false">
            <div class="modal-dialog modal-sm modal-dialog-centered">
                <div class="modal-content border-0 shadow">
                    <div class="modal-body text-center py-4">
                        <div class="spinner-border text-primary mb-3" role="status"></div>
                        <p class="mb-0">Aguardando CPF no PinPad…</p>
                        <small class="text-muted">Operação CPF · sem cobrança</small>
                    </div>
                </div>
            </div>
        </div>
    `);
    const aguardandoEl = document.getElementById('cpfPinpadAguardandoModal');
    const aguardando = new bootstrap.Modal(aguardandoEl);
    aguardando.show();

    try {
        const response = await fetch(`${API_URL}/tef/cpf/coletar-pinpad`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${localStorage.getItem('token') || ''}`
            },
            body: JSON.stringify({ origem: 'pdv_f5_operador' })
        });
        const data = await response.json().catch(() => ({}));
        await fecharModalBootstrapSeguroPdv(aguardandoEl, aguardando);

        if (data && data.sucesso === true && data.cpf) {
            const digitos = limparCpfCnpj(data.cpf);
            if (!validarCpfComDigitosVerificadoresPdv(digitos)) {
                showNotification('CPF retornado pelo PinPad é inválido.', 'warning');
                focarCampoCodigo({ limpar: true });
                return;
            }
            // Não associa antes da confirmação do operador.
            await mostrarModalConfirmacaoCpfPinpadPdv(digitos);
            return;
        }
        const msg = (data && (data.mensagem || data.error))
            || 'Não foi possível coletar o CPF no PinPad.';
        showNotification(msg, 'warning');
        focarCampoCodigo({ limpar: true });
    } catch (_) {
        await fecharModalBootstrapSeguroPdv(aguardandoEl, aguardando);
        showNotification('Falha de comunicação na coleta CPF PinPad.', 'danger');
        focarCampoCodigo({ limpar: true });
    }
}

async function mostrarModalConfirmacaoCpfPinpadPdv(digitos) {
    const existente = document.getElementById('cpfPinpadConfirmacaoModal');
    if (existente) {
        await fecharModalBootstrapSeguroPdv(
            existente,
            window.bootstrap && bootstrap.Modal.getInstance(existente)
        );
    }
    const formatado = formatarCpfExibicaoPdv(digitos);

    $('#modal-container').append(`
        <div class="modal fade" id="cpfPinpadConfirmacaoModal" tabindex="-1" aria-hidden="true"
             data-bs-backdrop="static" data-bs-keyboard="false">
            <div class="modal-dialog modal-sm modal-dialog-centered">
                <div class="modal-content border-0 shadow">
                    <div class="modal-header bg-secondary text-white">
                        <h5 class="modal-title mb-0">Confirmar CPF</h5>
                    </div>
                    <div class="modal-body">
                        <p class="mb-2">O CPF está correto?</p>
                        <p class="fs-5 text-center fw-semibold mb-3" id="cpfPinpadConfirmacaoValor">${formatado}</p>
                        <div class="d-grid gap-2">
                            <button type="button" class="btn btn-primary" id="btnCpfPinpadConfirmar">Confirmar</button>
                            <button type="button" class="btn btn-outline-primary" id="btnCpfPinpadCorrigir">Corrigir</button>
                            <button type="button" class="btn btn-outline-secondary" id="btnCpfPinpadCancelar">Cancelar</button>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    `);

    const modalEl = document.getElementById('cpfPinpadConfirmacaoModal');
    const modal = new bootstrap.Modal(modalEl);
    modal.show();

    const fechar = () => fecharModalBootstrapSeguroPdv(modalEl, modal);

    $('#btnCpfPinpadConfirmar').off('click').on('click', async () => {
        if (!associarCpfConsumidorVendaPdv(digitos)) {
            showNotification('CPF inválido. Não foi associado à venda.', 'warning');
            await fechar();
            focarCampoCodigo({ limpar: true });
            return;
        }
        showNotification('CPF confirmado e associado à venda.', 'success');
        await fechar();
        focarCampoCodigo({ limpar: true });
    });

    $('#btnCpfPinpadCorrigir').off('click').on('click', async () => {
        await fechar();
        void coletarCpfPinpadComConfirmacaoPdv();
    });

    $('#btnCpfPinpadCancelar').off('click').on('click', async () => {
        // Descarta o CPF coletado — não associa.
        await fechar();
        focarCampoCodigo({ limpar: true });
        showNotification('Coleta de CPF cancelada.', 'info');
    });
}

/** Compat CPF-04: oferta automática removida (CPF-07). */
async function oferecerColetaCpfConsumidorSeAplicavelPdv() {
    return;
}

function oferecerColetaCpfPinpadSeAplicavelPdv() {
    return;
}

/** @deprecated CPF-07 — use solicitarCpfConsumidorManualPdv */
function mostrarModalOfertaCpfPinpadPdv() {
    void solicitarCpfConsumidorManualPdv({ forcar: true });
}

/** @deprecated CPF-07 — confirmação intermediária removida */
function mostrarModalColetaCpfConsumidorPdv(/* opcoes = {} */) {
    void solicitarCpfConsumidorManualPdv({ forcar: true });
}

window.obterCpfConsumidorVendaPdv = obterCpfConsumidorVendaPdv;
window.limparCpfConsumidorVendaPdv = limparCpfConsumidorVendaPdv;
window.associarCpfConsumidorVendaPdv = associarCpfConsumidorVendaPdv;
window.obterCpfPinpadVendaPdv = obterCpfPinpadVendaPdv;
window.limparCpfPinpadVendaPdv = limparCpfPinpadVendaPdv;
window.associarCpfPinpadVendaPdv = associarCpfPinpadVendaPdv;
window.solicitarCpfConsumidorManualPdv = solicitarCpfConsumidorManualPdv;
window.coletarCpfPinpadComConfirmacaoPdv = coletarCpfPinpadComConfirmacaoPdv;
window.ofertarColetaCpfPinpadPdv = oferecerColetaCpfConsumidorSeAplicavelPdv;
window.ofertarColetaCpfConsumidorPdv = oferecerColetaCpfConsumidorSeAplicavelPdv;

function abrirPagamentoMisto() {
    const totalVenda = obterTotalVendaPDV();

    function moeda(v) {
        return 'R$ ' + Number(v || 0).toFixed(2).replace('.', ',');
    }

    /** Centavos inteiros: R$ 0,01 real bloqueia; ruído de ponto flutuante não. */
    function centavosMisto(v) {
        return Math.round((Number(v || 0) + Number.EPSILON) * 100);
    }

    const opcoes = {
        dinheiro_pix: [
            { id: 'pgDinheiro', label: 'Dinheiro', forma: 'dinheiro' },
            { id: 'pgPix', label: 'Pix', forma: 'pix' }
        ],
        dinheiro_debito: [
            { id: 'pgDinheiro', label: 'Dinheiro', forma: 'dinheiro' },
            { id: 'pgDebito', label: 'Cartão de Débito', forma: 'cartao_debito' }
        ],
        dinheiro_credito: [
            { id: 'pgDinheiro', label: 'Dinheiro', forma: 'dinheiro' },
            { id: 'pgCredito', label: 'Cartão de Crédito', forma: 'cartao_credito' }
        ],
        pix_debito: [
            { id: 'pgPix', label: 'Pix', forma: 'pix' },
            { id: 'pgDebito', label: 'Cartão de Débito', forma: 'cartao_debito' }
        ],
        pix_credito: [
            { id: 'pgPix', label: 'Pix', forma: 'pix' },
            { id: 'pgCredito', label: 'Cartão de Crédito', forma: 'cartao_credito' }
        ],
        debito_credito: [
            { id: 'pgDebito', label: 'Cartão de Débito', forma: 'cartao_debito' },
            { id: 'pgCredito', label: 'Cartão de Crédito', forma: 'cartao_credito' }
        ]
    };
    const PARCELAS_CREDITO_MISTO_MAX = 12;

    $('#modal-container').html(`
        <div class="modal fade" id="pagamentoMistoModal" tabindex="-1">
            <div class="modal-dialog modal-dialog-centered modal-lg">
                <div class="modal-content border-0 shadow-lg" style="border-radius: 16px; overflow: hidden;">
                    <div class="modal-header text-white" style="background:#0d6efd;">
                        <div>
                            <h4 class="modal-title mb-0">Pagamento Misto</h4>
                            <small>Escolha a combinação e informe os valores</small>
                        </div>
                        <button type="button" class="btn-close btn-close-white" data-bs-dismiss="modal"></button>
                    </div>

                    <div class="modal-body p-4" style="background:#f5f7fb;">
                        <div class="row g-3 mb-4">
                            <div class="col-md-4">
                                <div class="p-3 bg-white rounded shadow-sm">
                                    <small class="text-muted">TOTAL DA VENDA</small>
                                    <h3 class="mb-0 text-primary">${moeda(totalVenda)}</h3>
                                </div>
                            </div>
                            <div class="col-md-4">
                                <div class="p-3 bg-white rounded shadow-sm">
                                    <small class="text-muted">VALOR INFORMADO</small>
                                    <h3 class="mb-0 text-success" id="totalInformado">${moeda(0)}</h3>
                                </div>
                            </div>
                            <div class="col-md-4">
                                <div class="p-3 bg-white rounded shadow-sm">
                                    <small class="text-muted">VALOR RESTANTE</small>
                                    <h3 class="mb-0 text-danger" id="totalFalta">${moeda(totalVenda)}</h3>
                                </div>
                            </div>
                        </div>

                        <div class="bg-white rounded shadow-sm p-3 mb-3">
                            <label class="fw-bold mb-2">Tipo de pagamento misto</label>
                            <select id="tipoPagamentoMisto" class="form-select form-select-lg">
                                <option value="">-- Selecione a combinação --</option>
                                <option value="dinheiro_pix">Dinheiro + Pix</option>
                                <option value="dinheiro_debito">Dinheiro + Cartão de Débito</option>
                                <option value="dinheiro_credito">Dinheiro + Cartão de Crédito</option>
                                <option value="pix_debito">Pix + Cartão de Débito</option>
                                <option value="pix_credito">Pix + Cartão de Crédito</option>
                                <option value="debito_credito">Cartão de Débito + Cartão de Crédito</option>
                            </select>
                        </div>

                        <div id="camposPagamentoMisto"></div>

                        <div id="alertaPagamentoMisto" class="alert alert-warning d-none mt-3 mb-0">
                            A soma dos pagamentos precisa ser igual ao total da venda.
                        </div>
                    </div>

                    <div class="modal-footer bg-white p-3">
                        <button type="button" class="btn btn-outline-secondary btn-lg" data-bs-dismiss="modal">
                            Cancelar
                        </button>

                        <button class="btn btn-success btn-lg px-5" id="btnConfirmarPagamentoMisto" disabled>
                            Confirmar Pagamento
                        </button>
                    </div>
                </div>
            </div>
        </div>
    `);

    const modal = new bootstrap.Modal(document.getElementById('pagamentoMistoModal'));
    modal.show();

    function renderizarCampos(tipo) {
        const campos = opcoes[tipo];

        $('#camposPagamentoMisto').html(campos.map(campo => `
            <div class="bg-white rounded shadow-sm p-3 mb-3">
                <label class="fw-bold mb-2">${campo.label}</label>
                <div class="input-group input-group-lg">
                    <span class="input-group-text">R$</span>
                    <input
                        type="number"
                        step="0.01"
                        min="0"
                        id="${campo.id}"
                        data-forma="${campo.forma}"
                        class="form-control pagamento-misto-input"
                        placeholder="0"
                    >
                </div>
            </div>
        `).join('') + (campos.some(campo => campo.forma === 'cartao_credito') ? `
            <div class="bg-white rounded shadow-sm p-3 mb-3">
                <label class="fw-bold mb-2" for="parcelasCreditoMisto">Parcelamento do crédito</label>
                <select id="parcelasCreditoMisto" class="form-select form-select-lg">
                    <option value="">-- Selecione as parcelas --</option>
                    ${Array.from({ length: PARCELAS_CREDITO_MISTO_MAX }, (_, i) => i + 1)
                        .map(n => `<option value="${n}"${n === 1 ? ' selected' : ''}>${n}x</option>`).join('')}
                </select>
                <div id="resumoParcelasCreditoMisto" class="mt-2 text-muted"></div>
            </div>
        ` : ''));

        $('.pagamento-misto-input').on('input', atualizarTotais);
        $('#parcelasCreditoMisto').on('change', atualizarTotais);

        const $inputs = $('.pagamento-misto-input');
        // Completa o 2º campo só no blur e só se estiver vazio —
        // nunca sobrescreve enquanto o operador digita (Hotfix pagamento misto).
        if ($inputs.length >= 2) {
            $inputs.first().on('blur', function () {
                const valPrimeiro = Number($(this).val() || 0);
                const $segundo = $inputs.eq(1);
                const valSegundo = Number($segundo.val() || 0);

                if (valPrimeiro > 0 && valSegundo === 0) {
                    const restante = Math.round((totalVenda - valPrimeiro) * 100) / 100;
                    if (restante > 0) {
                        $segundo.val(restante.toFixed(2));
                        atualizarTotais();
                    }
                }
            });
        }

        $('.pagamento-misto-input').first().trigger('focus');
        atualizarTotais();
    }

    function obterParcelasCreditoMisto() {
        const parcelas = Number($('#parcelasCreditoMisto').val());
        return Number.isInteger(parcelas) && parcelas >= 1 && parcelas <= PARCELAS_CREDITO_MISTO_MAX
            ? parcelas
            : null;
    }

    function atualizarTotais() {
        let centavosInformados = 0;

        $('.pagamento-misto-input').each(function () {
            centavosInformados += centavosMisto($(this).val());
        });

        const informado = centavosInformados / 100;
        const falta = (centavosMisto(totalVenda) - centavosInformados) / 100;
        const somaCorreta = centavosInformados === centavosMisto(totalVenda);
        const valorCredito = Number($('#pgCredito').val() || 0);
        const parcelasCredito = obterParcelasCreditoMisto();
        const parcelasCorretas = valorCredito <= 0 || parcelasCredito != null;
        const correto = somaCorreta && parcelasCorretas;
        const mensagem = !somaCorreta
            ? 'A soma dos pagamentos precisa ser igual ao total da venda.'
            : 'Selecione a quantidade de parcelas do cartão de crédito.';

        $('#totalInformado').text(moeda(informado));
        $('#totalFalta').text(moeda(falta));
        $('#resumoParcelasCreditoMisto').text(valorCredito > 0 && parcelasCredito != null
            ? `Crédito: ${moeda(valorCredito)} — ${parcelasCredito}x de ${moeda(valorCredito / parcelasCredito)}`
            : '');

        $('#btnConfirmarPagamentoMisto').prop('disabled', !correto);

        if (correto) {
            $('#alertaPagamentoMisto').addClass('d-none');
        } else {
            $('#alertaPagamentoMisto').text(mensagem).removeClass('d-none');
        }
        if (somaCorreta) {
            $('#totalFalta').removeClass('text-danger').addClass('text-success');
        } else {
            $('#totalFalta').removeClass('text-success').addClass('text-danger');
        }
        return { correto, mensagem, parcelasCredito };
    }

    $('#tipoPagamentoMisto').on('change', function () {
        const tipo = $(this).val();
        pagamentosMistos = [];

        if (tipo && opcoes[tipo]) {
            renderizarCampos(tipo);
        } else {
            $('#camposPagamentoMisto').empty();
            $('#btnConfirmarPagamentoMisto').prop('disabled', true);
        }
    });

    $('#btnConfirmarPagamentoMisto').on('click', function () {
        const tipoMisto = $('#tipoPagamentoMisto').val();

        if (tipoMisto === 'dinheiro_pix') {
            const $dinheiro = $('#pgDinheiro');
            const $pix = $('#pgPix');
            const valDinheiro = Number($dinheiro.val() || 0);
            const valPixAtual = Number($pix.val() || 0);
            const restante = Math.round((totalVenda - valDinheiro) * 100) / 100;

            if (valDinheiro > 0 && valPixAtual === 0 && restante > 0) {
                $pix.val(restante.toFixed(2));
            }
        }

        const validacao = atualizarTotais();
        if (!validacao.correto) {
            showNotification(validacao.mensagem, 'warning');
            return;
        }

        pagamentosMistos = [];

        $('.pagamento-misto-input').each(function () {
            const valor = Number($(this).val() || 0);
            const forma = $(this).data('forma');

            if (valor > 0) {
                pagamentosMistos.push({
                    forma_pagamento: forma,
                    valor: centavosMisto(valor) / 100,
                    ...(forma === 'cartao_credito' ? { parcelas: validacao.parcelasCredito } : {})
                });
            }
        });

        formaPagamentoSelecionadaPDV = 'misto';

        const pagamentoPix = pagamentosMistos.find(p => p.forma_pagamento === 'pix');
        const valorPix = pagamentoPix ? Number(pagamentoPix.valor) : 0;

        if (document.activeElement) {
            document.activeElement.blur();
        }

        modal.hide();

        if (tipoMisto === 'dinheiro_pix' && valorPix > 0) {
            setTimeout(async () => {
                const ativo = await pixAutomaticoHabilitado();
                if (ativo) {
                    iniciarPixAutomaticoPDV(valorPix, {
                        modoMisto: true,
                        onPago: () => {
                            setTimeout(() => mostrarModalDecisaoFiscal(), 300);
                        }
                    });
                    return;
                }
                // Sem Pix automático configurado: segue decisão fiscal sem forçar Destaxa PIX.
                mostrarModalDecisaoFiscal();
            }, 300);
            return;
        }

        setTimeout(() => {
            mostrarModalDecisaoFiscal();
        }, 300);
    });
}

function mostrarModalCpfCnpjNota() {
    if (!pdvModoFiscalAtivo()) {
        prosseguirFinalizacaoConformeModoFiscal();
        return;
    }

    pdvEmitirFiscalNaVenda = true;

    // DESTAXA-CPF-04 — se CPF já informado no início, não perguntar de novo.
    const cpfJaInformado = typeof obterCpfConsumidorVendaPdv === 'function'
        ? obterCpfConsumidorVendaPdv()
        : null;
    if (cpfJaInformado) {
        executarFinalizacaoVenda(true, cpfJaInformado, formaPagamentoSelecionadaPDV);
        return;
    }

    $('#modal-container').html(`
        <div class="modal fade" id="cpfCnpjNotaModal" tabindex="-1" aria-hidden="true">
            <div class="modal-dialog modal-sm modal-dialog-centered">
                <div class="modal-content border-0 shadow">
                    <div class="modal-header bg-primary text-white">
                        <h5 class="modal-title mb-0">CPF/CNPJ na Nota</h5>
                        <button type="button" class="btn-close btn-close-white" data-bs-dismiss="modal"></button>
                    </div>

                    <div class="modal-body">
                        <label class="form-label">Informe CPF ou CNPJ do cliente</label>
                        <input
                            type="text"
                            id="cpfCnpjNotaFiscal"
                            class="form-control"
                            placeholder="Opcional"
                            maxlength="18"
                            autocomplete="off"
                        >

                        <small class="text-muted d-block mt-2">
                            Deixe em branco para emitir como consumidor não identificado.
                        </small>

                        <div class="d-grid gap-2 mt-3">
                            <button type="button" class="btn btn-success" id="btnConfirmarCpfNota">
                                Finalizar Venda
                            </button>

                            <button type="button" class="btn btn-secondary" id="btnEmitirSemCpf">
                                Finalizar sem CPF/CNPJ
                            </button>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    `);

    const modalEl = document.getElementById('cpfCnpjNotaModal');
    const modal = new bootstrap.Modal(modalEl);
    modal.show();

    $('#cpfCnpjNotaFiscal').trigger('focus');

    $('#cpfCnpjNotaFiscal').on('input', function () {
        let v = limparCpfCnpj(this.value);

        if (v.length <= 11) {
            v = v.replace(/(\d{3})(\d)/, '$1.$2');
            v = v.replace(/(\d{3})(\d)/, '$1.$2');
            v = v.replace(/(\d{3})(\d{1,2})$/, '$1-$2');
        } else {
            v = v.replace(/^(\d{2})(\d)/, '$1.$2');
            v = v.replace(/^(\d{2})\.(\d{3})(\d)/, '$1.$2.$3');
            v = v.replace(/\.(\d{3})(\d)/, '.$1/$2');
            v = v.replace(/(\d{4})(\d)/, '$1-$2');
        }

        this.value = v;
    });

    $('#btnConfirmarCpfNota').off('click').on('click', function () {
        const cpfCnpj = $('#cpfCnpjNotaFiscal').val();

        if (cpfCnpj && !validarCpfCnpjNota(cpfCnpj)) {
            showNotification('CPF/CNPJ inválido. Informe 11 ou 14 números.', 'warning');
            $('#cpfCnpjNotaFiscal').trigger('focus');
            return;
        }

        if (document.activeElement) {
            document.activeElement.blur();
        }

        modal.hide();

        setTimeout(() => {
            const emitirFiscal = pdvEmitirFiscalNaVenda === true;
            executarFinalizacaoVenda(emitirFiscal, limparCpfCnpj(cpfCnpj), formaPagamentoSelecionadaPDV);
        }, 300);
    });

    $('#btnEmitirSemCpf').off('click').on('click', function () {
        if (document.activeElement) {
            document.activeElement.blur();
        }

        modal.hide();

        setTimeout(() => {
            const emitirFiscal = pdvEmitirFiscalNaVenda === true;
            executarFinalizacaoVenda(emitirFiscal, null, formaPagamentoSelecionadaPDV);
        }, 300);
    });
}

function mostrarModalAvisoDebitoCliente(aviso, totalEmAberto, parcelasVencidas, onConfirm, onCancel) {
    const detalhes = [];
    if (totalEmAberto > 0) {
        detalhes.push(`Valor em aberto: <strong>${formatCurrency(totalEmAberto)}</strong>`);
    }
    if (parcelasVencidas > 0) {
        detalhes.push(`Parcelas vencidas: <strong>${parcelasVencidas}</strong>`);
    }

    $('#modal-container').html(`
        <div class="modal fade" id="debitoAvisoModal" tabindex="-1" aria-hidden="true">
            <div class="modal-dialog modal-sm modal-dialog-centered">
                <div class="modal-content border-0 shadow">
                    <div class="modal-header bg-warning">
                        <h5 class="modal-title text-dark mb-0">Aviso de Débito</h5>
                        <button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Fechar"></button>
                    </div>
                    <div class="modal-body text-center">
                        <p class="mb-3">${escapeHtml(aviso)}</p>
                        <p class="mb-3">${detalhes.join('<br>')}</p>
                        <div class="d-grid gap-2">
                            <button type="button" class="btn btn-danger" id="confirmar-continuar-debito">Continuar mesmo assim</button>
                            <button type="button" class="btn btn-secondary" data-bs-dismiss="modal">Cancelar</button>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    `);

    const modalEl = document.getElementById('debitoAvisoModal');
    const modal = new bootstrap.Modal(modalEl);
    let confirmado = false;
    modal.show();

    $('#confirmar-continuar-debito').off('click').on('click', function() {
        if (document.activeElement) {
            document.activeElement.blur();
        }

        confirmado = true;
        modal.hide();
        if (typeof onConfirm === 'function') {
            onConfirm();
        }
    });

    $(modalEl).off('hidden.bs.modal.avisoDebito').on('hidden.bs.modal.avisoDebito', function() {
        if (!confirmado && typeof onCancel === 'function') {
            onCancel();
        }
    });
}

async function executarFinalizacaoVenda(emitirFiscal = false, cpfCnpjNota = null, formaPagamentoDireta = null) {
    if (vendaEmProcessamento) {
        showNotification('A venda já está sendo processada.', 'warning');
        return;
    }

    if (vendaTemDescontoManualPdv()
        && !operadorPodeAplicarDescontoSemSenha()
        && !supervisorAuthToken) {
        return new Promise((resolve) => {
            garantirAutorizacaoDesconto(
                () => {
                    executarFinalizacaoVenda(emitirFiscal, cpfCnpjNota, formaPagamentoDireta)
                        .then(resolve)
                        .catch(resolve);
                },
                () => {
                    showNotification('Desconto exige autorização de administrador ou supervisor.', 'warning');
                    resolve();
                }
            );
        });
    }

    if (!Array.isArray(carrinho) || carrinho.length === 0) {
        showNotification('Adicione itens ao carrinho antes de finalizar.', 'warning');
        return;
    }

    const formaPagamento = formaPagamentoDireta || formaPagamentoSelecionadaPDV || $('#formaPagamentoPdv').val();

    console.log('FORMA PAGAMENTO DETECTADA:', formaPagamento);
    console.log('PAGAMENTOS MISTOS:', pagamentosMistos);

    if (!formaPagamento) {
        showNotification('Informe a forma de pagamento.', 'warning');
        return;
    }

    const clienteId = clienteSelecionado?.id || vendaPrazoInfo?.cliente_id || Number($('#clientePrazoId').val()) || null;
    if (formaPagamento === 'prazo' && !clienteId) {
        showNotification('Para venda a prazo, selecione um cliente.', 'warning');
        $('#clienteBuscaPrazo').trigger('focus');
        return;
    }

    if (formaPagamento === 'prazo') {
        const parcelas = Number($('#parcelasPrazo').val()) || vendaPrazoInfo?.parcelas || 1;
        const dataVenc = $('#dataVencimentoPrazo').val() || vendaPrazoInfo?.primeiro_vencimento;
        if (!dataVenc) {
            showNotification('Informe a data do primeiro vencimento.', 'warning');
            $('#dataVencimentoPrazo').trigger('focus');
            return;
        }
        if (parcelas < 1) {
            showNotification('A quantidade de parcelas deve ser no mínimo 1.', 'warning');
            $('#parcelasPrazo').trigger('focus');
            return;
        }
    }

    const desconto = parseFloat($('#descontoPdv').val()) || 0;
    const acrescimo = parseFloat($('#acrescimoPdv').val()) || 0;
    const subtotal = calcularSubtotal();
    const total = Math.round((Math.max(0, subtotal - desconto + acrescimo)) * 100) / 100;

    if (total <= 0) {
        showNotification('O total final da venda é inválido.', 'warning');
        return;
    }

    const dados = {
        cliente_id: clienteId,
        cliente_nome: clienteSelecionado?.nome || vendaPrazoInfo?.cliente_nome || null,
        forma_pagamento: pagamentosMistos.length > 1 ? "misto" : formaPagamento,
        desconto,
        acrescimo,
        total,
        emitir_fiscal: false,
        cpf_cnpj_nota: null,
        // Pagamento único (PIX/dinheiro/cartão) cobre F+NF — MIDP separa
        // MIDP separa F/NF a partir do pagamento comercial integral
        pagamentos: pagamentosMistos.length > 0 ? pagamentosMistos : [
            {
                forma_pagamento: formaPagamento,
                valor: total
            }
        ],
        itens: carrinho.map(item => {
            const produto = produtosDisponiveis.find(p => Number(p.id) === Number(item.id));
            const tipoVenda = normalizarTipoVendaItem(item);
            const quantidade = tipoVendaEhUnidade(tipoVenda)
                ? Math.max(0, Math.round(Number(item.quantidade || 0)))
                : normalizarQuantidadePdv(item.quantidade, produto);
            const subtotalFiscal = valorLinhaCarrinhoPdv(item);
            const itemPayload = {
            produto_id: Number(item.id),
            quantidade,
            preco_unitario: motorPrecoAtacadoDisponivel()
                ? MotorPrecoAtacado.formatarPrecoExibicao(Number(item.preco_unitario))
                : Number(item.preco_unitario),
            preco_unitario_interno: motorPrecoAtacadoDisponivel()
                ? precoInternoCoerenteLinhaPdv(item, quantidade, subtotalFiscal)
                : null,
            desconto_percentual: Number(item.desconto_percentual || 0),
            desconto_valor: Number(item.desconto_valor != null
                ? item.desconto_valor
                : obterDescontoValorItemPdv(item, produto)),
            desconto_manual: Number(item.desconto_manual || 0) === 1 ? 1 : 0,
            promocao_id: item.promocao_id || null,
            desconto_atacado: Number(item.desconto_atacado || 0),
            tipo_preco: item.tipo_preco || 'varejo',
            faixa_atacado_id: Number(item.faixa_atacado_id) || null,
            atualizar_preco_cadastro: item.atualizar_preco_cadastro === true,
            subtotal: subtotalFiscal,
            item_fiscal: Number(item.item_fiscal || 0),
            tipo_venda: tipoVenda,
            transferencia_nao_fiscal_para_fiscal: Number(item.transferencia_nao_fiscal_para_fiscal || 0)
        };
            if (Number(item.fator_conversao) > 0) {
                itemPayload.quantidade_apresentacao = quantidade;
                itemPayload.fator_conversao = Number(item.fator_conversao);
                itemPayload.produto_apresentacao_id = item.apresentacao_id || null;
                itemPayload.unidade_comercial = item.unidade_comercial || null;
                itemPayload.unidade_base = item.unidade_base || null;
                itemPayload.quantidade_estoque = quantidade * Number(item.fator_conversao);
            } else if (tipoVendaEhUnidade(tipoVenda) && produto) {
                itemPayload.quantidade_estoque = obterQuantidadeEstoqueParaVenda(produto, quantidade, TIPO_VENDA_UNIDADE);
            }
            return itemPayload;
        }),
        supervisor_token: supervisorAuthToken || null
    };

    if (formaPagamento === 'dinheiro' || (Array.isArray(pagamentosMistos)
        && pagamentosMistos.some((p) => String(p.forma_pagamento || '').toLowerCase() === 'dinheiro'))) {
        const { valor_recebido, troco } = registrarValorRecebidoDinheiroPdv(
            obterValorRecebidoDinheiroPdv(),
            total
        );
        if (valor_recebido > 0) {
            dados.valor_recebido = valor_recebido;
            dados.troco = troco;
        }
    }

    if (formaPagamento === 'prazo') {
        const dataRecebimento = $('#dataVencimentoPrazo').val() || vendaPrazoInfo?.primeiro_vencimento;
        const qtdParcelas = Number($('#parcelasPrazo').val()) || vendaPrazoInfo?.parcelas || 1;
        dados.parcelas = qtdParcelas;
        dados.primeiro_vencimento = dataRecebimento;
    }

    const distribuicao = await precalcularDistribuicaoFiscalVenda(
        dados.itens,
        emitirFiscal,
        dados.pagamentos,
        desconto,
        acrescimo
    );

    if (!distribuicao.sucesso) {
        showNotification(distribuicao.error || 'Erro ao calcular distribuição fiscal.', 'danger');
        return;
    }

    // RC7.10.1: backend já devolve valor fiscal líquido; rateio local só no fallback.
    let totalFiscal;
    let totalNaoFiscal;
    if (distribuicao.liquido_aplicado_backend) {
        totalFiscal = Number(distribuicao.valor_fiscal || 0);
        totalNaoFiscal = Number(distribuicao.valor_nao_fiscal || 0);
    } else {
        const valoresDistribuidos = aplicarDescontoProporcionalDistribuicao(
            distribuicao,
            subtotal,
            desconto,
            acrescimo
        );
        totalFiscal = Number(valoresDistribuidos.valor_fiscal || 0);
        totalNaoFiscal = Number(valoresDistribuidos.valor_nao_fiscal || 0);
    }

    if (totalFiscal < 0 || totalNaoFiscal < 0
        || centavosPdv(totalFiscal) + centavosPdv(totalNaoFiscal) !== centavosPdv(total)) {
        showNotification('Distribuição fiscal divergente do total da venda. Nada foi cobrado; revise os itens.', 'danger');
        return;
    }

    vendaEmProcessamento = true;

    dados.valor_fiscal = totalFiscal;
    dados.valor_nao_fiscal = totalNaoFiscal;
    dados.fluxo_venda = emitirFiscal === true ? 'fiscal' : 'nao_fiscal';

    // TEF-MIXED-02: isola parcelas F/NF nos itens antes de qualquer persistência.
    dados.itens = aplicarDistribuicaoFiscalNosItensPdv(dados.itens, distribuicao.itens);

    const deveEmitirFiscal = emitirFiscal && totalFiscal > 0;
    dados.emitir_fiscal = deveEmitirFiscal;
    // DESTAXA-CPF-04 — campo fiscal único: sessão (início) ou modal; sem sobrescrita silenciosa.
    const cpfSessao = typeof obterCpfConsumidorVendaPdv === 'function'
        ? obterCpfConsumidorVendaPdv()
        : null;
    const cpfModalLimpo = limparCpfCnpj(cpfCnpjNota);
    if (cpfSessao && cpfModalLimpo && cpfSessao !== cpfModalLimpo) {
        vendaEmProcessamento = false;
        showNotification(
            'CPF da venda e do modal fiscal divergem. Corrija ou remova um deles.',
            'warning'
        );
        return;
    }
    // CPF sessão (11) ou modal (CPF/CNPJ). Campo único vendas.cpf_cnpj_nota.
    const cpfUnico = cpfSessao || (cpfModalLimpo.length === 11 || cpfModalLimpo.length === 14
        ? cpfModalLimpo
        : null);
    dados.cpf_cnpj_nota = cpfUnico;

    if (emitirFiscal && totalFiscal === 0 && totalNaoFiscal > 0) {
        showNotification('Venda sem itens fiscais. NFC-e não será emitida.', 'info');
    }

    const ehPagamentoMisto =
        Array.isArray(pagamentosMistos) &&
        pagamentosMistos.length > 0;

    const formaPagamentoNormalizada = normalizarFormaPagamentoTEF(formaPagamento);

    console.log('DISTRIBUICAO FISCAL PDV:', {
        totalFiscal,
        totalNaoFiscal,
        total,
        itens: distribuicao.itens
    });

    console.log('VERIFICANDO TEF:', {
        formaPagamento,
        formaPagamentoNormalizada,
        ehPagamentoMisto,
        pagamentosMistos
    });

    try {
        const modoConfirmacaoFiscal = await obterModoConfirmacaoFiscal();
        const tefHabilitado = await obterTefHabilitadoConfig();

        const fluxoAB = decidirFluxoRecebimentosAB(totalFiscal, totalNaoFiscal, {
            fluxoVendaFiscal: emitirFiscal === true,
            totalComercial: total
        });

        const fluxoResolvido = TefFluxoPagamento.resolverFluxoPagamentoFiscal({
            modoConfirmacaoFiscal,
            tefHabilitado,
            formaPagamento: formaPagamentoNormalizada,
            ehPagamentoMisto,
            pagamentosMistos,
            totalFiscal: fluxoAB.abrirA ? fluxoAB.valorA : 0
        });

        const {
            deveUsarTefAutomatico,
            usarConfirmacaoManual,
            pagamentoExigeTef
        } = fluxoResolvido;

        console.log('FLUXO PAGAMENTO FISCAL:', {
            modoConfirmacaoFiscal,
            tefHabilitado,
            pagamentoExigeTef,
            deveUsarTefAutomatico,
            usarConfirmacaoManual,
            fluxoAB
        });

        // TEF: persistir venda aguardando_pagamento → autorizar com venda_id → confirmar.
        // Sem nova cobrança no Orquestrador; sem CRT/TX_* nesta etapa de persistência.
        let vendaAguardandoTefId = null;
        let vendaConfirmadaViaTef = false;

        if (deveUsarTefAutomatico && (ehPagamentoMisto || (fluxoAB.abrirA && !ehPagamentoMisto))) {
            try {
                // DESTAXA-PIX-07: se slot TEF27-PIX já está na venda ALVO (ou flag ativa),
                // reutiliza essa venda — não cria venda nova (evita TEF28_VENDA_DIVERGENTE).
                let usarVenda14Pix07 = false;
                const Pix07 = window.PdvPix07RecuperacaoVenda;
                const pix07Alvo = Pix07 && Pix07.ALVO ? Pix07.ALVO : null;
                const pix07VendaId = pix07Alvo ? Number(pix07Alvo.vendaId) : NaN;
                const pix07Codigo = pix07Alvo ? String(pix07Alvo.codigo) : '';
                if (Pix07 && typeof Pix07.garantirVenda14ParaPagamento === 'function'
                    && ehPagamentoMisto !== true
                    && (formaPagamentoNormalizada === 'pix_tef' || formaPagamentoNormalizada === 'pix')) {
                    const garantia = await Pix07.garantirVenda14ParaPagamento({
                        formaPagamentoNormalizada,
                        ehPagamentoMisto,
                        total: Number(dados.total != null ? dados.total : total),
                        pedirConfirmacaoSlot: false,
                        naoAplicarCarrinho: true,
                        silencioso: true
                    });
                    if (garantia && garantia.ok === true
                        && Number.isInteger(pix07VendaId)
                        && Number(garantia.vendaId) === pix07VendaId) {
                        usarVenda14Pix07 = true;
                        console.log(`PIX-07: reutilizando venda ${pix07VendaId} existente (sem POST /vendas).`, garantia.origem);
                    } else if (garantia && garantia.codigo === 'PIX07_OPERADOR_CANCELOU') {
                        throw Object.assign(
                            new Error('Operador cancelou a reutilização da venda PIX-07. Nenhuma cobrança iniciada.'),
                            { codigo: 'PIX07_OPERADOR_CANCELOU' }
                        );
                    }
                } else {
                    const pix07 = window.__pdvPix07Recuperacao;
                    usarVenda14Pix07 = Boolean(
                        pix07
                        && pix07.ativo === true
                        && Number.isInteger(pix07VendaId)
                        && Number(pix07.vendaId) === pix07VendaId
                        && String(pix07.codigo) === pix07Codigo
                        && (formaPagamentoNormalizada === 'pix_tef' || formaPagamentoNormalizada === 'pix')
                        && ehPagamentoMisto !== true
                    );
                }
                const reusoUnitarioId = Number(window.__pdvVendaUnitariaReusoId || 0);
                if (usarVenda14Pix07) {
                    vendaAguardandoTefId = pix07VendaId;
                    window.__pdvVendaAguardandoTefId = pix07VendaId;
                    dados.venda_id = pix07VendaId;
                    dados.codigo = pix07Codigo;
                } else if (reusoUnitarioId > 0) {
                    vendaAguardandoTefId = reusoUnitarioId;
                    window.__pdvVendaAguardandoTefId = reusoUnitarioId;
                    dados.venda_id = reusoUnitarioId;
                } else {
                    const pendente = await persistirVendaAguardandoTefPdv(dados);
                    vendaAguardandoTefId = Number(pendente.venda_id || pendente.id || 0);
                    if (!Number.isInteger(vendaAguardandoTefId) || vendaAguardandoTefId <= 0) {
                        throw new Error('Venda aguardando TEF sem ID persistido.');
                    }
                    window.__pdvVendaAguardandoTefId = vendaAguardandoTefId;
                }
            } catch (persistErr) {
                vendaEmProcessamento = false;
                const ModalTefPersist = window.PdvTefProcessamentoModal;
                notificarAutorizacaoTefNaoIniciada(ModalTefPersist, {
                    codigo: persistErr.codigo || 'VENDA_AGUARDANDO_TEF_FALHA'
                });
                showNotification(
                    persistErr.message || 'Falha ao persistir a venda antes da autorização TEF.',
                    'danger'
                );
                return;
            }
        }

        if (deveUsarTefAutomatico && ehPagamentoMisto) {
            dados.pagamentos = await processarPagamentosMistosTEF(pagamentosMistos, {
                venda_id: vendaAguardandoTefId
            });
            dados.forma_pagamento = 'misto';
            const tefMisto = dados.pagamentos.find((p) => p && p.tef_transacao_id);
            const bloqueioMisto = dados.pagamentos.find((p) => p && p.autorizacaoIniciada === false);
            if (bloqueioMisto) {
                // Toast já exibido em processarPagamentoTEF (pré-CRT).
                vendaEmProcessamento = false;
                return;
            }
            if (!tefMisto) {
                vendaEmProcessamento = false;
                showNotification('Pagamento TEF não aprovado.', 'danger');
                return;
            }
            dados.tef_transacao_id = tefMisto.tef_transacao_id;
            pagamentoFiscalAtual = tefMisto.tef || {
                transacao_id: tefMisto.tef_transacao_id,
                nsu: tefMisto.nsu,
                autorizacao: tefMisto.autorizacao
            };
            const ModalTefMisto = window.PdvTefProcessamentoModal;
            if (ModalTefMisto && typeof ModalTefMisto.notificar === 'function') {
                ModalTefMisto.notificar({ tipo: 'PERSISTINDO_VENDA', fonte: 'local' });
            }
            const confMisto = await confirmarVendaComTefPdv(vendaAguardandoTefId, pagamentoFiscalAtual, {
                emitir_fiscal: Boolean(dados.emitir_fiscal),
                fluxo_venda: dados.fluxo_venda
            });
            vendaConfirmadaViaTef = true;
            window.__pdvVendaUnitariaReusoId = null;
            // TEF-MIXED-03: se houver NF, abre B; não finaliza como quitada.
            continuarAposRecebimentoATefPdv({
                conf: confMisto,
                vendaId: vendaAguardandoTefId,
                dados,
                fluxoAB,
                ModalTef: ModalTefMisto,
                total,
                desconto,
                itensParaCupom: dados.itens
            });
            return;
        }

        if (fluxoAB.abrirA) {
            if (deveUsarTefAutomatico && !ehPagamentoMisto) {
                const formaFiscal = obterFormaPagamentoFiscal();
                const tipoTef = TefFluxoPagamento.normalizarTipoTef(formaFiscal);
                const retornoTef = await processarPagamentoTEF(
                    tipoTef,
                    fluxoAB.valorA,
                    obterParcelasParaTefPdv(tipoTef),
                    { venda_id: vendaAguardandoTefId }
                );
                if (retornoTef && retornoTef.autorizacaoIniciada === false) {
                    // Toast já exibido em processarPagamentoTEF (pré-CRT / TEF-14).
                    vendaEmProcessamento = false;
                    return;
                }
                const aprovadoTef = Boolean(
                    retornoTef
                    && (retornoTef.aprovado === true
                        || retornoTef.sucesso === true
                        || retornoTef.status === 'aprovado')
                );
                if (!aprovadoTef) {
                    vendaEmProcessamento = false;
                    // PIX/cartão negado: destrava overlay AGORA (não deixar modal/backdrop fantasma).
                    if (typeof pdvDestravarUiAposDesfechoTef === 'function') {
                        pdvDestravarUiAposDesfechoTef();
                    }
                    if (retornoTef && retornoTef.inconclusivo === true) {
                        // Timeout/UNKNOWN: mantém venda aguardando_pagamento; sem nova cobrança.
                        showNotification(
                            (retornoTef && retornoTef.mensagem)
                                || mensagemTentativaTefPdv(retornoTef.classificacaoTentativa || { estado: 'UNKNOWN' }),
                            'warning'
                        );
                        return;
                    }
                    const classificacao = retornoTef && retornoTef.classificacaoTentativa
                        ? retornoTef.classificacaoTentativa
                        : classificarTentativaTefPdv(retornoTef || {});
                    if (classificacao.podeNovaCobranca) {
                        await liberarFormaPagamentoTefPdv(
                            vendaAguardandoTefId,
                            retornoTef && (retornoTef.transacao_id || retornoTef.tef_transacao_id)
                        );
                        if (classificacao.mensagemChave === 'NAO_REALIZADO'
                            || retornoTef.permite_nova_tentativa === true) {
                            liberarFormaPagamentoLocalPdv({ silencioso: true });
                            preservarVendaParaNovaTentativaPdv(vendaAguardandoTefId);
                            oferecerNovaTentativaPagamentoPdv(vendaAguardandoTefId);
                            return;
                        }
                        liberarFormaPagamentoLocalPdv();
                        // Rearme TEF-28 (PIX após 09 Shipay) para próxima tentativa.
                        try {
                            const Hom28 = window.PdvTef28Homologacao;
                            const tipoRearme = formaPagamentoSelecionadaPDV
                                || (retornoTef && retornoTef.tipo)
                                || null;
                            const slotRearme = Hom28 && typeof Hom28.slotIdParaTipo === 'function'
                                ? Hom28.slotIdParaTipo(tipoRearme)
                                : null;
                            if (slotRearme && Hom28
                                && typeof Hom28.prepararSlotNovaCobrancaTef28 === 'function') {
                                await Hom28.prepararSlotNovaCobrancaTef28(
                                    slotRearme,
                                    vendaAguardandoTefId
                                ).catch(() => {});
                            }
                        } catch (_) { /* ignore */ }
                        showNotification(
                            (retornoTef && retornoTef.mensagem)
                                || mensagemTentativaTefPdv(classificacao),
                            'warning'
                        );
                        return;
                    }
                    showNotification(
                        (retornoTef && (retornoTef.mensagem || retornoTef.error))
                            || mensagemTentativaTefPdv(classificacao)
                            || 'Resultado desconhecido — não tente cobrar novamente.',
                        'warning'
                    );
                    return;
                }
                pagamentoFiscalAtual = retornoTef;
                const tefObj = montarObjetoTEF(retornoTef);
                dados.tef_transacao_id = tefObj.transacao_id;
                const ModalTef = window.PdvTefProcessamentoModal;
                if (ModalTef && typeof ModalTef.notificar === 'function') {
                    ModalTef.notificar({ tipo: 'PERSISTINDO_VENDA', fonte: 'local' });
                }
                try {
                    const conf = await confirmarVendaComTefPdv(vendaAguardandoTefId, retornoTef, {
                        emitir_fiscal: Boolean(dados.emitir_fiscal),
                        fluxo_venda: dados.fluxo_venda
                    });
                    vendaConfirmadaViaTef = true;
                    window.__pdvVendaUnitariaReusoId = null;
                    // TEF-MIXED-03: continuidade A→B (sem return antecipado que pula o NF).
                    continuarAposRecebimentoATefPdv({
                        conf,
                        vendaId: vendaAguardandoTefId,
                        dados,
                        fluxoAB,
                        ModalTef,
                        total,
                        desconto,
                        itensParaCupom: dados.itens
                    });
                    return;
                } catch (confErr) {
                    vendaEmProcessamento = false;
                    if (ModalTef && typeof ModalTef.notificar === 'function') {
                        ModalTef.notificar({ tipo: 'FALHA_VENDA', fonte: 'local' });
                    }
                    showNotification(
                        confErr.message
                            || 'Pagamento aprovado. Falha ao gravar a venda. A aprovação foi preservada.',
                        'danger'
                    );
                    return;
                }
            } else if (!deveUsarTefAutomatico) {
                const resultadoManual = await processarVendaFiscalManual(dados, fluxoAB.valorA);

                if (!resultadoManual.sucesso) {
                    vendaEmProcessamento = false;
                    showNotification(resultadoManual.erro || 'Recebimento A cancelado.', 'danger');
                    return;
                }

                dados.confirmacao_fiscal_manual = true;
                if (ehPagamentoMisto) {
                    dados.pagamentos = normalizarPagamentosSemTef(pagamentosMistos);
                    dados.forma_pagamento = 'misto';
                } else if (fluxoAB.abrirB) {
                    dados.pagamentos = normalizarPagamentosSemTef(dados.pagamentos);
                } else {
                    dados.pagamentos = [
                        {
                            forma_pagamento: formaPagamentoNormalizada,
                            valor: fluxoAB.valorA,
                            tipo_recebimento: 'fiscal'
                        }
                    ];
                    if (deveEnviarPagamentosProcessadosPdv(totalFiscal, totalNaoFiscal)) {
                        dados.pagamentos_processados_pdv = true;
                    }
                }
            }
        }

        if (fluxoAB.abrirB) {
            await confirmarRecebimentoB(fluxoAB.valorB);
            if (!fluxoAB.abrirA) {
                dados.pagamentos = normalizarPagamentosSemTef(
                    ehPagamentoMisto ? pagamentosMistos : dados.pagamentos
                );
            }
        }
    } catch (error) {
        vendaEmProcessamento = false;
        console.error('Erro no TEF misto:', error);
        showNotification(error.message || 'Venda cancelada: falha no TEF.', 'danger');
        return;
    }

    const itensParaCupom = dados.itens.map(item => {
        const produto = produtosDisponiveis.find(p => Number(p.id) === Number(item.produto_id));
        return {
            ...item,
            produto_nome: produto ? produto.nome : 'Produto',
            tipo_venda: normalizarTipoVendaItem(item)
        };
    });

    function enviarVenda(payload) {
        payload = getTerminalRequestData(payload);
        payload = anexarChaveIdempotenciaVenda(payload);
        let handoffNaoFiscal = false;
        let posVendaEncerrada = false;
        const ModalTef = window.PdvTefProcessamentoModal;
        const tefInformada = Boolean(
            payload?.tef_transacao_id
            || (Array.isArray(payload?.pagamentos) && payload.pagamentos.some((p) => p && p.tef_transacao_id))
            || pagamentoFiscalAtual?.transacao_id
            || pagamentoFiscalAtual?.tef_transacao_id
        );
        if (tefInformada && ModalTef && typeof ModalTef.notificar === 'function') {
            ModalTef.notificar({ tipo: 'PERSISTINDO_VENDA', fonte: 'local' });
        }

        function encerrarPosVendaUmaVez() {
            if (posVendaEncerrada) return;
            posVendaEncerrada = true;
            finalizarPosVenda();
        }

        $.ajax({
            url: `${API_URL}/vendas`,
            method: 'POST',
            contentType: 'application/json',
            data: JSON.stringify(payload),
            // TEF-RECOVERY-01: margem sobre timeout operacional TEF (120s) + buffer.
            timeout: 150000,
            success: function(response) {
                try {
                    if (!response || typeof response !== 'object') {
                        vendaEmProcessamento = false;
                        if (tefInformada && ModalTef && typeof ModalTef.notificar === 'function') {
                            ModalTef.notificar({ tipo: 'FALHA_VENDA', fonte: 'local' });
                        }
                        showNotification('Resposta inválida ao finalizar a venda.', 'danger');
                        return;
                    }

                    const vendaId = response.venda_id || response.id || response.vendaId || response.venda?.id;
                    const statusPagamento = response.status_pagamento;
                    const vendaQuitada = pdvVendaRespostaQuitada(response);
                    const tefVinculo = response.tef_transacao_id
                        || payload?.tef_transacao_id
                        || pagamentoFiscalAtual?.transacao_id
                        || pagamentoFiscalAtual?.tef_transacao_id
                        || null;

                    if (!vendaId) {
                        vendaEmProcessamento = false;
                        console.error('Resposta da venda sem ID:', response);
                        if (tefInformada && ModalTef && typeof ModalTef.notificar === 'function') {
                            ModalTef.notificar({ tipo: 'FALHA_VENDA', fonte: 'local' });
                        }
                        showNotification('Venda finalizada, mas não foi possível localizar o ID da venda.', 'danger');
                        return;
                    }

                    if (tefInformada && ModalTef && typeof ModalTef.notificar === 'function') {
                        if (tefVinculo) {
                            ModalTef.notificar({
                                tipo: 'TEF_VINCULADO',
                                vendaId,
                                tefVinculada: true,
                                fonte: 'local'
                            });
                            ModalTef.notificar({
                                tipo: 'VENDA_CONCLUIDA',
                                vendaId,
                                tefVinculada: true,
                                fonte: 'local'
                            });
                        } else {
                            ModalTef.notificar({ tipo: 'FALHA_VENDA', vendaId, fonte: 'local' });
                        }
                    }
                    // Fecha TEF imediatamente — não esperar 700ms (corrida com NFC-e deixa overlay).
                    try {
                        if (ModalTef && typeof ModalTef.encerrar === 'function') {
                            ModalTef.encerrar();
                        }
                    } catch (_) { /* ignore */ }

                    refletirPrecosAtualizadosNoCatalogoPdv(payload.itens);

                    if (statusPagamento === 'aguardando_nao_fiscal' && !vendaQuitada) {
                        // 2ª etapa legítima: fiscal confirmado, não fiscal ainda pendente
                        if (Number(dados.valor_fiscal || 0) > 0) {
                            handoffNaoFiscal = true;
                            iniciarFluxoPosVendaComNaoFiscal(vendaId, {
                                emitirFiscal: Boolean(dados.emitir_fiscal),
                                pagamentosCheckout: Array.isArray(payload.pagamentos) && payload.pagamentos.length
                                    ? payload.pagamentos
                                    : (Array.isArray(dados.pagamentos) ? dados.pagamentos : pagamentosMistos)
                            });
                            return;
                        }

                        vendaEmProcessamento = false;
                        pagamentoFiscalAtual = null;
                        imprimirCupomNaoFiscal(vendaId, {
                            ...payload,
                            itens: itensParaCupom
                        }, total, desconto, { automatico: true });
                        encerrarPosVendaUmaVez();
                        showNotification('Venda não fiscal finalizada com sucesso.', 'success');
                        return;
                    }

                    // status quitada (ou outro): NÃO abre modal de não fiscal
                    // Parte não fiscal (valor_nao_fiscal > 0) NÃO mantém o PDV aberto se já quitou.
                    vendaEmProcessamento = false;
                    pagamentoFiscalAtual = null;

                    const vendaQuitadaCompletamente = !vendaPrazoInfo && vendaQuitada;

                    encerrarPosVendaUmaVez();
                    if (vendaQuitadaCompletamente && dados.emitir_fiscal) {
                        setTimeout(
                            () => processarFiscalPosPagamentoPosVenda(vendaId, response),
                            120
                        );
                    } else if (vendaQuitadaCompletamente || vendaPrazoInfo) {
                        imprimirCupomNaoFiscal(vendaId, {
                            ...payload,
                            itens: itensParaCupom
                        }, total, desconto, { automatico: true });
                    }
                    showNotification('Venda finalizada com sucesso.', 'success');
                } catch (erroSucesso) {
                    console.error('Erro ao processar resposta da venda:', erroSucesso);
                    if (!handoffNaoFiscal) {
                        vendaEmProcessamento = false;
                    }
                    showNotification(erroSucesso.message || 'Erro ao processar finalização da venda.', 'danger');
                }
            },
            error: function(xhr, textStatus) {
                if (xhr && xhr.status === 409 && xhr.responseJSON?.pode_continuar) {
                    const aviso = xhr.responseJSON.aviso || 'Cliente possui débitos em aberto.';
                    const totalEmAberto = Number(xhr.responseJSON.total_em_aberto || 0);
                    const parcelasVencidas = Number(xhr.responseJSON.parcelas_vencidas || 0);

                    mostrarModalAvisoDebitoCliente(aviso, totalEmAberto, parcelasVencidas, function() {
                        payload.forcar = true;
                        enviarVenda(payload);
                    }, function() {
                        vendaEmProcessamento = false;
                    });
                    return;
                }

                vendaEmProcessamento = false;
                if (tefInformada && ModalTef && typeof ModalTef.notificar === 'function') {
                    ModalTef.notificar({ tipo: 'FALHA_VENDA', fonte: 'local' });
                }

                if (textStatus === 'timeout') {
                    showNotification(
                        'Tempo esgotado ao finalizar a venda. Verifique no histórico se a venda foi registrada antes de tentar novamente.',
                        'danger'
                    );
                    return;
                }

                if (textStatus === 'abort') {
                    showNotification('Requisição de finalização cancelada.', 'warning');
                    return;
                }

                if (!xhr || xhr.status === 0) {
                    showNotification('Falha de rede ao finalizar a venda. Tente novamente.', 'danger');
                    return;
                }

                showNotification(xhr.responseJSON?.error || 'Erro ao finalizar a venda.', 'danger');
            }
        });
    }

    enviarVenda(dados);
}

function finalizarPosVenda() {
    limparChaveIdempotenciaVenda();
    carrinho = [];
    formaPagamentoSelecionada = null;
    formaPagamentoSelecionadaPDV = null;
    parcelasCreditoSelecionadasPDV = 1;
    clienteSelecionado = null;
    vendaPrazoInfo = null;
    resetarContextoNovaVendaPdv();
    pagamentosMistos = [];
    supervisorAuthToken = null;
    pdvEmitirFiscalNaVenda = null;
    valorRecebidoDinheiroPDV = null;
    vendaEmProcessamento = false;
    // Derruba TEF/parcelas/recebimento/backdrop — causa real do PDV sem clique pós-venda.
    pdvEncerrarCamadaModaisPosVenda();
    setTimeout(() => pdvForcarUiClicavelSeOrfao('pos-venda'), 200);
    setTimeout(() => pdvForcarUiClicavelSeOrfao('pos-venda-tardio'), 900);
    if (window.TefIdempotencia && typeof window.TefIdempotencia.marcarNovaVenda === 'function') {
        window.TefIdempotencia.marcarNovaVenda();
    }
    window.pdvTipoVenda = 'BALCAO';
    $('#descontoPdv').val(0);
    $('#formaPagamentoPdv').val('');
    $('#valorRecebidoPDV').val('');
    $('#trocoPDV').text('R$ 0,00');
    aoAlterarFormaPagamento();
    removerClienteSelecionado();
    atualizarCarrinho();
    focarCampoCodigo({ limpar: true });

    $.ajax({
        url: urlProdutosPdv(),
        method: 'GET',
        cache: false,
        success: function(produtos) {
            definirCatalogoPdv(produtos);
        }
    });

    if (typeof loadVendas === 'function' && typeof currentPage !== 'undefined' && currentPage === 'vendas') {
        loadVendas();
    }

    // DESTAXA-CPF-07 — nova venda não oferece CPF automaticamente (use F5).
}

async function cancelarVendaAtual() {
    if (carrinho.length === 0) {
        resetarContextoNovaVendaPdv();
        if (window.PdvVendaEntrega && typeof PdvVendaEntrega.estaConfigurada === 'function'
            && PdvVendaEntrega.estaConfigurada()
            && typeof PdvVendaEntrega.limparEstadoEntregaUi === 'function') {
            PdvVendaEntrega.limparEstadoEntregaUi();
            showNotification('Estado de entrega limpo.', 'info');
            focarCampoCodigo({ limpar: true });
            return;
        }
        showNotification('Não há venda em andamento para cancelar.', 'info');
        focarCampoCodigo({ limpar: true });
        return;
    }

    if (!window.confirm('Tem certeza que deseja cancelar esta venda?')) return;

    // Cancelar pagamento fiscal se existir (TEF-17: só limpa se provedor confirmou)
    if (pagamentoFiscalAtual && pagamentoFiscalAtual.transacao_id) {
        try {
            const enviarCancelamento = async (senhaAdmin) => {
                const payload = {
                    transacao_id: pagamentoFiscalAtual.transacao_id,
                    motivo: 'Cancelamento operador'
                };
                if (senhaAdmin) payload.senha_admin = senhaAdmin;

                const response = await fetch(`${API_URL}/tef/cancelar`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Authorization: `Bearer ${localStorage.getItem('token') || ''}`
                    },
                    body: JSON.stringify(payload)
                });
                const data = await response.json().catch(() => ({}));
                return { response, data };
            };

            let { response: cancelResp, data: cancelJson } = await enviarCancelamento();
            if (cancelResp.status === 403 && cancelJson?.requer_senha_admin === true) {
                if (typeof window.solicitarSenhaAdministrador !== 'function') {
                    showNotification('Não foi possível solicitar autorização administrativa. A venda foi mantida.', 'danger');
                    return;
                }

                let senhaAdmin;
                try {
                    senhaAdmin = await window.solicitarSenhaAdministrador({
                        titulo: 'Autorização para cancelar pagamento TEF',
                        mensagem: 'Informe a senha de um administrador para continuar.'
                    });
                } catch (authError) {
                    if (authError?.message === 'Operação cancelada.') {
                        showNotification('Autorização cancelada. A venda foi mantida.', 'info');
                        return;
                    }
                    throw authError;
                }

                ({ response: cancelResp, data: cancelJson } = await enviarCancelamento(senhaAdmin));
            }

            if (!cancelResp.ok) {
                const acessoNegado = cancelResp.status === 401 || cancelResp.status === 403;
                showNotification(
                    acessoNegado
                        ? 'Acesso negado. O pagamento TEF não foi cancelado e a venda foi mantida.'
                        : cancelJson?.error || 'Falha ao solicitar cancelamento TEF. A venda foi mantida.',
                    acessoNegado ? 'warning' : 'danger'
                );
                return;
            }

            if (cancelJson && cancelJson.sucesso === true && cancelJson.cancelConfirmed !== false) {
                console.log('Pagamento fiscal cancelado pelo operador');
                pagamentoFiscalAtual = null;
            } else {
                showNotification(
                    cancelJson?.mensagem
                      || 'TEF não confirmou o cancelamento. A transação permanece rastreável e a venda foi mantida.',
                    'warning'
                );
                // TEF-25: oferecer EST mock/bloqueado sem cancelar a venda em andamento.
                if (typeof abrirEstornoTefPdv === 'function' && pagamentoFiscalAtual?.transacao_id) {
                    const abrir = window.confirm(
                        'Estorno real Destaxa está bloqueado para homologação.\nAbrir fluxo EST mockado (não cancela a venda)?'
                    );
                    if (abrir) {
                        (typeof abrirEstornoTefPdvSeguro === 'function'
                          ? abrirEstornoTefPdvSeguro
                          : abrirEstornoTefPdv)(null, { tefTransacaoId: pagamentoFiscalAtual.transacao_id });
                    }
                }
                return;
            }
        } catch (cancelError) {
            console.error('Erro ao cancelar Recebimento A:', cancelError);
            showNotification('Falha ao solicitar cancelamento TEF. A venda foi mantida e a transação não foi marcada como estornada.', 'warning');
            return;
        }
    }

    const vendaAguardando = Number(window.__pdvVendaAguardandoTefId || 0);
    autorizarFechamentoModalRecebimentoPdv();
    limparSessaoPagamentoSequencialPdv();
    fecharModalPagamentoPdvSeAberto();
    carrinho = [];
    formaPagamentoSelecionada = null;
    clienteSelecionado = null;
    vendaPrazoInfo = null;
    resetarContextoNovaVendaPdv();
    if (vendaAguardando > 0 && typeof cancelarVendaAguardandoTefPdv === 'function') {
        cancelarVendaAguardandoTefPdv(vendaAguardando).catch(() => {});
    }
    if (window.TefIdempotencia && typeof window.TefIdempotencia.marcarNovaVenda === 'function') {
        window.TefIdempotencia.marcarNovaVenda();
    }
    $('#descontoPdv').val(0);
    $('#formaPagamentoPdv').val('');
    $('#valorRecebidoPDV').val('');
    $('#trocoPDV').text('R$ 0,00');
    valorRecebidoDinheiroPDV = null;
    aoAlterarFormaPagamento();
    removerClienteSelecionado();
    if (window.PdvVendaEntrega && typeof PdvVendaEntrega.limparEstadoEntregaUi === 'function') {
        PdvVendaEntrega.limparEstadoEntregaUi();
    }
    atualizarCarrinho();
    focarCampoCodigo({ limpar: true });
    limparVendaAbertaPersistidaPdv();
    showNotification('Venda cancelada.', 'info');
}

function emitirNFCeVenda(vendaId) {
    if (!vendaId) {
        console.error('emitirNFCeVenda chamado sem vendaId');
        limparModaisTravados();
        showNotification('Erro: ID da venda não encontrado para emitir NFC-e.', 'danger');
        return;
    }

    $.ajax({
        url: `${API_URL}/fiscal/emitir/venda/${vendaId}`,
        method: 'POST',
        timeout: 180000,

        success: function(response) {
            console.log('Retorno NFC-e:', response);

            const modalProcessando = document.getElementById('processandoNFCeModal');
            if (modalProcessando) {
                const instancia = bootstrap.Modal.getInstance(modalProcessando);
                if (document.activeElement) {
                    document.activeElement.blur();
                }
                if (instancia) {
                    try { instancia.hide(); } catch (_) { /* ignore */ }
                    try { instancia.dispose(); } catch (_) { /* ignore */ }
                }
                modalProcessando.remove();
            }

            limparModaisTravados(true);
            // NÃO limpar forçado em delay: mataria erroNFCe / cupom aberto em seguida.

            if (response?.status === 'sem_itens_fiscais') {
                showNotification(
                    response.message || 'Venda sem itens fiscais. NFC-e não necessária.',
                    'info'
                );
                setTimeout(() => pdvForcarUiClicavelSeOrfao('nfce-sem-itens'), 300);
                return;
            }

            if (!fiscalAutorizadaParaImpressao(response)) {
                const mensagem = response?.message || 'NFC-e não autorizada pela SEFAZ.';
                showNotification(mensagem, 'danger');
                mostrarModalErroNFCe(vendaId, mensagem);
                return;
            }

            showNotification('NFC-e autorizada pela SEFAZ!', 'success');
            imprimirDANFEFiscal(vendaId, { automatico: true })
                .catch(() => {})
                .finally(() => {
                    setTimeout(() => pdvForcarUiClicavelSeOrfao('nfce-ok'), 400);
                });
        },

        error: function(xhr) {
            console.error('Erro ao emitir NFC-e:', xhr);

            const modalProcessando = document.getElementById('processandoNFCeModal');
            if (modalProcessando) {
                const instancia = bootstrap.Modal.getInstance(modalProcessando);
                if (document.activeElement) {
                    document.activeElement.blur();
                }
                if (instancia) {
                    try { instancia.hide(); } catch (_) { /* ignore */ }
                    try { instancia.dispose(); } catch (_) { /* ignore */ }
                }
                modalProcessando.remove();
            }

            limparModaisTravados(true);

            const mensagem =
                xhr.responseJSON?.erro ||
                xhr.responseJSON?.error ||
                xhr.responseJSON?.message ||
                xhr.responseText ||
                'NFC-e não autorizada pela SEFAZ.';

            showNotification(mensagem, 'danger');
            mostrarModalErroNFCe(vendaId, mensagem);
        }
    });
}

function mostrarModalErroNFCe(vendaId, mensagem) {
    $('#modal-container').html(`
        <div class="modal fade" id="erroNFCeModal" tabindex="-1">
            <div class="modal-dialog modal-dialog-centered">
                <div class="modal-content border-0 shadow">
                    <div class="modal-header bg-danger text-white">
                        <h5 class="modal-title">
                            <i class="fas fa-triangle-exclamation me-2"></i>
                            NFC-e não autorizada
                        </h5>
                        <button type="button" class="btn-close btn-close-white" data-bs-dismiss="modal"></button>
                    </div>

                    <div class="modal-body text-center">
                        <p>
                            A venda <strong>#${vendaId}</strong> foi finalizada, mas a NFC-e não foi autorizada.
                        </p>

                        <div class="alert alert-danger text-start">
                            ${escapeHtml(mensagem)}
                        </div>

                        <div class="d-grid gap-2">
                            <button class="btn btn-warning" onclick="emitirNFCeVenda(${vendaId})">
                                <i class="fas fa-rotate-right me-2"></i>
                                Tentar emitir novamente
                            </button>

                            <button class="btn btn-outline-secondary" onclick="fecharModalErroNFCe()">
                                Fechar
                            </button>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    `);

    const modalEl = document.getElementById('erroNFCeModal');
    const modal = new bootstrap.Modal(modalEl);
    modal.show();
}

function mostrarModalImpressaoFiscal(vendaId, fiscalResponse = {}) {
    const chaveAcesso =
        fiscalResponse.chave_acesso ||
        fiscalResponse.chaveAcesso ||
        fiscalResponse.chave ||
        '';

    const protocolo =
        fiscalResponse.protocolo ||
        fiscalResponse.nProt ||
        fiscalResponse.numero_protocolo ||
        '';

    $('#modal-container').html(`
        <div class="modal fade" id="impressaoFiscalModal" tabindex="-1">
            <div class="modal-dialog modal-dialog-centered">
                <div class="modal-content border-0 shadow">
                    <div class="modal-header bg-success text-white">
                        <h5 class="modal-title">
                            <i class="fas fa-check-circle me-2"></i>
                            NFC-e Emitida
                        </h5>
                        <button type="button" class="btn-close btn-close-white" data-bs-dismiss="modal"></button>
                    </div>

                    <div class="modal-body text-center">
                        <p class="mb-2">
                            A NFC-e da venda <strong>#${vendaId}</strong> foi enviada para a SEFAZ.
                        </p>

                        ${chaveAcesso ? `
                            <p class="small mb-1">
                                <strong>Chave:</strong><br>
                                ${escapeHtml(chaveAcesso)}
                            </p>
                        ` : ''}

                        ${protocolo ? `
                            <p class="small mb-3">
                                <strong>Protocolo:</strong><br>
                                ${escapeHtml(protocolo)}
                            </p>
                        ` : ''}

                        <div class="d-grid gap-2">
                            <button class="btn btn-success btn-lg" onclick="imprimirDANFEFiscal(${vendaId})">
                                <i class="fas fa-print me-2"></i>
                                Imprimir Cupom Fiscal
                            </button>

                            <button class="btn btn-sm btn-secondary" onclick="verResumoVendaFiscalTEF(${vendaId})">
                                Resumo
                            </button>

                            <button class="btn btn-outline-secondary" data-bs-dismiss="modal">
                                Fechar
                            </button>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    `);

    const modalEl = document.getElementById('impressaoFiscalModal');
    const modal = new bootstrap.Modal(modalEl);
    modal.show();
}

async function mostrarModalProcessandoNFCe(vendaId) {
    // TEF ainda aberto engole o PDV depois da NFC-e — encerra antes.
    try {
        const ModalTef = window.PdvTefProcessamentoModal;
        if (ModalTef && typeof ModalTef.encerrar === 'function') ModalTef.encerrar();
    } catch (_) { /* ignore */ }
    const tefEl = document.getElementById('pdv-tef-processamento-modal');
    if (tefEl) {
        tefEl.classList.remove('show', 'showing');
        tefEl.style.display = 'none';
    }

    // Limpar modais anteriores
    $('#modal-container').empty();

    // Remover qualquer backdrop existente
    $('.modal-backdrop').remove();
    $('body').removeClass('modal-open').css('overflow', '').css('padding-right', '');

    $('#modal-container').html(`
        <div class="modal fade" id="processandoNFCeModal" tabindex="-1" data-bs-backdrop="static" data-bs-keyboard="false">
            <div class="modal-dialog modal-dialog-centered">
                <div class="modal-content border-0 shadow">
                    <div class="modal-header bg-primary text-white">
                        <h5 class="modal-title">
                            <i class="fas fa-file-invoice me-2"></i>
                            Emitindo NFC-e
                        </h5>
                    </div>

                    <div class="modal-body text-center">
                        <div class="spinner-border text-primary mb-3" role="status" style="width: 3rem; height: 3rem;"></div>

                        <h5 class="mb-2">Venda #${vendaId}</h5>
                        
                        <p class="text-muted mb-2">
                            <strong>Enviando NFC-e para a SEFAZ...</strong>
                        </p>
                        
                        <div class="alert alert-info mt-3 mb-0">
                            <small>
                                <i class="fas fa-info-circle me-1"></i>
                                Este processo pode levar alguns segundos.<br>
                                Por favor, aguarde e não feche esta janela.
                            </small>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    `);

    const modalEl = document.getElementById('processandoNFCeModal');
    const modal = new bootstrap.Modal(modalEl);
    
    // Forçar exibição do modal
    setTimeout(() => {
        modal.show();
    }, 100);
}

// Impressão fiscal/não fiscal: ver frontend/shared/js/fiscalImpressao.js

/**
 * Recebimento é movido de #modal-container → body. Sem remoção explícita,
 * a próxima abertura cria outro #modalPagamentoPDV e getElementById pega o
 * fantasma (oculto), deixando atalhos/ESC/TEF no modal errado.
 */
function pdvObterModalRecebimentoEl() {
    const todos = Array.from(document.querySelectorAll('#modalPagamentoPDV'));
    if (!todos.length) return null;
    const aberto = todos.find((el) => el.classList.contains('show'));
    return aberto || todos[todos.length - 1] || null;
}

function pdvRemoverTodosModaisRecebimentoPdv(motivo) {
    const todos = Array.from(document.querySelectorAll('#modalPagamentoPDV'));
    if (!todos.length) return 0;
    todos.forEach((el) => {
        try {
            if (window.bootstrap && window.bootstrap.Modal) {
                const inst = window.bootstrap.Modal.getInstance(el);
                if (inst) {
                    try { inst.hide(); } catch (_) { /* ignore */ }
                    try { inst.dispose(); } catch (_) { /* ignore */ }
                }
            }
        } catch (_) { /* ignore */ }
        try { el.remove(); } catch (_) { /* ignore */ }
    });
    if (todos.length > 1) {
        console.warn('[PDV-UI] modais Recebimento duplicados removidos', {
            motivo: motivo || 'limpeza',
            qtd: todos.length
        });
    }
    return todos.length;
}

/** Remove só cópias ocultas de #modalPagamentoPDV (mantém a .show). */
function pdvRemoverModaisRecebimentoFantasmaPdv() {
    const todos = Array.from(document.querySelectorAll('#modalPagamentoPDV'));
    if (todos.length <= 1) return 0;
    let removidos = 0;
    const temAberto = todos.some((el) => el.classList.contains('show'));
    todos.forEach((el, idx) => {
        if (el.classList.contains('show')) return;
        // Se nenhum está .show, mantém o último e remove os anteriores.
        if (!temAberto && idx === todos.length - 1) return;
        try {
            if (window.bootstrap && window.bootstrap.Modal) {
                const inst = window.bootstrap.Modal.getInstance(el);
                if (inst) {
                    try { inst.dispose(); } catch (_) { /* ignore */ }
                }
            }
        } catch (_) { /* ignore */ }
        try { el.remove(); removidos += 1; } catch (_) { /* ignore */ }
    });
    if (removidos > 0) {
        console.warn('[PDV-UI] fantasma Recebimento removido', { removidos, restaram: document.querySelectorAll('#modalPagamentoPDV').length });
    }
    return removidos;
}

/** Modais do HTML estático / reutilizáveis — NUNCA remover do DOM. */
function pdvModalDevePermanecerNoDom(el) {
    if (!el) return false;
    const id = String(el.id || '');
    if (id === 'modalPrecoUnitarioPdv') return true;
    if (id === 'pdv-tef-processamento-modal') return true;
    // Qualquer modal fora do #modal-container e sem id efêmero conhecido.
    const efemeros = {
        modalPagamentoPDV: true,
        modalQuantidadeProduto: true,
        modalModoVendaProduto: true,
        modalParcelasCreditoPDV: true,
        processandoNFCeModal: true,
        erroNFCeModal: true
    };
    if (efemeros[id]) return false;
    try {
        if (el.closest && el.closest('#modal-container')) return false;
    } catch (_) { /* ignore */ }
    // Sem id efêmero e não está no container dinâmico → preservar (ex.: markup fixo).
    return true;
}

function pdvEsconderModalSemRemover(el) {
    if (!el) return;
    try {
        if (window.bootstrap && window.bootstrap.Modal) {
            const inst = window.bootstrap.Modal.getInstance(el);
            if (inst) {
                try { inst.hide(); } catch (_) { /* ignore */ }
                try { inst.dispose(); } catch (_) { /* ignore */ }
            }
        }
    } catch (_) { /* ignore */ }
    el.classList.remove('show', 'showing');
    el.style.display = 'none';
    el.setAttribute('aria-hidden', 'true');
    el.removeAttribute('aria-modal');
    el.removeAttribute('role');
}

/**
 * Remove backdrops órfãos. Com forcar=false, respeita modal ainda .show
 * (não arranca o backdrop do NFC-e/Recebimento aberto).
 * Com forcar=true: derruba overlays dinâmicos; modais estáticos só esconde.
 */
function limparModaisTravados(forcar) {
    if (pdvTefProgressoEmVoo()) {
        pdvReexibirProgressoTefSeEmVoo();
        return;
    }
    // Duplicata oculta no body mesmo com Recebimento .show aberto.
    try { pdvRemoverModaisRecebimentoFantasmaPdv(); } catch (_) { /* ignore */ }

    if (!forcar && document.querySelector('.modal.show')) {
        return;
    }
    if (forcar) {
        // Recebimento no body sobrevive a #modal-container.empty() — remover de verdade.
        pdvRemoverTodosModaisRecebimentoPdv('limparModaisTravados');
        document.querySelectorAll('.modal').forEach((el) => {
            if (pdvModalDevePermanecerNoDom(el)) {
                pdvEsconderModalSemRemover(el);
                return;
            }
            try {
                if (window.bootstrap && window.bootstrap.Modal) {
                    const inst = window.bootstrap.Modal.getInstance(el);
                    if (inst) {
                        try { inst.hide(); } catch (_) { /* ignore */ }
                        try { inst.dispose(); } catch (_) { /* ignore */ }
                    }
                }
            } catch (_) { /* ignore */ }
            try {
                el.remove();
            } catch (_) {
                pdvEsconderModalSemRemover(el);
            }
        });
        try {
            $('#modal-container').empty();
        } catch (_) { /* ignore */ }
    } else {
        // Modal sem .show mas ainda display:block = overlay invisível.
        document.querySelectorAll('.modal').forEach((el) => {
            if (el.classList.contains('show')) return;
            const disp = el.style.display || '';
            if (disp === 'block' || disp === '') {
                try {
                    const cs = window.getComputedStyle(el);
                    if (cs && cs.display === 'block') {
                        el.style.display = 'none';
                        el.classList.remove('showing');
                    }
                } catch (_) { /* ignore */ }
            }
        });
    }
    document.querySelectorAll('.modal-backdrop').forEach((backdrop) => backdrop.remove());
    document.body.classList.remove('modal-open');
    document.body.style.removeProperty('overflow');
    document.body.style.removeProperty('padding-right');
    document.body.style.removeProperty('pointer-events');
}

/** Seguro: se não há modal .show, remove qualquer overlay que engole clique. */
function pdvForcarUiClicavelSeOrfao(motivo) {
    try {
        if (pdvTefProgressoEmVoo()) {
            pdvReexibirProgressoTefSeEmVoo();
            return false;
        }
        try { pdvRemoverModaisRecebimentoFantasmaPdv(); } catch (_) { /* ignore */ }
        const abertos = document.querySelectorAll('.modal.show');
        const backs = document.querySelectorAll('.modal-backdrop');
        if (abertos.length > 0) return false;

        let fantasma = false;
        document.querySelectorAll('.modal').forEach((el) => {
            try {
                if (window.getComputedStyle(el).display === 'block') fantasma = true;
            } catch (_) { /* ignore */ }
        });
        const bodyTravado = document.body.classList.contains('modal-open')
            || Boolean(document.body.style.overflow === 'hidden')
            || Boolean(document.body.style.pointerEvents === 'none');

        if (backs.length === 0 && !bodyTravado && !fantasma) return false;

        console.warn('[PDV-UI] overlay órfão removido', {
            motivo: motivo || 'guarda',
            backs: backs.length,
            fantasma,
            bodyTravado
        });
        limparModaisTravados(true);
        return true;
    } catch (_) {
        return false;
    }
}

/**
 * TEF modal "fantasma" (sem .show ou display:none residual) em cima do Recebimento
 * engole clique no Cancelar/formas. Remove só o TEF, preserva Recebimento.
 */
function pdvRemoverModalTefFantasmaSobreRecebimento(motivo) {
    try {
        const receb = (typeof pdvObterModalRecebimentoEl === 'function'
            ? pdvObterModalRecebimentoEl()
            : document.getElementById('modalPagamentoPDV'));
        const tefEl = document.getElementById('pdv-tef-processamento-modal');
        if (!receb || !receb.classList.contains('show') || !tefEl) return false;

        const tefShow = tefEl.classList.contains('show');
        let tefVisivel = tefShow;
        try {
            const cs = window.getComputedStyle(tefEl);
            tefVisivel = tefShow || (cs && cs.display !== 'none' && cs.visibility !== 'hidden');
        } catch (_) { /* ignore */ }

        // Cobrança real: o recebimento é reanexado no body e cobria o TEF.
        // Sobe o modal em vez de tratá-lo como fantasma.
        const ModalTef = window.PdvTefProcessamentoModal;
        const snap = ModalTef && typeof ModalTef.snapshot === 'function' ? ModalTef.snapshot() : null;
        const tefAtivo = Boolean(snap && !snap.concluido && !snap.permitirNovaTentativa
            && !snap.autorizacaoNaoIniciada);
        if (pdvTefProgressoEmVoo() || (tefAtivo && (tefShow || tefVisivel))) {
            tefEl.style.zIndex = '1080';
            if (tefEl.parentElement) tefEl.parentElement.appendChild(tefEl);
            const backs = document.querySelectorAll('.modal-backdrop');
            const ultimo = backs.length ? backs[backs.length - 1] : null;
            if (ultimo) ultimo.style.zIndex = '1070';
            if (typeof window.PdvTefProcessamentoModal?.reexibir === 'function') {
                try { window.PdvTefProcessamentoModal.reexibir(); } catch (_) { /* ignore */ }
            }
            return false;
        }

        // Fantasma: TEF no DOM enquanto Recebimento é o modal útil.
        if (!tefAtivo) {
            try {
                if (ModalTef && typeof ModalTef.encerrar === 'function') ModalTef.encerrar();
            } catch (_) { /* ignore */ }
            tefEl.classList.remove('show', 'showing');
            tefEl.style.display = 'none';
            tefEl.setAttribute('aria-hidden', 'true');
            tefEl.removeAttribute('aria-modal');
            try {
                if (window.bootstrap && window.bootstrap.Modal) {
                    const inst = window.bootstrap.Modal.getInstance(tefEl);
                    if (inst && typeof inst.dispose === 'function') inst.dispose();
                }
            } catch (_) { /* ignore */ }
            const backs = Array.from(document.querySelectorAll('.modal-backdrop'));
            if (backs.length > 1) backs.slice(1).forEach((b) => b.remove());
            window.__tefPagamentoEmAndamento = false;
            console.warn('[PDV-UI] TEF fantasma removido sobre Recebimento', { motivo: motivo || 'guarda' });
            return true;
        }
        return false;
    } catch (_) {
        return false;
    }
}

function pdvInstalarGuardaUiClicavel() {
    if (window.__pdvGuardaUiIntervalo) return;
    window.__pdvGuardaUiIntervalo = setInterval(() => {
        if (typeof currentPage !== 'undefined' && currentPage !== 'pdv') return;
        pdvRemoverModalTefFantasmaSobreRecebimento('interval');
        try { pdvLimparUiOperacionalTravada('interval'); } catch (_) { /* ignore */ }
        pdvForcarUiClicavelSeOrfao('interval');
    }, 1200);
    // Emergência no console do PDV: pdvForcarUiClicavel()
    window.pdvForcarUiClicavel = function () {
        try { pdvRemoverModaisRecebimentoFantasmaPdv(); } catch (_) { /* ignore */ }
        try { pdvRemoverModalTefFantasmaSobreRecebimento('manual'); } catch (_) { /* ignore */ }
        limparModaisTravados(true);
        return pdvForcarUiClicavelSeOrfao('manual') || true;
    };
    window.pdvObterModalRecebimentoEl = pdvObterModalRecebimentoEl;
    window.pdvRemoverModaisRecebimentoFantasmaPdv = pdvRemoverModaisRecebimentoFantasmaPdv;
}

/**
 * Após PIX/cartão negado/cancelado: derruba modal TEF + backdrop órfão.
 * O caminho unitário só fazia showNotification e deixava overlay invisível.
 */
/** Reativa ESC/1–5 no Recebimento depois de erro TEF (atalhos costumam morrer no desfecho). */
function reativarAtalhosRecebimentoSeAbertoPdv() {
    const modalPag = (typeof pdvObterModalRecebimentoEl === 'function'
        ? pdvObterModalRecebimentoEl()
        : document.getElementById('modalPagamentoPDV'));
    if (!modalPag || !modalPag.classList.contains('show')) return false;
    const sequencial = Boolean(pdvSessaoPagamentoSequencial);
    try {
        anexarAtalhosModalRecebimentoPdv({
            sequencial,
            aoCancelar: function () {
                try {
                    if (sequencial
                        && window.PdvRecebimentoSequencialUi
                        && typeof window.PdvRecebimentoSequencialUi.cancelarTela === 'function') {
                        window.PdvRecebimentoSequencialUi.cancelarTela();
                        return;
                    }
                } catch (_) { /* ignore */ }
                autorizarFechamentoModalRecebimentoPdv();
                fecharModalPagamentoPdvSeAberto();
            }
        });
        return true;
    } catch (_) {
        return false;
    }
}

function pdvDestravarUiAposDesfechoTef() {
    // Pagamento TEF rodou nesta sessão → próxima abertura libera PIX otimista.
    try {
        pdvTefHabilitadoCache = { valor: true, em: Date.now() };
        if (typeof window.PdvPagamentoSequencialEletronico?.resolverDisponibilidadePixSequencial === 'function') {
            pdvSeqPixDisponibilidadeCache = window.PdvPagamentoSequencialEletronico
                .resolverDisponibilidadePixSequencial({ tefHabilitado: true });
        }
    } catch (_) { /* ignore */ }

    try {
        const ModalTef = window.PdvTefProcessamentoModal;
        if (ModalTef && typeof ModalTef.encerrar === 'function') {
            ModalTef.encerrar();
        } else if (ModalTef && typeof ModalTef.fechar === 'function') {
            ModalTef.fechar(true);
        }
    } catch (_) { /* ignore */ }

    const tefEl = document.getElementById('pdv-tef-processamento-modal');
    if (tefEl) {
        tefEl.classList.remove('show', 'showing');
        tefEl.style.display = 'none';
        tefEl.setAttribute('aria-hidden', 'true');
        tefEl.removeAttribute('aria-modal');
        try {
            if (window.bootstrap && window.bootstrap.Modal) {
                const inst = window.bootstrap.Modal.getInstance(tefEl);
                if (inst && typeof inst.dispose === 'function') inst.dispose();
            }
        } catch (_) { /* ignore */ }
    }

    // Overlay interno de valor (após falha) também engole ESC/clique.
    try {
        if (typeof fecharPainelValorPagamentoSequencialPdv === 'function') {
            fecharPainelValorPagamentoSequencialPdv();
        }
    } catch (_) { /* ignore */ }

    window.__tefPagamentoEmAndamento = false;
    window.__pdvCancelarTentativaTefEmAndamento = false;
    vendaEmProcessamento = false;
    try {
        if (pdvSessaoPagamentoSequencial
            && typeof pdvSessaoPagamentoSequencial.visao === 'function'
            && pdvSessaoPagamentoSequencial.visao().emCurso === true
            && typeof pdvSessaoPagamentoSequencial.liberarProcessamentoSemRegistrar === 'function') {
            pdvSessaoPagamentoSequencial.liberarProcessamentoSemRegistrar();
            const UiSeq = window.PdvRecebimentoSequencialUi;
            if (UiSeq && typeof UiSeq.atualizarPainel === 'function') {
                UiSeq.atualizarPainel(pdvSessaoPagamentoSequencial.visao());
            }
        }
    } catch (_) { /* ignore */ }

    try { pdvRemoverModaisRecebimentoFantasmaPdv(); } catch (_) { /* ignore */ }
    const modalPag = (typeof pdvObterModalRecebimentoEl === 'function'
        ? pdvObterModalRecebimentoEl()
        : document.getElementById('modalPagamentoPDV'));
    const recebimentoAberto = modalPag && modalPag.classList.contains('show');
    try {
        const backdrops = Array.from(document.querySelectorAll('.modal-backdrop'));
        if (recebimentoAberto) {
            // Mantém 1 backdrop do recebimento; remove órfãos do TEF.
            backdrops.slice(1).forEach((b) => b.remove());
            document.body.classList.add('modal-open');
            document.body.style.removeProperty('pointer-events');
            reativarAtalhosRecebimentoSeAbertoPdv();
            try { pdvRemoverModalTefFantasmaSobreRecebimento('desfecho-tef'); } catch (_) { /* ignore */ }
        } else if (typeof limparModaisTravados === 'function') {
            limparModaisTravados(true);
            // Delay só órfão — forçar de novo mata Recebimento/NFC-e abertos depois.
            setTimeout(() => pdvForcarUiClicavelSeOrfao('desfecho-tef-50'), 50);
            setTimeout(() => pdvForcarUiClicavelSeOrfao('desfecho-tef-400'), 400);
        } else {
            backdrops.forEach((b) => b.remove());
            document.body.classList.remove('modal-open');
            document.body.style.removeProperty('overflow');
            document.body.style.removeProperty('padding-right');
        }
    } catch (_) { /* ignore */ }
}

/**
 * Pós-venda: derruba TEF + parcelas + recebimento + overlay de valor.
 * Sem isso o PDV fica “morto” (cliques não respondem) até sair/voltar do módulo.
 */
function pdvEncerrarCamadaModaisPosVenda() {
    try {
        const ModalTef = window.PdvTefProcessamentoModal;
        if (ModalTef && typeof ModalTef.encerrar === 'function') {
            ModalTef.encerrar();
        }
    } catch (_) { /* ignore */ }

    const tefEl = document.getElementById('pdv-tef-processamento-modal');
    if (tefEl) {
        tefEl.classList.remove('show', 'showing');
        tefEl.style.display = 'none';
        tefEl.setAttribute('aria-hidden', 'true');
        tefEl.removeAttribute('aria-modal');
        try {
            if (window.bootstrap && window.bootstrap.Modal) {
                const inst = window.bootstrap.Modal.getInstance(tefEl);
                if (inst && typeof inst.dispose === 'function') inst.dispose();
            }
        } catch (_) { /* ignore */ }
    }

    try {
        $('#modalParcelasCreditoPDV').modal('hide');
        $('#modalParcelasCreditoPDV').remove();
    } catch (_) { /* ignore */ }

    try {
        if (typeof fecharPainelValorPagamentoSequencialPdv === 'function') {
            fecharPainelValorPagamentoSequencialPdv();
        }
    } catch (_) { /* ignore */ }

    try {
        if (typeof autorizarFechamentoModalRecebimentoPdv === 'function') {
            autorizarFechamentoModalRecebimentoPdv();
        }
        if (typeof fecharModalPagamentoPdvSeAberto === 'function') {
            fecharModalPagamentoPdvSeAberto();
        }
    } catch (_) { /* ignore */ }

    try {
        if (typeof removerAtalhosModalRecebimentoPdv === 'function') {
            removerAtalhosModalRecebimentoPdv();
        }
    } catch (_) { /* ignore */ }

    try {
        if (typeof limparSessaoPagamentoSequencialPdv === 'function') {
            limparSessaoPagamentoSequencialPdv();
        }
    } catch (_) { /* ignore */ }
    pdvSessaoPagamentoSequencial = null;
    window.__tefPagamentoEmAndamento = false;
    window.__pdvCancelarTentativaTefEmAndamento = false;

    // Limpeza forte só AGORA. Delayed = só órfãos (não matar NFC-e que abre em seguida).
    limparModaisTravados(true);
    setTimeout(() => pdvForcarUiClicavelSeOrfao('camada-posvenda-100'), 100);
    setTimeout(() => pdvForcarUiClicavelSeOrfao('camada-posvenda-800'), 800);
}

function fecharModalErroNFCe() {
    const modalEl = document.getElementById('erroNFCeModal');

    if (modalEl) {
        const instancia = bootstrap.Modal.getInstance(modalEl);
        if (document.activeElement) {
            document.activeElement.blur();
        }
        if (instancia) {
            try { instancia.hide(); } catch (_) { /* ignore */ }
            try { instancia.dispose(); } catch (_) { /* ignore */ }
        }
        modalEl.remove();
    }

    limparModaisTravados(true);
    setTimeout(() => pdvForcarUiClicavelSeOrfao('fechar-erro-nfce'), 200);
    setTimeout(() => pdvForcarUiClicavelSeOrfao('fechar-erro-nfce-tardio'), 600);
}

function abrirModalQuantidadeProduto(produto, callback, opcoes = {}) {
    try { pdvLimparUiOperacionalTravada('antes-quantidade'); } catch (_) { /* ignore */ }
    $('#modalQuantidadeProduto').remove();

    const vendaPorUnidade = tipoVendaEhUnidade(opcoes.tipo_venda ?? opcoes.modo_venda);
    const unidade = String(produto.unidade || 'UN').toUpperCase();
    const fracionado = vendaPorUnidade ? false : permiteQuantidadeDecimal(produto);

    const modalHtml = `
        <div class="modal fade" id="modalQuantidadeProduto" tabindex="-1">
            <div class="modal-dialog modal-sm modal-dialog-centered">
                <div class="modal-content">
                    <div class="modal-header py-2">
                        <h6 class="modal-title">Quantidade</h6>
                        <button type="button" class="btn-close" data-bs-dismiss="modal"></button>
                    </div>

                    <div class="modal-body">
                        <p class="mb-2 fw-bold">${escapeHtml(nomeExibicaoProdutoConsultaPdv(produto))}</p>

                        <label class="form-label">
                            ${vendaPorUnidade ? 'Quantidade' : (fracionado ? `Quantidade em ${unidade}` : 'Quantidade')}
                        </label>

                        <input 
                            type="${fracionado ? 'text' : 'number'}"
                            class="form-control form-control-lg"
                            id="inputQuantidadeProduto"
                            min="${fracionado ? '0.01' : '1'}"
                            step="${fracionado ? '0.001' : '1'}"
                            inputmode="${fracionado ? 'decimal' : 'numeric'}"
                            value="${fracionado ? '1,000' : '1'}"
                            placeholder="${vendaPorUnidade ? 'Ex: 5' : (fracionado ? 'Ex: 2,536' : 'Ex: 1')}"
                            autofocus
                        >

                        <small class="text-muted">
                            ${vendaPorUnidade
                                ? 'Exemplo: 5 unidades'
                                : (fracionado
                                    ? (unidadeEhKg(produto)
                                        ? 'Digite o peso exato. Ex.: 2,536 kg'
                                        : `Digite a quantidade exata em ${unidade}`)
                                    : 'Digite a quantidade vendida')}
                        </small>

                        ${vendaPorUnidade ? `
                        <div id="previewVendaUnidade" class="mt-3 p-2 bg-light rounded">
                            <div class="small text-muted mb-1">Estoque (KG):</div>
                            <div class="fw-semibold" id="previewVendaUnidadeKg">—</div>
                            <div class="small text-muted mt-2 mb-1">Valor da venda:</div>
                            <div class="fw-semibold text-success" id="previewVendaUnidadeValor">—</div>
                        </div>
                        ` : ''}
                    </div>

                    <div class="modal-footer py-2">
                        <button type="button" class="btn btn-secondary" data-bs-dismiss="modal">
                            Cancelar
                        </button>
                        <button type="button" class="btn btn-primary" id="btnConfirmarQuantidadeProduto">
                            Confirmar
                        </button>
                    </div>
                </div>
            </div>
        </div>
    `;

    $('body').append(modalHtml);

    const modalEl = document.getElementById('modalQuantidadeProduto');
    modalEl.style.zIndex = '1090';
    const modal = new bootstrap.Modal(modalEl);

    modal.show();
    try {
        const backs = document.querySelectorAll('.modal-backdrop');
        const ultimo = backs.length ? backs[backs.length - 1] : null;
        if (ultimo) ultimo.style.zIndex = '1085';
    } catch (_) { /* ignore */ }

    const focarInputQuantidade = () => {
        const input = document.getElementById('inputQuantidadeProduto');
        if (!input) return;
        input.focus({ preventScroll: true });
        try { input.select(); } catch (_) { /* ignore */ }
    };

    modalEl.addEventListener('shown.bs.modal', function onShown() {
        modalEl.removeEventListener('shown.bs.modal', onShown);
        // Após o focus trap do Bootstrap (que prioriza o btn-close)
        focarInputQuantidade();
        setTimeout(focarInputQuantidade, 50);
        setTimeout(focarInputQuantidade, 120);
        if (vendaPorUnidade) {
            atualizarPreviewVendaUnidadeModal(produto);
        }
    });

    if (vendaPorUnidade) {
        $('#inputQuantidadeProduto').off('input').on('input', function () {
            atualizarPreviewVendaUnidadeModal(produto);
        });
    }

    $('#btnConfirmarQuantidadeProduto').off('click').on('click', function () {
        confirmarQuantidadeProduto(produto, callback, modal, opcoes);
    });

    $('#inputQuantidadeProduto').off('keydown').on('keydown', function (e) {
        if (e.key === 'Enter') {
            e.preventDefault();
            e.stopPropagation();
            confirmarQuantidadeProduto(produto, callback, modal, opcoes);
        }
    });

    modalEl.addEventListener('hidden.bs.modal', function onHiddenQtd() {
        modalEl.removeEventListener('hidden.bs.modal', onHiddenQtd);
        const confirmou = modalEl.dataset.qtdConfirmada === '1';
        // Callback no mesmo handler: jQuery .remove() limpa handlers .one() e o item
        // nunca entrava no carrinho após Confirmar/Enter na quantidade.
        const pendente = modalEl._pdvQtdCallbackPendente;
        const qtdPendente = modalEl._pdvQtdValorPendente;
        modalEl._pdvQtdCallbackPendente = null;
        modalEl._pdvQtdValorPendente = null;
        $('#modalQuantidadeProduto').remove();
        if (confirmou && typeof pendente === 'function') {
            setTimeout(function () { pendente(qtdPendente); }, 80);
        } else if (!confirmou) {
            focarCampoCodigo({ limpar: true });
        }
    });
}

function confirmarQuantidadeProduto(produto, callback, modal, opcoes = {}) {
    let valor = $('#inputQuantidadeProduto').val();
    const tipoVenda = normalizarTipoVendaItem(opcoes);
    // BUGFIX 02 — nunca confirmar com quantidade vazia (padrão 1 / 1,000)
    if (!String(valor ?? '').trim()) {
        valor = tipoVendaEhUnidade(tipoVenda)
            ? '1'
            : (permiteQuantidadeDecimal(produto) ? '1,000' : '1');
        $('#inputQuantidadeProduto').val(valor);
    }
    const quantidade = tipoVendaEhUnidade(tipoVenda)
        ? Math.max(0, Math.round(Number(parseQuantidadePdv(valor) || 0)))
        : normalizarQuantidadePdv(parseQuantidadePdv(valor), produto);

    if (!quantidade || quantidade <= 0) {
        showNotification('Informe uma quantidade válida.', 'warning');
        $('#inputQuantidadeProduto').focus();
        return;
    }

    const quantidadeEstoque = obterQuantidadeEstoqueParaVenda(produto, quantidade, tipoVenda);
    if (tipoVendaEhUnidade(tipoVenda) && quantidadeEstoque <= 0) {
        showNotification('Peso médio da unidade não configurado para este produto.', 'warning');
        $('#inputQuantidadeProduto').focus();
        return;
    }

    if (produtoControlaEstoquePdv(produto) && !pdvNotificarEstoqueInsuficiente(produto, quantidadeEstoque)) {
        $('#inputQuantidadeProduto').focus();
        return;
    }

    if (document.activeElement) {
        document.activeElement.blur();
    }

    const modalEl = document.getElementById('modalQuantidadeProduto');
    if (modalEl) {
        modalEl.dataset.qtdConfirmada = '1';
        modalEl._pdvQtdCallbackPendente = callback;
        modalEl._pdvQtdValorPendente = quantidade;
    }

    modal.hide();
}

function abrirTelaPagamento() {
    // Alias preservado: fluxo balcão original (Sprint 2 não altera este caminho)
    return abrirTelaPagamentoBalcao();
}

let pdvPagamentoSequencialAtivoCache = null;
let pdvSessaoPagamentoSequencial = null;
/** COR-01 — disponibilidade PIX TEF na tela sequencial (cache por abertura). */
let pdvSeqPixDisponibilidadeCache = null;
let pdvSeqPixConsultaId = 0;

/**
 * COR-01/COR-02 — marca venda sequencial com eletrônico aprovado aguardando S3.
 * COR-02: também persiste hint não-autoritativo para rehidratação pós-F5.
 */
function marcarComposicaoSequencialEletronicaPendentePdv(vendaId) {
    const id = Number(vendaId);
    if (!Number.isInteger(id) || id <= 0) return;
    window.__pdvSeqAguardaConfirmacaoMultiTef = {
        ativo: true,
        vendaId: id,
        marcadoEm: new Date().toISOString(),
        fonte: 'runtime'
    };
    window.__pdvVendaAguardandoTefId = id;
    const Prot = window.PdvSeqMultiTefProtecao;
    if (Prot && typeof Prot.salvarHint === 'function') {
        Prot.salvarHint({ vendaId: id, origem: 'pagamento_sequencial_pdv' });
    }
}

/** Liberação da marca em memória — S3 após confirmação; COR-02 após cancelamento legítimo. */
function limparMarcaComposicaoSequencialEletronicaPdv() {
    window.__pdvSeqAguardaConfirmacaoMultiTef = null;
}

function limparProtecaoSequencialMultiTefAposCancelamentoPdv(vendaId) {
    const id = Number(vendaId);
    const marca = window.__pdvSeqAguardaConfirmacaoMultiTef;
    if (marca && marca.ativo && (!id || Number(marca.vendaId) === id)) {
        limparMarcaComposicaoSequencialEletronicaPdv();
    }
    const Prot = window.PdvSeqMultiTefProtecao;
    if (Prot && typeof Prot.limparHint === 'function') {
        const hint = Prot.lerHint && Prot.lerHint();
        if (!id || (hint && Number(hint.vendaId) === id) || !hint) {
            Prot.limparHint();
        }
    }
}

function obterBloqueioConfirmacaoLegadoSequencialPdv(vendaId) {
    const marca = window.__pdvSeqAguardaConfirmacaoMultiTef;
    const id = Number(vendaId);
    const sessaoEletronica = pdvSessaoPagamentoSequencial
        && typeof pdvSessaoPagamentoSequencial.temEletronicoConfirmado === 'function'
        && pdvSessaoPagamentoSequencial.temEletronicoConfirmado();
    if (sessaoEletronica) {
        const sessaoVid = pdvSessaoPagamentoSequencial.obterVendaId
            ? Number(pdvSessaoPagamentoSequencial.obterVendaId())
            : null;
        if (!id || !sessaoVid || id === sessaoVid) {
            return {
                bloqueado: true,
                codigo: 'SEQ_AGUARDA_CONFIRMACAO_MULTI_TEF',
                mensagem: 'Há pagamentos eletrônicos na composição sequencial. Confirmação multi-TEF será tratada na Sprint S3 — finalização legada bloqueada.'
            };
        }
    }
    const Prot = window.PdvSeqMultiTefProtecao;
    if (Prot && typeof Prot.deveBloquearFinalizacaoLegada === 'function') {
        const viaModulo = Prot.deveBloquearFinalizacaoLegada(marca, id);
        if (viaModulo && viaModulo.bloqueado) return viaModulo;
    } else if (marca && marca.ativo === true) {
        if (!id || Number(marca.vendaId) === id) {
            return {
                bloqueado: true,
                codigo: 'SEQ_AGUARDA_CONFIRMACAO_MULTI_TEF',
                mensagem: 'Venda sequencial com TEF parcial aguarda confirmação multi-TEF (S3). Não finalize pelo fluxo legado.'
            };
        }
    }
    return { bloqueado: false };
}

async function consultarEstadoTefVendaSequencialPdv(vendaId) {
    const id = Number(vendaId);
    if (!Number.isInteger(id) || id <= 0) return null;
    const response = await fetch(`${API_URL}/tef/venda/${id}/transacoes`, {
        method: 'GET',
        cache: 'no-store',
        headers: {
            Authorization: `Bearer ${localStorage.getItem('token') || ''}`
        }
    });
    if (!response.ok) return null;
    return response.json().catch(() => null);
}

/**
 * COR-02 — rehidrata marca a partir de hint + comprovação backend.
 * Não presume que toda venda aguardando_pagamento seja multi-TEF.
 */
async function rehidratarProtecaoSequencialMultiTefPdv() {
    const Prot = window.PdvSeqMultiTefProtecao;
    if (!Prot || typeof Prot.lerHint !== 'function') {
        return { ok: false, codigo: 'MODULO_AUSENTE' };
    }
    const marcaAtual = window.__pdvSeqAguardaConfirmacaoMultiTef;
    if (marcaAtual && marcaAtual.ativo === true) {
        return { ok: true, codigo: 'JA_ATIVA', vendaId: marcaAtual.vendaId };
    }
    const hint = Prot.lerHint();
    if (!hint) {
        return { ok: true, codigo: 'SEM_HINT' };
    }
    const estado = await consultarEstadoTefVendaSequencialPdv(hint.vendaId);
    const aval = Prot.avaliarRehidratacao(hint, estado);
    if (aval.limparHint) {
        Prot.limparHint();
    }
    if (!aval.proteger) {
        return { ok: true, codigo: aval.codigo, proteger: false };
    }
    try {
        await recomporComposicaoFiscalSequencialPdv(aval.vendaId, {});
    } catch (error) {
        console.error('SEQ_UI_RECUPERACAO_RECOMPOSICAO_FALHOU', error);
    }
    window.__pdvSeqAguardaConfirmacaoMultiTef = {
        ativo: true,
        vendaId: aval.vendaId,
        marcadoEm: new Date().toISOString(),
        fonte: 'rehidratacao_cor02',
        quantidadeAprovados: aval.quantidadeAprovados,
        ehMultiTefAprovado: aval.ehMultiTefAprovado === true
    };
    window.__pdvVendaAguardandoTefId = aval.vendaId;
    return { ok: true, codigo: 'REHIDRATADA', vendaId: aval.vendaId, proteger: true };
}

async function garantirProtecaoSequencialMultiTefPdv(vendaId) {
    const marca = window.__pdvSeqAguardaConfirmacaoMultiTef;
    const id = Number(vendaId);
    if (marca && marca.ativo === true) {
        if (!id || Number(marca.vendaId) === id) return marca;
    }
    const Prot = window.PdvSeqMultiTefProtecao;
    const hint = Prot && Prot.lerHint ? Prot.lerHint() : null;
    if (hint && (!id || Number(hint.vendaId) === id)) {
        await rehidratarProtecaoSequencialMultiTefPdv();
    }
    return window.__pdvSeqAguardaConfirmacaoMultiTef;
}

function criarDisponibilidadePixBloqueadaPdv(motivo) {
    const Orq = window.PdvPagamentoSequencialEletronico;
    const disponibilidade = Orq.resolverDisponibilidadePixSequencial({ tefHabilitado: false });
    return {
        ...disponibilidade,
        pixTef: {
            ...disponibilidade.pixTef,
            disponivel: false,
            verificando: /verificando/i.test(String(motivo || '')),
            motivo
        }
    };
}

/** Se TEF já confirmou nesta sessão (crédito/débito OK), libera PIX na hora. */
function criarDisponibilidadePixOtimistaPdv() {
    const Orq = window.PdvPagamentoSequencialEletronico;
    const tefJaOk = pdvTefHabilitadoCache.valor === true;
    const disponibilidade = Orq.resolverDisponibilidadePixSequencial({
        tefHabilitado: tefJaOk
    });
    if (!tefJaOk) {
        return criarDisponibilidadePixBloqueadaPdv(
            'Verificando a configuração TEF; PIX permanece bloqueado até confirmação.'
        );
    }
    return {
        ...disponibilidade,
        pixTef: {
            ...disponibilidade.pixTef,
            disponivel: true,
            verificando: true,
            motivo: null
        }
    };
}

function pixDisponibilidadeCacheResolvidaPdv(cache) {
    return Boolean(
        cache
        && cache.pixTef
        && typeof cache.pixTef.disponivel === 'boolean'
        && cache.pixTef.verificando !== true
        && !/verificando/i.test(String(cache.pixTef.motivo || ''))
    );
}

async function obterDisponibilidadePixSequencialPdv() {
    const Orq = window.PdvPagamentoSequencialEletronico;
    const tefHabilitado = await obterTefHabilitadoConfig({ propagarErro: true });
    return Orq.resolverDisponibilidadePixSequencial({ tefHabilitado });
}

function atualizarCartaoPixSequencialPdv(disponibilidade, consultaId) {
    if (consultaId !== pdvSeqPixConsultaId) return;
    pdvSeqPixDisponibilidadeCache = disponibilidade;
    const cartaoPix = document.querySelector('#modalPagamentoPDV [data-seq-forma="pix_tef"]');
    if (cartaoPix) {
        cartaoPix.outerHTML = window.PdvRecebimentoSequencialUi.montarBotaoPixTef(disponibilidade);
    }
}

async function consultarDisponibilidadePixAposAberturaPdv(consultaId) {
    const Orq = window.PdvPagamentoSequencialEletronico;
    const timeoutMs = 2500;
    try {
        const disponibilidade = await Promise.race([
            obterDisponibilidadePixSequencialPdv(),
            new Promise((_, reject) => {
                setTimeout(() => reject(new Error('timeout_pix_config')), timeoutMs);
            })
        ]);
        atualizarCartaoPixSequencialPdv(disponibilidade, consultaId);
        console.info('SEQ_UI_PIX_CONFIG_RESOLVED', {
            ok: true,
            disponivel: disponibilidade.pixTef.disponivel === true
        });
    } catch (error) {
        console.error('SEQ_UI_PIX_CONFIG_ERROR', error);
        // Não deixar PIX eterno em “Verificando…”. Se TEF já OK na sessão, libera.
        let tefHabilitado = pdvTefHabilitadoCache.valor === true;
        if (!tefHabilitado) {
            try {
                tefHabilitado = await obterTefHabilitadoConfig();
            } catch (_) {
                tefHabilitado = false;
            }
        }
        const disponibilidade = tefHabilitado
            ? Orq.resolverDisponibilidadePixSequencial({ tefHabilitado: true })
            : criarDisponibilidadePixBloqueadaPdv(
                'Não foi possível confirmar a configuração TEF. PIX bloqueado; verifique a conexão e tente novamente.'
            );
        atualizarCartaoPixSequencialPdv(disponibilidade, consultaId);
        console.info('SEQ_UI_PIX_CONFIG_RESOLVED', {
            ok: false,
            disponivel: disponibilidade.pixTef.disponivel === true,
            fallback: true
        });
    }
}

async function obterPagamentoSequencialPdvAtivo(opcoes) {
    const forcar = opcoes && opcoes.forcarLeitura === true;
    if (!forcar && pdvPagamentoSequencialAtivoCache !== null) {
        return pdvPagamentoSequencialAtivoCache === true;
    }
    try {
        const response = await fetch(`${API_URL}/configuracoes/pagamento_sequencial_pdv`, {
            method: 'GET',
            cache: 'no-store',
            headers: {
                Authorization: `Bearer ${localStorage.getItem('token') || ''}`
            }
        });
        if (!response.ok) {
            pdvPagamentoSequencialAtivoCache = false;
            return false;
        }
        const data = await response.json().catch(() => ({}));
        pdvPagamentoSequencialAtivoCache = data.ativo === true || data.valor === 'ATIVADO';
        return pdvPagamentoSequencialAtivoCache === true;
    } catch (err) {
        console.warn('SEQ-02-S1: falha ao ler flag pagamento_sequencial_pdv', err);
        pdvPagamentoSequencialAtivoCache = false;
        return false;
    }
}

function invalidarCachePagamentoSequencialPdv() {
    pdvPagamentoSequencialAtivoCache = null;
}

function limparSessaoPagamentoSequencialPdv() {
    // COR-01: se havia eletrônico confirmado, preserva marca de bloqueio legado (S3).
    if (pdvSessaoPagamentoSequencial
        && typeof pdvSessaoPagamentoSequencial.temEletronicoConfirmado === 'function'
        && pdvSessaoPagamentoSequencial.temEletronicoConfirmado()) {
        const vid = pdvSessaoPagamentoSequencial.obterVendaId
            ? pdvSessaoPagamentoSequencial.obterVendaId()
            : (window.__pdvVendaAguardandoTefId || null);
        marcarComposicaoSequencialEletronicaPendentePdv(vid);
    }
    pdvSessaoPagamentoSequencial = null;
    pdvSeqPixDisponibilidadeCache = null;
    removerAtalhosModalRecebimentoPdv();
    fecharPainelValorPagamentoSequencialPdv();
}

/**
 * Cancelar/ESC no Recebimento: fecha a tela e, se não houver TEF aprovado,
 * cancela a venda aguardando no banco + limpa hint/localStorage para NÃO
 * oferecer "continuar venda" ao voltar ao PDV.
 */
async function abandonarRecebimentoPdv(opcoes = {}) {
    const preservarCarrinho = opcoes.preservarCarrinho !== false;
    let vendaId = Number(
        (pdvSessaoPagamentoSequencial
            && typeof pdvSessaoPagamentoSequencial.obterVendaId === 'function'
            && pdvSessaoPagamentoSequencial.obterVendaId())
        || window.__pdvVendaAguardandoTefId
        || 0
    );
    try {
        const Prot = window.PdvSeqMultiTefProtecao;
        const hint = Prot && typeof Prot.lerHint === 'function' ? Prot.lerHint() : null;
        if (!(vendaId > 0) && hint && Number(hint.vendaId) > 0) {
            vendaId = Number(hint.vendaId);
        }
    } catch (_) { /* ignore */ }

    let temTefAprovado = false;
    if (pdvSessaoPagamentoSequencial
        && typeof pdvSessaoPagamentoSequencial.temEletronicoConfirmado === 'function') {
        temTefAprovado = pdvSessaoPagamentoSequencial.temEletronicoConfirmado() === true;
    }

    autorizarFechamentoModalRecebimentoPdv();
    limparSessaoPagamentoSequencialPdv();
    fecharModalPagamentoPdvSeAberto();

    if (!temTefAprovado && vendaId > 0) {
        try {
            const estado = await consultarEstadoTefVendaSequencialPdv(vendaId);
            temTefAprovado = Number(estado && estado.quantidade_aprovados || 0) > 0
                || Number(estado && estado.soma_aprovados || 0) > 0.009;
        } catch (_) { /* ignore */ }
    }

    if (vendaId > 0 && !temTefAprovado) {
        try {
            if (typeof cancelarVendaAguardandoTefPdv === 'function') {
                await cancelarVendaAguardandoTefPdv(vendaId);
            }
        } catch (_) { /* ignore */ }
        try {
            if (window.PdvSeqMultiTefProtecao
                && typeof window.PdvSeqMultiTefProtecao.limparHint === 'function') {
                window.PdvSeqMultiTefProtecao.limparHint();
            }
        } catch (_) { /* ignore */ }
        window.__pdvVendaAguardandoTefId = null;
        window.__pdvVendaUnitariaReusoId = null;
        try { limparVendaAbertaPersistidaPdv(); } catch (_) { /* ignore */ }
        if (!preservarCarrinho) {
            // só limpa marcadores de retomada; carrinho do PDV permanece se o operador quiser editar
        } else {
            // Snapshot sem vendaId/fase recebimento — evita prompt ao reabrir PDV
            try { persistirVendaAbertaPdv(); } catch (_) { /* ignore */ }
        }
        console.info('[PDV] recebimento abandonado — venda aguardando cancelada', { vendaId });
    } else if (vendaId > 0 && temTefAprovado) {
        // Com TEF parcial: mantém hint para retomada legítima.
        marcarComposicaoSequencialEletronicaPendentePdv(vendaId);
        console.info('[PDV] recebimento fechado com TEF parcial — retomada preservada', { vendaId });
    } else {
        try {
            if (window.PdvSeqMultiTefProtecao
                && typeof window.PdvSeqMultiTefProtecao.limparHint === 'function') {
                window.PdvSeqMultiTefProtecao.limparHint();
            }
        } catch (_) { /* ignore */ }
        window.__pdvVendaAguardandoTefId = null;
    }
}
window.abandonarRecebimentoPdv = abandonarRecebimentoPdv;

function abrirVisualizacaoRecebimentoSequencialPdv() {
    const Demo = window.PdvRecebimentoSequencialDemo;
    if (!Demo || typeof Demo.abrir !== 'function') {
        const scripts = Array.from(document.querySelectorAll('script[src*="pdvRecebimentoSequencialDemo"]'));
        scripts.forEach((script) => {
            if (!script.src.includes('visual-cor01')) {
                const novo = document.createElement('script');
                novo.src = '/pdv/js/pdvRecebimentoSequencialDemo.js?v=visual-cor01';
                novo.onload = () => abrirVisualizacaoRecebimentoSequencialPdv();
                document.head.appendChild(novo);
            }
        });
        if (typeof showNotification === 'function') {
            showNotification('Visualização demonstrativa indisponível.', 'warning');
        }
        return;
    }
    return Demo.abrir({
        aoFechar: function () {
            abrirTelaPagamentoBalcao();
        }
    });
}

async function abrirTelaPagamentoBalcao() {
    try { pdvLimparUiOperacionalTravada('antes-pagamento'); } catch (_) { /* ignore */ }
    // Abre na hora com cache; revalida em paralelo. Evita modal “travado” aguardando GET.
    if (pdvPagamentoSequencialAtivoCache === true) {
        obterPagamentoSequencialPdvAtivo({ forcarLeitura: true }).catch(() => {});
        return abrirTelaPagamentoSequencialPdv();
    }
    if (pdvPagamentoSequencialAtivoCache === false) {
        obterPagamentoSequencialPdvAtivo({ forcarLeitura: true }).catch(() => {});
        limparSessaoPagamentoSequencialPdv();
        return abrirTelaPagamentoBalcaoLegado();
    }
    const seqOn = await obterPagamentoSequencialPdvAtivo({ forcarLeitura: true });
    if (seqOn) {
        return abrirTelaPagamentoSequencialPdv();
    }
    limparSessaoPagamentoSequencialPdv();
    return abrirTelaPagamentoBalcaoLegado();
}

/**
 * Atalhos numéricos do recebimento (captura):
 * 1 Dinheiro · 2 PIX · 3 Débito · 4 Crédito · 5 Prazo
 *
 * Usa flag (não só .show): na 1ª abertura o Bootstrap ainda anima e a tecla 4
 * escapava para o shell — em alguns casos o PDV ia para o ERP.
 */
function anexarAtalhosModalRecebimentoPdv(opcoes) {
    const opts = opcoes || {};
    const sequencial = opts.sequencial === true;
    removerAtalhosModalRecebimentoPdv();
    window.__pdvRecebimentoAtalhosAtivos = true;
    window.__pdvRecebimentoAtalhosSequencial = sequencial === true;

    try {
        if (document.activeElement && typeof document.activeElement.blur === 'function') {
            document.activeElement.blur();
        }
        const busca = document.getElementById('buscaProdutoPdv');
        if (busca) busca.blur();
    } catch (_) { /* ignore */ }

    const handler = function (e) {
        if (window.__pdvRecebimentoAtalhosAtivos !== true) return;
        // Painel de valor aberto (overlay interno): não dispara atalho 1–5.
        if (document.getElementById('modalValorSeqPDV')) return;

        const mapa = {
            1: 'dinheiro',
            2: window.__pdvRecebimentoAtalhosSequencial ? 'pix_tef' : 'pix',
            3: 'cartao_debito',
            4: 'cartao_credito',
            5: 'prazo'
        };
        const tecla = pdvTeclaRecebimentoNormalizada(e);
        const ativo = document.activeElement;
        const digitandoNoRecebimento = !!(ativo
            && /^(INPUT|TEXTAREA|SELECT)$/i.test(ativo.tagName)
            && ativo.closest('#modalPagamentoPDV'));

        // Digitando valor/parcelas dentro do recebimento: não interceptar.
        if (digitandoNoRecebimento) return;

        // Busca de produto (ou outro campo) ainda com foco na 1ª abertura:
        // tira o foco e usa 1–5 como atalho de forma (não digita no campo / não foge ao ERP).
        if (ativo && /^(INPUT|TEXTAREA|SELECT)$/i.test(ativo.tagName) && (tecla || e.key === 'Escape')) {
            try { ativo.blur(); } catch (_) { /* ignore */ }
        }

        if (tecla && mapa[tecla]) {
            e.preventDefault();
            e.stopImmediatePropagation();
            if (window.__pdvRecebimentoAtalhosSequencial) {
                escolherFormaPagamentoSequencialPdv(mapa[tecla]);
            } else {
                selecionarPagamentoPDV(mapa[tecla]);
            }
            return;
        }
        if (e.key === 'Escape') {
            e.preventDefault();
            e.stopImmediatePropagation();
            if (document.activeElement) document.activeElement.blur();
            // Se o TEF ainda estiver por cima (erro/timeout), ESC libera primeiro.
            const tefEl = document.getElementById('pdv-tef-processamento-modal');
            let tefVisivel = false;
            try {
                if (tefEl) {
                    const cs = window.getComputedStyle(tefEl);
                    tefVisivel = tefEl.classList.contains('show')
                        || (cs && cs.display !== 'none' && cs.visibility !== 'hidden');
                }
            } catch (_) { /* ignore */ }
            if (tefVisivel || window.__tefPagamentoEmAndamento === true) {
                if (typeof pdvDestravarUiAposDesfechoTef === 'function') {
                    pdvDestravarUiAposDesfechoTef();
                }
                return;
            }
            if (typeof opts.aoCancelar === 'function') opts.aoCancelar();
            else if (typeof fecharModalPagamentoPdvSeAberto === 'function') {
                fecharModalPagamentoPdvSeAberto();
            }
        }
    };

    window.__pdvAtalhosRecebimentoHandler = handler;
    document.addEventListener('keydown', handler, true);
    const modalEl = (typeof pdvObterModalRecebimentoEl === 'function'
        ? pdvObterModalRecebimentoEl()
        : document.getElementById('modalPagamentoPDV'));
    if (modalEl) {
        $(modalEl).off('hidden.bs.modal.pdvAtalhosRec').one('hidden.bs.modal.pdvAtalhosRec', function () {
            removerAtalhosModalRecebimentoPdv();
        });
    }
}

function removerAtalhosModalRecebimentoPdv() {
    window.__pdvRecebimentoAtalhosAtivos = false;
    window.__pdvRecebimentoAtalhosSequencial = false;
    if (window.__pdvAtalhosRecebimentoHandler) {
        document.removeEventListener('keydown', window.__pdvAtalhosRecebimentoHandler, true);
        window.__pdvAtalhosRecebimentoHandler = null;
    }
    $(document).off('keydown.pagamentoPDV');
    $('#modalPagamentoPDV').off('hidden.bs.modal.pdvAtalhosRec');
}

function abrirTelaPagamentoBalcaoLegado() {
    limparSessaoPagamentoSequencialPdv();
    const totalVenda = obterTotalVendaPDV();
    try { pdvRemoverTodosModaisRecebimentoPdv('abrir-legado'); } catch (_) { /* ignore */ }

    $('#modal-container').html(`
        <div class="modal fade" id="modalPagamentoPDV" tabindex="-1">
            <div class="modal-dialog modal-dialog-centered modal-xl">
                <div class="modal-content border-0 shadow-lg"
                    style="
                        border-radius: 24px;
                        overflow: hidden;
                        background: #f5f7fb;
                    ">
                    <div class="modal-body p-0">
                        <div class="row g-0">
                            <div class="col-md-4 bg-primary text-white d-flex flex-column justify-content-center align-items-center p-5">
                                <small class="opacity-75 mb-2">
                                    TOTAL DA VENDA
                                </small>
                                <h1 style="
                                    font-size: 4rem;
                                    font-weight: 700;
                                ">
                                    R$ ${totalVenda.toFixed(2).replace('.', ',')}
                                </h1>
                                <div class="mt-4 opacity-75 text-center">
                                    Escolha a forma de pagamento
                                </div>
                            </div>
                            <div class="col-md-8 p-5">
                                <div class="row g-4">
                                    <div class="col-md-6">
                                        <button class="btnPagamentoPDV btn btn-light w-100"
                                            onclick="selecionarPagamentoPDV('dinheiro')">
                                            <div class="atalho">
                                                1
                                            </div>
                                            <div class="titulo">
                                                Dinheiro
                                            </div>
                                        </button>
                                    </div>
                                    <div class="col-md-6">
                                        <button class="btnPagamentoPDV btn btn-light w-100"
                                            onclick="selecionarPagamentoPDV('pix')">
                                            <div class="atalho">
                                                2
                                            </div>
                                            <div class="titulo">
                                                Pix
                                            </div>
                                        </button>
                                    </div>
                                    <div class="col-md-6">
                                        <button class="btnPagamentoPDV btn btn-light w-100"
                                            onclick="selecionarPagamentoPDV('cartao_debito')">
                                            <div class="atalho">
                                                3
                                            </div>
                                            <div class="titulo">
                                                Débito
                                            </div>
                                        </button>
                                    </div>
                                    <div class="col-md-6">
                                        <button class="btnPagamentoPDV btn btn-light w-100"
                                            onclick="selecionarPagamentoPDV('cartao_credito')">
                                            <div class="atalho">
                                                4
                                            </div>
                                            <div class="titulo">
                                                Crédito
                                            </div>
                                        </button>
                                    </div>
                                    <div class="col-md-6">
                                        <button class="btnPagamentoPDV btn btn-light w-100"
                                            onclick="selecionarPagamentoPDV('prazo')">
                                            <div class="atalho">
                                                5
                                            </div>
                                            <div class="titulo">
                                                A Prazo
                                            </div>
                                        </button>
                                    </div>
                                    <div class="col-md-6">
                                        <button class="btnPagamentoPDV btn btn-warning w-100"
                                            onclick="abrirPagamentoMisto()">
                                            <div class="atalho">
                                                —
                                            </div>
                                            <div class="titulo">
                                                Pagamento Misto
                                            </div>
                                        </button>
                                    </div>
                                    <div class="col-md-6">
                                        <button class="btnPagamentoPDV btn btn-primary w-100"
                                            onclick="abrirVisualizacaoRecebimentoSequencialPdv()">
                                            <div class="atalho">VISUAL</div>
                                            <div class="titulo">VISUALIZAR NOVO RECEBIMENTO</div>
                                            <small class="d-block">Modo demonstrativo</small>
                                        </button>
                                    </div>
                                    <div class="col-md-6">
                                        <button class="btnPagamentoPDV btn btn-outline-danger w-100"
                                            data-bs-dismiss="modal">
                                            <div class="atalho">
                                                ESC
                                            </div>
                                            <div class="titulo">
                                                Cancelar
                                            </div>
                                        </button>
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    `);

    const modal = new bootstrap.Modal(
        document.getElementById('modalPagamentoPDV')
    );

    // Flag/atalhos ANTES do show — evita tecla 4 escapar na 1ª abertura.
    const modalElLegado = document.getElementById('modalPagamentoPDV');
    if (modalElLegado && modalElLegado.parentElement !== document.body) {
        document.body.appendChild(modalElLegado);
    }
    instalarGuardFechamentoRecebimentoPdv(modalElLegado);
    anexarAtalhosModalRecebimentoPdv({
        sequencial: false,
        aoCancelar: function () {
            autorizarFechamentoModalRecebimentoPdv();
            $('#modalPagamentoPDV').modal('hide');
        }
    });
    modal.show();
}

/**
 * Mesma regra do unitário (F12): ativo → fiscal; desativado → não fiscal.
 * Sequencial não abria o fluxo de decisão e gravava sempre nao_fiscal.
 */
function aplicarIntencaoFiscalPagamentoSequencialPdv(estadoVenda) {
    if (estadoVenda && (estadoVenda.emitir_fiscal === true
        || String(estadoVenda.fluxo_venda || '').toLowerCase() === 'fiscal')) {
        pdvEmitirFiscalNaVenda = true;
        return true;
    }
    if (estadoVenda && (estadoVenda.emitir_fiscal === false
        || String(estadoVenda.fluxo_venda || '').toLowerCase() === 'nao_fiscal'
        || String(estadoVenda.fluxo_venda || '').toLowerCase() === 'nao-fiscal')) {
        pdvEmitirFiscalNaVenda = false;
        return false;
    }
    if (typeof implantacaoPermiteFiscal === 'function' && !implantacaoPermiteFiscal()) {
        pdvEmitirFiscalNaVenda = false;
        return false;
    }
    if (typeof pdvModoFiscalAtivo === 'function' && pdvModoFiscalAtivo()) {
        pdvEmitirFiscalNaVenda = true;
        return true;
    }
    pdvEmitirFiscalNaVenda = false;
    return false;
}

async function abrirTelaPagamentoSequencialPdv() {
    console.info('SEQ_UI_OPEN_START');
    // Garante PDV clicável mesmo se a venda anterior deixou overlay fantasma.
    try {
        if (typeof pdvEncerrarCamadaModaisPosVenda === 'function') {
            // Não zera sessão se já houver composição em curso nesta abertura —
            // só limpa TEF/backdrop órfãos.
            const ModalTefOpen = window.PdvTefProcessamentoModal;
            if (ModalTefOpen && typeof ModalTefOpen.encerrar === 'function') {
                ModalTefOpen.encerrar();
            }
            $('#modalParcelasCreditoPDV').remove();
            limparModaisTravados(true);
        }
    } catch (_) { /* ignore */ }
    aplicarIntencaoFiscalPagamentoSequencialPdv();
    const SeqApi = window.PdvPagamentoSequencial;
    const Ui = window.PdvRecebimentoSequencialUi;
    const Orq = window.PdvPagamentoSequencialEletronico;
    const modulosAusentes = [];
    if (!SeqApi || typeof SeqApi.criar !== 'function') modulosAusentes.push('PdvPagamentoSequencial.criar');
    if (!Ui || typeof Ui.montarHtmlModalRecebimento !== 'function'
        || typeof Ui.montarBotaoPixTef !== 'function'
        || typeof Ui.atualizarPainel !== 'function') {
        modulosAusentes.push('PdvRecebimentoSequencialUi');
    }
    if (!Orq || typeof Orq.resolverDisponibilidadePixSequencial !== 'function'
        || typeof Orq.executarParcial !== 'function') {
        modulosAusentes.push('PdvPagamentoSequencialEletronico');
    }
    if (modulosAusentes.length) {
        const erro = new Error(`Módulos essenciais ausentes: ${modulosAusentes.join(', ')}.`);
        console.error('SEQ_UI_OPEN_ERROR', erro);
        if (typeof showNotification === 'function') {
            showNotification(`Não foi possível abrir o pagamento sequencial. ${erro.message} Acione o suporte.`, 'danger');
        } else {
            window.alert(`Não foi possível abrir o pagamento sequencial. ${erro.message} Acione o suporte.`);
        }
        return;
    }

    try {
        // Retomada só bloqueia a abertura se o hint local já indicar composição
        // parcial pendente — evita ~1s de GET em toda Finalizar venda.
        const Prot = window.PdvSeqMultiTefProtecao;
        const hint = Prot && typeof Prot.lerHint === 'function' ? Prot.lerHint() : null;
        const hintSugereRetomada = !!(hint
            && Number(hint.vendaId || 0) > 0
            && (hint.aguardandoPagamento === true
                || hint.composicaoSequencial === true
                || Number(hint.quantidadeAprovados || 0) > 0));
        const vendaPendente = Number(
            (hintSugereRetomada && hint.vendaId)
            || window.__pdvVendaAguardandoTefId
            || 0
        );
        const sessaoVazia = !pdvSessaoPagamentoSequencial
            || !pdvSessaoPagamentoSequencial.obterVendaId
            || !pdvSessaoPagamentoSequencial.obterVendaId();
        if (hintSugereRetomada && vendaPendente > 0 && sessaoVazia) {
            const estadoPend = await consultarEstadoTefVendaSequencialPdv(vendaPendente);
            if (estadoPend
                && estadoPend.composicao_sequencial === true
                && estadoPend.aguardando_pagamento === true) {
                const totalPend = Number(estadoPend.total || 0);
                const pagosPend = Number(estadoPend.soma_aprovados || 0);
                const temParcial = Number(estadoPend.quantidade_aprovados || 0) > 0
                    && pagosPend + 0.009 < totalPend;
                // Também retoma se a venda foi gravada no F10 e reiniciou sem nenhum TEF ainda.
                const soRecebimentoAberto = Number(estadoPend.quantidade_aprovados || 0) === 0
                    && totalPend > 0;
                if (temParcial || soRecebimentoAberto) {
                    // Se o operador alterou preço/itens no carrinho depois do F10 (sem TEF
                    // parcial), o carrinho local manda — hidratar do banco restaurava o total antigo.
                    const totalLocal = typeof obterTotalVendaPDV === 'function' ? obterTotalVendaPDV() : 0;
                    const carrinhoLocalAtivo = Array.isArray(carrinho) && carrinho.length > 0;
                    const carrinhoAlteradoAposF10 = soRecebimentoAberto
                        && carrinhoLocalAtivo
                        && Math.abs(Number(totalLocal || 0) - totalPend) > 0.009;
                    if (carrinhoAlteradoAposF10) {
                        console.info('SEQ_UI_CARRINHO_LOCAL_PREVALECE', {
                            vendaId: vendaPendente,
                            totalPend,
                            totalLocal
                        });
                        try {
                            if (Prot && typeof Prot.limparHint === 'function') Prot.limparHint();
                        } catch (_) { /* ignore */ }
                        window.__pdvVendaAguardandoTefId = null;
                        try {
                            if (typeof cancelarVendaAguardandoTefPdv === 'function') {
                                await cancelarVendaAguardandoTefPdv(vendaPendente);
                            }
                        } catch (_) { /* ignore */ }
                        // segue abertura normal e re-persiste com o carrinho atual
                    } else {
                        return retomarPagamentoSequencialVendaPdv(vendaPendente);
                    }
                }
            }
        }

        const totalVenda = obterTotalVendaPDV();
        if (!pdvSessaoPagamentoSequencial
            || Math.abs(Number(pdvSessaoPagamentoSequencial.visao().totalVenda) - totalVenda) > 0.009) {
            pdvSessaoPagamentoSequencial = SeqApi.criar({ totalVenda });
            pdvSessaoPagamentoSequencial.iniciar();
        }
        const sessao = pdvSessaoPagamentoSequencial;
        const consultaId = ++pdvSeqPixConsultaId;
        // Reusa só cache RESOLVIDO. Placeholder “Verificando…” não conta — senão
        // o PIX fica eternamente bloqueado após timeout/overlay fantasma.
        const pixCacheOk = pixDisponibilidadeCacheResolvidaPdv(pdvSeqPixDisponibilidadeCache);
        if (!pixCacheOk) {
            pdvSeqPixDisponibilidadeCache = criarDisponibilidadePixOtimistaPdv();
        }
        console.info('SEQ_UI_SESSION_READY', { totalVenda, pixCache: pixCacheOk === true });

        // Persiste a venda no banco ao abrir o Recebimento — sobrevive a reinício/queda.
        try {
            const garantia = await garantirVendaPersistidaAoAbrirRecebimentoPdv(sessao);
            if (garantia && garantia.ok === false) {
                throw new Error(garantia.mensagem || 'Falha ao gravar a venda antes do recebimento.');
            }
            if (garantia && garantia.vendaId) {
                console.info('SEQ_UI_VENDA_PERSISTIDA_RECEBIMENTO', {
                    vendaId: garantia.vendaId,
                    persistiuAgora: garantia.persistiuAgora === true
                });
            }
        } catch (erroPersist) {
            console.error('SEQ_UI_PERSIST_RECEBIMENTO_FALHOU', erroPersist);
            if (typeof showNotification === 'function') {
                showNotification(
                    erroPersist.message || 'Não foi possível gravar a venda. Tente novamente.',
                    'danger'
                );
            }
            return;
        }

        const visao = sessao.visao();
        // Remove fantasma no body (abertura anterior moveu o modal para fora do container).
        try { pdvRemoverTodosModaisRecebimentoPdv('abrir-seq'); } catch (_) { /* ignore */ }
        $('#modal-container').html(Ui.montarHtmlModalRecebimento(visao, {
            pix: pdvSeqPixDisponibilidadeCache
        }));
        console.info('SEQ_UI_HTML_RENDERED');

        Ui.escolherForma = function (forma) {
            escolherFormaPagamentoSequencialPdv(forma);
        };
        Ui.cancelarTela = function () {
            abandonarRecebimentoPdv({ preservarCarrinho: true });
        };
        Ui.cancelarValor = function () {
            fecharPainelValorPagamentoSequencialPdv();
            if (pdvSessaoPagamentoSequencial) {
                pdvSessaoPagamentoSequencial.cancelarTentativa();
                Ui.atualizarPainel(pdvSessaoPagamentoSequencial.visao());
            }
        };
        Ui.confirmarValor = function () {
            confirmarValorPagamentoSequencialPdv();
        };
        Ui.recuperarInconclusivo = function () {
            recuperarInconclusivoSequencialPdv();
        };

        const modalElement = document.getElementById('modalPagamentoPDV');
        if (modalElement && modalElement.parentElement !== document.body) {
            document.body.appendChild(modalElement);
        }
        instalarGuardFechamentoRecebimentoPdv(modalElement);
        const modal = bootstrap.Modal.getOrCreateInstance
            ? bootstrap.Modal.getOrCreateInstance(modalElement, { backdrop: 'static', keyboard: false })
            : new bootstrap.Modal(modalElement, { backdrop: 'static', keyboard: false });
        $(modalElement).one('shown.bs.modal', function () {
            console.info('SEQ_UI_MODAL_SHOWN');
        });
        // Atalhos ativos antes da animação .show — tecla 4 não foge ao ERP na 1ª venda.
        anexarAtalhosModalRecebimentoPdv({
            sequencial: true,
            aoCancelar: function () {
                Ui.cancelarTela();
            }
        });
        modal.show();

        console.info('SEQ_UI_PIX_CONFIG_PENDING');
        consultarDisponibilidadePixAposAberturaPdv(consultaId);
    } catch (error) {
        console.error('SEQ_UI_OPEN_ERROR', error);
        const mensagem = `Falha ao abrir o pagamento sequencial: ${error.message || 'erro inesperado'}. A tela legado não será aberta automaticamente.`;
        if (typeof showNotification === 'function') {
            showNotification(mensagem, 'danger');
        } else {
            window.alert(mensagem);
        }
    }
}

function fecharModalPagamentoPdvSeAberto() {
    if (document.activeElement) document.activeElement.blur();
    autorizarFechamentoModalRecebimentoPdv();
    const todos = Array.from(document.querySelectorAll('#modalPagamentoPDV'));
    if (!todos.length) return;
    todos.forEach((modalEl) => {
        try {
            const modal = bootstrap.Modal.getInstance(modalEl);
            if (modal) modal.hide();
            else $(modalEl).modal('hide');
        } catch (_) { /* ignore */ }
    });
    // Garante que nenhum fantasma fique no body após hide.
    setTimeout(() => {
        try { pdvRemoverTodosModaisRecebimentoPdv('fechar-recebimento'); } catch (_) { /* ignore */ }
        try {
            document.querySelectorAll('.modal-backdrop').forEach((b) => b.remove());
            if (!document.querySelector('.modal.show')) {
                document.body.classList.remove('modal-open');
                document.body.style.removeProperty('overflow');
                document.body.style.removeProperty('padding-right');
                document.body.style.removeProperty('pointer-events');
            }
        } catch (_) { /* ignore */ }
    }, 120);
}

async function escolherFormaPagamentoSequencialPdv(forma) {
    if (!pdvSessaoPagamentoSequencial) return;
    const Ui = window.PdvRecebimentoSequencialUi;
    const nome = String(forma || '').toLowerCase().trim();

    // COR-01: PIX TEF só se configuração TEF permitir; MP sempre bloqueado na UI/máquina.
    if (nome === 'pix_tef') {
        const pix = pdvSeqPixDisponibilidadeCache
            || (window.PdvPagamentoSequencialEletronico
                && window.PdvPagamentoSequencialEletronico.resolverDisponibilidadePixSequencial
                && window.PdvPagamentoSequencialEletronico.resolverDisponibilidadePixSequencial({ tefHabilitado: false }));
        if (!pix || !pix.pixTef || pix.pixTef.disponivel !== true) {
            if (typeof showNotification === 'function') {
                showNotification(
                    (pix && pix.pixTef && pix.pixTef.motivo)
                        || 'PIX TEF indisponível na composição sequencial.',
                    'warning'
                );
            }
            return;
        }
    }

    let resultado = pdvSessaoPagamentoSequencial.escolherForma(forma);

    // A cobrança já terminou (timeout/erro) e a sessão ficou com emCurso.
    // Sem progresso TEF visível, solta a trava — flag HTTP residual não pode bloquear.
    if (!resultado.ok && resultado.codigo === 'OPERACAO_EM_CURSO'
        && !pdvTefProgressoEmVoo()
        && typeof pdvSessaoPagamentoSequencial.liberarProcessamentoSemRegistrar === 'function') {
        pdvSessaoPagamentoSequencial.liberarProcessamentoSemRegistrar();
        resultado = pdvSessaoPagamentoSequencial.escolherForma(forma);
        if (Ui && typeof Ui.atualizarPainel === 'function') {
            Ui.atualizarPainel(pdvSessaoPagamentoSequencial.visao());
        }
    }

    // Timeout sem NSU já liberado no backend, mas sessão ainda com INCONCLUSIVO:
    // descarta o bloqueio e deixa clicar Débito/Crédito/PIX de novo.
    if (!resultado.ok && resultado.codigo === 'RECUPERACAO_OBRIGATORIA'
        && typeof pdvSessaoPagamentoSequencial.descartarInconclusivaPendente === 'function') {
        const vendaUnlock = Number(
            (pdvSessaoPagamentoSequencial.obterVendaId
                && pdvSessaoPagamentoSequencial.obterVendaId())
            || window.__pdvVendaAguardandoTefId
            || 0
        );
        const tefUnlock = Number(
            (resultado.inconclusivaPendente && resultado.inconclusivaPendente.tef_transacao_id)
            || 0
        );
        if (vendaUnlock > 0 && typeof liberarFormaPagamentoTefPdv === 'function') {
            try {
                const libera = await liberarFormaPagamentoTefPdv(vendaUnlock, tefUnlock || null);
                if (libera && (libera.sucesso === true || libera.podeNovaCobranca === true)) {
                    pdvSessaoPagamentoSequencial.descartarInconclusivaPendente('CLICK_FORMA_APOS_TIMEOUT');
                    resultado = pdvSessaoPagamentoSequencial.escolherForma(forma);
                    if (Ui && typeof Ui.atualizarPainel === 'function') {
                        Ui.atualizarPainel(pdvSessaoPagamentoSequencial.visao());
                    }
                }
            } catch (_) { /* segue fluxo normal de bloqueio */ }
        } else {
            pdvSessaoPagamentoSequencial.descartarInconclusivaPendente('CLICK_FORMA_SEM_VENDA');
            resultado = pdvSessaoPagamentoSequencial.escolherForma(forma);
        }
    }

    if (resultado.delegarPrazo) {
        fecharModalPagamentoPdvSeAberto();
        $(document).off('keydown.pagamentoPDV');
        selecionarPagamentoPDV('prazo');
        return;
    }

    if (!resultado.ok) {
        if (typeof showNotification === 'function') {
            showNotification(resultado.mensagem || 'Não foi possível selecionar a forma.', 'warning');
        }
        if (Ui && resultado.exigeRecuperacaoInconclusiva) {
            Ui.atualizarPainel(resultado);
        }
        return;
    }

    abrirModalValorPagamentoSequencialPdv(forma, resultado);
}

function fecharPainelValorPagamentoSequencialPdv() {
    const overlay = document.getElementById('modalValorSeqPDV');
    if (overlay) overlay.remove();
    const host = document.getElementById('pdv-seq-valor-host');
    if (host) host.innerHTML = '';
}

function abrirModalValorPagamentoSequencialPdv(forma, visao) {
    const Ui = window.PdvRecebimentoSequencialUi;
    if (!Ui) return;

    const htmlValor = Ui.montarHtmlModalValor(visao, forma);
    const modalPag = document.getElementById('modalPagamentoPDV');
    const corpo = modalPag && modalPag.querySelector('.modal-body');
    // Overlay DENTRO do mesmo modal — sem 2º Bootstrap Modal (causava escape na 1ª ação).
    fecharPainelValorPagamentoSequencialPdv();
    if (corpo) {
        corpo.insertAdjacentHTML('beforeend', htmlValor);
    } else {
        let host = document.getElementById('pdv-seq-valor-host');
        if (!host) {
            host = document.createElement('div');
            host.id = 'pdv-seq-valor-host';
            document.body.appendChild(host);
        }
        host.innerHTML = htmlValor;
    }

    const painelEl = document.getElementById('modalValorSeqPDV');
    const input = document.getElementById('pdvSeqValorInput');
    if (input) {
        const aberto = Number(visao.valorEmAberto || 0);
        input.value = aberto > 0 ? aberto.toFixed(2) : '';
        setTimeout(() => {
            input.focus();
            input.select();
            atualizarResumoParcelasCreditoSequencialPdv();
        }, 50);
    } else {
        atualizarResumoParcelasCreditoSequencialPdv();
    }

    if (painelEl) {
        $(painelEl).off('keydown.pdvSeqValor').on('keydown.pdvSeqValor', function (e) {
            if (e.key === 'Enter') {
                e.preventDefault();
                confirmarValorPagamentoSequencialPdv();
            }
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                if (Ui.cancelarValor) Ui.cancelarValor();
                else fecharPainelValorPagamentoSequencialPdv();
            }
        });
        $(painelEl).off('change.pdvSeqParcelas input.pdvSeqParcelas')
            .on('change.pdvSeqParcelas input.pdvSeqParcelas', '#pdvSeqParcelasCredito, #pdvSeqValorInput', function () {
                atualizarResumoParcelasCreditoSequencialPdv();
            });
    }
}

/** Resumo ao vivo no único modal de crédito (evita segunda tela de parcelas). */
function atualizarResumoParcelasCreditoSequencialPdv() {
    const resumo = document.getElementById('pdvSeqParcelasResumo');
    const sel = document.getElementById('pdvSeqParcelasCredito');
    const input = document.getElementById('pdvSeqValorInput');
    if (!resumo || !sel) return;
    const n = Math.max(1, Math.min(12, Math.trunc(Number(sel.value) || 1)));
    const valor = input
        ? Number(String(input.value || '').replace(',', '.'))
        : NaN;
    const total = Number.isFinite(valor) && valor > 0 ? valor : 0;
    if (!(total > 0)) {
        resumo.textContent = `${n}x`;
        return;
    }
    const parcela = Math.round((total / n) * 100) / 100;
    resumo.textContent = `${n}x de R$ ${parcela.toFixed(2).replace('.', ',')}`;
}

/**
 * COR-07 — payload sequencial com a mesma composição fiscal do unitário
 * (`precalcularDistribuicaoFiscalVenda` + parcelas nos itens).
 * Não atribui valor_fiscal = total operacional.
 */
async function montarPayloadVendaAguardandoTefSequencialPdv() {
    const desconto = parseFloat($('#descontoPdv').val()) || 0;
    const acrescimo = parseFloat($('#acrescimoPdv').val()) || 0;
    const subtotal = typeof calcularSubtotal === 'function' ? calcularSubtotal() : 0;
    const total = Math.round((Math.max(0, subtotal - desconto + acrescimo)) * 100) / 100;
    const clienteId = clienteSelecionado?.id || vendaPrazoInfo?.cliente_id || null;
    // Garante intenção alinhada ao F12 mesmo se a sessão foi retomada sem abrir a tela.
    if (pdvEmitirFiscalNaVenda == null) {
        aplicarIntencaoFiscalPagamentoSequencialPdv();
    }
    const emitirFiscal = pdvEmitirFiscalNaVenda === true;
    const pagamentosParaPrecalculo = pdvSessaoPagamentoSequencial
        && typeof pdvSessaoPagamentoSequencial.exportarPagamentosParaPrecalculoFiscal === 'function'
        ? pdvSessaoPagamentoSequencial.exportarPagamentosParaPrecalculoFiscal()
        : [];

    const itensComerciais = (Array.isArray(carrinho) ? carrinho : []).map((item) => {
        const produto = (typeof produtosDisponiveis !== 'undefined' ? produtosDisponiveis : [])
            .find((p) => Number(p.id) === Number(item.id));
        const tipoVenda = typeof normalizarTipoVendaItem === 'function'
            ? normalizarTipoVendaItem(item)
            : null;
        const quantidade = (typeof tipoVendaEhUnidade === 'function' && tipoVendaEhUnidade(tipoVenda))
            ? Math.max(0, Math.round(Number(item.quantidade || 0)))
            : (typeof normalizarQuantidadePdv === 'function'
                ? normalizarQuantidadePdv(item.quantidade, produto)
                : Number(item.quantidade || 0));
        const payloadItem = {
            produto_id: Number(item.id),
            quantidade,
            preco_unitario: Number(item.preco_unitario),
            desconto_percentual: Number(item.desconto_percentual || 0),
            desconto_valor: Number(item.desconto_valor || 0)
        };
        if (item.quantidade_estoque != null) {
            payloadItem.quantidade_estoque = Number(item.quantidade_estoque);
        }
        return payloadItem;
    });

    const distribuicao = await precalcularDistribuicaoFiscalVenda(
        itensComerciais,
        emitirFiscal,
        pagamentosParaPrecalculo,
        desconto,
        acrescimo
    );
    if (!distribuicao || distribuicao.sucesso === false) {
        const erro = new Error(
            (distribuicao && distribuicao.error) || 'Erro ao calcular distribuição fiscal sequencial.'
        );
        erro.codigo = 'DISTRIBUICAO_FISCAL_SEQUENCIAL';
        throw erro;
    }

    let totalFiscal;
    let totalNaoFiscal;
    if (distribuicao.liquido_aplicado_backend) {
        totalFiscal = Number(distribuicao.valor_fiscal || 0);
        totalNaoFiscal = Number(distribuicao.valor_nao_fiscal || 0);
    } else {
        const valoresDistribuidos = aplicarDescontoProporcionalDistribuicao(
            distribuicao,
            subtotal,
            desconto,
            acrescimo
        );
        totalFiscal = Number(valoresDistribuidos.valor_fiscal || 0);
        totalNaoFiscal = Number(valoresDistribuidos.valor_nao_fiscal || 0);
    }

    const centavos = (v) => Math.round((Number(v || 0) + Number.EPSILON) * 100);
    if (totalFiscal < 0 || totalNaoFiscal < 0
        || centavos(totalFiscal) + centavos(totalNaoFiscal) !== centavos(total)) {
        const erro = new Error('Distribuição fiscal divergente do total da venda sequencial.');
        erro.codigo = 'VENDA_DISTRIBUICAO_DIVERGENTE';
        throw erro;
    }

    const itens = typeof aplicarDistribuicaoFiscalNosItensPdv === 'function'
        ? aplicarDistribuicaoFiscalNosItensPdv(itensComerciais, distribuicao.itens)
        : itensComerciais;

    // DESTAXA-CPF-12 — mesmo campo fiscal do unitário (PinPad/Teclado → vendas.cpf_cnpj_nota).
    const cpfSequencial = typeof obterCpfConsumidorVendaPdv === 'function'
        ? obterCpfConsumidorVendaPdv()
        : (window.__pdvCpfConsumidorVenda || null);

    return {
        cliente_id: clienteId,
        cliente_nome: clienteSelecionado?.nome || null,
        forma_pagamento: 'misto',
        desconto,
        acrescimo,
        total,
        valor_fiscal: Number(totalFiscal.toFixed(2)),
        valor_nao_fiscal: Number(totalNaoFiscal.toFixed(2)),
        emitir_fiscal: emitirFiscal === true && totalFiscal > 0,
        fluxo_venda: emitirFiscal ? 'fiscal' : 'nao_fiscal',
        origem: 'PDV',
        contrato_recebimento: 'SEQ_02_PAGAMENTO_SEQUENCIAL_PDV',
        cpf_cnpj_nota: cpfSequencial || null,
        pagamentos: pagamentosParaPrecalculo,
        itens
    };
}

function prepararDelegacaoUnitariaSequencialPdv(resultado, formaConfirmada) {
    const sessao = pdvSessaoPagamentoSequencial;
    const vendaShell = Number(
        (sessao && sessao.obterVendaId && sessao.obterVendaId())
        || window.__pdvVendaAguardandoTefId
        || 0
    );
    const formaShell = String((resultado && resultado.forma) || formaConfirmada || '').toLowerCase();
    const shellEletronico = /pix|debito|credito|cartao/.test(formaShell);
    if (shellEletronico && vendaShell > 0) {
        window.__pdvVendaUnitariaReusoId = vendaShell;
        window.__pdvVendaAguardandoTefId = vendaShell;
        return;
    }
    window.__pdvVendaUnitariaReusoId = null;
    if (!(vendaShell > 0)) return;
    window.__pdvVendaAguardandoTefId = null;
    if (typeof cancelarVendaAguardandoTefPdv === 'function') {
        cancelarVendaAguardandoTefPdv(vendaShell).catch(() => {});
    }
    try { limparProtecaoSequencialMultiTefAposCancelamentoPdv(vendaShell); } catch (_) { /* ignore */ }
}

async function confirmarValorPagamentoSequencialPdv() {
    if (!pdvSessaoPagamentoSequencial) return;
    const Ui = window.PdvRecebimentoSequencialUi;
    const input = document.getElementById('pdvSeqValorInput');
    const erroEl = document.getElementById('pdvSeqValorErro');
    const valor = input ? Number(String(input.value || '').replace(',', '.')) : NaN;
    const selParcelas = document.getElementById('pdvSeqParcelasCredito');
    const parcelas = selParcelas ? Math.trunc(Number(selParcelas.value) || 1) : 1;

    const resultado = pdvSessaoPagamentoSequencial.informarValor(valor, { parcelas });

    if (!resultado.ok) {
        if (erroEl) {
            erroEl.textContent = resultado.mensagem || 'Valor inválido.';
            erroEl.classList.remove('d-none');
        }
        return;
    }

    // Crédito: parcelas já vieram do modal "Valor — Crédito" — não reabrir segunda tela.
    const formaConfirmada = String(resultado.forma || '').toLowerCase();
    if (formaConfirmada.includes('credito') || selParcelas) {
        parcelasCreditoSelecionadasPDV = Math.max(
            1,
            Math.trunc(Number(resultado.parcelas != null ? resultado.parcelas : parcelas) || 1)
        );
    }

    fecharPainelValorPagamentoSequencialPdv();

    if (resultado.delegarUnitario) {
        prepararDelegacaoUnitariaSequencialPdv(resultado, formaConfirmada);
        fecharModalPagamentoPdvSeAberto();
        removerAtalhosModalRecebimentoPdv();
        pdvSessaoPagamentoSequencial = null;
        if (formaConfirmada.includes('credito')) {
            formaPagamentoSelecionadaPDV = 'cartao_credito';
            setTimeout(() => mostrarModalDecisaoFiscal(), 200);
            return;
        }
        selecionarPagamentoPDV(resultado.forma);
        return;
    }

    if (resultado.autorizarEletronico) {
        await executarEletronicoParcialSequencialPdv(resultado);
        return;
    }

    if (Ui) Ui.atualizarPainel(resultado);

    if (resultado.podeFinalizar) {
        finalizarComposicaoSequencialDinheiroPdv();
    }
}

async function executarEletronicoParcialSequencialPdv(pedido) {
    const Ui = window.PdvRecebimentoSequencialUi;
    const Orq = window.PdvPagamentoSequencialEletronico;
    if (!pdvSessaoPagamentoSequencial || !Orq || typeof Orq.executarParcial !== 'function') {
        if (pdvSessaoPagamentoSequencial && pdvSessaoPagamentoSequencial.liberarProcessamentoSemRegistrar) {
            pdvSessaoPagamentoSequencial.liberarProcessamentoSemRegistrar();
        }
        if (typeof showNotification === 'function') {
            showNotification('Orquestração eletrônica sequencial indisponível.', 'danger');
        }
        return;
    }

    // Após crédito/débito/PIX, dá um respiro curto ao Native Host — sem bloquear a UI
    // por segundos longos (antes: 1800ms com tela “travada”).
    try {
        const visaoPre = typeof pdvSessaoPagamentoSequencial.visao === 'function'
            ? pdvSessaoPagamentoSequencial.visao()
            : null;
        const ops = Array.isArray(visaoPre && visaoPre.operacoesConfirmadas)
            ? visaoPre.operacoesConfirmadas
            : (Array.isArray(visaoPre && visaoPre.pagamentos) ? visaoPre.pagamentos : []);
        const jaTeveEletronico = ops.some((p) => {
            const f = String((p && (p.forma || p.forma_pagamento || p.tipo)) || '').toLowerCase();
            return f.includes('credito') || f.includes('debito') || f.includes('pix') || f.includes('cartao');
        });
        if (jaTeveEletronico) {
            if (typeof showNotification === 'function') {
                showNotification('Preparando terminal para a próxima cobrança…', 'info');
            }
            await new Promise((r) => setTimeout(r, 400));
        }
    } catch (_) { /* ignore */ }

    const TefFluxo = window.TefFluxoPagamento || {};
    const pedidoOrq = {
        forma: pedido.forma,
        valor: pedido.valor,
        parcelas: pedido.parcelas,
        novaOperacao: pedido.novaOperacao === true
    };
    // COR-01: handoff explícito da chave na recuperação (nunca nova cobrança automática).
    if (pedido.idempotency_key) {
        pedidoOrq.idempotency_key = pedido.idempotency_key;
        pedidoOrq.novaOperacao = false;
        pedidoOrq.recuperacao = true;
    }
    if (pedido.recuperacao === true) {
        pedidoOrq.recuperacao = true;
        pedidoOrq.novaOperacao = false;
    }

    const resultado = await Orq.executarParcial(pdvSessaoPagamentoSequencial, pedidoOrq, {
        processarPagamentoTEF,
        // COR-03: entrada explícita sequencial (stamp server-side).
        persistirVendaAguardandoTef: persistirVendaAguardandoTefSequencialPdv,
        montarPayloadVenda: montarPayloadVendaAguardandoTefSequencialPdv,
        recomporComposicaoFiscal: recomporComposicaoFiscalSequencialPdv,
        confirmarVendaSequencial: (vendaId, retornoTef, opcoes) => confirmarVendaComTefPdv(
            vendaId,
            retornoTef,
            {
                ...(opcoes || {}),
                emitir_fiscal: pdvEmitirFiscalNaVenda === true
                    || (opcoes && opcoes.emitir_fiscal === true),
                fluxo_venda: (pdvEmitirFiscalNaVenda === true
                    || (opcoes && opcoes.emitir_fiscal === true))
                    ? 'fiscal'
                    : 'nao_fiscal'
            }
        ),
        normalizarTipoTef: TefFluxo.normalizarTipoTef
            ? (t) => TefFluxo.normalizarTipoTef(t)
            : null
    });

    if (resultado.vendaId) {
        window.__pdvVendaAguardandoTefId = resultado.vendaId;
    }

    const visao = (resultado.sessao && resultado.sessao.valorEmAberto != null)
        ? resultado.sessao
        : pdvSessaoPagamentoSequencial.visao();

    if (Ui) Ui.atualizarPainel(visao);

    if (resultado.aprovado) {
        const ModalTef = window.PdvTefProcessamentoModal;
        // Após quitação confirmada, rearma o canal (débito/crédito/PIX) para a próxima venda.
        // Crédito: resultado.tipo/forma vinham vazios no sequencial → rearme caía no slot errado.
        try {
            const Hom28 = window.PdvTef28Homologacao;
            const tipoRearme = resultado.tipo
                || resultado.modalidade
                || resultado.forma
                || (resultado.operacao && (resultado.operacao.forma_pagamento || resultado.operacao.forma))
                || (pedido && pedido.forma)
                || formaPagamentoSelecionadaPDV;
            const slotRearme = Hom28 && typeof Hom28.slotIdParaTipo === 'function'
                ? Hom28.slotIdParaTipo(tipoRearme)
                : null;
            if (slotRearme && Hom28 && typeof Hom28.rearmarCobrancaSlotTef28 === 'function') {
                await Hom28.rearmarCobrancaSlotTef28(slotRearme).catch(() => {});
            }
        } catch (_) { /* ignore */ }
        const encerrarModalTefParcial = () => {
            // SEQ-02: parcial com saldo (ou falha de fechamento) não envia VENDA_CONCLUIDA;
            // sem encerrar(), o modal fica preso em “Vínculo TEF ↔ venda” e bloqueia a 2ª cobrança.
            try {
                if (ModalTef && typeof ModalTef.encerrar === 'function') {
                    ModalTef.encerrar();
                } else if (ModalTef && typeof ModalTef.fechar === 'function') {
                    ModalTef.fechar(true);
                }
            } catch (_) { /* ignore */ }
        };
        if (resultado.composicaoFiscalSincronizada === true
            && resultado.composicaoFiscalValida === true
            && ModalTef && typeof ModalTef.notificar === 'function') {
            ModalTef.notificar({
                tipo: 'PERSISTINDO_VENDA',
                vendaId: resultado.vendaId,
                tefVinculada: true,
                fonte: 'local'
            });
        }
        marcarComposicaoSequencialEletronicaPendentePdv(resultado.vendaId);
        if (resultado.composicaoFiscalSincronizada !== true
            || resultado.composicaoFiscalValida !== true) {
            encerrarModalTefParcial();
            if (typeof showNotification === 'function') {
                showNotification(
                    'Pagamento aprovado, mas a composição fiscal não foi revalidada. Nenhuma nova cobrança será iniciada até a sincronização.',
                    'warning'
                );
            }
            return;
        }
        if (ModalTef && typeof ModalTef.notificar === 'function') {
            ModalTef.notificar({
                tipo: 'TEF_VINCULADO',
                vendaId: resultado.vendaId,
                tefVinculada: true,
                fonte: 'local'
            });
        }
        if (resultado.aguardandoConfirmacaoMultiTef) {
            if (resultado.confirmacaoMultiTefExecutada && resultado.confirmacaoMultiTef) {
                if (resultado.confirmacaoMultiTef.sucesso !== false
                    && resultado.confirmacaoMultiTef.status === 'concluida') {
                    if (ModalTef && typeof ModalTef.notificar === 'function') {
                        ModalTef.notificar({
                            tipo: 'VENDA_CONCLUIDA',
                            vendaId: resultado.vendaId,
                            tefVinculada: true,
                            fonte: 'local'
                        });
                    }
                    encerrarModalTefParcial();
                    if (typeof showNotification === 'function') {
                        showNotification(
                            'Venda sequencial concluída. Todas as operações confirmadas foram fechadas uma única vez.',
                            'success'
                        );
                    }
                    const confMulti = resultado.confirmacaoMultiTef;
                    const vendaIdMulti = Number(resultado.vendaId || confMulti.venda_id || confMulti.id || 0);
                    const emitirFiscalMulti = pdvEmitirFiscalNaVenda === true
                        || confMulti.emitir_fiscal === true
                        || String(confMulti.fluxo_venda || '').toLowerCase() === 'fiscal'
                        || Number(confMulti.valor_fiscal || 0) > 0;
                    // Sucesso S3: não preservar marca de “aguarda multi-TEF”.
                    pdvSessaoPagamentoSequencial = null;
                    limparProtecaoSequencialMultiTefAposCancelamentoPdv(vendaIdMulti);
                    limparSessaoPagamentoSequencialPdv();
                    autorizarFechamentoModalRecebimentoPdv();
                    try {
                        const modalPag = document.getElementById('modalPagamentoPDV');
                        if (modalPag && window.bootstrap && window.bootstrap.Modal) {
                            const instPag = window.bootstrap.Modal.getInstance(modalPag);
                            if (instPag) {
                                instPag.hide();
                                instPag.dispose();
                            }
                        }
                        $('#modalPagamentoPDV').modal('hide');
                    } catch (_) {
                        try { $('#modalPagamentoPDV').modal('hide'); } catch (__) { /* ignore */ }
                    }
                    finalizarPosVenda();
                    if (emitirFiscalMulti && vendaIdMulti > 0) {
                        setTimeout(
                            () => processarFiscalPosPagamentoPosVenda(vendaIdMulti, confMulti),
                            150
                        );
                    }
                    return;
                }
            }
            encerrarModalTefParcial();
            if (typeof showNotification === 'function') {
                showNotification(
                    (resultado.confirmacaoMultiTef && resultado.confirmacaoMultiTef.error)
                        || 'Saldo zerado, mas a confirmação multi-TEF não pôde ser concluída. Venda permanece pendente.',
                    'warning'
                );
            }
            return;
        }
        // Há saldo: fecha o modal da 1ª cobrança e devolve o painel sequencial.
        encerrarModalTefParcial();
        if (typeof showNotification === 'function') {
            showNotification(
                resultado.recuperacao
                    ? 'Recuperação concluída. Pagamento eletrônico confirmado.'
                    : 'Pagamento eletrônico confirmado. Continue o recebimento do saldo.',
                'success'
            );
        }
        return;
    }

    const liberarCanalAposFalhaTef = async () => {
        try {
            if (typeof pdvDestravarUiAposDesfechoTef === 'function') {
                pdvDestravarUiAposDesfechoTef();
            } else {
                const ModalTefFail = window.PdvTefProcessamentoModal;
                if (ModalTefFail && typeof ModalTefFail.encerrar === 'function') {
                    ModalTefFail.encerrar();
                } else if (ModalTefFail && typeof ModalTefFail.fechar === 'function') {
                    ModalTefFail.fechar(true);
                }
            }
        } catch (_) { /* ignore */ }
        try {
            if (typeof fecharPainelValorPagamentoSequencialPdv === 'function') {
                fecharPainelValorPagamentoSequencialPdv();
            }
        } catch (_) { /* ignore */ }
        const vendaFail = Number(resultado.vendaId || window.__pdvVendaAguardandoTefId || 0);
        const tefFail = Number(
            resultado.tef_transacao_id
            || resultado.transacao_id
            || (resultado.retorno && (resultado.retorno.transacao_id || resultado.retorno.tef_transacao_id))
            || 0
        );
        let liberouNovaCobranca = false;
        // Timeout/abandono sem NSU: encerra pendente e libera nova cobrança (não trava “comunicação”).
        if (vendaFail > 0 && typeof liberarFormaPagamentoTefPdv === 'function') {
            try {
                const escopoFail = window.__pdvEscopoVendaSequencial
                    && Number(window.__pdvEscopoVendaSequencial.vendaId) === vendaFail
                    ? window.__pdvEscopoVendaSequencial
                    : {};
                const libera = await liberarFormaPagamentoTefPdv(
                    vendaFail,
                    tefFail > 0 ? tefFail : null,
                    escopoFail
                );
                if (libera && (libera.sucesso === true || libera.podeNovaCobranca === true)) {
                    liberouNovaCobranca = libera.podeNovaCobranca === true || libera.sucesso === true;
                    if (typeof pdvSessaoPagamentoSequencial?.descartarInconclusivaPendente === 'function') {
                        pdvSessaoPagamentoSequencial.descartarInconclusivaPendente(
                            resultado.inconclusivo ? 'TIMEOUT_SEM_NSU' : 'FALHA_TEF_SEM_NSU'
                        );
                    } else if (typeof pdvSessaoPagamentoSequencial?.liberarProcessamentoSemRegistrar === 'function') {
                        pdvSessaoPagamentoSequencial.liberarProcessamentoSemRegistrar();
                    }
                }
            } catch (_) { /* ignore */ }
        } else if (resultado.inconclusivo
            && typeof pdvSessaoPagamentoSequencial?.descartarInconclusivaPendente === 'function') {
            // Sem venda ainda: timeout pré-vínculo — não trava Débito/Crédito/PIX.
            pdvSessaoPagamentoSequencial.descartarInconclusivaPendente('TIMEOUT_SEM_VENDA');
            liberouNovaCobranca = true;
        }
        try {
            const Hom28 = window.PdvTef28Homologacao;
            const tipoFail = resultado.tipo || resultado.modalidade || pedido?.forma
                || formaPagamentoSelecionadaPDV;
            const slotFail = Hom28 && typeof Hom28.slotIdParaTipo === 'function'
                ? Hom28.slotIdParaTipo(tipoFail)
                : null;
            if (slotFail && Hom28 && typeof Hom28.prepararSlotNovaCobrancaTef28 === 'function') {
                await Hom28.prepararSlotNovaCobrancaTef28(slotFail, vendaFail > 0 ? vendaFail : 0)
                    .catch(() => {});
            }
        } catch (_) { /* ignore */ }
        // Modal TEF em cima do recebimento pode deixar backdrop órfão / overlay de valor.
        try {
            const modalPag = document.getElementById('modalPagamentoPDV');
            const recebimentoAberto = modalPag && modalPag.classList.contains('show');
            const backdrops = Array.from(document.querySelectorAll('.modal-backdrop'));
            if (recebimentoAberto) {
                backdrops.slice(1).forEach((b) => b.remove());
                document.body.classList.add('modal-open');
            } else if (typeof limparModaisTravados === 'function') {
                limparModaisTravados();
            }
            const UiFail = window.PdvRecebimentoSequencialUi;
            if (UiFail && typeof UiFail.atualizarPainel === 'function'
                && pdvSessaoPagamentoSequencial
                && typeof pdvSessaoPagamentoSequencial.visao === 'function') {
                UiFail.atualizarPainel(pdvSessaoPagamentoSequencial.visao());
            }
            reativarAtalhosRecebimentoSeAbertoPdv();
        } catch (_) { /* ignore */ }
        return liberouNovaCobranca;
    };

    if (resultado.inconclusivo) {
        const liberou = await liberarCanalAposFalhaTef();
        const msgTimeout = /timeout/i.test(String(resultado.mensagem || resultado.codigo || ''));
        if (typeof showNotification === 'function') {
            showNotification(
                liberou || msgTimeout
                    ? 'TEF sem resposta do pinpad (timeout). Tentativa liberada — pode cobrar de novo o saldo.'
                    : 'Resultado inconclusivo. Tentativa liberada se não houve NSU; use Recuperar só se a operação puder ter sido autorizada.',
                'warning'
            );
        }
        return;
    }

    const textoLease = [
        resultado.mensagem,
        resultado.codigo,
        resultado.retorno && (resultado.retorno.mensagem || resultado.retorno.error || resultado.retorno.codigo)
    ].join(' ');
    if (/RUNTIME_OCUPADO|GLOBAL_SERIALIZE|runtime:destaxa:global ocupado/i.test(textoLease)) {
        await liberarCanalAposFalhaTef();
        if (typeof showNotification === 'function') {
            showNotification(
                'A maquineta está ocupada pela cobrança já capturada. Feche e abra o sistema e cobre só o saldo. Esse aviso não é recusa do cartão.',
                'warning'
            );
        }
        return;
    }

    if (resultado.recusado || resultado.codigo === 'TEF_RECUSADO') {
        await liberarCanalAposFalhaTef();
        const msgQr = String(
            resultado.mensagem
            || (resultado.retorno && resultado.retorno.mensagem)
            || ''
        );
        if (typeof showNotification === 'function') {
            showNotification(
                /tempo esgotado na leitura do qr code/i.test(msgQr)
                    ? msgQr
                    : (resultado.composicaoFiscalValida === true
                        ? 'Pagamento recusado. Saldo em aberto preservado e composição fiscal recalculada.'
                        : 'Pagamento recusado. Saldo em aberto preservado, mas a composição fiscal não foi revalidada.'),
                'warning'
            );
        }
        return;
    }

    await liberarCanalAposFalhaTef();
    if (typeof showNotification === 'function') {
        showNotification(resultado.mensagem || 'Não foi possível concluir o pagamento eletrônico.', 'warning');
    }
}

/** COR-01 — recuperação explícita via UI (mesma idempotency_key). */
async function recuperarInconclusivoSequencialPdv() {
    const Ui = window.PdvRecebimentoSequencialUi;
    if (!pdvSessaoPagamentoSequencial
        || typeof pdvSessaoPagamentoSequencial.prepararRecuperacaoInconclusiva !== 'function') {
        // Sem sessão em memória: tenta retomar venda sequencial pendente (hint / aguardando).
        const Prot = window.PdvSeqMultiTefProtecao;
        const hint = Prot && typeof Prot.lerHint === 'function' ? Prot.lerHint() : null;
        const vendaHint = Number(
            (hint && hint.vendaId)
            || window.__pdvVendaAguardandoTefId
            || 0
        );
        if (vendaHint > 0) {
            await retomarPagamentoSequencialVendaPdv(vendaHint);
            return;
        }
        if (typeof showNotification === 'function') {
            showNotification(
                'Sessão sequencial indisponível. Use retomarPagamentoSequencialVendaPdv(vendaId) ou abra a venda pendente.',
                'warning'
            );
        }
        return;
    }
    const prep = pdvSessaoPagamentoSequencial.prepararRecuperacaoInconclusiva();
    if (!prep.ok) {
        if (typeof showNotification === 'function') {
            showNotification(prep.mensagem || 'Recuperação não disponível.', 'warning');
        }
        if (Ui) Ui.atualizarPainel(prep);
        return;
    }
    await executarEletronicoParcialSequencialPdv(prep);
}

/**
 * Grava a venda como aguardando_pagamento assim que o Recebimento abre (F10),
 * antes de qualquer forma de pagamento — para sobreviver a reinício/queda.
 */
async function garantirVendaPersistidaAoAbrirRecebimentoPdv(sessao) {
    const Orq = window.PdvPagamentoSequencialEletronico;
    if (Orq && typeof Orq.garantirVendaAguardando === 'function') {
        const r = await Orq.garantirVendaAguardando(sessao, {
            persistirVendaAguardandoTef: persistirVendaAguardandoTefSequencialPdv,
            montarPayloadVenda: montarPayloadVendaAguardandoTefSequencialPdv
        });
        if (r && r.ok && r.vendaId) {
            marcarComposicaoSequencialEletronicaPendentePdv(r.vendaId);
            try { persistirVendaAbertaPdv(); } catch (_) { /* ignore */ }
        }
        return r;
    }
    const existente = Number(
        (sessao && typeof sessao.obterVendaId === 'function' && sessao.obterVendaId())
        || window.__pdvVendaAguardandoTefId
        || 0
    );
    if (existente > 0) {
        return { ok: true, vendaId: existente, persistiuAgora: false };
    }
    const payload = await montarPayloadVendaAguardandoTefSequencialPdv();
    const pendente = await persistirVendaAguardandoTefSequencialPdv(payload);
    const vendaId = Number((pendente && (pendente.venda_id || pendente.id)) || 0);
    if (!(vendaId > 0)) {
        return { ok: false, codigo: 'VENDA_AGUARDANDO_SEM_ID', mensagem: 'Persistência sem venda_id.' };
    }
    if (sessao && typeof sessao.definirVendaId === 'function') {
        const vinculo = sessao.definirVendaId(vendaId);
        if (!vinculo.ok) return vinculo;
    }
    marcarComposicaoSequencialEletronicaPendentePdv(vendaId);
    try { persistirVendaAbertaPdv(); } catch (_) { /* ignore */ }
    return { ok: true, vendaId, persistiuAgora: true };
}

/** Recarrega itens/cliente da venda no carrinho do PDV (autoridade = banco). */
async function hidratarCarrinhoDaVendaPersistidaPdv(vendaId) {
    const id = Number(vendaId);
    if (!(id > 0)) return null;
    const token = localStorage.getItem('token') || sessionStorage.getItem('token') || '';
    const response = await fetch(`${API_URL}/vendas/${id}`, {
        method: 'GET',
        headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/json'
        }
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
        const erro = new Error(data.error || `Falha ao carregar venda #${id}.`);
        erro.codigo = 'VENDA_CARREGAR_FALHOU';
        throw erro;
    }
    const itens = Array.isArray(data.itens) ? data.itens : [];
    if (itens.length > 0) {
        carrinho = itens.map((vi) => {
            const item = {
                id: Number(vi.produto_id),
                nome: vi.produto_nome || vi.nome || 'Produto',
                codigo: vi.produto_codigo || vi.codigo || '',
                quantidade: Number(vi.quantidade || 0),
                preco_unitario: Number(vi.preco_unitario || 0),
                desconto_percentual: Number(vi.desconto_percentual || 0),
                desconto_valor: Number(vi.desconto_valor || 0),
                subtotal: Number(vi.subtotal || 0) > 0
                    ? Number(vi.subtotal)
                    : Math.max(0, Math.round((Number(vi.quantidade || 0) * Number(vi.preco_unitario || 0) - Number(vi.desconto_valor || 0)) * 100) / 100),
                subtotal_exibicao: Number(vi.subtotal || 0) > 0
                    ? Number(vi.subtotal)
                    : Math.max(0, Math.round((Number(vi.quantidade || 0) * Number(vi.preco_unitario || 0) - Number(vi.desconto_valor || 0)) * 100) / 100),
                unidade: vi.unidade || 'UN'
            };
            if (typeof PDVItemCompositionService !== 'undefined'
                && typeof PDVItemCompositionService.garantirLinhaId === 'function') {
                PDVItemCompositionService.garantirLinhaId(item);
            } else if (!item.linha_id) {
                item.linha_id = 'L' + Date.now() + '_' + Math.floor(Math.random() * 1e6);
            }
            return item;
        });
        if (typeof sincronizarCarrinhoGlobalPdv === 'function') sincronizarCarrinhoGlobalPdv();
        if (typeof calcularTotal === 'function') calcularTotal();
        if (typeof atualizarCarrinho === 'function') atualizarCarrinho();
    }
    if (data.cliente_id && !clienteSelecionado) {
        clienteSelecionado = {
            id: Number(data.cliente_id),
            nome: data.cliente_nome || null,
            cpf_cnpj: data.cliente_cpf || null
        };
        if (typeof selecionarCliente === 'function') {
            try { selecionarCliente(clienteSelecionado); } catch (_) { /* ignore */ }
        }
    }
    if (data.desconto != null && $('#descontoPdv').length) {
        $('#descontoPdv').val(Number(data.desconto) || 0);
    }
    if (data.acrescimo != null && $('#acrescimoPdv').length) {
        $('#acrescimoPdv').val(Number(data.acrescimo) || 0);
    }
    window.__pdvVendaAguardandoTefId = id;
    try { persistirVendaAbertaPdv(); } catch (_) { /* ignore */ }
    return data;
}

/**
 * Após reinício: se houver venda em recebimento (hint/localStorage + banco),
 * pergunta se o operador quer continuar de onde parou.
 */
async function oferecerRetomadaVendaRecebimentoPdv() {
    if (window.__pdvOfereceuRetomadaRecebimento) return { ok: false, codigo: 'JA_OFERECIDO' };
    window.__pdvOfereceuRetomadaRecebimento = true;

    const Prot = window.PdvSeqMultiTefProtecao;
    const hint = Prot && typeof Prot.lerHint === 'function' ? Prot.lerHint() : null;
    let vendaId = Number((hint && hint.vendaId) || window.__pdvVendaAguardandoTefId || 0);
    try {
        const raw = localStorage.getItem(chaveVendaAbertaPdv());
        const snap = raw ? JSON.parse(raw) : null;
        if (snap && Number(snap.vendaId) > 0
            && (snap.fase === 'recebimento' || Number(snap.vendaId) === vendaId || !vendaId)) {
            vendaId = Number(snap.vendaId);
        }
    } catch (_) { /* ignore */ }
    if (!(vendaId > 0)) return { ok: false, codigo: 'SEM_VENDA' };

    const estado = await consultarEstadoTefVendaSequencialPdv(vendaId);
    if (!estado || estado.sucesso === false) return { ok: false, codigo: 'CONSULTA_FALHOU' };
    const status = String(estado.status || estado.status_pagamento || '').toLowerCase();
    if (status === 'concluida' || status === 'quitada' || status === 'cancelada') {
        return { ok: false, codigo: 'JA_FINALIZADA' };
    }
    const aguardando = estado.aguardando_pagamento === true || status === 'aguardando_pagamento';
    if (!aguardando && !(estado.composicao_sequencial === true)) {
        return { ok: false, codigo: 'NAO_PENDENTE' };
    }

    const total = Number(estado.total || 0);
    const pago = Number(estado.soma_aprovados || 0);
    const aberto = Math.max(0, Math.round((total - pago) * 100) / 100);
    const fmt = (n) => Number(n || 0).toFixed(2).replace('.', ',');
    const ok = window.confirm(
        `Venda #${vendaId} estava em recebimento quando o sistema parou.\n\n`
        + `Total R$ ${fmt(total)} · Já pago R$ ${fmt(pago)} · Em aberto R$ ${fmt(aberto)}\n\n`
        + 'Continuar de onde parou?'
    );
    if (!ok) {
        // Operador recusou retomada: limpa marcadores locais; cancela no banco se não houver TEF pago.
        if (pago <= 0.009) {
            try {
                if (typeof cancelarVendaAguardandoTefPdv === 'function') {
                    await cancelarVendaAguardandoTefPdv(vendaId);
                }
            } catch (_) { /* ignore */ }
            try {
                if (Prot && typeof Prot.limparHint === 'function') Prot.limparHint();
            } catch (_) { /* ignore */ }
            window.__pdvVendaAguardandoTefId = null;
            try { limparVendaAbertaPersistidaPdv(); } catch (_) { /* ignore */ }
        }
        return { ok: false, codigo: 'OPERADOR_RECUSOU' };
    }
    return retomarPagamentoSequencialVendaPdv(vendaId);
}

window.oferecerRetomadaVendaRecebimentoPdv = oferecerRetomadaVendaRecebimentoPdv;

async function consultarCentralRecuperacaoPdv() {
    const token = localStorage.getItem('token') || sessionStorage.getItem('token') || '';
    if (!token || document.getElementById('pdv-vendas-interrompidas')) return { ok: false };
    const params = new URLSearchParams();
    const tid = typeof obterTerminalIdPdv === 'function' ? Number(obterTerminalIdPdv() || 0) : 0;
    if (Number.isInteger(tid) && tid > 0) params.set('terminal_id', String(tid));
    const response = await fetch(`${API_URL}/vendas/recuperacao/interrompidas?${params.toString()}`, {
        method: 'GET',
        headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/json'
        }
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) return { ok: false, codigo: data.codigo || 'CONSULTA_FALHOU' };
    const vendas = Array.isArray(data.vendas) ? data.vendas : [];
    if (!vendas.length) return { ok: true, vendas: [] };
    window.__pdvRecuperacaoConsulta = data;
    const blocos = vendas.map((venda, indice) => {
        const tentativas = (Array.isArray(venda.tentativas) ? venda.tentativas : []).map((item) => (
            `<li>Tentativa ${escapeHtml(item.origem || '')} #${Number(item.id || 0)}`
            + ` · ${escapeHtml(item.rotulo || '')}`
            + ` · ${escapeHtml(item.tipo || '')}`
            + ` · status ${escapeHtml(item.status_registrado || '—')}`
            + ` · estado ${escapeHtml(item.estado_financeiro_registrado || '—')}`
            + ` · NSU ${escapeHtml(item.nsu || '—')}</li>`
        )).join('');
        const fmtRec = (n) => Number(n || 0).toFixed(2).replace('.', ',');
        const cartoes = (Array.isArray(venda.tentativas) ? venda.tentativas : [])
            .filter((item) => (item.origem || 'tef') === 'tef')
            .map((item) => `${escapeHtml(item.bandeira || item.tipo || 'cartão')}`
              + ` R$ ${fmtRec(item.valor)}`
              + ` · ${escapeHtml(item.resultado_financeiro || item.rotulo || '')}`
              + ` · NSU ${escapeHtml(item.nsu || '—')}`)
            .join('<br>');
        return `<article class="border rounded p-2 mb-2">
            <strong>Venda #${Number(venda.venda_id)} · ${escapeHtml(venda.rotulo || '')}</strong>
            <div>Total R$ ${fmtRec(venda.total)} · Pago comprovado R$ ${fmtRec(venda.pago_comprovado)} · Saldo R$ ${fmtRec(venda.saldo_restante)}</div>
            <div>${Number(venda.quantidade_cartoes || 0)} cartão(ões)</div>
            <div>${cartoes || 'Nenhuma tentativa de cartão'}</div>
            <div>Situação: ${escapeHtml(venda.situacao_recuperacao || '')}</div>
            <div>Confirmação comercial: não registrada</div>
            ${venda.mais_de_uma_tentativa ? '<div>Mais de uma tentativa</div>' : ''}
            ${venda.observacao_nsu ? `<div>${escapeHtml(venda.observacao_nsu)}</div>` : ''}
            <button type="button" class="btn btn-sm btn-outline-secondary mt-1" data-rec-detalhe="${indice}">Ver detalhes</button>
            ${venda.continuar_recebimento_permitido === true
              ? `<button type="button" class="btn btn-sm btn-primary mt-1 ms-1" data-rec-continuar="${Number(venda.venda_id)}">Continuar recebimento</button>`
              : '<div class="small text-warning mt-1">Aguardar reconciliação. Nenhuma nova cobrança.</div>'}
            ${venda.estorno_primeira_compra_permitido === true && Number(venda.tef_estorno_id) > 0
              ? `<button type="button" class="btn btn-sm btn-outline-danger mt-1 ms-1" data-rec-estornar="${Number(venda.venda_id)}" data-rec-tef="${Number(venda.tef_estorno_id)}">Estornar a primeira compra</button>`
              : ''}
            ${venda.regularizacao_comercial_permitida === true
              ? `<button type="button" class="btn btn-sm btn-primary mt-1 ms-1" data-rec-regularizar="${Number(venda.venda_id)}">Regularizar sem nova cobrança</button>`
              : ''}
            ${venda.cancelamento_sem_captura_permitido === true
              ? `<button type="button" class="btn btn-sm btn-outline-danger mt-1 ms-1" data-rec-cancelar="${Number(venda.venda_id)}" onclick="window.pdvCancelarVendaInterrompida(this)">Cancelar venda sem pagamento</button>`
              : ''}
            <ul class="mt-2 mb-0" id="rec-detalhe-${indice}" hidden>${tentativas}</ul>
        </article>`;
    }).join('');
    const painel = document.createElement('div');
    painel.id = 'pdv-vendas-interrompidas';
    painel.innerHTML = `
        <div class="pdv-vendas-interrompidas-caixa" role="dialog" aria-modal="true" aria-labelledby="pdv-vendas-interrompidas-titulo">
            <div class="pdv-vendas-interrompidas-topo">
                <h5 id="pdv-vendas-interrompidas-titulo">Vendas interrompidas</h5>
                <button type="button" class="btn-close" aria-label="Fechar" onclick="var el=document.getElementById('pdv-vendas-interrompidas'); if(el) el.remove();"></button>
            </div>
            <p class="text-muted">A regularização só ocorre com aprovação já comprovada. Não gera nova cobrança e não emite NFC-e.</p>
            ${blocos}
            <div class="text-end mt-2">
                <button type="button" class="btn btn-secondary" onclick="var el=document.getElementById('pdv-vendas-interrompidas'); if(el) el.remove();">Fechar</button>
            </div>
        </div>`;
    document.body.appendChild(painel);
    $('#pdv-vendas-interrompidas').on('click', '[data-rec-estornar]', function () {
        const vendaId = Number($(this).attr('data-rec-estornar'));
        const tefId = Number($(this).attr('data-rec-tef'));
        const painelAberto = document.getElementById('pdv-vendas-interrompidas');
        if (painelAberto) painelAberto.remove();
        if (typeof window.abrirEstornoTefPdvSeguro !== 'function') return;
        window.abrirEstornoTefPdvSeguro(vendaId, { tefTransacaoId: tefId });
    });
    $('#pdv-vendas-interrompidas').on('click', '[data-rec-continuar]', function () {
        const vendaId = Number($(this).attr('data-rec-continuar'));
        const painelAberto = document.getElementById('pdv-vendas-interrompidas');
        if (painelAberto) painelAberto.remove();
        retomarPagamentoSequencialVendaPdv(vendaId);
    });
    $('#pdv-vendas-interrompidas').on('click', '[data-rec-detalhe]', function () {
        const id = `#rec-detalhe-${Number($(this).attr('data-rec-detalhe'))}`;
        $(id).prop('hidden', !$(id).prop('hidden'));
    });
    window.pdvCancelarVendaInterrompida = async function (botao) {
        const el = botao;
        const vendaId = Number(el.getAttribute('data-rec-cancelar'));
        if (!Number.isInteger(vendaId) || vendaId <= 0 || el.disabled) return;
        el.disabled = true;
        el.textContent = 'Cancelando...';
        const article = el.closest('article');
        const controle = new AbortController();
        const prazo = setTimeout(() => controle.abort(), 12000);
        try {
            const resp = await fetch(`${API_URL}/vendas/${vendaId}/recuperacao/cancelar-sem-captura`, {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${token}`,
                    'Content-Type': 'application/json',
                    Accept: 'application/json'
                },
                body: '{}',
                signal: controle.signal
            });
            clearTimeout(prazo);
            const corpo = await resp.json().catch(() => ({}));
            const texto = corpo.message || corpo.error || (resp.ok
                ? 'Venda cancelada.'
                : (corpo.codigo || 'A venda não foi cancelada.'));
            if (article) {
                let aviso = article.querySelector('.rec-cancelar-aviso');
                if (!aviso) {
                    aviso = document.createElement('div');
                    aviso.className = 'rec-cancelar-aviso';
                    article.appendChild(aviso);
                }
                aviso.textContent = texto;
            }
            if (!resp.ok) {
                el.disabled = false;
                el.textContent = 'Cancelar venda sem pagamento';
                return;
            }
            if (Number(window.__pdvVendaAguardandoTefId) === vendaId
                || Number(window.__pdvVendaUnitariaReusoId) === vendaId) {
                autorizarFechamentoModalRecebimentoPdv();
                limparSessaoPagamentoSequencialPdv();
                fecharModalPagamentoPdvSeAberto();
                carrinho = [];
                window.__pdvVendaAguardandoTefId = null;
                window.__pdvVendaUnitariaReusoId = null;
                try { limparVendaAbertaPersistidaPdv(); } catch (_) { /* ignore */ }
                try { sincronizarCarrinhoGlobalPdv(); } catch (_) { /* ignore */ }
                try { atualizarCarrinho(); } catch (_) { /* ignore */ }
                try { calcularTotal(); } catch (_) { /* ignore */ }
            }
            if (article) article.remove();
            const restante = document.querySelector('#pdv-vendas-interrompidas article');
            if (!restante) {
                const painelAberto = document.getElementById('pdv-vendas-interrompidas');
                if (painelAberto) painelAberto.remove();
            }
        } catch (erro) {
            clearTimeout(prazo);
            el.disabled = false;
            el.textContent = 'Cancelar venda sem pagamento';
            if (article) {
                const aviso = document.createElement('div');
                aviso.className = 'rec-cancelar-aviso';
                aviso.textContent = erro && erro.name === 'AbortError'
                    ? 'O cancelamento não respondeu. Feche o sistema e abra de novo.'
                    : (erro && erro.message ? erro.message : 'Falha ao cancelar.');
                article.appendChild(aviso);
            }
        }
    };
    $('#pdv-vendas-interrompidas').on('click', '[data-rec-regularizar]', async function () {
        const botao = $(this);
        const vendaId = Number(botao.attr('data-rec-regularizar'));
        botao.prop('disabled', true);
        const resp = await fetch(`${API_URL}/vendas/${vendaId}/recuperacao/finalizar-comercial`, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json',
                Accept: 'application/json'
            },
            body: '{}'
        });
        const corpo = await resp.json().catch(() => ({}));
        const texto = corpo.message || corpo.error || (resp.ok
            ? 'Venda regularizada sem nova cobrança.'
            : 'A venda não foi regularizada.');
        botao.after(`<div class="small mt-1">${escapeHtml(texto)}</div>`);
    });
    return { ok: true, vendas };
}

window.consultarCentralRecuperacaoPdv = consultarCentralRecuperacaoPdv;

/**
 * SEQ-02 — retoma venda sequencial já persistida (ex.: #98 com 1º TEF ok e saldo aberto).
 * Não cria venda nova. Não inicia cobrança TEF sozinha — só reabre o painel com o que já foi pago.
 */
async function retomarPagamentoSequencialVendaPdv(vendaId) {
    const SeqApi = window.PdvPagamentoSequencial;
    const Ui = window.PdvRecebimentoSequencialUi;
    const Orq = window.PdvPagamentoSequencialEletronico;
    const id = Number(vendaId);
    if (!Number.isInteger(id) || id <= 0) {
        if (typeof showNotification === 'function') {
            showNotification('Informe o id da venda sequencial para retomar.', 'warning');
        }
        return { ok: false, codigo: 'VENDA_ID_INVALIDO' };
    }
    if (!SeqApi || !Ui || !Orq) {
        if (typeof showNotification === 'function') {
            showNotification('Módulos do pagamento sequencial indisponíveis.', 'danger');
        }
        return { ok: false, codigo: 'MODULOS_AUSENTES' };
    }

    try {
        await hidratarCarrinhoDaVendaPersistidaPdv(id);
    } catch (erroHidrata) {
        console.warn('SEQ_RETOMADA_HIDRATAR_CARRINHO', erroHidrata);
    }

    const estado = await consultarEstadoTefVendaSequencialPdv(id);
    if (!estado || estado.sucesso === false) {
        if (typeof showNotification === 'function') {
            showNotification(`Não foi possível consultar a venda #${id}.`, 'danger');
        }
        return { ok: false, codigo: 'CONSULTA_FALHOU', estado };
    }
    if (estado.composicao_sequencial !== true) {
        if (typeof showNotification === 'function') {
            showNotification(`Venda #${id} não é composição sequencial.`, 'warning');
        }
        return { ok: false, codigo: 'NAO_SEQUENCIAL', estado };
    }
    if (String(estado.status_pagamento || '').toLowerCase() === 'quitada'
        || String(estado.status || '').toLowerCase() === 'concluida') {
        if (typeof showNotification === 'function') {
            showNotification(`Venda #${id} já está concluída/quitada — nada a retomar.`, 'info');
        }
        return { ok: false, codigo: 'JA_QUITADA', estado };
    }
    if (String(estado.status_pagamento || '').toLowerCase() === 'cancelada'
        || String(estado.status || '').toLowerCase() === 'cancelada') {
        if (typeof showNotification === 'function') {
            showNotification(`Venda #${id} está cancelada.`, 'warning');
        }
        return { ok: false, codigo: 'CANCELADA', estado };
    }

    const totalVenda = Number(estado.total);
    if (!(totalVenda > 0)) {
        if (typeof showNotification === 'function') {
            showNotification(`Total inválido na venda #${id}.`, 'danger');
        }
        return { ok: false, codigo: 'TOTAL_INVALIDO', estado };
    }

    aplicarIntencaoFiscalPagamentoSequencialPdv(estado);

    const escopoVenda = {
        terminal_id: Number(estado.terminal_id || 0) || null,
        caixa_sessao_id: Number(estado.caixa_sessao_id || 0) || null,
        operador_id: Number(estado.operador_id || 0) || null
    };
    window.__pdvEscopoVendaSequencial = { vendaId: id, ...escopoVenda };

    try {
        await recomporComposicaoFiscalSequencialPdv(id, escopoVenda);
    } catch (error) {
        console.error('SEQ_RETOMADA_RECOMPOSICAO_FALHOU', error);
        if (typeof showNotification === 'function') {
            showNotification(
                error.message || 'Falha ao revalidar composição. Verifique o terminal/caixa e tente de novo.',
                'warning'
            );
        }
    }

    pdvSessaoPagamentoSequencial = SeqApi.criar({ totalVenda });
    pdvSessaoPagamentoSequencial.iniciar();
    const vinculo = pdvSessaoPagamentoSequencial.definirVendaId(id);
    if (!vinculo.ok) {
        if (typeof showNotification === 'function') {
            showNotification(vinculo.mensagem || 'Falha ao vincular a venda na sessão.', 'danger');
        }
        return { ok: false, codigo: vinculo.codigo || 'VINCULO_FALHOU', vinculo };
    }

    const listaTef = Array.isArray(estado.transacoes) ? estado.transacoes : [];
    const capturados = listaTef.filter((tef) => {
        const status = String(tef && tef.status || '').toLowerCase();
        const financeiro = String(tef && (tef.financialState || tef.estado_financeiro) || '').toUpperCase();
        if (['negado', 'recusado', 'reprovado', 'cancelado', 'nao_realizada', 'erro'].includes(status)) {
            return false;
        }
        if (financeiro === 'UNKNOWN' || financeiro === 'PENDING' || status === 'pendente') return false;
        return status === 'aprovado'
            || ['CONFIRMED_SUCCESS', 'SUCESSO_CONFIRMADO', 'APPROVED', 'APROVADO'].includes(financeiro);
    });
    const aprovados = capturados.length
        ? capturados
        : (Array.isArray(estado.aprovados) ? estado.aprovados : []);
    for (const tef of aprovados) {
        pdvSessaoPagamentoSequencial.registrarEletronicoAprovado({
            forma: tef.tipo || 'cartao_debito',
            valor: Number(tef.valor),
            parcelas: Math.max(1, Number(tef.parcelas) || 1),
            tef_transacao_id: tef.id,
            nsu: tef.nsu || null,
            autorizacao: tef.autorizacao || null,
            idempotency_key: tef.idempotency_key || null,
            bandeira: tef.bandeira || null,
            adquirente: tef.adquirente || null
        });
    }

    marcarComposicaoSequencialEletronicaPendentePdv(id);

    const consultaId = ++pdvSeqPixConsultaId;
    const pixCacheOk = pixDisponibilidadeCacheResolvidaPdv(pdvSeqPixDisponibilidadeCache);
    if (!pixCacheOk) {
        pdvSeqPixDisponibilidadeCache = criarDisponibilidadePixOtimistaPdv();
    }
    const visao = pdvSessaoPagamentoSequencial.visao();
    try { pdvRemoverTodosModaisRecebimentoPdv('retomar-seq'); } catch (_) { /* ignore */ }
    $('#modal-container').html(Ui.montarHtmlModalRecebimento(visao, {
        pix: pdvSeqPixDisponibilidadeCache
    }));
    Ui.escolherForma = function (forma) {
        escolherFormaPagamentoSequencialPdv(forma);
    };
    Ui.cancelarTela = function () {
        abandonarRecebimentoPdv({ preservarCarrinho: true });
    };
    Ui.cancelarValor = function () {
        fecharPainelValorPagamentoSequencialPdv();
        if (pdvSessaoPagamentoSequencial) {
            pdvSessaoPagamentoSequencial.cancelarTentativa();
            Ui.atualizarPainel(pdvSessaoPagamentoSequencial.visao());
        }
    };
    Ui.confirmarValor = function () {
        confirmarValorPagamentoSequencialPdv();
    };
    Ui.recuperarInconclusivo = function () {
        recuperarInconclusivoSequencialPdv();
    };

    const modalElement = document.getElementById('modalPagamentoPDV');
    if (modalElement) {
        if (modalElement.parentElement !== document.body) {
            document.body.appendChild(modalElement);
        }
        instalarGuardFechamentoRecebimentoPdv(modalElement);
        const modal = bootstrap.Modal.getOrCreateInstance
            ? bootstrap.Modal.getOrCreateInstance(modalElement, { backdrop: 'static', keyboard: false })
            : new bootstrap.Modal(modalElement, { backdrop: 'static', keyboard: false });
        anexarAtalhosModalRecebimentoPdv({
            sequencial: true,
            aoCancelar: function () {
                Ui.cancelarTela();
            }
        });
        modal.show();
    }
    consultarDisponibilidadePixAposAberturaPdv(consultaId);

    const aberto = Number(visao.valorEmAberto || 0).toFixed(2).replace('.', ',');
    if (typeof showNotification === 'function') {
        showNotification(
            `Venda #${id} retomada. Já pago R$ ${Number(visao.totalConfirmado || 0).toFixed(2).replace('.', ',')}. `
            + `Em aberto R$ ${aberto}. Continue a 2ª cobrança.`,
            'success',
            12000
        );
    }
    return { ok: true, vendaId: id, visao, estado };
}

window.retomarPagamentoSequencialVendaPdv = retomarPagamentoSequencialVendaPdv;

function finalizarComposicaoSequencialDinheiroPdv() {
    if (!pdvSessaoPagamentoSequencial) return;
    if (!pdvSessaoPagamentoSequencial.podeFinalizarDinheiroNoLegado()) {
        if (typeof showNotification === 'function') {
            showNotification(
                pdvSessaoPagamentoSequencial.obterVendaId()
                    ? 'A venda sequencial já está persistida. O fluxo unitário foi bloqueado para evitar duplicidade; resolva a pendência TEF antes de iniciar outra venda.'
                    : 'Há saldo pendente. Continue o recebimento.',
                'warning'
            );
        }
        return;
    }
    // S2: composição com eletrônico NÃO fecha por saldo zero (S3).
    if (pdvSessaoPagamentoSequencial.temEletronicoConfirmado
        && pdvSessaoPagamentoSequencial.temEletronicoConfirmado()) {
        if (typeof showNotification === 'function') {
            showNotification(
                'Há pagamentos eletrônicos na composição. Confirmação multi-TEF será tratada na Sprint S3.',
                'info'
            );
        }
        return;
    }
    if (!pdvSessaoPagamentoSequencial.podeFinalizar()) {
        if (typeof showNotification === 'function') {
            showNotification('Há saldo pendente. Continue o recebimento.', 'warning');
        }
        return;
    }
    const exportados = pdvSessaoPagamentoSequencial.exportarPagamentosConfirmados();
    pagamentosMistos = exportados.map((p) => ({
        forma_pagamento: p.forma_pagamento,
        valor: p.valor,
        parcelas: p.parcelas || 1
    }));
    formaPagamentoSelecionadaPDV = pagamentosMistos.length > 1 ? 'misto' : 'dinheiro';
    fecharModalPagamentoPdvSeAberto();
    $(document).off('keydown.pagamentoPDV');
    pdvSessaoPagamentoSequencial = null;
    setTimeout(() => {
        mostrarModalDecisaoFiscal();
    }, 250);
}

function selecionarPagamentoPDV(forma) {
    $(document).off('keydown.pagamentoPDV');

    pagamentosMistos = [];
    formaPagamentoSelecionadaPDV = forma;
    if (forma !== 'cartao_credito') {
        parcelasCreditoSelecionadasPDV = 1;
    }

    const modalEl = document.getElementById('modalPagamentoPDV');
    const modal = bootstrap.Modal.getInstance(modalEl);

    if (document.activeElement) {
        document.activeElement.blur();
    }

    if (modal) {
        modal.hide();
    }

    if (forma === 'dinheiro') {
        mostrarModalTroco();
    } else if (forma === 'pix') {
        setTimeout(async () => {
            // 1) Pix automático (/pix/* Mercado Pago/Stone) quando configurado.
            // 2) Senão, com TEF Destaxa: PIX TEF (operação DLL PIX + permit TEF-28) — nunca /pix/*.
            // 3) Senão, decisão fiscal manual.
            const ativo = await pixAutomaticoHabilitado();
            if (ativo) {
                iniciarPixAutomaticoPDV();
                return;
            }
            const tefOn = await obterTefHabilitadoConfig();
            if (tefOn) {
                formaPagamentoSelecionadaPDV = 'pix_tef';
            }
            mostrarModalDecisaoFiscal();
        }, 300);
    } else if (forma === 'prazo') {
        mostrarModalClientePrazo();
    } else if (forma === 'cartao_credito') {
        // TEF-CREDITO-UI-01 — modal de parcelas antes da decisão fiscal / TEF.
        setTimeout(() => {
            const CreditoUi = window.PdvCreditoParcelas;
            if (!CreditoUi || typeof CreditoUi.abrirModalParcelasCredito !== 'function') {
                parcelasCreditoSelecionadasPDV = 1;
                mostrarModalDecisaoFiscal();
                return;
            }
            CreditoUi.abrirModalParcelasCredito({
                total: obterTotalVendaPDV(),
                padrao: 1,
                onConfirm(parcelas) {
                    parcelasCreditoSelecionadasPDV = parcelas;
                    formaPagamentoSelecionadaPDV = 'cartao_credito';
                    mostrarModalDecisaoFiscal();
                },
                onCancel() {
                    parcelasCreditoSelecionadasPDV = 1;
                    formaPagamentoSelecionadaPDV = null;
                    abrirTelaPagamentoBalcao();
                }
            });
        }, 300);
    } else {
        setTimeout(() => {
            mostrarModalDecisaoFiscal();
        }, 300);
    }
}

let intervaloConsultaPixPDV = null;
let pixAutomaticoAtivoCache = null;

async function pixAutomaticoHabilitado() {
    if (pixAutomaticoAtivoCache !== null) {
        return pixAutomaticoAtivoCache;
    }

    try {
        const resp = await fetch(`${API_URL}/pix/config`, {
            headers: {
                'Authorization': `Bearer ${localStorage.getItem('token')}`
            }
        });
        const data = await resp.json();
        pixAutomaticoAtivoCache = !!(data.success && data.config?.ativo);
        return pixAutomaticoAtivoCache;
    } catch (err) {
        console.error('Erro ao verificar Pix automático:', err);
        pixAutomaticoAtivoCache = false;
        return false;
    }
}

async function iniciarPixAutomaticoPDV(valorPix, opcoes = {}) {
    const ativo = await pixAutomaticoHabilitado();

    if (!ativo) {
        if (typeof opcoes.onPago === 'function') {
            opcoes.onPago();
        } else {
            setTimeout(() => mostrarModalDecisaoFiscal(), 300);
        }
        return;
    }

    const totalVenda = valorPix != null && Number(valorPix) > 0
        ? Math.round(Number(valorPix) * 100) / 100
        : obterTotalVendaPDV();

    if (totalVenda <= 0) {
        showNotification('O valor do Pix deve ser maior que zero.', 'warning');
        return;
    }

    try {
        showNotification('Gerando cobrança Pix...', 'info');

        const resp = await fetch(`${API_URL}/pix/criar-cobranca`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${localStorage.getItem('token')}`
            },
            body: JSON.stringify({
                valor: totalVenda,
                descricao: opcoes.modoMisto ? 'Venda PDV - Pagamento misto' : 'Venda PDV'
            })
        });

        const data = await resp.json();

        if (!resp.ok || !data.success) {
            throw new Error(data.error || 'Erro ao gerar Pix.');
        }

        mostrarModalAguardandoPixPDV(data.cobranca, totalVenda, opcoes);
        consultarPixAteConfirmarPDV(data.cobranca.txid, opcoes);

    } catch (err) {
        console.error('Erro Pix automático:', err);
        showNotification(err.message || 'Erro ao gerar Pix.', 'danger');
    }
}

function mostrarModalAguardandoPixPDV(cobranca, totalVenda, opcoes = {}) {
    const qrImg = cobranca.qrCodeBase64
        ? `<img src="data:image/png;base64,${cobranca.qrCodeBase64}" alt="QR Code Pix" style="width:320px;height:320px;max-width:100%;display:block;">`
        : `<div class="alert alert-warning py-2 mb-0 small">QR Code não retornado. Use o Pix Copia e Cola.</div>`;

    $('#modal-container').html(`
        <div class="modal fade" id="modalPixAutomaticoPDV" tabindex="-1" data-bs-backdrop="static">
            <div class="modal-dialog modal-dialog-centered" style="max-width:380px;">
                <div class="modal-content border-0 shadow" style="border-radius:12px;overflow:hidden;">
                    <div class="modal-header text-white py-2 px-3" style="background:#0f766e;">
                        <div>
                            <h6 class="modal-title mb-0 fw-bold">Pagamento Pix Automático</h6>
                            <small class="opacity-75" style="font-size:0.75rem;">Aguardando confirmação bancária</small>
                        </div>
                    </div>

                    <div class="modal-body p-3 text-center">
                        <small class="text-muted">${opcoes.modoMisto ? 'Valor restante em Pix' : 'Total da venda'}</small>
                        <div class="mb-2" style="color:#0f766e;font-weight:700;font-size:1.5rem;">
                            R$ ${Number(totalVenda).toFixed(2).replace('.', ',')}
                        </div>
                        ${opcoes.modoMisto ? '<p class="text-muted small mb-2">Dinheiro já informado. Pague o restante via Pix.</p>' : ''}

                        <div class="bg-white border rounded p-1 d-inline-block mb-2">
                            ${qrImg}
                        </div>

                        <div class="alert alert-info py-1 px-2 mb-2 small">
                            <strong>Status:</strong>
                            <span id="statusPixPDV">Aguardando pagamento...</span>
                        </div>

                        <label class="form-label fw-bold small mb-1">Pix Copia e Cola</label>
                        <textarea id="pixCopiaColaPDV" class="form-control form-control-sm" rows="2" readonly style="font-size:0.7rem;">${cobranca.copiaCola || ''}</textarea>

                        <div class="d-grid gap-1 mt-2">
                            <button class="btn btn-outline-primary btn-sm" onclick="copiarPixCopiaColaPDV()">
                                Copiar Pix Copia e Cola
                            </button>
                            <button class="btn btn-outline-danger btn-sm" onclick="cancelarAguardandoPixPDV()">
                                Cancelar
                            </button>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    `);

    const modal = new bootstrap.Modal(document.getElementById('modalPixAutomaticoPDV'));
    modal.show();
}

function consultarPixAteConfirmarPDV(txid, opcoes = {}) {
    if (intervaloConsultaPixPDV) {
        clearInterval(intervaloConsultaPixPDV);
    }

    intervaloConsultaPixPDV = setInterval(async () => {
        try {
            const resp = await fetch(`${API_URL}/pix/status/${encodeURIComponent(txid)}`, {
                headers: {
                    'Authorization': `Bearer ${localStorage.getItem('token')}`
                }
            });
            const data = await resp.json();

            if (!resp.ok || !data.success) {
                throw new Error(data.error || 'Erro ao consultar Pix.');
            }

            const status = data.status.status;

            $('#statusPixPDV').text(status);

            if (status === 'PAGO') {
                clearInterval(intervaloConsultaPixPDV);
                intervaloConsultaPixPDV = null;

                $('#statusPixPDV').text('Pix confirmado!');

                setTimeout(() => {
                    const modalEl = document.getElementById('modalPixAutomaticoPDV');
                    const modal = bootstrap.Modal.getInstance(modalEl);

                    if (modal) modal.hide();

                    if (typeof opcoes.onPago === 'function') {
                        opcoes.onPago();
                    } else {
                        formaPagamentoSelecionadaPDV = 'pix';
                        setTimeout(() => {
                            mostrarModalDecisaoFiscal();
                        }, 300);
                    }
                }, 800);
            }

            if (['EXPIRADO', 'CANCELADO', 'ERRO'].includes(status)) {
                clearInterval(intervaloConsultaPixPDV);
                intervaloConsultaPixPDV = null;
                showNotification(`Pix ${status}. Gere uma nova cobrança.`, 'danger');
            }

        } catch (err) {
            console.error('Erro ao consultar Pix:', err);
        }
    }, 3000);
}

function copiarPixCopiaColaPDV() {
    const texto = $('#pixCopiaColaPDV').val();

    navigator.clipboard.writeText(texto)
        .then(() => showNotification('Pix Copia e Cola copiado.', 'success'))
        .catch(() => {
            $('#pixCopiaColaPDV').select();
            document.execCommand('copy');
            showNotification('Pix Copia e Cola copiado.', 'success');
        });
}

function cancelarAguardandoPixPDV() {
    if (intervaloConsultaPixPDV) {
        clearInterval(intervaloConsultaPixPDV);
        intervaloConsultaPixPDV = null;
    }

    const modalEl = document.getElementById('modalPixAutomaticoPDV');
    const modal = bootstrap.Modal.getInstance(modalEl);

    if (modal) {
        modal.hide();
    }

    showNotification('Pagamento Pix cancelado no PDV.', 'warning');
}

function mostrarModalClientePrazo() {
    const totalVenda = obterTotalVendaPDV();

    const hoje = new Date();
    const primeiroVencimento = new Date(hoje.getFullYear(), hoje.getMonth() + 1, hoje.getDate());

    $('#modal-container').html(`
        <div class="modal fade" id="clientePrazoModal" tabindex="-1">
            <div class="modal-dialog modal-dialog-centered">
                <div class="modal-content border-0 shadow-lg" style="border-radius: 18px; overflow: hidden;">
                    <div class="modal-header bg-primary text-white">
                        <h5 class="modal-title">Pagamento a Prazo</h5>
                        <button type="button" class="btn-close btn-close-white" data-bs-dismiss="modal"></button>
                    </div>

                    <div class="modal-body p-4">
                        <div class="text-center mb-4">
                            <h4 class="mb-2">Total da Venda</h4>
                            <h2 style="color: #0d6efd; font-weight: 700;">
                                R$ ${totalVenda.toFixed(2).replace('.', ',')}
                            </h2>
                        </div>

                        <div class="mb-3">
                            <label for="cliente-prazo-busca" class="form-label fw-bold">Cliente *</label>
                            <input type="text" class="form-control form-control-lg" id="cliente-prazo-busca" placeholder="Digite o nome do cliente">
                            <input type="hidden" id="cliente-prazo-id">
                            <div id="cliente-prazo-sugestoes" class="list-group position-absolute w-100" style="z-index: 9999; display:none; max-height: 200px; overflow-y: auto;"></div>
                        </div>

                        <div class="mb-3">
                            <label for="parcelas-prazo" class="form-label fw-bold">Quantidade de Parcelas *</label>
                            <input type="number" min="1" max="24" class="form-control form-control-lg" id="parcelas-prazo" value="1">
                        </div>

                        <div class="mb-3">
                            <label for="primeiro-vencimento-prazo" class="form-label fw-bold">Primeiro Vencimento *</label>
                            <input type="date" class="form-control form-control-lg" id="primeiro-vencimento-prazo" value="${primeiroVencimento.toISOString().split('T')[0]}">
                        </div>

                        <div class="d-grid gap-2 mt-4">
                            <button class="btn btn-primary btn-lg" onclick="confirmarPagamentoPrazo()">
                                Confirmar
                            </button>
                            <button class="btn btn-secondary" data-bs-dismiss="modal">
                                Cancelar
                            </button>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    `);

    const modal = new bootstrap.Modal(document.getElementById('clientePrazoModal'));
    modal.show();

    // Focar no input de cliente
    setTimeout(() => {
        $('#cliente-prazo-busca').focus();
    }, 500);

    // Busca de cliente
    $('#cliente-prazo-busca').off('input').on('input', function() {
        const termo = normalizarTexto($(this).val()).trim();
        if (termo.length < 2) {
            $('#cliente-prazo-sugestoes').empty().hide();
            $('#cliente-prazo-id').val('');
            return;
        }

        $.ajax({
            url: `${API_URL}/clientes`,
            method: 'GET',
            success: function(clientes) {
                const filtrados = (clientes || []).filter(c =>
                    normalizarTexto(c.nome).includes(termo) ||
                    String(c.cpf_cnpj || '').replace(/\D/g, '').includes(termo.replace(/\D/g, ''))
                );

                if (filtrados.length === 0) {
                    $('#cliente-prazo-sugestoes').html('<div class="list-group-item">Nenhum cliente encontrado</div>').show();
                    return;
                }

                $('#cliente-prazo-sugestoes').html(
                    filtrados.map(c => `
                        <button type="button" class="list-group-item list-group-item-action" data-id="${c.id}" data-nome="${escapeHtml(c.nome || '')}">
                            ${escapeHtml(c.nome || '')}${c.cpf_cnpj ? ' - ' + formatarCpfCnpj(c.cpf_cnpj) : ''}
                        </button>
                    `).join('')
                ).show();
            },
            error: function() {
                $('#cliente-prazo-sugestoes').empty().hide();
            }
        });
    });

    // Selecionar cliente da sugestão
    $(document).off('click.sugestaoCliente').on('click.sugestaoCliente', '#cliente-prazo-sugestoes button', function() {
        $('#cliente-prazo-id').val($(this).data('id'));
        $('#cliente-prazo-busca').val($(this).data('nome'));
        $('#cliente-prazo-sugestoes').empty().hide();
    });
}

function confirmarPagamentoPrazo() {
    const clienteId = parseInt($('#cliente-prazo-id').val(), 10);
    const parcelas = parseInt($('#parcelas-prazo').val(), 10) || 1;
    const primeiroVencimento = $('#primeiro-vencimento-prazo').val();

    if (!clienteId) {
        showNotification('Selecione o cliente da venda a prazo.', 'danger');
        return;
    }
    if (parcelas < 1) {
        showNotification('Quantidade de parcelas inválida.', 'danger');
        return;
    }
    if (!primeiroVencimento) {
        showNotification('Informe o primeiro vencimento.', 'danger');
        return;
    }

    vendaPrazoInfo = {
        cliente_id: clienteId,
        parcelas,
        primeiro_vencimento: primeiroVencimento,
        cliente_nome: $('#cliente-prazo-busca').val().trim()
    };

    // Fechar modal
    const modalEl = document.getElementById('clientePrazoModal');
    const modal = bootstrap.Modal.getInstance(modalEl);
    if (modal) {
        modal.hide();
    }

    // Continuar fluxo fiscal / não fiscal
    setTimeout(() => {
        mostrarModalDecisaoFiscal();
    }, 300);
}

function mostrarModalTroco() {
    const totalVenda = obterTotalVendaPDV();

    $('#modal-container').html(`
        <div class="modal fade" id="trocoModal" tabindex="-1">
            <div class="modal-dialog modal-dialog-centered">
                <div class="modal-content border-0 shadow-lg" style="border-radius: 18px; overflow: hidden;">
                    <div class="modal-header bg-success text-white">
                        <h5 class="modal-title">Pagamento em Dinheiro</h5>
                        <button type="button" class="btn-close btn-close-white" data-bs-dismiss="modal"></button>
                    </div>

                    <div class="modal-body p-4">
                        <div class="text-center mb-4">
                            <h4 class="mb-2">Total da Venda</h4>
                            <h2 style="color: #16a34a; font-weight: 700;">
                                R$ ${totalVenda.toFixed(2).replace('.', ',')}
                            </h2>
                        </div>

                        <div class="mb-3">
                            <label for="valorRecebido" class="form-label fw-bold">Valor Recebido</label>
                            <input type="number" step="0.01" class="form-control form-control-lg" id="valorRecebido" placeholder="Digite o valor recebido">
                        </div>

                        <div class="p-3 bg-light rounded border">
                            <div class="d-flex justify-content-between align-items-center">
                                <span class="fw-bold">Troco:</span>
                                <span id="trocoCalculado" style="font-size: 1.5rem; color: #16a34a; font-weight: 700;">R$ 0,00</span>
                            </div>
                        </div>

                        <div class="d-grid gap-2 mt-4">
                            <button class="btn btn-success btn-lg" onclick="confirmarTroco()">
                                Confirmar
                            </button>
                            <button class="btn btn-secondary" data-bs-dismiss="modal">
                                Cancelar
                            </button>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    `);

    const modal = new bootstrap.Modal(document.getElementById('trocoModal'));
    modal.show();

    // Focar no input
    setTimeout(() => {
        $('#valorRecebido').focus();
    }, 500);

    // Calcular troco ao digitar
    $('#valorRecebido').off('input').on('input', function() {
        const valorRecebido = Number(String($(this).val()).replace(',', '.')) || 0;
        const troco = valorRecebido - totalVenda;
        $('#trocoCalculado').text(`R$ ${Math.max(0, troco).toFixed(2).replace('.', ',')}`);
    });

    // Confirmar com Enter
    $('#valorRecebido').off('keydown').on('keydown', function(e) {
        if (e.key === 'Enter') {
            confirmarTroco();
        }
    });
}

function confirmarTroco() {
    const totalVenda = obterTotalVendaPDV();

    const valorRecebido = parseValorMonetarioPdv($('#valorRecebido').val());

    if (valorRecebido < totalVenda) {
        showNotification('Valor recebido deve ser maior ou igual ao total da venda.', 'warning');
        $('#valorRecebido').focus();
        return;
    }

    registrarValorRecebidoDinheiroPdv(valorRecebido, totalVenda);

    const modalEl = document.getElementById('trocoModal');
    const modal = bootstrap.Modal.getInstance(modalEl);

    if (document.activeElement) {
        document.activeElement.blur();
    }

    if (modal) {
        modal.hide();
    }

    setTimeout(() => {
        mostrarModalDecisaoFiscal();
    }, 300);
}

// =======================================================
// CONSULTA DE PRODUTOS NO PDV - F1
// =======================================================

const CHAVE_MODO_CONSULTA_PDV = 'pdv_consulta_f1_modo';

function obterModoVisualizacaoConsultaPDV() {
    try {
        return localStorage.getItem(CHAVE_MODO_CONSULTA_PDV) === 'nomes' ? 'nomes' : 'categoria';
    } catch (e) {
        return 'categoria';
    }
}

function salvarModoVisualizacaoConsultaPDV(modo) {
    const valor = modo === 'nomes' ? 'nomes' : 'categoria';
    try {
        localStorage.setItem(CHAVE_MODO_CONSULTA_PDV, valor);
    } catch (e) { /* ignore quota / private mode */ }
    return valor;
}

function atualizarBotoesModoConsultaPDV() {
    const modo = obterModoVisualizacaoConsultaPDV();
    $('#btnConsultaPdvPorCategoria')
        .toggleClass('btn-primary', modo === 'categoria')
        .toggleClass('btn-outline-primary', modo !== 'categoria');
    $('#btnConsultaPdvPorNome')
        .toggleClass('btn-primary', modo === 'nomes')
        .toggleClass('btn-outline-primary', modo !== 'nomes');
}

function definirModoVisualizacaoConsultaPDV(modo) {
    salvarModoVisualizacaoConsultaPDV(modo);
    atualizarBotoesModoConsultaPDV();
    const termo = $('#inputConsultaProdutoPDV').val().trim();
    if (termo) {
        buscarProdutosConsultaPDV();
        return;
    }
    carregarVisualizacaoVaziaConsultaPDV();
}

function carregarVisualizacaoVaziaConsultaPDV() {
    if (obterModoVisualizacaoConsultaPDV() === 'nomes') {
        carregarNomesConsultaPDV();
        return;
    }
    carregarCategoriasConsultaPDV();
}

function abrirConsultaProdutosPdvDoCampoBusca() {
    if (window.PdvBuscaProduto && typeof PdvBuscaProduto.fechar === 'function') {
        PdvBuscaProduto.fechar();
    }
    const termo = ($('#buscaProdutoPdv').val() || '').trim();
    abrirConsultaProdutosPDV(termo);
}

function abrirConsultaProdutosPDV(termoInicial) {
    recarregarCatalogoPdv();
    $('#modalConsultaProdutosPDV').remove();

    const termo = String(termoInicial || '').trim();

    const modalHtml = `
        <div class="modal fade" id="modalConsultaProdutosPDV" tabindex="-1" aria-hidden="true">
            <div class="modal-dialog modal-xl modal-dialog-centered modal-dialog-scrollable">
                <div class="modal-content">
                    <div class="modal-header bg-primary text-white">
                        <h5 class="modal-title">
                            <i class="fas fa-search"></i> Consulta de Produtos - F1
                        </h5>
                        <button type="button" class="btn-close btn-close-white" data-bs-dismiss="modal"></button>
                    </div>

                    <div class="modal-body">
                        <div class="alert alert-info py-2 mb-3">
                            Use esta tela apenas para consultar preço/estoque. Clique em <strong>Adicionar</strong> somente se quiser mandar o produto para o carrinho.
                        </div>

                        <div class="d-flex flex-wrap align-items-center gap-2 mb-3">
                            <span class="text-muted small mb-0">Mostrar:</span>
                            <div class="btn-group" role="group" aria-label="Modo de visualização da consulta">
                                <button type="button" class="btn btn-sm btn-outline-primary" id="btnConsultaPdvPorCategoria">
                                    <i class="fas fa-folder me-1"></i> Por categoria
                                </button>
                                <button type="button" class="btn btn-sm btn-outline-primary" id="btnConsultaPdvPorNome">
                                    <i class="fas fa-list me-1"></i> Apenas nomes
                                </button>
                            </div>
                        </div>

                        <div class="input-group mb-3">
                            <span class="input-group-text">
                                <i class="fas fa-barcode"></i>
                            </span>
                            <input
                                type="text"
                                id="inputConsultaProdutoPDV"
                                class="form-control form-control-lg"
                                placeholder="Buscar por nome, código, código de barras ou ID..."
                                autocomplete="off"
                            >
                            <button class="btn btn-primary" type="button" onclick="buscarProdutosConsultaPDV()">
                                Buscar
                            </button>
                        </div>

                        <div id="resultadoConsultaProdutosPDV">
                            <div class="text-muted text-center py-4">
                                Digite o nome, código ou ID do produto para consultar.
                            </div>
                        </div>
                    </div>

                    <div class="modal-footer">
                        <small class="text-muted me-auto">
                            ESC fecha a consulta. Enter busca o produto.
                        </small>
                        <button type="button" class="btn btn-secondary" data-bs-dismiss="modal">
                            Voltar ao PDV
                        </button>
                    </div>
                </div>
            </div>
        </div>
    `;

    $('body').append(modalHtml);

    const modalEl = document.getElementById('modalConsultaProdutosPDV');
    const modal = new bootstrap.Modal(modalEl);

    modal.show();

    $('#btnConsultaPdvPorCategoria').off('click').on('click', function () {
        definirModoVisualizacaoConsultaPDV('categoria');
    });
    $('#btnConsultaPdvPorNome').off('click').on('click', function () {
        definirModoVisualizacaoConsultaPDV('nomes');
    });
    atualizarBotoesModoConsultaPDV();

    modalEl.addEventListener('shown.bs.modal', function () {
        if (termo) {
            $('#inputConsultaProdutoPDV').val(termo);
            buscarProdutosConsultaPDV();
        } else {
            carregarVisualizacaoVaziaConsultaPDV();
        }
        $('#inputConsultaProdutoPDV').trigger('focus');
    });

    $('#inputConsultaProdutoPDV').off('keydown').on('keydown', function (e) {
        if (e.key === 'Enter') {
            buscarProdutosConsultaPDV();
        }
    });

    modalEl.addEventListener('hidden.bs.modal', function () {
        $('#modalConsultaProdutosPDV').remove();
        focarCampoCodigo({ limpar: true });
    });
}

function carregarCategoriasConsultaPDV() {
    $('#resultadoConsultaProdutosPDV').html(`
        <div class="text-center py-4">
            <div class="spinner-border text-primary"></div>
            <div class="mt-2">Carregando categorias...</div>
        </div>
    `);

    $.ajax({
        url: `${API_URL}/categorias?tipo=produto`,
        method: 'GET',
        success: function(categorias) {
            if (!categorias || categorias.length === 0) {
                $('#resultadoConsultaProdutosPDV').html(`
                    <div class="alert alert-warning">
                        Nenhuma categoria encontrada.
                    </div>
                `);
                return;
            }

            const html = categorias.map(cat => `
                <div class="card mb-2 categoria-card" data-categoria-id="${cat.id}">
                    <div class="card-header bg-light d-flex justify-content-between align-items-center" style="cursor: pointer;" onclick="toggleProdutosCategoria(${cat.id})">
                        <strong><i class="fas fa-folder me-2"></i>${escapeHtml(cat.nome)}</strong>
                        <i class="fas fa-chevron-down" id="chevron-${cat.id}"></i>
                    </div>
                    <div class="card-body p-0" id="produtos-categoria-${cat.id}" style="display: none;">
                        <div class="text-center py-3">
                            <div class="spinner-border spinner-border-sm text-primary"></div>
                        </div>
                    </div>
                </div>
            `).join('');

            $('#resultadoConsultaProdutosPDV').html(`
                <div class="alert alert-info py-2 mb-3">
                    <i class="fas fa-info-circle me-2"></i>
                    Clique em uma categoria para ver os produtos. Use a busca acima para pesquisar em todos os produtos.
                </div>
                ${html}
            `);
        },
        error: function() {
            $('#resultadoConsultaProdutosPDV').html(`
                <div class="alert alert-danger">
                    Erro ao carregar categorias.
                </div>
            `);
        }
    });
}

function toggleProdutosCategoria(categoriaId) {
    const container = $(`#produtos-categoria-${categoriaId}`);
    const chevron = $(`#chevron-${categoriaId}`);

    if (container.is(':visible')) {
        container.slideUp();
        chevron.removeClass('fa-chevron-up').addClass('fa-chevron-down');
    } else {
        // Se ainda não carregou os produtos, carregar
        if (container.find('.spinner-border').length > 0) {
            $.ajax({
                url: `${API_URL}/produtos`,
                method: 'GET',
                data: { categoria_id: categoriaId, modo_fiscal: '0' },
                success: function(produtos) {
                    // Defesa: nunca exibir produto de outra categoria no accordion F1
                    const filtrados = (produtos || []).filter((p) =>
                        String(p.categoria_id || '') === String(categoriaId)
                    );
                    if (!filtrados.length) {
                        container.html(`
                            <div class="p-3 text-muted">
                                Nenhum produto nesta categoria.
                            </div>
                        `);
                    } else {
                        const produtosHtml = filtrados.map(p => `
                            <div class="p-2 border-bottom produto-item" data-produto-id="${p.id}">
                                <div class="d-flex justify-content-between align-items-center">
                                    <div>
                                        <strong>${escapeHtml(nomeExibicaoProdutoConsultaPdv(p))}</strong>
                                        <small class="text-muted d-block">${escapeHtml(p.codigo_barras || p.codigo || '')}</small>
                                        ${p.subcategoria_nome || p.subcategoria
                                            ? `<small class="text-muted d-block">${escapeHtml(p.subcategoria_nome || p.subcategoria)}</small>`
                                            : ''}
                                    </div>
                                    <div class="text-end">
                                        <div class="fw-bold text-primary">${formatCurrency(p.preco_venda)}</div>
                                        <small class="text-muted">${pdvRotuloEstoque(p)}</small>
                                    </div>
                                </div>
                                <button class="btn btn-sm btn-primary mt-2 w-100" onclick="adicionarProdutoConsultaPDV(${p.id})">
                                    <i class="fas fa-plus"></i> Adicionar
                                </button>
                            </div>
                        `).join('');

                        container.html(produtosHtml);
                    }
                },
                error: function() {
                    container.html(`
                        <div class="p-3 text-danger">
                            Erro ao carregar produtos.
                        </div>
                    `);
                }
            });
        }

        container.slideDown();
        chevron.removeClass('fa-chevron-down').addClass('fa-chevron-up');
    }
}

function carregarNomesConsultaPDV() {
    const lista = Array.isArray(produtosDisponiveis) ? produtosDisponiveis.slice() : [];
    if (!lista.length) {
        $('#resultadoConsultaProdutosPDV').html(`
            <div class="alert alert-warning">
                Nenhum produto carregado no PDV.
            </div>
        `);
        return;
    }

    lista.sort((a, b) => String(a.nome || '').localeCompare(String(b.nome || ''), 'pt-BR', { sensitivity: 'base' }));
    renderizarProdutosConsultaPDV(lista);
}

function adicionarProdutoConsultaPDV(produtoId) {
    try { pdvLimparUiOperacionalTravada('antes-incluir-produto'); } catch (_) { /* ignore */ }
    // O catálogo oficial já tem saldo; só consulta o servidor quando o cache não é confiável.
    Promise.resolve(garantirProdutoNoCatalogoPdv(produtoId)).then(function (produto) {
    if (!produto) {
        showNotification('Produto não encontrado na lista do PDV. Atualize o PDV e tente novamente.', 'danger');
        return;
    }

    const validacaoMinima = pdvPodeIniciarInclusaoProduto(produto);
    if (!validacaoMinima.sucesso) {
        showNotification(validacaoMinima.mensagem, validacaoMinima.semSaldoTotal ? 'danger' : 'warning');
        return;
    }

    buscarPromocaoAtivaProduto(produto.id).then(promocao => {
        iniciarFluxoAdicionarProdutoPdv(produto, promocao);
    });
    });
}

function buscarProdutosConsultaPDV() {
    const termo = $('#inputConsultaProdutoPDV').val().trim();

    if (!termo) {
        carregarVisualizacaoVaziaConsultaPDV();
        return;
    }

    $('#resultadoConsultaProdutosPDV').html(`
        <div class="text-center py-4">
            <div class="spinner-border text-primary"></div>
            <div class="mt-2">Buscando produtos...</div>
        </div>
    `);

    $.ajax({
        url: `${API_URL}/produtos/consulta-pdv/buscar?q=${encodeURIComponent(termo)}&modo_fiscal=0`,
        method: 'GET',
        cache: false,
        success: function (produtos) {
            const lista = (produtos || []).filter(function (p) {
                return typeof pdvProdutoPermitidoNoModoAtual !== 'function' || pdvProdutoPermitidoNoModoAtual(p);
            }).map(function (p) {
                // Upsert com merge: não zera estoque bom do catálogo
                return (typeof upsertProdutoNoCatalogoPdv === 'function'
                    ? upsertProdutoNoCatalogoPdv(p)
                    : p) || p;
            });
            if (obterModoVisualizacaoConsultaPDV() === 'categoria') {
                renderizarProdutosConsultaPDVPorCategoria(lista);
                return;
            }
            renderizarProdutosConsultaPDV(lista);
        },
        error: function (xhr) {
            console.error('Erro na consulta de produtos:', xhr.responseJSON || xhr.responseText || xhr);

            const msg = xhr.responseJSON?.error || 'Erro ao consultar produtos.';

            $('#resultadoConsultaProdutosPDV').html(`
                <div class="alert alert-danger">
                    ${msg}
                </div>
            `);
        }
    });
}

function nomeCategoriaProdutoConsulta(produto) {
    const bruto = produto && (produto.categoria_nome || produto.categoria);
    if (bruto && typeof bruto === 'object' && bruto.nome) {
        return String(bruto.nome).trim() || 'Sem categoria';
    }
    const nome = String(bruto || '').trim();
    return nome || 'Sem categoria';
}

/**
 * Nome exibido no PDV: "NOME — MARCA" (regra comum de CdsBuscaProdutoTexto).
 * Itens do carrinho guardam só o nome; a marca vem do catálogo pelo produto_id.
 */
function nomeExibicaoProdutoConsultaPdv(p) {
    const formatar = window.CdsBuscaProdutoTexto?.formatarNomeProdutoComMarca;
    const nome = String(p?.nome || '').trim();
    if (!formatar || !nome) return nome || '-';
    let marca = window.CdsBuscaProdutoTexto.obterMarcaProduto(p);
    if (!marca) {
        const id = Number(p?.produto_id ?? p?.id);
        const doCatalogo = id ? (produtosDisponiveis || []).find((x) => Number(x.id) === id) : null;
        marca = window.CdsBuscaProdutoTexto.obterMarcaProduto(doCatalogo);
    }
    return formatar(nome, marca) || '-';
}

function montarLinhaProdutoConsultaPDV(p) {
    const estoque = Number(pdvEstoqueDisponivel(p) || 0);
    const preco = Number(p.preco_venda || 0);
    const precoCompra = Number(p.preco_compra || 0);
    const estoqueBaixo = estoque <= Number(p.estoque_minimo || 0);
    const semEstoque = !pdvPodeIniciarInclusaoProduto(p).sucesso;
    const temPromocao = p.tem_promocao === 1 || p.tem_promocao === true;
    const precoPromocional = Number(p.preco_promocional || 0);
    const descontoPercentual = Number(p.desconto_percentual || 0);

    const precoExibido = temPromocao && precoPromocional > 0 ? precoPromocional : preco;
    const marcaPromocao = temPromocao ? `<span class="badge bg-danger ms-2"><i class="fas fa-tag"></i> -${descontoPercentual}%</span>` : '';
    const linhaDescontoPreco = temPromocao && precoPromocional > 0
        ? `<del class="text-muted small">${formatCurrency(preco)}</del> ${formatCurrency(precoPromocional)}`
        : formatCurrency(precoExibido);

    const rotuloEstoque = pdvRotuloEstoque(p);

    return `
            <tr ${temPromocao ? 'class="table-warning"' : ''}>
                <td>${p.id}</td>
                <td>
                    <strong>${escapeHtml(nomeExibicaoProdutoConsultaPdv(p))}</strong>${marcaPromocao}<br>
                    <small class="text-muted">
                        Código: ${escapeHtml(p.codigo || '-')} |
                        Barras: ${escapeHtml(p.codigo_barras || '-')}
                    </small>
                </td>
                <td>${escapeHtml(p.unidade || 'UN')}</td>
                <td>${formatCurrency(precoCompra)}</td>
                <td class="fw-bold ${temPromocao ? 'text-danger' : 'text-success'}">${linhaDescontoPreco}</td>
                <td>${formatarVendaUnidadeConsulta(p)}</td>
                <td>${formatarPrecoUnidadeConsulta(p)}</td>
                <td>
                    <span class="badge ${semEstoque ? 'bg-danger' : estoqueBaixo ? 'bg-warning text-dark' : 'bg-success'}" title="${escapeHtml(rotuloEstoque)}">
                        ${escapeHtml(rotuloEstoque)}
                    </span>
                </td>
                <td class="text-end">
                    <button
                        type="button"
                        class="btn btn-sm btn-success"
                        onclick="adicionarProdutoConsultaPDV(${p.id})"
                        title="${semEstoque ? 'Estoque da busca pode estar desatualizado — ao clicar será conferido no servidor' : 'Adicionar ao carrinho'}"
                    >
                        <i class="fas fa-cart-plus"></i> Adicionar
                    </button>
                </td>
            </tr>
        `;
}

function htmlTabelaProdutosConsultaPDV(produtos) {
    const linhas = produtos.map(montarLinhaProdutoConsultaPDV).join('');
    return `
        <div class="table-responsive">
            <table class="table table-sm table-hover align-middle">
                <thead class="table-light">
                    <tr>
                        <th>ID</th>
                        <th>Produto</th>
                        <th>Un.</th>
                        <th>Preço Compra</th>
                        <th>Preço Venda</th>
                        <th>Venda Unidade</th>
                        <th>Preço Unidade</th>
                        <th>Estoque</th>
                        <th class="text-end">Ação</th>
                    </tr>
                </thead>
                <tbody>
                    ${linhas}
                </tbody>
            </table>
        </div>
    `;
}

function renderizarProdutosConsultaPDVPorCategoria(produtos) {
    if (!produtos.length) {
        $('#resultadoConsultaProdutosPDV').html(`
            <div class="alert alert-warning">
                Nenhum produto encontrado.
            </div>
        `);
        return;
    }

    const grupos = new Map();
    produtos.forEach((p) => {
        const cat = nomeCategoriaProdutoConsulta(p);
        if (!grupos.has(cat)) grupos.set(cat, []);
        grupos.get(cat).push(p);
    });

    const nomes = Array.from(grupos.keys()).sort((a, b) => a.localeCompare(b, 'pt-BR', { sensitivity: 'base' }));
    const html = nomes.map((cat, idx) => {
        const id = `consulta-grupo-${idx}`;
        return `
            <div class="card mb-2">
                <div class="card-header bg-light d-flex justify-content-between align-items-center">
                    <strong><i class="fas fa-folder me-2"></i>${escapeHtml(cat)}</strong>
                    <span class="badge bg-primary">${grupos.get(cat).length}</span>
                </div>
                <div class="card-body p-0" id="${id}">
                    ${htmlTabelaProdutosConsultaPDV(grupos.get(cat))}
                </div>
            </div>
        `;
    }).join('');

    $('#resultadoConsultaProdutosPDV').html(html);
}

function renderizarProdutosConsultaPDV(produtos) {
    if (!produtos.length) {
        $('#resultadoConsultaProdutosPDV').html(`
            <div class="alert alert-warning">
                Nenhum produto encontrado.
            </div>
        `);
        return;
    }

    $('#resultadoConsultaProdutosPDV').html(htmlTabelaProdutosConsultaPDV(produtos));
}

function atualizarDataHoraPdv() {
  const el = document.getElementById("dataHoraPdv");
  if (!el) return;

  const agora = new Date();
  el.textContent = agora.toLocaleString("pt-BR");
}

// Função para abrir fechamento de caixa
function abrirFechamentoCaixa() {
    if (typeof loadPage === 'function') {
        // Fecha o menu lateral se estiver aberto
        if (typeof fecharMenuPdv === 'function') {
            fecharMenuPdv();
        } else {
            document.body.classList.remove('menu-open');
        }
        // Sai do modo fullscreen do PDV antes de navegar
        if (typeof desativarPdvFullscreen === 'function') {
            desativarPdvFullscreen();
        }
        // Remove a classe do body
        document.body.classList.remove('pdv-mode');
        // Carrega a página de caixa
        loadPage('caixa');
        // Atualiza o menu ativo
        $('.nav-link').removeClass('active');
        $('.nav-link[data-page="caixa"]').addClass('active');
    } else {
        showNotification('Erro ao navegar para fechamento de caixa.', 'danger');
    }
}

document.addEventListener("DOMContentLoaded", () => {
    if (!document.getElementById('statusCaixaPdv')) {
        return;
    }

    const busca = document.getElementById("buscaProdutoPdv");
    if (busca) {
        busca.focus();
    }

    if (typeof aplicarModoFiscalPdv === 'function') {
        aplicarModoFiscalPdv();
    }

    // Pré-aquece detecção Destaxa (V$Pague/COM/PPC930) e renova a cada 45s —
    // evita ~3–5s de PowerShell no /tef/pagar (tela “comunicação com a maquineta”).
    if (typeof obterTefHabilitadoConfig === 'function') {
        const aquecerDeteccaoPdv = () => {
            const token = localStorage.getItem('token');
            if (!token) return;
            fetch(`${API_URL}/tef/aquecer-deteccao`, {
                method: 'POST',
                headers: { Authorization: `Bearer ${token}` }
            }).catch(() => {});
        };
        obterTefHabilitadoConfig().then((habilitado) => {
            if (!habilitado) return;
            aquecerDeteccaoPdv();
            if (!window.__pdvAquecerDeteccaoIntervalo) {
                window.__pdvAquecerDeteccaoIntervalo = setInterval(aquecerDeteccaoPdv, 45000);
            }
        }).catch(() => {});
    }

    // Cache da flag sequencial: Finalizar abre o modal sem esperar o GET.
    if (typeof obterPagamentoSequencialPdvAtivo === 'function') {
        obterPagamentoSequencialPdvAtivo({ forcarLeitura: true }).catch(() => {});
    }
});
document.addEventListener("keydown", (e) => {
  if (e.key === "F2") {
    e.preventDefault();
    document.getElementById("buscaProdutoPdv")?.focus();
  }

  if (e.key === "F7") {
    if (typeof pdvModalRecebimentoOuTefAberto === 'function' && pdvModalRecebimentoOuTefAberto()) {
      return;
    }
    e.preventDefault();
    abrirFechamentoCaixa();
  }

  // F10: tratado no keydown do PDV (btnFinalizarVendaPdv) para evitar disparo duplo

});

// PDV Fullscreen Mode
function ativarPdvFullscreen() {
  document.body.classList.add('pdv-mode');
}

function desativarPdvFullscreen() {
  document.body.classList.remove('pdv-mode');
}

function abrirMenuPdv() {
  document.body.classList.add('menu-open');
}

function fecharMenuPdv() {
  document.body.classList.remove('menu-open');
}

// Event listener para botão de menu
$(document).off('click.menuPdv').on('click.menuPdv', '#btnMenuPdv', function(e) {
  e.preventDefault();
  e.stopPropagation();
  abrirMenuPdv();
});

// Fechar menu ao clicar no overlay ou em um item do menu
$(document).off('click.fecharMenu').on('click.fecharMenu', function(e) {
  if (document.body.classList.contains('menu-open')) {
    // Se clicou no overlay (fora do menu) ou em um link do menu
    const clickedSidebar = $(e.target).closest('#sidebar').length > 0;
    const clickedMenuButton = $(e.target).closest('#btnMenuPdv').length > 0;

    if (!clickedSidebar && !clickedMenuButton) {
      fecharMenuPdv();
    }

    // Se clicou em um link do menu, fecha o menu e desativa fullscreen
    if ($(e.target).closest('.nav-link').length > 0) {
      fecharMenuPdv();
      const linkModulo = $(e.target).closest('a[data-modulo-externo]');
      if (!linkModulo.length) {
        desativarPdvFullscreen();
      }
    }
  }
});

// Ativar fullscreen quando carregar PDV
$(document).ready(function() {
  if (currentPage === 'pdv') {
    ativarPdvFullscreen();
    pdvInstalarGuardaUiClicavel();
    pdvForcarUiClicavelSeOrfao('boot-pdv');
  }
});

// Correção global para evitar aviso:
// "Blocked aria-hidden on an element because its descendant retained focus"
$(document).on('hide.bs.modal', '.modal', function () {
    if (document.activeElement && this.contains(document.activeElement)) {
        document.activeElement.blur();
    }
});

// Limpeza extra quando o modal terminar de fechar.
// NÃO remove backdrop se ainda há .modal.show (NFC-e/Recebimento) — isso gerava overlay fantasma.
$(document).on('hidden.bs.modal', '.modal', function () {
    if ($('.modal.show').length === 0) {
        $('.modal-backdrop').remove();
        $('body').removeClass('modal-open');
        $('body').css('padding-right', '');
        $('body').css('overflow', '');

        if (document.getElementById('modalNcmProdutoPdv')) return;
        if (typeof currentPage === 'undefined' || currentPage !== 'pdv' || !$('#buscaProdutoPdv').length) return;

        const Focus = window.UIFocusManager;
        const ativo = document.activeElement;
        if (Focus && typeof Focus.isEditingElement === 'function' && Focus.isEditingElement(ativo)) {
            if (ativo.id !== 'buscaProdutoPdv') return;
        }
        focarCampoCodigo({ limpar: false });
    } else {
        // Sobra de empilhamento (crédito→TEF→NFC-e): mantém 1 backdrop.
        const backs = document.querySelectorAll('.modal-backdrop');
        if (backs.length > 1) {
            Array.from(backs).slice(1).forEach((b) => b.remove());
        }
    }
});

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
        const texto = `
VENDA INTERNA: #${data.venda_id}
VALOR DA VENDA: ${valorFmt}
NFC-e SEFAZ: ${data.nfce_numero ? '#' + data.nfce_numero : 'Não emitida'}
SITUAÇÃO FISCAL: ${data.nfce_situacao_fiscal || 'DESCONHECIDA'}
STATUS DA TENTATIVA: ${data.nfce_status || 'Não informado'}
CHAVE: ${data.nfce_chave || 'Não informada'}

${blocoTef}
        `;

        alert(texto);

    } catch (error) {
        console.error('Erro resumo venda:', error);
        showNotification(error.message || 'Erro ao buscar resumo.', 'danger');
    }
}
