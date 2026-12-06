'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '../..');

function carregarHistoricoUi() {
  const contexto = {
    window: {},
    formatCurrency: (valor) => `R$ ${Number(valor || 0).toFixed(2).replace('.', ',')}`,
    rotuloFormaPagamento: (forma) => forma || '-'
  };
  const arquivo = path.join(ROOT, 'frontend/shared/js/vendasHistoricoUi.js');
  vm.runInNewContext(fs.readFileSync(arquivo, 'utf8'), contexto, { filename: arquivo });
  return contexto.window;
}

function criarContextoVendas(caminhoRelativo) {
  const chamadas = [];
  const listasRenderizadas = [];
  const detalhesRenderizados = [];
  const htmlPagina = [];
  const notificacoes = [];
  const ouvintes = {};
  let historicoVisivel = false;
  const $ = () => ({
    html(html) {
      htmlPagina.push(html);
      historicoVisivel = String(html).includes('data-historico-vendas')
        || String(html).includes('id="buscaHistoricoVendas"');
    }
  });
  $.ajax = () => {
    let sucesso;
    let falha;
    const chamada = {
      done(callback) {
        sucesso = callback;
        return this;
      },
      fail(callback) {
        falha = callback;
        return this;
      },
      resolver(dados) {
        sucesso(dados);
      },
      rejeitar(erro) {
        falha(erro);
      }
    };
    chamadas.push(chamada);
    return chamada;
  };

  const contexto = {
    API_URL: '/api',
    window: { PerformanceMonitor: null },
    document: {
      addEventListener(nome, callback) {
        ouvintes[nome] = callback;
      },
      querySelector() {
        return historicoVisivel ? {} : null;
      },
      getElementById() {
        return null;
      }
    },
    $,
    formatCurrency: (valor) => `R$ ${Number(valor || 0).toFixed(2)}`,
    formatDate: (valor) => valor || '-',
    escapeHtml: (valor) => String(valor || ''),
    rotuloFormaPagamento: (valor) => valor || '-',
    showNotification: (mensagem) => notificacoes.push(mensagem)
  };
  const arquivo = path.join(ROOT, caminhoRelativo);
  vm.createContext(contexto);
  vm.runInContext(fs.readFileSync(arquivo, 'utf8'), contexto, { filename: arquivo });
  contexto.renderVendas = (vendas) => {
    historicoVisivel = true;
    listasRenderizadas.push(vendas.map((venda) => venda.id));
  };
  contexto.showVendaModal = (venda) => detalhesRenderizados.push(venda.id);
  return {
    contexto,
    chamadas,
    listasRenderizadas,
    detalhesRenderizados,
    htmlPagina,
    notificacoes,
    ouvintes
  };
}

describe('Histórico de Vendas: cancelamentos, devoluções e respostas concorrentes', () => {
  it('exclui recebimentos cancelados e separa quantidades/valores devolvidos por F12', () => {
    const ui = carregarHistoricoUi();
    const itemComParcelaFiscalMesmoComProdutoNaoFiscal = {
      id: 45,
      item_fiscal: 0,
      quantidade_fiscal: 1,
      valor_fiscal: 10
    };
    const itensFiscais = ui.filtrarItensHistoricoVenda({
      modo_fiscal_ativo: true,
      itens: [itemComParcelaFiscalMesmoComProdutoNaoFiscal]
    });
    assert.equal(itensFiscais.length, 1);
    assert.equal(itensFiscais[0].item_fiscal, 0);
    assert.equal(itensFiscais[0].quantidade, 1);
    assert.equal(Object.hasOwn(itensFiscais[0], 'quantidade_nao_fiscal'), false);
    assert.deepEqual(
      ui.filtrarItensHistoricoVenda({
        modo_fiscal_ativo: false,
        itens: [itemComParcelaFiscalMesmoComProdutoNaoFiscal]
      }),
      [itemComParcelaFiscalMesmoComProdutoNaoFiscal]
    );

    const pagamentoFiscal = ui.montarHtmlPagamentosHistoricoVenda({
      modo_fiscal_ativo: true,
      pagamentos: [
        { grupo_recebimento: 'A', forma_pagamento: 'pix', valor: 5, status: 'aprovado' },
        { grupo_recebimento: 'A', forma_pagamento: 'pix', valor: 99, status: 'estornado' },
        { grupo_recebimento: 'B', forma_pagamento: 'dinheiro', valor: 7, status: 'aprovado' }
      ]
    });
    assert.match(pagamentoFiscal, /Total de recebimentos ativos: R\$ 5,00/);
    assert.doesNotMatch(pagamentoFiscal, /R\$ 99,00|R\$ 7,00/);

    const pagamentoComercial = ui.montarHtmlPagamentosHistoricoVenda({
      modo_fiscal_ativo: false,
      pagamentos: [
        { grupo_recebimento: 'A', forma_pagamento: 'pix', valor: 5, status: 'aprovado' },
        { grupo_recebimento: 'B', forma_pagamento: 'dinheiro', valor: 7, status: 'aprovado' },
        { grupo_recebimento: 'B', forma_pagamento: 'dinheiro', valor: 99, status: 'cancelado' }
      ]
    });
    assert.match(pagamentoComercial, /Total de recebimentos ativos: R\$ 12,00/);
    assert.doesNotMatch(pagamentoComercial, /R\$ 99,00/);

    assert.equal(ui.vendaHistoricoCancelada({ status: 'concluida', cancelada: 1 }), true);
    assert.equal(ui.vendaHistoricoCancelada({ status: 'cancelada', cancelada: 0 }), true);
    assert.match(
      ui.montarHtmlTotalHistoricoVenda({ status: 'concluida', cancelada: 1 }, 30),
      /Cancelada — não realizada/
    );
    assert.match(
      ui.montarHtmlPagamentosHistoricoVenda({
        status: 'concluida',
        cancelada: 1,
        pagamentos: [{ grupo_recebimento: 'A', valor: 10, status: 'aprovado' }]
      }),
      /venda cancelada/
    );

    const item = {
      id: 44,
      produto_nome: 'Item misto',
      unidade: 'UN',
      quantidade: 3,
      quantidade_fiscal: 1,
      quantidade_nao_fiscal: 2
    };
    const devolucoes = [
      { id: 1, venda_item_id: 44, quantidade: 1, quantidade_fiscal: 1, valor_total: 10, valor_devolvido: 10 },
      { id: 2, venda_item_id: 44, quantidade: 2, quantidade_fiscal: 0, valor_total: 80, valor_devolvido: 0 }
    ];
    const fiscal = ui.montarHtmlDevolucoesHistoricoVenda(
      { modo_fiscal_ativo: true, devolucoes },
      [{ ...item, quantidade: 1 }]
    );
    assert.match(fiscal, /Quantidade original/);
    assert.match(fiscal, /R\$ 10,00/);
    assert.doesNotMatch(fiscal, /R\$ 80,00/);

    const comercial = ui.montarHtmlDevolucoesHistoricoVenda(
      { modo_fiscal_ativo: false, devolucoes },
      [item]
    );
    assert.match(comercial, /R\$ 90,00/);
    assert.match(comercial, /3 UN/);
  });

  for (const arquivo of ['frontend/erp/js/vendas.js', 'frontend/pdv/js/vendas.js']) {
    it(`${arquivo} não permite que respostas antigas sobrescrevam a lista ou o detalhe`, () => {
      const harness = criarContextoVendas(arquivo);
      const { contexto, chamadas, listasRenderizadas, detalhesRenderizados, htmlPagina, ouvintes } = harness;

      contexto.loadVendas();
      contexto.loadVendas();
      chamadas[0].resolver([{ id: 1 }]);
      assert.deepEqual(listasRenderizadas, []);
      chamadas[1].resolver([{ id: 2 }]);
      assert.deepEqual(listasRenderizadas, [[2]]);

      contexto.loadVendas();
      ouvintes['cds:modo-fiscal-alterado']();
      chamadas[2].resolver([{ id: 3 }]);
      assert.deepEqual(listasRenderizadas, [[2]]);
      chamadas[3].resolver([{ id: 4 }]);
      assert.deepEqual(listasRenderizadas, [[2], [4]]);

      contexto.loadVendas();
      chamadas[4].rejeitar({ status: 503 });
      assert.match(htmlPagina[htmlPagina.length - 1], /estado global do F12/);

      contexto.viewVenda(10);
      contexto.viewVenda(20);
      chamadas[5].resolver({ id: 10 });
      assert.deepEqual(detalhesRenderizados, []);
      chamadas[6].resolver({ id: 20 });
      assert.deepEqual(detalhesRenderizados, [20]);

      const foraDoHistorico = criarContextoVendas(arquivo);
      foraDoHistorico.ouvintes['cds:modo-fiscal-alterado']();
      assert.equal(foraDoHistorico.chamadas.length, 0);
    });
  }
});
