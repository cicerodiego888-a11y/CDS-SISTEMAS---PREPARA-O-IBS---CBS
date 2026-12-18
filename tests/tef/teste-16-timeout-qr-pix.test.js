'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const {
  timeoutLeituraQrPixSemCaptura
} = require(path.join(__dirname, '..', '..', 'backend/services/tef/destaxa/destaxaProtocolo'));

test('Teste 16: PIX 09 sem NSU finaliza como não realizada', () => {
  const retorno = {
    inconclusivo: true,
    codigoDestaxa: '09',
    financialState: 'UNKNOWN',
    nsu: null
  };
  assert.equal(timeoutLeituraQrPixSemCaptura(retorno, 'pix_tef'), true);
  assert.equal(retorno.status, 'nao_realizada');
  assert.equal(retorno.inconclusivo, false);
  // INEXISTENT: timeout sem captura = não realizada (libera trava HOST_RECONCILIATION).
  assert.equal(retorno.financialState, 'INEXISTENT');
  assert.equal(retorno.timeoutQrPix, true);
  assert.match(retorno.mensagem, /Tempo esgotado na leitura do QR Code/);
});

test('Teste 14: cartão 09 sem NSU não entra no timeout de QR', () => {
  const retorno = {
    inconclusivo: true,
    codigoDestaxa: '09',
    financialState: 'UNKNOWN',
    nsu: null
  };
  assert.equal(timeoutLeituraQrPixSemCaptura(retorno, 'cartao_debito'), false);
  assert.equal(retorno.status, undefined);
});

test('PIX com NSU não é tratado como QR não lido', () => {
  const retorno = { codigoDestaxa: '09', nsu: '3480', financialState: 'UNKNOWN' };
  assert.equal(timeoutLeituraQrPixSemCaptura(retorno, 'pix_tef'), false);
});

test('PIX sem NSU libera o canal; cartão inconclusivo não', () => {
  const { classificarPosAutorizacao, RELEASE_REASONS } = require(path.join(
    __dirname, '..', '..', 'backend/services/tef/tefRouterIntegration'
  ));
  const pix = classificarPosAutorizacao({
    sucesso: false,
    status: 'pendente',
    financialState: 'UNKNOWN',
    nsu: null,
    requerContinuacao: false
  }, { transacaoId: 173, tipo: 'pix_tef' });
  assert.equal(pix.acao, 'LIBERAR');
  assert.equal(pix.motivo, RELEASE_REASONS.FALHA_CONFIRMADA);

  const cartao = classificarPosAutorizacao({
    sucesso: false,
    status: 'pendente',
    codigo: 'TIMEOUT',
    financialState: 'UNKNOWN'
  }, { transacaoId: 42, tipo: 'cartao_debito', forcarInconclusivo: true });
  assert.equal(cartao.acao, 'MARCAR_INCONCLUSIVO');
});
