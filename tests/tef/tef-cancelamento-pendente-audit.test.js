'use strict';

process.env.CDS_TEST_ISOLAR_BANCO = '1';

const assert = require('node:assert/strict');
const path = require('path');
const { test } = require('node:test');

const ROOT = path.join(__dirname, '../..');
const db = require(path.join(ROOT, 'backend/database'));
const {
  cancelarAguardandoPorRecusa
} = require(path.join(ROOT, 'backend/services/vendas/VendaAguardandoTefService'));

function waitDbReady(ms = 120000) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const tick = () => db.get('SELECT 1 AS ok', [], (error, row) => {
      if (!error && row) return resolve();
      if (Date.now() - start > ms) return reject(new Error('DB timeout'));
      setTimeout(tick, 200);
    });
    setTimeout(tick, 600);
  });
}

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

function all(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (error, rows) => (error ? reject(error) : resolve(rows || [])));
  });
}

function mockResponse() {
  return {
    statusCode: null,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    }
  };
}

test('cancela venda pendente atomicamente e preserva evidências', { timeout: 180000 }, async () => {
  await waitDbReady();
  await run('PRAGMA foreign_keys = OFF');

  const venda = await run(
    `INSERT INTO vendas (
       codigo, data_venda, total, desconto, forma_pagamento, status,
       status_pagamento, status_venda, cancelada, tef_transacao_id
     ) VALUES (?, DATE('now'), 1, 0, 'cartao_debito',
       'aguardando_pagamento', 'aguardando_pagamento', 'ABERTA', 0, NULL)`,
    [`AUD-CANCEL-${Date.now()}`]
  );
  await run(
    `INSERT INTO tef_transacoes (venda_id, tipo, valor, status, provedor)
     VALUES (?, 'cartao_debito', 1, 'negado', 'TESTE_ISOLADO')`,
    [venda.lastID]
  );

  const res = mockResponse();
  await cancelarAguardandoPorRecusa({
    params: { id: String(venda.lastID) },
    body: { motivo: 'recusa_tef_confirmada', exigirSemTefNemPagamento: false },
    user: { id: 9201, username: 'tef-audit-test' },
    operadorId: 9201,
    caixaSessaoId: null,
    ip: '127.0.0.1'
  }, res);

  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(res.body.status, 'cancelada');

  const final = await get(
    'SELECT status, status_pagamento, cancelada FROM vendas WHERE id = ?',
    [venda.lastID]
  );
  assert.equal(final.status, 'cancelada');
  assert.equal(final.status_pagamento, 'cancelada');
  assert.equal(Number(final.cancelada), 1);

  const evidencias = await all(
    'SELECT id,status FROM tef_transacoes WHERE venda_id = ?',
    [venda.lastID]
  );
  assert.equal(evidencias.length, 1);
  assert.equal(evidencias[0].status, 'negado');

  await run('DELETE FROM vendas WHERE id = ?', [venda.lastID]);
});
