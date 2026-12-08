'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fork } = require('node:child_process');
const test = require('node:test');

const {
  createDatabaseReadiness,
  createStartupTaskTracker,
  completeInitializationWhenIdle
} = require('../../backend/databaseReadiness');

const ROOT = path.resolve(__dirname, '../..');
const WORKER = path.join(__dirname, 'helpers', 'fix06c-lifecycle-worker.js');

function criarDirTemp(prefixo) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `cds-fix06c-${prefixo}-`));
}

function aguardar(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function executarCenario(scenario, options = {}) {
  const dir = options.dbDir || criarDirTemp(scenario);
  const timeoutMs = options.timeoutMs || 30000;

  return new Promise((resolve, reject) => {
    const child = fork(WORKER, [scenario], {
      env: {
        ...process.env,
        DB_DIR: dir,
        CDS_TEST_ISOLAR_BANCO: '1',
        NODE_ENV: 'test',
        CDS_STARTUP_READINESS_TIMEOUT_MS: String(options.startupTimeoutMs || 45000),
        CDS_STARTUP_CLOSE_DRAIN_TIMEOUT_MS: String(options.drainTimeoutMs || 2000)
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
      reject(new Error(`Worker ${scenario} timeout. stderr=${stderr.slice(0, 400)}`));
    }, timeoutMs);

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
      reject(new Error(`Worker ${scenario} exit=${code}. stderr=${stderr.slice(0, 400)}`));
    });
  }).finally(async () => {
    await aguardar(30);
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (_) {
      // ignore
    }
  });
}

test('FIX-06C: retry agendado antes do abort nao executa depois do abort', async () => {
  const result = await executarCenario('retry-after-abort', { timeoutMs: 20000 });
  assert.equal(result.ok, true, result.error);
  assert.equal(result.executions, 1, 'nao deve reexecutar apos abort');
  assert.equal(result.callbackEffects, 0, 'callbackOriginal nao pode produzir efeitos apos abort');
  assert.equal(result.pending, 0);
  assert.ok(result.events.some((event) => event.event === 'SQLITE_OPERATION_LOGICALLY_CANCELLED'
    || event.event === 'SQLITE_CALLBACK_AFTER_ABORT'));
  assert.ok(result.events.every((event) => event.physicalCancelClaimed !== true));
});

test('FIX-06C: db.close ocorre somente apos drenagem logica', async () => {
  const result = await executarCenario('close-after-drain', {
    timeoutMs: 45000,
    drainTimeoutMs: 1000
  });
  assert.equal(result.ok, true, result.error);
  assert.equal(result.timedOut, false);
  assert.equal(result.closed, true);
  assert.ok(result.closedAt >= result.drainedAt - 5, 'close deve ocorrer apos idle');
  assert.ok(result.events.some((event) => event.event === 'DATABASE_CLOSE_DRAIN_END'));
  assert.equal(result.events.some((event) => event.event === 'DATABASE_CLOSE_DRAIN_TIMEOUT'), false);
  assert.equal(result.logicalCancelOnly, true);
  assert.equal(result.physicalCancelClaimed, false);
});

test('FIX-06C: teto de drenagem expira sem declarar cancelamento fisico', async () => {
  const result = await executarCenario('close-drain-timeout', {
    timeoutMs: 45000,
    drainTimeoutMs: 40
  });
  assert.equal(result.ok, true, result.error);
  assert.equal(result.timedOut, true);
  assert.equal(result.closed, true);
  assert.equal(result.logicalCancelOnly, true);
  assert.equal(result.physicalCancelClaimed, false);
  assert.ok(result.pendingSqlSnapshot.length >= 1);
  const timeoutEvent = result.events.find((event) => event.event === 'DATABASE_CLOSE_DRAIN_TIMEOUT');
  assert.ok(timeoutEvent);
  assert.equal(timeoutEvent.logicalCancelOnly, true);
  assert.equal(timeoutEvent.physicalCancelClaimed, false);
  assert.ok(timeoutEvent.pendingSqlOperations >= 1);
});

test('FIX-06C: callback tardio nao publica DATABASE_READY', async () => {
  const readiness = createDatabaseReadiness({ expectedSteps: 1, timeoutMs: 30 });
  const tracker = createStartupTaskTracker();
  readiness.markConnectionOpen();
  const complete = tracker.beginTask({ method: 'run', sqlKind: 'SELECT' });

  const timeoutError = await new Promise((resolve) => readiness.whenReady(resolve));
  assert.equal(timeoutError.code, 'SQLITE_STARTUP_TIMEOUT');
  assert.equal(timeoutError.logicalCancelOnly, true);

  let readyEvents = 0;
  complete();
  await completeInitializationWhenIdle(readiness, tracker, () => {
    readyEvents += 1;
  });

  assert.equal(readyEvents, 0);
  assert.equal(readiness.isReady(), false);
  assert.equal(readiness.getState(), 'failed');
});

test('FIX-06C: falharStartupBackend usa closeDatabaseAfterStartupFailure (evidencia estatica)', () => {
  const serverSrc = fs.readFileSync(path.join(ROOT, 'backend', 'server.js'), 'utf8');
  assert.match(serverSrc, /closeDatabaseAfterStartupFailure/);
  assert.doesNotMatch(
    serverSrc.slice(serverSrc.indexOf('function falharStartupBackend'), serverSrc.indexOf('function falharStartupBackend') + 1800),
    /db\.close\(\s*\(/
  );
});
