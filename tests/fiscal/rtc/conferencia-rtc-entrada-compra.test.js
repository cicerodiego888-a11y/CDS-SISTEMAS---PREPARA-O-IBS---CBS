/**
 * RTC-07 — conferência RTC somente leitura na entrada de compra.
 *
 * Executar:
 *   node --test tests/fiscal/rtc/conferencia-rtc-entrada-compra.test.js
 *   node tests/compras/rc4314-fluxo-financeiro-central.test.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const vm = require('vm');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const ROOT = path.join(__dirname, '../../..');
const COMPRAS_JS = path.join(ROOT, 'frontend/erp/js/compras.js');
const IMPORTACAO_FINANCEIRA = path.join(ROOT, 'backend/services/compras/ImportacaoFinanceiraNfe.js');
const HASH_IMPORTACAO_FINANCEIRA_BASELINE =
  '8fc1467bc35d0debc694d51521eb37d26b4aa586cd24cb2432c8378be180b612';

const comprasSource = fs.readFileSync(COMPRAS_JS, 'utf8');

function extrairFuncao(nome) {
  const inicio = comprasSource.indexOf(`function ${nome}`);
  assert.ok(inicio >= 0, `função ${nome} deve existir em compras.js`);
  let i = inicio;
  let chave = 0;
  let iniciou = false;
  for (; i < comprasSource.length; i += 1) {
    const ch = comprasSource[i];
    if (ch === '{') {
      chave += 1;
      iniciou = true;
    } else if (ch === '}') {
      chave -= 1;
      if (iniciou && chave === 0) {
        return comprasSource.slice(inicio, i + 1);
      }
    }
  }
  throw new Error(`não fechou função ${nome}`);
}

function carregarHelpersRtc() {
  // Extrai só funções sem template literals com ${...} (evita quebrar contagem de chaves).
  const codigo = [
    extrairFuncao('chaveNItemRtcConferencia'),
    extrairFuncao('mapaItensFonteRtcPorNItem'),
    extrairFuncao('localizarItemFonteRtcConferencia'),
    extrairFuncao('resolverRtcItemConferencia'),
    extrairFuncao('formatarValorRtcConferencia'),
    extrairFuncao('montarModeloConferenciaRtcEntrada')
  ].join('\n');
  const sandbox = { module: { exports: {} }, exports: {} };
  vm.createContext(sandbox);
  vm.runInContext(
    `${codigo}\nmodule.exports = {\n  chaveNItemRtcConferencia,\n  localizarItemFonteRtcConferencia,\n  montarModeloConferenciaRtcEntrada\n};`,
    sandbox
  );
  return sandbox.module.exports;
}

const helpers = carregarHelpersRtc();

describe('RTC-07 — conferência RTC na entrada', () => {
  it('RTC presente: monta cabeçalho e itens somente leitura', () => {
    const modelo = helpers.montarModeloConferenciaRtcEntrada({
      rtcCabecalho: {
        v_nf_tot: 102.65,
        is_tot: { v_is: 1.6 },
        ibscbs_tot: { v_bc_ibscbs: 100, v_ibs: 0.15, v_cbs: 0.9 }
      },
      itensUi: [
        {
          nItem: 1,
          produto_nome: 'Produto A',
          rtc: {
            ibscbs: { cst_ibs_cbs: '000', c_class_trib: '000001', g_ibscbs: { v_ibs: 0.15, v_cbs: 0.9 } },
            is: { v_is: 1.6 }
          }
        }
      ],
      itensFonteRtc: []
    });

    assert.equal(modelo.informado, true);
    assert.equal(modelo.mensagemAusente, null);
    assert.equal(modelo.cabecalho.v_nf_tot, 102.65);
    assert.equal(modelo.itens[0].informado, true);
    assert.equal(modelo.itens[0].rtc.ibscbs.c_class_trib, '000001');
  });

  it('RTC ausente: mensagem fixa sem inventar valores', () => {
    const modelo = helpers.montarModeloConferenciaRtcEntrada({
      rtcCabecalho: null,
      itensUi: [{ nItem: 1, produto_nome: 'Sem RTC' }],
      itensFonteRtc: [{ nItem: 1, produto_nome: 'Sem RTC' }]
    });
    assert.equal(modelo.informado, false);
    assert.equal(modelo.mensagemAusente, 'RTC não informado no XML');
    assert.equal(modelo.cabecalho, null);
    assert.equal(modelo.itens[0].informado, false);
  });

  it('associa RTC por nItem quando a ordem diverge; não usa índice com nItem', () => {
    const itensFonteRtc = [
      { nItem: 1, rtc: { ibscbs: { c_class_trib: '000001' }, is: { v_is: 1.6 } } },
      { nItem: 2, rtc: { ibscbs: { c_class_trib: '000002' }, is: { v_is: 2.4 } } }
    ];
    const itensUi = [
      { nItem: 2, produto_nome: 'B na posição 0' },
      { nItem: 1, produto_nome: 'A na posição 1' }
    ];

    const modelo = helpers.montarModeloConferenciaRtcEntrada({
      rtcCabecalho: { v_nf_tot: 200 },
      itensUi,
      itensFonteRtc
    });

    assert.equal(modelo.itens[0].nItem, 2);
    assert.equal(modelo.itens[0].rtc.ibscbs.c_class_trib, '000002');
    assert.equal(modelo.itens[0].rtc.is.v_is, 2.4);
    assert.equal(modelo.itens[1].nItem, 1);
    assert.equal(modelo.itens[1].rtc.ibscbs.c_class_trib, '000001');
  });

  it('nItem inexistente na fonte não recebe RTC do índice coincidente', () => {
    const modelo = helpers.montarModeloConferenciaRtcEntrada({
      rtcCabecalho: { v_nf_tot: 100 },
      itensUi: [{ nItem: 99, produto_nome: 'Órfão' }],
      itensFonteRtc: [
        { nItem: 1, rtc: { ibscbs: { c_class_trib: '000001' }, is: { v_is: 9.9 } } }
      ]
    });
    assert.equal(modelo.itens[0].informado, false);
    assert.equal(modelo.itens[0].rtc, null);
  });
});

describe('RTC-07 — regressões de escopo', () => {
  it('normalizeItemCompra preserva rtc para conferência', () => {
    assert.match(comprasSource, /RTC-07 — preservar rtc só para conferência/);
    assert.match(comprasSource, /\.\.\.\(item\.rtc != null \? \{ rtc: clonarDadosItemCompra\(item\.rtc\) \} : \{\}\)/);
  });

  it('saveCompra não inclui rtc no payload de gravação', () => {
    const trechoItens = comprasSource.slice(
      comprasSource.indexOf('itens: entradaSimplificada ? [] : itensCompraAtual.map'),
      comprasSource.indexOf('condicao_pagamento: condicaoPagamento')
    );
    assert.ok(trechoItens.length > 100);
    assert.doesNotMatch(trechoItens, /\brtc\s*:/);
  });

  it('seção de conferência somente leitura existe e é atualizada no preenchimento', () => {
    assert.match(comprasSource, /id="conferenciaRtcEntradaCompra"/);
    assert.match(comprasSource, /atualizarConferenciaRtcEntradaCompra\(\)/);
    assert.match(comprasSource, /function montarModeloConferenciaRtcEntrada/);
    assert.match(comprasSource, /function renderHtmlConferenciaRtcEntrada/);
    assert.match(comprasSource, /somente leitura/);
    assert.match(comprasSource, /RTC não informado no XML/);
    const inicioRender = comprasSource.indexOf('function renderHtmlConferenciaRtcEntrada');
    const fimRender = comprasSource.indexOf('function atualizarConferenciaRtcEntradaCompra');
    const corpoRender = comprasSource.slice(inicioRender, fimRender);
    assert.doesNotMatch(corpoRender, /<input\b/i);
    assert.doesNotMatch(corpoRender, /<textarea\b/i);
    assert.doesNotMatch(corpoRender, /contenteditable/i);
  });

  it('ImportacaoFinanceiraNfe.js permanece intacto', () => {
    const hash = crypto.createHash('sha256').update(fs.readFileSync(IMPORTACAO_FINANCEIRA)).digest('hex');
    assert.equal(hash, HASH_IMPORTACAO_FINANCEIRA_BASELINE);
  });
});
