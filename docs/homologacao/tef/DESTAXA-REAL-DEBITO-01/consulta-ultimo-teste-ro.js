'use strict';

const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3').verbose();

const DB_PATH = 'C:\\ProgramData\\MercantilFiscal\\dados\\mercadao.db';

function allAsync(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])));
  });
}

function openReadonly(dbPath) {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(dbPath, sqlite3.OPEN_READONLY, (err) => {
      if (err) reject(err);
      else resolve(db);
    });
  });
}

function closeAsync(db) {
  return new Promise((resolve, reject) => {
    db.close((err) => (err ? reject(err) : resolve()));
  });
}

(async () => {
  const db = await openReadonly(DB_PATH);
  try {
    const transacoes = await allAsync(db, `
      SELECT id, status, tipo, valor, provedor, venda_id, idempotency_key,
             codigo_transacao, nsu, autorizacao,
             CASE WHEN payload_retorno IS NULL THEN 'NULL' ELSE 'PRESENT' END AS payload,
             length(payload_retorno) AS payload_len,
             criado_em, atualizado_em
      FROM tef_transacoes
      ORDER BY id DESC
      LIMIT 20
    `);

    const pendentes = await allAsync(db, `
      SELECT id, status, tipo, valor, provedor, criado_em, atualizado_em
      FROM tef_transacoes
      WHERE lower(status) = 'pendente'
      ORDER BY id
    `);

    const logs = await allAsync(db, `
      SELECT id, transacao_id, tipo, substr(mensagem, 1, 180) AS mensagem,
             substr(payload, 1, 240) AS payload_preview, criado_em
      FROM tef_logs
      ORDER BY id DESC
      LIMIT 40
    `);

    const vendasRecentes = await allAsync(db, `
      SELECT id, status, total, forma_pagamento, criado_em, atualizado_em
      FROM vendas
      ORDER BY id DESC
      LIMIT 10
    `).catch(() => []);

    const out = {
      dbPath: DB_PATH,
      lidoEm: new Date().toISOString(),
      readOnly: true,
      pendentes,
      transacoes,
      logs,
      vendasRecentes
    };

    const dest = path.join(__dirname, 'EVIDENCIA-CONSULTA-ULTIMO-TESTE-RO.json');
    fs.writeFileSync(dest, JSON.stringify(out, null, 2), 'utf8');
    process.stdout.write(JSON.stringify(out, null, 2) + '\n');
  } finally {
    await closeAsync(db);
  }
})().catch((error) => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
