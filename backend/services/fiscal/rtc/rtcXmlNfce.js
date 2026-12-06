'use strict';

/**
 * RTC-05C — controle de ativação e serialização XML RTC para NFC-e (mod 65).
 *
 * Reutiliza o mapeamento XSD já aprovado em RTC-05B (mesmos grupos IS/IBSCBS/totais),
 * com flag independente e desligada por padrão.
 * Não recalcula tributos. Não altera a integração NF-e de venda.
 */

const {
  resultadoRtcItemValido,
  montarXmlIsItem,
  montarXmlIbscbsItem,
  montarXmlImpostoRtcItem,
  montarXmlTotaisRtcNfe,
  agregarResultadosRtc
} = require('./rtcXmlNfeVenda');

/** Ativação padrão da emissão XML RTC na NFC-e. Sempre false. */
const RTC_XML_NFCE_HABILITADO_PADRAO = false;

function resolverRtcXmlNfceHabilitado(rtcOpcoes = {}) {
  if (rtcOpcoes == null || typeof rtcOpcoes !== 'object' || Array.isArray(rtcOpcoes)) {
    return RTC_XML_NFCE_HABILITADO_PADRAO;
  }
  if (rtcOpcoes.habilitado === true) return true;
  if (rtcOpcoes.habilitado === false) return false;
  return RTC_XML_NFCE_HABILITADO_PADRAO;
}

/** Alias semântico NFC-e: totais após ICMSTot, sem alterar vNF legado. */
function montarXmlTotaisRtcNfce(resultadosRtcItens, vNFLegado) {
  return montarXmlTotaisRtcNfe(resultadosRtcItens, vNFLegado);
}

module.exports = {
  RTC_XML_NFCE_HABILITADO_PADRAO,
  resolverRtcXmlNfceHabilitado,
  resultadoRtcItemValido,
  montarXmlIsItem,
  montarXmlIbscbsItem,
  montarXmlImpostoRtcItem,
  montarXmlTotaisRtcNfce,
  agregarResultadosRtc
};
