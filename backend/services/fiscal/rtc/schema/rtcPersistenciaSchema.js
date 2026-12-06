'use strict';

/**
 * RTC-02 — DDL isolado da persistência RTC.
 * Aplicar apenas em banco temporário de teste ou sprint dedicada de schema.
 * NÃO invocar no bootstrap do banco oficial nesta sprint.
 */

const TABELAS_RTC = Object.freeze(['rtc_documentos', 'rtc_itens']);

const DDL_RTC_DOCUMENTOS = `
CREATE TABLE IF NOT EXISTS rtc_documentos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  documento_tipo TEXT NOT NULL,
  documento_ref_id INTEGER NOT NULL,
  venda_id INTEGER,
  idempotency_key TEXT NOT NULL UNIQUE,
  parametros_versao TEXT NOT NULL,
  versao_modulo TEXT NOT NULL,
  modalidade TEXT NOT NULL DEFAULT 'ad_valorem',
  base_calculo_total_centavos INTEGER NOT NULL,
  ibs_uf_total_centavos INTEGER NOT NULL,
  ibs_municipio_total_centavos INTEGER NOT NULL,
  ibs_total_centavos INTEGER NOT NULL,
  cbs_total_centavos INTEGER NOT NULL,
  is_aplicavel INTEGER NOT NULL DEFAULT 0,
  is_total_centavos INTEGER,
  total_rtc_centavos INTEGER NOT NULL,
  natureza TEXT NOT NULL DEFAULT 'CALCULADO',
  criado_em DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  atualizado_em DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (documento_tipo, documento_ref_id)
)`;

const DDL_RTC_ITENS = `
CREATE TABLE IF NOT EXISTS rtc_itens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rtc_documento_id INTEGER NOT NULL,
  item_ref_id INTEGER,
  item_ordem INTEGER NOT NULL DEFAULT 0,
  cst_ibs_cbs TEXT NOT NULL,
  c_class_trib TEXT NOT NULL,
  base_calculo_informada_centavos INTEGER NOT NULL,
  reducao_base_escala4 INTEGER,
  base_calculo_utilizada_centavos INTEGER NOT NULL,
  aliquota_ibs_uf_escala4 INTEGER NOT NULL,
  aliquota_ibs_mun_escala4 INTEGER NOT NULL,
  aliquota_cbs_escala4 INTEGER NOT NULL,
  ibs_uf_centavos INTEGER NOT NULL,
  ibs_municipio_centavos INTEGER NOT NULL,
  ibs_total_centavos INTEGER NOT NULL,
  cbs_centavos INTEGER NOT NULL,
  is_aplicavel INTEGER NOT NULL DEFAULT 0,
  is_cst TEXT,
  is_c_class_trib TEXT,
  is_base_informada_centavos INTEGER,
  is_reducao_base_escala4 INTEGER,
  is_base_utilizada_centavos INTEGER,
  is_aliquota_escala4 INTEGER,
  is_valor_centavos INTEGER,
  parametros_versao TEXT NOT NULL,
  versao_modulo TEXT NOT NULL,
  natureza TEXT NOT NULL DEFAULT 'CALCULADO',
  criado_em DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (rtc_documento_id) REFERENCES rtc_documentos(id) ON DELETE CASCADE
)`;

const DDL_INDICES = [
  `CREATE INDEX IF NOT EXISTS idx_rtc_documentos_venda ON rtc_documentos(venda_id)`,
  `CREATE INDEX IF NOT EXISTS idx_rtc_documentos_parametros ON rtc_documentos(parametros_versao, versao_modulo)`,
  `CREATE INDEX IF NOT EXISTS idx_rtc_itens_documento ON rtc_itens(rtc_documento_id)`,
  `CREATE INDEX IF NOT EXISTS idx_rtc_itens_item_ref ON rtc_itens(item_ref_id)`
];

/**
 * Aplica o schema RTC em um handle de banco (DatabaseSync / sqlite3 compatível com .exec).
 * Não toca tabelas existentes de venda, NF-e, NFC-e ou pagamento.
 */
function aplicarSchemaRtc(db) {
  if (!db || typeof db.exec !== 'function') {
    throw new Error('aplicarSchemaRtc exige um banco com método exec().');
  }
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(DDL_RTC_DOCUMENTOS);
  db.exec(DDL_RTC_ITENS);
  DDL_INDICES.forEach((sql) => db.exec(sql));
  return { tabelas: TABELAS_RTC.slice() };
}

module.exports = {
  TABELAS_RTC,
  DDL_RTC_DOCUMENTOS,
  DDL_RTC_ITENS,
  DDL_INDICES,
  aplicarSchemaRtc
};
