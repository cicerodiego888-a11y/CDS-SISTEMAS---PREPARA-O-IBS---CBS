'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fork } = require('node:child_process');
const test = require('node:test');
const sqlite3 = require('sqlite3').verbose();

const {
  STARTUP_READINESS_TIMEOUT_MS,
  createDatabaseReadiness,
  createStartupTaskTracker,
  completeInitializationWhenIdle,
  trackRequiredInitializationTask,
  classifySqliteContention,
  retrySqliteOperation,
  resolveStartupReadinessTimeoutMs,
  createStartupStageRecorder
} = require('../../backend/databaseReadiness');

const ROOT = path.resolve(__dirname, '../..');
const DATABASE_JS = path.join(ROOT, 'backend', 'database.js');

function criarDirTemp(prefixo) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `cds-fix06b-${prefixo}-`));
}

function aguardar(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function abrirSqlite(caminho, busyTimeoutMs = 50) {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(caminho, (openError) => {
      if (openError) return reject(openError);
      db.run(`PRAGMA busy_timeout=${busyTimeoutMs}`, (pragmaError) => (
        pragmaError ? reject(pragmaError) : resolve(db)
      ));
    });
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

function fechar(db) {
  return new Promise((resolve, reject) => {
    db.close((error) => (error ? reject(error) : resolve()));
  });
}

function carregarDatabaseEmFilho(options = {}) {
  const dir = options.dbDir || criarDirTemp('child');
  const timeoutMs = options.timeoutMs || 20000;
  const workerPath = path.join(__dirname, 'helpers', 'database-init-worker.js');

  return new Promise((resolve, reject) => {
    const child = fork(workerPath, [], {
      env: {
        ...process.env,
        DB_DIR: dir,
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
      reject(new Error(`Filho database.js não respondeu em ${timeoutMs + 5000} ms. stderr=${stderr.slice(0, 500)}`));
    }, timeoutMs + 5000);

    child.on('message', (message) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ...message, dir, stderr });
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
      reject(new Error(`Filho encerrou sem IPC (code=${code}). stderr=${stderr.slice(0, 500)}`));
    });
  });
}

test('FIX-06B causa raiz: schema legado nao roda no require antes dos PRAGMAs', () => {
  const source = fs.readFileSync(DATABASE_JS, 'utf8');
  const pragmaBusy = source.indexOf("'PRAGMA busy_timeout=30000'");
  const pragmaWal = source.indexOf("'PRAGMA journal_mode=WAL'");
  const legadoFn = source.indexOf('function garantirSchemaLegadoCaixaTerminalNfe');
  const legadoCall = source.indexOf('garantirSchemaLegadoCaixaTerminalNfe()');
  const topLevelSerializeCheckpoint = /db\.serialize\(\(\)\s*=>\s*\{[\s\S]*sinalizarInicializacaoParcial/.test(
    source.slice(source.indexOf('module.exports'))
  );

  assert.ok(pragmaBusy > 0, 'busy_timeout deve existir');
  assert.ok(pragmaWal > pragmaBusy, 'busy_timeout deve vir antes de journal_mode=WAL');
  assert.ok(legadoFn > 0, 'schema legado deve estar encapsulado em função');
  assert.ok(legadoCall > 0, 'schema legado deve ser invocado');
  assert.ok(
    source.indexOf('garantirSchemaLegadoCaixaTerminalNfe();') > source.indexOf('function inicializarBanco'),
    'schema legado deve ser chamado a partir de inicializarBanco'
  );
  assert.equal(topLevelSerializeCheckpoint, false);
  assert.match(source, /inicializarBanco/);
});

test('classifica SQLITE_BUSY e SQLITE_LOCKED separadamente', () => {
  assert.equal(
    classifySqliteContention(Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' })),
    'SQLITE_BUSY'
  );
  assert.equal(
    classifySqliteContention(Object.assign(new Error('table locked'), { code: 'SQLITE_LOCKED' })),
    'SQLITE_LOCKED'
  );
  assert.equal(classifySqliteContention(new Error('no such table')), null);
});

test('retry SQLITE_BUSY respeita limite, backoff e abort', async () => {
  let attempts = 0;
  const readiness = createDatabaseReadiness({ expectedSteps: 1, timeoutMs: 2000 });
  readiness.markConnectionOpen();

  await assert.rejects(
    retrySqliteOperation({
      maxAttempts: 3,
      deadlineAt: Date.now() + 2000,
      isAborted: () => readiness.isAborted(),
      execute: async () => {
        attempts += 1;
        throw Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' });
      }
    }),
    (error) => error.code === 'SQLITE_BUSY' && error.sqliteContention === 'SQLITE_BUSY'
  );
  assert.equal(attempts, 3);

  attempts = 0;
  readiness.fail(new Error('aborted'));
  await assert.rejects(
    retrySqliteOperation({
      maxAttempts: 5,
      isAborted: () => readiness.isAborted(),
      execute: async () => {
        attempts += 1;
        throw Object.assign(new Error('busy'), { code: 'SQLITE_BUSY' });
      }
    }),
    (error) => error.code === 'SQLITE_STARTUP_ABORTED'
  );
  assert.equal(attempts, 0);
});

test('timeout configuravel cancela espera logica sem alegar cancelamento fisico', async () => {
  const timeoutMs = 40;
  assert.equal(resolveStartupReadinessTimeoutMs({ timeoutMs }), 40);
  assert.equal(
    resolveStartupReadinessTimeoutMs({}, { CDS_STARTUP_READINESS_TIMEOUT_MS: '55' }),
    55
  );
  assert.ok(STARTUP_READINESS_TIMEOUT_MS >= 30000);

  const tracker = createStartupTaskTracker();
  const complete = tracker.beginTask({
    method: 'run',
    sqlKind: 'SELECT',
    callerCallbackProvided: false
  });
  const startedAt = Date.now();
  const readiness = createDatabaseReadiness({
    expectedSteps: 1,
    timeoutMs,
    getTimeoutDetails: () => ({
      initializationStage: 'SQL_TRACKER_DRAIN',
      pendingSqlOperations: tracker.getPendingCount(),
      pendingSqlSnapshot: tracker.getPendingSnapshot(),
      cause: Object.assign(new Error('callback ausente'), { code: 'SQLITE_STARTUP_MISSING_CALLBACK' })
    })
  });
  readiness.markConnectionOpen();
  const error = await new Promise((resolve) => readiness.whenReady(resolve));
  const elapsed = Date.now() - startedAt;

  assert.equal(error.code, 'SQLITE_STARTUP_TIMEOUT');
  assert.equal(error.logicalCancelOnly, true);
  assert.equal(error.timeoutMs, timeoutMs);
  assert.ok(elapsed >= timeoutMs - 5);
  assert.equal(error.cause.code, 'SQLITE_STARTUP_MISSING_CALLBACK');
  assert.equal(tracker.getPendingCount(), 1);
  complete();
  assert.equal(readiness.completeInitializationStep(), false);
});

test('callback ausente permanece pendente e impede DATABASE_READY', async () => {
  const readiness = createDatabaseReadiness({ expectedSteps: 1, timeoutMs: 200 });
  const tracker = createStartupTaskTracker();
  readiness.markConnectionOpen();
  tracker.beginTask({
    method: 'run',
    sqlKind: 'CREATE',
    callerCallbackProvided: false
  });

  let ready = 0;
  const drain = completeInitializationWhenIdle(readiness, tracker, () => {
    ready += 1;
  });
  await Promise.race([drain, aguardar(80)]);
  assert.equal(readiness.isReady(), false);
  assert.equal(ready, 0);
  assert.equal(tracker.getPendingCount(), 1);
});

test('callback tardio apos timeout nao promove readiness', async () => {
  const readiness = createDatabaseReadiness({ expectedSteps: 1, timeoutMs: 30 });
  const tracker = createStartupTaskTracker();
  const complete = tracker.beginTask({ method: 'run', sqlKind: 'SELECT' });
  readiness.markConnectionOpen();
  const timeoutError = await new Promise((resolve) => readiness.whenReady(resolve));
  assert.equal(timeoutError.code, 'SQLITE_STARTUP_TIMEOUT');

  complete();
  await completeInitializationWhenIdle(readiness, tracker, () => {
    assert.fail('nao deve emitir ready apos timeout');
  });
  assert.equal(readiness.isReady(), false);
  assert.equal(readiness.getState(), 'failed');
});

test('stage recorder emite START/END sem SQL sensivel', () => {
  const events = [];
  const recorder = createStartupStageRecorder({
    logEvent: (event, details) => events.push({ event, details }),
    getPendingCount: () => 2,
    getStartupId: () => 'test-startup'
  });
  recorder.start('PRAGMA');
  recorder.end('PRAGMA', { ok: true });
  assert.equal(events[0].event, 'PRAGMA_START');
  assert.equal(events[1].event, 'PRAGMA_END');
  assert.equal(events[0].details.pendingSqlOperations, 2);
  assert.equal(events[0].details.startupId, 'test-startup');
  assert.equal('sql' in events[0].details, false);
});

test('SQLite real: BUSY e LOCKED no caminho de retry', async () => {
  const dir = criarDirTemp('busy');
  const dbPath = path.join(dir, 'lock.db');
  let locked;
  let contender;
  try {
    locked = await abrirSqlite(dbPath, 10);
    await executar(locked, 'CREATE TABLE t (id INTEGER)');
    await executar(locked, 'BEGIN IMMEDIATE');

    contender = await abrirSqlite(dbPath, 10);
    let attempts = 0;
    await assert.rejects(
      retrySqliteOperation({
        maxAttempts: 2,
        deadlineAt: Date.now() + 1000,
        execute: () => new Promise((resolve, reject) => {
          attempts += 1;
          contender.run('INSERT INTO t(id) VALUES (1)', (error) => (
            error ? reject(error) : resolve()
          ));
        })
      }),
      (error) => classifySqliteContention(error) === 'SQLITE_BUSY'
    );
    assert.ok(attempts >= 2);

    await executar(locked, 'COMMIT');
    await retrySqliteOperation({
      maxAttempts: 3,
      execute: () => new Promise((resolve, reject) => {
        contender.run('INSERT INTO t(id) VALUES (2)', (error) => (
          error ? reject(error) : resolve()
        ));
      })
    });

    const lockedErr = Object.assign(new Error('database table is locked'), { code: 'SQLITE_LOCKED' });
    assert.equal(classifySqliteContention(lockedErr), 'SQLITE_LOCKED');
  } finally {
    if (contender) await fechar(contender).catch(() => {});
    if (locked) await fechar(locked).catch(() => {});
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('database.js real: init completo emite DATABASE_READY apos PRAGMA busy_timeout', async (context) => {
  context.timeout = 60000;
  const dir = criarDirTemp('full-init');
  try {
    const result = await carregarDatabaseEmFilho({ dbDir: dir, timeoutMs: 45000 });
    assert.equal(result.ok, true, result.error && result.error.message);
    assert.equal(result.isReady, true);
    assert.ok(result.dbPath.startsWith(dir));
    assert.equal(result.dbPath.includes('ProgramData'), false);
    assert.equal(result.dbPath.includes('MercantilFiscal'), false);

    const eventNames = result.events.map((event) => event.event);
    assert.ok(eventNames.includes('DATABASE_OPENING'));
    assert.ok(eventNames.includes('PRAGMA_START'));
    assert.ok(eventNames.includes('PRAGMA_END'));
    assert.ok(eventNames.includes('MIGRATION_START'));
    assert.ok(eventNames.includes('SEED_START'));
    assert.ok(eventNames.includes('F12_POLICY_START'));
    assert.ok(eventNames.includes('CATEGORY_NORMALIZATION_START'));
    assert.ok(eventNames.includes('DATABASE_CHECK_START'));
    assert.ok(eventNames.includes('SQL_TRACKER_DRAIN_START'));
    assert.ok(eventNames.includes('DATABASE_READY'));
    assert.equal(eventNames.includes('DATABASE_ERROR'), false);

    const pragmaStartIdx = eventNames.indexOf('PRAGMA_START');
    const migrationStartIdx = eventNames.indexOf('MIGRATION_START');
    const readyIdx = eventNames.indexOf('DATABASE_READY');
    assert.ok(pragmaStartIdx >= 0 && migrationStartIdx > pragmaStartIdx);
    assert.ok(readyIdx > migrationStartIdx);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('database.js real: timeout curto reporta cancelamento logico com pendencias', async (context) => {
  context.timeout = 15000;
  const dir = criarDirTemp('timeout');
  try {
    const result = await carregarDatabaseEmFilho({ dbDir: dir, timeoutMs: 1 });
    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'SQLITE_STARTUP_TIMEOUT');
    assert.equal(result.error.logicalCancelOnly, true);
    assert.equal(result.error.timeoutMs, 1);
    assert.equal(result.isReady, false);
    const errorEvents = result.events.filter((event) => event.event === 'DATABASE_ERROR');
    assert.ok(errorEvents.length >= 1);
    assert.equal(result.events.some((event) => event.event === 'DATABASE_READY'), false);
  } finally {
    await aguardar(100);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('database.js real: inicializacoes concorrentes em DBs isolados e single-flight shared', async (context) => {
  context.timeout = 90000;
  const dirA = criarDirTemp('concurrent-a');
  const dirB = criarDirTemp('concurrent-b');
  const dirShared = criarDirTemp('concurrent-shared');
  try {
    const [isolatedA, isolatedB, sharedFirst, sharedSecond] = await Promise.all([
      carregarDatabaseEmFilho({ dbDir: dirA, timeoutMs: 45000 }),
      carregarDatabaseEmFilho({ dbDir: dirB, timeoutMs: 45000 }),
      carregarDatabaseEmFilho({ dbDir: dirShared, timeoutMs: 45000 }),
      carregarDatabaseEmFilho({ dbDir: dirShared, timeoutMs: 45000 })
    ]);

    assert.equal(isolatedA.ok, true, isolatedA.error && isolatedA.error.message);
    assert.equal(isolatedB.ok, true, isolatedB.error && isolatedB.error.message);
    assert.equal(sharedFirst.ok, true, sharedFirst.error && sharedFirst.error.message);
    assert.equal(sharedSecond.ok, true, sharedSecond.error && sharedSecond.error.message);
    assert.equal(isolatedA.isReady, true);
    assert.equal(isolatedB.isReady, true);
    assert.equal(sharedFirst.isReady, true);
    assert.equal(sharedSecond.isReady, true);
  } finally {
    await aguardar(200);
    for (const dir of [dirA, dirB, dirShared]) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch (_) {
        // Windows pode manter lock breve no SQLite após close com drenagem.
      }
    }
  }
});

test('falha obrigatoria de tarefa impede ready e preserva erro original', async () => {
  const readiness = createDatabaseReadiness({ expectedSteps: 1, timeoutMs: 1000 });
  const tracker = createStartupTaskTracker();
  readiness.markConnectionOpen();
  const original = Object.assign(new Error('seed failed'), { code: 'SEED_FAIL' });

  await trackRequiredInitializationTask(
    readiness,
    tracker,
    Promise.reject(original),
    (error) => readiness.fail(error)
  );

  let ready = 0;
  await completeInitializationWhenIdle(readiness, tracker, () => {
    ready += 1;
  });
  assert.equal(ready, 0);
  assert.equal(readiness.getState(), 'failed');
  assert.equal(readiness.getError().code, 'SEED_FAIL');
});

test('falha de PRAGMA/migration/seed nao e substituida por timeout generico', async () => {
  const cases = [
    { code: 'SQLITE_ERROR', message: 'PRAGMA failed', stage: 'PRAGMA' },
    { code: 'MIGRATION_FAIL', message: 'migration failed', stage: 'MIGRATION' },
    { code: 'SEED_FAIL', message: 'seed failed', stage: 'SEED' }
  ];

  for (const item of cases) {
    const readiness = createDatabaseReadiness({ expectedSteps: 1, timeoutMs: 500 });
    readiness.markConnectionOpen();
    const original = Object.assign(new Error(item.message), { code: item.code, stage: item.stage });
    readiness.fail(original);
    const error = await new Promise((resolve) => readiness.whenReady(resolve));
    assert.equal(error.code, item.code);
    assert.equal(error.stage, item.stage);
    assert.notEqual(error.code, 'SQLITE_STARTUP_TIMEOUT');
  }
});

test('operacao pendente impede drain e ready ate completar', async () => {
  const readiness = createDatabaseReadiness({ expectedSteps: 1, timeoutMs: 1000 });
  const tracker = createStartupTaskTracker();
  readiness.markConnectionOpen();
  const complete = tracker.beginTask({ method: 'run', sqlKind: 'ALTER', stage: 'MIGRATION' });

  let ready = 0;
  const drainPromise = completeInitializationWhenIdle(readiness, tracker, () => {
    ready += 1;
  });
  await aguardar(40);
  assert.equal(readiness.isReady(), false);
  assert.equal(tracker.getPendingCount(), 1);
  complete();
  await drainPromise;
  assert.equal(ready, 1);
  assert.equal(readiness.isReady(), true);
});
