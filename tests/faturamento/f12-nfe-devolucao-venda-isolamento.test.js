'use strict';

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const sqlite3 = require('sqlite3').verbose();

const ROOT = path.join(__dirname, '../..');
const routeSource = fs.readFileSync(path.join(ROOT, 'backend/rotas/vendas.js'), 'utf8');
const helperStart = routeSource.indexOf('function quantidadeFiscalVerificavel(');
const helperEnd = routeSource.indexOf('function exprValorFiscalVenda(', helperStart);
assert.ok(helperStart >= 0 && helperEnd > helperStart, 'Helpers de isolamento F12 não encontrados.');
const helpersSource = routeSource.slice(helperStart, helperEnd);

function criarApi(db) {
  return new Function('db', `
    ${helpersSource}
    return {
      carregarClassificacaoFiscalItensDevolucaoVenda,
      temParcelaFiscalVerificavelDevolucao,
      sanitizarPreparacaoDevolucaoF12,
      sanitizarHistoricoDevolucaoF12,
      sanitizarPayloadDevolucaoConformeF12
    };
  `)(db);
}

function run(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, (error) => error ? reject(error) : resolve());
  });
}

function criarPreparacao() {
  return {
    tipoDocumento: 'DEVOLUCAO',
    refNFe: '12345678901234567890123456789012345678901234',
    venda: { id: 501, cliente_nome: 'Cliente Fiscal', total: 999.99 },
    itens: [
      { venda_item_id: 5011, produto_id: 11, produto_nome: 'Fiscal', quantidade: 3, quantidade_maxima: 3, quantidade_vendida: 3, quantidade_devolvida: 0, saldo: 3, ncm: '12345678', unidade: 'UN', cfop: '1202', tributosEspelhados: { icms: { vBC: 30 } } },
      { venda_item_id: 5012, produto_id: 12, produto_nome: 'Misto', quantidade: 4, quantidade_maxima: 4, quantidade_vendida: 5, quantidade_devolvida: 1, saldo: 4, ncm: '87654321', unidade: 'UN', cfop: '1202', tributosEspelhados: { icms: { vBC: 40 } } },
      { venda_item_id: 5013, produto_id: 13, produto_nome: 'Gerencial', quantidade: 7, quantidade_maxima: 7, quantidade_vendida: 7, quantidade_devolvida: 0, saldo: 7 }
    ],
    itensPainel: [
      { venda_item_id: 5011, quantidade_vendida: 3, quantidade_devolvida: 0, saldo: 3, status: 'nao_devolvido' },
      { venda_item_id: 5012, quantidade_vendida: 5, quantidade_devolvida: 1, saldo: 4, status: 'parcialmente_devolvido' },
      { venda_item_id: 5013, quantidade_vendida: 7, quantidade_devolvida: 0, saldo: 7 }
    ],
    controleSaldo: {
      statusVenda: 'parcialmente_devolvido',
      totais: { vendido: 15, devolvido: 1, saldo: 14 },
      itens: [
        { venda_item_id: 5011, quantidade_vendida: 3, quantidade_devolvida: 0, saldo: 3 },
        { venda_item_id: 5012, quantidade_vendida: 5, quantidade_devolvida: 1, saldo: 4 },
        { venda_item_id: 5013, quantidade_vendida: 7, quantidade_devolvida: 0, saldo: 7, quantidade_nao_fiscal: 7 }
      ]
    },
    nfeDevolucoes: [{
      id: 71,
      chave_acesso: 'chave-fiscal-devolucao',
      quantidade_total: 8,
      itens: [
        { venda_item_id: 5012, quantidade: 1, quantidade_vendida: 5, valor_total: 10 },
        { venda_item_id: 5013, quantidade: 7, quantidade_vendida: 7, valor_nao_fiscal: 70 }
      ]
    }],
    nfeDevolucao: { id: 71, venda_id: 501, quantidade_nao_fiscal: 7 },
    tributacaoOriginal: { icms: { vBC: 30, vICMS: 0 } },
    estruturaAninhada: { resumo: { quantidade_nao_fiscal: 7, valor_gerencial: 70 } }
  };
}

function criarHistorico() {
  return {
    nfeOriginal: { chave: 'chave-original', numero: 8, serie: 1, cliente: 'Cliente Fiscal' },
    controleSaldo: {
      statusVenda: 'parcialmente_devolvido',
      totais: { vendido: 15, devolvido: 1, saldo: 14 },
      itens: [
        { venda_item_id: 5011, quantidade_vendida: 3, quantidade_devolvida: 0, saldo: 3 },
        { venda_item_id: 5012, quantidade_vendida: 5, quantidade_devolvida: 1, saldo: 4 },
        { venda_item_id: 5013, quantidade_vendida: 7, quantidade_devolvida: 0, saldo: 7 }
      ]
    },
    devolucoes: [{
      id: 71,
      quantidade_total: 8,
      itens: [
        { venda_item_id: 5012, quantidade: 1, quantidade_vendida: 5, saldo_apos: 1 },
        { venda_item_id: 5013, quantidade: 7, quantidade_vendida: 7, quantidade_nao_fiscal: 7 }
      ],
      detalheAninhado: { valor_gerencial: 70 }
    }]
  };
}

describe('Isolamento F12 na devolução NF-e de venda', () => {
  let db;
  let api;

  before(async () => {
    db = new sqlite3.Database(':memory:');
    await run(db, 'CREATE TABLE vendas (id INTEGER PRIMARY KEY)');
    await run(db, `CREATE TABLE vendas_itens (
      id INTEGER PRIMARY KEY,
      venda_id INTEGER NOT NULL,
      item_fiscal INTEGER,
      quantidade REAL,
      quantidade_fiscal REAL
    )`);
    await run(db, 'INSERT INTO vendas (id) VALUES (501), (502), (503), (504)');
    await run(db, `INSERT INTO vendas_itens
      (id, venda_id, item_fiscal, quantidade, quantidade_fiscal)
      VALUES
      (5011, 501, 1, 3, 3),
      (5012, 501, 1, 5, 2),
      (5013, 501, 0, 7, NULL),
      (5021, 502, 0, 4, NULL),
      (5031, 503, 0, 2, NULL),
      (5041, 504, 1, 2, 2)`);
    api = criarApi(db);
  });

  after(() => new Promise((resolve, reject) => {
    if (!db) return resolve();
    db.close((error) => error ? reject(error) : resolve());
  }));

  it('ON: preserva identificação e dados fiscais necessários para preparação', async () => {
    const contexto = await api.carregarClassificacaoFiscalItensDevolucaoVenda(504);
    const original = {
      tipoDocumento: 'DEVOLUCAO',
      refNFe: '12345678901234567890123456789012345678901234',
      venda: { id: 504, cliente_nome: 'Cliente Fiscal', total: 25 },
      itens: [{ venda_item_id: 5041, produto_id: 11, produto_nome: 'Fiscal', quantidade: 2, quantidade_maxima: 2, quantidade_vendida: 2, quantidade_devolvida: 0, saldo: 2, ncm: '12345678', unidade: 'UN', cfop: '1202', tributosEspelhados: { icms: { vBC: 20 } } }],
      itensPainel: [{ venda_item_id: 5041, quantidade_vendida: 2, quantidade_devolvida: 0, saldo: 2 }],
      controleSaldo: { totais: { vendido: 2, devolvido: 0, saldo: 2 } }
    };
    const resultado = api.sanitizarPreparacaoDevolucaoF12(original, contexto);
    assert.equal(resultado.refNFe, original.refNFe);
    assert.equal(resultado.venda.cliente_nome, 'Cliente Fiscal');
    assert.equal(resultado.venda.total, undefined);
    assert.ok(resultado.itens.some((item) => item.venda_item_id === 5041 && item.ncm === '12345678'));
    assert.ok(resultado.itens.some((item) => item.venda_item_id === 5041 && item.cfop === '1202'));
  });

  it('ON: filtra linha não fiscal e total comercial de venda mista', async () => {
    const contexto = await api.carregarClassificacaoFiscalItensDevolucaoVenda(501);
    const original = criarPreparacao();
    const snapshot = JSON.stringify(original);
    const resultado = api.sanitizarPreparacaoDevolucaoF12(original, contexto);
    assert.deepEqual(resultado.itens.map((item) => item.venda_item_id), [5011, 5012]);
    assert.deepEqual(resultado.itensPainel.map((item) => item.venda_item_id), [5011, 5012]);
    assert.deepEqual(resultado.controleSaldo.itens.map((item) => item.venda_item_id), [5011, 5012]);
    assert.deepEqual(resultado.controleSaldo.totais, { comprado: 5, vendido: 5, devolvido: 1, saldo: 4 });
    assert.equal(JSON.stringify(resultado).includes('nao_fiscal'), false);
    assert.equal(JSON.stringify(resultado).includes('gerencial'), false);
    assert.equal(resultado.nfeDevolucao, undefined);
    assert.equal(JSON.stringify(original), snapshot, 'preparação filtrada não deve mutar dados da emissão');
  });

  it('ON: recusa preparação sem parcela fiscal verificável', async () => {
    const contexto = await api.carregarClassificacaoFiscalItensDevolucaoVenda(502);
    assert.equal(api.temParcelaFiscalVerificavelDevolucao(contexto), false);
    assert.equal(contexto.itens.get(5021).quantidadeFiscal, 0);
    assert.match(routeSource, /VENDA_SEM_PARCELA_FISCAL/);
  });

  it('OFF: preserva o objeto comercial integral sem sanitização', async () => {
    const contexto = await api.carregarClassificacaoFiscalItensDevolucaoVenda(501);
    const payload = criarPreparacao();
    const resultado = api.sanitizarPayloadDevolucaoConformeF12(payload, contexto, false, 'preparacao');
    assert.equal(resultado, payload);
    assert.equal(resultado.venda.total, 999.99);
    assert.ok(resultado.itens.some((item) => item.venda_item_id === 5013));
  });

  it('OFF: histórico integral permanece sem filtragem', async () => {
    const contexto = await api.carregarClassificacaoFiscalItensDevolucaoVenda(501);
    const payload = criarHistorico();
    const resultado = api.sanitizarPayloadDevolucaoConformeF12(payload, contexto, false, 'historico');
    assert.equal(resultado, payload);
    assert.equal(resultado.controleSaldo.itens.length, 3);
    assert.equal(resultado.devolucoes[0].itens.length, 2);
  });

  it('OFF: venda exclusivamente não fiscal preserva o payload anterior', async () => {
    const contexto = await api.carregarClassificacaoFiscalItensDevolucaoVenda(502);
    const payload = {
      venda: { id: 502, total: 25 },
      itens: [{ venda_item_id: 5021, quantidade: 4, quantidade_nao_fiscal: 4 }]
    };
    const resultado = api.sanitizarPayloadDevolucaoConformeF12(payload, contexto, false, 'preparacao');
    assert.equal(resultado, payload);
    assert.equal(resultado.itens[0].quantidade, 4);
    assert.equal(resultado.itens[0].quantidade_nao_fiscal, 4);
  });

  it('item não fiscal com quantidade_fiscal nula nunca usa quantidade total como fallback', async () => {
    const contexto = await api.carregarClassificacaoFiscalItensDevolucaoVenda(503);
    assert.equal(contexto.itens.get(5031).quantidadeFiscal, 0);
    assert.equal(api.temParcelaFiscalVerificavelDevolucao(contexto), false);
  });

  it('ON: histórico filtra linhas não fiscais em controleSaldo e devoluções aninhadas', async () => {
    const contexto = await api.carregarClassificacaoFiscalItensDevolucaoVenda(501);
    const resultado = api.sanitizarHistoricoDevolucaoF12(criarHistorico(), contexto);
    assert.deepEqual(resultado.controleSaldo.itens.map((item) => item.venda_item_id), [5011, 5012]);
    assert.deepEqual(resultado.devolucoes[0].itens.map((item) => item.venda_item_id), [5012]);
    assert.equal(resultado.devolucoes[0].quantidade_total, 1);
    assert.equal(JSON.stringify(resultado).includes('nao_fiscal'), false);
    assert.equal(JSON.stringify(resultado).includes('gerencial'), false);
  });

  it('ambas as rotas confirmam F12 antes de executar os serviços', () => {
    assert.match(routeSource, /router\.get\('\/:id\/nfe-devolucao\/preparar', exigirEstadoGlobalF12,/);
    assert.match(routeSource, /router\.get\('\/:id\/nfe-devolucao\/historico', exigirEstadoGlobalF12,/);
    assert.match(routeSource, /F12PolicyService\.obterEstadoGlobal\(\(err, ativo\) =>/);
  });

  it('falha de confirmação responde HTTP 503 sem chamar next nem incluir dados', () => {
    const middlewareSource = routeSource.slice(
      routeSource.indexOf('function exigirEstadoGlobalF12('),
      routeSource.indexOf('function quantidadeFiscalVerificavel(')
    );
    const middleware = new Function('F12PolicyService', `
      ${middlewareSource}
      return exigirEstadoGlobalF12;
    `)({
      obterEstadoGlobal: (callback) => callback(new Error('offline'), null)
    });
    let status;
    let body;
    let nextCalled = false;
    middleware({}, {
      status(code) { status = code; return this; },
      json(value) { body = value; return this; }
    }, () => { nextCalled = true; });
    assert.equal(status, 503);
    assert.equal(nextCalled, false);
    assert.deepEqual(body, { error: 'Não foi possível confirmar a política fiscal global.' });
  });

  it('F12 ON e OFF chamam os serviços sem alterar emissão ou XML', () => {
    assert.match(routeSource, /prepararNfeDevolucaoVenda\(vendaId\)/);
    assert.match(routeSource, /listarHistoricoDevolucaoVenda\(vendaId\)/);
    assert.match(routeSource, /sanitizarPayloadDevolucaoConformeF12/);
  });
});
