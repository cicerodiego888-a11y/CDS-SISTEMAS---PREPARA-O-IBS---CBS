/**
 * F12 routes tested with an in-memory SQLite database and mocked authentication.
 * This test mounts only the F12 router; it does not start backend/server.js.
 *
 * node --test tests/f12-api.test.js
 */
'use strict';

const { before, beforeEach, after, describe, it } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');
const sqlite3 = require('sqlite3');
const Module = require('module');

const dbPath = require.resolve('../backend/database');
const authPath = require.resolve('../backend/middleware/auth');
const auditPath = require.resolve('../backend/services/auditoria');
const servicePath = require.resolve('../backend/services/F12PolicyService');
const routesPath = require.resolve('../backend/rotas/f12');

const previousModules = new Map(
  [dbPath, authPath, auditPath, servicePath, routesPath]
    .map((filename) => [filename, require.cache[filename]])
);

let db;
let app;

function installMockModule(filename, exportsValue) {
  const mocked = new Module(filename, module);
  mocked.filename = filename;
  mocked.loaded = true;
  mocked.exports = exportsValue;
  require.cache[filename] = mocked;
}

function authenticate(req, res, next) {
  const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (!token) return res.status(401).json({ error: 'Acesso negado' });
  if (token === 'admin-token') req.user = { id: 1, perfil: 'ADMIN', username: 'admin' };
  else if (token === 'operator-token') req.user = { id: 2, perfil: 'OPERADOR', username: 'operator' };
  else return res.status(403).json({ error: 'Token inválido' });
  next();
}

function requireAdmin(req, res, next) {
  if (req.user && req.user.perfil === 'ADMIN') return next();
  return res.status(403).json({ error: 'Apenas administradores podem executar esta ação.' });
}

function run(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, (error) => (error ? reject(error) : resolve()));
  });
}

function get(url, token = 'admin-token') {
  const req = request(app).get(`/api/f12${url}`);
  return token ? req.set('Authorization', `Bearer ${token}`) : req;
}

function put(url, body, token = 'admin-token') {
  const req = request(app).put(`/api/f12${url}`).send(body);
  return token ? req.set('Authorization', `Bearer ${token}`) : req;
}

before(async () => {
  db = new sqlite3.Database(':memory:');
  installMockModule(dbPath, db);
  installMockModule(authPath, {
    verificarToken: authenticate,
    exigirAdmin: requireAdmin
  });
  installMockModule(auditPath, { gravarAuditoria: async () => {} });
  delete require.cache[servicePath];
  delete require.cache[routesPath];

  await run(`CREATE TABLE configuracoes (
    chave TEXT PRIMARY KEY,
    valor TEXT,
    tipo TEXT,
    descricao TEXT,
    updated_at TEXT
  )`);
  await run(`CREATE TABLE caixas (
    id INTEGER PRIMARY KEY,
    nome TEXT,
    descricao TEXT,
    f12_ativo INTEGER,
    ativo INTEGER
  )`);
  await run(
    `INSERT INTO configuracoes (chave, valor, tipo) VALUES
      ('f12_global_ativo', '1', 'boolean'),
      ('f12_controle', 'OPERADOR', 'string'),
      ('f12_escopo_admin', '', 'string'),
      ('f12_politica', 'POR_CAIXA', 'string')`
  );
  await run(
    `INSERT INTO caixas (id, nome, f12_ativo, ativo) VALUES
      (1, 'Caixa 1', 1, 1),
      (2, 'Caixa 2', 0, 1)`
  );

  const router = require('../backend/rotas/f12');
  app = express();
  app.use(express.json());
  app.use('/api/f12', router);
});

beforeEach(async () => {
  await run(
    `UPDATE configuracoes SET valor = CASE chave
       WHEN 'f12_global_ativo' THEN '1'
       WHEN 'f12_controle' THEN 'OPERADOR'
       WHEN 'f12_escopo_admin' THEN ''
       WHEN 'f12_politica' THEN 'POR_CAIXA'
     END
     WHERE chave IN ('f12_global_ativo', 'f12_controle', 'f12_escopo_admin', 'f12_politica')`
  );
});

after(async () => {
  if (db) await new Promise((resolve, reject) => db.close((error) => error ? reject(error) : resolve()));
  for (const [filename, cached] of previousModules) {
    if (cached) require.cache[filename] = cached;
    else delete require.cache[filename];
  }
});

describe('F12 API global', () => {
  it('dois caixas retornam o mesmo estado global, ignorando f12_ativo legado', async () => {
    const [caixa1, caixa2] = await Promise.all([
      get('/estado/1'),
      get('/estado/2')
    ]);
    assert.equal(caixa1.status, 200);
    assert.equal(caixa2.status, 200);
    assert.equal(caixa1.body.ativo, true);
    assert.equal(caixa2.body.ativo, true);
  });

  it('operador autorizado altera o estado global pelo ERP ou PDV', async () => {
    const alterado = await put('/estado-global', { ativo: false }, 'operator-token');
    assert.equal(alterado.status, 200);
    assert.equal(alterado.body.ativo, false);

    const [erp, pdv] = await Promise.all([
      get('/estado-global'),
      get('/estado/2', 'operator-token')
    ]);
    assert.equal(erp.body.ativo, false);
    assert.equal(pdv.body.ativo, false);
  });

  it('toggle global atômico é compartilhado por quaisquer caixas', async () => {
    const off = await put('/alternar', {}, 'operator-token');
    assert.equal(off.status, 200);
    assert.equal(off.body.novoEstado, false);
    assert.equal((await get('/estado/1')).body.ativo, false);
    assert.equal((await get('/estado/2')).body.ativo, false);

    const on = await put('/alternar', {}, 'operator-token');
    assert.equal(on.status, 200);
    assert.equal(on.body.novoEstado, true);
    assert.equal((await get('/estado/1')).body.ativo, true);
    assert.equal((await get('/estado/2')).body.ativo, true);
  });

  it('política ADMINISTRADOR bloqueia operador inclusive por requisição direta', async () => {
    const policy = await put('/controle', {
      controle: 'ADMINISTRADOR',
      escopo: 'INDIVIDUAL'
    });
    assert.equal(policy.status, 200);
    assert.equal(policy.body.escopo, 'TODOS');

    assert.equal((await put('/estado-global', { ativo: false }, 'operator-token')).status, 403);
    assert.equal((await put('/alternar', {}, 'operator-token')).status, 403);

    const adminChange = await put('/estado-global', { ativo: false }, 'admin-token');
    assert.equal(adminChange.status, 200);
    assert.equal(adminChange.body.ativo, false);
    assert.equal((await get('/estado/1')).body.ativo, false);
    assert.equal((await get('/estado/2')).body.ativo, false);

    const adminToggle = await put('/alternar', {}, 'admin-token');
    assert.equal(adminToggle.status, 200);
    assert.equal(adminToggle.body.novoEstado, true);
    assert.equal((await get('/estado/1')).body.ativo, true);
    assert.equal((await get('/estado/2')).body.ativo, true);
  });

  it('rotas legadas por caixa também alteram somente o estado global', async () => {
    const legacy = await put('/caixas/2/estado', { ativo: true }, 'admin-token');
    assert.equal(legacy.status, 200);
    assert.equal(legacy.body.ativo, true);
    assert.equal((await get('/estado/1')).body.ativo, true);
  });

  it('rejeita requisições diretas sem autenticação', async () => {
    assert.equal((await put('/estado-global', { ativo: false }, null)).status, 401);
  });
});
