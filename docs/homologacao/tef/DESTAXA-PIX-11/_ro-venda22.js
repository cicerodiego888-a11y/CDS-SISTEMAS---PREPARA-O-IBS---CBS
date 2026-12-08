'use strict';
const sqlite3 = require('sqlite3').verbose();
const DB = process.env.CDS_DB_PATH || 'C:\\ProgramData\\MercantilFiscal\\dados\\mercadao.db';
const db = new sqlite3.Database(DB);
db.all(
  `SELECT id, codigo, status, status_pagamento, cancelada, tef_transacao_id, total
   FROM vendas WHERE id = 22`,
  (e, vendas) => {
    db.all(
      `SELECT id, venda_id, tipo, status, nsu, autorizacao, valor
       FROM tef_transacoes WHERE id = 10 OR venda_id = 22 ORDER BY id`,
      (e2, tefs) => {
        db.all(
          `SELECT id, venda_id, numero, serie, status, chave_acesso, protocolo
           FROM nfce_notas WHERE venda_id = 22 ORDER BY id`,
          (e3, nfce) => {
            console.log(JSON.stringify({
              db: DB,
              vendas,
              tefs,
              nfce,
              err: (e && e.message) || (e2 && e2.message) || (e3 && e3.message) || null
            }, null, 2));
            db.close();
          }
        );
      }
    );
  }
);
