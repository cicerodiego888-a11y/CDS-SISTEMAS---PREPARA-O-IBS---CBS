'use strict';

/**
 * TEF-60 — Liberação administrativa do slot PIX após falha pré-TX (TEF-19 / venda 105).
 * Não cancela a venda. Não executa pagamento/TX_START/EST/FINALIZE. Não emite permit novo.
 * Não liga o gate global.
 */

const {
  REAL_TRANSACTION_ENV,
  transacaoRealHabilitada
} = require('./destaxaConstantes');
const tef28 = require('./destaxaHomologacaoTef28Ativacao');
const { RELEASE_REASONS } = require('../terminalAllocator/contracts');

const SPRINT = 'TEF-60';
const VENDA_ALVO = 105;
const TEF_ALVO = 19;
const PERMIT_ALVO = 'permit_03a2b39a817b67304e242a9a';
const SLOT_ALVO = 'TEF27-PIX';
const LEASE_ALVO = 'lease_48c74c10d67df74f';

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
    vendaCancelada: false,
    gateGlobalLigado: transacaoRealHabilitada(),
    ...extra
  };
}

function temIdentificadorFinanceiro(linha) {
  if (!linha || typeof linha !== 'object') return false;
  const campos = [
    linha.nsu,
    linha.autorizacao,
    linha.txid,
    linha.tx_id,
    linha.e2e,
    linha.end_to_end,
    linha.codigo_autorizacao
  ];
  return campos.some((v) => v != null && String(v).trim() !== '');
}

function statusSugereTxFinanceira(status) {
  const s = String(status || '').toLowerCase();
  return [
    'aprovado',
    'autorizado',
    'confirmado',
    'pago',
    'sucesso',
    'approved',
    'authorized'
  ].includes(s);
}

/**
 * @param {object} pedido
 * @param {object} [deps]
 * @param {object} [deps.linhaTef19]
 * @param {object} [deps.venda105]
 * @param {Array} [deps.pagamentos]
 * @param {function} [deps.liberarLedger]
 * @param {function} [deps.liberarLease]
 * @param {object} [deps.snap]
 */
function executarLiberacaoPixPreTxTef60(pedido = {}, deps = {}) {
  if (tef28.detectarContornoCliente(pedido)) {
    return base({
      ok: false,
      codigo: 'TEF60_CONTORNO_CLIENTE_RECUSADO',
      mensagem: 'Contorno do cliente recusado.'
    });
  }
  if (transacaoRealHabilitada()) {
    return base({
      ok: false,
      codigo: 'TEF60_GATE_GLOBAL_ON_RECUSADO',
      gateGlobalLigado: true,
      mensagem: `${REAL_TRANSACTION_ENV}=1 — TEF-60 exige gate global OFF.`
    });
  }

  const vendaId = pedido.venda_id != null ? Number(pedido.venda_id) : VENDA_ALVO;
  const tefId = pedido.tef_transacao_id != null ? Number(pedido.tef_transacao_id) : TEF_ALVO;
  if (vendaId !== VENDA_ALVO) {
    return base({
      ok: false,
      codigo: 'TEF60_VENDA_NAO_AUTORIZADA',
      mensagem: `TEF-60 autorizado somente para venda ${VENDA_ALVO}.`
    });
  }
  if (tefId !== TEF_ALVO) {
    return base({
      ok: false,
      codigo: 'TEF60_TEF_NAO_AUTORIZADA',
      mensagem: `TEF-60 autorizado somente para TEF ${TEF_ALVO}.`
    });
  }

  const frase = String(pedido.confirmacao_liberacao || pedido.frase || '').trim();
  if (frase !== tef28.FRASE_LIBERACAO_PIX_TEF60) {
    return base({
      ok: false,
      codigo: 'TEF60_FRASE_OBRIGATORIA',
      mensagem: `Informe a frase exata: ${tef28.FRASE_LIBERACAO_PIX_TEF60}`
    });
  }
  if (pedido.confirmacao_explicita_operador !== true) {
    return base({
      ok: false,
      codigo: 'TEF60_CONFIRMACAO_OPERADOR_OBRIGATORIA',
      mensagem: 'confirmacao_explicita_operador=true obrigatório.'
    });
  }
  if (pedido.evidencia_sem_tx_start !== true
    || pedido.evidencia_sem_nsu_txid !== true
    || pedido.evidencia_sem_pagamento_venda !== true) {
    return base({
      ok: false,
      codigo: 'TEF60_EVIDENCIAS_PRE_TX_OBRIGATORIAS',
      mensagem:
        'evidencia_sem_tx_start, evidencia_sem_nsu_txid e evidencia_sem_pagamento_venda '
        + 'devem ser true.'
    });
  }
  if (pedido.evidencia_com_tx_start === true
    || pedido.evidencia_com_nsu_txid === true
    || pedido.evidencia_com_pagamento === true
    || pedido.estado_realmente_inconclusivo === true) {
    return base({
      ok: false,
      codigo: 'TEF60_RECONCILIACAO_OBRIGATORIA',
      mensagem:
        'TX_START/NSU/TXID/pagamento ou estado realmente inconclusivo — '
        + 'liberação TEF-60 bloqueada.'
    });
  }

  const linha = deps.linhaTef19 || null;
  if (linha) {
    if (Number(linha.id) !== TEF_ALVO) {
      return base({
        ok: false,
        codigo: 'TEF60_TEF_DIVERGENTE',
        mensagem: `Snapshot TEF id=${linha.id} diverge de ${TEF_ALVO}.`
      });
    }
    if (temIdentificadorFinanceiro(linha) || statusSugereTxFinanceira(linha.status)) {
      return base({
        ok: false,
        codigo: 'TEF60_RECONCILIACAO_OBRIGATORIA',
        mensagem: 'Linha TEF-19 possui NSU/TXID/autorização ou status financeiro — bloqueado.'
      });
    }
  }

  const venda = deps.venda105 || null;
  if (venda) {
    if (Number(venda.id) !== VENDA_ALVO) {
      return base({
        ok: false,
        codigo: 'TEF60_VENDA_DIVERGENTE',
        mensagem: 'Snapshot de venda não é a 105.'
      });
    }
    const stPag = String(venda.status_pagamento || '').toLowerCase();
    if (['quitada', 'pago', 'pago_total', 'pago_parcial'].includes(stPag)
      || (venda.tef_transacao_id != null && Number(venda.tef_transacao_id) > 0)) {
      return base({
        ok: false,
        codigo: 'TEF60_VENDA_COM_PAGAMENTO',
        mensagem: 'Venda 105 já possui vínculo de pagamento — TEF-60 bloqueado.'
      });
    }
  }

  const pags = Array.isArray(deps.pagamentos) ? deps.pagamentos : null;
  if (pags && pags.length > 0) {
    return base({
      ok: false,
      codigo: 'TEF60_VENDA_COM_PAGAMENTO',
      mensagem: 'venda_pagamentos não vazio — TEF-60 bloqueado.'
    });
  }

  const snap = deps.snap || tef28.inspecionarSessaoTef28();
  const slot = snap.sessao && snap.sessao.slots
    ? snap.sessao.slots[SLOT_ALVO]
    : null;
  if (!slot) {
    return base({ ok: false, codigo: 'TEF60_SLOT_AUSENTE', mensagem: 'Slot PIX ausente.' });
  }
  if (Number(slot.vendaId) !== vendaId) {
    return base({
      ok: false,
      codigo: 'TEF60_VINCULO_DIVERGENTE',
      mensagem: `Slot PIX não vinculado à venda ${vendaId}.`
    });
  }
  const fasePag = slot.fases && slot.fases.PAGAMENTO ? slot.fases.PAGAMENTO : null;
  if (!fasePag || fasePag.status !== tef28.ESTADOS_PERMIT.CONSUMED) {
    return base({
      ok: false,
      codigo: 'TEF60_PERMIT_NAO_CONSUMIDO',
      mensagem: 'TEF-60 exige permit PAGAMENTO CONSUMED (falha pós-consumo pré-TX).'
    });
  }
  if (fasePag.resultado != null
    && String(fasePag.resultado).toUpperCase() === 'CONFIRMADO') {
    return base({
      ok: false,
      codigo: 'TEF60_PERMIT_JA_CONFIRMADO',
      mensagem: 'Permit PIX CONFIRMADO — reconciliação financeira obrigatória.'
    });
  }

  const liberar = typeof deps.liberarLedger === 'function'
    ? deps.liberarLedger
    : tef28.liberarPixPreTxTef60;

  const resultadoLedger = liberar({
    confirmacao_liberacao: frase,
    confirmacao_explicita_operador: true,
    evidencia_sem_tx_start: true,
    evidencia_sem_nsu_txid: true,
    evidencia_sem_pagamento_venda: true,
    venda_id: vendaId,
    tef_transacao_id: tefId,
    permit_id: pedido.permit_id || PERMIT_ALVO,
    lease_id: pedido.lease_id || LEASE_ALVO,
    motivo: pedido.motivo
      || 'TEF-60: falha pré-TX PIX (DESTAXA_OPERACAO_NAO_PERMITIDA) sem TX_START/NSU/TXID',
    operador: { nome: pedido.operador || pedido.operadorNome || null }
  });

  if (!resultadoLedger || resultadoLedger.ok !== true) {
    return base({
      ok: false,
      codigo: (resultadoLedger && resultadoLedger.codigo) || 'TEF60_LEDGER_FALHOU',
      mensagem: (resultadoLedger && resultadoLedger.mensagem)
        || 'Falha ao liberar slot PIX no ledger TEF-28.',
      ledger: resultadoLedger || null
    });
  }

  let lease = {
    tentado: false,
    ok: false,
    ignorado: true,
    mensagem: 'Lease não liberado neste processo (memória do Electron pode diferir).'
  };
  const leaseId = pedido.lease_id || LEASE_ALVO;
  try {
    if (typeof deps.liberarLease === 'function') {
      lease = {
        tentado: true,
        ignorado: false,
        ...deps.liberarLease(leaseId, RELEASE_REASONS.FORCAR_ADMIN)
      };
    } else {
      const { obterTerminalRouter } = require('../terminalRouter/TerminalRouter');
      const router = obterTerminalRouter();
      const outLease = router.liberarAlocacao(leaseId, RELEASE_REASONS.FORCAR_ADMIN);
      lease = {
        tentado: true,
        ignorado: false,
        ok: outLease && outLease.ok === true,
        codigo: outLease && outLease.codigo,
        mensagem: outLease && outLease.mensagem,
        lease: outLease && outLease.lease
      };
    }
  } catch (error) {
    lease = {
      tentado: true,
      ok: false,
      ignorado: false,
      mensagem: error.message,
      codigo: error.code || 'TEF60_LEASE_ERRO'
    };
  }

  return base({
    ok: true,
    codigo: null,
    mensagem:
      'TEF-60 concluído: permit PIX revogado (não reutilizável); slot AGUARDANDO_VINCULO; '
      + 'venda 105 permanece pendente (não cancelada); novo permit NÃO emitido; gate OFF.',
    ledger: resultadoLedger,
    lease,
    venda105: {
      permanecePendente: true,
      canceladaNestaSprint: false,
      vendaId: VENDA_ALVO
    },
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
  TEF_ALVO,
  PERMIT_ALVO,
  SLOT_ALVO,
  LEASE_ALVO,
  FRASE_LIBERACAO: tef28.FRASE_LIBERACAO_PIX_TEF60,
  executarLiberacaoPixPreTxTef60
};
