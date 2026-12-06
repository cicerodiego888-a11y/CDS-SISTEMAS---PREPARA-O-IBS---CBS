'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '../..');
const pdv = fs.readFileSync(path.join(ROOT, 'frontend/pdv/js/pdv.js'), 'utf8');
const busca = fs.readFileSync(path.join(ROOT, 'frontend/shared/js/pdvBuscaProduto.js'), 'utf8');
const produtos = fs.readFileSync(path.join(ROOT, 'backend/rotas/produtos.js'), 'utf8');

function extract(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker, start);
  assert.ok(start >= 0 && end > start, `Trecho não encontrado: ${startMarker}`);
  return source.slice(start, end);
}

function carregarValidacao(modoFiscal) {
  const factory = new Function(`
    function pdvModoFiscalAtivo() { return ${modoFiscal === null ? 'null' : String(modoFiscal)}; }
    function produtoControlaEstoquePdv() { return true; }
    function pdvSaldosDisponiveisMotorProduto() {
      return { fisico: { saldo_fiscal: 0, saldo_nao_fiscal: 7 }, estoque_atual: 7 };
    }
    function pdvVendaSemEstoquePermitida() { return false; }
    function pdvMensagemProdutoSemSaldo(produto) {
      return 'Produto "' + (produto.nome || 'Este produto') + '" sem estoque.';
    }
    ${extract(pdv, 'function validarEstoqueVenda(', 'function pdvValidarEstoqueVenda(')}
    return validarEstoqueVenda;
  `);
  return factory();
}

function carregarElegibilidade(modoFiscal) {
  const factory = new Function(`
    function pdvModoFiscalAtivo() { return ${modoFiscal === null ? 'null' : String(modoFiscal)}; }
    function produtoControlaEstoquePdv() { throw new Error('não deve consultar saldo local'); }
    function pdvProdutoSemSaldoControlado() { throw new Error('não deve consultar saldo local'); }
    function pdvVendaSemEstoquePermitida() { throw new Error('não deve consultar saldo local'); }
    function pdvResolverSaldosProduto() { throw new Error('não deve consultar saldo local'); }
    function pdvValidarEstoqueVenda() { throw new Error('não deve consultar saldo local'); }
    ${extract(pdv, 'function pdvPodeIniciarInclusaoProduto(', 'function pdvNotificarBloqueioInclusaoProduto(')}
    return pdvPodeIniciarInclusaoProduto;
  `);
  return factory();
}

function carregarClassificacaoAutocomplete(modoFiscal, cacheAccessor) {
  const factory = new Function('global', `
    ${extract(busca, '  function produtoPdvSemEstoque(', '  function renderizarItemAutocomplete(')}
    return produtoPdvSemEstoque;
  `);
  return factory({
    modoFiscalAtivoSistema: () => modoFiscal,
    get produtosDisponiveis() { return cacheAccessor(); },
    pdvPodeIniciarInclusaoProduto: () => ({ sucesso: false }),
    pdvValidarEstoqueVenda: () => ({ sucesso: false })
  });
}

describe('F12-HOTFIX-02C — validação opaca no PDV', () => {
  it('F12 ON não bloqueia localmente saldo fiscal zero e gerencial sete', () => {
    const validar = carregarValidacao(true);
    assert.deepEqual(validar({ nome: 'DISCO', controla_estoque: 1 }, 1, true), { sucesso: true });
    assert.deepEqual(validar({ nome: 'DISCO', controla_estoque: 1 }, 7, true), { sucesso: true });
  });

  it('estado F12 não confirmado não usa saldo sanitizado como autorização', () => {
    const validar = carregarValidacao(null);
    assert.deepEqual(validar({ nome: 'DISCO', controla_estoque: 1 }, 1, null), { sucesso: true });
  });

  it('F12 OFF preserva o bloqueio local baseado nos saldos', () => {
    const validar = carregarValidacao(false);
    const resultado = validar({
      nome: 'DISCO',
      controla_estoque: 1,
      saldo_fiscal: 0,
      saldo_nao_fiscal: 7
    }, 8, false);
    assert.equal(resultado.sucesso, false);
    assert.match(resultado.mensagem, /sem estoque suficiente/);
  });

  it('fluxo real chama o endpoint backend antes de incluir', () => {
    assert.match(pdv, /validarDisponibilidadePdvBackend\(produto\.id, qtdEstoqueChecagem\)/);
    assert.match(pdv, /confirmarQuantidadeProduto/);
    assert.match(pdv, /disponibilidadeBackendValidada/);
  });

  it('falha de comunicação não confirma inclusão', () => {
    assert.match(pdv, /Falha ao validar disponibilidade no PDV/);
    assert.match(pdv, /Não foi possível confirmar a disponibilidade do produto/);
  });

  it('mensagens antigas e quantidade gerencial não aparecem no PDV', () => {
    assert.doesNotMatch(pdv, /fiscal e não fiscal zerados/i);
    assert.doesNotMatch(pdv, /Saldo insuficiente\./);
    assert.doesNotMatch(pdv, /Disponível:\s*\$\{/);
  });

  it('backend recebe F12 global e bloqueia indisponibilidade quando F12 está ON', () => {
    assert.match(produtos, /req\.f12GlobalAtivo === true/);
    assert.match(produtos, /DISPONIBILIDADE_ZERADA/);
    assert.match(produtos, /DISPONIBILIDADE_INSUFICIENTE/);
  });

  it('arquivo executado pelo Electron e HTML carregam o PDV principal', () => {
    const electron = fs.readFileSync(path.join(ROOT, 'electron-pdv.js'), 'utf8');
    const electronCommon = fs.readFileSync(path.join(ROOT, 'electron-common.js'), 'utf8');
    const html = fs.readFileSync(path.join(ROOT, 'frontend/pdv/index.html'), 'utf8');
    const server = fs.readFileSync(path.join(ROOT, 'backend/server.js'), 'utf8');
    assert.match(electron, /electron-common/);
    assert.match(electron, /modulo: 'pdv'/);
    assert.match(electronCommon, /appModuloAtual/);
    assert.match(html, /<script src="\/pdv\/js\/pdv\.js"><\/script>/);
    assert.match(server, /pdv\/index\.html/);
  });

  it('consulta PDV não classifica produto como indisponível em F12 ON ou desconhecido', () => {
    const produtos = [
      { id: 8, saldo_fiscal: 0, saldo_nao_fiscal: 0, estoque_atual: 0 },
      { id: 9, saldo_fiscal: 5, saldo_nao_fiscal: 0, estoque_atual: 5 },
      { id: 10, saldo_fiscal: 0, saldo_nao_fiscal: 7, estoque_atual: 7 }
    ];
    for (const estado of [true, null]) {
      for (const produto of produtos) {
        const elegibilidade = carregarElegibilidade(estado);
        assert.deepEqual(elegibilidade(produto), { sucesso: true });

        const semEstoque = carregarClassificacaoAutocomplete(estado, () => {
          throw new Error('cache não deve ser consultado em F12 ON/desconhecido');
        });
        assert.equal(semEstoque(produto), false);
      }
    }

    assert.match(pdv, /const semEstoque = pdvModoFiscalAtivo\(\) === false\s*&&/);
  });

  it('F12 OFF preserva a classificação local sem usar saldo gerencial no caminho F12 ON', () => {
    const semEstoque = carregarClassificacaoAutocomplete(false, () => [{
      id: 8,
      saldo_fiscal: 0,
      saldo_nao_fiscal: 0
    }]);
    assert.equal(semEstoque({ id: 8, saldo_fiscal: 0, saldo_nao_fiscal: 0 }), true);
  });

  it('seleção de autocomplete encaminha o produto ao fluxo que valida no backend', () => {
    const selecionar = extract(
      busca,
      '  function adicionarProdutoSelecionado(produto) {',
      '  /**\n   * Enter: só confirma'
    );
    assert.match(selecionar, /global\.adicionarProdutoConsultaPDV\(produto\.id\)/);
    assert.match(pdv, /validarDisponibilidadePdvBackend\(produto\.id, qtdEstoqueChecagem\)/);
  });
});
