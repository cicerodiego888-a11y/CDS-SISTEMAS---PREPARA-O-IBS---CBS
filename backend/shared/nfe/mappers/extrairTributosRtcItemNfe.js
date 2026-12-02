'use strict';

/**
 * Extrai grupos RTC (IS / IBSCBS) do nó imposto da NF-e (xml2js).
 * Separado de extrairTributosItemNfe (ICMS/PIS/COFINS/IPI).
 * Não recalcula: apenas preserva valores presentes no XML.
 *
 * @module shared/nfe/mappers/extrairTributosRtcItemNfe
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

function extrairIs(imposto = {}) {
  const is = imposto.IS;
  if (!is || typeof is !== 'object') return null;

  const cstIs = texto(is.CSTIS);
  const cClassTribIs = texto(is.cClassTribIS);
  if (!cstIs && !cClassTribIs) return null;

  const out = {
    cst_is: cstIs || null,
    c_class_trib_is: cClassTribIs || null,
    v_bc_is: numeroOuNull(is.vBCIS),
    p_is: numeroOuNull(is.pIS),
    p_is_espec: numeroOuNull(is.pISEspec),
    u_trib: texto(is.uTrib) || null,
    q_trib: numeroOuNull(is.qTrib),
    v_is: numeroOuNull(is.vIS)
  };
  return out;
}

function extrairGIBSCBS(g) {
  if (!g || typeof g !== 'object') return null;
  const gUf = g.gIBSUF && typeof g.gIBSUF === 'object' ? g.gIBSUF : {};
  const gMun = g.gIBSMun && typeof g.gIBSMun === 'object' ? g.gIBSMun : {};
  const gCbs = g.gCBS && typeof g.gCBS === 'object' ? g.gCBS : {};

  return {
    v_bc: numeroOuNull(g.vBC),
    p_ibs_uf: numeroOuNull(gUf.pIBSUF),
    v_ibs_uf: numeroOuNull(gUf.vIBSUF),
    p_ibs_mun: numeroOuNull(gMun.pIBSMun),
    v_ibs_mun: numeroOuNull(gMun.vIBSMun),
    v_ibs: numeroOuNull(g.vIBS),
    p_cbs: numeroOuNull(gCbs.pCBS),
    v_cbs: numeroOuNull(gCbs.vCBS)
  };
}

function extrairIbscbs(imposto = {}) {
  const bloco = imposto.IBSCBS;
  if (!bloco || typeof bloco !== 'object') return null;

  // CST do IBS/CBS — NÃO confundir com CST de ICMS (campo item.cst).
  const cstIbsCbs = texto(bloco.CST);
  const cClassTrib = texto(bloco.cClassTrib);
  if (!cstIbsCbs && !cClassTrib) return null;

  const out = {
    cst_ibs_cbs: cstIbsCbs || null,
    c_class_trib: cClassTrib || null,
    ind_doacao: texto(bloco.indDoacao) || null,
    g_ibscbs: extrairGIBSCBS(bloco.gIBSCBS),
    tem_g_ibscbs_mono: !!(bloco.gIBSCBSMono && typeof bloco.gIBSCBSMono === 'object'),
    tem_g_transf_cred: !!(bloco.gTransfCred && typeof bloco.gTransfCred === 'object'),
    tem_g_ajuste_compet: !!(bloco.gAjusteCompet && typeof bloco.gAjusteCompet === 'object'),
    tem_g_estorno_cred: !!(bloco.gEstornoCred && typeof bloco.gEstornoCred === 'object'),
    tem_g_cred_pres_oper: !!(bloco.gCredPresOper && typeof bloco.gCredPresOper === 'object'),
    tem_g_cred_pres_ibs_zfm: !!(bloco.gCredPresIBSZFM && typeof bloco.gCredPresIBSZFM === 'object')
  };
  return out;
}

/**
 * @param {Object} imposto — nó imposto (xml2js)
 * @returns {{ is: object|null, ibscbs: object|null }|null}
 */
function extrairTributosRtcItemNfe(imposto = {}) {
  const is = extrairIs(imposto);
  const ibscbs = extrairIbscbs(imposto);
  if (!is && !ibscbs) return null;
  return { is, ibscbs };
}

module.exports = {
  extrairTributosRtcItemNfe,
  extrairIs,
  extrairIbscbs
};
