'use strict';

const DEFAULT_STARTUP_READINESS_TIMEOUT_MS = 60000;
const SQLITE_BUSY_RETRY_LIMIT = 5;
const SQLITE_BUSY_RETRY_BASE_DELAY_MS = 25;
const SQLITE_BUSY_RETRY_MAX_DELAY_MS = 250;

function resolveStartupReadinessTimeoutMs(options = {}, env = process.env) {
  if (Number.isFinite(options.timeoutMs) && options.timeoutMs > 0) {
    return options.timeoutMs;
  }
  const fromEnv = Number(env.CDS_STARTUP_READINESS_TIMEOUT_MS);
  if (Number.isFinite(fromEnv) && fromEnv > 0) {
    return fromEnv;
  }
  return DEFAULT_STARTUP_READINESS_TIMEOUT_MS;
}

const STARTUP_READINESS_TIMEOUT_MS = resolveStartupReadinessTimeoutMs();

function classifySqliteContention(error) {
  const code = String(error && error.code || '').toUpperCase();
  const message = String(error && error.message || '');
  // Preferir o código nativo: BUSY e LOCKED são classes distintas.
  if (code === 'SQLITE_LOCKED' || /(^|\s)SQLITE_LOCKED\b/i.test(message)) {
    return 'SQLITE_LOCKED';
  }
  if (code === 'SQLITE_BUSY' || /SQLITE_BUSY|database is locked|database is busy/i.test(message)) {
    return 'SQLITE_BUSY';
  }
  return null;
}

function isRetryableSqliteContention(error) {
  return classifySqliteContention(error) !== null;
}

function computeRetryDelayMs(attempt) {
  const expo = Math.min(
    SQLITE_BUSY_RETRY_MAX_DELAY_MS,
    SQLITE_BUSY_RETRY_BASE_DELAY_MS * (2 ** Math.max(0, attempt - 1))
  );
  return expo;
}

function createDatabaseReadiness(options = {}) {
  const expectedSteps = Number.isInteger(options.expectedSteps) && options.expectedSteps > 0
    ? options.expectedSteps
    : 1;
  const timeoutMs = resolveStartupReadinessTimeoutMs(options);
  const onTimeout = typeof options.onTimeout === 'function' ? options.onTimeout : () => {};
  const getTimeoutDetails = typeof options.getTimeoutDetails === 'function'
    ? options.getTimeoutDetails
    : () => ({});
  let state = 'opening';
  let error = null;
  let completedSteps = 0;
  let aborted = false;
  const callbacks = [];

  const timer = setTimeout(() => {
    const details = getTimeoutDetails() || {};
    const timeoutError = new Error(`SQLite não ficou pronto em ${timeoutMs} ms.`);
    timeoutError.code = 'SQLITE_STARTUP_TIMEOUT';
    timeoutError.stage = details.stage || 'database-startup';
    timeoutError.timeoutMs = timeoutMs;
    timeoutError.logicalCancelOnly = true;
    timeoutError.initializationStage = details.initializationStage || null;
    timeoutError.pendingSqlOperations = details.pendingSqlOperations;
    timeoutError.pendingSqlSnapshot = details.pendingSqlSnapshot || [];
    if (details.cause) timeoutError.cause = details.cause;
    onTimeout(timeoutError);
    fail(timeoutError);
  }, timeoutMs);

  function flushCallbacks() {
    while (callbacks.length) {
      const callback = callbacks.shift();
      try {
        callback(error);
      } catch (callbackError) {
        console.error('Erro em callback de prontidão do banco:', callbackError);
      }
    }
  }

  function fail(failure) {
    if (state === 'ready' || state === 'failed') return false;
    error = failure instanceof Error ? failure : new Error(String(failure));
    state = 'failed';
    aborted = true;
    clearTimeout(timer);
    flushCallbacks();
    return true;
  }

  function markConnectionOpen() {
    if (state !== 'opening') return false;
    state = 'initializing';
    return true;
  }

  function completeInitializationStep(stepError) {
    if (state !== 'initializing') return false;
    if (stepError) return fail(stepError);

    completedSteps += 1;
    if (completedSteps === expectedSteps) {
      state = 'ready';
      clearTimeout(timer);
      flushCallbacks();
    }
    return true;
  }

  function whenReady(callback) {
    if (typeof callback !== 'function') return;
    if (state === 'ready' || state === 'failed') {
      callback(error);
      return;
    }
    callbacks.push(callback);
  }

  function isAborted() {
    return aborted || state === 'failed';
  }

  return {
    completeInitializationStep,
    fail,
    getError: () => error,
    getState: () => state,
    getTimeoutMs: () => timeoutMs,
    isAborted,
    isReady: () => state === 'ready',
    markConnectionOpen,
    whenReady
  };
}

function classifySqlKind(sql) {
  const text = String(sql || '').trim();
  if (!text) return 'unknown';
  const match = text.match(/^([A-Za-z]+)/);
  return match ? match[1].toUpperCase() : 'unknown';
}

function createStartupTaskTracker() {
  let pending = 0;
  let generation = 0;
  let nextOpId = 1;
  let idleCheckScheduled = false;
  const idleWaiters = [];
  const pendingOps = new Map();

  function flushIdleWaiters() {
    while (idleWaiters.length) {
      idleWaiters.shift()();
    }
  }

  function scheduleIdleCheck() {
    if (!idleWaiters.length || idleCheckScheduled) return;
    idleCheckScheduled = true;

    setImmediate(() => {
      idleCheckScheduled = false;
      if (pending !== 0) return;

      const observedGeneration = generation;
      idleCheckScheduled = true;
      setImmediate(() => {
        idleCheckScheduled = false;
        if (pending === 0 && generation === observedGeneration) {
          flushIdleWaiters();
          return;
        }
        scheduleIdleCheck();
      });
    });
  }

  function beginTask(meta = {}) {
    const id = nextOpId++;
    pending += 1;
    generation += 1;
    let completed = false;
    pendingOps.set(id, {
      id,
      method: meta.method || 'unknown',
      stage: meta.stage || null,
      sqlKind: meta.sqlKind || classifySqlKind(meta.sql),
      callerCallbackProvided: meta.callerCallbackProvided !== false,
      startedAt: Date.now()
    });

    return function completeTask() {
      if (completed) return false;
      completed = true;
      pending -= 1;
      generation += 1;
      pendingOps.delete(id);
      scheduleIdleCheck();
      return true;
    };
  }

  function trackPromise(promise, meta = {}) {
    const completeTask = beginTask({
      method: 'promise',
      sqlKind: 'PROMISE',
      stage: meta.stage || meta.name || null
    });
    return Promise.resolve(promise).then(
      (value) => {
        completeTask();
        return value;
      },
      (error) => {
        completeTask();
        throw error;
      }
    );
  }

  function whenIdle() {
    return new Promise((resolve) => {
      idleWaiters.push(resolve);
      scheduleIdleCheck();
    });
  }

  function getPendingSnapshot() {
    const now = Date.now();
    return Array.from(pendingOps.values()).map((op) => ({
      id: op.id,
      method: op.method,
      stage: op.stage,
      sqlKind: op.sqlKind,
      callerCallbackProvided: op.callerCallbackProvided,
      ageMs: Math.max(0, now - op.startedAt)
    }));
  }

  return {
    beginTask,
    classifySqlKind,
    getPendingCount: () => pending,
    getPendingSnapshot,
    trackPromise,
    whenIdle
  };
}

function completeInitializationWhenIdle(readiness, taskTracker, onReady) {
  return taskTracker.whenIdle().then(() => {
    if (readiness.getState() !== 'initializing') return false;
    const completed = readiness.completeInitializationStep();
    if (completed && readiness.isReady() && typeof onReady === 'function') {
      onReady();
    }
    return completed;
  });
}

function trackRequiredInitializationTask(readiness, taskTracker, task, onFailure, meta = {}) {
  return taskTracker.trackPromise(task, meta).catch((error) => {
    if (typeof onFailure === 'function') {
      onFailure(error);
    } else if (readiness.getState() === 'opening' || readiness.getState() === 'initializing') {
      readiness.fail(error);
    }
  });
}

function runWhenDatabaseReady(database, onReady, onFailure) {
  if (!database || typeof database.whenReady !== 'function') {
    throw new TypeError('Database readiness callback is required.');
  }
  if (typeof onReady !== 'function' || typeof onFailure !== 'function') {
    throw new TypeError('Database readiness handlers must be functions.');
  }

  return database.whenReady((error) => {
    if (error) {
      onFailure(error, error.stage || 'database-readiness');
      return;
    }
    Promise.resolve()
      .then(onReady)
      .catch((startupError) => {
        onFailure(startupError, startupError.stage || 'backend-startup');
      });
  });
}

async function runOptionalStartupStep(task) {
  if (typeof task !== 'function') {
    throw new TypeError('Optional startup task must be a function.');
  }
  try {
    return { state: 'completed', value: await task() };
  } catch (error) {
    return { state: 'unavailable', error };
  }
}

function createStartupStageRecorder(options = {}) {
  const logEvent = typeof options.logEvent === 'function' ? options.logEvent : () => {};
  const getPendingCount = typeof options.getPendingCount === 'function'
    ? options.getPendingCount
    : () => 0;
  const getStartupId = typeof options.getStartupId === 'function'
    ? options.getStartupId
    : () => null;
  const active = new Map();

  function start(stage, details = {}) {
    const startedAt = Date.now();
    active.set(stage, startedAt);
    logEvent(`${stage}_START`, {
      startupId: getStartupId(),
      stage,
      startedAt,
      pendingSqlOperations: getPendingCount(),
      ...details
    });
    return startedAt;
  }

  function end(stage, details = {}) {
    const startedAt = active.get(stage) || Date.now();
    active.delete(stage);
    const endedAt = Date.now();
    logEvent(`${stage}_END`, {
      startupId: getStartupId(),
      stage,
      startedAt,
      endedAt,
      durationMs: Math.max(0, endedAt - startedAt),
      pendingSqlOperations: getPendingCount(),
      ...details
    });
    return endedAt - startedAt;
  }

  function fail(stage, error, details = {}) {
    const startedAt = active.get(stage) || Date.now();
    active.delete(stage);
    const endedAt = Date.now();
    const payload = {
      startupId: getStartupId(),
      stage,
      startedAt,
      endedAt,
      durationMs: Math.max(0, endedAt - startedAt),
      pendingSqlOperations: getPendingCount(),
      errorCode: error && error.code,
      errorMessage: error && error.message,
      ...details
    };
    logEvent('DATABASE_ERROR', payload);
    return payload;
  }

  return { start, end, fail };
}

function retrySqliteOperation(options = {}) {
  const {
    execute,
    isAborted = () => false,
    deadlineAt = Number.POSITIVE_INFINITY,
    maxAttempts = SQLITE_BUSY_RETRY_LIMIT,
    onRetry
  } = options;

  if (typeof execute !== 'function') {
    return Promise.reject(new TypeError('retrySqliteOperation requires execute().'));
  }

  return new Promise((resolve, reject) => {
    let attempt = 0;

    function attemptOnce() {
      if (isAborted()) {
        const abortError = new Error('Startup SQLite abortado antes do retry.');
        abortError.code = 'SQLITE_STARTUP_ABORTED';
        reject(abortError);
        return;
      }
      if (Date.now() >= deadlineAt) {
        const deadlineError = new Error('Prazo global do startup esgotado antes do retry SQLite.');
        deadlineError.code = 'SQLITE_STARTUP_DEADLINE';
        deadlineError.logicalCancelOnly = true;
        reject(deadlineError);
        return;
      }

      attempt += 1;
      Promise.resolve()
        .then(() => execute(attempt))
        .then(resolve, (error) => {
          const contention = classifySqliteContention(error);
          if (!contention || attempt >= maxAttempts || isAborted() || Date.now() >= deadlineAt) {
            if (error && contention && !error.sqliteContention) {
              error.sqliteContention = contention;
            }
            reject(error);
            return;
          }

          const delayMs = Math.min(
            computeRetryDelayMs(attempt),
            Math.max(0, deadlineAt - Date.now())
          );
          if (typeof onRetry === 'function') {
            onRetry({
              attempt,
              delayMs,
              contention,
              errorCode: error && error.code,
              errorMessage: error && error.message
            });
          }
          setTimeout(attemptOnce, delayMs);
        });
    }

    attemptOnce();
  });
}

module.exports = {
  STARTUP_READINESS_TIMEOUT_MS,
  DEFAULT_STARTUP_READINESS_TIMEOUT_MS,
  SQLITE_BUSY_RETRY_LIMIT,
  SQLITE_BUSY_RETRY_BASE_DELAY_MS,
  SQLITE_BUSY_RETRY_MAX_DELAY_MS,
  classifySqlKind,
  classifySqliteContention,
  completeInitializationWhenIdle,
  computeRetryDelayMs,
  createDatabaseReadiness,
  createStartupStageRecorder,
  createStartupTaskTracker,
  isRetryableSqliteContention,
  resolveStartupReadinessTimeoutMs,
  retrySqliteOperation,
  runOptionalStartupStep,
  runWhenDatabaseReady,
  trackRequiredInitializationTask
};
