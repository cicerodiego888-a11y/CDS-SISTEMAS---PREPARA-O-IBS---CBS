'use strict';

const crypto = require('crypto');
const os = require('os');

const startupId = crypto.randomUUID();
const startupStartedAt = Date.now();

process.env.CDS_STARTUP_ID = startupId;
process.env.CDS_STARTUP_STARTED_AT = String(startupStartedAt);

function serializeStartupError(error) {
  if (!error) return { error: null };
  const serialized = {
    error: {
      name: error.name || 'Error',
      message: error.message || String(error)
    }
  };
  if (error.code !== undefined) serialized.error.code = error.code;
  if (error.stage !== undefined) serialized.error.stage = error.stage;
  if (error.timeoutMs !== undefined) serialized.error.timeoutMs = error.timeoutMs;
  if (error.logicalCancelOnly !== undefined) {
    serialized.error.logicalCancelOnly = error.logicalCancelOnly;
  }
  if (error.initializationStage !== undefined) {
    serialized.error.initializationStage = error.initializationStage;
  }
  if (error.pendingSqlOperations !== undefined) {
    serialized.error.pendingSqlOperations = error.pendingSqlOperations;
  }
  if (Array.isArray(error.pendingSqlSnapshot)) {
    serialized.error.pendingSqlSnapshot = error.pendingSqlSnapshot.map((op) => ({
      id: op.id,
      method: op.method,
      stage: op.stage,
      sqlKind: op.sqlKind,
      callerCallbackProvided: op.callerCallbackProvided,
      ageMs: op.ageMs
    }));
  }
  if (error.sqliteContention) serialized.error.sqliteContention = error.sqliteContention;
  if (error.cause && error.cause.message) {
    serialized.error.causeMessage = error.cause.message;
    if (error.cause.code !== undefined) serialized.error.causeCode = error.cause.code;
  }
  return serialized;
}

function sanitizeStartupUrl(value) {
  try {
    const parsed = new URL(String(value));
    return `${parsed.origin}${parsed.pathname}`;
  } catch (_) {
    return String(value || '').split(/[?#]/, 1)[0];
  }
}

function logStartupEvent(event, details = {}) {
  const payload = {
    ...details,
    event,
    timestamp: new Date().toISOString(),
    startupId: details.startupId || startupId,
    pid: process.pid,
    station: os.hostname(),
    durationMs: details.durationMs !== undefined
      ? details.durationMs
      : Math.max(0, Date.now() - startupStartedAt)
  };
  console.info(`[CDS-STARTUP] ${JSON.stringify(payload)}`);
  return payload;
}

module.exports = {
  logStartupEvent,
  sanitizeStartupUrl,
  serializeStartupError,
  startupId,
  startupStartedAt
};
