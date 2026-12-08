'use strict';

/**
 * DESTAXA-PIX-12 — ajuste semântico da exibição do QR PIX.
 * Valores internos permanecem PINPAD | TELA_DO_COMPUTADOR.
 * UI: PINPAD | PINPAD + COMPUTADOR (sem exclusividade).
 * Sem cobrança PIX / DLL / permit / migration.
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
  lerPreferencia,
  gravarPreferencia
} = require('../../backend/services/tef/pixQrLocalExibicaoPreferencia');
const { extrairQrPixDaAcao } = require('../../backend/services/tef/destaxa/destaxaProtocolo');

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'destaxa-pix12-'));
const dbDir = path.join(tmpRoot, 'dados');
fs.mkdirSync(path.join(dbDir, 'config'), { recursive: true });
process.env.DB_DIR = dbDir;

function carregarContinuidadeSandbox() {
  const src = fs.readFileSync(
    path.join(__dirname, '../../frontend/pdv/js/pdvTefContinuidade.js'),
    'utf8'
  );
  const state = { fetchCalls: [], modalCalls: [] };
  const $ = () => {
    throw new Error('DOM não necessário neste teste PIX-12');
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

async function conduzirQr(local, sandbox) {
  const emv = '00020126580014br.gov.bcb.pix0136123e4567-e12b-12d1-a456-426614174000';
  return sandbox.PdvTefContinuidade.conduzirContinuidade({
    requerContinuacao: true,
    transacao_id: 12,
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
    idempotencyKey: `k-pix12-${local}`,
    vendaId: 12,
    valor: 1,
    pixQrLocalExibicao: local,
    permitirHeadless: true
  });
}

describe('DESTAXA-PIX-12 — semântica exibição QR', () => {
  before(() => {
    process.env.DB_DIR = dbDir;
  });

  after(() => {
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch (_) { /* ignore */ }
  });

  it('1) PINPAD não abre modal no computador e preserva displayAck', async () => {
    const root = carregarContinuidadeSandbox();
    await conduzirQr('PINPAD', root);
    assert.equal(root.modalCalls.length, 0);
    const body = JSON.parse(root.fetchCalls[0].opts.body);
    assert.deepEqual(body.resposta_continuidade, { displayAck: true });
  });

  it('2) PINPAD + COMPUTADOR (TELA_DO_COMPUTADOR) abre modal e preserva displayAck', async () => {
    const root = carregarContinuidadeSandbox();
    await conduzirQr('TELA_DO_COMPUTADOR', root);
    assert.equal(root.modalCalls.length, 1);
    assert.ok(root.modalCalls[0].pix_copia_cola);
    const body = JSON.parse(root.fetchCalls[0].opts.body);
    assert.deepEqual(body.resposta_continuidade, { displayAck: true });
  });

  it('3) displayAck permanece nos dois modos', async () => {
    for (const local of ['PINPAD', 'TELA_DO_COMPUTADOR']) {
      const root = carregarContinuidadeSandbox();
      await conduzirQr(local, root);
      assert.deepEqual(
        JSON.parse(root.fetchCalls[0].opts.body).resposta_continuidade,
        { displayAck: true }
      );
    }
  });

  it('4) configuração antiga TELA_DO_COMPUTADOR / aliases UI continuam compatíveis', () => {
    assert.equal(normalizarLocalExibicaoQrPix('TELA_DO_COMPUTADOR'), LOCAIS.TELA_DO_COMPUTADOR);
    assert.equal(normalizarLocalExibicaoQrPix('TELA DO COMPUTADOR'), LOCAIS.TELA_DO_COMPUTADOR);
    assert.equal(normalizarLocalExibicaoQrPix('PINPAD + COMPUTADOR'), LOCAIS.TELA_DO_COMPUTADOR);
    assert.equal(normalizarLocalExibicaoQrPix('PINPAD_+_COMPUTADOR'), LOCAIS.TELA_DO_COMPUTADOR);
    assert.equal(CHAVE, 'pixQrLocalExibicao');
  });

  it('5) preferência persiste após reinicialização simulada', () => {
    gravarPreferencia('TELA_DO_COMPUTADOR');
    assert.equal(lerPreferencia(), 'TELA_DO_COMPUTADOR');
    gravarPreferencia('PINPAD');
    assert.equal(lerPreferencia(), 'PINPAD');
  });

  it('6) valor ausente ou inválido assume PINPAD', () => {
    assert.equal(PADRAO, 'PINPAD');
    assert.equal(normalizarLocalExibicaoQrPix(undefined), 'PINPAD');
    assert.equal(normalizarLocalExibicaoQrPix('XYZ'), 'PINPAD');
  });

  it('7) QR inválido não é marcado para exibição', () => {
    assert.equal(extrairQrPixDaAcao(null).exibirQrTela, false);
    assert.equal(extrairQrPixDaAcao({ tipoDado: 'TXT', mensagem: '' }).exibirQrTela, false);
  });

  it('8) UNKNOWN não fecha prematuramente o modal (pintar só oculta confirmados)', () => {
    const modalSrc = fs.readFileSync(
      path.join(__dirname, '../../frontend/pdv/js/pdvTefProcessamentoModal.js'),
      'utf8'
    );
    const bloco = modalSrc.slice(
      modalSrc.indexOf('// Após aprovação/desfecho'),
      modalSrc.indexOf('// Após aprovação/desfecho') + 450
    );
    assert.ok(!/UNKNOWN/.test(bloco));
  });

  it('9) nenhuma chamada duplicada a /tef/pagar', async () => {
    for (const local of ['PINPAD', 'TELA_DO_COMPUTADOR']) {
      const root = carregarContinuidadeSandbox();
      await conduzirQr(local, root);
      assert.equal(root.fetchCalls.length, 1);
      assert.match(String(root.fetchCalls[0].url), /\/tef\/continuar/);
      assert.doesNotMatch(String(root.fetchCalls[0].url), /\/tef\/pagar/);
    }
  });

  it('10) interface não promete exclusividade; rótulos PIX-12 presentes', () => {
    const ui = fs.readFileSync(
      path.join(__dirname, '../../frontend/erp/js/configuracao_tef.js'),
      'utf8'
    );
    assert.match(ui, /Exibição adicional do QR Code no computador/);
    assert.match(ui, />PINPAD \+ COMPUTADOR</);
    assert.match(ui, /value="TELA_DO_COMPUTADOR"/);
    assert.match(ui, /Não exibe adicionalmente no computador/);
    assert.match(ui, /também na tela do computador/);
    assert.match(ui, /O CDS controla somente a exibição adicional no computador/);
    assert.doesNotMatch(ui, /exclusividade/i);
  });
});
