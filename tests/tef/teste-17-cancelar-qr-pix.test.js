'use strict';

/**
 * Teste 17 — Cancelar Leitura do QrCode (aptidão CDS, sem DLL real / banco oficial).
 * CDS_TEST_ISOLAR_BANCO=1
 */
const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const {
  solicitarAbortPixNoCiclo,
  consumirAbortPixPendente,
  resolverAbortPixNoCiclo,
  aguardarAbortPixNoCiclo,
  temAbortPixPendente,
  limparAbortSinalTeste
} = require('../../backend/services/tef/destaxa/destaxaPixAbortSinal');

const {
  fecharCancelamentoQrPix,
  tentarAbortQrPixNoCiclo,
  FINALIZACAO_CANCELAR
} = require('../../backend/services/tef/destaxa/destaxaCrtCicloOrquestracao');

describe('Teste 17 — Cancelar Leitura do QrCode', () => {
  const prevAbort = process.env.DESTAXA_PIX_ABORT_REAL_ENABLED;

  beforeEach(() => {
    limparAbortSinalTeste();
    delete process.env.DESTAXA_PIX_ABORT_REAL_ENABLED;
  });

  afterEach(() => {
    limparAbortSinalTeste();
    if (prevAbort === undefined) delete process.env.DESTAXA_PIX_ABORT_REAL_ENABLED;
    else process.env.DESTAXA_PIX_ABORT_REAL_ENABLED = prevAbort;
  });

  it('sinal de abort é consumido uma vez pelo ciclo QR', () => {
    solicitarAbortPixNoCiclo(501, { motivo: 'teste_17' });
    assert.equal(temAbortPixPendente(501), true);
    const meta = consumirAbortPixPendente(501);
    assert.equal(meta.motivo, 'teste_17');
    assert.equal(consumirAbortPixPendente(501), null);
  });

  it('ciclo com gate OFF encerra leitura sem FINALIZE(0) e sem DLL', async () => {
    solicitarAbortPixNoCiclo(502, { motivo: 'teste_17' });
    const espera = aguardarAbortPixNoCiclo(502, 2000);
    const eventos = [];
    const out = await tentarAbortQrPixNoCiclo({
      bridge: {
        async finalizarTransacaoDestaxa() {
          throw new Error('não deve chamar DLL com gate OFF');
        }
      },
      transactionId: 502,
      passos: [],
      emitir: (nome, payload) => eventos.push({ nome, payload }),
      txStartExecutado: true,
      soContinuidade: false,
      continues: 3,
      atual: { codigo: '99', acao: { tipo: 'COLETA' } },
      operacao: 'PIX'
    });
    const viaSinal = await espera;
    assert.ok(out);
    assert.equal(out.abortQrPix, true);
    assert.equal(out.timeoutQrPix, false);
    assert.equal(out.confirmacaoEnviada, FINALIZACAO_CANCELAR);
    assert.equal(out.dll_chamada, false);
    assert.equal(out.codigo, 'PIX_ABORT_REAL_DESABILITADO');
    assert.equal(viaSinal.codigo, 'PIX_ABORT_REAL_DESABILITADO');
    assert.equal(eventos.some((e) => e.nome === 'TX_FINALIZE'), false);
  });

  it('ciclo com gate ON emite FINALIZE(9) e confirma cancelamento', async () => {
    process.env.DESTAXA_PIX_ABORT_REAL_ENABLED = '1';
    solicitarAbortPixNoCiclo(503, { motivo: 'teste_17' });
    const espera = aguardarAbortPixNoCiclo(503, 2000);
    const eventos = [];
    const out = await tentarAbortQrPixNoCiclo({
      bridge: {
        async finalizarTransacaoDestaxa(confirmacao) {
          assert.equal(confirmacao, FINALIZACAO_CANCELAR);
          assert.notEqual(confirmacao, 0);
          return {
            status: 'cancelado',
            codigo: '09',
            financialState: 'CONFIRMED_CANCELLED'
          };
        }
      },
      transactionId: 503,
      passos: [],
      emitir: (nome, payload) => eventos.push({ nome, payload }),
      txStartExecutado: true,
      soContinuidade: false,
      continues: 2,
      atual: { codigo: '99' },
      operacao: 'PIX'
    });
    const viaSinal = await espera;
    assert.equal(out.cancelConfirmed, true);
    assert.equal(out.status, 'cancelado');
    assert.equal(out.dll_chamada, true);
    assert.equal(out.confirmacaoEnviada, 9);
    assert.equal(viaSinal.cancelConfirmed, true);
    assert.ok(eventos.some((e) => e.nome === 'TX_FINALIZE' && e.payload.confirmacao === 9));
  });

  it('cartão não consome sinal de abort QR', async () => {
    solicitarAbortPixNoCiclo(504, { motivo: 'teste_17' });
    const out = await tentarAbortQrPixNoCiclo({
      bridge: { async finalizarTransacaoDestaxa() { throw new Error('não'); } },
      transactionId: 504,
      passos: [],
      emitir: () => {},
      txStartExecutado: true,
      continues: 1,
      atual: { codigo: '99' },
      operacao: 'CRT'
    });
    assert.equal(out, null);
    assert.equal(temAbortPixPendente(504), true);
    resolverAbortPixNoCiclo(504, { cancelConfirmed: false });
  });

  it('fecharCancelamentoQrPix distingue de timeout (Teste 16)', () => {
    const r = fecharCancelamentoQrPix({ codigo: '09' }, 99, { continues: 1 }, {
      cancelConfirmed: true,
      dll_chamada: true,
      finalizeExecutado: true
    });
    assert.equal(r.abortQrPix, true);
    assert.equal(r.timeoutQrPix, false);
    assert.equal(r.cancelConfirmed, true);
    assert.match(r.mensagem, /cancelada/i);
  });

  it('PDV e modal estão aptos ao cancelamento com QR exibido', () => {
    const pdv = fs.readFileSync(path.join(__dirname, '../../frontend/pdv/js/pdv.js'), 'utf8');
    assert.match(pdv, /\/tef\/abortar-pix/);
    assert.match(pdv, /ABORTAR_PIX_FINALIZE9/);

    const modal = fs.readFileSync(
      path.join(__dirname, '../../frontend/pdv/js/pdvTefProcessamentoModal.js'),
      'utf8'
    );
    assert.match(modal, /VINCULO_IDENTIDADE/);
    assert.match(modal, /tef-proc-cancelar-tentativa/);

    const visual = fs.readFileSync(
      path.join(__dirname, '../../frontend/pdv/js/pdvTefProgressoVisual.js'),
      'utf8'
    );
    assert.match(visual, /Teste 17/);
    assert.match(visual, /SSE pode vincular cedo/);

    const tefManager = fs.readFileSync(
      path.join(__dirname, '../../backend/services/tef/TefManager.js'),
      'utf8'
    );
    assert.match(tefManager, /destaxaPixAbortSinal/);
    assert.match(tefManager, /teste_17_cancelar_leitura_qr/);
    assert.match(tefManager, /VINCULO_IDENTIDADE/);
    assert.match(tefManager, /abortPinpad/);

    const ciclo = fs.readFileSync(
      path.join(__dirname, '../../backend/services/tef/destaxa/destaxaCrtCicloOrquestracao.js'),
      'utf8'
    );
    assert.match(ciclo, /tentarAbortQrPixNoCiclo/);
    assert.match(ciclo, /FINALIZACAO_CANCELAR/);

    const host = fs.readFileSync(
      path.join(__dirname, '../../backend/services/tef/destaxa/DestaxaNativeHost.js'),
      'utf8'
    );
    assert.match(host, /_ehFinalizeCancelQrDuranteContinue/);
    assert.match(host, /_iniciarContinueAsync/);
    assert.match(host, /cancelDuranteContinue/);

    const client = fs.readFileSync(
      path.join(__dirname, '../../backend/services/tef/destaxa/DestaxaNativeHostClient.js'),
      'utf8'
    );
    assert.match(client, /abortPinpad/);
    assert.match(client, /_enviarFinalizeAbortPinpad/);
  });
});
