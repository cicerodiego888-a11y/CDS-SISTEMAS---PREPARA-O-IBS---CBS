'use strict';

/**
 * Garante que lease marcado inconclusivo no retorno 99 pode ser liberado
 * após desfecho final da continuidade (cenário 2ª cobrança bloqueada).
 */
const assert = require('assert');
const {
  TerminalAllocator,
  RELEASE_REASONS
} = require('../../backend/services/tef/terminalAllocator');

function liberarComoContinuidade(allocator, {
  leaseId,
  vendaId,
  tefTransacaoId,
  aprovado
}) {
  const lease = allocator.obterLease(leaseId);
  assert.ok(lease);
  assert.strictEqual(lease.liberado, false);
  assert.strictEqual(lease.resultadoFinanceiroInconclusivo, true);

  return allocator.liberarAposReconciliacao(
    leaseId,
    aprovado ? RELEASE_REASONS.SUCESSO_CONFIRMADO : RELEASE_REASONS.FALHA_CONFIRMADA,
    {
      verificada: true,
      runtimeVerificado: true,
      vendaId,
      tefTransacaoId,
      resultado: aprovado ? 'PAYMENT_CONFIRMED_LINKED' : 'CONFIRMED_DENIED'
    }
  );
}

async function main() {
  let falhas = 0;

  function test(nome, fn) {
    try {
      fn();
      console.log(`  OK  ${nome}`);
    } catch (error) {
      falhas += 1;
      console.error(`  FALHOU  ${nome}`);
      console.error(error && error.stack ? error.stack : error);
    }
  }

  test('libera lease inconclusivo após aprovação da continuidade', () => {
    const allocator = new TerminalAllocator({ idFactory: () => 'lease_continuidade_ok' });
    const aq = allocator.adquirir({
      terminalTefId: 'singleton:instalacao',
      provedor: 'destaxa'
    });
    assert.strictEqual(aq.ok, true);
    allocator.marcarInconclusivo(aq.lease.leaseId);

    const out = liberarComoContinuidade(allocator, {
      leaseId: aq.lease.leaseId,
      vendaId: 67,
      tefTransacaoId: 37,
      aprovado: true
    });
    assert.strictEqual(out.ok, true);
    assert.strictEqual(allocator.statusTerminal('singleton:instalacao').ocupado, false);
    assert.strictEqual(allocator.statusRuntime('runtime:destaxa:global').ocupado, false);

    const segunda = allocator.adquirir({
      terminalTefId: 'singleton:instalacao',
      provedor: 'destaxa'
    });
    assert.strictEqual(segunda.ok, true, '2ª cobrança deve adquirir lease após liberação');
  });

  test('sem liberação, 2ª aquisição falha com TERMINAL_OCUPADO', () => {
    const allocator = new TerminalAllocator({ idFactory: () => 'lease_travado' });
    const aq = allocator.adquirir({
      terminalTefId: 'singleton:instalacao',
      provedor: 'destaxa'
    });
    allocator.marcarInconclusivo(aq.lease.leaseId);
    const tentativa = allocator.adquirir({
      terminalTefId: 'singleton:instalacao',
      provedor: 'destaxa'
    });
    assert.strictEqual(tentativa.ok, false);
    assert.ok(String(tentativa.mensagem || '').includes('já ocupado'));
  });

  if (falhas) {
    process.exit(1);
  }
  console.log('tef-lease-liberacao-pos-continuidade: OK');
}

main();
