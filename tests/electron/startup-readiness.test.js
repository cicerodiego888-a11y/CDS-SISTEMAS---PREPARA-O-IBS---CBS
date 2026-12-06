'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const test = require('node:test');
const {
  STARTUP_READINESS_TIMEOUT_MS,
  createDatabaseReadiness,
  createStartupTaskTracker,
  completeInitializationWhenIdle,
  trackRequiredInitializationTask,
  runOptionalStartupStep,
  runWhenDatabaseReady
} = require('../../backend/databaseReadiness');
const { executarMigracaoF12Policy } = require('../../backend/lib/migracaoF12Policy');
const {
  normalizarProdutosCategoriaEspecial
} = require('../../backend/services/categorias/normalizacaoProdutosCategoriaEspecial');
const {
  migrarStatusDocumentos
} = require('../../backend/motores/central-entradas/services/CentralStatusMigracaoService');
const {
  hidratarFlagDoBanco
} = require('../../backend/motores/produto-identidade/config/produtoIdentidadeFlags');
const {
  setProdutoIdentidadeEnabled,
  isProdutoIdentidadeEnabled
} = require('../../backend/motores/produto-identidade/config/produtoIdentidadeFlags');
const {
  aguardarBackendPronto,
  carregarJanelaComDiagnostico
} = require('../../electron-load-lifecycle');

test('database readiness resolves only after open and all initialization checkpoints', async () => {
  const readiness = createDatabaseReadiness({ expectedSteps: 2, timeoutMs: 200 });
  const result = new Promise((resolve) => readiness.whenReady(resolve));

  assert.equal(readiness.markConnectionOpen(), true);
  assert.equal(readiness.completeInitializationStep(), true);
  assert.equal(readiness.isReady(), false);
  assert.equal(readiness.completeInitializationStep(), true);
  assert.equal(await result, null);
  assert.equal(readiness.isReady(), true);
});

test('SQLite open failure rejects readiness and remains available to later consumers', async () => {
  const readiness = createDatabaseReadiness({ expectedSteps: 2, timeoutMs: 200 });
  const openError = Object.assign(new Error('cannot open database'), { code: 'SQLITE_CANTOPEN' });
  let callbackCount = 0;
  const result = new Promise((resolve) => readiness.whenReady((error) => {
    callbackCount += 1;
    resolve(error);
  }));

  assert.equal(readiness.fail(openError), true);
  assert.equal(await result, openError);
  assert.equal(readiness.isReady(), false);
  readiness.whenReady((error) => {
    callbackCount += 1;
    assert.equal(error, openError);
  });
  assert.equal(callbackCount, 2);
});

test('initialization errors cannot be overwritten by a later successful checkpoint', async () => {
  const readiness = createDatabaseReadiness({ expectedSteps: 2, timeoutMs: 200 });
  readiness.markConnectionOpen();
  const result = new Promise((resolve) => readiness.whenReady(resolve));
  const initError = Object.assign(new Error('PRAGMA failed'), { code: 'SQLITE_BUSY' });

  readiness.completeInitializationStep(initError);
  readiness.completeInitializationStep();
  assert.equal(await result, initError);
  assert.equal(readiness.getState(), 'failed');
});

test('readiness settles once and times out instead of waiting indefinitely', async () => {
  const readiness = createDatabaseReadiness({ expectedSteps: 1, timeoutMs: 10 });
  const result = new Promise((resolve) => readiness.whenReady(resolve));
  const timeoutError = await result;

  assert.equal(timeoutError.code, 'SQLITE_STARTUP_TIMEOUT');
  assert.equal(timeoutError.stage, 'database-startup');
  assert.equal(readiness.fail(new Error('late error')), false);
  assert.equal(readiness.markConnectionOpen(), false);
});

test('database and Electron startup barriers allow SQLite busy timeout to finish', () => {
  assert.ok(STARTUP_READINESS_TIMEOUT_MS > 30000);
});

test('HTTP startup must not listen when database readiness fails', async () => {
  const readiness = createDatabaseReadiness({ expectedSteps: 1, timeoutMs: 200 });
  const server = { listenCalled: false };
  const database = { whenReady: readiness.whenReady };
  const startupErrorPromise = new Promise((resolve) => {
    runWhenDatabaseReady(
      database,
      () => { server.listenCalled = true; },
      resolve
    );
  });
  const openError = Object.assign(new Error('open failed'), { code: 'SQLITE_CANTOPEN' });
  readiness.fail(openError);

  assert.equal(server.listenCalled, false);
  assert.equal(await startupErrorPromise, openError);
});

test('HTTP startup continues only after every database initialization checkpoint', async () => {
  const readiness = createDatabaseReadiness({ expectedSteps: 2, timeoutMs: 200 });
  const database = { whenReady: readiness.whenReady };
  const server = { listenCalled: false };
  const listeningPromise = new Promise((resolve, reject) => {
    runWhenDatabaseReady(
      database,
      () => {
        server.listenCalled = true;
        resolve();
      },
      reject
    );
  });

  readiness.markConnectionOpen();
  readiness.completeInitializationStep();
  await Promise.resolve();
  assert.equal(server.listenCalled, false);
  readiness.completeInitializationStep();
  await listeningPromise;
  assert.equal(server.listenCalled, true);
});

test('HTTP startup is blocked when a required pre-listen Promise rejects', async () => {
  const readiness = createDatabaseReadiness({ expectedSteps: 1, timeoutMs: 200 });
  const server = { listenCalled: false };
  const failure = new Error('required startup promise failed');
  const startupError = new Promise((resolve) => {
    runWhenDatabaseReady(
      { whenReady: readiness.whenReady },
      async () => {
        await Promise.reject(failure);
        server.listenCalled = true;
      },
      resolve
    );
  });

  readiness.markConnectionOpen();
  readiness.completeInitializationStep();
  assert.equal(await startupError, failure);
  assert.equal(server.listenCalled, false);
});

test('Electron observes backend startup failure before listening', async () => {
  const server = new EventEmitter();
  server.listening = false;
  const startupError = Object.assign(new Error('database open failed'), {
    code: 'SQLITE_CANTOPEN',
    stage: 'sqlite-open'
  });
  server.startupPromise = Promise.reject(startupError);

  await assert.rejects(
    aguardarBackendPronto(server, { timeoutMs: 100 }),
    (error) => error === startupError
  );
});

test('Electron reports backend closure before readiness', async () => {
  const server = new EventEmitter();
  server.listening = false;
  const waiting = aguardarBackendPronto(server, { timeoutMs: 100 });
  server.emit('close');

  await assert.rejects(
    waiting,
    (error) => error.code === 'BACKEND_CLOSED_BEFORE_READY'
      && error.stage === 'backend-readiness'
  );
});

test('Electron startup wait has a bounded timeout', async () => {
  const server = new EventEmitter();
  server.listening = false;

  await assert.rejects(
    aguardarBackendPronto(server, { timeoutMs: 10 }),
    (error) => error.code === 'BACKEND_LISTEN_TIMEOUT'
      && error.stage === 'backend-readiness'
  );
});

function criarJanelaMock() {
  const webContents = new EventEmitter();
  return {
    webContents,
    loadURL: () => Promise.resolve()
  };
}

test('Electron logs a successful backend-ready page load', async () => {
  const window = criarJanelaMock();
  const events = [];
  const loading = carregarJanelaComDiagnostico(window, 'http://127.0.0.1:3001/login?modulo=erp', {
    timeoutMs: 100,
    log: (event, details) => events.push({ event, details })
  });
  window.webContents.emit('did-finish-load');

  await loading;
  assert.deepEqual(events.map((entry) => entry.event), ['WINDOW_LOAD_START', 'WINDOW_LOAD_FINISHED']);
});

test('Electron reports did-fail-load after backend readiness with Chromium details', async () => {
  const window = criarJanelaMock();
  const events = [];
  const loading = carregarJanelaComDiagnostico(window, 'http://127.0.0.1:3001/login', {
    timeoutMs: 100,
    log: (event, details) => events.push({ event, details })
  });
  window.webContents.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', 'http://127.0.0.1:3001/login', true);

  await assert.rejects(loading, (error) => (
    error.code === 'ELECTRON_DID_FAIL_LOAD'
    && error.errorCode === -105
    && error.stage === 'page-load'
  ));
  assert.equal(events[1].event, 'WINDOW_LOAD_FAILED');
  assert.equal(events[1].details.errorDescription, 'ERR_NAME_NOT_RESOLVED');
});

test('Electron records resource failures without misclassifying the loaded page', async () => {
  const window = criarJanelaMock();
  const events = [];
  const loading = carregarJanelaComDiagnostico(window, 'http://127.0.0.1:3001/login', {
    timeoutMs: 100,
    log: (event, details) => events.push({ event, details })
  });
  window.webContents.emit('did-fail-load', {}, -6, 'ERR_FILE_NOT_FOUND', 'http://127.0.0.1:3001/css/login.css', false);
  window.webContents.emit('did-finish-load');
  window.webContents.emit('did-fail-load', {}, -6, 'ERR_FILE_NOT_FOUND', 'http://127.0.0.1:3001/js/late-resource.js', false);

  await loading;
  assert.equal(events.filter((entry) => entry.event === 'WINDOW_RESOURCE_LOAD_FAILED').length, 2);
  assert.ok(events.some((entry) => entry.event === 'WINDOW_LOAD_FINISHED'));
});

test('Electron distinguishes an authentication failure after the page loaded', async () => {
  const window = criarJanelaMock();
  const events = [];
  const loading = carregarJanelaComDiagnostico(window, 'http://127.0.0.1:3001/login', {
    timeoutMs: 100,
    log: (event, details) => events.push({ event, details })
  });
  window.webContents.emit('did-finish-load');
  window.webContents.emit(
    'console-message',
    {},
    2,
    '[CDS-LOGIN-DIAG] AUTH_REQUEST_FAILED {"endpoint":"/api/auth/login","status":503}',
    1,
    'http://127.0.0.1:3001/shared/js/login.js'
  );

  await loading;
  const authFailure = events.find((entry) => entry.event === 'WINDOW_AUTH_REQUEST_FAILED');
  assert.deepEqual(authFailure.details, {
    endpoint: 'auth/login',
    status: 503,
    pageLoaded: true
  });
});

test('Electron reports a real page-load timeout without increasing its configured duration', async () => {
  const window = criarJanelaMock();
  const events = [];
  const loading = carregarJanelaComDiagnostico(window, 'http://127.0.0.1:3001/login', {
    timeoutMs: 10,
    log: (event, details) => events.push({ event, details })
  });

  await assert.rejects(loading, (error) => (
    error.code === 'ELECTRON_LOAD_TIMEOUT'
    && error.stage === 'page-load'
    && /10 ms/.test(error.message)
  ));
  assert.equal(events[1].event, 'WINDOW_LOAD_TIMEOUT');
  assert.equal(events[1].details.timeoutMs, 10);
});

test('database readiness waits for required tasks and outstanding SQL callbacks', async () => {
  const readiness = createDatabaseReadiness({ expectedSteps: 1, timeoutMs: 200 });
  const tracker = createStartupTaskTracker();
  const completeSqlOperation = tracker.beginTask();
  const server = { listenCalled: false };
  let readyEvents = 0;
  readiness.markConnectionOpen();
  const listening = new Promise((resolve, reject) => {
    runWhenDatabaseReady(
      { whenReady: readiness.whenReady },
      () => {
        server.listenCalled = true;
        resolve();
      },
      reject
    );
  });

  const task = trackRequiredInitializationTask(readiness, tracker, Promise.resolve());
  const completion = completeInitializationWhenIdle(readiness, tracker, () => {
    readyEvents += 1;
  });
  await task;
  await Promise.resolve();

  assert.equal(readiness.isReady(), false);
  assert.equal(server.listenCalled, false);
  assert.equal(readyEvents, 0);
  completeSqlOperation();
  await completion;
  await listening;
  assert.equal(readiness.isReady(), true);
  assert.equal(server.listenCalled, true);
  assert.equal(readyEvents, 1);
});

test('a rejected required task fails readiness and never emits DATABASE_READY', async () => {
  const readiness = createDatabaseReadiness({ expectedSteps: 1, timeoutMs: 200 });
  const tracker = createStartupTaskTracker();
  const failure = new Error('category normalization failed');
  let readyEvents = 0;
  readiness.markConnectionOpen();

  const task = trackRequiredInitializationTask(
    readiness,
    tracker,
    normalizarProdutosCategoriaEspecial({
      all(_sql, _params, callback) {
        setImmediate(() => callback(failure));
      },
      run() {
        throw new Error('normalizer must not continue after a failed read');
      }
    }),
    (error) => readiness.fail(error)
  );
  const completion = completeInitializationWhenIdle(readiness, tracker, () => {
    readyEvents += 1;
  });

  await task;
  await completion;
  assert.equal(readiness.getState(), 'failed');
  assert.equal(readiness.getError(), failure);
  assert.equal(readyEvents, 0);
});

test('an asynchronous SQL callback error prevents the readiness checkpoint', async () => {
  const readiness = createDatabaseReadiness({ expectedSteps: 1, timeoutMs: 200 });
  const tracker = createStartupTaskTracker();
  const failure = new Error('async callback failed');
  let readyEvents = 0;
  let callbackCount = 0;
  readiness.markConnectionOpen();

  const task = trackRequiredInitializationTask(
    readiness,
    tracker,
    migrarStatusDocumentos({
      run(_sql, _params, callback) {
        const error = callbackCount++ === 0 ? failure : null;
        setImmediate(() => callback.call({ changes: 0 }, error));
      }
    }),
    (error) => readiness.fail(error)
  );
  const completion = completeInitializationWhenIdle(readiness, tracker, () => {
    readyEvents += 1;
  });

  await task;
  await completion;
  assert.equal(readiness.getError(), failure);
  assert.equal(readyEvents, 0);
});

test('concurrent readiness completion attempts emit the ready event only once', async () => {
  const readiness = createDatabaseReadiness({ expectedSteps: 1, timeoutMs: 200 });
  const tracker = createStartupTaskTracker();
  let readyEvents = 0;
  readiness.markConnectionOpen();

  await Promise.all([
    completeInitializationWhenIdle(readiness, tracker, () => { readyEvents += 1; }),
    completeInitializationWhenIdle(readiness, tracker, () => { readyEvents += 1; })
  ]);

  assert.equal(readiness.isReady(), true);
  assert.equal(readyEvents, 1);
});

test('startup task tracker waits for tasks enqueued while a SQL callback completes', async () => {
  const tracker = createStartupTaskTracker();
  const completeSqlOperation = tracker.beginTask();
  let idleResolved = false;
  const idle = tracker.whenIdle().then(() => { idleResolved = true; });

  const completeFollowup = tracker.beginTask();
  completeSqlOperation();
  assert.equal(completeSqlOperation(), false);
  await Promise.resolve();
  assert.equal(idleResolved, false);

  completeFollowup();
  await idle;
  assert.equal(idleResolved, true);
});

function criarBancoF12Mock({ falharEm, falharUmaVez = false } = {}) {
  let falhaConsumida = false;

  function concluir(callback, error, result, context) {
    setImmediate(() => callback.call(context || {}, error || null, result));
  }

  return {
    all(sql, _params, callback) {
      const rows = /PRAGMA table_info\(caixas\)/i.test(sql)
        ? [{ name: 'f12_ativo' }]
        : [];
      concluir(callback, null, rows);
    },
    get(sql, _params, callback) {
      if (/migracao_f12_controle_v1/.test(sql)) {
        return concluir(callback, null, { valor: '1' });
      }
      if (/migracao_f12_global_ativo_v1/.test(sql)) {
        return concluir(callback, null, null);
      }
      if (/modo_dashboard_fiscal/.test(sql)) {
        return concluir(callback, null, { valor: '1' });
      }
      return concluir(callback, null, null);
    },
    run(sql, _params, callback) {
      const parametroFala = Array.isArray(_params) && _params.includes(falharEm);
      const deveFalhar = falharEm && (sql.includes(falharEm) || parametroFala);
      const error = deveFalhar && (!falharUmaVez || !falhaConsumida)
        ? new Error('simulated F12 SQL failure')
        : null;
      if (error) falhaConsumida = true;
      concluir(callback, error, undefined, { changes: 1 });
    }
  };
}

test('F12 migration resolves only after its callbacks and propagates callback failures', async () => {
  await executarMigracaoF12Policy(criarBancoF12Mock());
  await assert.rejects(
    executarMigracaoF12Policy(criarBancoF12Mock({ falharEm: 'f12_politica' })),
    /simulated F12 SQL failure/
  );
});

test('concurrent F12 initialization attempts complete safely with simulated SQLite callbacks', async () => {
  const database = criarBancoF12Mock();
  const first = executarMigracaoF12Policy(database);
  const second = executarMigracaoF12Policy(database);
  assert.equal(first, second);
  const results = await Promise.all([first, second]);
  assert.equal(results.length, 2);
  assert.ok(results.every((result) => result.sucesso));
});

test('F12 migration can be retried after a simulated partial failure', async () => {
  const database = criarBancoF12Mock({
    falharEm: 'migracao_f12_global_ativo_v1',
    falharUmaVez: true
  });

  await assert.rejects(
    executarMigracaoF12Policy(database),
    /simulated F12 SQL failure/
  );
  const retryResult = await executarMigracaoF12Policy(database);
  assert.equal(retryResult.sucesso, true);
});

test('optional MIP flag hydration reports database errors instead of claiming success', async () => {
  const failure = new Error('simulated flag query failure');
  await assert.rejects(
    hidratarFlagDoBanco({
      get(_sql, _params, callback) {
        setImmediate(() => callback(failure));
      }
    }),
    (error) => error === failure
  );
});

test('optional startup task continues with an explicit unavailable state after rejection', async () => {
  const failure = new Error('MIP query failed');
  const result = await runOptionalStartupStep(() => Promise.reject(failure));

  assert.equal(result.state, 'unavailable');
  assert.equal(result.error, failure);
});

test('optional MIP timeout produces unavailable state for controlled startup continuation', async () => {
  const result = await runOptionalStartupStep(() => hidratarFlagDoBanco({
    get() {}
  }, { timeoutMs: 10 }));

  assert.equal(result.state, 'unavailable');
  assert.equal(result.error.code, 'MIP_HYDRATION_TIMEOUT');
});

test('optional startup task reports completion only after its work completes', async () => {
  let finished = false;
  const result = await runOptionalStartupStep(async () => {
    await new Promise((resolve) => setImmediate(resolve));
    finished = true;
    return { enabled: false };
  });

  assert.equal(finished, true);
  assert.equal(result.state, 'completed');
  assert.deepEqual(result.value, { enabled: false });
});
test('optional MIP flag hydration completes successfully after its query callback', async () => {
  const enabled = await hidratarFlagDoBanco({
    get(_sql, _params, callback) {
      setImmediate(() => callback(null, { valor: '1' }));
    }
  }, { timeoutMs: 100 });

  assert.equal(enabled, true);
});

test('optional MIP flag hydration times out when SQLite never calls back', async () => {
  await assert.rejects(
    hidratarFlagDoBanco({
      get() {}
    }, { timeoutMs: 10 }),
    (error) => error.code === 'MIP_HYDRATION_TIMEOUT'
      && error.stage === 'mip-hydration'
      && error.timeoutMs === 10
  );
});

test('late MIP callback after timeout cannot change the unavailable flag state', async () => {
  const previousEnv = process.env.PRODUTO_IDENTIDADE_ENABLED;
  process.env.PRODUTO_IDENTIDADE_ENABLED = '0';
  setProdutoIdentidadeEnabled(false);
  let queryCallback;

  try {
    await assert.rejects(
      hidratarFlagDoBanco({
        get(_sql, _params, callback) {
          queryCallback = callback;
        }
      }, { timeoutMs: 10 }),
      (error) => error.code === 'MIP_HYDRATION_TIMEOUT'
    );

    queryCallback(null, { valor: '1' });
    assert.equal(isProdutoIdentidadeEnabled(), false);
  } finally {
    if (previousEnv === undefined) delete process.env.PRODUTO_IDENTIDADE_ENABLED;
    else process.env.PRODUTO_IDENTIDADE_ENABLED = previousEnv;
    setProdutoIdentidadeEnabled(false);
  }
});
