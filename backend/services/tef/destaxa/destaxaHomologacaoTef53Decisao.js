'use strict';

/**
 * TEF-53 — Decisão de liberação do gate financeiro no PDV (homologação restrita).
 *
 * - Não liga DESTAXA_REAL_TRANSACTION_ENABLED.
 * - Não cria bypass de TEF-28.
 * - Não executa TX_START / DLL / EST / PIX.
 * - Não altera ledger para “destravar” slot inconclusivo.
 */

const {
  REAL_TRANSACTION_ENV,
  transacaoRealHabilitada
} = require('./destaxaConstantes');
const tef28 = require('./destaxaHomologacaoTef28Ativacao');

const SPRINT = 'TEF-53';

const CODIGOS = Object.freeze({
  LIBERACAO_NEGADA: 'TEF53_LIBERACAO_NEGADA',
  CONFIRMACAO_OBRIGATORIA: 'TEF53_CONFIRMACAO_OBRIGATORIA',
  GATE_GLOBAL_ON: 'TEF53_GATE_GLOBAL_ON_RECUSADO',
  SESSAO_INATIVA: 'TEF53_SESSAO_INATIVA',
  SLOT_INVALIDO: 'TEF53_SLOT_INVALIDO',
  MODALIDADE_DIVERGENTE: 'TEF53_MODALIDADE_DIVERGENTE',
  PERMIT_INDISPONIVEL: 'TEF53_PERMIT_INDISPONIVEL',
  SLOT_INCONCLUSIVO: 'TEF53_SLOT_INCONCLUSIVO_RECONCILIAR',
  TRANSACAO_INCONCLUSIVA: 'TEF53_TRANSACAO_INCONCLUSIVA',
  VALOR_FORA: 'TEF53_VALOR_FORA_DO_ESCOPO',
  VENDA_INVALIDA: 'TEF53_VENDA_INVALIDA',
  VENDA_PROIBIDA: 'TEF53_VENDA_PROIBIDA',
  CONTORNO: 'TEF53_CONTORNO_CLIENTE_RECUSADO'
});

const ESTADOS_PRONTOS = new Set([
  tef28.ESTADOS_SLOT.AGUARDANDO_VINCULO,
  tef28.ESTADOS_SLOT.PRONTO_PAGAMENTO
]);

const ESTADOS_INCONCLUSIVOS_SLOT = new Set([
  tef28.ESTADOS_SLOT.PAGAMENTO_EM_CURSO,
  tef28.ESTADOS_SLOT.AGUARDANDO_CONFIRMACAO_PAGAMENTO,
  tef28.ESTADOS_SLOT.BLOQUEADO_RECONCILIACAO
]);

function baseResposta(extra = {}) {
  return {
    sprint: SPRINT,
    dll_chamada: false,
    sefaz_acionada: false,
    transactionAttempted: false,
    gateGlobalLigado: false,
    ...extra
  };
}

function normalizarModalidade(tipo) {
  return tef28.normalizarModalidade(tipo);
}

function slotIdEsperado(modalidade) {
  if (modalidade === 'cartao_debito') return 'TEF27-DEBITO';
  if (modalidade === 'cartao_credito') return 'TEF27-CREDITO';
  if (modalidade === 'pix') return 'TEF27-PIX';
  return null;
}

function rotuloModalidade(modalidade) {
  if (modalidade === 'cartao_debito') return 'DÉBITO';
  if (modalidade === 'cartao_credito') return 'CRÉDITO';
  if (modalidade === 'pix') return 'PIX Destaxa';
  return String(modalidade || '').toUpperCase();
}

function resumirSlot(slot) {
  if (!slot) return null;
  const pag = slot.fases && slot.fases[tef28.FASES.PAGAMENTO]
    ? slot.fases[tef28.FASES.PAGAMENTO]
    : null;
  return {
    slotId: slot.slotId,
    modalidade: slot.modalidade,
    estado: slot.estado,
    vendaId: slot.vendaId != null ? slot.vendaId : null,
    permitStatus: pag ? pag.status : null,
    operacao: pag ? pag.operacao : null,
    permitId: pag ? pag.permitId : null
  };
}

function detectarPendenciaInconclusiva(lista, { modalidade, vendaId, slotId }) {
  if (!Array.isArray(lista) || lista.length === 0) return null;
  const tipos = modalidade === 'cartao_debito'
    ? ['cartao_debito', 'debito']
    : modalidade === 'cartao_credito'
      ? ['cartao_credito', 'credito']
      : modalidade === 'pix'
        ? ['pix', 'pix_tef']
        : [];
  return lista.find((p) => {
    if (!p) return false;
    const status = String(p.status || '').toLowerCase();
    if (status !== 'pendente') return false;
    const tipo = String(p.tipo || '').toLowerCase();
    if (tipos.length && !tipos.includes(tipo)) return false;
    if (vendaId != null && p.venda_id != null && Number(p.venda_id) === Number(vendaId)) {
      return true;
    }
    const fs = String(
      p.financialState
      || p.payload_retorno?.financialState
      || ''
    ).toUpperCase();
    if (fs === 'UNKNOWN' || p.inconclusivo === true) return true;
    // Qualquer pendente da mesma modalidade bloqueia nova tentativa TEF-53
    if (tipos.includes(tipo)) return true;
    if (slotId && String(p.slot_id || p.tef28_slot_id || '').toUpperCase() === slotId) {
      return true;
    }
    return false;
  }) || null;
}

/**
 * Avalia a decisão do operador sem efeitos financeiros.
 *
 * @param {object} pedido
 * @param {boolean|null} pedido.liberar_gate_homologacao — Sim/Não da UI
 * @param {boolean} pedido.confirmacao_manual_operador — 2ª confirmação explícita
 * @param {string} pedido.modalidade / tipo
 * @param {number} pedido.valor_centavos
 * @param {number} pedido.venda_id
 * @param {string} [pedido.slot_id]
 * @param {object} [pedido.snap] — inspeção TEF-28 injetável (testes)
 * @param {Array} [pedido.pendenciasInconclusivas] — pendências TEF injetáveis
 */
function avaliarDecisaoLiberacaoGateHomologacaoTef53(pedido = {}) {
  if (tef28.detectarContornoCliente(pedido)) {
    return baseResposta({
      ok: false,
      autorizarFluxoRestrito: false,
      codigo: CODIGOS.CONTORNO,
      mensagem: 'Parâmetros de contorno do cliente não liberam o gate de homologação.'
    });
  }

  const liberar = pedido.liberar_gate_homologacao;
  if (liberar === false) {
    return baseResposta({
      ok: false,
      autorizarFluxoRestrito: false,
      codigo: CODIGOS.LIBERACAO_NEGADA,
      mensagem: 'Operador negou a liberação do gate financeiro para homologação. Nenhuma operação financeira foi iniciada.',
      fluxoEncerradoAntesFinanceiro: true
    });
  }
  if (liberar !== true) {
    return baseResposta({
      ok: false,
      autorizarFluxoRestrito: false,
      codigo: CODIGOS.CONFIRMACAO_OBRIGATORIA,
      mensagem: 'Informe liberar_gate_homologacao=true ou false.'
    });
  }

  if (pedido.confirmacao_manual_operador !== true) {
    return baseResposta({
      ok: false,
      autorizarFluxoRestrito: false,
      codigo: CODIGOS.CONFIRMACAO_OBRIGATORIA,
      mensagem: 'Confirmação explícita do operador é obrigatória após autorizar a liberação restrita.'
    });
  }

  if (transacaoRealHabilitada()) {
    return baseResposta({
      ok: false,
      autorizarFluxoRestrito: false,
      codigo: CODIGOS.GATE_GLOBAL_ON,
      gateGlobalLigado: true,
      mensagem: `${REAL_TRANSACTION_ENV}=1 — TEF-53 exige gate global OFF e permits TEF-28 tipados.`
    });
  }

  const modalidade = normalizarModalidade(pedido.modalidade || pedido.tipo);
  const slotEsperado = slotIdEsperado(modalidade);
  const slotId = String(pedido.slot_id || pedido.tef28_slot_id || slotEsperado || '')
    .trim()
    .toUpperCase();
  const valorCentavos = Number(pedido.valor_centavos != null
    ? pedido.valor_centavos
    : Math.round(Number(pedido.valor || 0) * 100));
  const vendaId = Number(pedido.venda_id);

  if (!slotEsperado || !['cartao_debito', 'cartao_credito', 'pix'].includes(modalidade)) {
    return baseResposta({
      ok: false,
      autorizarFluxoRestrito: false,
      codigo: CODIGOS.MODALIDADE_DIVERGENTE,
      mensagem: 'Modalidade inválida para homologação TEF-28/TEF-53.'
    });
  }
  if (slotId !== slotEsperado) {
    return baseResposta({
      ok: false,
      autorizarFluxoRestrito: false,
      codigo: CODIGOS.MODALIDADE_DIVERGENTE,
      mensagem: `Slot ${slotId || '(vazio)'} não corresponde à modalidade ${modalidade} (esperado ${slotEsperado}).`
    });
  }
  // TEF-HML-VALOR-01 — valores variáveis; só rejeita inválidos/zero/negativos.
  const {
    ehValorHomologacaoCentavosValido,
    mensagemValorHomologacaoInvalido
  } = require('./destaxaConstantes');
  if (!ehValorHomologacaoCentavosValido(valorCentavos)) {
    return baseResposta({
      ok: false,
      autorizarFluxoRestrito: false,
      codigo: CODIGOS.VALOR_FORA,
      mensagem: mensagemValorHomologacaoInvalido(valorCentavos)
    });
  }
  if (!Number.isSafeInteger(vendaId) || vendaId <= 0) {
    return baseResposta({
      ok: false,
      autorizarFluxoRestrito: false,
      codigo: CODIGOS.VENDA_INVALIDA,
      mensagem: 'venda_id inválida.'
    });
  }
  // Operacional: ehVendaProibida (abandonos vigentes). Catálogo IDS_PROIBIDOS.vendaIds
  // inclui IDs históricos já reutilizados pelo autoincrement (ex.: 97) — não bloquear.
  if (typeof tef28.ehVendaProibida === 'function' && tef28.ehVendaProibida(vendaId)) {
    return baseResposta({
      ok: false,
      autorizarFluxoRestrito: false,
      codigo: CODIGOS.VENDA_PROIBIDA,
      mensagem: `Venda ${vendaId} é proibida nesta homologação.`
    });
  }

  const snap = pedido.snap && typeof pedido.snap === 'object'
    ? pedido.snap
    : tef28.inspecionarSessaoTef28();
  const gates = snap.gates || tef28.assertGatesGlobaisOff();
  if (gates.destaxaRealTransactionEnabled === true || gates.confirmadoGatesGlobaisOff !== true) {
    return baseResposta({
      ok: false,
      autorizarFluxoRestrito: false,
      codigo: CODIGOS.GATE_GLOBAL_ON,
      gateGlobalLigado: true,
      mensagem: 'Gate global não está OFF — liberação restrita TEF-53 recusada.'
    });
  }

  const sessao = snap.sessao || null;
  if (!sessao || sessao.ativa !== true) {
    return baseResposta({
      ok: false,
      autorizarFluxoRestrito: false,
      codigo: CODIGOS.SESSAO_INATIVA,
      mensagem: 'Sessão TEF-28 inativa/expirada. Ative a sessão antes da liberação restrita.',
      sessaoStatus: sessao ? sessao.status : 'INATIVA'
    });
  }

  const slot = (sessao.slots && sessao.slots[slotId]) || null;
  const resumo = resumirSlot(slot);
  if (!slot) {
    return baseResposta({
      ok: false,
      autorizarFluxoRestrito: false,
      codigo: CODIGOS.SLOT_INVALIDO,
      mensagem: `Slot ${slotId} ausente na sessão TEF-28.`,
      slot: resumo
    });
  }
  if (slot.modalidade !== modalidade) {
    return baseResposta({
      ok: false,
      autorizarFluxoRestrito: false,
      codigo: CODIGOS.MODALIDADE_DIVERGENTE,
      mensagem: `Modalidade do slot (${slot.modalidade}) diverge de ${modalidade}.`,
      slot: resumo
    });
  }

  const fasePag = slot.fases && slot.fases[tef28.FASES.PAGAMENTO]
    ? slot.fases[tef28.FASES.PAGAMENTO]
    : null;
  const permitStatus = fasePag ? fasePag.status : null;

  // Quitado com sucesso: exige rearme (permit novo) — não confundir com inconclusivo.
  if (
    permitStatus === tef28.ESTADOS_PERMIT.CONSUMED
    && typeof tef28.slotElegivelRearmeCobrancaAposQuitacao === 'function'
    && tef28.slotElegivelRearmeCobrancaAposQuitacao(slot)
  ) {
    return baseResposta({
      ok: false,
      autorizarFluxoRestrito: false,
      codigo: 'TEF28_SLOT_QUITADO_REARMAR',
      mensagem: 'Cobrança de homologação anterior já foi confirmada. '
        + 'Rearme antes de iniciar uma nova cobrança.',
      slot: resumo,
      requerRearmeCobranca: true
    });
  }

  // Slot/permit em curso ou consumido inconclusivo: não reutilizar; exigir reconciliação.
  if (
    ESTADOS_INCONCLUSIVOS_SLOT.has(slot.estado)
    || permitStatus === tef28.ESTADOS_PERMIT.CONSUMED
    || permitStatus === tef28.ESTADOS_PERMIT.BLOQUEADO
  ) {
    return baseResposta({
      ok: false,
      autorizarFluxoRestrito: false,
      codigo: CODIGOS.SLOT_INCONCLUSIVO,
      mensagem: `Operação anterior em ${slotId} precisa ser reconciliada `
        + `(estado=${slot.estado}, permit=${permitStatus}). `
        + 'A confirmação TEF-53 não libera nem reutiliza este slot; '
        + 'nova sessão/permit só após resolução segura do estado anterior.',
      slot: resumo,
      requerReconciliacao: true
    });
  }

  if (!ESTADOS_PRONTOS.has(slot.estado)) {
    return baseResposta({
      ok: false,
      autorizarFluxoRestrito: false,
      codigo: CODIGOS.PERMIT_INDISPONIVEL,
      mensagem: `Slot ${slotId} não está pronto para pagamento (estado=${slot.estado}).`,
      slot: resumo
    });
  }

  if (!fasePag || fasePag.status !== tef28.ESTADOS_PERMIT.ISSUED) {
    return baseResposta({
      ok: false,
      autorizarFluxoRestrito: false,
      codigo: CODIGOS.PERMIT_INDISPONIVEL,
      mensagem: `Permit PAGAMENTO de ${slotId} não está ISSUED (${permitStatus}).`,
      slot: resumo
    });
  }

  const pendencia = detectarPendenciaInconclusiva(pedido.pendenciasInconclusivas, {
    modalidade,
    vendaId,
    slotId
  });
  if (pendencia) {
    return baseResposta({
      ok: false,
      autorizarFluxoRestrito: false,
      codigo: CODIGOS.TRANSACAO_INCONCLUSIVA,
      mensagem: `Há transação TEF inconclusiva/pendente (id=${pendencia.id || '?'}) `
        + 'na modalidade. Nova tentativa bloqueada até reconciliação.',
      pendencia: {
        id: pendencia.id || null,
        venda_id: pendencia.venda_id || null,
        tipo: pendencia.tipo || null,
        status: pendencia.status || null
      },
      slot: resumo,
      requerReconciliacao: true
    });
  }

  return baseResposta({
    ok: true,
    autorizarFluxoRestrito: true,
    codigo: null,
    mensagem: 'Liberação restrita autorizada para homologação TEF-28 (gate global OFF).',
    modalidade,
    rotuloModalidade: rotuloModalidade(modalidade),
    valorCentavos,
    venda_id: vendaId,
    slot_id: slotId,
    slot: resumo,
    finalidade: 'HOMOLOGACAO_DESTAXA_TEF28',
    gates: {
      destaxaRealTransactionEnabled: false,
      tef28NaoLigaGateGlobal: true,
      envKey: REAL_TRANSACTION_ENV
    },
    // Flags para o próximo passo (vínculo /pagar) — ainda sem TX_START
    flagsPagamento: {
      confirmacao_manual_operador: true,
      slot_id: slotId,
      tef28_slot_id: slotId,
      liberacao_tef53: true
    }
  });
}

module.exports = {
  SPRINT,
  CODIGOS,
  avaliarDecisaoLiberacaoGateHomologacaoTef53,
  detectarPendenciaInconclusiva,
  slotIdEsperado,
  normalizarModalidade,
  rotuloModalidade
};
