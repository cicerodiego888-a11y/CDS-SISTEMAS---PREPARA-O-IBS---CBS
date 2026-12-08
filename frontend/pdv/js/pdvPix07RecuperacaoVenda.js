'use strict';

/**
 * DESTAXA-PIX-07 — recupera a venda 14 no PDV para homologação PIX TEF-28.
 * Não inicia pagamento TEF, QR, TX nem consumo de permit.
 */
(function (root) {
  const ALVO = Object.freeze({
    vendaId: 31,
    codigo: 'VND-PIXLOOP-20261208195842',
    sessaoId: 'sessao_bf125bd9462d996a4808641b',
    permitId: 'permit_bb8132d379b6c56ed8c35bac',
    slotId: 'TEF27-PIX',
    valorCentavos: 100
  });

  function apiUrl() {
    return (typeof API_URL !== 'undefined' && API_URL) ? API_URL : '/api';
  }

  function token() {
    return localStorage.getItem('token') || sessionStorage.getItem('token') || '';
  }

  function notificar(msg, tipo) {
    if (typeof showNotification === 'function') {
      showNotification(msg, tipo || 'info');
      return;
    }
    if (tipo === 'danger' || tipo === 'warning') {
      window.alert(msg);
    }
  }

  function limparCarrinhoSemConfirmacao() {
    if (typeof carrinho !== 'undefined') {
      carrinho.length = 0;
    }
    if (typeof formaPagamentoSelecionada !== 'undefined') {
      formaPagamentoSelecionada = null;
    }
    if (typeof formaPagamentoSelecionadaPDV !== 'undefined') {
      formaPagamentoSelecionadaPDV = null;
    }
    if (root.$) {
      root.$('#descontoPdv').val(0);
      root.$('#formaPagamentoPdv').val('');
    }
    if (typeof atualizarCarrinho === 'function') {
      atualizarCarrinho();
    }
  }

  function aplicarCarrinho(itens) {
    limparCarrinhoSemConfirmacao();
    const linhas = Array.isArray(itens) ? itens : [];
    for (const item of linhas) {
      carrinho.push({
        linha_id: item.linha_id || (`PIX07_L${item.id || Date.now()}`),
        id: Number(item.id || item.produto_id),
        nome: item.nome || 'ITEM HOMOLOG PIX',
        codigo_barras: item.codigo_barras || null,
        quantidade: Number(item.quantidade || 1),
        preco_unitario: Number(item.preco_unitario || 1),
        preco_base: Number(item.preco_base || item.preco_unitario || 1),
        desconto_percentual: 0,
        desconto_valor: 0,
        desconto_manual: 0,
        desconto_atacado: 0,
        tipo_preco: 'varejo',
        subtotal: Number(item.subtotal || 1),
        item_fiscal: Number(item.item_fiscal != null ? item.item_fiscal : 1),
        tipo_venda: item.tipo_venda || 'UNIDADE',
        homologacao_pix07: true
      });
    }
    if (typeof atualizarCarrinho === 'function') {
      atualizarCarrinho();
    }
  }

  function marcarRecuperacaoAtiva(payload) {
    root.__pdvPix07Recuperacao = Object.freeze({
      ativo: true,
      vendaId: ALVO.vendaId,
      codigo: ALVO.codigo,
      slotId: ALVO.slotId,
      permitId: ALVO.permitId,
      sessaoId: ALVO.sessaoId,
      valorCentavos: ALVO.valorCentavos,
      recuperadoEm: new Date().toISOString(),
      venda: payload && payload.venda ? payload.venda : null
    });
    root.__pdvVendaAguardandoTefId = ALVO.vendaId;
  }

  function limparRecuperacao() {
    root.__pdvPix07Recuperacao = null;
    if (Number(root.__pdvVendaAguardandoTefId) === ALVO.vendaId) {
      root.__pdvVendaAguardandoTefId = null;
    }
  }

  function pedirConfirmacaoOperador() {
    const texto = [
      `DESTAXA-PIX-07 — Recuperar venda ${ALVO.vendaId} para PIX TEF-28?`,
      '',
      `Venda: #${ALVO.vendaId}`,
      `Identificador: ${ALVO.codigo}`,
      `Slot: ${ALVO.slotId}`,
      'Valor: R$ 1,00',
      '',
      'Isto NÃO inicia cobrança, QR Code, TX_START nem consome permit.',
      'Apenas reabre a venda existente no carrinho/pagamento.',
      '',
      '[OK = Sim]  [Cancelar = Não]'
    ].join('\n');
    return window.confirm(texto) === true;
  }

  function abrirModalPagamentoSeDisponivel() {
    const modalEl = document.getElementById('modalPagamentoPDV');
    if (!modalEl || !root.bootstrap || !root.bootstrap.Modal) return false;
    try {
      const modal = root.bootstrap.Modal.getOrCreateInstance
        ? root.bootstrap.Modal.getOrCreateInstance(modalEl)
        : new root.bootstrap.Modal(modalEl);
      modal.show();
      return true;
    } catch (_) {
      return false;
    }
  }

  /**
   * Decide se o PDV deve reutilizar a venda 14 (sem POST /vendas).
   * Aceita flag PIX-07 já ativa OU slot TEF27-PIX já vinculado à 14.
   */
  async function resolverReusoVenda14({
    formaPagamentoNormalizada,
    ehPagamentoMisto,
    total,
    // Reuso automático da venda ALVO: sem confirm extra a cada tentativa.
    pedirConfirmacaoSlot = false
  } = {}) {
    if (ehPagamentoMisto === true) {
      return { ok: false, codigo: 'PIX07_MISTO_NAO_SUPORTADO' };
    }
    const forma = String(formaPagamentoNormalizada || '').toLowerCase().trim();
    if (forma !== 'pix_tef' && forma !== 'pix') {
      return { ok: false, codigo: 'PIX07_FORMA_NAO_PIX' };
    }
    if (Math.round(Number(total) * 100) !== ALVO.valorCentavos) {
      return { ok: false, codigo: 'PIX07_VALOR_NAO_PERMITIDO' };
    }

    const flag = root.__pdvPix07Recuperacao;
    if (flag
      && flag.ativo === true
      && Number(flag.vendaId) === ALVO.vendaId
      && String(flag.codigo) === ALVO.codigo) {
      return {
        ok: true,
        vendaId: ALVO.vendaId,
        codigo: ALVO.codigo,
        origem: 'flag'
      };
    }

    const Hom28 = root.PdvTef28Homologacao;
    if (!Hom28 || typeof Hom28.obterStatusTef28 !== 'function') {
      return { ok: false, codigo: 'PIX07_STATUS_INDISPONIVEL' };
    }
    const status = await Hom28.obterStatusTef28();
    if (!status.ok || !(status.sessao && status.sessao.ativa === true)) {
      return { ok: false, codigo: 'PIX07_SESSAO_INATIVA' };
    }
    const slot = (status.sessao.slots || {})[ALVO.slotId] || null;
    if (!slot
      || String(slot.estado) !== 'PRONTO_PAGAMENTO'
      || Number(slot.vendaId) !== ALVO.vendaId) {
      return { ok: false, codigo: 'PIX07_SLOT_NAO_VINCULADO_14' };
    }
    const fase = slot.fases && slot.fases.PAGAMENTO ? slot.fases.PAGAMENTO : null;
    if (!fase || String(fase.status) !== 'ISSUED') {
      return { ok: false, codigo: 'PIX07_PERMIT_INDISPONIVEL' };
    }

    if (pedirConfirmacaoSlot === true) {
      const ok = window.confirm([
        'DESTAXA-PIX-07',
        '',
        `Slot TEF27-PIX já vinculado à venda #${ALVO.vendaId}.`,
        `Reutilizar a venda ${ALVO.vendaId} sem criar venda nova?`,
        '',
        'Nenhuma cobrança inicia neste passo.'
      ].join('\n')) === true;
      if (!ok) {
        return { ok: false, codigo: 'PIX07_OPERADOR_CANCELOU' };
      }
    }

    return {
      ok: true,
      vendaId: ALVO.vendaId,
      codigo: ALVO.codigo,
      origem: 'slot_tef28'
    };
  }

  async function recuperarNoPdv(opcoes = {}) {
    if (opcoes.pularConfirmacao !== true && !pedirConfirmacaoOperador()) {
      return {
        ok: false,
        codigo: 'PIX07_OPERADOR_CANCELOU',
        mensagem: `Operador cancelou a recuperação da venda ${ALVO.vendaId}.`,
        cobranca_iniciada: false
      };
    }

    const response = await fetch(`${apiUrl()}/tef/homologacao-tef28/pix07/recuperar-venda-14`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token()}`,
        Accept: 'application/json'
      },
      body: JSON.stringify({
        venda_id: ALVO.vendaId,
        codigo: ALVO.codigo,
        slot_id: ALVO.slotId,
        valor_centavos: ALVO.valorCentavos,
        permit_id: ALVO.permitId,
        sessao_id: ALVO.sessaoId,
        confirmacao_manual_operador: true
      })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok !== true) {
      const mensagem = data.mensagem || data.error || `Falha ao recuperar a venda ${ALVO.vendaId}.`;
      if (opcoes.silencioso !== true) {
        notificar(mensagem, 'danger');
      }
      return {
        ok: false,
        codigo: data.codigo || 'PIX07_RECUPERACAO_FALHOU',
        mensagem,
        data,
        cobranca_iniciada: false,
        dll_chamada: false
      };
    }

    if (opcoes.naoAplicarCarrinho !== true) {
      aplicarCarrinho(data.carrinho_pdv || []);
    }
    marcarRecuperacaoAtiva(data);
    if (opcoes.naoAbrirModal !== true) {
      abrirModalPagamentoSeDisponivel();
    }
    if (opcoes.silencioso !== true) {
      notificar(
        `Venda ${ALVO.vendaId} recuperada (PIX TEF-28). Selecione PIX e confirme manualmente — nenhuma cobrança foi iniciada.`,
        'success'
      );
    }
    return {
      ok: true,
      ...data,
      cobranca_iniciada: false,
      dll_chamada: false
    };
  }

  /**
   * Garante venda 14 pronta e flag ativa para o fluxo de finalização PIX.
   * Não inicia /tef/pagar.
   */
  async function garantirVenda14ParaPagamento(opcoes = {}) {
    const decisao = await resolverReusoVenda14(opcoes);
    if (!decisao.ok) return decisao;
    const rec = await recuperarNoPdv({
      pularConfirmacao: true,
      naoAbrirModal: true,
      naoAplicarCarrinho: opcoes.naoAplicarCarrinho === true,
      silencioso: opcoes.silencioso === true
    });
    if (!rec.ok) return rec;
    return {
      ok: true,
      vendaId: ALVO.vendaId,
      codigo: ALVO.codigo,
      origem: decisao.origem,
      recuperacao: rec
    };
  }

  function garantirBotaoUi() {
    if (!root.document || root.document.getElementById('btnPix07RecuperarVenda14')) return;
    const host = root.document.querySelector('.pdv-footer-actions')
      || root.document.querySelector('#pdvFooter')
      || root.document.body;
    if (!host) return;
    const btn = root.document.createElement('button');
    btn.id = 'btnPix07RecuperarVenda14';
    btn.type = 'button';
    btn.className = 'btn btn-outline-secondary btn-sm';
    btn.style.marginLeft = '8px';
    btn.title = `DESTAXA-PIX-07 — recuperar venda ${ALVO.vendaId} (sem cobrança)`;
    btn.textContent = `PIX-07 · Venda ${ALVO.vendaId}`;
    btn.addEventListener('click', () => {
      recuperarNoPdv().catch((err) => {
        notificar(err.message || 'Erro na recuperação PIX-07.', 'danger');
      });
    });
    host.appendChild(btn);
  }

  if (root.document && root.document.readyState === 'loading') {
    root.document.addEventListener('DOMContentLoaded', garantirBotaoUi);
  } else {
    setTimeout(garantirBotaoUi, 0);
  }

  root.PdvPix07RecuperacaoVenda = {
    ALVO,
    recuperarNoPdv,
    limparRecuperacao,
    marcarRecuperacaoAtiva,
    resolverReusoVenda14,
    garantirVenda14ParaPagamento,
    garantirBotaoUi
  };
}(typeof window !== 'undefined' ? window : globalThis));
