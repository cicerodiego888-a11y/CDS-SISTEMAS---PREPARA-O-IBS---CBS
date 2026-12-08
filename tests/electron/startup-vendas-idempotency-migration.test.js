'use strict';

/**
 * Regressão: banco legado sem vendas.idempotency_key não pode falhar no boot
 * com CREATE INDEX antes do ADD COLUMN (SQL_TRACKER_DRAIN / no such column).
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fork } = require('node:child_process');
const test = require('node:test');
const sqlite3 = require('sqlite3').verbose();

function criarDirTemp(prefixo) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `cds-vendas-idem-${prefixo}-`));
}

function abrirSqlite(caminho) {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(caminho, (openError) => (
      openError ? reject(openError) : resolve(db)
    ));
  });
}

function executar(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function onRun(error) {
      if (error) return reject(error);
      resolve({ changes: this.changes || 0 });
    });
  });
}

function consultarTodos(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (error, rows) => (error ? reject(error) : resolve(rows || [])));
  });
}

function fechar(db) {
  return new Promise((resolve, reject) => {
    db.close((error) => (error ? reject(error) : resolve()));
  });
}

async function semearVendasLegada(dbPath) {
  const db = await abrirSqlite(dbPath);
  await executar(db, `
    CREATE TABLE vendas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      codigo VARCHAR(50) UNIQUE,
      data_venda DATE NOT NULL,
      total DECIMAL(10,2) NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await executar(db, `
    INSERT INTO vendas (codigo, data_venda, total) VALUES ('LEGACY-1', '2024-01-01', 10.5)
  `);
  await fechar(db);
}

function carregarDatabaseEmFilho(dbDir, timeoutMs = 45000) {
  const workerPath = path.join(__dirname, 'helpers', 'database-init-worker.js');

  return new Promise((resolve, reject) => {
    const child = fork(workerPath, [], {
      env: {
        ...process.env,
        DB_DIR: dbDir,
        CDS_TEST_ISOLAR_BANCO: '1',
        NODE_ENV: 'test',
        CDS_STARTUP_READINESS_TIMEOUT_MS: String(timeoutMs)
      },
      stdio: ['pipe', 'pipe', 'pipe', 'ipc']
    });

    let settled = false;
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new Error(`Filho database.js não respondeu em ${timeoutMs + 5000} ms. stderr=${stderr.slice(0, 800)}`));
    }, timeoutMs + 5000);

    child.on('message', (message) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ...message, stderr });
    });
    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.on('exit', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`Filho encerrou sem mensagem (code=${code}). stderr=${stderr.slice(0, 800)}`));
    });
  });
}

test('startup migra vendas.idempotency_key em schema legado antes do índice', async () => {
  const dir = criarDirTemp('legacy');
  const dbPath = path.join(dir, 'mercadao.db');
  await semearVendasLegada(dbPath);

  const before = await abrirSqlite(dbPath);
  const colsBefore = await consultarTodos(before, 'PRAGMA table_info(vendas)');
  await fechar(before);
  assert.ok(!colsBefore.some((c) => c.name === 'idempotency_key'), 'pré-condição: coluna ausente');

  const result = await carregarDatabaseEmFilho(dir);
  assert.equal(result.ok, true, `startup falhou: ${result.error && result.error.message} | ${result.stderr.slice(0, 500)}`);
  assert.equal(result.isReady, true);

  const after = await abrirSqlite(dbPath);
  const colsAfter = await consultarTodos(after, 'PRAGMA table_info(vendas)');
  const indexes = await consultarTodos(after, `PRAGMA index_list(vendas)`);
  await fechar(after);

  assert.ok(colsAfter.some((c) => c.name === 'idempotency_key'), 'coluna idempotency_key deve existir');
  assert.ok(colsAfter.some((c) => c.name === 'idempotency_fingerprint'), 'coluna idempotency_fingerprint deve existir');
  assert.ok(
    indexes.some((i) => i.name === 'idx_vendas_idempotency_key'),
    'índice idx_vendas_idempotency_key deve existir'
  );
  assert.ok(
    !/no such column: idempotency_key/i.test(result.stderr || ''),
    'stderr não deve reportar no such column: idempotency_key'
  );
});
