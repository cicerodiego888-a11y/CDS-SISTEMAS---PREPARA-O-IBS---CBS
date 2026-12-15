'use strict';
const sqlite3 = require('sqlite3').verbose();
const db = new sqlite3.Database(
  'C:\\ProgramData\\MercantilFiscal\\dados\\mercadao.db',
  sqlite3.OPEN_READONLY
);
db.serialize(() => {
  db.get(
    `SELECT id, status, status_pagamento, cancelada, tef_transacao_id, total,
            valor_fiscal, valor_nao_fiscal, fluxo_venda, atualizado_em
     FROM vendas WHERE id = 138`,
    (e, row) => console.log('V138', JSON.stringify(row || e, null, 2))
  );
  db.all(
    `SELECT id, venda_id, tipo, status, nsu, valor, criado_em
     FROM tef_transacoes WHERE venda_id IN (137,138) ORDER BY id`,
    (e, rows) => console.log('TEF', JSON.stringify(rows || e, null, 2))
  );
  db.all(
    `SELECT id, status, status_pagamento, total, atualizado_em
     FROM vendas ORDER BY id DESC LIMIT 5`,
    (e, rows) => {
      console.log('ULTIMAS', JSON.stringify(rows || e, null, 2));
      db.close();
    }
  );
});
