'use strict';
const sqlite3 = require('sqlite3');
const db = new sqlite3.Database(
  'C:/ProgramData/MercantilFiscal/dados/mercadao.db',
  sqlite3.OPEN_READONLY
);
db.all(
  `SELECT id, venda_id, status, numero, serie, cstat, protocolo, chave_acesso
   FROM nfce_notas WHERE venda_id = 151 ORDER BY id DESC`,
  (err, rows) => {
    console.log(JSON.stringify({ err: err && err.message, rows }, null, 2));
    db.close();
  }
);
