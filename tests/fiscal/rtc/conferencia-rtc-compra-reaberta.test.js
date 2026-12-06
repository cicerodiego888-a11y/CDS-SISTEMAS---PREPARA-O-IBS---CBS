/**
 * RTC-10 — conferência RTC ao reabrir compra vinculada à Central.
 *
 * Executar:
 *   node --test tests/fiscal/rtc/conferencia-rtc-compra-reaberta.test.js
 *   node --test tests/fiscal/rtc/conferencia-rtc-entrada-compra.test.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const ROOT = path.join(__dirname, '../../..');
const COMPRAS_JS = path.join(ROOT, 'frontend/erp/js/compras.js');
const comprasSource = fs.readFileSync(COMPRAS_JS, 'utf8');

function extrairFuncao(nome) {
  const inicio = comprasSource.indexOf(`function ${nome}`);
  assert.ok(inicio >= 0, `função ${nome} deve existir`);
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
      if (iniciou && chave === 0) return comprasSource.slice(inicio, i + 1);
    }
  }
  throw new Error(`não fechou ${nome}`);
}

function carregarHelpers() {
  const codigo = [
    extrairFuncao('chaveNItemRtcConferencia'),
    extrairFuncao('mapaItensFonteRtcPorNItem'),
    extrairFuncao('localizarItemFonteRtcConferencia'),
    extrairFuncao('resolverRtcItemConferencia'),
    extrairFuncao('formatarValorRtcConferencia'),
    extrairFuncao('montarModeloConferenciaRtcEntrada'),
    extrairFuncao('extrairModeloConferenciaRtcDoParseCentral'),
    extrairFuncao('deveAplicarConferenciaRtcViewCompra')
  ].join('\n');
  const sandbox = { module: { exports: {} }, exports: {} };
  vm.createContext(sandbox);
  vm.runInContext(
    `${codigo}\nmodule.exports = {\n  montarModeloConferenciaRtcEntrada,\n  extrairModeloConferenciaRtcDoParseCentral,\n  deveAplicarConferenciaRtcViewCompra\n};`,
    sandbox
  );
  return sandbox.module.exports;
}

const helpers = carregarHelpers();

describe('RTC-10 — reabrir compra com conferência RTC', () => {
  it('reabrir com vínculo e RTC disponível monta conferência informada', () => {
    const modelo = helpers.extrairModeloConferenciaRtcDoParseCentral({
      id: 501,
      parseDisponivel: true,
      parse: {
        valor_total_nota: 100,
        rtc: {
          v_nf_tot: 102.65,
          is_tot: { v_is: 1.6 },
          ibscbs_tot: { v_cbs: 0.9, v_ibs: 0.15 }
        },
        itens: [
          {
            nItem: 1,
            produto_nome: 'Produto A',
            rtc: {
              ibscbs: { cst_ibs_cbs: '000', c_class_trib: '000001', g_ibscbs: { v_ibs: 0.15, v_cbs: 0.9 } },
              is: { v_is: 1.6 }
            }
          }
        ]
      }
    });
    assert.equal(modelo.informado, true);
    assert.equal(modelo.cabecalho.v_nf_tot, 102.65);
    assert.equal(modelo.itens[0].rtc.ibscbs.c_class_trib, '000001');
    assert.equal(modelo.mensagemAusente, null);
  });

  it('compra sem vínculo / parse vazio: RTC não informado no XML', () => {
    const semParse = helpers.montarModeloConferenciaRtcEntrada({});
    assert.equal(semParse.informado, false);
    assert.equal(semParse.mensagemAusente, 'RTC não informado no XML');

    const parseSemRtc = helpers.extrairModeloConferenciaRtcDoParseCentral({
      parse: { valor_total_nota: 50, itens: [{ nItem: 1, produto_nome: 'X' }] }
    });
    assert.equal(parseSemRtc.informado, false);
    assert.equal(parseSemRtc.mensagemAusente, 'RTC não informado no XML');
  });

  it('documento sem RTC no parse não inventa valores', () => {
    const modelo = helpers.extrairModeloConferenciaRtcDoParseCentral({
      parse: {
        itens: [{ produto_nome: 'Sem RTC' }]
      }
    });
    assert.equal(modelo.informado, false);
    assert.equal(modelo.cabecalho, null);
    assert.equal(modelo.itens[0].informado, false);
  });

  it('falha de consulta equivale a modelo ausente (não bloqueia abertura)', () => {
    // carregarConferenciaRtcCompraReaberta no fail chama montarModeloConferenciaRtcEntrada({})
    const modelo = helpers.montarModeloConferenciaRtcEntrada({});
    assert.equal(modelo.informado, false);
    assert.equal(modelo.mensagemAusente, 'RTC não informado no XML');
  });

  it('troca rápida entre compras: token antigo não aplica', () => {
    assert.equal(helpers.deveAplicarConferenciaRtcViewCompra(2, 2, 10, 10), true);
    assert.equal(helpers.deveAplicarConferenciaRtcViewCompra(3, 2, 10, 10), false);
    assert.equal(helpers.deveAplicarConferenciaRtcViewCompra(3, 3, 20, 10), false);
    assert.equal(helpers.deveAplicarConferenciaRtcViewCompra(3, 3, 20, 20), true);
  });
});

describe('RTC-10 — regressões de wiring', () => {
  it('viewCompra usa central_documento_id e carrega parse da Central', () => {
    assert.match(comprasSource, /function carregarConferenciaRtcCompraReaberta/);
    assert.match(comprasSource, /function extrairModeloConferenciaRtcDoParseCentral/);
    assert.match(comprasSource, /conferenciaRtcViewCompraSeq/);
    assert.match(comprasSource, /carregarConferenciaRtcCompraReaberta\(compra\)/);
    assert.match(comprasSource, /central-entradas\/\$\{documentoId\}\/parse/);
    assert.match(comprasSource, /data-compra-id="\$\{Number\(compra\.id\)\}"/);
  });

  it('não altera saveCompra nem persiste rtc no payload', () => {
    const trechoItens = comprasSource.slice(
      comprasSource.indexOf('itens: entradaSimplificada ? [] : itensCompraAtual.map'),
      comprasSource.indexOf('condicao_pagamento: condicaoPagamento')
    );
    assert.doesNotMatch(trechoItens, /\brtc\s*:/);
  });
});
