'use strict';

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const DB_PATH = 'C:\\ProgramData\\MercantilFiscal\\dados\\mercadao.db';
const KEY_PATH = 'C:\\ProgramData\\MercantilFiscal\\dados\\.tef-signing-key.v1';

function sha256File(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

const sqlite3 = require('sqlite3').verbose();

function allAsync(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])));
  });
}

function getAsync(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row || null)));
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
    const pendentes = await allAsync(db, `
      SELECT id, status, tipo, valor, provedor, criado_em, idempotency_key
      FROM tef_transacoes
      WHERE lower(status) = 'pendente'
      ORDER BY id
    `);
    const counts = await allAsync(db, `
      SELECT status, COUNT(*) AS n
      FROM tef_transacoes
      GROUP BY status
    `);
    const teo1 = await getAsync(db, `
      SELECT id, status, tipo, valor, provedor,
             CASE WHEN payload_retorno IS NULL THEN 'NULL' ELSE 'PRESENT' END AS payload
      FROM tef_transacoes
      WHERE id = 1
    `);

    const out = {
      dbPath: DB_PATH,
      dbExists: fs.existsSync(DB_PATH),
      dbSha256: sha256File(DB_PATH),
      keyPath: KEY_PATH,
      keyExists: fs.existsSync(KEY_PATH),
      keySha256: sha256File(KEY_PATH),
      expectedKeyShaPrefix: 'f7565c7f',
      keyMatchesRecovery04: String(sha256File(KEY_PATH) || '').startsWith('f7565c7f'),
      pendentes,
      counts,
      teo1,
      gateEnv: process.env.DESTAXA_REAL_TRANSACTION_ENABLED || null,
      dbDirEnv: process.env.DB_DIR || null,
      lidoEm: new Date().toISOString()
    };

    const dest = path.join(__dirname, 'EVIDENCIA-PRECHECK-RO.json');
    fs.writeFileSync(dest, JSON.stringify(out, null, 2), 'utf8');
    process.stdout.write(JSON.stringify(out, null, 2) + '\n');
  } finally {
    await closeAsync(db);
  }
})().catch((error) => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
