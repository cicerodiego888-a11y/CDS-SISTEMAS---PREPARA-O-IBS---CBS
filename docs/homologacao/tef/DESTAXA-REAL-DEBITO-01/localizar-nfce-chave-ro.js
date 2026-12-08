'use strict';
const sqlite3 = require('sqlite3').verbose();
const CHAVE = '23261247627408000151650010010000021998912212';
const DB = 'C:\\ProgramData\\MercantilFiscal\\dados\\mercadao.db';
const db = new sqlite3.Database(DB, sqlite3.OPEN_READONLY);
db.all(
  `SELECT id, venda_id, numero, serie, status, chave_acesso, protocolo,
          substr(created_at,1,19) AS created_at
   FROM nfce_notas
   WHERE chave_acesso = ?
      OR chave_acesso LIKE ?
      OR CAST(numero AS TEXT) = '1000002'
   ORDER BY id DESC
   LIMIT 10`,
  [CHAVE, '%' + CHAVE.slice(-8) + '%'],
  (err, rows) => {
    if (err) {
      console.error(err);
      process.exit(1);
    }
    console.log(JSON.stringify(rows, null, 2));
    db.close();
  }
);
