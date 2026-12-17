'use strict';

/**
 * Dia de homologação Destaxa: libera CRT/PIX/EST no PDV sem sessão/slot TEF-28
 * e sem ligar o gate global DESTAXA_REAL_TRANSACTION_ENABLED.
 *
 * Ligado no boot Electron. Desliga só com DESTAXA_HOMOLOGACAO_DIA=0.
 * Credencial admin de estorno/cancelamento permanece obrigatória (Teste 08).
 */

const HOMOLOGACAO_DIA_ENV = 'DESTAXA_HOMOLOGACAO_DIA';
const { OPERACOES } = require('./destaxaConstantes');
const { normalizarTipoTef } = require('../tefFluxoPagamento');

function homologacaoDiaHabilitada(ambiente = process.env) {
  const raw = ambiente && ambiente[HOMOLOGACAO_DIA_ENV] != null
    ? String(ambiente[HOMOLOGACAO_DIA_ENV]).trim().toLowerCase()
    : '';
  if (raw === '0' || raw === 'false' || raw === 'off' || raw === 'no') return false;
  if (raw === '1' || raw === 'true' || raw === 'on' || raw === 'yes') return true;
  return false;
}

function mintPermitHomologacaoDia({
  valorCentavos,
  tipoPdv,
  operacao,
  vendaId,
  tefTransacaoId
} = {}) {
  const tipo = normalizarTipoTef(tipoPdv) || String(tipoPdv || 'cartao_debito').trim() || 'cartao_debito';
  const op = String(operacao || OPERACOES.CRT).trim().toUpperCase() || OPERACOES.CRT;
  return {
    exceptional: true,
    oneShot: true,
    homologacaoDia: true,
    operacao: op,
    valorCentavos: Number(valorCentavos) || 0,
    tipoPermitido: [tipo],
    vendaId: vendaId != null ? Number(vendaId) : null,
    tefTransacaoId: tefTransacaoId != null ? Number(tefTransacaoId) : null,
    purpose: 'HOMOLOGACAO_DIA_DESTAXA'
  };
}

module.exports = {
  HOMOLOGACAO_DIA_ENV,
  homologacaoDiaHabilitada,
  mintPermitHomologacaoDia
};
