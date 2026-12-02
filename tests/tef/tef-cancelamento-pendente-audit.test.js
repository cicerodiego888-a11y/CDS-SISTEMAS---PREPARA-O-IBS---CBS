'use strict';

const assert = require('node:assert/strict');
const { after, test } = require('node:test');
const sqlite3 = require('sqlite3').verbose();

const db = new sqlite3.Database(':memory:');
const databaseModule = require.resolve('../../backend/database');
require.cache[databaseModule] = {
  id: databaseModule,
  filename: databaseModule,
  loaded: true,
  exports: db
};
const { cancelarAguardandoPorRecusa } = require('../../backend/services/vendas/VendaAguardandoTefService');

function run(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function onRun(error) {
      if (error) return reject(error);
      resolve({ lastID: this.lastID, changes: this.changes });
    });
  });
}

function get(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (error, row) => (error ? reject(error) : resolve(row || null)));
  });
}

function queryHandler(vendaId, body) {
  const res = {
    statusCode: null,
    jsonBody: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.jsonBody = payload;
      return this;
    }
  };
  const req = {
    params: { id: String(vendaId) },
    body,
    user: { id: 9201, username: 'tef-audit-test' },
    operadorId: 9201,
    caixaSessaoId: 7,
    ip: '127.0.0.1'
  };
  return { req, res };
}

async function criarSchema() {
  await run(`CREATE TABLE vendas (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    data_venda TEXT,
    status TEXT,
    status_pagamento TEXT,
    status_venda TEXT,
    cancelada INTEGER DEFAULT 0,
    data_cancelamento TEXT,
    tef_transacao_id INTEGER,
    total REAL,
    forma_pagamento TEXT
  )`);
  await run('CREATE TABLE tef_transacoes (id INTEGER PRIMARY KEY, venda_id INTEGER)');
  await run('CREATE TABLE venda_pagamentos (id INTEGER PRIMARY KEY, venda_id INTEGER)');
  await run(`CREATE TABLE venda_recebimentos (
    id INTEGER PRIMARY KEY,
    venda_id INTEGER,
    tipo_recebimento TEXT,
    forma_pagamento TEXT,
    valor REAL,
    status TEXT
  )`);
  await run(`CREATE TABLE vendas_canceladas (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    venda_id INTEGER NOT NULL,
    motivo TEXT,
    usuario_id INTEGER
  )`);
  await run(`CREATE TABLE auditoria (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    usuario_id INTEGER,
    usuario_nome TEXT,
    modulo TEXT,
    acao TEXT NOT NULL,
    referencia_tipo TEXT,
    referencia_id INTEGER,
    detalhes TEXT,
    ip_requisicao TEXT,
    criado_em DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
}

after(async () => {
  await new Promise((resolve, reject) => db.close((error) => (error ? reject(error) : resolve())));
});

test('cancela venda pendente atomicamente, audita motivo e bloqueia se houver TEF/pagamento', async () => {
  await criarSchema();

  const venda = await run(
    `INSERT INTO vendas (data_venda, total, forma_pagamento, status, status_pagamento, cancelada, tef_transacao_id)
     VALUES (DATE('now'), 1, 'cartao_debito', 'aguardando_pagamento', 'aguardando_pagamento', 0, NULL)`
  );
  const motivo = 'VENDA_NAO_CONCLUIDA — encerramento autorizado pelo Product Owner';
  const chamada = queryHandler(venda.lastID, {
    motivo,
    exigirSemTefNemPagamento: true
  });

  await cancelarAguardandoPorRecusa(chamada.req, chamada.res);

  assert.equal(chamada.res.statusCode, 200, JSON.stringify(chamada.res.jsonBody));
  assert.equal(chamada.res.jsonBody.auditoria_persistida, true);
  assert.equal(chamada.res.jsonBody.motivo, motivo);

  const vendaFinal = await get(
    'SELECT status, status_pagamento, cancelada, tef_transacao_id FROM vendas WHERE id = ?',
    [venda.lastID]
  );
  assert.deepEqual(vendaFinal, {
    status: 'cancelada',
    status_pagamento: 'cancelada',
    cancelada: 1,
    tef_transacao_id: null
  });

  const registro = await get(
    'SELECT motivo, usuario_id FROM vendas_canceladas WHERE venda_id = ?',
    [venda.lastID]
  );
  assert.deepEqual(registro, { motivo, usuario_id: 9201 });

  const auditoria = await get(
    `SELECT usuario_id, acao, referencia_tipo, referencia_id, detalhes
     FROM auditoria WHERE referencia_id = ? AND acao = 'cancelar_venda_pendente_tef'`,
    [venda.lastID]
  );
  assert.equal(auditoria.usuario_id, 9201);
  assert.equal(auditoria.referencia_tipo, 'venda');
  assert.equal(auditoria.referencia_id, venda.lastID);
  assert.equal(JSON.parse(auditoria.detalhes).motivo_cancelamento, motivo);

  const repeticao = queryHandler(venda.lastID, { motivo, exigirSemTefNemPagamento: true });
  await cancelarAguardandoPorRecusa(repeticao.req, repeticao.res);
  assert.equal(repeticao.res.statusCode, 200);
  assert.equal(repeticao.res.jsonBody.idempotente, true);
  assert.equal(repeticao.res.jsonBody.auditoria_persistida, true);
  assert.equal((await get('SELECT COUNT(*) AS c FROM vendas_canceladas WHERE venda_id = ?', [venda.lastID])).c, 1);
  assert.equal((await get(
    `SELECT COUNT(*) AS c FROM auditoria
     WHERE referencia_id = ? AND acao = 'cancelar_venda_pendente_tef'`,
    [venda.lastID]
  )).c, 1);

  const vendaComPagamento = await run(
    `INSERT INTO vendas (data_venda, total, forma_pagamento, status, status_pagamento, cancelada, tef_transacao_id)
     VALUES (DATE('now'), 1, 'cartao_debito', 'aguardando_pagamento', 'aguardando_pagamento', 0, NULL)`
  );
  await run(
    `INSERT INTO venda_recebimentos (venda_id, tipo_recebimento, forma_pagamento, valor, status)
     VALUES (?, 'fiscal', 'cartao_debito', 1, 'aprovado')`,
    [vendaComPagamento.lastID]
  );

  const bloqueio = queryHandler(vendaComPagamento.lastID, {
    motivo,
    exigirSemTefNemPagamento: true
  });
  await cancelarAguardandoPorRecusa(bloqueio.req, bloqueio.res);
  assert.equal(bloqueio.res.statusCode, 409);
  assert.equal(bloqueio.res.jsonBody.codigo, 'VENDA_PENDENTE_COM_PAGAMENTO');
  assert.equal((await get(
    'SELECT status, cancelada FROM vendas WHERE id = ?',
    [vendaComPagamento.lastID]
  )).status, 'aguardando_pagamento');
  assert.equal((await get(
    'SELECT COUNT(*) AS c FROM vendas_canceladas WHERE venda_id = ?',
    [vendaComPagamento.lastID]
  )).c, 0);

  const vendaComTef = await run(
    `INSERT INTO vendas (data_venda, total, forma_pagamento, status, status_pagamento, cancelada, tef_transacao_id)
     VALUES (DATE('now'), 1, 'cartao_debito', 'aguardando_pagamento', 'aguardando_pagamento', 0, NULL)`
  );
  await run('INSERT INTO tef_transacoes (venda_id) VALUES (?)', [vendaComTef.lastID]);
  const bloqueioTef = queryHandler(vendaComTef.lastID, {
    motivo,
    exigirSemTefNemPagamento: true
  });
  await cancelarAguardandoPorRecusa(bloqueioTef.req, bloqueioTef.res);
  assert.equal(bloqueioTef.res.statusCode, 409);
  assert.equal(bloqueioTef.res.jsonBody.codigo, 'VENDA_PENDENTE_COM_TEF');
  assert.equal((await get('SELECT status FROM vendas WHERE id = ?', [vendaComTef.lastID])).status, 'aguardando_pagamento');

  const vendaFalhaAuditoria = await run(
    `INSERT INTO vendas (data_venda, total, forma_pagamento, status, status_pagamento, cancelada, tef_transacao_id)
     VALUES (DATE('now'), 1, 'cartao_debito', 'aguardando_pagamento', 'aguardando_pagamento', 0, NULL)`
  );
  await run(`CREATE TRIGGER rejeitar_auditoria_cancelamento
    BEFORE INSERT ON auditoria
    WHEN NEW.acao = 'cancelar_venda_pendente_tef'
    BEGIN SELECT RAISE(ABORT, 'audit unavailable'); END`);
  const auditoriaFalha = queryHandler(vendaFalhaAuditoria.lastID, {
    motivo,
    exigirSemTefNemPagamento: true
  });
  await cancelarAguardandoPorRecusa(auditoriaFalha.req, auditoriaFalha.res);
  assert.equal(auditoriaFalha.res.statusCode, 500);
  assert.equal((await get('SELECT status FROM vendas WHERE id = ?', [vendaFalhaAuditoria.lastID])).status, 'aguardando_pagamento');
  assert.equal((await get(
    'SELECT COUNT(*) AS c FROM vendas_canceladas WHERE venda_id = ?',
    [vendaFalhaAuditoria.lastID]
  )).c, 0);
});
