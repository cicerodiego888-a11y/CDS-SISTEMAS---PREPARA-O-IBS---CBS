'use strict';
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync('C:/ProgramData/MercantilFiscal/dados/mercadao.db', { readOnly: true });
const cols = db.prepare('PRAGMA table_info(vendas)').all();
console.log('COLS', cols.map((c) => c.name).join(','));
const rows = db.prepare(
  'SELECT id, status, status_pagamento, total, tef_transacao_id FROM vendas ORDER BY id DESC LIMIT 6'
).all();
console.log('VENDAS', JSON.stringify(rows, null, 2));
db.close();
