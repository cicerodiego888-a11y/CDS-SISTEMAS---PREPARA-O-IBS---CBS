'use strict';

/**
 * TEF-57 — Cancelamento seguro da venda 99 + liberação do slot crédito sem TX.
 * Não executa pagamento, TX_START, EST, SEFAZ nem emite novo permit.
 */

const {
  REAL_TRANSACTION_ENV,
  transacaoRealHabilitada
} = require('./destaxaConstantes');
const tef28 = require('./destaxaHomologacaoTef28Ativacao');
const {
  cancelarVendaAguardandoTefInterno
} = require('../../vendas/VendaAguardandoTefService');

const SPRINT = 'TEF-57';
const VENDA_ALVO = 99;
const PERMIT_ALVO = 'permit_f5bb9a3e8d0f10382968e608';
const SLOT_ALVO = 'TEF27-CREDITO';

function base(extra = {}) {
  return {
    sprint: SPRINT,
    dll_chamada: false,
    dll_chamada_financeira: false,
    crt_chamada: false,
    est_executado: false,
    sefaz_acionada: false,
    transactionAttempted: false,
    novoPermitEmitido: false,
    gateGlobalLigado: transacaoRealHabilitada(),
    ...extra
  };
}

/**
 * @param {object} pedido
 * @param {object} [deps]
 * @param {function} [deps.cancelarVenda]
 * @param {function} [deps.liberarLedger]
 * @param {object} [deps.snap]
 */
async function executarEncerramentoTef57(pedido = {}, deps = {}) {
  if (tef28.detectarContornoCliente(pedido)) {
    return base({
      ok: false,
      codigo: 'TEF57_CONTORNO_CLIENTE_RECUSADO',
      mensagem: 'Contorno do cliente recusado.'
    });
  }
  if (transacaoRealHabilitada()) {
    return base({
      ok: false,
      codigo: 'TEF57_GATE_GLOBAL_ON_RECUSADO',
      gateGlobalLigado: true,
      mensagem: `${REAL_TRANSACTION_ENV}=1 — TEF-57 exige gate global OFF.`
    });
  }

  const vendaId = pedido.venda_id != null ? Number(pedido.venda_id) : VENDA_ALVO;
  if (vendaId !== VENDA_ALVO) {
    return base({
      ok: false,
      codigo: 'TEF57_VENDA_NAO_AUTORIZADA',
      mensagem: `TEF-57 autorizado somente para venda ${VENDA_ALVO}.`
    });
  }

  const frase = String(pedido.confirmacao_liberacao || pedido.frase || '').trim();
  if (frase !== tef28.FRASE_LIBERACAO_CREDITO_TEF57) {
    return base({
      ok: false,
      codigo: 'TEF57_FRASE_OBRIGATORIA',
      mensagem: `Informe a frase exata: ${tef28.FRASE_LIBERACAO_CREDITO_TEF57}`
    });
  }
  if (pedido.confirmacao_explicita_operador !== true) {
    return base({
      ok: false,
      codigo: 'TEF57_CONFIRMACAO_OPERADOR_OBRIGATORIA',
      mensagem: 'confirmacao_explicita_operador=true obrigatório.'
    });
  }
  if (pedido.evidencia_sem_tx_financeira !== true) {
    return base({
      ok: false,
      codigo: 'TEF57_EVIDENCIA_SEM_TX_OBRIGATORIA',
      mensagem: 'evidencia_sem_tx_financeira=true obrigatório.'
    });
  }

  const snap = deps.snap || tef28.inspecionarSessaoTef28();
  const slot = snap.sessao && snap.sessao.slots
    ? snap.sessao.slots[SLOT_ALVO]
    : null;
  if (!slot) {
    return base({ ok: false, codigo: 'TEF57_SLOT_AUSENTE', mensagem: 'Slot crédito ausente.' });
  }
  if (Number(slot.vendaId) !== vendaId) {
    return base({
      ok: false,
      codigo: 'TEF57_VINCULO_DIVERGENTE',
      mensagem: `Slot não vinculado à venda ${vendaId}.`
    });
  }
  const fasePag = slot.fases && slot.fases.PAGAMENTO ? slot.fases.PAGAMENTO : null;
  if (fasePag && fasePag.status === tef28.ESTADOS_PERMIT.CONSUMED) {
    return base({
      ok: false,
      codigo: 'TEF57_PERMIT_CONSUMIDO',
      mensagem: 'Permit CONSUMED — não liberar sem reconciliação financeira.'
    });
  }
  if (slot.estado === tef28.ESTADOS_SLOT.PAGAMENTO_EM_CURSO
    || slot.estado === tef28.ESTADOS_SLOT.BLOQUEADO_RECONCILIACAO) {
    return base({
      ok: false,
      codigo: 'TEF57_SLOT_INCONCLUSIVO',
      mensagem: 'Estado financeiro inconclusivo — liberação automática proibida.'
    });
  }

  const cancelar = typeof deps.cancelarVenda === 'function'
    ? deps.cancelarVenda
    : cancelarVendaAguardandoTefInterno;

  let resultadoVenda;
  try {
    resultadoVenda = await cancelar({
      vendaId,
      exigirSemTefNemPagamento: true,
      motivo: pedido.motivo
        || 'TEF-57: cancelamento administrativo sem TX financeira (permit ISSUED não consumido)',
      operador: pedido.operador || pedido.operadorNome || null
    });
  } catch (error) {
    return base({
      ok: false,
      codigo: error.code || 'TEF57_CANCELAMENTO_VENDA_FALHOU',
      mensagem: error.message,
      detalhes: error.detalhes || null
    });
  }

  const liberar = typeof deps.liberarLedger === 'function'
    ? deps.liberarLedger
    : tef28.liberarCreditoSemTxTef57;

  const resultadoLedger = liberar({
    confirmacao_liberacao: frase,
    confirmacao_explicita_operador: true,
    evidencia_sem_tx_financeira: true,
    venda_cancelada_confirmada: true,
    venda_id: vendaId,
    permit_id: pedido.permit_id || PERMIT_ALVO,
    motivo: pedido.motivo || 'TEF-57 liberação pós-cancelamento venda 99',
    operador: { nome: pedido.operador || pedido.operadorNome || null }
  });

  if (!resultadoLedger || resultadoLedger.ok !== true) {
    return base({
      ok: false,
      codigo: (resultadoLedger && resultadoLedger.codigo) || 'TEF57_LEDGER_FALHOU',
      mensagem: (resultadoLedger && resultadoLedger.mensagem)
        || 'Venda cancelada, mas falha ao liberar ledger — reexecutar liberação TEF-57.',
      venda: resultadoVenda,
      ledger: resultadoLedger || null,
      vendaCancelada: true
    });
  }

  return base({
    ok: true,
    codigo: null,
    mensagem:
      'TEF-57 concluído: venda 99 cancelada; permit crédito revogado (não reutilizável); '
      + 'vínculo encerrado; sessão permanece ativa; novo permit NÃO emitido — reative/reemita antes do próximo crédito.',
    venda: resultadoVenda,
    ledger: resultadoLedger,
    idsProibidos: {
      tefTransacaoIds: tef28.IDS_PROIBIDOS.tefTransacaoIds,
      vendaIds: tef28.IDS_PROIBIDOS.vendaIds
    },
    exigeReativacaoOuReemissaoPermit: true,
    sessaoPermaneceAtiva: resultadoLedger.sessaoPermaneceAtiva === true
  });
}

module.exports = {
  SPRINT,
  VENDA_ALVO,
  PERMIT_ALVO,
  SLOT_ALVO,
  FRASE_LIBERACAO: tef28.FRASE_LIBERACAO_CREDITO_TEF57,
  executarEncerramentoTef57
};
