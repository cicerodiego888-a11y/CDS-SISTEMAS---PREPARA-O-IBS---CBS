'use strict';

/**
 * Uma identidade pendente só sai do conjunto bloqueado quando o bootstrap
 * emite permit one-shot de TX_START, TX_CONTINUE ou TX_FINALIZE para ela.
 * RECONCILE não é permit e não remove a identidade persistida.
 */
const OPERACOES_PERMITIDAS = Object.freeze(['TX_START', 'TX_CONTINUE', 'TX_FINALIZE']);

function permitExcluiIdentidade(permit, linha) {
  if (!permit || permit.transactionId == null || linha == null || linha.id == null) return false;
  if (!OPERACOES_PERMITIDAS.includes(String(permit.operation || ''))) return false;
  return String(permit.transactionId) === String(linha.id);
}

module.exports = {
  OPERACOES_PERMITIDAS,
  permitExcluiIdentidade
};
