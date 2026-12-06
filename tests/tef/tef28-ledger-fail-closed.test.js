'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const tef28 = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');

function ledgerValido() {
  return JSON.stringify({
    versao: 1,
    atualizadoEm: '2026-12-05T22:00:00.000Z',
    sessao: null,
    eventos: [],
    goEstReal: null
  });
}

test('ledger válido é reconhecido sem fallback', () => {
  const resultado = tef28.inspecionarConteudoLedger(ledgerValido());
  assert.equal(resultado.state, tef28.LEDGER_STATES.VALID);
  assert.equal(resultado.ledger.versao, 1);
});

test('arquivo vazio não vira ledger válido', () => {
  const resultado = tef28.inspecionarConteudoLedger('   ');
  assert.equal(resultado.state, tef28.LEDGER_STATES.EMPTY);
  assert.equal(resultado.ledger, null);
});

test('JSON inválido preserva classificação corrupta', () => {
  const resultado = tef28.inspecionarConteudoLedger('{invalid');
  assert.equal(resultado.state, tef28.LEDGER_STATES.CORRUPT);
  assert.equal(resultado.ledger, null);
});

test('estrutura incompleta não é normalizada', () => {
  for (const conteudo of [
    '[]',
    '{}',
    JSON.stringify({ versao: 1, eventos: null, sessao: null }),
    JSON.stringify({ versao: 1, eventos: [], sessao: [], goEstReal: null })
  ]) {
    const resultado = tef28.inspecionarConteudoLedger(conteudo);
    assert.notEqual(resultado.state, tef28.LEDGER_STATES.VALID);
    assert.equal(resultado.ledger, null);
  }
});

test('versão desconhecida nunca vira versão 1', () => {
  for (const versao of [2, 99, '1', null]) {
    const resultado = tef28.inspecionarConteudoLedger(JSON.stringify({
      versao,
      sessao: null,
      eventos: [],
      goEstReal: null
    }));
    assert.equal(
      resultado.state,
      tef28.LEDGER_STATES.VERSION_UNSUPPORTED
    );
  }
});

test('conteúdo inválido não produz ledger reconstruído', () => {
  const estados = [
    '',
    '{',
    '[]',
    JSON.stringify({ versao: 2, sessao: null, eventos: [] })
  ];
  for (const conteudo of estados) {
    const resultado = tef28.inspecionarConteudoLedger(conteudo);
    assert.equal(resultado.ledger, null);
  }
});

test('rota HTTP não espalha flags internas de inicialização', () => {
  const routePath = path.join(__dirname, '../../backend/rotas/tef.js');
  const source = fs.readFileSync(routePath, 'utf8');
  const activationBlock = source.slice(
    source.indexOf("router.post('/homologacao-tef28/ativar'"),
    source.indexOf("router.post('/homologacao-tef28/encerrar'")
  );
  assert.doesNotMatch(activationBlock, /\.\.\.\s*\(req\.body/);
  assert.doesNotMatch(activationBlock, /inicializacaoLegitima/);
  assert.doesNotMatch(activationBlock, /permitirInicializacaoExplicita/);
});

test('TEF-37 não possui leitor independente do JSON', () => {
  const goPath = path.join(
    __dirname,
    '../../backend/services/tef/destaxa/destaxaHomologacaoTef37GoEst.js'
  );
  const source = fs.readFileSync(goPath, 'utf8');
  assert.doesNotMatch(
    source,
    /return\s+\{?\s*versao\s*:\s*1\s*,\s*sessao\s*:\s*null/
  );
  assert.doesNotMatch(source, /JSON\.parse\(fs\.readFileSync/);
  assert.match(source, /lerLedgerTef28Central/);
  assert.match(source, /comLockLedgerTef28Central/);
});

test('autorização legítima exige autorização interna e frase', () => {
  const autorizacao = tef28.emitirAutorizacaoInternaInicializacaoLedgerTef28();
  assert.equal(autorizacao.operacao, 'INICIALIZAR_LEDGER_TEF28');
  const incorreta = tef28.inicializarLedgerTef28Legitimo({
    autorizacaoInterna: autorizacao,
    confirmacao_operador: true,
    frase_confirmacao: 'FRASE ERRADA',
    usuarioId: 1,
    usuarioNome: 'auditoria-isolada'
  });
  assert.equal(incorreta.ok, false);
  assert.equal(incorreta.codigo, 'TEF28_INICIALIZACAO_LEDGER_CONFIRMACAO_INVALIDA');
  const semAutorizacao = tef28.inicializarLedgerTef28Legitimo({
    confirmacao_operador: true,
    frase_confirmacao: tef28.FRASE_CONFIRMACAO_ATIVACAO,
    usuarioId: 1,
    usuarioNome: 'auditoria-isolada'
  });
  assert.equal(semAutorizacao.ok, false);
  assert.equal(semAutorizacao.codigo, 'TEF28_INICIALIZACAO_SEM_AUTORIZACAO_INTERNA');
});
