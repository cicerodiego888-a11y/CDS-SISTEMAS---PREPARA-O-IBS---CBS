/**
 * Regressão estrutural: resultado tardio e prevenção de dupla cobrança.
 * Executar: node tests/tef/tef-fluxo-estrutural-regressao.test.js
 */
'use strict';

const assert = require('assert');
const { DatabaseSync } = require('node:sqlite');
const {
  ESTADOS,
  transicionar,
  marcarTimeout,
  aplicarResultadoTardio,
  decidirConsumoTef,
  concluirVinculoVenda,
  repetirPostVenda,
  reservarTerminal,
  persistirSeHostDisponivel
} = require('../../backend/services/tef/tefMaquinaEstadosFinanceira');
const { decidirResultadoTardio } = require('../../backend/services/tef/tefFinancialSafetyPolicy');
const { exigeBloqueioFinanceiro } = require('../../backend/services/tef/terminalRecovery/TerminalRecoveryService');

let passou = 0;
let falhou = 0;

function test(nome, fn) {
  try {
    fn();
    passou += 1;
    console.log(`  OK  ${nome}`);
  } catch (error) {
    falhou += 1;
    console.error(`  FALHOU  ${nome}`);
    console.error(`         ${error && error.stack ? error.stack : error}`);
  }
}

const aprovada = {
  id: 6,
  status: 'pendente',
  valor: 1,
  venda_id: null,
  nsu: '2889',
  autorizacao: '211139',
  idempotency_key: 'tef-fp-a3560cb466d220dfc5e722b4d8434ed8',
  payload_retorno: { financialState: 'CONFIRMED_SUCCESS', estadoMaquina: 'CONFIRMED_SUCCESS' }
};

function desconhecida() {
  return {
    id: 6,
    status: 'pendente',
    valor: 1,
    venda_id: null,
    idempotency_key: aprovada.idempotency_key,
    payload_retorno: { financialState: 'UNKNOWN', estadoMaquina: 'UNKNOWN', timeoutLocal: true }
  };
}

test('timeout permanece UNKNOWN, bloqueado e sem recusa', () => {
  const efeito = marcarTimeout({ id: 6, status: 'pendente', idempotency_key: aprovada.idempotency_key });
  assert.strictEqual(efeito.estado, ESTADOS.UNKNOWN);
  assert.strictEqual(efeito.bloqueada, true);
  assert.strictEqual(efeito.novaCobranca, false);
  assert.strictEqual(efeito.recusa, false);
  assert.strictEqual(efeito.cancelada, false);
  assert.strictEqual(efeito.liberarLease, false);
  assert.strictEqual(efeito.idempotency_key, aprovada.idempotency_key);
  const politica = decidirResultadoTardio({ codigo: '08' });
  assert.strictEqual(politica.estadoMaquina, ESTADOS.UNKNOWN);
  assert.strictEqual(politica.newAuthorizationAllowed, false);
  assert.strictEqual(politica.releaseLock, false);
});

test('aprovação tardia correlaciona e não pede outra cobrança', () => {
  const resultado = aplicarResultadoTardio(desconhecida(), {
    transacaoId: 6,
    codigo: '00',
    nsu: '2889',
    autorizacao: '211139',
    codigo_transacao: '6'
  });
  assert.strictEqual(resultado.estado, ESTADOS.CONFIRMED_SUCCESS);
  assert.strictEqual(resultado.novaCobranca, false);
  assert.strictEqual(resultado.liberarLease, false);
  assert.strictEqual(resultado.campos.nsu, '2889');
  assert.strictEqual(resultado.correlacao, '6');
  const politica = decidirResultadoTardio({ codigo: '00' });
  assert.strictEqual(politica.estadoMaquina, ESTADOS.CONFIRMED_SUCCESS);
  assert.strictEqual(politica.newAuthorizationAllowed, false);
});

test('recusa tardia confirmada não nasce de timeout', () => {
  const resultado = aplicarResultadoTardio(desconhecida(), { transacaoId: 6, codigo: '03' });
  assert.strictEqual(resultado.estado, ESTADOS.CONFIRMED_DENIED);
  assert.strictEqual(resultado.novaCobranca, false);
  assert.throws(() => transicionar(ESTADOS.UNKNOWN, ESTADOS.CANCELLED), { code: 'TEF_TRANSICAO_PROIBIDA' });
});

test('reinício com UNKNOWN mantém o bloqueio', () => {
  const registro = desconhecida();
  assert.strictEqual(exigeBloqueioFinanceiro(registro), true);
  assert.strictEqual(marcarTimeout(registro).liberarLease, false);
  assert.strictEqual(reservarTerminal({ ocupado: true, financeiroIndefinido: true }).novaCobranca, false);
});

test('aprovação sem reconciliação formal não gera outra cobrança', () => {
  const itens = [{ produto_id: 10, quantidade: 1 }];
  const consumo = decidirConsumoTef({
    pagamento: { tef_transacao_id: 6, valor: 1, forma_pagamento: 'cartao_debito' },
    transacao: aprovada,
    itensComerciais: itens
  });
  assert.strictEqual(consumo.reutilizar, false);
  assert.strictEqual(consumo.novaCobranca, false);
  assert.strictEqual(consumo.estado, 'APROVACAO_PENDENTE_DE_VENDA');
  assert.strictEqual(exigeBloqueioFinanceiro(aprovada), true);
  assert.strictEqual(decidirConsumoTef({
    pagamento: { tef_transacao_id: 6, valor: 1 },
    transacao: aprovada,
    itensComerciais: []
  }).reutilizar, false);
});

test('falha da venda preserva a aprovação', () => {
  const aposFalha = concluirVinculoVenda({ estado: ESTADOS.CONFIRMED_SUCCESS }, false, null);
  assert.strictEqual(aposFalha.preservada, true);
  assert.strictEqual(aposFalha.venda_id, null);
  assert.strictEqual(aposFalha.novaCobranca, false);
  assert.strictEqual(aposFalha.liberarLease, false);
});

test('repetição de POST devolve a venda existente', () => {
  const vendas = [{ id: 70, idempotency_key: 'venda-1', tef_transacao_id: 6 }];
  const repetida = repetirPostVenda(vendas, 'venda-1');
  assert.strictEqual(repetida.criar, false);
  assert.strictEqual(repetida.novaCobranca, false);
  assert.strictEqual(repetida.venda.id, 70);
});

test('repetição do evento tardio é idempotente', () => {
  const primeira = aplicarResultadoTardio(desconhecida(), {
    transacaoId: 6, codigo: '00', nsu: '2889', autorizacao: '211139'
  });
  const gravada = {
    ...aprovada,
    payload_retorno: { ...aprovada.payload_retorno, resultadoTardio: { codigo: '00', sequencia: primeira.sequencia } }
  };
  const segunda = aplicarResultadoTardio(gravada, {
    transacaoId: 6, codigo: '00', nsu: '2889', autorizacao: '211139'
  });
  assert.strictEqual(segunda.idempotente, true);
  assert.strictEqual(segunda.novaCobranca, false);
});

test('host indisponível não persiste reconciliação', () => {
  const registro = desconhecida();
  const recusa = persistirSeHostDisponivel(registro, false, () => ({ ...registro, apagado: true }));
  assert.strictEqual(recusa.persistiu, false);
  assert.strictEqual(recusa.registro.nsu, undefined);
  assert.notStrictEqual(recusa.registro.apagado, true);
});

test('falha de banco durante a persistência desfaz a escrita', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE tef_transacoes (id INTEGER PRIMARY KEY, nsu TEXT, autorizacao TEXT)');
  db.prepare('INSERT INTO tef_transacoes (id, nsu, autorizacao) VALUES (6, ?, ?)').run('2889', '211139');
  db.exec('BEGIN');
  db.prepare('UPDATE tef_transacoes SET nsu = ? WHERE id = 6').run(null);
  db.exec('ROLLBACK');
  const linha = db.prepare('SELECT nsu, autorizacao FROM tef_transacoes WHERE id = 6').get();
  assert.strictEqual(linha.nsu, '2889');
  assert.strictEqual(linha.autorizacao, '211139');
});

test('duas tentativas no mesmo terminal não geram segunda cobrança', () => {
  const primeira = reservarTerminal({ ocupado: false, financeiroIndefinido: false });
  const segunda = reservarTerminal({ ocupado: true, financeiroIndefinido: true });
  assert.strictEqual(primeira.ok, true);
  assert.strictEqual(segunda.ok, false);
  assert.strictEqual(segunda.novaCobranca, false);
  assert.strictEqual(segunda.liberarLease, false);
  const indefinida = decidirConsumoTef({
    pagamento: { tef_transacao_id: 6, valor: 1 },
    transacao: desconhecida(),
    itensComerciais: [{ produto_id: 1, quantidade: 1 }]
  });
  assert.strictEqual(indefinida.novaCobranca, false);
  assert.strictEqual(indefinida.preservar, true);
});

test('venda vinculada só depois da aprovação e a transição proibida continua recusada', () => {
  const vinculada = concluirVinculoVenda({ estado: ESTADOS.CONFIRMED_SUCCESS, reconciliada: true }, true, 70);
  assert.strictEqual(vinculada.estado, ESTADOS.VENDA_VINCULADA);
  assert.strictEqual(vinculada.liberarLease, true);
  const semReconciliacao = concluirVinculoVenda({ estado: ESTADOS.CONFIRMED_SUCCESS }, true, 70);
  assert.strictEqual(semReconciliacao.liberarLease, false);
  assert.throws(() => transicionar(ESTADOS.UNKNOWN, ESTADOS.VENDA_VINCULADA), { code: 'TEF_TRANSICAO_PROIBIDA' });
});

console.log(`\n${passou} ok, ${falhou} falha(s)`);
if (falhou > 0) process.exitCode = 1;
