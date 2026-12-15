'use strict';
const sqlite3 = require('sqlite3').verbose();
const DB = 'C:\\ProgramData\\MercantilFiscal\\dados\\mercadao.db';
const db = new sqlite3.Database(DB, sqlite3.OPEN_READONLY);
db.serialize(() => {
  db.all(
    `SELECT id, venda_id, tipo, status, nsu, autorizacao, valor, mensagem_resposta, criado_em
     FROM tef_transacoes WHERE tipo LIKE '%pix%' OR tipo = 'pix' OR tipo = 'PIX'
     ORDER BY id DESC LIMIT 8`,
    (e, rows) => console.log('PIX_TEF', JSON.stringify(rows, null, 2))
  );
  db.all(
    `SELECT id, venda_id, tipo, status, nsu, valor, criado_em
     FROM tef_transacoes ORDER BY id DESC LIMIT 6`,
    (e, rows) => console.log('ULTIMAS', JSON.stringify(rows, null, 2))
  );
  db.all(
    `SELECT id, tipo, mensagem, substr(COALESCE(payload,''),1,350) p, criado_em
     FROM tef_logs ORDER BY id DESC LIMIT 15`,
    (e, rows) => {
      console.log('LOGS', JSON.stringify(rows, null, 2));
      db.close();
    }
  );
});
