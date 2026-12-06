'use strict';

const { before, after, beforeEach, describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const vm = require('node:vm');
const sqlite3 = require('sqlite3').verbose();

const ROOT = path.join(__dirname, '../..');
const TODAY = require('../../backend/services/dashboard/MargemBrutaRealService').dataHojeBrasil();
const routePath = require.resolve('../../backend/rotas/dashboard');
const databasePath = require.resolve('../../backend/database');
const f12Path = require.resolve('../../backend/services/F12PolicyService');
const backupPath = require.resolve('../../backend/services/backupManual');
const originalCache = new Map();
let activeDb;
let dbQueries;
let f12State = false;
let f12Error = null;
let f12Reads = [];
let dashboardRouter;
let memoryDb;

function installMock(modulePath, exports) {
  originalCache.set(modulePath, require.cache[modulePath]);
  const mocked = new Module(modulePath);
  mocked.filename = modulePath;
  mocked.loaded = true;
  mocked.exports = exports;
  require.cache[modulePath] = mocked;
}

function dbRun(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function onRun(err) {
      if (err) return reject(err);
      resolve(this);
    });
  });
}

function resetData() {
  return new Promise((resolve, reject) => {
    memoryDb.serialize(() => {
      memoryDb.run('DELETE FROM venda_recebimentos');
      memoryDb.run('DELETE FROM vendas_itens');
      memoryDb.run('DELETE FROM vendas');
      memoryDb.run('DELETE FROM produtos');
      memoryDb.run('DELETE FROM contas_receber');
      memoryDb.run('DELETE FROM financeiro');
      memoryDb.run('DELETE FROM auditoria');
      memoryDb.run('DELETE FROM auditoria_alertas', (err) => (err ? reject(err) : resolve()));
    });
  });
}

async function inserirProduto(id, nome, saldoNaoFiscal = 0) {
  await dbRun(memoryDb, `INSERT INTO produtos
    (id, nome, preco_compra, estoque_atual, saldo_fiscal, saldo_nao_fiscal,
     estoque_minimo, item_fiscal, unidade)
    VALUES (?, ?, 10, 0, 0, ?, 1, 1, 'UN')`, [id, nome, saldoNaoFiscal]);
}

async function inserirVenda({
  id, valorFiscal, valorNaoFiscal, total, status = 'concluida', cancelada = 0,
  recibos = [], itemQuantidadeFiscal = 0, itemQuantidadeNaoFiscal = 0,
  itemValorFiscal = 0, itemValorNaoFiscal = 0, data = TODAY, produtoId = id
}) {
  await dbRun(memoryDb, `INSERT INTO vendas
    (id, data_venda, status, cancelada, total, valor_fiscal, valor_nao_fiscal, forma_pagamento)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'misto')`,
  [id, data, status, cancelada, total, valorFiscal, valorNaoFiscal]);
  for (const recibo of recibos) {
    await dbRun(memoryDb, `INSERT INTO venda_recebimentos
      (venda_id, tipo_recebimento, valor, status) VALUES (?, ?, ?, ?)`,
    [id, recibo.tipo, recibo.valor, recibo.status || 'aprovado']);
  }
  await dbRun(memoryDb, `INSERT INTO vendas_itens
    (venda_id, produto_id, quantidade, preco_unitario, subtotal, custo_unitario,
     quantidade_fiscal, quantidade_nao_fiscal, valor_fiscal, valor_nao_fiscal)
    VALUES (?, ?, ?, ?, ?, 10, ?, ?, ?, ?)`,
  [
    id,
    produtoId,
    itemQuantidadeFiscal + itemQuantidadeNaoFiscal,
    total,
    total,
    itemQuantidadeFiscal,
    itemQuantidadeNaoFiscal,
    itemValorFiscal,
    itemValorNaoFiscal
  ]);
}

function chamarRota(pathname, query = {}) {
  const route = dashboardRouter.stack.find((layer) => layer.route && layer.route.path === pathname);
  assert.ok(route, `rota ${pathname} registrada`);
  const handler = route.route.stack[route.route.stack.length - 1].handle;
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    }
  };
  return Promise.resolve(handler({ query, user: {}, params: {} }, res)).then(() => res);
}

async function criarSchema() {
  memoryDb = new sqlite3.Database(':memory:');
  const schema = [
    `CREATE TABLE vendas (
      id INTEGER PRIMARY KEY, data_venda TEXT, status TEXT, cancelada INTEGER,
      total REAL, valor_fiscal REAL, valor_nao_fiscal REAL, forma_pagamento TEXT
    )`,
    `CREATE TABLE vendas_itens (
      id INTEGER PRIMARY KEY AUTOINCREMENT, venda_id INTEGER, produto_id INTEGER,
      quantidade REAL, preco_unitario REAL, subtotal REAL, custo_unitario REAL,
      quantidade_fiscal REAL, quantidade_nao_fiscal REAL, valor_fiscal REAL, valor_nao_fiscal REAL
    )`,
    `CREATE TABLE venda_recebimentos (
      id INTEGER PRIMARY KEY AUTOINCREMENT, venda_id INTEGER,
      tipo_recebimento TEXT, valor REAL, status TEXT
    )`,
    `CREATE TABLE produtos (
      id INTEGER PRIMARY KEY, nome TEXT, preco_compra REAL, estoque_atual REAL,
      saldo_fiscal REAL, saldo_nao_fiscal REAL, estoque_minimo REAL,
      item_fiscal INTEGER, unidade TEXT, data_validade TEXT
    )`,
    `CREATE TABLE vendas_devolucoes (
      id INTEGER PRIMARY KEY AUTOINCREMENT, venda_item_id INTEGER, quantidade REAL
    )`,
    `CREATE TABLE contas_receber (venda_id INTEGER, status TEXT, valor_restante REAL)`,
    `CREATE TABLE financeiro (
      tipo TEXT, status TEXT, valor REAL, venda_id INTEGER,
      referencia_tipo TEXT, referencia_id INTEGER
    )`,
    `CREATE TABLE auditoria (criado_em TEXT, acao TEXT, usuario_nome TEXT)`,
    `CREATE TABLE auditoria_alertas (
      id INTEGER PRIMARY KEY AUTOINCREMENT, tipo TEXT, descricao TEXT, dados TEXT,
      resolvido INTEGER DEFAULT 0, criado_em TEXT DEFAULT CURRENT_TIMESTAMP
    )`
  ];
  for (const sql of schema) await dbRun(memoryDb, sql);
}

before(async () => {
  const proxyDb = {
    get(sql, params, callback) {
      dbQueries += 1;
      activeDb.get(sql, params, callback);
    },
    all(sql, params, callback) {
      dbQueries += 1;
      activeDb.all(sql, params, callback);
    },
    run(sql, params, callback) {
      dbQueries += 1;
      activeDb.run(sql, params, callback);
    }
  };
  installMock(databasePath, proxyDb);
  installMock(f12Path, {
    obterEstadoGlobal(callback) {
      const state = f12Reads.length ? f12Reads.shift() : f12State;
      if (f12Error) return callback(f12Error);
      callback(null, state);
    }
  });
  installMock(backupPath, { listarHistoricoBackups: () => [] });
  await criarSchema();
  activeDb = memoryDb;
  dashboardRouter = require(routePath);
});

after(() => {
  if (memoryDb) memoryDb.close();
  delete require.cache[routePath];
  for (const [modulePath, prior] of originalCache) {
    if (prior) require.cache[modulePath] = prior;
    else delete require.cache[modulePath];
  }
});

beforeEach(async () => {
  await resetData();
  dbQueries = 0;
  f12Error = null;
  f12Reads = [];
});

describe('Dashboard usa F12 global e dados isolados', () => {
  it('F12 ON inclui venda fiscal e mista, mas não venda não fiscal nem parcela cancelada', async () => {
    f12State = true;
    for (const [id, name] of [
      [1, 'Fiscal'], [2, 'Mista'], [3, 'Não fiscal'], [4, 'Status cancelado'],
      [5, 'Flag cancelada'], [6, 'Recebimento cancelado'], [7, 'Fora do período']
    ]) await inserirProduto(id, name, 5);
    await inserirVenda({
      id: 1, total: 100, valorFiscal: 100, valorNaoFiscal: 0,
      recibos: [{ tipo: 'A', valor: 100 }],
      itemQuantidadeFiscal: 1, itemValorFiscal: 100
    });
    await inserirVenda({
      id: 2, total: 100, valorFiscal: 70, valorNaoFiscal: 30,
      recibos: [{ tipo: 'fiscal', valor: 70 }, { tipo: 'B', valor: 30 }],
      itemQuantidadeFiscal: 1, itemQuantidadeNaoFiscal: 1,
      itemValorFiscal: 70, itemValorNaoFiscal: 30
    });
    await inserirVenda({
      id: 3, total: 40, valorFiscal: 0, valorNaoFiscal: 40,
      recibos: [{ tipo: 'B', valor: 40 }],
      itemQuantidadeNaoFiscal: 1, itemValorNaoFiscal: 40
    });
    await inserirVenda({
      id: 4, total: 500, valorFiscal: 500, valorNaoFiscal: 0, status: 'CANCELADA',
      recibos: [{ tipo: 'A', valor: 500 }],
      itemQuantidadeFiscal: 1, itemValorFiscal: 500
    });
    await inserirVenda({
      id: 5, total: 300, valorFiscal: 300, valorNaoFiscal: 0, cancelada: 1,
      recibos: [{ tipo: 'A', valor: 300 }],
      itemQuantidadeFiscal: 1, itemValorFiscal: 300
    });
    await inserirVenda({
      id: 6, total: 90, valorFiscal: 90, valorNaoFiscal: 0,
      recibos: [{ tipo: 'A', valor: 90, status: 'cancelado' }],
      itemQuantidadeFiscal: 1, itemValorFiscal: 90
    });
    const ontem = new Date(`${TODAY}T12:00:00`);
    ontem.setDate(ontem.getDate() - 3);
    await inserirVenda({
      id: 7, total: 800, valorFiscal: 800, valorNaoFiscal: 0,
      recibos: [{ tipo: 'A', valor: 800 }],
      itemQuantidadeFiscal: 1, itemValorFiscal: 800,
      data: ontem.toISOString().slice(0, 10)
    });

    const response = await chamarRota('/resumo', {
      inicio: TODAY, fim: TODAY, modo_fiscal: '0'
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.body.faturamento, 170);
    assert.equal(response.body.total_vendas, 2);
    assert.equal(response.body.ticket_medio, 85);
    assert.equal(response.body.produtos_vendidos, 2);
    assert.deepEqual(response.body.mais_vendidos.map((p) => p.nome).sort(), ['Fiscal', 'Mista']);
    assert.equal(response.body.modo_fiscal_ativo, true);

    const serialized = JSON.stringify(response.body);
    assert.doesNotMatch(serialized, /faturamento_nao_fiscal|saldo_nao_fiscal|quantidade_nao_fiscal|nao_fiscal/);
    assert.equal(Object.prototype.hasOwnProperty.call(response.body, 'contas_receber'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(response.body, 'contas_pagar'), false);
  });

  it('F12 OFF preserva total comercial misto e exclui vendas/recebimentos cancelados', async () => {
    f12State = false;
    await inserirProduto(1, 'Misto', 4);
    await inserirProduto(2, 'Somente comercial', 0);
    await inserirVenda({
      id: 1, total: 100, valorFiscal: 70, valorNaoFiscal: 30,
      recibos: [{ tipo: 'A', valor: 70 }, { tipo: 'B', valor: 30 }],
      itemQuantidadeFiscal: 1, itemQuantidadeNaoFiscal: 1,
      itemValorFiscal: 70, itemValorNaoFiscal: 30
    });
    await inserirVenda({
      id: 2, total: 40, valorFiscal: 0, valorNaoFiscal: 40,
      recibos: [{ tipo: 'B', valor: 40 }],
      itemQuantidadeNaoFiscal: 1, itemValorNaoFiscal: 40
    });
    await inserirVenda({
      id: 3, total: 500, valorFiscal: 500, valorNaoFiscal: 0, status: 'cancelada',
      recibos: [{ tipo: 'A', valor: 500 }],
      itemQuantidadeFiscal: 1, itemValorFiscal: 500
    });
    await inserirVenda({
      id: 4, total: 300, valorFiscal: 300, valorNaoFiscal: 0, cancelada: 1,
      recibos: [{ tipo: 'A', valor: 300 }],
      itemQuantidadeFiscal: 1, itemValorFiscal: 300
    });
    await inserirVenda({
      id: 5, total: 90, valorFiscal: 90, valorNaoFiscal: 0,
      recibos: [{ tipo: 'A', valor: 90, status: 'cancelada' }],
      itemQuantidadeFiscal: 1, itemValorFiscal: 90
    });

    const response = await chamarRota('/resumo', {
      inicio: TODAY, fim: TODAY, modo_fiscal: '1'
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.body.faturamento, 230);
    assert.equal(response.body.total_vendas, 3);
    assert.equal(response.body.faturamento_nao_fiscal, 70);
    assert.equal(response.body.recebimentos_venda.fiscal.total, 70);
    assert.equal(response.body.recebimentos_venda.nao_fiscal.total, 70);
    assert.equal(response.body.mais_vendidos.some((p) => /cancelada/i.test(p.nome)), false);
    assert.equal(response.body.estoque_baixo[0].saldo_nao_fiscal, 4);
  });

  it('F12 indisponível responde 503 antes de consultar ou devolver dados', async () => {
    f12Error = new Error('configuração indisponível');
    const response = await chamarRota('/resumo', { inicio: TODAY, fim: TODAY });
    assert.equal(response.statusCode, 503);
    assert.deepEqual(response.body, { error: 'Não foi possível confirmar o estado global do F12.' });
    assert.equal(dbQueries, 0);
  });

  it('mudança do F12 durante a consulta impede a resposta com snapshot antigo', async () => {
    f12State = true;
    f12Reads = [true, false];
    const response = await chamarRota('/resumo', { inicio: TODAY, fim: TODAY });
    assert.equal(response.statusCode, 409);
    assert.deepEqual(response.body, { error: 'O estado global do F12 mudou durante a consulta.' });
    assert.ok(dbQueries > 0);
  });

  it('resumo de Margem Bruta lê o F12 global e contabiliza somente valor/quantidade fiscais', async () => {
    f12State = true;
    await inserirProduto(1, 'Misto');
    await inserirVenda({
      id: 1, total: 100, valorFiscal: 70, valorNaoFiscal: 30,
      recibos: [{ tipo: 'A', valor: 70 }],
      itemQuantidadeFiscal: 1, itemQuantidadeNaoFiscal: 1,
      itemValorFiscal: 70, itemValorNaoFiscal: 30
    });

    const response = await chamarRota('/margem-bruta/resumo', {
      inicio: TODAY, fim: TODAY, modo_fiscal: '0'
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.body.faturamento_bruto, 70);
    assert.equal(response.body.custo_mercadoria, 10);
    assert.equal(response.body.lucro_bruto, 60);
  });
});

describe('Dashboard frontend impede respostas obsoletas', () => {
  it('resposta antiga não sobrescreve os KPIs de uma solicitação mais recente', async () => {
    const source = fs.readFileSync(path.join(ROOT, 'frontend/erp/js/dashboard.js'), 'utf8');
    const metric = { textContent: '' };
    const pending = [];
    const sandbox = {
      API_URL: 'http://localhost/api',
      console: { log() {}, error() {} },
      localStorage: { getItem: () => 'token' },
      document: {
        getElementById: (id) => id === 'dashboardFaturamento' ? metric : null,
        addEventListener() {},
        removeEventListener() {}
      },
      fetch(url) {
        if (url.includes('/dashboard/resumo')) {
          return new Promise((resolve) => pending.push(resolve));
        }
        return Promise.resolve({ ok: true, json: async () => [] });
      },
      modoFiscalAtivoSistema: () => true,
      sincronizarEstadoF12Global: async () => true,
      window: { location: { origin: 'http://localhost' } },
      setInterval() {},
      clearInterval() {}
    };
    sandbox.window.window = sandbox.window;
    sandbox.window.PerformanceMonitor = null;
    vm.runInNewContext(source, sandbox);

    const oldRequest = sandbox.carregarDashboard(TODAY, TODAY);
    const newRequest = sandbox.carregarDashboard(TODAY, TODAY);
    while (pending.length < 2) await new Promise((resolve) => setImmediate(resolve));

    pending[1]({
      ok: true,
      status: 200,
      json: async () => ({ faturamento: 200, modo_fiscal_ativo: true })
    });
    await newRequest;
    pending[0]({
      ok: true,
      status: 200,
      json: async () => ({ faturamento: 100, modo_fiscal_ativo: true })
    });
    await oldRequest;

    assert.equal(metric.textContent, 'R$ 200,00');
    assert.doesNotMatch(source, /dashboard\/resumo\?[^`]*modo_fiscal=/);
  });

  it('falha ao confirmar o F12 invalida valores previamente exibidos', async () => {
    const source = fs.readFileSync(path.join(ROOT, 'frontend/erp/js/dashboard.js'), 'utf8');
    const metric = { textContent: 'R$ 100,00' };
    const sandbox = {
      API_URL: 'http://localhost/api',
      console: { log() {}, error() {} },
      localStorage: { getItem: () => 'token' },
      document: {
        getElementById: (id) => id === 'dashboardFaturamento' ? metric : null,
        addEventListener() {},
        removeEventListener() {}
      },
      fetch: async () => { throw new Error('não deveria consultar os KPIs'); },
      modoFiscalAtivoSistema: () => null,
      sincronizarEstadoF12Global: async () => null,
      window: { location: { origin: 'http://localhost' } }
    };
    sandbox.window.window = sandbox.window;
    sandbox.window.PerformanceMonitor = null;
    vm.runInNewContext(source, sandbox);

    await sandbox.carregarDashboard(TODAY, TODAY);
    assert.equal(metric.textContent, '—');
  });

  it('refresh forçado da margem ignora uma resposta anterior ainda pendente', async () => {
    const source = fs.readFileSync(path.join(ROOT, 'frontend/erp/js/dashboard-margem-bruta.js'), 'utf8');
    const elements = new Map();
    const pending = [];
    const sandbox = {
      API_URL: 'http://localhost/api',
      console: { error() {} },
      localStorage: { getItem: () => 'token' },
      document: {
        getElementById(id) {
          if (!elements.has(id)) elements.set(id, { textContent: '', dataset: {} });
          return elements.get(id);
        }
      },
      fetch() {
        return new Promise((resolve) => pending.push(resolve));
      },
      window: { location: { origin: 'http://localhost' } },
      clearInterval() {},
      setInterval() {}
    };
    sandbox.window.window = sandbox.window;
    sandbox.window.document = sandbox.document;
    vm.runInNewContext(source, sandbox);

    const older = sandbox.window.carregarResumoMargemBruta();
    const newer = sandbox.window.carregarResumoMargemBruta({ force: true });
    while (pending.length < 2) await new Promise((resolve) => setImmediate(resolve));
    pending[1]({
      ok: true,
      json: async () => ({
        faturamento_bruto: 200, custo_mercadoria: 100,
        lucro_bruto: 100, margem_bruta: 50
      })
    });
    await newer;
    pending[0]({
      ok: true,
      json: async () => ({
        faturamento_bruto: 100, custo_mercadoria: 80,
        lucro_bruto: 20, margem_bruta: 20
      })
    });
    await older;

    assert.match(elements.get('dashboardMargemBrutaFat').textContent, /200,00/);
    assert.match(elements.get('dashboardMargemBrutaLucro').textContent, /100,00/);
  });
});
