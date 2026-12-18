'use strict';
const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3').verbose();
const DB = 'C:/ProgramData/MercantilFiscal/dados/mercadao.db';
const OBS = path.join(process.env.LOCALAPPDATA || '', 'CDS-SISTEMAS', 'logs', 'destaxa-nativehost-observability.jsonl');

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
      FROM tef_transacoes ORDER BY id DESC LIMIT 5`);
    const logs = await all(db, `
      SELECT id, transacao_id, tipo, mensagem, substr(COALESCE(payload,''),1,260) AS payload, criado_em
      FROM tef_logs WHERE criado_em >= '2026-12-17 15:35:00' OR id > 3607
      ORDER BY id DESC LIMIT 20`);
    const vendas = await all(db, `
      SELECT id, status, status_pagamento, cancelada, total, tef_transacao_id, created_at
      FROM vendas ORDER BY id DESC LIMIT 4`);
    console.log(JSON.stringify({ tef, logs, vendas }, null, 2));
  } finally {
    db.close();
  }

  if (fs.existsSync(OBS)) {
    const lines = fs.readFileSync(OBS, 'utf8').trim().split(/\r?\n/);
    const recent = lines.filter((l) => /2026-12-17T18:3[5-9]|2026-12-17T18:4[0-9]/.test(l));
    const key = recent.filter((l) => /TX_START|PINPAD|F1|INIT_CLIENT|resultCode|error/i.test(l));
    console.log('==== NH key', key.length);
    console.log(key.slice(-20).join('\n'));
  }
})().catch((e) => { console.error(e); process.exit(1); });
