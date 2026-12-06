'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const vm = require('node:vm');
const test = require('node:test');

const root = path.join(__dirname, '..', '..');
const auditPath = path.join(root, 'electron-auditoria-rc3164.js');
const electronPath = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');

function carregarAuditoria(sess, logs) {
  const codigo = fs.readFileSync(auditPath, 'utf8');
  const module = { exports: {} };
  const sandboxConsole = {
    log: (...args) => logs.push({ level: 'log', args }),
    warn: (...args) => logs.push({ level: 'warn', args }),
    error: (...args) => logs.push({ level: 'error', args })
  };
  const sandbox = {
    module,
    exports: module.exports,
    __dirname: path.dirname(auditPath),
    console: sandboxConsole,
    require(id) {
      if (id === 'electron') return { app: {}, session: { defaultSession: sess } };
      return require(id);
    }
  };
  vm.runInNewContext(codigo, sandbox, { filename: auditPath });
  return module.exports;
}

test('RC3.16.5: limpa code cache com opções e só confirma após resolução', async () => {
  const chamadas = [];
  const logs = [];
  let resolverCodeCache;
  const sess = {
    clearCache() {
      chamadas.push('clearCache');
      return Promise.resolve();
    },
    clearCodeCaches(options) {
      chamadas.push({ metodo: 'clearCodeCaches', options });
      return new Promise((resolve) => { resolverCodeCache = resolve; });
    },
    clearStorageData() {
      chamadas.push('clearStorageData');
      return Promise.resolve();
    }
  };
  const { invalidarCachesSessao } = carregarAuditoria(sess, logs);

  const pending = invalidarCachesSessao();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(chamadas[0], 'clearCache');
  assert.equal(chamadas[1].metodo, 'clearCodeCaches');
  assert.deepEqual(Array.from(chamadas[1].options.urls), []);
  assert.equal(logs.some((entry) => (
    entry.args[1] === 'cachesInvalidated'
    && entry.args[2].clearCodeCaches === true
  )), false);

  resolverCodeCache();
  const resultado = await pending;
  assert.equal(resultado.clearCache, true);
  assert.equal(resultado.clearCodeCaches, true);
  assert.equal(resultado.clearStorageData, false);
  assert.equal(chamadas.includes('clearStorageData'), false);
});

test('RC3.16.5: rejeição registra erro completo e mantém clearCodeCaches falso', async () => {
  const failure = Object.assign(new Error('code cache rejected'), {
    code: 'ERR_CODE_CACHE'
  });
  const logs = [];
  const sess = {
    clearCache: () => Promise.resolve(),
    clearCodeCaches: (options) => {
      assert.deepEqual(Array.from(options.urls), []);
      return Promise.reject(failure);
    },
    clearStorageData: () => {
      throw new Error('clearStorageData must not be called');
    }
  };
  const { invalidarCachesSessao } = carregarAuditoria(sess, logs);

  const resultado = await invalidarCachesSessao();
  assert.equal(resultado.clearCache, true);
  assert.equal(resultado.clearCodeCaches, false);
  assert.equal(resultado.clearStorageData, false);
  assert.equal(logs.some((entry) => (
    entry.level === 'error'
    && entry.args[1] === 'clearCodeCaches falhou:'
    && entry.args[2] === failure
  )), true);
  assert.equal(logs.some((entry) => entry.args[1] === 'cachesInvalidated'
    && entry.args[2].clearCodeCaches === false), true);
});

test('Electron 22.3.27: clearCache e clearCodeCaches resolvem em sessão isolada', (context) => {
  if (!fs.existsSync(electronPath)) {
    context.skip('Electron 22.3.27 não está instalado neste workspace.');
    return;
  }

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cds-rc3165-electron-'));
  const scriptPath = path.join(tempDir, 'verify-electron-cache-api.js');
  const userDataPath = path.join(tempDir, 'user-data');
  const script = `
    const { app, session } = require('electron');
    app.setPath('userData', ${JSON.stringify(userDataPath)});
    app.whenReady().then(async () => {
      try {
        if (process.versions.electron !== '22.3.27') {
          throw new Error('Expected Electron 22.3.27, got ' + process.versions.electron);
        }
        const ses = session.defaultSession;
        if (!ses || typeof ses.clearCodeCaches !== 'function') {
          throw new Error('Electron session.clearCodeCaches is unavailable');
        }
        await ses.clearCache();
        await ses.clearCodeCaches({ urls: [] });
        process.stdout.write('RC3165_ELECTRON_VERSION=' + process.versions.electron + '\\\\n');
        process.stdout.write('RC3165_CLEAR_CACHE_OK\\\\n');
        process.stdout.write('RC3165_CLEAR_CODE_CACHES_OK\\\\n');
        process.stdout.write('RC3165_CLEAR_STORAGE_DATA_NOT_CALLED\\\\n');
        process.exit(0);
      } catch (error) {
        console.error(error && error.stack ? error.stack : error);
        app.exit(1);
      }
    }).catch((error) => {
      console.error(error && error.stack ? error.stack : error);
      app.exit(1);
    });
  `;
  fs.writeFileSync(scriptPath, script);

  try {
    const result = spawnSync(electronPath, [scriptPath], {
      cwd: root,
      encoding: 'utf8',
      timeout: 30000,
      windowsHide: true,
      env: {
        ...process.env,
        ELECTRON_DISABLE_SECURITY_WARNINGS: 'true'
      }
    });
    assert.equal(result.error, undefined, result.error && result.error.message);
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
    assert.match(result.stdout, /RC3165_CLEAR_CACHE_OK/);
    assert.match(result.stdout, /RC3165_CLEAR_CODE_CACHES_OK/);
    assert.match(result.stdout, /RC3165_CLEAR_STORAGE_DATA_NOT_CALLED/);
    assert.equal(fs.existsSync(path.join(userDataPath, 'Cookies')), false);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('RC3.16.5: fluxo aguarda app.whenReady e usa sessão padrão sem alterar origem ou storage', () => {
  const source = fs.readFileSync(path.join(root, 'electron-common.js'), 'utf8');
  const whenReadyIndex = source.indexOf('app.whenReady().then(async () =>');
  const invalidateIndex = source.indexOf('await invalidarCachesSessao();');
  const audit = fs.readFileSync(auditPath, 'utf8');

  assert.ok(whenReadyIndex >= 0);
  assert.ok(invalidateIndex > whenReadyIndex);
  assert.match(audit, /const sess = session\.defaultSession;/);
  assert.match(audit, /127\.0\.0\.1 !== localhost/);
  assert.doesNotMatch(audit, /sess\.clearStorageData\s*\(/);
  assert.doesNotMatch(audit, /localStorage\.(?:clear|removeItem)\s*\(/);
  assert.doesNotMatch(audit, /sessionStorage\.(?:clear|removeItem)\s*\(/);
});
