'use strict';

/**
 * DESTAXA-PIX-11 — preferência pixQrLocalExibicao (PINPAD | TELA_DO_COMPUTADOR).
 * Sem cobrança PIX, sem DLL financeira, sem migration/banco oficial.
 */
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const {
  CHAVE,
  LOCAIS,
  PADRAO,
  normalizarLocalExibicaoQrPix,
  ehTelaComputador,
  lerPreferencia,
  gravarPreferencia
} = require('../../backend/services/tef/pixQrLocalExibicaoPreferencia');
const { mapearConfiguracaoSaida } = require('../../backend/services/tef/tefConfigService');
const {
  extrairQrPixDaAcao,
  ehExibicaoQrPix
} = require('../../backend/services/tef/destaxa/destaxaProtocolo');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'destaxa-pix11-'));
const dbDir = path.join(tmpRoot, 'dados');
const cfgDir = path.join(dbDir, 'config');
fs.mkdirSync(cfgDir, { recursive: true });
process.env.DB_DIR = dbDir;

function lerJsonConfig() {
  const p = path.join(cfgDir, 'configuracoes.json');
  if (!fs.existsSync(p)) return {};
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

function carregarContinuidadeSandbox() {
  const src = fs.readFileSync(
    path.join(__dirname, '../../frontend/pdv/js/pdvTefContinuidade.js'),
    'utf8'
  );
  const state = { fetchCalls: [], modalCalls: [] };
  const $ = () => {
    throw new Error('DOM não necessário neste teste PIX-11');
  };
  $.fn = {};
  const sandbox = {
    fetchCalls: state.fetchCalls,
    modalCalls: state.modalCalls,
    console,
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
    fetch: async (url, opts) => {
      state.fetchCalls.push({ url, opts });
      return {
        status: 200,
        json: async () => ({
          sucesso: true,
          aprovado: true,
          status: 'aprovado',
          requerContinuacao: false,
          financialState: 'CONFIRMED_SUCCESS'
        })
      };
    },
    PdvTefProcessamentoModal: {
      exibirQrPix(dados) {
        state.modalCalls.push(dados);
      }
    }
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(src, sandbox, { filename: 'pdvTefContinuidade.js' });
  return sandbox;
}

describe('DESTAXA-PIX-11 — local exibição QR PIX', () => {
  before(() => {
    process.env.DB_DIR = dbDir;
  });

  after(() => {
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch (_) { /* ignore */ }
  });

  it('PINPAD é o padrão e valores inválidos/ausentes resolvem para PINPAD', () => {
    assert.equal(PADRAO, 'PINPAD');
    assert.equal(normalizarLocalExibicaoQrPix(undefined), 'PINPAD');
    assert.equal(normalizarLocalExibicaoQrPix(null), 'PINPAD');
    assert.equal(normalizarLocalExibicaoQrPix(''), 'PINPAD');
    assert.equal(normalizarLocalExibicaoQrPix('FOO'), 'PINPAD');
    assert.equal(normalizarLocalExibicaoQrPix('pinpad'), 'PINPAD');
    assert.equal(ehTelaComputador('x'), false);
  });

  it('aceita TELA_DO_COMPUTADOR e aliases', () => {
    assert.equal(normalizarLocalExibicaoQrPix('TELA_DO_COMPUTADOR'), LOCAIS.TELA_DO_COMPUTADOR);
    assert.equal(normalizarLocalExibicaoQrPix('TELA DO COMPUTADOR'), LOCAIS.TELA_DO_COMPUTADOR);
    assert.equal(normalizarLocalExibicaoQrPix('tela'), LOCAIS.TELA_DO_COMPUTADOR);
    assert.equal(ehTelaComputador('TELA_COMPUTADOR'), true);
  });

  it('persiste e relê preferência no JSON oficial (reinício simulado)', () => {
    const a = gravarPreferencia('TELA_DO_COMPUTADOR');
    assert.equal(a, 'TELA_DO_COMPUTADOR');
    assert.equal(lerJsonConfig()[CHAVE], 'TELA_DO_COMPUTADOR');
    assert.equal(lerPreferencia(), 'TELA_DO_COMPUTADOR');

    const b = gravarPreferencia('PINPAD');
    assert.equal(b, 'PINPAD');
    assert.equal(lerJsonConfig()[CHAVE], 'PINPAD');
    assert.equal(lerPreferencia(), 'PINPAD');

    gravarPreferencia('INVALIDO');
    assert.equal(lerJsonConfig()[CHAVE], 'PINPAD');
  });

  it('mapa TEF relacional não recebe coluna nova (preferência fica no JSON)', () => {
    const saida = mapearConfiguracaoSaida({
      principal: { id: 1, habilitado: 1, provedor: 'destaxa', ambiente: 'homologacao' },
      servidor: {},
      pinpad: { habilitado: 1 },
      operacoes: { pix: 1 }
    });
    assert.equal(Object.prototype.hasOwnProperty.call(saida, 'pixQrLocalExibicao'), false);
  });

  it('QR inválido/incompleto não marca exibirQrTela (sem segunda cobrança)', () => {
    assert.equal(extrairQrPixDaAcao(null).exibirQrTela, false);
    assert.equal(extrairQrPixDaAcao({ tipoDado: 'TXT', mensagem: '' }).exibirQrTela, false);
    assert.equal(ehExibicaoQrPix({ tipoDado: 'FOO', mensagem: 'x' }), false);
  });

  it('PINPAD: continuidade faz displayAck e NÃO abre modal QR no PC', async () => {
    const root = carregarContinuidadeSandbox();
    const Cont = root.PdvTefContinuidade;
    const emv = '00020126580014br.gov.bcb.pix0136123e4567-e12b-12d1-a456-426614174000';
    const resultado = await Cont.conduzirContinuidade({
      requerContinuacao: true,
      transacao_id: 99,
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
      idempotencyKey: 'k-pix11-pinpad',
      vendaId: 1,
      valor: 10.5,
      pixQrLocalExibicao: 'PINPAD',
      permitirHeadless: true
    });

    assert.equal(root.modalCalls.length, 0);
    assert.equal(root.fetchCalls.length, 1);
    const body = JSON.parse(root.fetchCalls[0].opts.body);
    assert.deepEqual(body.resposta_continuidade, { displayAck: true });
    assert.equal(body.idempotency_key, 'k-pix11-pinpad');
    assert.equal(resultado.sucesso, true);
    assert.equal(resultado.aprovado, true);
  });

  it('TELA_DO_COMPUTADOR: abre exibirQrPix com payload DLL + valor/venda; ack preservado', async () => {
    const root = carregarContinuidadeSandbox();
    const Cont = root.PdvTefContinuidade;
    const emv = '00020126580014br.gov.bcb.pix0136123e4567-e12b-12d1-a456-426614174000';
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

    await Cont.conduzirContinuidade({
      requerContinuacao: true,
      transacao_id: 100,
      acao: {
        tipo: 'COLETA',
        tipoDado: 'PNG',
        mensagem: png,
        exibir_qr_tela: true,
        pix_copia_cola: emv,
        pix_qr_png_base64: png
      }
    }, {
      apiUrl: 'http://localhost/api',
      token: 't',
      idempotencyKey: 'k-pix11-tela',
      vendaId: 22,
      valor: 1.23,
      vendaCodigo: 'V-22',
      pixQrLocalExibicao: 'TELA_DO_COMPUTADOR',
      permitirHeadless: true
    });

    assert.equal(root.modalCalls.length, 1);
    assert.equal(root.modalCalls[0].pix_copia_cola, emv);
    assert.equal(root.modalCalls[0].pix_qr_png_base64, png);
    assert.equal(root.modalCalls[0].valor, 1.23);
    assert.equal(root.modalCalls[0].vendaId, 22);
    assert.equal(root.modalCalls[0].vendaCodigo, 'V-22');
    const body = JSON.parse(root.fetchCalls[0].opts.body);
    assert.deepEqual(body.resposta_continuidade, { displayAck: true });
  });

  it('troca PINPAD ↔ TELA não dispara segundo /tef/pagar (só /continuar)', async () => {
    for (const local of ['PINPAD', 'TELA_DO_COMPUTADOR']) {
      const root = carregarContinuidadeSandbox();
      await root.PdvTefContinuidade.conduzirContinuidade({
        requerContinuacao: true,
        transacao_id: 7,
        acao: {
          tipo: 'COLETA',
          exibir_qr_tela: true,
          pix_copia_cola: '00020126580014br.gov.bcb.pix0136123e4567-e12b-12d1-a456-426614174000'
        }
      }, {
        apiUrl: 'http://localhost/api',
        token: 't',
        idempotencyKey: `k-${local}`,
        vendaId: 3,
        pixQrLocalExibicao: local,
        permitirHeadless: true
      });
      assert.equal(root.fetchCalls.length, 1);
      assert.match(String(root.fetchCalls[0].url), /\/tef\/continuar/);
      assert.doesNotMatch(String(root.fetchCalls[0].url), /\/tef\/pagar/);
    }
  });

  it('UNKNOWN/timeout inconclusivo: preferência não fecha QR por si (pintar só oculta em confirmados)', () => {
    const modalSrc = fs.readFileSync(
      path.join(__dirname, '../../frontend/pdv/js/pdvTefProcessamentoModal.js'),
      'utf8'
    );
    assert.match(modalSrc, /CONFIRMED_SUCCESS/);
    assert.match(modalSrc, /CONFIRMED_DENIED/);
    assert.match(modalSrc, /CONFIRMED_CANCELLED/);
    assert.doesNotMatch(
      modalSrc,
      /resultadoFinanceiro === ['"]UNKNOWN['"][\s\S]{0,80}tef-proc-qr/
    );
    const blocoOcultar = modalSrc.slice(
      modalSrc.indexOf('// Após aprovação/desfecho'),
      modalSrc.indexOf('// Após aprovação/desfecho') + 450
    );
    assert.ok(!/UNKNOWN/.test(blocoOcultar), 'bloco de ocultar QR não deve reagir a UNKNOWN');
  });

  it('documenta semântica Destaxa: CDS só controla exibição adicional no computador', () => {
    const pref = fs.readFileSync(
      path.join(__dirname, '../../backend/services/tef/pixQrLocalExibicaoPreferencia.js'),
      'utf8'
    );
    assert.match(pref, /CDS controla somente a exibição adicional no computador/);
    const cfgUi = fs.readFileSync(
      path.join(__dirname, '../../frontend/erp/js/configuracao_tef.js'),
      'utf8'
    );
    assert.match(cfgUi, /Exibição adicional do QR Code no computador/);
    assert.match(cfgUi, /PINPAD \+ COMPUTADOR/);
    assert.match(cfgUi, /A exibição no PinPad é controlada pelo Client Destaxa/);
    assert.doesNotMatch(cfgUi, /exclusividade no PinPad/);
  });
});
