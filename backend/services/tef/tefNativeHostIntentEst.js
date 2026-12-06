'use strict';

/**
 * TEF-35 — Intent tipado EST homologação TEF-28 no envelope Native Host.
 * Espelha o contrato usado pelo CRT (`transactionId` + `allowedOperations`),
 * com purpose explícito para o bootstrap autorizar TX_START de EST
 * sobre TEF já aprovada (não pendente).
 */

const INTENT_PURPOSE_TEF28_EST = 'TEF28_EST';
const OPERACOES_TX_EST = Object.freeze(['TX_START', 'TX_CONTINUE', 'TX_FINALIZE']);

function normalizarStatusTef(status) {
  return String(status || '').trim().toLowerCase();
}

function intentEstTef28Valido(intent, transactionId) {
  if (!intent || intent.purpose !== INTENT_PURPOSE_TEF28_EST || intent.tef28 !== true) {
    return false;
  }
  if (String(intent.transactionId || '') !== String(transactionId || '')) return false;
  if (!Array.isArray(intent.allowedOperations)) return false;
  return OPERACOES_TX_EST.every((op) => intent.allowedOperations.includes(op));
}

/**
 * Avalia se o bootstrap emitiria permit one-shot para a operação (sem host/DLL).
 */
function avaliarAutorizacaoTxStartEstTef28({
  intent = null,
  emExecucao = false,
  transactionId = null,
  operation = 'TX_START',
  linhaTransacao = null,
  pendenciasOutras = []
} = {}) {
  const id = transactionId == null ? null : String(transactionId);
  const op = String(operation || '').trim().toUpperCase() || 'TX_START';
  const base = {
    autorizavel: false,
    intentValido: false,
    emExecucao: emExecucao === true,
    transactionId: id,
    operation: op,
    linhaStatus: linhaTransacao ? normalizarStatusTef(linhaTransacao.status) : null,
    pendenciasOutras: (pendenciasOutras || []).map((p) => String(p.id != null ? p.id : p)),
    motivo: null,
    tx_start_enviado: false,
    dll_chamada_financeira: false
  };

  if (!id) {
    return { ...base, motivo: 'tef_transacao_id ausente.' };
  }
  if (!OPERACOES_TX_EST.includes(op)) {
    return { ...base, motivo: `Operação ${op} fora do envelope EST.` };
  }
  if (!emExecucao) {
    return {
      ...base,
      motivo: 'TefManager._emExecucao não contém a TEF — envelope não registrado.'
    };
  }
  const intentOk = intentEstTef28Valido(intent, id);
  base.intentValido = intentOk;
  if (!intentOk) {
    return {
      ...base,
      motivo: 'nativeHostIntent TEF28_EST ausente ou incompleto (TX_START/CONTINUE/FINALIZE).'
    };
  }
  if (!intent.allowedOperations.includes(op)) {
    return { ...base, intentValido: true, motivo: `Intent não inclui ${op}.` };
  }
  if (!linhaTransacao || linhaTransacao.id == null) {
    return {
      ...base,
      intentValido: true,
      motivo: 'Transação TEF não carregada para autorização EST.'
    };
  }
  if (String(linhaTransacao.id) !== id) {
    return {
      ...base,
      intentValido: true,
      motivo: 'linhaTransacao diverge do transactionId do intent.'
    };
  }
  const status = normalizarStatusTef(linhaTransacao.status);
  if (status !== 'aprovado') {
    return {
      ...base,
      intentValido: true,
      motivo: `EST TEF-28 exige TEF aprovada (status=${status || 'vazio'}).`
    };
  }
  if (linhaTransacao.reconciliacaoPersistenciaIncompleta === true) {
    return {
      ...base,
      intentValido: true,
      motivo: 'Persistência incompleta — TX_START EST bloqueado.'
    };
  }
  const outras = (pendenciasOutras || [])
    .filter((p) => p != null && String(p.id != null ? p.id : p) !== id);
  if (outras.length > 0) {
    return {
      ...base,
      intentValido: true,
      pendenciasOutras: outras.map((p) => String(p.id != null ? p.id : p)),
      motivo: `Outras TEF pendentes bloqueiam TX_START no Native Host: ${outras.map((p) => p.id != null ? p.id : p).join(', ')}`
    };
  }

  return {
    ...base,
    autorizavel: true,
    intentValido: true,
    motivo: 'Envelope TEF-28 EST autorizaria TX_START (permit one-shot; sem TX enviado neste diagnóstico).'
  };
}

module.exports = {
  INTENT_PURPOSE_TEF28_EST,
  OPERACOES_TX_EST,
  intentEstTef28Valido,
  avaliarAutorizacaoTxStartEstTef28
};
