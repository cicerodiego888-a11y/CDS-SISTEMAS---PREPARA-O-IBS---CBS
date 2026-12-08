'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fork } = require('node:child_process');
const test = require('node:test');

const ROOT = path.resolve(__dirname, '../..');
const WORKER = path.join(__dirname, 'helpers', 'tef-shutdown-01-worker.js');

function criarDirTemp(prefixo) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `cds-tef-shutdown-01-${prefixo}-`));
}

function aguardar(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function executarWorker(scenario, options = {}) {
  const dir = options.dbDir || criarDirTemp(scenario);
  const timeoutMs = options.timeoutMs || 25000;

  return new Promise((resolve, reject) => {
    const child = fork(WORKER, [scenario], {
      cwd: ROOT,
      env: {
        ...process.env,
        DB_DIR: dir,
        CDS_TEST_ISOLAR_BANCO: '1',
        NODE_ENV: 'test',
        CDS_STARTUP_READINESS_TIMEOUT_MS: String(options.startupTimeoutMs || 15000),
        CDS_STARTUP_CLOSE_DRAIN_TIMEOUT_MS: String(options.drainTimeoutMs || 1000)
      },
      stdio: ['pipe', 'pipe', 'pipe', 'ipc']
    });

    let settled = false;
    let stderr = '';
    let stdout = '';
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk);
    });

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new Error(`Worker ${scenario} timeout. stderr=${stderr.slice(0, 500)}`));
    }, timeoutMs);

    child.on('message', (message) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ...message, dir, stderr, stdout });
    });
    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.on('exit', (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(
        `Worker ${scenario} exit=${code} signal=${signal}. stderr=${stderr.slice(0, 500)}`
      ));
    });
  }).finally(async () => {
    await aguardar(40);
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (_) {
      // ignore
    }
  });
}

test('TEF-STARTUP-SHUTDOWN-01: gate aborta e expõe código', () => {
  const gate = require('../../backend/startupLifecycleGate');
  gate.resetStartupLifecycleGateForTests();
  assert.equal(gate.isStartupAborted(), false);
  const info = gate.abortStartup({
    code: 'TEF_CHAVE_DESCRIPTOGRAFIA_FALHOU',
    stage: 'provisionamento-da-chave'
  });
  assert.equal(gate.isStartupAborted(), true);
  assert.equal(info.code, 'TEF_CHAVE_DESCRIPTOGRAFIA_FALHOU');
  assert.equal(process.env.CDS_STARTUP_ABORTED, '1');
  assert.equal(process.env.CDS_STARTUP_ABORT_CODE, 'TEF_CHAVE_DESCRIPTOGRAFIA_FALHOU');
  gate.resetStartupLifecycleGateForTests();
  assert.equal(gate.isStartupAborted(), false);
});

test('TEF-STARTUP-SHUTDOWN-01: open SQLite com abort não inicia PRAGMA', async () => {
  const result = await executarWorker('open-after-abort', { timeoutMs: 20000 });
  assert.equal(result.ok, true, result.error || result.stderr);
  assert.equal(result.pragmaStarted, false, 'PRAGMA não deve iniciar após abort');
  assert.equal(result.migrationStarted, false);
  assert.ok(
    result.events.some((event) => event.event === 'DATABASE_OPEN_SKIPPED_STARTUP_ABORTED'),
    'deve emitir DATABASE_OPEN_SKIPPED_STARTUP_ABORTED'
  );
  assert.ok(
    result.events.some((event) => event.event === 'DATABASE_CLOSED'
      || event.event === 'DATABASE_CLOSE_DRAIN_END'
      || event.event === 'DATABASE_CLOSE_ALREADY_STARTED'),
    'conexão deve ser fechada com segurança'
  );
  assert.equal(result.fatalNapi, false);
});

test('TEF-STARTUP-SHUTDOWN-01: open normal sem abort alcança conexão', async () => {
  const result = await executarWorker('open-normal', { timeoutMs: 25000 });
  assert.equal(result.ok, true, result.error || result.stderr);
  assert.equal(result.connected, true);
  assert.equal(result.pragmaStarted, true);
  assert.ok(result.events.some((event) => event.event === 'DATABASE_CONNECTION_OPENED'));
  assert.equal(result.fatalNapi, false);
});

test('TEF-STARTUP-SHUTDOWN-01: quit não carrega ConnectionManager se ausente do cache', () => {
  const electronCommon = fs.readFileSync(path.join(ROOT, 'electron-common.js'), 'utf8');
  assert.match(electronCommon, /encerrarConnectionManagerSeCarregado/);
  assert.match(electronCommon, /resolverModuloSeCarregado/);
  assert.match(electronCommon, /DATABASE_OPEN_SKIPPED_STARTUP_ABORTED|startup-aborted|CDS_STARTUP_ABORTED/);
  assert.match(electronCommon, /abortStartup/);
  // Quit path must not eagerly require ConnectionManager (loads database via repository).
  const willQuitBlock = electronCommon.slice(
    electronCommon.indexOf("app.on('will-quit'"),
    electronCommon.indexOf("app.on('will-quit'") + 400
  );
  assert.match(willQuitBlock, /encerrarConnectionManagerSeCarregado/);
  assert.doesNotMatch(
    willQuitBlock,
    /require\('\.\/backend\/motores\/equipamentos\/connection\/ConnectionManager'\)/
  );
});

test('TEF-STARTUP-SHUTDOWN-01: hard-fail TEF marca abort antes do quit', () => {
  const electronCommon = fs.readFileSync(path.join(ROOT, 'electron-common.js'), 'utf8');
  const hardFailIdx = electronCommon.indexOf("Startup bloqueado por falha criptográfica");
  assert.ok(hardFailIdx > 0);
  const slice = electronCommon.slice(hardFailIdx, hardFailIdx + 900);
  assert.match(slice, /abortStartup\(/);
  assert.match(slice, /TEF_STARTUP_BLOQUEADO|codigo/);
  assert.match(electronCommon, /ELECTRON_STARTUP_ABORTED/);
  assert.match(electronCommon, /encerrarElectronAposAbortoStartup/);
});
