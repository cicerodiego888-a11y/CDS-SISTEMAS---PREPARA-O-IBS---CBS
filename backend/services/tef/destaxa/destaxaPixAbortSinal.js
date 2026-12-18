'use strict';

/**
 * Teste 17 / DESTAXA-PIX-15 — sinal de cancelamento da leitura do QR PIX.
 *
 * Enquanto /tef/pagar mantém a mesma transação em `_emExecucao` (loop QR),
 * POST /tef/abortar-pix não pode chamar TX_FINALIZE em paralelo (HOST_BUSY).
 * O ciclo PIX consulta este módulo entre CONTINUES e emite FINALIZE(9) no
 * mesmo slot de execução.
 */

const _pedidos = new Map();

function chaveDe(transacaoId) {
  return String(transacaoId == null ? '' : transacaoId);
}

function limparAbortSinalTeste() {
  _pedidos.clear();
}

/**
 * Registra pedido de abort; retorna Promise resolvida quando o ciclo
 * (ou o executor direto) entrega o resultado do FINALIZE(9).
 */
function solicitarAbortPixNoCiclo(transacaoId, meta = {}) {
  const chave = chaveDe(transacaoId);
  if (!chave) {
    return Promise.reject(new Error('transacaoId obrigatório para sinal de abort PIX'));
  }
  const existente = _pedidos.get(chave);
  if (existente && existente.resolvido !== true) {
    return existente.promise;
  }
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  _pedidos.set(chave, {
    meta: { ...meta, solicitadoEm: new Date().toISOString() },
    promise,
    resolve,
    reject,
    resolvido: false,
    consumido: false
  });
  return promise;
}

function temAbortPixPendente(transacaoId) {
  const pedido = _pedidos.get(chaveDe(transacaoId));
  return Boolean(pedido && pedido.resolvido !== true);
}

/**
 * Ciclo PIX: consome o pedido (uma vez) antes de TX_CONTINUE / TX_FINALIZE(0).
 * @returns {object|null} meta do pedido ou null
 */
function consumirAbortPixPendente(transacaoId) {
  const chave = chaveDe(transacaoId);
  const pedido = _pedidos.get(chave);
  if (!pedido || pedido.resolvido === true || pedido.consumido === true) {
    return null;
  }
  pedido.consumido = true;
  return { ...pedido.meta, transacaoId: chave };
}

function resolverAbortPixNoCiclo(transacaoId, resultado) {
  const chave = chaveDe(transacaoId);
  const pedido = _pedidos.get(chave);
  if (!pedido || pedido.resolvido === true) {
    return false;
  }
  pedido.resolvido = true;
  pedido.resultado = resultado || null;
  pedido.resolve(resultado);
  return true;
}

/**
 * CONTINUE tardio (ex.: F1/UNKNOWN após FINALIZE(9) paralelo): se o abort
 * já confirmou cancelamento, o ciclo não deve gravar inconclusivo/trava.
 */
function obterResultadoAbortPix(transacaoId) {
  const pedido = _pedidos.get(chaveDe(transacaoId));
  if (!pedido || pedido.resolvido !== true) return null;
  return pedido.resultado || null;
}

function rejeitarAbortPixNoCiclo(transacaoId, erro) {
  const chave = chaveDe(transacaoId);
  const pedido = _pedidos.get(chave);
  if (!pedido || pedido.resolvido === true) {
    return false;
  }
  pedido.resolvido = true;
  pedido.reject(erro instanceof Error ? erro : new Error(String(erro || 'abort falhou')));
  return true;
}

/**
 * Aguarda o ciclo cumprir o FINALIZE(9). Timeout → null (caller decide fallback).
 */
function aguardarAbortPixNoCiclo(transacaoId, timeoutMs = 45000) {
  const chave = chaveDe(transacaoId);
  const pedido = _pedidos.get(chave);
  if (!pedido) {
    return Promise.resolve(null);
  }
  const ms = Number(timeoutMs);
  const limite = Number.isFinite(ms) && ms > 0 ? ms : 45000;
  return Promise.race([
    pedido.promise,
    new Promise((resolve) => {
      setTimeout(() => resolve(null), limite);
    })
  ]);
}

module.exports = {
  solicitarAbortPixNoCiclo,
  temAbortPixPendente,
  consumirAbortPixPendente,
  resolverAbortPixNoCiclo,
  obterResultadoAbortPix,
  rejeitarAbortPixNoCiclo,
  aguardarAbortPixNoCiclo,
  limparAbortSinalTeste
};
