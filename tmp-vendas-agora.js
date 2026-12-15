'use strict';
const sqlite3 = require('sqlite3').verbose();
const db = new sqlite3.Database(
  'C:\\ProgramData\\MercantilFiscal\\dados\\mercadao.db',
  sqlite3.OPEN_READONLY
);
db.all(
  `SELECT id, status, status_pagamento, cancelada, tef_transacao_id, total, criado_em, atualizado_em
   FROM vendas ORDER BY id DESC LIMIT 10`,
  (e, rows) => {
    console.log('VENDAS', JSON.stringify(rows || e, null, 2));
    db.all(
      `SELECT id, venda_id, tipo, status, nsu, valor, criado_em FROM tef_transacoes ORDER BY id DESC LIMIT 6`,
      (e2, rows2) => {
        console.log('TEF', JSON.stringify(rows2 || e2, null, 2));
        db.close();
      }
    );
  }
);
