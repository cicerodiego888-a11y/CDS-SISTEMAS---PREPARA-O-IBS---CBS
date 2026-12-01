'use strict';

/**
 * Timeout operacional único do fluxo de pagamento TEF (CDS).
 *
 * Destaxa 1.83 não documenta timeout global de CRT
 * (`DESTAXA_GLOBAL_TIMEOUT_NAO_DOCUMENTADO`). Este valor é apenas o limite
 * de espera do CDS perante o chamador (PDV/Orquestrador). Não cancela a
 * chamada nativa e não é autoridade sobre o resultado financeiro.
 *
 * Incidente TEF 7: CRT legítimo ~67s com limite antigo de 30s → TIMEOUT local
 * seguido de RESULTADO_TARDIO CONFIRMED_SUCCESS.
 */
const { DESTAXA_GLOBAL_TIMEOUT_NAO_DOCUMENTADO, CONTRATO_TIMEOUT_DESTAXA } = require('./destaxa/destaxaConstantes');

const ENV_CHAVE = 'TEF_TIMEOUT_MS';

/** Limite operacional padrão: 120 segundos. */
const TIMEOUT_OPERACIONAL_PADRAO_MS = 120000;

/**
 * @param {NodeJS.ProcessEnv} [ambiente]
 * @returns {number}
 */
function resolverTimeoutOperacionalMs(ambiente = process.env) {
  const bruto = ambiente && ambiente[ENV_CHAVE];
  if (bruto == null || String(bruto).trim() === '') {
    return TIMEOUT_OPERACIONAL_PADRAO_MS;
  }
  const n = Number(bruto);
  if (!Number.isFinite(n) || n <= 0) {
    return TIMEOUT_OPERACIONAL_PADRAO_MS;
  }
  return Math.trunc(n);
}

/**
 * Margem para HTTP de finalização de venda quando o TEF já rodou (ou fallback).
 * Mantém o POST /api/vendas acima do timeout operacional.
 */
function resolverTimeoutHttpVendaMs(ambiente = process.env) {
  return resolverTimeoutOperacionalMs(ambiente) + 30000;
}

function inspecionarTimeoutOperacional(ambiente = process.env) {
  const ms = resolverTimeoutOperacionalMs(ambiente);
  return {
    env: ENV_CHAVE,
    raw: ambiente && ambiente[ENV_CHAVE] != null ? String(ambiente[ENV_CHAVE]) : null,
    operacionalMs: ms,
    httpVendaMs: resolverTimeoutHttpVendaMs(ambiente),
    padraoMs: TIMEOUT_OPERACIONAL_PADRAO_MS,
    providerGlobalTimeout: DESTAXA_GLOBAL_TIMEOUT_NAO_DOCUMENTADO,
    contratoProvider: CONTRATO_TIMEOUT_DESTAXA.globalTimeout,
    significado: 'Limite de espera do CDS; não cancela CRT nativo; resultado tardio permanece correlacionável'
  };
}

module.exports = {
  ENV_CHAVE,
  TIMEOUT_OPERACIONAL_PADRAO_MS,
  resolverTimeoutOperacionalMs,
  resolverTimeoutHttpVendaMs,
  inspecionarTimeoutOperacional
};
