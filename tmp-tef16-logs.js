'use strict';
const sqlite3 = require('sqlite3');
const db = new sqlite3.Database(
  'C:/ProgramData/MercantilFiscal/dados/mercadao.db',
  sqlite3.OPEN_READONLY
);
db.all(
  'SELECT id, tipo, mensagem, criado_em, substr(payload, 1, 350) AS p FROM tef_logs WHERE transacao_id = 16 ORDER BY id',
  (e, rows) => {
    if (e) {
      console.error(e);
      process.exit(1);
    }
    console.log(JSON.stringify(rows, null, 2));
    db.close();
  }
);
