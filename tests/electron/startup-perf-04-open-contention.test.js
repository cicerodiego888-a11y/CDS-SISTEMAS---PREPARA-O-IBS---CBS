'use strict';

const fs = require('fs');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const ROOT = path.resolve(__dirname, '..', '..');

test('PERF-04C: open tardio após falha fecha a conexão (evidência estática)', () => {
  const src = fs.readFileSync(path.join(ROOT, 'backend', 'database.js'), 'utf8');
  assert.match(src, /DATABASE_LATE_OPEN_AFTER_FAILURE/);
  assert.match(src, /readiness-already-terminal/);
  assert.match(src, /DATABASE_OPEN_SLOW/);
  assert.match(src, /late-open-after-failure/);
  const skipIdx = src.indexOf('readiness-already-terminal');
  assert.ok(skipIdx > 0);
  const slice = src.slice(skipIdx, skipIdx + 1200);
  assert.match(slice, /db\.close\s*\(/);
  assert.match(slice, /DATABASE_CLOSED/);
});

test('PERF-04C: falha de startup sempre solicita close do banco', () => {
  const serverSrc = fs.readFileSync(path.join(ROOT, 'backend', 'server.js'), 'utf8');
  const fnStart = serverSrc.indexOf('function falharStartupBackend');
  assert.ok(fnStart >= 0);
  const fnBody = serverSrc.slice(fnStart, fnStart + 2200);
  assert.match(fnBody, /closeDatabaseAfterStartupFailure/);
  assert.doesNotMatch(fnBody, /stage\s*!==\s*['"]sqlite-open['"]/);
});

test('PERF-04C: Electron pede single-instance lock antes do backend', () => {
  const electronSrc = fs.readFileSync(path.join(ROOT, 'electron-common.js'), 'utf8');
  assert.match(electronSrc, /requestSingleInstanceLock\s*\(/);
  assert.match(electronSrc, /ELECTRON_SECOND_INSTANCE_ABORTED/);
  const lockIdx = electronSrc.indexOf('requestSingleInstanceLock');
  const startingIdx = electronSrc.indexOf("logStartupEvent('ELECTRON_STARTING'");
  assert.ok(lockIdx > 0 && startingIdx > lockIdx);
});
