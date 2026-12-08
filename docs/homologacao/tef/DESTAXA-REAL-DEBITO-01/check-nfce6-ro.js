'use strict';
const sqlite3 = require('sqlite3').verbose();
const db = new sqlite3.Database(
  'C:/ProgramData/MercantilFiscal/dados/mercadao.db',
  sqlite3.OPEN_READONLY
);
db.get(
  `SELECT id, venda_id, numero, status, chave_acesso, protocolo,
          substr(COALESCE(xml_retorno,''),1,280) AS retorno, updated_at
   FROM nfce_notas WHERE id = 6`,
  [],
  (e, r) => {
    if (e) console.error(e.message);
    else console.log(JSON.stringify(r, null, 2));
    db.close();
  }
);
