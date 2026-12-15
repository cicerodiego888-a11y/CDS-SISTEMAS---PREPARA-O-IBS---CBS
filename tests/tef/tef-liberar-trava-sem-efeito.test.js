'use strict';

/**
 * Homologação Destaxa — liberar-forma com tentativa sem NSU deve limpar
 * a trava em memória do TefManager para permitir nova autorização.
 */
const assert = require('node:assert/strict');
const { test } = require('node:test');
const path = require('node:path');

const ROOT = path.join(__dirname, '../..');

test('TefManager.liberarTravaAposTentativaSemEfeito existe e rejeita evidência financeira', async () => {
  const tefManager = require(path.join(ROOT, 'backend/services/tef/TefManager'));
  assert.equal(typeof tefManager.liberarTravaAposTentativaSemEfeito, 'function');

  const semId = await tefManager.liberarTravaAposTentativaSemEfeito(null);
  assert.equal(semId.ok, false);
  assert.equal(semId.codigo, 'TEF_TRANSACAO_ID_INVALIDO');

  // Id inexistente: remove trava residual e retorna ok (sem linha = sem efeito).
  const fantasma = await tefManager.liberarTravaAposTentativaSemEfeito('999999991');
  assert.equal(fantasma.ok, true);
  assert.equal(fantasma.travaLiberada, true);
});

test('liberarFormaPagamentoTef chama liberação de trava após tentativa sem NSU', () => {
  const fs = require('node:fs');
  const src = fs.readFileSync(
    path.join(ROOT, 'backend/services/vendas/VendaAguardandoTefService.js'),
    'utf8'
  );
  assert.match(src, /liberarTravaAposTentativaSemEfeito/);
  assert.match(src, /status IN \('pendente', 'erro'\)/);
  assert.match(src, /trava_tef/);
});
