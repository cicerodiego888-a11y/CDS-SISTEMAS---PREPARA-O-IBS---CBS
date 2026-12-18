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
    const tables = await all(db, `SELECT name FROM sqlite_master WHERE type='table' AND name LIKE '%audit%'`);
    const aud = await all(db, `
      SELECT id, usuario_nome, modulo, acao, referencia_tipo, referencia_id,
             substr(COALESCE(detalhes,''),1,400) AS detalhes, criado_em
      FROM auditoria
      WHERE criado_em >= '2026-12-17 15:39:00'
      ORDER BY id DESC LIMIT 30`).catch(() => []);
    const tefVenda = await all(db, `SELECT * FROM tef_transacoes WHERE venda_id=237`);
    const logsNull = await all(db, `
      SELECT id,transacao_id,tipo,mensagem,payload,criado_em FROM tef_logs
      WHERE id IN (3610,3611)`);
    console.log(JSON.stringify({ tables: tables.map(t=>t.name), aud, tefVenda, logsNull }, null, 2));
  } finally { db.close(); }
})().catch((e) => { console.error(e); process.exit(1); });
