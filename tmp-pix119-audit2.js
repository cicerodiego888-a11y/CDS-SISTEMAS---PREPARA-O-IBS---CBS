'use strict';
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync('C:/ProgramData/MercantilFiscal/dados/mercadao.db', { readOnly: true });
const rows = db.prepare(`
  SELECT id, acao, modulo, referencia_tipo, referencia_id, detalhes, criado_em
  FROM auditoria
  WHERE criado_em >= '2026-12-16 11:55:00'
  ORDER BY id
`).all();
console.log(JSON.stringify(rows, null, 2));
db.close();
