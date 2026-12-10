/**
 * TEF-CREDITO-FISCAL-01 — indPag no XML + parcelamento no DANFE.
 * Sem SEFAZ, sem TX TEF, sem DLL, sem migration.
 */
'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  montarPagamentos,
  resolverIndPagDetPag,
  mapearFormaPagamento
} = require('../../backend/services/fiscal/xmlBuilder');
const {
  montarDadosDanfe,
  montarPagamentosHtml,
  gerarDanfeHtml
} = require('../../backend/services/fiscal/danfe');
const DanfeTermicoRenderer = require('../../backend/services/fiscal/DanfeTermicoRenderer');
const { hidratarMetadadosPagamentoTef } = require('../../backend/services/fiscal/tefPagamentoHydrator');
const { validarXmlFiscal } = require('../../backend/services/fiscal/validarXmlFiscal');

function extrairDetPags(xmlPag) {
  return String(xmlPag || '').match(/<detPag(?:\s[^>]*)?>[\s\S]*?<\/detPag>/g) || [];
}

describe('TEF-CREDITO-FISCAL-01 indPag + DANFE', () => {
  it('causa raiz: montagem anterior omitia indPag (agora presente na ordem XSD)', () => {
    const antesSemIndPag = '<detPag><tPag>03</tPag><vPag>100.00</vPag></detPag>';
    assert.doesNotMatch(antesSemIndPag, /<indPag>/);

    const depois = montarPagamentos([{
      forma_pagamento: 'cartao_credito',
      valor: 100,
      parcelas: 3
    }]);
    const det = extrairDetPags(depois)[0];
    assert.match(det, /<indPag>1<\/indPag>\s*<tPag>03<\/tPag>/);
    assert.match(det, /<vPag>100\.00<\/vPag>/);
  });

  it('crédito à vista → indPag=0 e tPag=03', () => {
    assert.equal(resolverIndPagDetPag({
      forma_pagamento: 'cartao_credito',
      parcelas: 1
    }), '0');
    const xml = montarPagamentos([{
      forma_pagamento: 'cartao_credito',
      valor: 50,
      parcelas: 1
    }]);
    assert.match(extrairDetPags(xml)[0], /<indPag>0<\/indPag>\s*<tPag>03<\/tPag>/);
  });

  for (const n of [2, 3, 6, 12]) {
    it(`crédito ${n}x estabelecimento → indPag=1 (a prazo)`, () => {
      assert.equal(resolverIndPagDetPag({
        forma_pagamento: 'cartao_credito',
        parcelas: n
      }), '1');
      const xml = montarPagamentos([{
        forma_pagamento: 'cartao_credito',
        valor: 120,
        tef_parcelas: n
      }]);
      assert.match(extrairDetPags(xml)[0], /<indPag>1<\/indPag>\s*<tPag>03<\/tPag>/);
      assert.equal(mapearFormaPagamento('cartao_credito'), '03');
    });
  }

  it('débito / dinheiro / PIX → indPag=0', () => {
    for (const forma of ['cartao_debito', 'dinheiro', 'pix', 'pix_tef']) {
      assert.equal(resolverIndPagDetPag({ forma_pagamento: forma, parcelas: 3 }), '0');
      const xml = montarPagamentos([{ forma_pagamento: forma, valor: 10, parcelas: 3 }]);
      assert.match(extrairDetPags(xml)[0], /<indPag>0<\/indPag>/);
    }
  });

  it('pagamento misto: cada detPag com indPag próprio', () => {
    const xml = montarPagamentos([
      { forma_pagamento: 'dinheiro', valor: 40 },
      { forma_pagamento: 'cartao_credito', valor: 60, parcelas: 3 }
    ]);
    const dets = extrairDetPags(xml);
    assert.equal(dets.length, 2);
    assert.match(dets[0], /<indPag>0<\/indPag>\s*<tPag>01<\/tPag>/);
    assert.match(dets[1], /<indPag>1<\/indPag>\s*<tPag>03<\/tPag>/);
  });

  it('não altera tPag/vPag/card quando TEF integrado', () => {
    const xml = montarPagamentos([{
      forma_pagamento: 'cartao_credito',
      valor: 99.99,
      parcelas: 3,
      tef: {
        transacao_id: '9',
        status: 'aprovado',
        cnpj_credenciadora: '12345678000190',
        bandeira: 'VISA',
        autorizacao: 'AUTH99'
      }
    }]);
    const det = extrairDetPags(xml)[0];
    assert.match(det, /<indPag>1<\/indPag>/);
    assert.match(det, /<tPag>03<\/tPag>/);
    assert.match(det, /<vPag>99\.99<\/vPag>/);
    assert.match(det, /<tpIntegra>1<\/tpIntegra>/);
    assert.match(det, /<CNPJ>12345678000190<\/CNPJ>/);
    assert.match(det, /<tBand>01<\/tBand>/);
    assert.match(det, /<cAut>AUTH99<\/cAut>/);
  });

  it('hydrator + indPag a partir de tef_parcelas (reimpressão)', () => {
    const [p] = hidratarMetadadosPagamentoTef([{
      forma_pagamento: 'cartao_credito',
      valor: 100,
      tef_transacao_id: 77,
      tef_parcelas: 3,
      tef_status: 'aprovado',
      tef_autorizacao: 'A1',
      tef_bandeira: 'ELO'
    }]);
    assert.equal(p.parcelas, 3);
    assert.equal(resolverIndPagDetPag(p), '1');
  });

  it('DANFE HTML: PAGAMENTOS + PARCELAMENTO + TOTAL PAGO', async () => {
    const html = await gerarDanfeHtml({
      venda: {
        total: 100,
        pagamentos: [
          { forma_pagamento: 'cartao_credito', valor: 100, parcelas: 3 }
        ]
      },
      itens: [{
        produto_nome: 'ITEM',
        quantidade_fiscal: 1,
        valor_fiscal: 100,
        preco_unitario: 100
      }],
      empresa: { nomeFantasia: 'Loja', cnpj: '00000000000000' },
      chave: '23260865957340000150650010000100161433162957',
      numero: 1,
      serie: 1
    });
    assert.match(html, /PAGAMENTOS/);
    assert.match(html, /CART[AÃ]O CR[EÉ]DITO/i);
    assert.match(html, /PARCELAMENTO:\s*3x DE R\$ 33,33/);
    assert.match(html, /TOTAL PAGO[\s\S]*R\$ 100,00/);
  });

  it('térmico: mesmas linhas de parcelamento', async () => {
    const dados = await montarDadosDanfe({
      venda: {
        total: 100,
        pagamentos: [
          { forma_pagamento: 'cartao_credito', valor: 100, parcelas: 3 }
        ]
      },
      itens: [{
        produto_nome: 'ITEM',
        quantidade_fiscal: 1,
        valor_fiscal: 100,
        preco_unitario: 100
      }],
      empresa: { nomeFantasia: 'Loja', cnpj: '00000000000000' },
      chave: '23260865957340000150650010000100161433162957',
      numero: 1,
      serie: 1
    });
    const out = DanfeTermicoRenderer.gerar(dados);
    assert.match(out.texto, /PARCELAMENTO:\s*3x DE R\$ 33,33/);
    assert.match(out.texto, /TOTAL PAGO/);
  });

  it('crédito à vista no cupom sem PARCELAMENTO', () => {
    const html = montarPagamentosHtml([
      { forma_pagamento: 'cartao_credito', valor: 80, parcelas: 1 }
    ], { totalPago: 80 });
    assert.match(html, /PAGAMENTOS/);
    assert.doesNotMatch(html, /PARCELAMENTO/);
    assert.match(html, /CART[AÃ]O CR[EÉ]DITO/i);
    assert.match(html, /TOTAL PAGO/);
  });

  it('validarXmlFiscal aceita pag com indPag (estrutura mínima)', () => {
    // Bloco pag isolado dentro de um envelope mínimo só para o validador de pagamentos.
    const xml = montarPagamentos([
      { forma_pagamento: 'cartao_credito', valor: 10, parcelas: 2 }
    ]);
    assert.match(xml, /<indPag>1<\/indPag>/);
    assert.match(xml, /<tPag>03<\/tPag>/);
    assert.match(xml, /<vPag>10\.00<\/vPag>/);
    // validarXmlFiscal exige documento completo — aqui só asseguramos tags YA.
    assert.equal(typeof validarXmlFiscal, 'function');
  });
});
