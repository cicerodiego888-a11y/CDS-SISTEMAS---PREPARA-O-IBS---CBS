'use strict';
const sqlite3 = require('sqlite3').verbose();
const DB = 'C:/ProgramData/MercantilFiscal/dados/mercadao.db';
function all(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])));
  });
}
(async () => {
  const db = new sqlite3.Database(DB, sqlite3.OPEN_READONLY);
  try {
    const tef = await all(db, `SELECT id,venda_id,tipo,valor,status,nsu,codigo_resposta,mensagem_resposta,criado_em,atualizado_em
      FROM tef_transacoes ORDER BY id DESC LIMIT 3`);
    const logs = await all(db, `SELECT id,transacao_id,tipo,mensagem,substr(COALESCE(payload,''),1,200) payload,criado_em
      FROM tef_logs WHERE criado_em >= '2026-12-17 15:27:00' ORDER BY id DESC LIMIT 12`);
    console.log(JSON.stringify({ tef, logs }, null, 2));
  } finally { db.close(); }
})().catch((e) => { console.error(e); process.exit(1); });
