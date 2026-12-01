/**
 * Recuperação durável do bloqueio financeiro inconclusivo.
 * Executar: node tests/tef/tef6-recuperacao-lease-inconclusivo.test.js
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
  criarTerminalRecoveryService
} = require('../../backend/services/tef/terminalRecovery');
const {
  criarTerminalAllocator,
  RELEASE_REASONS
} = require('../../backend/services/tef/terminalAllocator');

let passou = 0;
let falhou = 0;

function test(nome, fn) {
  return Promise.resolve()
    .then(() => fn())
    .then(() => {
      passou += 1;
      console.log(`  OK  ${nome}`);
    })
    .catch((error) => {
      falhou += 1;
      console.error(`  FALHOU  ${nome}`);
      console.error(`         ${error && error.stack ? error.stack : error}`);
    });
}

function ambiente() {
  const allocator = criarTerminalAllocator();
  const recovery = criarTerminalRecoveryService({
    getAllocator: () => allocator,
    listarPendencias: () => []
  });
  return { allocator, recovery };
}

const tef6Pendente = {
  transacaoId: '6',
  provedor: 'destaxa',
  status: 'pendente',
  financialState: 'CONFIRMED_SUCCESS',
  vendaId: null
};

async function main() {
  await test('reinício simulado preserva o lease inconclusivo', () => {
    const { allocator, recovery } = ambiente();
    const adquirido = allocator.adquirir({
      terminalTefId: 'singleton:instalacao',
      provedor: 'destaxa',
      pdvId: null
    });
    allocator.marcarInconclusivo(adquirido.lease.leaseId);
    const idOriginal = adquirido.lease.leaseId;

    const resultado = recovery.recuperarAposReinicio({
      forcar: true,
      pendenciasCompletas: [tef6Pendente]
    });

    const lease = allocator.obterLease(idOriginal);
    assert.strictEqual(resultado.leaseOriginalPreservado, true);
    assert.strictEqual(resultado.liberouInconclusivoFinanceiro, false);
    assert.strictEqual(lease.liberado, false);
    assert.strictEqual(lease.resultadoFinanceiroInconclusivo, true);
    assert.notStrictEqual(lease.motivoLiberacao, RELEASE_REASONS.RECUPERACAO_REINICIO);
    assert.strictEqual(allocator.listarLeasesAtivos().length, 1);
    assert.strictEqual(allocator.statusRuntime('runtime:destaxa:global').ocupado, true);
  });

  await test('reinício sem lease entra em bloqueio assistido', () => {
    const { allocator, recovery } = ambiente();
    const resultado = recovery.recuperarAposReinicio({
      forcar: true,
      pendenciasCompletas: [tef6Pendente]
    });
    const ativos = allocator.listarLeasesAtivos();
    assert.strictEqual(resultado.recuperacaoAssistida, true);
    assert.strictEqual(resultado.leaseOriginalPreservado, false);
    assert.strictEqual(ativos.length, 1);
    assert.strictEqual(ativos[0].meta.motivo, 'LEASE_ORIGINAL_NAO_RECONSTRUIDO');
    assert.strictEqual(ativos[0].resultadoFinanceiroInconclusivo, true);
    assert.strictEqual(allocator.statusRuntime('runtime:destaxa:global').ocupado, true);
  });

  await test('nova CRT depois da recuperação é bloqueada', () => {
    const { allocator, recovery } = ambiente();
    recovery.recuperarAposReinicio({
      forcar: true,
      pendenciasCompletas: [tef6Pendente]
    });
    const tentativa = allocator.adquirir({
      terminalTefId: 'singleton:instalacao',
      provedor: 'destaxa',
      operacao: 'CRT'
    });
    assert.strictEqual(tentativa.ok, false);
    assert.strictEqual(allocator.listarLeasesAtivos().length, 1);
  });

  await test('reexecutar o boot não duplica nem libera o bloqueio', () => {
    const { allocator, recovery } = ambiente();
    recovery.recuperarAposReinicio({
      forcar: true,
      pendenciasCompletas: [tef6Pendente]
    });
    const antes = allocator.listarLeasesAtivos().map((lease) => lease.leaseId);
    const segundo = recovery.recuperarAposReinicio({
      forcar: true,
      pendenciasCompletas: [tef6Pendente]
    });
    const depois = allocator.listarLeasesAtivos().map((lease) => lease.leaseId);
    assert.deepStrictEqual(depois, antes);
    assert.strictEqual(segundo.liberouInconclusivoFinanceiro, false);
    assert.strictEqual(allocator.statusRuntime('runtime:destaxa:global').ocupado, true);
  });

  await test('TEF aprovada sem venda permanece protegida', () => {
    const { allocator, recovery } = ambiente();
    const resultado = recovery.recuperarAposReinicio({
      forcar: true,
      pendenciasCompletas: [{
        transacaoId: '6',
        provedor: 'destaxa',
        status: 'aprovado',
        financialState: 'CONFIRMED_SUCCESS',
        vendaId: null
      }]
    });
    assert.strictEqual(resultado.holdsAtivos >= 1, true);
    assert.strictEqual(allocator.statusRuntime('runtime:destaxa:global').ocupado, true);
    const repetido = recovery.recuperarAposReinicio({
      forcar: true,
      pendenciasCompletas: [{
        transacaoId: '6',
        provedor: 'destaxa',
        status: 'aprovado',
        financialState: 'CONFIRMED_SUCCESS',
        vendaId: null
      }]
    });
    assert.strictEqual(repetido.liberouInconclusivoFinanceiro, false);
    assert.strictEqual(allocator.listarLeasesAtivos().length, 1);
  });

  await test('reconciliação vinculada só libera pelo fluxo formal', () => {
    const { allocator, recovery } = ambiente();
    recovery.recuperarAposReinicio({
      forcar: true,
      pendenciasCompletas: [tef6Pendente]
    });
    const reconciliada = {
      transacaoId: '6',
      provedor: 'destaxa',
      status: 'aprovado',
      vendaId: 70,
      reconciliada: true
    };
    const boot = recovery.recuperarAposReinicio({
      forcar: true,
      pendenciasCompletas: [reconciliada]
    });
    assert.strictEqual(boot.liberouInconclusivoFinanceiro, false);
    assert.strictEqual(allocator.statusRuntime('runtime:destaxa:global').ocupado, true);

    const semConfirmacao = recovery.liberarBloqueioFormal({
      transacao: reconciliada,
      confirmacao_explicita: false
    });
    assert.strictEqual(semConfirmacao.liberado, false);
    assert.strictEqual(allocator.statusRuntime('runtime:destaxa:global').ocupado, true);

    const formal = recovery.liberarBloqueioFormal({
      transacao: reconciliada,
      confirmacao_explicita: true
    });
    assert.strictEqual(formal.liberado, true);
    assert.strictEqual(allocator.statusRuntime('runtime:destaxa:global').ocupado, false);
  });

  await test('a recuperação não referencia transação financeira nativa', () => {
    const fonte = fs.readFileSync(
      path.join(__dirname, '../../backend/services/tef/terminalRecovery/TerminalRecoveryService.js'),
      'utf8'
    );
    for (const termo of ['TX_START', 'TX_CONTINUE', 'TX_FINALIZE', 'iniciaTransacaoDestaxa']) {
      assert.strictEqual(fonte.includes(termo), false, termo);
    }
  });

  console.log(`\n${passou} ok, ${falhou} falha(s)`);
  if (falhou > 0) process.exitCode = 1;
}

main();
