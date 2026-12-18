'use strict';

/**
 * DESTAXA-CPF-02 — Contrato operacional CPF PinPad (Novo Fluxo RTF/DOCX §6).
 * Coleta administrativa — NÃO é pagamento, NÃO gera NSU financeiro, NÃO usa CPFC+.
 */

const CONTRATO_CPF_DESTAXA = Object.freeze({
  operacao: 'CPF',
  fluxo: 'novo_fluxo_secao_6',
  parametroObrigatorio: 'coleta_pinpad_formato',
  valorParametro: '1',
  campoRetorno: 'informacao',
  digitosEsperados: 11,
  finalizacaoSucesso: 0,
  geraNsuFinanceiro: false,
  geraPagamento: false,
  usaCpfcPlus: false,
  financeiro: false
});

const ESTADOS_CPF = Object.freeze({
  NAO_SOLICITADO: 'CPF_NAO_SOLICITADO',
  AGUARDANDO_DIGITACAO: 'CPF_AGUARDANDO_DIGITACAO',
  COLETADO: 'CPF_COLETADO',
  CANCELADO: 'CPF_CANCELADO',
  TIMEOUT: 'CPF_TIMEOUT',
  INVALIDO: 'CPF_INVALIDO',
  VAZIO: 'CPF_VAZIO',
  ERRO_COMUNICACAO: 'CPF_ERRO_COMUNICACAO',
  DESCONHECIDO: 'CPF_DESCONHECIDO'
});

/** Códigos gerais Destaxa (docs/09) — sem sequência de finalização inventada. */
const CODIGOS_CANCELAMENTO_CPF = Object.freeze(['03', '04', '09']);
const CODIGO_TIMEOUT_CPF = '08';
const CODIGOS_COMUNICACAO_CPF = Object.freeze(['F1', 'F0', 'F2', 'FE', '06', '07']);

function montarEntradaCpfNovoFluxo() {
  return {
    coleta_pinpad_formato: CONTRATO_CPF_DESTAXA.valorParametro
  };
}

function extrairDigitosCpf(valor) {
  return String(valor == null ? '' : valor).replace(/\D/g, '');
}

/**
 * Valida retorno oficial: 11 dígitos numéricos (sem pontuação).
 * Não aplica dígito verificador fiscal nesta sprint (contrato DLL = 11 dígitos).
 */
function validarCpfInformacaoDll(valor) {
  const digitos = extrairDigitosCpf(valor);
  if (!digitos) {
    return { ok: false, codigo: 'CPF_VAZIO', digitos: '', mensagem: 'Retorno informacao vazio.' };
  }
  if (digitos.length !== CONTRATO_CPF_DESTAXA.digitosEsperados) {
    return {
      ok: false,
      codigo: 'CPF_INVALIDO',
      digitos,
      mensagem: `CPF deve ter ${CONTRATO_CPF_DESTAXA.digitosEsperados} dígitos; recebido ${digitos.length}.`
    };
  }
  if (!/^\d{11}$/.test(digitos)) {
    return { ok: false, codigo: 'CPF_INVALIDO', digitos, mensagem: 'CPF contém caracteres não numéricos.' };
  }
  return { ok: true, codigo: null, digitos, mensagem: null };
}

function classificarCodigoCpf(codigo) {
  const c = String(codigo || '').trim().toUpperCase();
  if (c === '99') return { classe: 'AGUARDANDO', estado: ESTADOS_CPF.AGUARDANDO_DIGITACAO };
  if (c === '00') return { classe: 'OK', estado: ESTADOS_CPF.COLETADO };
  if (CODIGOS_CANCELAMENTO_CPF.includes(c)) {
    return { classe: 'CANCELADO', estado: ESTADOS_CPF.CANCELADO };
  }
  if (c === CODIGO_TIMEOUT_CPF) {
    return { classe: 'TIMEOUT', estado: ESTADOS_CPF.TIMEOUT };
  }
  if (CODIGOS_COMUNICACAO_CPF.includes(c)) {
    return { classe: 'COMUNICACAO', estado: ESTADOS_CPF.ERRO_COMUNICACAO };
  }
  return { classe: 'OUTRO', estado: ESTADOS_CPF.DESCONHECIDO };
}

module.exports = {
  CONTRATO_CPF_DESTAXA,
  ESTADOS_CPF,
  CODIGOS_CANCELAMENTO_CPF,
  CODIGO_TIMEOUT_CPF,
  CODIGOS_COMUNICACAO_CPF,
  montarEntradaCpfNovoFluxo,
  extrairDigitosCpf,
  validarCpfInformacaoDll,
  classificarCodigoCpf
};
