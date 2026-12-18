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
    const tef = await all(db, `
      SELECT id, venda_id, tipo, valor, status, nsu, autorizacao, codigo_resposta,
             mensagem_resposta, criado_em, atualizado_em
      FROM tef_transacoes WHERE id >= 194 ORDER BY id DESC LIMIT 5`);
    const logs = await all(db, `
      SELECT id, transacao_id, tipo, mensagem, substr(COALESCE(payload,''),1,320) AS payload, criado_em
      FROM tef_logs
      WHERE transacao_id = 194 OR criado_em >= datetime('now','-20 minutes')
      ORDER BY id DESC LIMIT 25`);
    const vendas = await all(db, `
      SELECT id, status, status_pagamento, cancelada, total, tef_transacao_id, created_at
      FROM vendas ORDER BY id DESC LIMIT 5`);
    console.log(JSON.stringify({ tef, logs, vendas }, null, 2));
  } finally {
    db.close();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
