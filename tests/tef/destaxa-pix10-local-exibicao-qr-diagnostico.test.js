'use strict';

/**
 * DESTAXA-PIX-10 — testes de diagnóstico (sem implementação da preferência).
 * Não inicia PIX, não altera banco oficial, não muda parser de produção.
 */
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const {
  extrairQrPixDaAcao,
  ehExibicaoQrPix,
  parseAcaoSolicitada
} = require('../../backend/services/tef/destaxa/destaxaProtocolo');
const { mapearConfiguracaoSaida } = require('../../backend/services/tef/tefConfigService');

describe('DESTAXA-PIX-10 diagnóstico — local exibição QR', () => {
  it('preferência pixQrLocalExibicao ainda não existe no mapa TEF atual', () => {
    const saida = mapearConfiguracaoSaida({
      principal: {
        id: 1,
        habilitado: 1,
        provedor: 'destaxa',
        ambiente: 'homologacao'
      },
      servidor: {},
      pinpad: { habilitado: 1, codigo: 'GERTEC_PPC930', porta_com: 'COM5' },
      operacoes: { pix: 1, debito: 1, credito_avista: 1 }
    });
    assert.equal(Object.prototype.hasOwnProperty.call(saida, 'pixQrLocalExibicao'), false);
    assert.equal(String(saida.pix), 'true');
  });

  it('QR TXT (EMV) → exibirQrTela true (caminho TELA_COMPUTADOR futuro)', () => {
    const qr = extrairQrPixDaAcao({
      tipo: 'COLETA',
      tipoDado: 'TXT',
      mensagem: '00020126580014br.gov.bcb.pix0136123e4567-e12b-12d1-a456-426614174000'
    });
    assert.equal(qr.exibirQrTela, true);
    assert.ok(qr.pixCopiaCola);
    assert.equal(ehExibicaoQrPix({
      tipoDado: 'TXT',
      mensagem: qr.pixCopiaCola
    }), true);
  });

  it('QR PNG base64 → exibirQrTela true', () => {
    const qr = extrairQrPixDaAcao({
      tipoDado: 'PNG',
      mensagem: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    });
    assert.equal(qr.exibirQrTela, true);
    assert.ok(qr.pixQrPngBase64);
  });

  it('retorno incompleto / inválido → não marca exibirQrTela', () => {
    assert.equal(extrairQrPixDaAcao(null).exibirQrTela, false);
    assert.equal(extrairQrPixDaAcao({ tipoDado: 'TXT', mensagem: '' }).exibirQrTela, false);
    assert.equal(extrairQrPixDaAcao({ tipoDado: 'FOO', mensagem: 'nao-e-emv' }).exibirQrTela, false);
  });

  it('PIX-14: envelope QRCODE;payload;tipo=… extrai payload (gap PIX-10 fechado)', () => {
    const saida = 'mensagem=QRCODE;00020126580014br.gov.bcb.pix0136123e4567-e12b-12d1-a456-426614174000;tipo=TXT;PNG;TXT';
    const acao = parseAcaoSolicitada(saida);
    const qr = extrairQrPixDaAcao(acao);
    assert.equal(qr.exibirQrTela, true);
    assert.match(String(qr.pixCopiaCola || ''), /^000201/);
    assert.notEqual(qr.pixCopiaCola, 'QRCODE');
  });

  it('configs antigas sem a chave permanecem compatíveis (pix continua existindo)', () => {
    const saida = mapearConfiguracaoSaida({
      principal: { id: 1, habilitado: 1, provedor: 'destaxa' },
      servidor: null,
      pinpad: null,
      operacoes: { pix: 0 }
    });
    assert.equal(String(saida.pix), 'false');
    assert.equal(saida.pixQrLocalExibicao, undefined);
  });

  // DESTAXA-PIX-11 implementou a preferência — ver destaxa-pix11-qr-local-exibicao.test.js
  it('PIX-11: preferência existe no módulo dedicado (diagnóstico histórico mantido)', () => {
    const pref = require('../../backend/services/tef/pixQrLocalExibicaoPreferencia');
    assert.equal(pref.PADRAO, 'PINPAD');
    assert.equal(pref.normalizarLocalExibicaoQrPix('TELA DO COMPUTADOR'), 'TELA_DO_COMPUTADOR');
  });
});
