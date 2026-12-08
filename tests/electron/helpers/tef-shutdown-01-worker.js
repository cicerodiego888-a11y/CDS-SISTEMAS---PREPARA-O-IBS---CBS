'use strict';

const fs = require('fs');
const path = require('path');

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
// Não pré-cria mercadao.db: o sqlite3 cria o arquivo no open (temp isolado).

const events = [];
let pragmaStarted = false;
let migrationStarted = false;
let connected = false;
let fatalNapi = false;

const originalInfo = console.info.bind(console);
const originalLog = console.log.bind(console);
const originalError = console.error.bind(console);

function capturarLinha(line) {
  const text = String(line);
  if (text.includes('PRAGMA_START') || text.includes('"stage":"PRAGMA"') && text.includes('PRAGMA_START')) {
    pragmaStarted = true;
  }
  if (text.includes('PRAGMA_START')) pragmaStarted = true;
  if (text.includes('"stage":"PRAGMA"') && text.includes('_START')) pragmaStarted = true;
  if (/etapaInicializacaoSql = 'MIGRATION'|MIGRATION_START|"stage":"MIGRATION"/.test(text)) {
    migrationStarted = true;
  }
  if (text.includes('DATABASE_CONNECTION_OPENED')) connected = true;
  if (text.includes('napi_throw') || text.includes('FATAL ERROR')) fatalNapi = true;

  if (text.includes('[CDS-STARTUP]')) {
    try {
      const json = text.replace(/^.*\[CDS-STARTUP\]\s*/, '');
      const payload = JSON.parse(json);
      events.push(payload);
      if (payload.event === 'PRAGMA_START' || (payload.stage === 'PRAGMA' && String(payload.event || '').includes('START'))) {
        pragmaStarted = true;
      }
      if (payload.event === 'DATABASE_CONNECTION_OPENED') connected = true;
    } catch (_) {
      // ignore parse errors
    }
  }
}

console.info = (...args) => {
  capturarLinha(args.map(String).join(' '));
  return originalInfo(...args);
};
console.log = (...args) => {
  capturarLinha(args.map(String).join(' '));
  return originalLog(...args);
};
console.error = (...args) => {
  capturarLinha(args.map(String).join(' '));
  return originalError(...args);
};

process.on('uncaughtException', (error) => {
  fatalNapi = /napi|Fatal/i.test(String(error && error.message)) || fatalNapi;
});

function responder(payload) {
  const body = {
    ...payload,
    events,
    pragmaStarted,
    migrationStarted,
    connected,
    fatalNapi
  };
  if (typeof process.send === 'function') {
    process.send(body);
  }
  setTimeout(() => process.exit(payload.ok ? 0 : 1), 40);
}

function aguardar(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function aguardarEvento(nome, timeoutMs = 8000) {
  const inicio = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      if (events.some((event) => event.event === nome)) {
        resolve(true);
        return;
      }
      if (Date.now() - inicio >= timeoutMs) {
        reject(new Error(`Timeout aguardando evento ${nome}`));
        return;
      }
      setTimeout(tick, 25);
    };
    tick();
  });
}

async function cenarioOpenAfterAbort() {
  const gate = require('../../../backend/startupLifecycleGate');
  gate.resetStartupLifecycleGateForTests();
  gate.abortStartup({
    code: 'TEF_CHAVE_DESCRIPTOGRAFIA_FALHOU',
    stage: 'provisionamento-da-chave',
    detail: 'test-open-after-abort'
  });

  const db = require('../../../backend/database');
  await aguardarEvento('DATABASE_OPEN_SKIPPED_STARTUP_ABORTED', 10000).catch(() => null);
  // Drena close se emitido
  await aguardar(200);
  if (typeof db.closeDatabaseAfterStartupFailure === 'function') {
    await db.closeDatabaseAfterStartupFailure({
      logEvent: (event, details) => {
        events.push({ event, ...details });
      },
      reason: 'test-open-after-abort'
    }).catch(() => {});
  }
  await aguardar(150);

  return {
    ok: !pragmaStarted && !migrationStarted && !fatalNapi,
    error: pragmaStarted
      ? 'PRAGMA iniciado após abort'
      : (fatalNapi ? 'fatal napi detectado' : null)
  };
}

async function cenarioOpenNormal() {
  const gate = require('../../../backend/startupLifecycleGate');
  gate.resetStartupLifecycleGateForTests();

  const db = require('../../../backend/database');
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout whenReady')), 12000);
    db.whenReady((err) => {
      clearTimeout(timer);
      if (err) reject(err);
      else resolve();
    });
  }).catch(() => null);

  // Mesmo se readiness falhar em banco vazio/migrations, conexão/PRAGMA devem ter ocorrido.
  await aguardarEvento('DATABASE_CONNECTION_OPENED', 10000);
  await aguardar(100);

  if (typeof db.closeDatabaseAfterStartupFailure === 'function') {
    await db.closeDatabaseAfterStartupFailure({
      logEvent: (event, details) => {
        events.push({ event, ...details });
      },
      reason: 'test-open-normal-cleanup'
    }).catch(() => {});
  }

  return {
    ok: connected === true && pragmaStarted === true && fatalNapi === false,
    error: !connected
      ? 'conexão não abriu'
      : (!pragmaStarted ? 'PRAGMA não iniciou' : (fatalNapi ? 'fatal napi' : null))
  };
}

async function main() {
  try {
    let resultado;
    if (scenario === 'open-after-abort') {
      resultado = await cenarioOpenAfterAbort();
    } else if (scenario === 'open-normal') {
      resultado = await cenarioOpenNormal();
    } else {
      resultado = { ok: false, error: `scenario desconhecido: ${scenario}` };
    }
    responder(resultado);
  } catch (error) {
    responder({
      ok: false,
      error: error && error.message ? error.message : String(error)
    });
  }
}

main();
