-- RTC-02 — Migration PROPOSTA (NÃO aplicar ao banco oficial nesta sprint)
-- Objetivo: persistência estruturada dos valores RTC calculados por item e por documento.
-- NÃO altera vendas, vendas_itens, nfce_notas, nfe_notas, pagamentos nem builders fiscais.
-- NÃO registra recolhimento, segregação, Split Payment ou transmissão SEFAZ.
-- Valores monetários em INTEGER (centavos). Alíquotas/redução em INTEGER escala 4.
-- Fonte do cálculo permanece externa (RTC-01). Esta camada só grava/consulta o resultado.

-- Totais RTC por documento (vínculo lógico a venda/NF-e/NFC-e; sem FK rígida nesta sprint).
CREATE TABLE IF NOT EXISTS rtc_documentos (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  documento_tipo TEXT NOT NULL,              -- VENDA | NFCE | NFE | OUTRO
  documento_ref_id INTEGER NOT NULL,        -- id lógico do documento correspondente
  venda_id INTEGER,                         -- correlação opcional com vendas.id
  idempotency_key TEXT NOT NULL UNIQUE,     -- repetição segura sem sobrescrita
  parametros_versao TEXT NOT NULL,          -- conjunto exato de parâmetros usado
  versao_modulo TEXT NOT NULL,              -- ex.: RTC-01
  modalidade TEXT NOT NULL DEFAULT 'ad_valorem',
  base_calculo_total_centavos INTEGER NOT NULL,
  ibs_uf_total_centavos INTEGER NOT NULL,
  ibs_municipio_total_centavos INTEGER NOT NULL,
  ibs_total_centavos INTEGER NOT NULL,
  cbs_total_centavos INTEGER NOT NULL,
  is_aplicavel INTEGER NOT NULL DEFAULT 0,  -- 0/1; IS pode ser não aplicável
  is_total_centavos INTEGER,                -- NULL quando IS não aplicável no documento
  total_rtc_centavos INTEGER NOT NULL,
  natureza TEXT NOT NULL DEFAULT 'CALCULADO', -- CALCULADO ≠ RECOLHIDO
  criado_em DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  atualizado_em DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (documento_tipo, documento_ref_id)
);

CREATE INDEX IF NOT EXISTS idx_rtc_documentos_venda
  ON rtc_documentos(venda_id);

CREATE INDEX IF NOT EXISTS idx_rtc_documentos_parametros
  ON rtc_documentos(parametros_versao, versao_modulo);

-- Valores RTC por item, vinculados ao documento RTC.
CREATE TABLE IF NOT EXISTS rtc_itens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rtc_documento_id INTEGER NOT NULL,
  item_ref_id INTEGER,                      -- id lógico de vendas_itens (ou equivalente)
  item_ordem INTEGER NOT NULL DEFAULT 0,
  cst_ibs_cbs TEXT NOT NULL,
  c_class_trib TEXT NOT NULL,
  base_calculo_informada_centavos INTEGER NOT NULL,
  reducao_base_escala4 INTEGER,             -- NULL se redução omitida; senão ×10000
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
  is_valor_centavos INTEGER,                -- NULL se IS não aplicável
  parametros_versao TEXT NOT NULL,
  versao_modulo TEXT NOT NULL,
  natureza TEXT NOT NULL DEFAULT 'CALCULADO',
  criado_em DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (rtc_documento_id) REFERENCES rtc_documentos(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_rtc_itens_documento
  ON rtc_itens(rtc_documento_id);

CREATE INDEX IF NOT EXISTS idx_rtc_itens_item_ref
  ON rtc_itens(item_ref_id);

-- NOTAS DE APLICAÇÃO FUTURA:
-- 1) Aplicar somente em sprint dedicada de schema, após auditoria do Tech Lead.
-- 2) NÃO executar este script no banco oficial nesta sprint (RTC-02).
-- 3) NÃO sobrescrever registros: idempotency_key + UNIQUE(documento_tipo, documento_ref_id).
-- 4) Consultas devem devolver valores persistidos sem recalcular (RTC-01).
-- 5) natureza='CALCULADO' distingue de recolhimento/pagamento (fora de escopo).
-- 6) Integração com XML/PDV/emissão = RTC-03+ (não iniciada).
