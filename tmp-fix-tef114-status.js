'use strict';
const sqlite3 = require('sqlite3');
const db = new sqlite3.Database('C:/ProgramData/MercantilFiscal/dados/mercadao.db');
db.run(
  `UPDATE tef_transacoes SET status = 'estornado' WHERE id = 114 AND reversao_executada = 1`,
  function onRun(err) {
    if (err) console.error(err);
    else console.log({ changes: this.changes });
    db.close();
  }
);
