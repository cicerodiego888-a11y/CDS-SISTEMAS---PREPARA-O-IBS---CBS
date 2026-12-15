'use strict';

const { after, before, beforeEach, describe, it } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const Module = require('module');
const sqlite3 = require('sqlite3');
const request = require('supertest');

const routePath = require.resolve('../../backend/rotas/vendas');
const reportServicePath = require.resolve('../../backend/services/relatorios/RelatorioVendasService');
const previousModules = new Map();
let globalF12Ativo = true;
let erroF12 = null;
let leiturasDb = 0;
let escritasDb = 0;
let sqlExecutado = [];
let opcoesRelatorioFiscal;
let app;
let sqliteDb;

const vendas = [
  {
    id: 1,
    codigo: 'FISCAL',
    data_venda: '2026-12-04',
    created_at: '2026-12-04 10:00:00',
    cliente_id: 1,
    cliente_nome: 'Cliente',
    total: 10,
    valor_fiscal: 10,
    valor_nao_fiscal: 0,
    desconto: 1,
    forma_pagamento: 'dinheiro',
    status: 'concluida',
    status_pagamento: 'quitada',
    pedido_id: null
  },
  {
    id: 2,
    codigo: 'NAO-FISCAL',
    data_venda: '2026-12-04',
    created_at: '2026-12-04 10:01:00',
    cliente_id: 1,
    cliente_nome: 'Cliente',
    total: 20,
    valor_fiscal: 0,
    valor_nao_fiscal: 20,
    desconto: 2,
    forma_pagamento: 'dinheiro',
    status: 'concluida',
    status_pagamento: 'quitada',
    pedido_id: null
  },
  {
    id: 3,
    codigo: 'MISTA',
    data_venda: '2026-12-04',
    created_at: '2026-12-04 10:02:00',
    cliente_id: 1,
    cliente_nome: 'Cliente',
    total: 30,
    valor_fiscal: 10,
    valor_nao_fiscal: 20,
    desconto: 3,
    forma_pagamento: 'misto',
    status: 'concluida',
    status_pagamento: 'quitada',
    pedido_id: null
  }
];

const itensPorVenda = {
  1: [{
    id: 11,
    venda_id: 1,
    produto_id: 101,
    produto_nome: 'Item fiscal',
    produto_codigo: 'F101',
    unidade: 'UN',
    tipo_venda: 'UNIDADE',
    quantidade: 2,
    item_fiscal: 1,
    quantidade_fiscal: 2,
    quantidade_nao_fiscal: 0,
    preco_unitario: 5,
    subtotal: 10,
    valor_fiscal: 10,
    valor_nao_fiscal: 0
  }],
  2: [{
    id: 22,
    venda_id: 2,
    produto_id: 202,
    produto_nome: 'Item não fiscal',
    produto_codigo: 'N202',
    unidade: 'UN',
    tipo_venda: 'UNIDADE',
    quantidade: 4,
    item_fiscal: 0,
    quantidade_fiscal: 0,
    quantidade_nao_fiscal: 4,
    preco_unitario: 5,
    subtotal: 20,
    valor_fiscal: 0,
    valor_nao_fiscal: 20
  }],
  3: [{
    id: 33,
    venda_id: 3,
    produto_id: 303,
    produto_nome: 'Item misto',
    produto_codigo: 'M303',
    unidade: 'UN',
    tipo_venda: 'UNIDADE',
    quantidade: 3,
    item_fiscal: 1,
    quantidade_fiscal: 1,
    quantidade_nao_fiscal: 2,
    preco_unitario: 10,
    subtotal: 30,
    valor_fiscal: 10,
    valor_nao_fiscal: 20
  }]
};

const recebimentos = [
  { venda_id: 1, tipo_recebimento: 'fiscal', forma_pagamento: 'dinheiro', valor: 10, status: 'confirmado' },
  { venda_id: 2, tipo_recebimento: 'nao_fiscal', forma_pagamento: 'dinheiro', valor: 20, status: 'confirmado' },
  { venda_id: 3, tipo_recebimento: 'fiscal', forma_pagamento: 'dinheiro', valor: 10, status: 'confirmado' },
  { venda_id: 3, tipo_recebimento: 'nao_fiscal', forma_pagamento: 'dinheiro', valor: 20, status: 'confirmado' }
];

const db = {
  all(sql, params, callback) {
    if (typeof params === 'function') callback = params;
    leiturasDb += 1;
    sqlExecutado.push(String(sql));
    sqliteDb.all(sql, params || [], callback);
  },
  get(sql, params, callback) {
    if (typeof params === 'function') callback = params;
    leiturasDb += 1;
    sqlExecutado.push(String(sql));
    sqliteDb.get(sql, params || [], callback);
  },
  run() {
    escritasDb += 1;
    throw new Error('Teste de leitura tentou alterar registros');
  }
};

function executarSql(sql, parametros = []) {
  return new Promise((resolve, reject) => {
    sqliteDb.run(sql, parametros, (err) => (err ? reject(err) : resolve()));
  });
}

function pass(req, res, next) {
  next();
}

function installMockModule(relativePath, exportsValue) {
  const filename = require.resolve(relativePath);
  previousModules.set(filename, require.cache[filename]);
  const mocked = new Module(filename, module);
  mocked.filename = filename;
  mocked.loaded = true;
  mocked.exports = exportsValue;
  require.cache[filename] = mocked;
}

before(async () => {
  sqliteDb = new sqlite3.Database(':memory:');
  await new Promise((resolve, reject) => {
    sqliteDb.exec(`
      CREATE TABLE vendas (
        id INTEGER PRIMARY KEY, codigo TEXT, data_venda TEXT, created_at TEXT,
        cliente_id INTEGER, total REAL, valor_fiscal REAL, valor_nao_fiscal REAL,
        desconto REAL, forma_pagamento TEXT, tef_transacao_id INTEGER, status TEXT,
        status_pagamento TEXT, pedido_id INTEGER, cancelada INTEGER, nfce_id INTEGER,
        operador_id INTEGER, documento_solicitado TEXT, idempotency_response_json TEXT
      );
      CREATE TABLE vendas_itens (
        id INTEGER PRIMARY KEY, venda_id INTEGER, produto_id INTEGER, quantidade REAL,
        item_fiscal INTEGER DEFAULT 0,
        quantidade_fiscal REAL, quantidade_nao_fiscal REAL, preco_unitario REAL,
        subtotal REAL, valor_fiscal REAL, valor_nao_fiscal REAL, tipo_venda TEXT,
        modo_venda TEXT
      );
      CREATE TABLE venda_recebimentos (
        id INTEGER PRIMARY KEY, venda_id INTEGER, tipo_recebimento TEXT,
        forma_pagamento TEXT, valor REAL, status TEXT
      );
      CREATE TABLE venda_pagamentos (
        id INTEGER PRIMARY KEY, venda_id INTEGER, tipo_recebimento TEXT,
        forma_pagamento TEXT, valor REAL
      );
      CREATE TABLE vendas_devolucoes (
        id INTEGER PRIMARY KEY, venda_id INTEGER, venda_item_id INTEGER,
        produto_id INTEGER, quantidade REAL, quantidade_fiscal REAL,
        quantidade_nao_fiscal REAL, valor_unitario REAL, valor_total REAL,
        motivo TEXT, created_at TEXT
      );
      CREATE TABLE clientes (id INTEGER PRIMARY KEY, nome TEXT, cpf_cnpj TEXT);
      CREATE TABLE usuarios (id INTEGER PRIMARY KEY, nome TEXT);
      CREATE TABLE produtos (
        id INTEGER PRIMARY KEY, codigo TEXT, nome TEXT, unidade TEXT,
        item_fiscal INTEGER DEFAULT 0, saldo_fiscal REAL DEFAULT 0,
        saldo_nao_fiscal REAL DEFAULT 0, estoque_atual REAL DEFAULT 0
      );
      CREATE TABLE nfce_notas (
        id INTEGER PRIMARY KEY, venda_id INTEGER, numero TEXT, status TEXT, chave_acesso TEXT
      );
      CREATE TABLE nfe_notas (
        id INTEGER PRIMARY KEY, venda_id INTEGER, numero TEXT, serie TEXT, status TEXT,
        chave_acesso TEXT, protocolo TEXT
      );
      INSERT INTO clientes VALUES (1, 'Cliente', '00000000000');
    `, (err) => (err ? reject(err) : resolve()));
  });
  for (const venda of vendas) {
    await executarSql(
      `INSERT INTO vendas (
        id, codigo, data_venda, created_at, cliente_id, total, valor_fiscal,
        valor_nao_fiscal, desconto, forma_pagamento, status, status_pagamento, cancelada
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
      [
        venda.id, venda.codigo, venda.data_venda, venda.created_at, venda.cliente_id,
        venda.total, venda.valor_fiscal, venda.valor_nao_fiscal, venda.desconto,
        venda.forma_pagamento, venda.status, venda.status_pagamento
      ]
    );
    for (const item of itensPorVenda[venda.id] || []) {
      await executarSql(
        `INSERT INTO vendas_itens (
          id, venda_id, produto_id, quantidade, item_fiscal, quantidade_fiscal,
          quantidade_nao_fiscal, preco_unitario, subtotal, valor_fiscal,
          valor_nao_fiscal, tipo_venda, modo_venda
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          item.id, item.venda_id, item.produto_id, item.quantidade, item.item_fiscal,
          item.quantidade_fiscal, item.quantidade_nao_fiscal, item.preco_unitario,
          item.subtotal, item.valor_fiscal, item.valor_nao_fiscal,
          item.tipo_venda, item.modo_venda || 'unidade'
        ]
      );
      await executarSql(
        'INSERT OR IGNORE INTO produtos (id, codigo, nome, unidade, item_fiscal) VALUES (?, ?, ?, ?, ?)',
        [item.produto_id, item.produto_codigo, item.produto_nome, item.unidade, item.item_fiscal]
      );
    }
  }
  for (const pagamento of recebimentos) {
    await executarSql(
      `INSERT INTO venda_recebimentos (venda_id, tipo_recebimento, forma_pagamento, valor, status)
       VALUES (?, ?, ?, ?, ?)`,
      [
        pagamento.venda_id, pagamento.tipo_recebimento, pagamento.forma_pagamento,
        pagamento.valor, pagamento.status
      ]
    );
  }

  installMockModule('../../backend/database', db);
  installMockModule('../../backend/services/F12PolicyService', {
    obterEstadoGlobal(callback) {
      callback(erroF12, globalF12Ativo);
    }
  });
  installMockModule('../../backend/middleware/validarCaixaAberto', {
    validarCaixaAberto: pass,
    validarCaixaSeOrigemPdv: pass,
    validarCaixaAbertoCancelamentoVenda: pass,
    validarCaixaAbertoDevolucaoVenda: pass
  });
  installMockModule('../../backend/middleware/exigirSenhaAdmin', { exigirSenhaAdmin: pass });
  installMockModule('../../backend/services/relatorios/RelatorioVendasService', {
    async gerarRelatorioFiscal(options) {
      opcoesRelatorioFiscal = options;
      return options.modoFiscalGlobal
        ? {
          success: true,
          tipo: 'A',
          resumo: { vendas: 2, itens: 3, valor_periodo: 20 },
          vendas: [{ id: 3, total: 10, valor_fiscal: 10, quantidade_itens: 1 }]
        }
        : {
          success: true,
          tipo: 'B',
          resumo: { vendas: 3, itens: 9, valor_periodo: 60 },
          vendas: [{ id: 2, total: 20, valor_nao_fiscal: 20, quantidade_itens: 1 }]
        };
    }
  });
  installMockModule('../../backend/services/vendas/VendaFinanceiroService', {
    agoraLocalBrasil: () => '2026-12-04T12:00:00'
  });
  installMockModule('../../backend/services/vendas/VendaApplicationService', { criarVenda() {} });
  installMockModule('../../backend/services/vendas/VendaPagamentoService', {
    preCalcularDistribuicao() {},
    consultarPagamentoNaoFiscal(req, res) {
      res.status(200).json({
        venda_id: Number(req.params.id),
        status_pagamento: 'aguardando_nao_fiscal',
        valor_nao_fiscal: 1.99,
        valor_recebido_nao_fiscal: 0,
        saldo_pendente: 1.99,
        recebimentos_nao_fiscal: [],
        aguardando_pagamento: true
      });
    },
    registrarPagamentoNaoFiscal(req, res) {
      res.status(200).json({ ok: true, venda_id: Number(req.params.id) });
    }
  });
  installMockModule('../../backend/services/vendas/PdvPrecoCadastroService', { gravarPrecoCadastroImediato() {} });
  installMockModule('../../backend/services/vendas/VendaDevolucaoService', { devolverParcial() {} });
  installMockModule('../../backend/services/vendas/VendaCancelamentoService', {
    cancelarVendaPut() {},
    cancelarVendaPost() {}
  });
  installMockModule('../../backend/services/vendas/VendaAguardandoTefService', {
    confirmarPagamentoTef() {},
    cancelarAguardandoPorRecusa() {},
    liberarFormaPagamentoTef() {},
    persistirAguardandoTefSequencial() {},
    recomporComposicaoFiscalSequencial() {},
    deveBloquearFinalizacaoUnitaria() {
      return { bloqueado: false };
    },
    CODIGO_BLOQUEIO_FINALIZACAO: 'COMPOSICAO_SEQUENCIAL_PROTEGIDA'
  });
  installMockModule('../../backend/services/fechamento-fiscal/NfceSituacaoFiscalService', {
    async classificarSituacoesFiscaisPorVenda(database, ids) {
      return new Map(ids.map((id) => [Number(id), { situacao: 'SEM_DOCUMENTO' }]));
    }
  });
  installMockModule('../../backend/services/fiscal/nfeDevolucaoVenda', {
    emitirNFeDevolucaoVenda() {},
    prepararNfeDevolucaoVenda() {},
    obterNfeDevolucaoVendaPorId() {},
    listarHistoricoDevolucaoVenda() {},
    cancelarNfeDevolucaoOficial() {},
    consultarSituacaoDevolucao() {},
    reenviarNfeDevolucao() {},
    listarEventosDevolucao() {},
    obterPainelStatus() {},
    obterXmlVersionado() {}
  });
  installMockModule('../../backend/services/vendas/recebimentoPagamento', {
    mapearPagamentoRespostaApi(linha) {
      const grupo = linha.tipo_recebimento === 'fiscal' ? 'A'
        : (linha.tipo_recebimento === 'nao_fiscal' ? 'B' : null);
      return {
        forma_pagamento: linha.forma_pagamento,
        valor: Number(linha.valor || 0),
        status: linha.status || null,
        grupo_recebimento: grupo
      };
    },
    agruparPagamentosExibicaoPorVenda(recs, pags) {
      const result = {};
      for (const linha of [...recs, ...pags]) {
        const id = Number(linha.venda_id);
        if (!result[id]) result[id] = [];
        result[id].push({
          forma_pagamento: linha.forma_pagamento,
          valor: Number(linha.valor || 0),
          status: linha.status || null,
          grupo_recebimento: linha.tipo_recebimento === 'fiscal' ? 'A'
            : (linha.tipo_recebimento === 'nao_fiscal' ? 'B' : null)
        });
      }
      return result;
    }
  });

  const router = require('../../backend/rotas/vendas');
  app = express();
  app.use(express.json());
  app.use('/api/vendas', router);
});

beforeEach(() => {
  globalF12Ativo = true;
  erroF12 = null;
  leiturasDb = 0;
  escritasDb = 0;
  sqlExecutado = [];
  opcoesRelatorioFiscal = null;
});

after(() => {
  for (const [filename, cached] of previousModules) {
    if (cached) require.cache[filename] = cached;
    else delete require.cache[filename];
  }
  if (previousModules.has(routePath)) {
    const cached = previousModules.get(routePath);
    if (cached) require.cache[routePath] = cached;
    else delete require.cache[routePath];
  }
  if (sqliteDb) {
    sqliteDb.close();
  }
});

describe('APIs de vendas sob F12 global', () => {
  it('ON lista vendas fiscais e mistas com somente seus totais fiscais', async () => {
    const resposta = await request(app).get('/api/vendas?todas=1&modo_fiscal=0');
    assert.equal(resposta.status, 200, JSON.stringify(resposta.body));
    assert.deepEqual(resposta.body.map((venda) => venda.id), [3, 1]);
    for (const venda of resposta.body) {
      assert.equal(venda.total, 10);
      assert.equal(venda.valor_fiscal, 10);
      assert.equal(venda.modo_fiscal_ativo, true);
      assert.equal(Object.hasOwn(venda, 'valor_nao_fiscal'), false);
      assert.equal(Object.hasOwn(venda, 'desconto'), false);
      assert.equal(Object.hasOwn(venda, 'quantidade_nao_fiscal'), false);
      assert.equal(venda.pagamentos.every((pagamento) => pagamento.grupo_recebimento === 'A'), true);
    }
    assert.equal(escritasDb, 0);
  });

  it('ON filtra venda exclusivamente não fiscal e sanitiza os detalhes da venda mista', async () => {
    const inexistente = await request(app).get('/api/vendas/2');
    assert.equal(inexistente.status, 404);
    assert.equal((await request(app).get('/api/vendas/2/detalhes')).status, 404);

    const detalhe = await request(app).get('/api/vendas/3?modo_fiscal=0');
    assert.equal(detalhe.status, 200, JSON.stringify(detalhe.body));
    assert.equal(detalhe.body.total, 10);
    assert.equal(detalhe.body.itens.length, 1);
    assert.equal(detalhe.body.itens[0].quantidade, 1);
    assert.equal(detalhe.body.itens[0].subtotal, 10);
    assert.equal(Object.hasOwn(detalhe.body.itens[0], 'quantidade_nao_fiscal'), false);
    assert.equal(Object.hasOwn(detalhe.body.itens[0], 'valor_nao_fiscal'), false);
    assert.deepEqual(detalhe.body.pagamentos.map((pagamento) => pagamento.grupo_recebimento), ['A']);

    const detalheNfce = await request(app).get('/api/vendas/3/detalhes?modo_fiscal=0');
    assert.equal(detalheNfce.status, 200);
    assert.equal(detalheNfce.body.venda.total, 10);
    assert.equal(detalheNfce.body.itens.length, 1);
    assert.equal(detalheNfce.body.itens[0].subtotal, 10);
    assert.equal(Object.hasOwn(detalheNfce.body.venda, 'valor_nao_fiscal'), false);
    assert.equal(escritasDb, 0);
  });

  it('ON força relatórios fiscais mesmo com modo_fiscal=0 e remove colunas gerenciais', async () => {
    const query = '?data_inicio=2026-12-01&data_fim=2026-12-04&modo_fiscal=0';
    const fechamento = await request(app).get(`/api/vendas/relatorio/fechamento-caixa${query}`);
    assert.equal(fechamento.status, 200);
    assert.equal(fechamento.body.modo_fiscal_ativo, true);
    assert.equal(Object.hasOwn(fechamento.body.resumo, 'total_descontos'), false);

    const produtos = await request(app).get(`/api/vendas/relatorio/produtos-mais-vendidos${query}`);
    assert.equal(produtos.status, 200);
    assert.equal(Object.hasOwn(produtos.body.produtos[0], 'quantidade_nao_fiscal'), false);
    assert.equal(Object.hasOwn(produtos.body.produtos[0], 'total_vendido_nao_fiscal'), false);

    const periodo = await request(app).get(`/api/vendas/relatorio/periodo${query}`);
    assert.equal(periodo.status, 200);
    assert.equal(periodo.body.dias[0].valor_total, 20);

    const fiscal = await request(app).get(`/api/vendas/relatorio/fiscal${query}&tipo=B`);
    assert.equal(fiscal.status, 200);
    assert.equal(opcoesRelatorioFiscal.modoFiscalGlobal, true);
    assert.equal(opcoesRelatorioFiscal.tipo, 'B');
    assert.equal(fiscal.body.tipo, 'A');
    assert.equal(Object.hasOwn(fiscal.body.vendas[0], 'valor_nao_fiscal'), false);
    assert.equal(escritasDb, 0);
  });

  it('serviço de relatório limita ON à parcela fiscal e mantém B comercial no OFF', async () => {
    const mockedService = require.cache[reportServicePath];
    delete require.cache[reportServicePath];
    let gerarRelatorioFiscal;
    try {
      ({ gerarRelatorioFiscal } = require('../../backend/services/relatorios/RelatorioVendasService'));
    } finally {
      require.cache[reportServicePath] = mockedService;
    }

    const periodo = { dataInicio: '2026-12-01', dataFim: '2026-12-04' };
    const fiscal = await gerarRelatorioFiscal({
      ...periodo,
      tipo: 'B',
      modoFiscalGlobal: true
    }, { db });
    assert.equal(fiscal.tipo, 'A');
    assert.equal(fiscal.resumo.valor_periodo, 20);
    assert.equal(fiscal.vendas.length, 2);
    assert.equal(fiscal.vendas.every((venda) => venda.classificacao_venda === 'FISCAL'), true);
    assert.equal(Object.hasOwn(fiscal.vendas[0], 'valor_nao_fiscal'), false);

    const comercial = await gerarRelatorioFiscal({
      ...periodo,
      tipo: 'B',
      modoFiscalGlobal: false
    }, { db });
    assert.equal(comercial.tipo, 'B');
    assert.equal(comercial.vendas.some((venda) => venda.valor_nao_fiscal > 0), true);
    assert.equal(escritasDb, 0);
  });

  it('OFF preserva listagem e detalhes comerciais completos', async () => {
    globalF12Ativo = false;
    const listagem = await request(app).get('/api/vendas?todas=1');
    assert.equal(listagem.status, 200);
    assert.equal(listagem.body.length, 3);
    assert.equal(listagem.body.find((venda) => venda.id === 3).total, 30);
    assert.equal(listagem.body.find((venda) => venda.id === 3).valor_nao_fiscal, 20);
    assert.equal(listagem.body.every((venda) => venda.modo_fiscal_ativo === false), true);

    const detalhe = await request(app).get('/api/vendas/3');
    assert.equal(detalhe.status, 200);
    assert.equal(detalhe.body.total, 30);
    assert.equal(detalhe.body.modo_fiscal_ativo, false);
    assert.equal(detalhe.body.itens[0].quantidade_nao_fiscal, 2);
    assert.equal(detalhe.body.itens[0].valor_nao_fiscal, 20);
    assert.equal(detalhe.body.pagamentos.length, 2);
    assert.equal(escritasDb, 0);
  });

  it('ON omite venda B mesmo com flags fiscais no item e saldo fiscal no produto; OFF mantém a venda completa', async () => {
    await executarSql(
      `INSERT INTO vendas (
        id, codigo, data_venda, created_at, cliente_id, total, valor_fiscal,
        valor_nao_fiscal, desconto, forma_pagamento, status, status_pagamento, cancelada
      ) VALUES (6, 'NAO-FISCAL-SALDO-FISCAL', '2026-12-04', '2026-12-04 10:05:00', 1, 15, 15, 0, 0, 'dinheiro', 'concluida', 'quitada', 0)`
    );
    await executarSql(
      `INSERT INTO produtos (
        id, codigo, nome, unidade, item_fiscal, saldo_fiscal, saldo_nao_fiscal, estoque_atual
      ) VALUES (606, 'N606', 'Produto com saldo fiscal', 'UN', 1, 2, 0, 2)`
    );
    await executarSql(
      `INSERT INTO vendas_itens (
        id, venda_id, produto_id, quantidade, item_fiscal, quantidade_fiscal,
        quantidade_nao_fiscal, preco_unitario, subtotal, valor_fiscal,
        valor_nao_fiscal, tipo_venda, modo_venda
      ) VALUES (66, 6, 606, 1, 1, 1, 0, 15, 15, 15, 0, 'UNIDADE', 'unidade')`
    );
    await executarSql(
      `INSERT INTO venda_recebimentos (venda_id, tipo_recebimento, forma_pagamento, valor, status)
       VALUES (6, 'nao_fiscal', 'dinheiro', 15, 'confirmado')`
    );

    try {
      const listaFiscal = await request(app).get('/api/vendas?todas=1');
      assert.equal(listaFiscal.status, 200);
      assert.equal(listaFiscal.body.some((venda) => venda.id === 6), false);
      assert.equal((await request(app).get('/api/vendas/6')).status, 404);

      globalF12Ativo = false;
      const listaComercial = await request(app).get('/api/vendas?todas=1');
      assert.equal(listaComercial.status, 200);
      const vendaComercial = listaComercial.body.find((venda) => venda.id === 6);
      assert.ok(vendaComercial);
      assert.equal(vendaComercial.total, 15);

      const detalheComercial = await request(app).get('/api/vendas/6');
      assert.equal(detalheComercial.status, 200);
      assert.equal(detalheComercial.body.total, 15);
      assert.equal(detalheComercial.body.itens[0].quantidade_fiscal, 1);
      assert.equal(escritasDb, 0);
    } finally {
      await executarSql('DELETE FROM vendas_itens WHERE venda_id = 6');
      await executarSql('DELETE FROM venda_recebimentos WHERE venda_id = 6');
      await executarSql('DELETE FROM vendas WHERE id = 6');
      await executarSql('DELETE FROM produtos WHERE id = 606');
    }
  });

  it('ON classifica vendas pendentes pela intenção fiscal persistida, não por valores ou itens', async () => {
    await executarSql(
      `INSERT INTO vendas (
        id, codigo, data_venda, created_at, cliente_id, total, valor_fiscal,
        valor_nao_fiscal, desconto, forma_pagamento, status, status_pagamento,
        cancelada, idempotency_response_json
      ) VALUES
        (7, 'PENDENTE-FISCAL', '2026-12-04', '2026-12-04 10:06:00', 1, 12, 12, 0, 0, 'tef', 'aguardando_pagamento', 'aguardando_pagamento', 0, ?),
        (8, 'PENDENTE-NAO-FISCAL', '2026-12-04', '2026-12-04 10:07:00', 1, 18, 18, 0, 0, 'tef', 'aguardando_pagamento', 'aguardando_pagamento', 0, ?)`,
      [
        JSON.stringify({ emitir_fiscal: true, fluxo_venda: 'fiscal' }),
        JSON.stringify({ emitir_fiscal: false, fluxo_venda: 'nao_fiscal' })
      ]
    );

    try {
      const listaFiscal = await request(app).get('/api/vendas?todas=1');
      assert.equal(listaFiscal.status, 200);
      assert.equal(listaFiscal.body.some((venda) => venda.id === 7), true);
      assert.equal(listaFiscal.body.some((venda) => venda.id === 8), false);
      assert.equal((await request(app).get('/api/vendas/7')).status, 200);
      assert.equal((await request(app).get('/api/vendas/8')).status, 404);
      assert.equal((await request(app).get('/api/vendas/7/detalhes')).status, 200);
      assert.equal((await request(app).get('/api/vendas/8/detalhes')).status, 404);
    } finally {
      await executarSql('DELETE FROM vendas WHERE id IN (7, 8)');
    }
  });

  it('histórico identifica cancelamento por flag e exibe somente devoluções fiscais no ON', async () => {
    await executarSql(
      `INSERT INTO vendas (
        id, codigo, data_venda, created_at, cliente_id, total, valor_fiscal,
        valor_nao_fiscal, desconto, forma_pagamento, status, status_pagamento, cancelada
      ) VALUES (4, 'CANCELADA-FLAG', '2026-12-04', '2026-12-04 10:03:00', 1, 30, 10, 20, 0, 'misto', 'concluida', 'quitada', 1)`
    );
    await executarSql(
      `INSERT INTO vendas_itens (
        id, venda_id, produto_id, quantidade, item_fiscal, quantidade_fiscal,
        quantidade_nao_fiscal, preco_unitario, subtotal, valor_fiscal,
        valor_nao_fiscal, tipo_venda, modo_venda
      ) VALUES (44, 4, 404, 3, 1, 1, 2, 10, 30, 10, 20, 'UNIDADE', 'unidade')`
    );
    await executarSql(
      `INSERT INTO vendas (
        id, codigo, data_venda, created_at, cliente_id, total, valor_fiscal,
        valor_nao_fiscal, desconto, forma_pagamento, status, status_pagamento, cancelada
      ) VALUES (5, 'CANCELADA-STATUS', '2026-12-04', '2026-12-04 10:04:00', 1, 5, 5, 0, 0, 'pix', 'cancelada', 'cancelada', 0)`
    );
    await executarSql(
      `INSERT INTO vendas_itens (
        id, venda_id, produto_id, quantidade, item_fiscal, quantidade_fiscal,
        quantidade_nao_fiscal, preco_unitario, subtotal, valor_fiscal,
        valor_nao_fiscal, tipo_venda, modo_venda
      ) VALUES (55, 5, 505, 1, 1, 1, 0, 5, 5, 5, 0, 'UNIDADE', 'unidade')`
    );
    await executarSql("INSERT INTO produtos (id, codigo, nome, unidade, item_fiscal) VALUES (404, 'P404', 'Item misto devolvido', 'UN', 1)");
    await executarSql(
      `INSERT INTO venda_recebimentos (venda_id, tipo_recebimento, forma_pagamento, valor, status)
       VALUES (4, 'fiscal', 'pix', 7, 'aprovado'), (4, 'fiscal', 'pix', 3, 'estornado'),
         (4, 'nao_fiscal', 'dinheiro', 20, 'aprovado'),
         (5, 'fiscal', 'pix', 5, 'estornado')`
    );
    await executarSql(
      `INSERT INTO vendas_devolucoes (
        id, venda_id, venda_item_id, produto_id, quantidade, quantidade_fiscal,
        quantidade_nao_fiscal, valor_unitario, valor_total, motivo, created_at
      ) VALUES
        (1, 4, 44, 404, 1, 1, 0, 10, 10, 'devolução fiscal', '2026-12-04 11:00:00'),
        (2, 4, 44, 404, 1, 0, 1, 10, 10, 'devolução comercial', '2026-12-04 11:01:00')`
    );

    try {
      const listaFiscal = await request(app).get('/api/vendas?todas=1&modo_fiscal=0');
      assert.equal(listaFiscal.status, 200);
      const vendaFiscal = listaFiscal.body.find((venda) => venda.id === 4);
      assert.ok(vendaFiscal);
      assert.equal(vendaFiscal.status, 'cancelada');
      assert.equal(vendaFiscal.total, 10);
      assert.equal(listaFiscal.body.find((venda) => venda.id === 5).status, 'cancelada');

      const detalheFiscal = await request(app).get('/api/vendas/4?modo_fiscal=0');
      assert.equal(detalheFiscal.status, 200, JSON.stringify(detalheFiscal.body));
      assert.equal(detalheFiscal.body.status, 'cancelada');
      assert.equal(detalheFiscal.body.total, 10);
      assert.equal(detalheFiscal.body.devolucoes.length, 1);
      assert.equal(detalheFiscal.body.devolucoes[0].quantidade, 1);
      assert.equal(detalheFiscal.body.devolucoes[0].valor_devolvido, 10);
      assert.equal(Object.hasOwn(detalheFiscal.body.devolucoes[0], 'quantidade_nao_fiscal'), false);
      assert.equal(Object.hasOwn(detalheFiscal.body.devolucoes[0], 'valor_total'), false);
      assert.equal(Object.hasOwn(detalheFiscal.body.devolucoes[0], 'motivo'), false);
      assert.deepEqual(
        detalheFiscal.body.pagamentos.map((pagamento) => pagamento.grupo_recebimento),
        ['A', 'A']
      );
      const detalheStatusCancelado = await request(app).get('/api/vendas/5');
      assert.equal(detalheStatusCancelado.status, 200);
      assert.equal(detalheStatusCancelado.body.status, 'cancelada');

      globalF12Ativo = false;
      const detalheComercial = await request(app).get('/api/vendas/4');
      assert.equal(detalheComercial.status, 200, JSON.stringify(detalheComercial.body));
      assert.equal(detalheComercial.body.total, 30);
      assert.equal(detalheComercial.body.devolucoes.length, 2);
      assert.equal(detalheComercial.body.devolucoes.reduce((soma, devolucao) => soma + devolucao.quantidade, 0), 2);
      assert.equal(detalheComercial.body.devolucoes.reduce((soma, devolucao) => soma + devolucao.valor_total, 0), 20);
      assert.equal(escritasDb, 0);
    } finally {
      await executarSql('DELETE FROM vendas_devolucoes WHERE venda_id = 4');
      await executarSql('DELETE FROM venda_recebimentos WHERE venda_id = 4');
      await executarSql('DELETE FROM vendas_itens WHERE venda_id = 4');
      await executarSql('DELETE FROM vendas WHERE id = 4');
      await executarSql('DELETE FROM produtos WHERE id = 404');
      await executarSql('DELETE FROM vendas_itens WHERE venda_id = 5');
      await executarSql('DELETE FROM vendas WHERE id = 5');
    }
  });

  it('bloqueia consultas quando não consegue confirmar o F12 global', async () => {
    erroF12 = new Error('F12 indisponível');
    const resposta = await request(app).get('/api/vendas?todas=1');
    assert.equal(resposta.status, 503);
    assert.equal(leiturasDb, 0);
    assert.equal(escritasDb, 0);
  });

  it('não disponibiliza pagamentos não fiscais pelo endpoint de leitura no F12 ON', async () => {
    const resposta = await request(app).get('/api/vendas/3/pagamento-nao-fiscal');
    assert.equal(resposta.status, 403);
    assert.match(String(resposta.body.error || ''), /modo fiscal/i);
    // Lê só o status para decidir o bloqueio; não chama o serviço de saldo.
    assert.equal(leiturasDb, 1);
    assert.equal(escritasDb, 0);
  });

  it('libera consulta/registro NF no F12 ON quando status é aguardando_nao_fiscal', async () => {
    await executarSql(
      `INSERT INTO vendas (
        id, codigo, data_venda, created_at, cliente_id, total, valor_fiscal, valor_nao_fiscal,
        desconto, forma_pagamento, status, status_pagamento, pedido_id
      ) VALUES (6, 'MISTA-B', '2026-12-08', '2026-12-08 20:00:00', 1, 2.99, 1, 1.99, 0, 'misto', 'concluida', 'aguardando_nao_fiscal', NULL)`
    );
    await executarSql(
      `INSERT INTO venda_recebimentos (venda_id, tipo_recebimento, forma_pagamento, valor, status)
       VALUES (6, 'fiscal', 'cartao_debito', 1, 'aprovado')`
    );
    try {
      const getRes = await request(app).get('/api/vendas/6/pagamento-nao-fiscal');
      assert.equal(getRes.status, 200);
      assert.equal(Number(getRes.body.saldo_pendente), 1.99);

      const postRes = await request(app)
        .post('/api/vendas/6/pagamento-nao-fiscal')
        .send({ pagamentos: [{ forma_pagamento: 'dinheiro', valor: 1.99 }] });
      assert.equal(postRes.status, 200);
      assert.equal(escritasDb, 0);
    } finally {
      await executarSql('DELETE FROM venda_recebimentos WHERE venda_id = 6');
      await executarSql('DELETE FROM vendas WHERE id = 6');
    }
  });

  it('libera NF no F12 ON quando mista ficou quitada sem receber o B', async () => {
    await executarSql(
      `INSERT INTO vendas (
        id, codigo, data_venda, created_at, cliente_id, total, valor_fiscal, valor_nao_fiscal,
        desconto, forma_pagamento, status, status_pagamento, pedido_id
      ) VALUES (7, 'MISTA-BUG', '2026-12-08', '2026-12-08 21:00:00', 1, 2.99, 1, 1.99, 0, 'misto', 'concluida', 'quitada', NULL)`
    );
    await executarSql(
      `INSERT INTO venda_recebimentos (venda_id, tipo_recebimento, forma_pagamento, valor, status)
       VALUES (7, 'fiscal', 'cartao_debito', 1, 'aprovado')`
    );
    try {
      const getRes = await request(app).get('/api/vendas/7/pagamento-nao-fiscal');
      assert.equal(getRes.status, 200);
      assert.equal(Number(getRes.body.saldo_pendente), 1.99);
    } finally {
      await executarSql('DELETE FROM venda_recebimentos WHERE venda_id = 7');
      await executarSql('DELETE FROM vendas WHERE id = 7');
    }
  });

  it('não revela avaliação de venda exclusivamente não fiscal no F12 ON', async () => {
    const resposta = await request(app).get('/api/vendas/2/cancelamento/avaliacao');
    assert.equal(resposta.status, 404);
    assert.equal(leiturasDb, 1);
    assert.equal(escritasDb, 0);
  });
});
