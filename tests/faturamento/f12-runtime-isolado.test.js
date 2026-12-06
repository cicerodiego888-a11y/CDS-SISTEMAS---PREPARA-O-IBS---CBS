'use strict';

const { after, before, beforeEach, describe, it } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');

const servicePath = require.resolve('../../backend/services/faturamento/FaturamentoService');
const stubPaths = [
  '../../backend/services/configuracaoService',
  '../../backend/services/pedido/PedidoRepository',
  '../../backend/services/pedido/enums',
  '../../backend/services/vendas/VendaOrigin',
  '../../backend/services/vendas/VendaContract',
  '../../backend/services/vendas/VendaContext',
  '../../backend/services/vendas/VendaApplicationService',
  '../../backend/services/estoque/EstoqueConsumoReserva',
  '../../backend/database'
].map((relativePath) => require.resolve(relativePath));
const previousModules = new Map();

let valorConfiguracao = '1';
let erroConsulta = null;
let chamadasLeitura = 0;
let chamadasEscrita = 0;
let FaturamentoService;

const dbMock = {
  get(sql, params, callback) {
    chamadasLeitura += 1;
    assert.match(sql, /SELECT valor FROM configuracoes WHERE chave = \?/);
    assert.deepEqual(params, ['f12_global_ativo']);
    if (erroConsulta) return callback(erroConsulta);
    return callback(null, valorConfiguracao == null ? null : { valor: valorConfiguracao });
  },
  run() {
    chamadasEscrita += 1;
    throw new Error('O teste de leitura não pode escrever no banco');
  }
};

function installMockModule(filename, exportsValue) {
  const mocked = new Module(filename, module);
  mocked.filename = filename;
  mocked.loaded = true;
  mocked.exports = exportsValue;
  require.cache[filename] = mocked;
}

before(() => {
  const stubs = [
    { recursoHabilitado: () => true },
    {},
    { PedidoStatus: {} },
    { FATURAMENTO: 'FATURAMENTO' },
    { criarVendaContract: () => ({}) },
    { criarVendaContext: () => ({}) },
    {},
    { consumirReservasDaVenda: async () => {} },
    dbMock
  ];

  for (let index = 0; index < stubPaths.length; index += 1) {
    const filename = stubPaths[index];
    previousModules.set(filename, require.cache[filename]);
    installMockModule(filename, stubs[index]);
  }
  previousModules.set(servicePath, require.cache[servicePath]);
  delete require.cache[servicePath];
  FaturamentoService = require('../../backend/services/faturamento/FaturamentoService');
});

beforeEach(() => {
  valorConfiguracao = '1';
  erroConsulta = null;
  chamadasLeitura = 0;
  chamadasEscrita = 0;
});

after(() => {
  for (const [filename, cached] of previousModules) {
    if (cached) require.cache[filename] = cached;
    else delete require.cache[filename];
  }
});

describe('Runtime isolado do FaturamentoService — F12 global', () => {
  it('lê F12 ON/OFF da configuração global', async () => {
    assert.equal(await FaturamentoService.modoOperacionalFiscalAtivo(), true);
    valorConfiguracao = '0';
    assert.equal(await FaturamentoService.modoOperacionalFiscalAtivo(), false);
    assert.equal(chamadasLeitura, 2);
    assert.equal(chamadasEscrita, 0);
  });

  it('normaliza os valores booleanos persistidos', async () => {
    valorConfiguracao = 'true';
    assert.equal(await FaturamentoService.modoOperacionalFiscalAtivo(), true);
    valorConfiguracao = 'false';
    assert.equal(await FaturamentoService.modoOperacionalFiscalAtivo(), false);
  });

  it('propaga falha, ausência ou valor inválido da configuração', async () => {
    erroConsulta = new Error('SQLite indisponível');
    await assert.rejects(FaturamentoService.modoOperacionalFiscalAtivo(), /SQLite indisponível/);

    erroConsulta = null;
    valorConfiguracao = null;
    await assert.rejects(FaturamentoService.modoOperacionalFiscalAtivo(), /não encontrada/);

    valorConfiguracao = 'desconhecido';
    await assert.rejects(FaturamentoService.modoOperacionalFiscalAtivo(), /inválida/);
    assert.equal(chamadasEscrita, 0);
  });
});
