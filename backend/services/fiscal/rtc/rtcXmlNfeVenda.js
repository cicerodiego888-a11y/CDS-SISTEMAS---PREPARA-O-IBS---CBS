'use strict';

/**
 * RTC-05B — controle de ativação e serialização XML RTC para NF-e de venda (mod 55).
 *
 * Não recalcula tributos. Apenas mapeia a saída explícita de calcularTributosRtc
 * para tags já declaradas no XSD local (DFeTiposBasicos / leiauteNFe 4.00).
 * Padrão: desligado.
 */

const { formatNumber } = require('../utils');
const { round2 } = require('../modeloTotais');

/** Ativação padrão da emissão XML RTC na NF-e de venda. Sempre false. */
const RTC_XML_NFE_VENDA_HABILITADO_PADRAO = false;

/**
 * Campos exigidos por TIBSCBSMonoTot (gIBS/gCBS) sem correspondente no cálculo RTC-01
 * (diferimento, devolução de tributo, crédito presumido). Quando o totalizador é emitido
 * com valores calculados de IBS/CBS, o XSD exige esses elementos; usamos 0.00 estrutural,
 * no mesmo espírito dos PIS/COFINS zerados já emitidos pelo builder legado — não são
 * alíquotas nem regras fiscais inventadas.
 */
const ZERO_RTC_NAO_CALCULADO = '0.00';

function resolverRtcXmlNfeVendaHabilitado(rtcOpcoes = {}) {
  if (rtcOpcoes == null || typeof rtcOpcoes !== 'object' || Array.isArray(rtcOpcoes)) {
    return RTC_XML_NFE_VENDA_HABILITADO_PADRAO;
  }
  if (rtcOpcoes.habilitado === true) return true;
  if (rtcOpcoes.habilitado === false) return false;
  return RTC_XML_NFE_VENDA_HABILITADO_PADRAO;
}

function ehNumeroFinito(valor) {
  return typeof valor === 'number' && Number.isFinite(valor);
}

function resultadoRtcItemValido(resultado) {
  if (resultado == null || typeof resultado !== 'object' || Array.isArray(resultado)) {
    return false;
  }
  if (typeof resultado.cstIbsCbs !== 'string' || !/^\d{3}$/.test(resultado.cstIbsCbs)) {
    return false;
  }
  if (typeof resultado.cClassTrib !== 'string' || !/^\d{6}$/.test(resultado.cClassTrib)) {
    return false;
  }
  return (
    ehNumeroFinito(resultado.baseCalculoUtilizada) &&
    ehNumeroFinito(resultado.aliquotaIbsUf) &&
    ehNumeroFinito(resultado.aliquotaIbsMun) &&
    ehNumeroFinito(resultado.aliquotaCbs) &&
    ehNumeroFinito(resultado.ibsUf) &&
    ehNumeroFinito(resultado.ibsMunicipio) &&
    ehNumeroFinito(resultado.ibsTotal) &&
    ehNumeroFinito(resultado.cbs)
  );
}

/**
 * Monta <IS> a partir da saída RTC quando o bloco is estiver aplicável.
 * Retorna string vazia se IS não aplicável ou dados incompletos.
 */
function montarXmlIsItem(resultadoRtc) {
  if (!resultadoRtcItemValido(resultadoRtc)) return '';
  const bloco = resultadoRtc.is;
  if (!bloco || bloco.aplicavel !== true) return '';
  if (typeof bloco.cstIs !== 'string' || !/^\d{3}$/.test(bloco.cstIs)) return '';
  if (typeof bloco.cClassTribIs !== 'string' || !/^\d{6}$/.test(bloco.cClassTribIs)) return '';
  if (!ehNumeroFinito(bloco.baseCalculoUtilizada) || !ehNumeroFinito(bloco.aliquota) || !ehNumeroFinito(bloco.valor)) {
    return '';
  }

  return `
        <IS>
          <CSTIS>${bloco.cstIs}</CSTIS>
          <cClassTribIS>${bloco.cClassTribIs}</cClassTribIS>
          <vBCIS>${formatNumber(bloco.baseCalculoUtilizada, 2)}</vBCIS>
          <pIS>${formatNumber(bloco.aliquota, 4)}</pIS>
          <vIS>${formatNumber(bloco.valor, 2)}</vIS>
        </IS>`;
}

/**
 * Monta <IBSCBS> (TTribNFe + gIBSCBS/TCIBS) a partir da saída de calcularTributosRtc.
 */
function montarXmlIbscbsItem(resultadoRtc) {
  if (!resultadoRtcItemValido(resultadoRtc)) return '';

  return `
        <IBSCBS>
          <CST>${resultadoRtc.cstIbsCbs}</CST>
          <cClassTrib>${resultadoRtc.cClassTrib}</cClassTrib>
          <gIBSCBS>
            <vBC>${formatNumber(resultadoRtc.baseCalculoUtilizada, 2)}</vBC>
            <gIBSUF>
              <pIBSUF>${formatNumber(resultadoRtc.aliquotaIbsUf, 4)}</pIBSUF>
              <vIBSUF>${formatNumber(resultadoRtc.ibsUf, 2)}</vIBSUF>
            </gIBSUF>
            <gIBSMun>
              <pIBSMun>${formatNumber(resultadoRtc.aliquotaIbsMun, 4)}</pIBSMun>
              <vIBSMun>${formatNumber(resultadoRtc.ibsMunicipio, 2)}</vIBSMun>
            </gIBSMun>
            <vIBS>${formatNumber(resultadoRtc.ibsTotal, 2)}</vIBS>
            <gCBS>
              <pCBS>${formatNumber(resultadoRtc.aliquotaCbs, 4)}</pCBS>
              <vCBS>${formatNumber(resultadoRtc.cbs, 2)}</vCBS>
            </gCBS>
          </gIBSCBS>
        </IBSCBS>`;
}

/**
 * Fragmento opcional após COFINS e antes de </imposto>, na ordem XSD: IS → IBSCBS.
 */
function montarXmlImpostoRtcItem(resultadoRtc) {
  if (!resultadoRtcItemValido(resultadoRtc)) return '';
  return `${montarXmlIsItem(resultadoRtc)}${montarXmlIbscbsItem(resultadoRtc)}`;
}

function agregarResultadosRtc(resultados = []) {
  const lista = (Array.isArray(resultados) ? resultados : []).filter(resultadoRtcItemValido);
  let vBCIBSCBS = 0;
  let vIBSUF = 0;
  let vIBSMun = 0;
  let vIBS = 0;
  let vCBS = 0;
  let vIS = 0;

  for (const item of lista) {
    vBCIBSCBS = round2(vBCIBSCBS + item.baseCalculoUtilizada);
    vIBSUF = round2(vIBSUF + item.ibsUf);
    vIBSMun = round2(vIBSMun + item.ibsMunicipio);
    vIBS = round2(vIBS + item.ibsTotal);
    vCBS = round2(vCBS + item.cbs);
    if (item.is && item.is.aplicavel === true && ehNumeroFinito(item.is.valor)) {
      vIS = round2(vIS + item.is.valor);
    }
  }

  return { lista, vBCIBSCBS, vIBSUF, vIBSMun, vIBS, vCBS, vIS };
}

/**
 * Monta grupos de total RTC após </ICMSTot>, sem alterar ICMSTot/vNF.
 * Ordem XSD em <total>: ICMSTot → … → ISTot → IBSCBSTot → vNFTot.
 */
function montarXmlTotaisRtcNfe(resultadosRtcItens, vNFLegado) {
  const agg = agregarResultadosRtc(resultadosRtcItens);
  if (!agg.lista.length) return '';

  const partes = [];

  if (agg.vIS > 0 || agg.lista.some((r) => r.is && r.is.aplicavel === true)) {
    partes.push(`
      <ISTot>
        <vIS>${formatNumber(agg.vIS, 2)}</vIS>
      </ISTot>`);
  }

  partes.push(`
      <IBSCBSTot>
        <vBCIBSCBS>${formatNumber(agg.vBCIBSCBS, 2)}</vBCIBSCBS>
        <gIBS>
          <gIBSUF>
            <vDif>${ZERO_RTC_NAO_CALCULADO}</vDif>
            <vDevTrib>${ZERO_RTC_NAO_CALCULADO}</vDevTrib>
            <vIBSUF>${formatNumber(agg.vIBSUF, 2)}</vIBSUF>
          </gIBSUF>
          <gIBSMun>
            <vDif>${ZERO_RTC_NAO_CALCULADO}</vDif>
            <vDevTrib>${ZERO_RTC_NAO_CALCULADO}</vDevTrib>
            <vIBSMun>${formatNumber(agg.vIBSMun, 2)}</vIBSMun>
          </gIBSMun>
          <vIBS>${formatNumber(agg.vIBS, 2)}</vIBS>
          <vCredPres>${ZERO_RTC_NAO_CALCULADO}</vCredPres>
          <vCredPresCondSus>${ZERO_RTC_NAO_CALCULADO}</vCredPresCondSus>
        </gIBS>
        <gCBS>
          <vDif>${ZERO_RTC_NAO_CALCULADO}</vDif>
          <vDevTrib>${ZERO_RTC_NAO_CALCULADO}</vDevTrib>
          <vCBS>${formatNumber(agg.vCBS, 2)}</vCBS>
          <vCredPres>${ZERO_RTC_NAO_CALCULADO}</vCredPres>
          <vCredPresCondSus>${ZERO_RTC_NAO_CALCULADO}</vCredPresCondSus>
        </gCBS>
      </IBSCBSTot>`);

  const vNFTot = round2(Number(vNFLegado || 0) + agg.vIBS + agg.vCBS + agg.vIS);
  partes.push(`
      <vNFTot>${formatNumber(vNFTot, 2)}</vNFTot>`);

  return partes.join('');
}

module.exports = {
  RTC_XML_NFE_VENDA_HABILITADO_PADRAO,
  ZERO_RTC_NAO_CALCULADO,
  resolverRtcXmlNfeVendaHabilitado,
  resultadoRtcItemValido,
  montarXmlIsItem,
  montarXmlIbscbsItem,
  montarXmlImpostoRtcItem,
  montarXmlTotaisRtcNfe,
  agregarResultadosRtc
};
