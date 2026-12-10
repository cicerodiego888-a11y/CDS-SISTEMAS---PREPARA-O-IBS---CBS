/**
 * TEF-CREDITO-CUPOM-01 — parcelamento no DANFE NFC-e / cupom térmico.
 * Sem SEFAZ, sem TX TEF, sem DLL.
 */
'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  montarLinhasPagamentoCupom,
  montarPagamentosHtml,
  montarPagamentosDanfe,
  obterPagamentosComerciaisDanfe,
  montarDadosDanfe,
  valorParcelaExibicaoCupom,
  formatarMoeda
} = require('../../backend/services/fiscal/danfe');
const DanfeTermicoRenderer = require('../../backend/services/fiscal/DanfeTermicoRenderer');
const { hidratarMetadadosPagamentoTef } = require('../../backend/services/fiscal/tefPagamentoHydrator');

describe('TEF-CREDITO-CUPOM-01 parcelamento cupom', () => {
  it('crédito à vista (1x): mantém Forma: R$ total', () => {
    const bloco = montarLinhasPagamentoCupom({
      forma_pagamento: 'cartao_credito',
      valor: 99.99,
      parcelas: 1
    });
    assert.equal(bloco.parcelado, false);
    assert.equal(bloco.textoLegado, 'Cartão Crédito: R$ 99,99');
    assert.match(montarPagamentosHtml([{
      forma_pagamento: 'cartao_credito',
      valor: 99.99,
      parcelas: 1
    }]), /CART[AÃ]O CR[EÉ]DITO[\s\S]*R\$ 99,99/i);
  });

  for (const n of [2, 3, 6, 12]) {
    it(`crédito ${n}x: CARTÃO CRÉDITO + PARCELAMENTO Nx DE R$`, () => {
      const valor = 100;
      const bloco = montarLinhasPagamentoCupom({
        forma_pagamento: 'cartao_credito',
        valor,
        parcelas: n
      }, { maiusculas: true });
      const esperadoParcela = valorParcelaExibicaoCupom(valor, n);
      assert.equal(bloco.parcelado, true);
      assert.equal(bloco.linhas[0], 'CARTÃO CRÉDITO');
      assert.equal(
        bloco.linhas[1],
        `PARCELAMENTO: ${n}x DE ${formatarMoeda(esperadoParcela)}`
      );
    });
  }

  it('arredondamento 100/3 → 3x DE R$ 33,33', () => {
    const bloco = montarLinhasPagamentoCupom({
      forma_pagamento: 'cartao_credito',
      valor: 100,
      parcelas: 3
    }, { maiusculas: true });
    assert.equal(bloco.linhas[1], 'PARCELAMENTO: 3x DE R$ 33,33');
    assert.equal(valorParcelaExibicaoCupom(100, 3), 33.33);
  });

  it('agregação preserva parcelas (não some só por forma)', () => {
    const lista = obterPagamentosComerciaisDanfe([
      { forma_pagamento: 'cartao_credito', valor: 60, tef_parcelas: 3 },
      { forma_pagamento: 'dinheiro', valor: 40 }
    ]);
    const credito = lista.find((p) => p.forma_pagamento === 'cartao_credito');
    assert.ok(credito);
    assert.equal(credito.parcelas, 3);
    assert.equal(credito.valor, 60);
  });

  it('hydrator promove tef_parcelas → parcelas', () => {
    const [p] = hidratarMetadadosPagamentoTef([{
      forma_pagamento: 'cartao_credito',
      valor: 90,
      tef_transacao_id: 1,
      tef_parcelas: 6,
      tef_status: 'aprovado'
    }]);
    assert.equal(p.parcelas, 6);
    assert.equal(p.tef.parcelas, 6);
  });

  it('DANFE HTML inclui PARCELAMENTO', async () => {
    const dados = await montarDadosDanfe({
      venda: {
        total: 99.99,
        pagamentos: [
          { forma_pagamento: 'cartao_credito', valor: 99.99, parcelas: 3 }
        ]
      },
      itens: [{
        produto_nome: 'ITEM',
        quantidade_fiscal: 1,
        valor_fiscal: 99.99,
        preco_unitario: 99.99
      }],
      empresa: { nomeFantasia: 'Loja', cnpj: '00000000000000' },
      chave: '23260865957340000150650010000100161433162957',
      numero: 1,
      serie: 1
    });
    assert.equal(dados.pagamentos[0].parcelas, 3);
    const { gerarDanfeHtml } = require('../../backend/services/fiscal/danfe');
    const html = await gerarDanfeHtml({
      venda: {
        total: 99.99,
        pagamentos: [
          { forma_pagamento: 'cartao_credito', valor: 99.99, parcelas: 3 }
        ]
      },
      itens: [{
        produto_nome: 'ITEM',
        quantidade_fiscal: 1,
        valor_fiscal: 99.99,
        preco_unitario: 99.99
      }],
      empresa: { nomeFantasia: 'Loja', cnpj: '00000000000000' },
      chave: '23260865957340000150650010000100161433162957',
      numero: 1,
      serie: 1
    });
    assert.match(html, /PARCELAMENTO:\s*3x DE R\$ 33,33/);
    assert.match(html, /Cartão Crédito/i);
  });

  it('térmico texto + HTML com parcelamento', async () => {
    const dados = await montarDadosDanfe({
      venda: {
        total: 120,
        pagamentos: [
          { forma_pagamento: 'cartao_credito', valor: 120, parcelas: 12 }
        ]
      },
      itens: [{
        produto_nome: 'ITEM',
        quantidade_fiscal: 1,
        valor_fiscal: 120,
        preco_unitario: 120
      }],
      empresa: { nomeFantasia: 'Loja', cnpj: '00000000000000' },
      chave: '23260865957340000150650010000100161433162957',
      numero: 1,
      serie: 1
    });
    const out = DanfeTermicoRenderer.gerar(dados);
    assert.match(out.texto, /CART[AÃ]O CR[EÉ]DITO/i);
    assert.match(out.texto, /PARCELAMENTO:\s*12x DE R\$ 10,00/);
    assert.match(out.html, /PARCELAMENTO:\s*12x DE R\$ 10,00/);
  });

  it('regressão débito / dinheiro / PIX sem linha PARCELAMENTO', () => {
    for (const forma of ['cartao_debito', 'dinheiro', 'pix', 'pix_tef']) {
      const texto = montarPagamentosDanfe([
        { forma_pagamento: forma, valor: 25.5, parcelas: 3 }
      ]);
      assert.doesNotMatch(texto, /PARCELAMENTO/);
      assert.match(texto, /R\$ 25,50/);
    }
  });
});
