'use strict';

const sqlite3 = require('sqlite3').verbose();
const db = new sqlite3.Database(
  'C:\\ProgramData\\MercantilFiscal\\dados\\mercadao.db',
  sqlite3.OPEN_READONLY
);

db.all(
  `SELECT name FROM sqlite_master
   WHERE type='table' AND (name LIKE '%item%' OR name LIKE '%venda%')
   ORDER BY name`,
  [],
  (e, rows) => {
    console.log('TABLES', (rows || []).map((r) => r.name));
    const next = async () => {
      for (const name of (rows || []).map((r) => r.name)) {
        if (!/item/i.test(name)) continue;
        await new Promise((resolve) => {
          db.all(`SELECT * FROM ${name} WHERE venda_id = 14 LIMIT 5`, [], (e2, r2) => {
            console.log(name, e2 ? e2.message : JSON.stringify(r2));
            resolve();
          });
        });
      }
      db.get(
        `SELECT id, codigo, total, status, status_pagamento, status_venda, forma_pagamento,
                valor_fiscal, valor_nao_fiscal, observacao, dados_pdv
         FROM vendas WHERE id=14`,
        [],
        (e3, r3) => {
          console.log('VENDA14', JSON.stringify(r3 || e3, null, 2));
          db.close();
        }
      );
    };
    next();
  }
);
