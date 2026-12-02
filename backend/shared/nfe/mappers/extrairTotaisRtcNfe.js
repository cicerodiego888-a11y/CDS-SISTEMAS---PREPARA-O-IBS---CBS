'use strict';

/**
 * Extrai totais RTC (ISTot / IBSCBSTot / vNFTot) de infNFe.total.
 * Não recalcula. Não substitui ICMSTot.vNF.
 *
 * @module shared/nfe/mappers/extrairTotaisRtcNfe
 */

function texto(valor) {
  if (valor == null) return '';
  if (typeof valor === 'object' && valor._ != null) return String(valor._).trim();
  return String(valor).trim();
}

function numeroOuNull(valor) {
  if (valor == null || valor === '') return null;
  const bruto = typeof valor === 'object' && valor._ != null ? valor._ : valor;
  const n = Number(String(bruto).replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

function extrairIsTot(total = {}) {
  const isTot = total.ISTot;
  if (!isTot || typeof isTot !== 'object') return null;
  const vIs = numeroOuNull(isTot.vIS);
  if (vIs == null && !Object.keys(isTot).length) return null;
  return { v_is: vIs };
}

function extrairIbscbsTot(total = {}) {
  const tot = total.IBSCBSTot;
  if (!tot || typeof tot !== 'object') return null;

  const gIbs = tot.gIBS && typeof tot.gIBS === 'object' ? tot.gIBS : null;
  const gUf = gIbs && gIbs.gIBSUF && typeof gIbs.gIBSUF === 'object' ? gIbs.gIBSUF : {};
  const gMun = gIbs && gIbs.gIBSMun && typeof gIbs.gIBSMun === 'object' ? gIbs.gIBSMun : {};
  const gCbs = tot.gCBS && typeof tot.gCBS === 'object' ? tot.gCBS : null;

  return {
    v_bc_ibscbs: numeroOuNull(tot.vBCIBSCBS),
    v_ibs_uf: numeroOuNull(gUf.vIBSUF),
    v_dif_ibs_uf: numeroOuNull(gUf.vDif),
    v_dev_trib_ibs_uf: numeroOuNull(gUf.vDevTrib),
    v_ibs_mun: numeroOuNull(gMun.vIBSMun),
    v_dif_ibs_mun: numeroOuNull(gMun.vDif),
    v_dev_trib_ibs_mun: numeroOuNull(gMun.vDevTrib),
    v_ibs: gIbs ? numeroOuNull(gIbs.vIBS) : null,
    v_cred_pres_ibs: gIbs ? numeroOuNull(gIbs.vCredPres) : null,
    v_cred_pres_cond_sus_ibs: gIbs ? numeroOuNull(gIbs.vCredPresCondSus) : null,
    v_cbs: gCbs ? numeroOuNull(gCbs.vCBS) : null,
    v_dif_cbs: gCbs ? numeroOuNull(gCbs.vDif) : null,
    v_dev_trib_cbs: gCbs ? numeroOuNull(gCbs.vDevTrib) : null,
    v_cred_pres_cbs: gCbs ? numeroOuNull(gCbs.vCredPres) : null,
    v_cred_pres_cond_sus_cbs: gCbs ? numeroOuNull(gCbs.vCredPresCondSus) : null
  };
}

/**
 * @param {Object} totalNode — infNFe.total (xml2js)
 * @returns {{ is_tot: object|null, ibscbs_tot: object|null, v_nf_tot: number|null }|null}
 */
function extrairTotaisRtcNfe(totalNode = {}) {
  if (!totalNode || typeof totalNode !== 'object') return null;

  const isTot = extrairIsTot(totalNode);
  const ibscbsTot = extrairIbscbsTot(totalNode);
  // vNFTot é campo irmão de ICMSTot — distinto de ICMSTot.vNF
  const vNfTot = numeroOuNull(totalNode.vNFTot);

  if (!isTot && !ibscbsTot && vNfTot == null) return null;

  return {
    is_tot: isTot,
    ibscbs_tot: ibscbsTot,
    v_nf_tot: vNfTot
  };
}

module.exports = {
  extrairTotaisRtcNfe,
  extrairIsTot,
  extrairIbscbsTot,
  texto,
  numeroOuNull
};
