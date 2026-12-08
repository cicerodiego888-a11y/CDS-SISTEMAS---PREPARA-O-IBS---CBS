'use strict';

/**
 * Gate de ciclo de vida do startup Electron/backend.
 * Evita continuar inicialização SQLite/backend após aborto fatal (ex.: TEF hard-fail)
 * e sinaliza encerramento para callbacks nativos.
 */

let aborted = false;
let abortInfo = null;

function abortStartup(info = {}) {
  aborted = true;
  abortInfo = {
    code: info.code || 'CDS_STARTUP_ABORTED',
    stage: info.stage || 'startup',
    at: new Date().toISOString(),
    detail: info.detail || null
  };
  process.env.CDS_STARTUP_ABORTED = '1';
  if (info.code) {
    process.env.CDS_STARTUP_ABORT_CODE = String(info.code);
  }
  return abortInfo;
}

function isStartupAborted() {
  return aborted === true || process.env.CDS_STARTUP_ABORTED === '1';
}

function getStartupAbortInfo() {
  if (abortInfo) return { ...abortInfo };
  if (process.env.CDS_STARTUP_ABORTED === '1') {
    return {
      code: process.env.CDS_STARTUP_ABORT_CODE || 'CDS_STARTUP_ABORTED',
      stage: 'env',
      at: null,
      detail: null
    };
  }
  return null;
}

/** Apenas testes. */
function resetStartupLifecycleGateForTests() {
  aborted = false;
  abortInfo = null;
  delete process.env.CDS_STARTUP_ABORTED;
  delete process.env.CDS_STARTUP_ABORT_CODE;
}

module.exports = {
  abortStartup,
  isStartupAborted,
  getStartupAbortInfo,
  resetStartupLifecycleGateForTests
};
