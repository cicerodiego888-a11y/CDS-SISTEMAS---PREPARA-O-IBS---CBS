'use strict';

const STARTUP_READINESS_TIMEOUT_MS = 60000;

function createDatabaseReadiness(options = {}) {
  const expectedSteps = Number.isInteger(options.expectedSteps) && options.expectedSteps > 0
    ? options.expectedSteps
    : 1;
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
    ? options.timeoutMs
    : STARTUP_READINESS_TIMEOUT_MS;
  const onTimeout = typeof options.onTimeout === 'function' ? options.onTimeout : () => {};
  let state = 'opening';
  let error = null;
  let completedSteps = 0;
  const callbacks = [];

  const timer = setTimeout(() => {
    const timeoutError = new Error(`SQLite não ficou pronto em ${timeoutMs} ms.`);
    timeoutError.code = 'SQLITE_STARTUP_TIMEOUT';
    timeoutError.stage = 'database-startup';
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

  return {
    completeInitializationStep,
    fail,
    getError: () => error,
    getState: () => state,
    isReady: () => state === 'ready',
    markConnectionOpen,
    whenReady
  };
}

function createStartupTaskTracker() {
  let pending = 0;
  let generation = 0;
  let idleCheckScheduled = false;
  const idleWaiters = [];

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

  function beginTask() {
    pending += 1;
    generation += 1;
    let completed = false;

    return function completeTask() {
      if (completed) return false;
      completed = true;
      pending -= 1;
      generation += 1;
      scheduleIdleCheck();
      return true;
    };
  }

  function trackPromise(promise) {
    const completeTask = beginTask();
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

  return {
    beginTask,
    getPendingCount: () => pending,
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

function trackRequiredInitializationTask(readiness, taskTracker, task, onFailure) {
  return taskTracker.trackPromise(task).catch((error) => {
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

module.exports = {
  STARTUP_READINESS_TIMEOUT_MS,
  createDatabaseReadiness,
  createStartupTaskTracker,
  completeInitializationWhenIdle,
  runWhenDatabaseReady,
  runOptionalStartupStep,
  trackRequiredInitializationTask
};
