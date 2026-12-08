-- CG-FISCAL-01 — Migration incremental (SQLite)
-- INSERT OR IGNORE: não apaga tabelas, não sobrescreve valores existentes.
-- Aplicável ao banco do cliente; rollback = DELETE das chaves novas se ainda vazias.

INSERT OR IGNORE INTO configuracoes (chave, valor, tipo, descricao)
VALUES ('fiscal_id_csc_homologacao', '', 'string', 'Identificador CSC homologação');

INSERT OR IGNORE INTO configuracoes (chave, valor, tipo, descricao)
VALUES ('fiscal_token_csc_homologacao', '', 'string', 'Token CSC homologação (AES-GCM)');

INSERT OR IGNORE INTO configuracoes (chave, valor, tipo, descricao)
VALUES ('fiscal_csc_meta_producao', '', 'json', 'Metadados CSC produção (status/auditoria)');

INSERT OR IGNORE INTO configuracoes (chave, valor, tipo, descricao)
VALUES ('fiscal_csc_meta_homologacao', '', 'json', 'Metadados CSC homologação (status/auditoria)');

-- Tokens legados em plaintext permanecem legíveis até a primeira Validação/Substituição,
-- que regrava com prefixo cscgcm1: (AES-256-GCM). Não há DELETE de histórico fiscal.
