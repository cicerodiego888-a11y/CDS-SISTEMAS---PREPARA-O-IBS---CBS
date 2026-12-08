'use strict';

const fs = require('fs');

const scenario = process.argv[2];
const dir = process.env.DB_DIR;
if (!dir || !scenario) {
  process.exitCode = 1;
  if (typeof process.send === 'function') {
    process.send({ ok: false, error: 'DB_DIR/scenario ausente' });
  }
  process.exit(1);
}

fs.mkdirSync(dir, { recursive: true });

const events = [];
function captureLog(event, details = {}) {
  events.push({ event, ...details });
}

const {
  createDatabaseReadiness,
  createStartupTaskTracker
} = require('../../../backend/databaseReadiness');

const db = require('../../../backend/database');

function responder(payload) {
  const body = { ...payload, events };
  if (typeof process.send === 'function') {
    process.send(body);
  }
  setTimeout(() => process.exit(payload.ok ? 0 : 1), 30);
}

function aguardar(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function cenarioRetryAfterAbort() {
  // Isolado da readiness do módulo: testa só o dispatcher exportado.
  const readiness = createDatabaseReadiness({ expectedSteps: 1, timeoutMs: 5000 });
  readiness.markConnectionOpen();
  const tracker = createStartupTaskTracker();
  let executions = 0;
  let callbackEffects = 0;
  const complete = tracker.beginTask({
    method: 'run',
    sqlKind: 'SELECT',
    callerCallbackProvided: true
  });

  function callbackOriginal() {
    callbackEffects += 1;
  }

  const disparar = db.criarDispatcherSqlStartup({
    readiness,
    metodoOriginal(_sql, callback) {
      executions += 1;
      if (typeof callback !== 'function') {
        throw new TypeError('callback instrumentado ausente');
      }
      const err = executions === 1
        ? Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' })
        : null;
      setTimeout(() => callback(err), 5);
    },
    metodo: 'run',
    args: ['SELECT 1', callbackOriginal],
    sql: 'SELECT 1',
    callbackOriginal,
    concluirOperacao: complete,
    deadlineAt: Date.now() + 5000,
    getStage: () => 'TEST-RETRY',
    logEvent: captureLog,
    onTerminalError() {},
    thisArg: null
  });

  disparar();
  await aguardar(15);
  readiness.fail(Object.assign(new Error('startup aborted'), {
    code: 'SQLITE_STARTUP_TIMEOUT',
    logicalCancelOnly: true
  }));
  await aguardar(150);

  return {
    ok: true,
    executions,
    callbackEffects,
    pending: tracker.getPendingCount()
  };
}

async function cenarioCloseAfterDrain() {
  // Não espera DATABASE_READY do módulo: helpers já estão exportados no require.
  const tracker = createStartupTaskTracker();
  const complete = tracker.beginTask({
    method: 'run',
    sqlKind: 'INSERT',
    callerCallbackProvided: true
  });
  let drainedAt = 0;
  let closedAt = 0;

  const fakeDb = {
    close(callback) {
      closedAt = Date.now();
      setImmediate(() => callback(null));
    }
  };

  // Teto folgado: o require de database.js ainda inicializa em paralelo e pode
  // atrasar timers; a asserção valida ordem drain→close, não a latência absoluta.
  const closePromise = db.closeDatabaseAfterStartupFailure({
    db: fakeDb,
    taskTracker: tracker,
    timeoutMs: Math.max(15000, Number(process.env.CDS_STARTUP_CLOSE_DRAIN_TIMEOUT_MS || 1000)),
    logEvent: captureLog
  });

  setImmediate(() => {
    setImmediate(() => {
      drainedAt = Date.now();
      complete();
    });
  });

  const result = await closePromise;
  return {
    ok: true,
    ...result,
    drainedAt,
    closedAt
  };
}

async function cenarioCloseDrainTimeout() {
  const tracker = createStartupTaskTracker();
  const complete = tracker.beginTask({
    method: 'run',
    sqlKind: 'UPDATE',
    callerCallbackProvided: false
  });

  const fakeDb = {
    close(callback) {
      setImmediate(() => callback(null));
    }
  };

  const result = await db.closeDatabaseAfterStartupFailure({
    db: fakeDb,
    taskTracker: tracker,
    timeoutMs: Number(process.env.CDS_STARTUP_CLOSE_DRAIN_TIMEOUT_MS || 40),
    logEvent: captureLog
  });

  setTimeout(() => complete(), 10);

  return {
    ok: true,
    ...result
  };
}

async function main() {
  try {
    let payload;
    if (scenario === 'retry-after-abort') {
      payload = await cenarioRetryAfterAbort();
    } else if (scenario === 'close-after-drain') {
      payload = await cenarioCloseAfterDrain();
    } else if (scenario === 'close-drain-timeout') {
      payload = await cenarioCloseDrainTimeout();
    } else {
      payload = { ok: false, error: `scenario desconhecido: ${scenario}` };
    }
    responder(payload);
  } catch (error) {
    responder({
      ok: false,
      error: error && error.stack ? error.stack : String(error)
    });
  }
}

main();
