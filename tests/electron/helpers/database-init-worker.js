'use strict';

const fs = require('fs');

const dir = process.env.DB_DIR;
if (!dir) {
  process.exitCode = 1;
  process.send({ ok: false, error: { message: 'DB_DIR ausente', code: 'TEST_SETUP' } });
  process.exit(1);
}

fs.mkdirSync(dir, { recursive: true });

const events = [];
const originalInfo = console.info;
console.info = function patchedInfo(...args) {
  const line = args.map(String).join(' ');
  if (line.includes('[CDS-STARTUP]')) {
    try {
      const json = line.slice(line.indexOf('{'));
      events.push(JSON.parse(json));
    } catch (_) {
      // ignore parse failures
    }
  }
  return originalInfo.apply(this, args);
};

const db = require('../../../backend/database');

db.whenReady((error) => {
  const payload = {
    ok: !error,
    error: error
      ? {
        message: error.message,
        code: error.code,
        stage: error.stage,
        initializationStage: error.initializationStage,
        pendingSqlOperations: error.pendingSqlOperations,
        logicalCancelOnly: error.logicalCancelOnly,
        timeoutMs: error.timeoutMs,
        causeCode: error.cause && error.cause.code
      }
      : null,
    events,
    dbPath: db.dbPath,
    isReady: typeof db.isReady === 'function' ? db.isReady() : false
  };

  const encerrar = () => {
    try {
      if (typeof process.send === 'function') process.send(payload);
    } catch (_) {
      // ignore
    }
    process.exit(error ? 1 : 0);
  };

  // Envia o resultado antes do close; close com teto curto (cancelamento só lógico).
  setTimeout(() => {
    if (typeof db.closeDatabaseAfterStartupFailure === 'function') {
      Promise.resolve()
        .then(() => db.closeDatabaseAfterStartupFailure({
          timeoutMs: 150,
          logEvent: () => {}
        }))
        .finally(encerrar);
      return;
    }
    if (typeof db.close === 'function') {
      try {
        db.close(() => encerrar());
        setTimeout(encerrar, 300);
        return;
      } catch (_) {
        // fall through
      }
    }
    encerrar();
  }, 25);
});
