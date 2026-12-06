'use strict';

const { after, before, beforeEach, describe, it } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const Module = require('module');
const request = require('supertest');

const routePath = require.resolve('../../backend/rotas/produtos');
const previousModules = new Map();
let globalF12Ativo = true;
let erroF12 = null;
let app;
let leiturasDb;
let escritasDb;
let sqlExecutado = [];
let opcoesBusca;

const produto = {
  id: 1,
  codigo: 'F12-PROD-1',
  nome: 'Produto de teste',
  unidade: 'UN',
  preco_compra: 3,
  preco_venda: 5,
  saldo_fiscal: 5,
  saldo_nao_fiscal: 7,
  reservado_fiscal: 1,
  reservado_nao_fiscal: 2,
  estoque_atual: 12,
  estoque_minimo: 1,
  produto_fracionado: 0,
  vendido_por_peso: 0,
  controla_estoque: 1,
  controlar_validade: 0,
  categoria_nome: 'Teste',
  subcategoria_nome: ''
};
const produtoOriginal = { ...produto };

function installMockModule(filename, exportsValue) {
  const mocked = new Module(filename, module);
  mocked.filename = filename;
  mocked.loaded = true;
  mocked.exports = exportsValue;
  require.cache[filename] = mocked;
}

function cloneProduto() {
  return { ...produto };
}

const db = {
  all(sql, params, callback) {
    if (typeof params === 'function') callback = params;
    leiturasDb += 1;
    sqlExecutado.push(String(sql));

    if (String(sql).includes('FROM compras_itens ci')) {
      return callback(null, [{
        ...cloneProduto(),
        categoria_nome: 'Teste',
        ultima_compra_data: '2026-12-01',
        dias_para_vencer: null,
        status_validade: null
      }]);
    }
    if (String(sql).includes('FROM produtos_ajustes_estoque')) {
      return callback(null, [{
        id: 10,
        produto_id: 1,
        motivo: 'Ajuste de teste',
        ajuste_fiscal: 1,
        ajuste_nao_fiscal: 2,
        saldo_fiscal_antes: 4,
        saldo_fiscal_depois: 5,
        saldo_nao_fiscal_antes: 5,
        saldo_nao_fiscal_depois: 7,
        estoque_total_antes: 9,
        estoque_total_depois: 12
      }]);
    }
    if (String(sql).includes('FROM produtos p') && !String(sql).includes('compras_itens ci')) {
      return callback(null, [cloneProduto()]);
    }
    if (String(sql).includes('FROM produtos') && !String(sql).includes('compras_itens ci')) {
      return callback(null, [cloneProduto()]);
    }
    if (String(sql).includes('FROM produto_atacado')) {
      return callback(null, []);
    }
    return callback(null, []);
  },
  get(sql, params, callback) {
    if (typeof params === 'function') callback = params;
    leiturasDb += 1;
    sqlExecutado.push(String(sql));
    if (String(sql).includes('FROM produtos p') && String(sql).includes('WHERE p.id = ?')) {
      return callback(null, cloneProduto());
    }
    if (String(sql).includes('FROM produtos WHERE codigo = ?')) {
      return callback(null, cloneProduto());
    }
    return callback(null, null);
  },
  run() {
    escritasDb += 1;
    throw new Error('Teste de leitura tentou escrever no banco');
  }
};

const pass = (req, res, next) => next();
const fakeSearchService = {
  async search(options) {
    opcoesBusca = options;
    return { itens: [cloneProduto()], meta: {} };
  }
};

before(() => {
  const moduleStubs = {
    '../../backend/database': db,
    '../../backend/services/auditoria': { gravarAuditoria: async () => {} },
    '../../backend/middleware/auth': {
      verificarPermissaoEspecifica: () => pass,
      exigirPerfilAjusteEstoque: () => pass
    },
    '../../backend/services/lotesService': {},
    '../../backend/services/estoqueFiscalService': {},
    '../../backend/services/ajusteEstoqueService': {
      produtoTemMovimentacoes: (conn, id, callback) => callback(null, false),
      produtoTemVendas: (conn, id, callback) => callback(null, false),
      aplicarAjusteEstoqueProduto() {},
      definirSaldosIniciaisProduto() {}
    },
    '../../backend/services/fiscalNaoFiscal/constants': {
      TipoSaldo: {},
      normalizarTipoSaldo: (value) => value
    },
    '../../backend/services/excluirProdutoService': { excluirProdutoCadastro: async () => {} },
    '../../backend/services/estoque/empresaControlaValidadeConfig': {},
    '../../backend/services/reportFiscalHelpers': {
      sqlRankingProdutos: () => '',
      isModoFiscalRelatorio: (value) => value === '1' || value === 'true'
    },
    '../../backend/motores/produto-identidade': { espelharIdentificadoresSafe: async () => {} },
    '../../backend/motores/produto-identidade/services/PdvProdutoIdentificacaoService': class {
      async identificar() {
        return { encontrado: true, produto: cloneProduto() };
      }
    },
    '../../backend/motores/produto-identidade/config/produtoIdentidadeFlags': {
      isProdutoIdentidadeEnabled: () => true,
      FLAG_CHAVE: 'teste'
    },
    '../../backend/motores/produto-identidade/validators/validarPlu': {
      validarPluOpcional: () => ({ ok: true }),
      resolverFlagProdutoPesavel: () => false
    },
    '../../backend/services/produtoImagemUpload': {
      produtoImagemUpload: { single: () => pass },
      caminhoPublicoImagemProduto: () => '',
      removerArquivoImagemProduto: () => {},
      handleMulterProdutoImagemError: pass
    },
    '../../backend/services/ProdutoImagemService': { obterProdutoImagemService: () => ({}) },
    '../../backend/services/produto-embalagem/ProdutoEmbalagemService': {
      obterProdutoEmbalagemService: () => ({
        listarPorProduto: (id, callback) => callback(null, [])
      })
    },
    '../../backend/motores/mib': {
      obterMib: () => ({}),
      obterSearchService: () => fakeSearchService,
      normalizarNomeBusca: (value) => value
    },
    '../../backend/services/busca-operacional-produtos': {
      criarBuscaOperacionalProdutosService: () => ({
        buscar: async (options) => {
          opcoesBusca = options;
          return { itens: [cloneProduto()], sugestoes: [], meta: {} };
        }
      })
    },
    '../../backend/services/categorias/categoriaPadroes': {
      resolverItemFiscalCadastro: () => ({}),
      resolverFlagsNovoProduto: () => ({}),
      itemFiscalDeControleComercial: () => false,
      categoriaEhAcougueOuHortifruti: () => false,
      campoInformado: () => false
    },
    '../../backend/services/categorias/normalizacaoProdutosCategoriaEspecial': {
      normalizarProdutoCategoriaEspecial: (value) => value
    },
    '../../backend/lib/motorConversaoUnidades': {
      resolverCustoUnitarioProdutoCadastro: (value) => Number(value.preco_compra || 0)
    },
    '../../backend/services/estoque/produtoControlaEstoque': {
      normalizarFlagControlaEstoque: (value) => Number(value || 0),
      produtoControlaEstoque: (value) => Number(value?.controla_estoque ?? 1) !== 0
    },
    '../../backend/services/estoque/empresaPermiteVendaSemEstoqueConfig': {
      estaAtivadaSync: () => false
    },
    '../../backend/services/estoque/vendaSemEstoqueElegibilidade': {
      vendaSemEstoquePermitida: () => false
    },
    '../../backend/services/F12PolicyService': {
      obterEstadoGlobal(callback) {
        callback(erroF12, globalF12Ativo);
      }
    }
  };

  for (const [relativePath, exportsValue] of Object.entries(moduleStubs)) {
    const filename = require.resolve(relativePath);
    previousModules.set(filename, require.cache[filename]);
    installMockModule(filename, exportsValue);
  }
  previousModules.set(routePath, require.cache[routePath]);
  delete require.cache[routePath];

  const router = require('../../backend/rotas/produtos');
  app = express();
  app.use(express.json());
  app.use('/api/produtos', router);
});

beforeEach(() => {
  Object.assign(produto, produtoOriginal);
  globalF12Ativo = true;
  erroF12 = null;
  leiturasDb = 0;
  escritasDb = 0;
  sqlExecutado = [];
  opcoesBusca = null;
});

after(() => {
  for (const [filename, cached] of previousModules) {
    if (cached) require.cache[filename] = cached;
    else delete require.cache[filename];
  }
});

function assertPayloadFiscal(produtoResposta, nome) {
  assert.equal(produtoResposta.saldo_fiscal, 5, nome);
  assert.equal(produtoResposta.estoque_exibido, 5, nome);
  assert.equal(Object.hasOwn(produtoResposta, 'saldo_nao_fiscal'), false, nome);
  assert.equal(Object.hasOwn(produtoResposta, 'reservado_nao_fiscal'), false, nome);
  assert.equal(Object.hasOwn(produtoResposta, 'estoque_atual'), false, nome);
  assert.equal(Object.hasOwn(produtoResposta, 'estoque_total'), false, nome);
  assert.equal(Object.hasOwn(produtoResposta, 'preco_compra'), false, nome);
  assert.equal(Object.hasOwn(produtoResposta, 'estoque_minimo'), false, nome);
  assert.equal(Object.hasOwn(produtoResposta, 'valor_estoque'), false, nome);
}

describe('APIs de produtos/estoque sob F12 global', () => {
  it('ON força listagem e detalhe para fiscal mesmo com modo_fiscal=0', async () => {
    const listagem = await request(app).get('/api/produtos?modo_fiscal=0');
    assert.equal(listagem.status, 200, JSON.stringify(listagem.body));
    assert.equal(listagem.body.length, 1, JSON.stringify(sqlExecutado));
    assertPayloadFiscal(listagem.body[0], 'listagem');

    const detalhe = await request(app).get('/api/produtos/1?modo_fiscal=0');
    assert.equal(detalhe.status, 200);
    assertPayloadFiscal(detalhe.body, 'detalhe');
  });

  it('ON retorna somente saldo fiscal no relatório e SQL não projeta valores não fiscais', async () => {
    const resposta = await request(app).get('/api/produtos/relatorio-estoque?modo_fiscal=0');
    assert.equal(resposta.status, 200);
    assertPayloadFiscal(resposta.body[0], 'relatório');
    const sql = sqlExecutado.find((query) => query.includes('FROM compras_itens ci'));
    assert.match(sql, /NULL AS saldo_nao_fiscal/);
    assert.match(sql, /p\.saldo_fiscal AS estoque_atual/);
    assert.doesNotMatch(sql, /p\.saldo_nao_fiscal/);
    assert.doesNotMatch(sql, /p\.reservado_nao_fiscal/);
    assert.doesNotMatch(sql, /p\.estoque_minimo/);
    assert.doesNotMatch(sql, /p\.preco_compra/);
  });

  it('OFF preserva os dois saldos e o total atual', async () => {
    globalF12Ativo = false;
    const resposta = await request(app).get('/api/produtos?modo_fiscal=0');
    assert.equal(resposta.status, 200, JSON.stringify(resposta.body));
    assert.equal(resposta.body.length, 1, JSON.stringify(sqlExecutado));
    assert.equal(resposta.body[0].saldo_fiscal, 5);
    assert.equal(resposta.body[0].saldo_nao_fiscal, 7);
    assert.equal(resposta.body[0].reservado_nao_fiscal, 2);
    assert.equal(resposta.body[0].estoque_atual, 12);
    assert.equal(resposta.body[0].estoque_exibido, 12);

    const modoFiscalLegado = await request(app).get('/api/produtos?modo_fiscal=1');
    assert.equal(modoFiscalLegado.status, 200);
    assert.equal(modoFiscalLegado.body[0].saldo_nao_fiscal, 7);
    assert.equal(modoFiscalLegado.body[0].estoque_atual, 12);
    assert.equal(modoFiscalLegado.body[0].estoque_exibido, 5);
  });

  it('busca operacional e consulta PDV recebem modo fiscal global apesar do query 0', async () => {
    const operacional = await request(app)
      .get('/api/produtos/busca-operacional?q=teste&modo_fiscal=0');
    assert.equal(operacional.status, 200);
    assert.equal(opcoesBusca.modoFiscal, true);
    assertPayloadFiscal(operacional.body.itens[0], 'busca operacional');

    const pdv = await request(app)
      .get('/api/produtos/consulta-pdv/buscar?q=teste&modo_fiscal=0');
    assert.equal(pdv.status, 200);
    assert.equal(opcoesBusca.modoFiscal, true);
    assertPayloadFiscal(pdv.body[0], 'consulta PDV');

    const identificacao = await request(app)
      .get('/api/produtos/identificar?codigo=F12-PROD-1');
    assert.equal(identificacao.status, 200);
    assertPayloadFiscal(identificacao.body.produto, 'identificação PDV');
  });

  it('valida disponibilidade F×NF no backend sem expor saldos e ignora modo_fiscal do cliente', async () => {
    const validar = async (saldoFiscal, saldoNaoFiscal, quantidade, modoFiscalGlobal, itemFiscal = 1) => {
      Object.assign(produto, {
        saldo_fiscal: saldoFiscal,
        saldo_nao_fiscal: saldoNaoFiscal,
        reservado_fiscal: 0,
        reservado_nao_fiscal: 0,
        estoque_atual: saldoFiscal + saldoNaoFiscal,
        item_fiscal: itemFiscal
      });
      globalF12Ativo = modoFiscalGlobal;
      const resposta = await request(app)
        .post('/api/produtos/validar-disponibilidade-pdv')
        .send({ produto_id: 1, quantidade_estoque: quantidade, modo_fiscal: 0 });
      assert.deepEqual(Object.keys(resposta.body).sort(), ['codigo', 'mensagem', 'permitido']);
      assert.equal(Object.hasOwn(resposta.body, 'saldo_fiscal'), false);
      assert.equal(Object.hasOwn(resposta.body, 'saldo_nao_fiscal'), false);
      assert.equal(Object.hasOwn(resposta.body, 'estoque_atual'), false);
      assert.equal(Object.hasOwn(resposta.body, 'reservado_nao_fiscal'), false);
      assert.doesNotMatch(resposta.body.mensagem, /\d/);
      return resposta;
    };

    const f12SomenteNaoFiscal = await validar(0, 7, 7, true, 0);
    assert.equal(f12SomenteNaoFiscal.status, 200);
    assert.equal(f12SomenteNaoFiscal.body.permitido, true);

    const f12Misto = await validar(5, 7, 12, true);
    assert.equal(f12Misto.body.permitido, true);
    const f12Acima = await validar(5, 7, 13, true);
    assert.equal(f12Acima.body.permitido, false);

    const f12Zerado = await validar(0, 0, 1, true);
    assert.equal(f12Zerado.body.permitido, false);

    const completoSomenteNaoFiscal = await validar(0, 7, 7, false);
    assert.equal(completoSomenteNaoFiscal.body.permitido, true);
    const completoMisto = await validar(5, 7, 12, false);
    assert.equal(completoMisto.body.permitido, true);

    assert.equal(escritasDb, 0);
    assert.equal(leiturasDb, 6);
  });

  it('falha ao confirmar o F12 retorna decisão opaca e não consulta os saldos', async () => {
    erroF12 = new Error('estado global indisponível');
    const resposta = await request(app)
      .post('/api/produtos/validar-disponibilidade-pdv')
      .send({ produto_id: 1, quantidade_estoque: 1 });
    assert.equal(resposta.status, 503);
    assert.deepEqual(Object.keys(resposta.body).sort(), ['codigo', 'mensagem', 'permitido']);
    assert.equal(resposta.body.permitido, false);
    assert.equal(leiturasDb, 0);
    assert.equal(escritasDb, 0);
  });

  it('código e histórico de estoque não expõem campos gerenciais', async () => {
    const porCodigo = await request(app).get('/api/produtos/codigo/F12-PROD-1');
    assert.equal(porCodigo.status, 200);
    assertPayloadFiscal(porCodigo.body, 'busca por código');

    const historico = await request(app).get('/api/produtos/1/historico-estoque');
    assert.equal(historico.status, 200);
    assert.equal(Object.hasOwn(historico.body[0], 'ajuste_nao_fiscal'), false);
    assert.equal(Object.hasOwn(historico.body[0], 'saldo_nao_fiscal_antes'), false);
    assert.equal(Object.hasOwn(historico.body[0], 'estoque_total_depois'), false);
    assert.doesNotMatch(sqlExecutado.find((query) => query.includes('FROM produtos_ajustes_estoque')), /nao_fiscal|estoque_total/);
  });

  it('alertas e estoque baixo usam saldo fiscal e não devolvem limites gerenciais', async () => {
    const alertas = await request(app)
      .get('/api/produtos/vencimentos/alertas?modo_fiscal=0');
    assert.equal(alertas.status, 200);
    assertPayloadFiscal(alertas.body.produtos[0], 'alerta de vencimento');
    const sqlAlertas = sqlExecutado.find((query) => query.includes('FROM produtos\n    WHERE'));
    assert.match(sqlAlertas, /COALESCE\(saldo_fiscal, 0\) > 0/);
    assert.doesNotMatch(sqlAlertas, /saldo_nao_fiscal|estoque_atual/);

    const baixo = await request(app).get('/api/produtos/estoque/baixo?modo_fiscal=0');
    assert.equal(baixo.status, 200);
    assertPayloadFiscal(baixo.body[0], 'estoque baixo');
    const sqlBaixo = sqlExecutado.find((query) => query.includes('FROM produtos') && query.includes('ORDER BY ('));
    assert.match(sqlBaixo, /COALESCE\(saldo_fiscal, 0\)/);
    assert.doesNotMatch(sqlBaixo, /estoque_atual/);
  });

  it('falha ao confirmar o F12 bloqueia a rota sem consultar o estoque', async () => {
    erroF12 = new Error('estado global indisponível');
    const resposta = await request(app).get('/api/produtos?modo_fiscal=0');
    assert.equal(resposta.status, 503);
    assert.equal(leiturasDb, 0);
    assert.equal(escritasDb, 0);
  });

  it('rotas de leitura não alteram saldos persistidos', async () => {
    await request(app).get('/api/produtos?modo_fiscal=0');
    await request(app).get('/api/produtos/relatorio-estoque?modo_fiscal=0');
    await request(app).get('/api/produtos/1/historico-estoque?modo_fiscal=0');
    assert.equal(escritasDb, 0);
  });
});
