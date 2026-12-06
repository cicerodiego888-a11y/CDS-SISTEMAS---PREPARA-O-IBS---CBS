'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const sqlite3 = require('sqlite3').verbose();

const {
  createDatabaseReadiness,
  createStartupTaskTracker,
  completeInitializationWhenIdle,
  runOptionalStartupStep
} = require('../../backend/databaseReadiness');
const {
  MIP_HYDRATION_TIMEOUT_MS,
  hidratarFlagDoBanco
} = require('../../backend/motores/produto-identidade/config/produtoIdentidadeFlags');
const { executarMigracaoF12Policy } = require('../../backend/lib/migracaoF12Policy');
const { logStartupEvent } = require('../../backend/startupDiagnostics');

function criarFixtureReal(nome) {
  const diretorio = fs.mkdtempSync(path.join(os.tmpdir(), `cds-startup-fixture-${nome}-`));
  const caminho = path.join(diretorio, 'mercadao-test.db');
  return { diretorio, caminho };
}

function abrirSqlite(caminho, busyTimeoutMs = 300) {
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

function buscar(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (error, row) => (error ? reject(error) : resolve(row)));
  });
}

function consultar(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (error, rows) => (error ? reject(error) : resolve(rows || [])));
  });
}

function fechar(db) {
  return new Promise((resolve, reject) => {
    db.close((error) => (error ? reject(error) : resolve()));
  });
}

async function removerFixture(diretorio) {
  await new Promise((resolve) => setImmediate(resolve));
  fs.rmSync(diretorio, { recursive: true, force: true });
}

test('SQLite real: abertura, run/all/get, callbacks obrigatorios e drenagem da fila', async () => {
  const fixture = criarFixtureReal('readiness');
  let db;
  try {
    db = await abrirSqlite(fixture.caminho);
    await executar(db, 'CREATE TABLE configuracoes (chave TEXT PRIMARY KEY, valor TEXT)');
    await executar(db, 'INSERT INTO configuracoes (chave, valor) VALUES (?, ?)', ['teste', 'ok']);

    const readiness = createDatabaseReadiness({ expectedSteps: 1, timeoutMs: 1000 });
    const tracker = createStartupTaskTracker();
    readiness.markConnectionOpen();

    const metodos = {};
    for (const metodo of ['run', 'all', 'get']) {
      const original = db[metodo];
      db[metodo] = function metodoRastreado(...args) {
        const completar = tracker.beginTask();
        const callbackIndex = args.length - 1;
        const callback = args[callbackIndex];
        if (typeof callback !== 'function') {
          args.push(function callbackRastreado() {
            completar();
          });
        } else {
          args[callbackIndex] = function callbackRastreado(...callbackArgs) {
            try {
              return callback.apply(this, callbackArgs);
            } finally {
              completar();
            }
          };
        }
        metodos[metodo] = (metodos[metodo] || 0) + 1;
        return original.apply(this, args);
      };
    }

    await executar(db, 'CREATE TABLE itens (id INTEGER PRIMARY KEY, nome TEXT)');
    await executar(db, 'INSERT INTO itens (nome) VALUES (?)', ['real']);
    const linhas = await consultar(db, 'SELECT nome FROM itens');
    const linha = await buscar(db, 'SELECT valor FROM configuracoes WHERE chave = ?', ['teste']);

    assert.deepEqual(linhas, [{ nome: 'real' }]);
    assert.deepEqual(linha, { valor: 'ok' });
    assert.equal(metodos.run, 2);
    assert.equal(metodos.all, 1);
    assert.equal(metodos.get, 1);

    let readyEvents = 0;
    const completion = completeInitializationWhenIdle(readiness, tracker, () => {
      readyEvents += 1;
    });
    await completion;
    assert.equal(readiness.isReady(), true);
    assert.equal(readyEvents, 1);
  } finally {
    if (db) await fechar(db).catch(() => {});
    await removerFixture(fixture.diretorio);
  }
});

test('SQLite real: falha obrigatoria impede DATABASE_READY prematuramente', async () => {
  const fixture = criarFixtureReal('failure');
  let db;
  try {
    db = await abrirSqlite(fixture.caminho);
    const readiness = createDatabaseReadiness({ expectedSteps: 1, timeoutMs: 1000 });
    const tracker = createStartupTaskTracker();
    readiness.markConnectionOpen();

    const originalRun = db.run;
    db.run = function runRastreado(...args) {
      const completar = tracker.beginTask();
      const callbackIndex = args.length - 1;
      const callback = args[callbackIndex];
      args[callbackIndex] = function callbackRastreado(error) {
        try {
          if (error) readiness.fail(error);
          if (typeof callback === 'function') return callback.apply(this, arguments);
        } finally {
          completar();
        }
      };
      return originalRun.apply(this, args);
    };

    let readyEvents = 0;
    await new Promise((resolve, reject) => {
      db.run('SELECT * FROM tabela_inexistente', (error) => (error ? reject(error) : resolve()));
    }).catch((error) => {
      assert.match(error.message, /no such table/i);
    });

    const completion = completeInitializationWhenIdle(readiness, tracker, () => {
      readyEvents += 1;
    });
    await completion;
    assert.equal(readiness.isReady(), false);
    assert.equal(readiness.getState(), 'failed');
    assert.equal(readyEvents, 0);
  } finally {
    if (db) await fechar(db).catch(() => {});
    await removerFixture(fixture.diretorio);
  }
});

test('MIP real: consulta concluida, rejeitada e ausencia de callback', async () => {
  const fixture = criarFixtureReal('mip');
  let db;
  try {
    db = await abrirSqlite(fixture.caminho);
    await executar(db, 'CREATE TABLE configuracoes (chave TEXT PRIMARY KEY, valor TEXT)');

    const concluida = await hidratarFlagDoBanco(db, { timeoutMs: 100 });
    assert.equal(typeof concluida, 'boolean');

    await executar(db, "INSERT INTO configuracoes (chave, valor) VALUES ('produto_identidade_enabled', '1')");
    assert.equal(await hidratarFlagDoBanco(db, { timeoutMs: 100 }), true);

    await executar(db, 'DROP TABLE configuracoes');
    await assert.rejects(
      hidratarFlagDoBanco(db, { timeoutMs: 100 }),
      (error) => /no such table/i.test(error.message)
    );

    await assert.rejects(
      hidratarFlagDoBanco({ get() {} }, { timeoutMs: 10 }),
      (error) => error.code === 'MIP_HYDRATION_TIMEOUT'
    );
  } finally {
    if (db) await fechar(db).catch(() => {});
    await removerFixture(fixture.diretorio);
  }
});

test('MIP timeout padrao 3000 ms e callback tardio nao alteram o estado', async (context) => {
  context.timeout = 5000;
  const previousEnv = process.env.PRODUTO_IDENTIDADE_ENABLED;
  process.env.PRODUTO_IDENTIDADE_ENABLED = '0';
  let callbackTardio;
  const startedAt = Date.now();

  try {
    await assert.rejects(
      hidratarFlagDoBanco({
        get(_sql, _params, callback) {
          callbackTardio = callback;
        }
      }),
      (error) => (
        error.code === 'MIP_HYDRATION_TIMEOUT'
        && error.timeoutMs === MIP_HYDRATION_TIMEOUT_MS
      )
    );
    const elapsed = Date.now() - startedAt;
    assert.ok(elapsed >= 2900, `timeout expirou cedo em ${elapsed} ms`);
    callbackTardio(null, { valor: '1' });
  } finally {
    if (previousEnv === undefined) delete process.env.PRODUTO_IDENTIDADE_ENABLED;
    else process.env.PRODUTO_IDENTIDADE_ENABLED = previousEnv;
  }
});

test('HTTP real efemero: MIP indisponivel continua, listen executa e HTTP recebe resposta', async () => {
  const fixture = criarFixtureReal('http');
  let db;
  let server;
  try {
    db = await abrirSqlite(fixture.caminho);
    await executar(db, 'CREATE TABLE configuracoes (chave TEXT PRIMARY KEY, valor TEXT)');

    const mipResult = await runOptionalStartupStep(async () => {
      await hidratarFlagDoBanco({
        get(_sql, _params, callback) {
          setImmediate(() => callback(new Error('MIP indisponivel')));
        }
      }, { timeoutMs: 100 });
      return { enabled: true };
    });
    assert.equal(mipResult.state, 'unavailable');
    const mipState = mipResult.state === 'completed' ? 'hydrated' : 'unavailable';

    const listeningEvents = [];
    server = http.createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: true, mipState }));
    });

    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    assert.equal(typeof address.port, 'number');

    const payload = logStartupEvent('HTTP_LISTENING', {
      stage: 'http-listen',
      port: address.port,
      mipState
    });
    listeningEvents.push(payload);
    assert.equal(listeningEvents[0].mipState, 'unavailable');

    const responseBody = await new Promise((resolve, reject) => {
      http.get({
        hostname: '127.0.0.1',
        port: address.port,
        path: '/startup-readiness-fixture',
        timeout: 1000
      }, (response) => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => { body += chunk; });
        response.on('end', () => resolve({ status: response.statusCode, body }));
      }).on('error', reject);
    });
    assert.equal(responseBody.status, 200);
    assert.deepEqual(JSON.parse(responseBody.body), { ok: true, mipState: 'unavailable' });
  } finally {
    if (server) await new Promise((resolve) => server.close(() => resolve()));
    if (db) await fechar(db).catch(() => {});
    await removerFixture(fixture.diretorio);
  }
});

async function prepararTabelaF12(db) {
  await executar(db, 'CREATE TABLE IF NOT EXISTS caixas (id INTEGER PRIMARY KEY, nome TEXT)');
  await executar(db, `CREATE TABLE IF NOT EXISTS configuracoes (
    chave TEXT PRIMARY KEY,
    valor TEXT,
    tipo TEXT,
    descricao TEXT,
    updated_at TEXT
  )`);
}

test('F12 real: inicial, falha parcial, retry, marcadores e idempotencia', async () => {
  const fixture = criarFixtureReal('f12-recovery');
  let db;
  try {
    db = await abrirSqlite(fixture.caminho);
    await prepararTabelaF12(db);

    const primeira = await executarMigracaoF12Policy(db);
    assert.equal(primeira.sucesso, true);
    let colunas = await consultar(db, 'PRAGMA table_info(caixas)');
    assert.ok(colunas.some((coluna) => coluna.name === 'f12_ativo'));

    let marcadorControle = await buscar(
      db,
      "SELECT valor FROM configuracoes WHERE chave = 'migracao_f12_controle_v1'"
    );
    let marcadorGlobal = await buscar(
      db,
      "SELECT valor FROM configuracoes WHERE chave = 'migracao_f12_global_ativo_v1'"
    );
    assert.equal(marcadorControle.valor, '1');
    assert.equal(marcadorGlobal, undefined);

    await executar(db, "DELETE FROM configuracoes WHERE chave = 'migracao_f12_controle_v1'");
    await executar(db, `CREATE TRIGGER falha_f12_parcial
      BEFORE INSERT ON configuracoes
      WHEN NEW.chave = 'f12_escopo_admin'
      BEGIN
        SELECT RAISE(ABORT, 'interrupcao controlada F12');
      END`);

    await assert.rejects(
      executarMigracaoF12Policy(db),
      /interrupcao controlada F12|f12_escopo_admin/i
    );
    marcadorControle = await buscar(
      db,
      "SELECT valor FROM configuracoes WHERE chave = 'migracao_f12_controle_v1'"
    );
    assert.equal(marcadorControle, undefined);

    await executar(db, 'DROP TRIGGER falha_f12_parcial');
    const retry = await executarMigracaoF12Policy(db);
    assert.equal(retry.sucesso, true);

    marcadorControle = await buscar(
      db,
      "SELECT valor FROM configuracoes WHERE chave = 'migracao_f12_controle_v1'"
    );
    assert.equal(marcadorControle.valor, '1');

    const segunda = await executarMigracaoF12Policy(db);
    assert.equal(segunda.sucesso, true);
    assert.equal(segunda.modelo.jaMigrado, true);
    colunas = await consultar(db, 'PRAGMA table_info(caixas)');
    assert.equal(colunas.filter((coluna) => coluna.name === 'f12_ativo').length, 1);
  } finally {
    if (db) await fechar(db).catch(() => {});
    await removerFixture(fixture.diretorio);
  }
});

test('F12 real: duas conexoes independentes executam concurrentemente e sao idempotentes', async () => {
  const fixture = criarFixtureReal('f12-concurrency');
  let db1;
  let db2;
  try {
    db1 = await abrirSqlite(fixture.caminho, 1000);
    await prepararTabelaF12(db1);
    db2 = await abrirSqlite(fixture.caminho, 1000);

    const [primeiro, segundo] = await Promise.all([
      executarMigracaoF12Policy(db1),
      executarMigracaoF12Policy(db2)
    ]);
    assert.equal(primeiro.sucesso, true);
    assert.equal(segundo.sucesso, true);

    const marcador = await buscar(
      db1,
      "SELECT COUNT(*) AS total FROM configuracoes WHERE chave = 'migracao_f12_controle_v1' AND valor = '1'"
    );
    assert.equal(marcador.total, 1);
  } finally {
    if (db1) await fechar(db1).catch(() => {});
    if (db2) await fechar(db2).catch(() => {});
    await removerFixture(fixture.diretorio);
  }
});

test('F12 real: bloqueio SQLite falha por busy e reexecucao apos liberar escreve com sucesso', async () => {
  const fixture = criarFixtureReal('f12-busy');
  let dbLocked;
  let dbRetry;
  try {
    dbLocked = await abrirSqlite(fixture.caminho, 100);
    await prepararTabelaF12(dbLocked);
    dbRetry = await abrirSqlite(fixture.caminho, 50);

    await executar(dbLocked, 'BEGIN IMMEDIATE');
    await assert.rejects(
      executarMigracaoF12Policy(dbRetry),
      /SQLITE_BUSY|database is locked|busy/i
    );
    await executar(dbLocked, 'COMMIT');

    const retry = await executarMigracaoF12Policy(dbRetry);
    assert.equal(retry.sucesso, true);
  } finally {
    if (dbLocked) await fechar(dbLocked).catch(() => {});
    if (dbRetry) await fechar(dbRetry).catch(() => {});
    await removerFixture(fixture.diretorio);
  }
});
