/**
 * TEF-CREDITO-PROTOCOLO-01 — CRT crédito parcelado estabelecimento.
 * Sem DLL, NativeHost, Client, TX real, gates ou banco.
 *
 * Ref. RTF Destaxa DLL 1.83:
 * entrada=
 *   "transacao_pagamento=Parcelado;transacao_parcela=2;transacao_financiado=Estabelecimento;
 *    transacao_tipo_cartao=Credito;transacao_valor=99.99"
 */
'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  buildCrtInput,
  mapearTipoCartaoCrt,
  mapearFormaPagamentoCrt,
  parseAcaoSolicitada,
  TIPOS_CARTAO_CRT_DOCUMENTADOS,
  FORMAS_PAGAMENTO_CRT_DOCUMENTADAS,
  FINANCIADORES_CRT_DOCUMENTADOS
} = require('../../backend/services/tef/destaxa/destaxaProtocolo');
const {
  CAMPOS_ENTRADA_CRT_DOCUMENTADOS
} = require('../../backend/services/tef/destaxa/destaxaConstantes');

describe('TEF-CREDITO-PROTOCOLO-01 CRT parcelado estabelecimento', () => {
  it('documentação CDS lista parcela e financiado (RTF 1.83)', () => {
    assert.ok(CAMPOS_ENTRADA_CRT_DOCUMENTADOS.transacao_parcela);
    assert.ok(CAMPOS_ENTRADA_CRT_DOCUMENTADOS.transacao_financiado);
    assert.strictEqual(
      FINANCIADORES_CRT_DOCUMENTADOS.ESTABELECIMENTO,
      'Estabelecimento'
    );
    assert.strictEqual(
      FINANCIADORES_CRT_DOCUMENTADOS.ADMINISTRADORA,
      'Administradora'
    );
  });

  it('crédito à vista (1x): preserva contrato anterior sem parcela/financiado', () => {
    const crt = buildCrtInput({
      valorCentavos: 1050,
      tipoPdv: 'cartao_credito',
      parcelas: 1
    });
    assert.strictEqual(
      crt.texto,
      'transacao_valor=10.50;transacao_tipo_cartao=Credito;transacao_pagamento=A vista'
    );
    assert.strictEqual(crt.campos.transacao_tipo_cartao, 'Credito');
    assert.strictEqual(crt.campos.transacao_pagamento, 'A vista');
    assert.ok(!Object.prototype.hasOwnProperty.call(crt.campos, 'transacao_parcela')
      || crt.campos.transacao_parcela == null
      || !crt.chaves.includes('transacao_parcela'));
    assert.ok(!crt.chaves.includes('transacao_parcela'));
    assert.ok(!crt.chaves.includes('transacao_financiado'));
    assert.strictEqual(mapearFormaPagamentoCrt('cartao_credito', 1), 'A vista');
  });

  it('crédito à vista sem parcelas informadas: mesmo comportamento', () => {
    const crt = buildCrtInput({
      valorCentavos: 100,
      tipoPdv: 'cartao_credito'
    });
    assert.strictEqual(
      crt.texto,
      'transacao_valor=1.00;transacao_tipo_cartao=Credito;transacao_pagamento=A vista'
    );
    assert.ok(!crt.chaves.includes('transacao_parcela'));
    assert.ok(!crt.chaves.includes('transacao_financiado'));
  });

  for (const n of [2, 3, 6, 12]) {
    it(`crédito estabelecimento ${n}x: parcela + financiado Estabelecimento`, () => {
      const crt = buildCrtInput({
        valorCentavos: 9999,
        tipoPdv: 'cartao_credito',
        parcelas: n
      });
      assert.strictEqual(crt.campos.transacao_tipo_cartao, 'Credito');
      assert.strictEqual(crt.campos.transacao_pagamento, 'Parcelado');
      assert.strictEqual(crt.campos.transacao_parcela, String(n));
      assert.strictEqual(crt.campos.transacao_financiado, 'Estabelecimento');
      assert.strictEqual(crt.campos.transacao_valor, '99.99');
      assert.ok(crt.texto.includes(`transacao_parcela=${n}`));
      assert.ok(crt.texto.includes('transacao_financiado=Estabelecimento'));
      assert.ok(crt.texto.includes('transacao_tipo_cartao=Credito'));
      assert.ok(crt.texto.includes('transacao_pagamento=Parcelado'));
      assert.ok(crt.texto.includes('transacao_valor=99.99'));
      assert.ok(!crt.texto.includes('Administradora'));
      assert.deepEqual(
        crt.chaves,
        [
          'transacao_valor',
          'transacao_tipo_cartao',
          'transacao_pagamento',
          'transacao_parcela',
          'transacao_financiado'
        ]
      );
    });
  }

  it('exemplo oficial RTF (ordem CDS: valor→tipo→forma→parcela→financiado)', () => {
    const crt = buildCrtInput({
      valorCentavos: 9999,
      tipoPdv: 'cartao_credito',
      parcelas: 2
    });
    assert.strictEqual(
      crt.texto,
      'transacao_valor=99.99;transacao_tipo_cartao=Credito;transacao_pagamento=Parcelado;'
        + 'transacao_parcela=2;transacao_financiado=Estabelecimento'
    );
  });

  it('rejeita quantidade inválida (0, 13, 1.5, texto)', () => {
    for (const ruim of [0, 13, 1.5, 'abc', -2, 99]) {
      assert.throws(
        () => buildCrtInput({
          valorCentavos: 100,
          tipoPdv: 'cartao_credito',
          parcelas: ruim
        }),
        (err) => err && err.codigo === 'DESTAXA_PARCELAS_CRT_INVALIDAS'
      );
    }
  });

  it('Parcelado explícito sem parcelas 2–12: rejeita', () => {
    assert.throws(
      () => buildCrtInput({
        valorCentavos: 100,
        tipoCartao: 'Credito',
        formaPagamento: 'Parcelado',
        parcelas: 1
      }),
      (err) => err && err.codigo === 'DESTAXA_PARCELAS_CRT_INVALIDAS'
    );
  });

  it('Administradora explícita: rejeita (fora de escopo)', () => {
    assert.throws(
      () => buildCrtInput({
        valorCentavos: 100,
        tipoPdv: 'cartao_credito',
        parcelas: 3,
        financiado: 'Administradora'
      }),
      (err) => err && err.codigo === 'DESTAXA_FINANCIADO_ADMINISTRADORA_NAO_IMPLEMENTADO'
    );
  });

  it('regressão débito: sem parcela/financiado mesmo com parcelas>1 no PDV', () => {
    const crt = buildCrtInput({
      valorCentavos: 100,
      tipoPdv: 'cartao_debito',
      parcelas: 3
    });
    assert.strictEqual(
      crt.texto,
      'transacao_valor=1.00;transacao_tipo_cartao=Debito;transacao_pagamento=A vista'
    );
    assert.ok(!crt.chaves.includes('transacao_parcela'));
    assert.ok(!crt.chaves.includes('transacao_financiado'));
    assert.strictEqual(mapearTipoCartaoCrt('cartao_debito'), 'Debito');
    assert.strictEqual(mapearFormaPagamentoCrt('cartao_debito', 3), 'A vista');
  });

  it('retorno 99 documentado: Client pode pedir forma (Financ.Loja) se omitido', () => {
    // RTF fluxo coleta: mensagem=Forma de Pagamento;opcao=1-A vista;2-Financ.Adm.;3-Financ.Loja;...
    const acao = parseAcaoSolicitada(
      'mensagem=Forma de Pagamento;opcao=1-A vista;2-Financ.Adm.;3-Financ.Loja;'
        + 'chave=transacao_pagamento;tipo=X;timeout=120'
    );
    assert.ok(acao);
    assert.ok(acao.opcao || acao.opcoes || acao.mensagem);
    const texto = JSON.stringify(acao);
    assert.ok(/Financ\.Loja|Financ\.Adm\.|A vista/i.test(texto) || /Forma de Pagamento/i.test(acao.mensagem || ''));
  });

  it('mappers: Credito + Parcelado só com parcelas>1', () => {
    assert.strictEqual(mapearTipoCartaoCrt('cartao_credito'), 'Credito');
    assert.strictEqual(mapearFormaPagamentoCrt('cartao_credito', 1), FORMAS_PAGAMENTO_CRT_DOCUMENTADAS.A_VISTA);
    assert.strictEqual(mapearFormaPagamentoCrt('cartao_credito', 2), FORMAS_PAGAMENTO_CRT_DOCUMENTADAS.PARCELADO);
    assert.strictEqual(TIPOS_CARTAO_CRT_DOCUMENTADOS.CREDITO, 'Credito');
  });
});
