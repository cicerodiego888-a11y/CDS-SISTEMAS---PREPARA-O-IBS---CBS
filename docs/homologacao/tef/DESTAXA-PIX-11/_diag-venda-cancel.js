'use strict';
const sqlite3 = require('sqlite3').verbose();
const DB = process.env.CDS_DB_PATH || 'C:\\ProgramData\\MercantilFiscal\\dados\\mercadao.db';
const db = new sqlite3.Database(DB);
db.all(
  `SELECT id, codigo, status, status_pagamento, cancelada, tef_transacao_id, total
   FROM vendas WHERE id IN (8,22) OR codigo = 'VND-PIXLOOP-20261208163135'
   ORDER BY id`,
  (e, vendas) => {
    db.all(
      `SELECT id, venda_id, tipo, status, nsu, autorizacao FROM tef_transacoes WHERE id IN (8,10) OR venda_id IN (8,22) ORDER BY id`,
      (e2, tefs) => {
        console.log(JSON.stringify({ vendas, tefs, err: e && e.message }, null, 2));
        db.close();
      }
    );
  }
);
