'use strict';
const sqlite3 = require('sqlite3');
const db = new sqlite3.Database(
  'C:/ProgramData/MercantilFiscal/dados/mercadao.db',
  sqlite3.OPEN_READONLY
);
db.get(
  "SELECT payload FROM tef_logs WHERE transacao_id = 17 AND tipo = 'CICLO_CRT'",
  (e, r) => {
    if (e) {
      console.error(e);
      process.exit(1);
    }
    const p = JSON.parse(r.payload);
    console.log(JSON.stringify({
      passos: p.passos,
      continues: p.continues,
      finalizado: p.finalizado,
      inconclusivo: p.inconclusivo,
      retryAllowed: p.retryAllowed,
      vinculo: p.vinculo
    }, null, 2));
    db.close();
  }
);
