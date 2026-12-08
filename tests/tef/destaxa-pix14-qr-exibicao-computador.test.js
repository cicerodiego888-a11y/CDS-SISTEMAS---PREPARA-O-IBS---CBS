'use strict';

/**
 * DESTAXA-PIX-14 — fixtures sintéticas (NÃO são evidência de TX real).
 * Preferência QR + parser envelope QRCODE;payload;tipo=...
 */
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const {
  parseParametrosDestaxa,
  parseAcaoSolicitada,
  extrairQrPixDaAcao,
  detectarEnvelopeQrcodeDestaxa,
  ehExibicaoQrPix
} = require('../../backend/services/tef/destaxa/destaxaProtocolo');

/** Fixtures sintéticas — identificação explícita. */
const FIX = Object.freeze({
  QRCODE_TXT_EMV:
    'mensagem=QRCODE;00020126580014br.gov.bcb.pix0136123e4567-e12b-12d1-a456-426614174000;tipo=TXT;PNG;TXT',
  QRCODE_PNG_B64:
    'mensagem=QRCODE;iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==;tipo=PNG',
  QRCODE_PNG_HEX:
    'mensagem=QRCODE;89504E470D0A1A0A0000000D49484452000000010000000108060000001F15C4890000000A49444154789C63000100000500010D0A2DB40000000049454E44AE426082;tipo=TXT;PNG;TXT',
  CAMPOS_PONTO_VIRGULA:
    'timeout=120;mensagem=QRCODE;00020126580014br.gov.bcb.pix0136123e4567-e12b-12d1-a456-426614174000;tipo=TXT;chave=pix_qr',
  PAYLOAD_INCOMPLETO: 'mensagem=QRCODE;;tipo=TXT',
  PAYLOAD_INVALIDO_MARCADOR: 'mensagem=QRCODE;tipo=TXT',
  MENSAGEM_TRUNCADA: 'mensagem=QRCODE',
  EMV_DIRETO: 'mensagem=00020126580014br.gov.bcb.pix0136123e4567-e12b-12d1-a456-426614174000;tipo=TXT'
});

function carregarContinuidadeSandbox(fetchImpl) {
  const src = fs.readFileSync(
    path.join(__dirname, '../../frontend/pdv/js/pdvTefContinuidade.js'),
    'utf8'
  );
  const state = { fetchCalls: [], modalCalls: [], warns: [] };
  const $ = () => {
    throw new Error('DOM não necessário PIX-14');
  };
  $.fn = {};
  const sandbox = {
    fetchCalls: state.fetchCalls,
    modalCalls: state.modalCalls,
    console: {
      ...console,
      warn: (...args) => {
        state.warns.push(args.map(String).join(' '));
      }
    },
    setTimeout,
    clearTimeout,
    Date,
    String,
    Number,
    Array,
    Object,
    Promise,
    JSON,
    document: { body: {}, createElement: () => ({}) },
    $,
    fetch: fetchImpl || (async (url, opts) => {
      state.fetchCalls.push({ url, opts });
      if (String(url).includes('/tef/configuracao')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ pixQrLocalExibicao: 'TELA_DO_COMPUTADOR' })
        };
      }
      return {
        status: 200,
        ok: true,
        json: async () => ({
          sucesso: true,
          aprovado: true,
          status: 'aprovado',
          requerContinuacao: false,
          financialState: 'CONFIRMED_SUCCESS'
        })
      };
    }),
    PdvTefProcessamentoModal: {
      exibirQrPix(dados) {
        state.modalCalls.push(dados);
      }
    }
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(src, sandbox, { filename: 'pdvTefContinuidade.js' });
  sandbox._state = state;
  return sandbox;
}

describe('DESTAXA-PIX-14 — fixtures sintéticas parser/preferência', () => {
  it('fixture QRCODE TXT/EMV — payload preservado, não usa marcador QRCODE', () => {
    const p = parseParametrosDestaxa(FIX.QRCODE_TXT_EMV);
    assert.equal(p.qrcode_envelope, true);
    assert.match(p.mensagem, /^000201/);
    assert.notEqual(p.mensagem, 'QRCODE');
    const qr = extrairQrPixDaAcao(FIX.QRCODE_TXT_EMV);
    assert.equal(qr.exibirQrTela, true);
    assert.equal(qr.formatoDetectado, 'EMV');
    assert.match(qr.pixCopiaCola, /^000201/);
  });

  it('fixture QRCODE PNG base64', () => {
    const qr = extrairQrPixDaAcao(FIX.QRCODE_PNG_B64);
    assert.equal(qr.exibirQrTela, true);
    assert.equal(qr.tipoQr, 'PNG');
    assert.ok(qr.pixQrPngBase64);
    assert.equal(qr.pixCopiaCola, null);
  });

  it('fixture QRCODE PNG hex (magic 89504E) — mesma sequência em base64', () => {
    const qr = extrairQrPixDaAcao(FIX.QRCODE_PNG_HEX);
    assert.equal(qr.exibirQrTela, true);
    assert.equal(qr.formatoDetectado, 'PNG_HEX');
    assert.ok(qr.pixQrPngBase64);
    const buf = Buffer.from(qr.pixQrPngBase64, 'base64');
    assert.equal(buf[0], 0x89);
    assert.equal(buf[1], 0x50);
  });

  it('fixture campos separados por ponto e vírgula (timeout/chave)', () => {
    const acao = parseAcaoSolicitada(FIX.CAMPOS_PONTO_VIRGULA);
    assert.equal(acao.tipo, 'COLETA');
    assert.equal(acao.timeout, '120');
    assert.equal(acao.chave, 'pix_qr');
    assert.match(acao.mensagem, /^000201/);
    assert.equal(ehExibicaoQrPix(acao), true);
  });

  it('fixture payload incompleto / inválido / truncado', () => {
    assert.equal(extrairQrPixDaAcao(FIX.PAYLOAD_INCOMPLETO).exibirQrTela, false);
    assert.equal(extrairQrPixDaAcao(FIX.PAYLOAD_INVALIDO_MARCADOR).exibirQrTela, false);
    assert.equal(extrairQrPixDaAcao(FIX.MENSAGEM_TRUNCADA).exibirQrTela, false);
    const trunc = detectarEnvelopeQrcodeDestaxa(FIX.MENSAGEM_TRUNCADA);
    assert.ok(trunc);
    assert.equal(trunc.payload, '');
    const invalido = detectarEnvelopeQrcodeDestaxa(FIX.PAYLOAD_INVALIDO_MARCADOR);
    assert.ok(invalido);
    assert.equal(invalido.payload, '');
  });

  it('EMV direto (sem envelope) continua válido', () => {
    const qr = extrairQrPixDaAcao(FIX.EMV_DIRETO);
    assert.equal(qr.exibirQrTela, true);
    assert.match(qr.pixCopiaCola, /^000201/);
  });

  it('preferência TELA_DO_COMPUTADOR abre exibirQrPix + displayAck', async () => {
    const root = carregarContinuidadeSandbox();
    const emv = '00020126580014br.gov.bcb.pix0136123e4567-e12b-12d1-a456-426614174000';
    await root.PdvTefContinuidade.conduzirContinuidade({
      requerContinuacao: true,
      transacao_id: 14,
      acao: {
        tipo: 'COLETA',
        tipoDado: 'TXT',
        mensagem: emv,
        exibir_qr_tela: true,
        pix_copia_cola: emv
      }
    }, {
      apiUrl: 'http://localhost/api',
      token: 't',
      idempotencyKey: 'k-pix14-tela',
      vendaId: 25,
      valor: 1,
      pixQrLocalExibicao: 'TELA_DO_COMPUTADOR',
      permitirHeadless: true
    });
    assert.equal(root.modalCalls.length, 1);
    assert.equal(root.modalCalls[0].pix_copia_cola, emv);
    assert.equal(root.modalCalls[0].valor, 1);
    assert.equal(root.modalCalls[0].vendaId, 25);
    const body = JSON.parse(root.fetchCalls[0].opts.body);
    assert.deepEqual(body.resposta_continuidade, { displayAck: true });
    assert.match(String(root.fetchCalls[0].url), /\/tef\/continuar/);
    assert.doesNotMatch(String(root.fetchCalls[0].url), /\/tef\/pagar/);
  });

  it('preferência PINPAD: displayAck sem exibirQrPix', async () => {
    const root = carregarContinuidadeSandbox();
    await root.PdvTefContinuidade.conduzirContinuidade({
      requerContinuacao: true,
      transacao_id: 14,
      acao: {
        tipo: 'COLETA',
        exibir_qr_tela: true,
        pix_copia_cola: '00020126580014br.gov.bcb.pix0136123e4567-e12b-12d1-a456-426614174000'
      }
    }, {
      apiUrl: 'http://localhost/api',
      token: 't',
      idempotencyKey: 'k-pix14-pin',
      vendaId: 1,
      pixQrLocalExibicao: 'PINPAD',
      permitirHeadless: true
    });
    assert.equal(root.modalCalls.length, 0);
    assert.deepEqual(
      JSON.parse(root.fetchCalls[0].opts.body).resposta_continuidade,
      { displayAck: true }
    );
  });

  it('falha GET configuração: fallback PINPAD + diagnóstico (não silencioso)', async () => {
    const root = carregarContinuidadeSandbox(async (url, opts) => {
      root.fetchCalls.push({ url, opts });
      if (String(url).includes('/tef/configuracao')) {
        return { ok: false, status: 500, json: async () => ({}) };
      }
      return {
        status: 200,
        ok: true,
        json: async () => ({
          sucesso: true,
          aprovado: true,
          status: 'aprovado',
          requerContinuacao: false
        })
      };
    });
    const ctx = {
      apiUrl: 'http://localhost/api',
      token: 't',
      idempotencyKey: 'k-pix14-fail',
      vendaId: 1,
      permitirHeadless: true
    };
    const local = await root.PdvTefContinuidade.obterLocalExibicaoQrPix(ctx);
    assert.equal(local, 'PINPAD');
    assert.equal(ctx._pixQrLocalExibicaoDiag.ok, false);
    assert.equal(ctx._pixQrLocalExibicaoDiag.httpStatus, 500);
    assert.ok(root._state.warns.some((w) => /DESTAXA-PIX-14/.test(w)));

    await root.PdvTefContinuidade.conduzirContinuidade({
      requerContinuacao: true,
      transacao_id: 1,
      acao: {
        tipo: 'COLETA',
        exibir_qr_tela: true,
        pix_copia_cola: '00020126580014br.gov.bcb.pix0136123e4567-e12b-12d1-a456-426614174000'
      }
    }, ctx);
    assert.equal(root.modalCalls.length, 0);
  });

  it('envelope → acao COLETA com exibir_qr_tela no fluxo adapter-like', () => {
    const acao = parseAcaoSolicitada(FIX.QRCODE_TXT_EMV);
    const qr = extrairQrPixDaAcao(acao);
    assert.equal(acao.tipo, 'COLETA');
    assert.equal(qr.exibirQrTela, true);
    assert.ok(qr.pixCopiaCola.startsWith('000201'));
  });
});
