'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const { ERROS } = require(path.join(root, 'backend/services/tef/destaxa/destaxaConstantes'));
const {
  CICLO_ERROS
} = require(path.join(root, 'backend/services/tef/destaxa/destaxaCrtCicloOrquestracao'));

test('constante DESTAXA_PINPAD_COMUNICACAO_FALHOU existe e alinha ao ciclo', () => {
  assert.equal(ERROS.DESTAXA_PINPAD_COMUNICACAO_FALHOU, 'DESTAXA_PINPAD_COMUNICACAO_FALHOU');
  assert.equal(CICLO_ERROS.FALHA_PINPAD, ERROS.DESTAXA_PINPAD_COMUNICACAO_FALHOU);
});

test('sdkDetector expõe verificação rápida de COM via registro', () => {
  const detector = require(path.join(root, 'backend/services/tef/sdkDetector'));
  assert.equal(typeof detector.listarPortasComRegistro, 'function');
  assert.equal(typeof detector.verificarPortaComPresente, 'function');
  const vazio = detector.verificarPortaComPresente('');
  assert.equal(vazio.presente, false);
});

test('adapter bloqueia PinPad ausente/divergente e não confia só na COM configurada', () => {
  const src = require('node:fs').readFileSync(
    path.join(root, 'backend/services/tef/adapters/DestaxaRealAdapter.js'),
    'utf8'
  );
  assert.match(src, /DESTAXA_PINPAD_NAO_DETECTADO/);
  assert.match(src, /verificarPortaComPresente/);
  assert.match(src, /Falha de conexão com o PinPad/);
  assert.doesNotMatch(src, /pinpad\.confiar-config/);
  assert.match(src, /falhaComunicacaoPinpad/);
  // Cache negativo/stale não pode bloquear sozinho (PinPad reconectado).
  assert.match(src, /cachePositivoOk/);
  assert.doesNotMatch(src, /detectado === false[\s\S]{0,120}bloquear/);
});

test('ciclo CRT trata F1 no TX_START como falha PinPad conclusiva', () => {
  const src = require('node:fs').readFileSync(
    path.join(root, 'backend/services/tef/destaxa/destaxaCrtCicloOrquestracao.js'),
    'utf8'
  );
  assert.match(src, /ehFalhaComunicacaoClient/);
  assert.match(src, /fecharFalhaComunicacaoPinpad/);
  assert.match(src, /FALHA_PINPAD_TX_START/);
  assert.match(src, /financialState: 'INEXISTENT'/);
});

test('PDV classifica falha PinPad como NAO_INICIADO / nova cobrança', () => {
  const {
    classificarTentativa
  } = require(path.join(root, 'frontend/shared/js/tefTentativaEstado.js'));
  const r = classificarTentativa({
    codigo: 'DESTAXA_PINPAD_NAO_DETECTADO',
    mensagem: 'Falha de conexão com o PinPad: porta COM5 ausente.'
  });
  assert.equal(r.mensagemChave, 'NAO_INICIADO');
  assert.equal(r.podeNovaCobranca, true);
});
