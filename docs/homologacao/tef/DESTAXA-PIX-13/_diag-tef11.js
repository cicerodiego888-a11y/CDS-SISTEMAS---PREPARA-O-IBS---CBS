'use strict';
const sqlite3 = require('sqlite3').verbose();
const fs = require('fs');
const path = require('path');
const DB = 'C:\\ProgramData\\MercantilFiscal\\dados\\mercadao.db';
const db = new sqlite3.Database(DB, sqlite3.OPEN_READONLY);
db.get('SELECT id, venda_id, status, tipo, nsu, codigo_resposta, mensagem_resposta, substr(coalesce(payload_retorno,\'\'),1,2000) AS payload FROM tef_transacoes WHERE id=11', (err, row) => {
  const out = { err: err && String(err.message), row };
  fs.writeFileSync(path.join(__dirname, 'EVIDENCIA-TEF11-RO.json'), JSON.stringify(out, null, 2));
  console.log(JSON.stringify({
    status: row && row.status,
    codigo_resposta: row && row.codigo_resposta,
    mensagem_resposta: row && row.mensagem_resposta,
    payloadLen: row && row.payload ? row.payload.length : 0,
    payloadHead: row && row.payload ? row.payload.slice(0, 400) : null
  }, null, 2));
  db.close();
});
