'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const testRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tef-slot-recovery-'));
const previousObservabilityPath = process.env.DESTAXA_OBSERVABILITY_LOG_PATH;
process.env.DESTAXA_OBSERVABILITY_LOG_PATH = path.join(testRoot, 'observability.ndjson');
const {
  classificarRecuperacao,
  criarDestaxaSlotRecoveryService
} = require('../../backend/services/tef/destaxa/destaxaSlotRecoveryService');
const tef28 = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
const {
  TerminalAllocator,
  RELEASE_REASONS
} = require('../../backend/services/tef/terminalAllocator');

const runtimeReady = {
  status: 'READY',
  host: { status: 'READY', operacaoEmVoo: false },
  allocator: { status: 'OBSERVED', leases: [] }
};

function slot({
  slotId = 'TEF27-DEBITO',
  estado = tef28.ESTADOS_SLOT.PRONTO_PAGAMENTO,
  vendaId = 501,
  tefTransacaoId = null,
  pagamentoStatus = tef28.ESTADOS_PERMIT.ISSUED,
  pagamentoResultado = null,
  estStatus = tef28.ESTADOS_PERMIT.ISSUED,
  estResultado = null
} = {}) {
  return {
    status: 'OBSERVED',
    slotId,
    slot: {
      slotId,
      estado,
      vendaId,
      tefTransacaoId,
      fases: {
        PAGAMENTO: { status: pagamentoStatus, resultado: pagamentoResultado },
        EST: { status: estStatus, resultado: estResultado }
      }
    }
  };
}

function evidencia({
  vendaStatus = 'cancelada',
  vendaPagamento = 'cancelada',
  vendaTefId = null,
  tef = null,
  pagamentos = { total: 0, tef: 0 },
  recebimentos = { total: 0, tef: 0 }
} = {}) {
  return {
    venda: {
      id: 501,
      status: vendaStatus,
      status_pagamento: vendaPagamento,
      cancelada: vendaStatus === 'cancelada' ? 1 : 0,
      tef_transacao_id: vendaTefId
    },
    tef: tef ? { venda_id: 501, ...tef } : null,
    pagamentos,
    recebimentos
  };
}

function criarService({ currentSlot, currentEvidence, runtime = runtimeReady, finalize } = {}) {
  let finalizou = false;
  const chamadas = { lease: 0, finalize: 0 };
  const service = criarDestaxaSlotRecoveryService({
    readRuntime: async () => runtime,
    readSlot: async (slotId) => (
      String(slotId).toUpperCase() === String(currentSlot?.slotId || currentSlot?.slot?.slotId).toUpperCase()
        ? currentSlot
        : { status: 'NOT_FOUND', slotId, slot: null }
    ),
    readEvidence: async () => currentEvidence,
    registerResult: () => ({ ok: true, alterado: false }),
    releaseLease: async () => {
      chamadas.lease += 1;
      return { ok: true };
    },
    finalizeSlot: (pedido) => {
      chamadas.finalize += 1;
      if (finalize) return finalize(pedido, () => { finalizou = true; }, () => finalizou);
      if (finalizou) return { ok: true, idempotente: true };
      finalizou = true;
      return { ok: true, idempotente: false };
    }
  });
  return { service, chamadas };
}

async function main() {
  const falhas = [];
  let ok = 0;
  async function test(nome, fn) {
    try {
      await fn();
      ok += 1;
      console.log(`  OK  ${nome}`);
    } catch (error) {
      falhas.push({ nome, error });
      console.error(`  FAIL  ${nome}`);
      console.error(`        ${error.stack || error}`);
    }
  }

  await test('PIX, débito e crédito pré-TX cancelados liberam somente o slot alvo', async () => {
    for (const slotId of ['TEF27-PIX', 'TEF27-DEBITO', 'TEF27-CREDITO']) {
      const currentSlot = slot({ slotId });
      const { service, chamadas } = criarService({
        currentSlot,
        currentEvidence: evidencia()
      });
      const resultado = await service.reconciliarSlot(slotId);
      assert.strictEqual(resultado.status, 'RECOVERED');
      assert.strictEqual(chamadas.finalize, 1);
      assert.strictEqual(chamadas.lease, 1);
    }
  });

  await test('falha pré-TX persistida exige txStart=false e ausência de pagamento', async () => {
    const currentSlot = slot({
      estado: tef28.ESTADOS_SLOT.PAGAMENTO_EM_CURSO,
      pagamentoStatus: tef28.ESTADOS_PERMIT.CONSUMED
    });
    const result = classificarRecuperacao({
      runtime: runtimeReady,
      slot: currentSlot,
      evidencia: evidencia({
        tef: {
          id: 9001,
          provedor: 'DESTAXA',
          status: 'erro',
          nsu: null,
          autorizacao: null,
          payload: { cicloCrt: { txStartExecutado: false } }
        }
      })
    });
    assert.strictEqual(result.resultado, 'PRE_TX_FAILED');
  });

  await test('negação confirmada sem pagamento libera pelo fluxo central', async () => {
    const { service, chamadas } = criarService({
      currentSlot: slot({
        estado: tef28.ESTADOS_SLOT.RECUSADO,
        pagamentoStatus: tef28.ESTADOS_PERMIT.CONSUMED,
        pagamentoResultado: 'RECUSADO'
      }),
      currentEvidence: evidencia({
        vendaStatus: 'aguardando_pagamento',
        vendaPagamento: 'aguardando_pagamento',
        tef: {
          id: 9002,
          provedor: 'DESTAXA',
          status: 'negado',
          payload: { financialState: 'CONFIRMED_DENIED' }
        }
      })
    });
    const resultado = await service.reconciliarSlot('TEF27-DEBITO');
    assert.strictEqual(resultado.resultado, 'CONFIRMED_DENIED');
    assert.strictEqual(chamadas.finalize, 1);
  });

  await test('pagamento confirmado e concluído só libera sem reversão pendente', async () => {
    const { service } = criarService({
      currentSlot: slot({
        estado: tef28.ESTADOS_SLOT.CONCLUIDO,
        vendaId: 501,
        tefTransacaoId: 9003,
        pagamentoStatus: tef28.ESTADOS_PERMIT.CONSUMED,
        pagamentoResultado: 'CONFIRMADO'
      }),
      currentEvidence: evidencia({
        vendaStatus: 'concluida',
        vendaPagamento: 'quitada',
        vendaTefId: 9003,
        tef: {
          id: 9003,
          provedor: 'DESTAXA',
          status: 'aprovado',
          payload: { financialState: 'CONFIRMED_SUCCESS' }
        },
        pagamentos: { total: 1, tef: 1 },
        recebimentos: { total: 1, tef: 1 }
      })
    });
    const resultado = await service.reconciliarSlot('TEF27-DEBITO');
    assert.strictEqual(resultado.resultado, 'PAYMENT_CONFIRMED_LINKED');
  });

  await test('PRONTO_REVERSAO continua bloqueado', async () => {
    const currentSlot = slot({
      estado: tef28.ESTADOS_SLOT.PRONTO_REVERSAO,
      tefTransacaoId: 9004,
      pagamentoStatus: tef28.ESTADOS_PERMIT.CONSUMED,
      pagamentoResultado: 'CONFIRMADO'
    });
    const result = classificarRecuperacao({
      runtime: runtimeReady,
      slot: currentSlot,
      evidencia: evidencia({
        vendaStatus: 'concluida',
        vendaPagamento: 'quitada',
        vendaTefId: 9004,
        tef: {
          id: 9004,
          provedor: 'DESTAXA',
          status: 'aprovado',
          payload: { financialState: 'CONFIRMED_SUCCESS' }
        },
        pagamentos: { total: 1, tef: 1 },
        recebimentos: { total: 1, tef: 1 }
      })
    });
    assert.strictEqual(result.codigo, 'TEF_SLOT_REVERSAO_PENDENTE');
  });

  await test('resultado desconhecido após TX mantém bloqueio', async () => {
    const currentSlot = slot({
      estado: tef28.ESTADOS_SLOT.BLOQUEADO_RECONCILIACAO,
      pagamentoStatus: tef28.ESTADOS_PERMIT.CONSUMED
    });
    const result = classificarRecuperacao({
      runtime: runtimeReady,
      slot: currentSlot,
      evidencia: evidencia({
        tef: {
          id: 9005,
          provedor: 'DESTAXA',
          status: 'pendente',
          payload: { financialState: 'UNKNOWN', cicloCrt: { txStartExecutado: true } }
        }
      })
    });
    assert.strictEqual(result.codigo, 'TEF_SLOT_RESULTADO_DESCONHECIDO');
  });

  await test('TEF_UNKNOWN_NO_RETRY nunca é convertido em falha pré-TX', async () => {
    const currentSlot = slot({
      estado: tef28.ESTADOS_SLOT.BLOQUEADO_RECONCILIACAO,
      pagamentoStatus: tef28.ESTADOS_PERMIT.CONSUMED
    });
    const result = classificarRecuperacao({
      runtime: runtimeReady,
      slot: currentSlot,
      evidencia: evidencia({
        tef: {
          id: 9010,
          provedor: 'DESTAXA',
          status: 'erro',
          payload: {
            financialState: 'UNKNOWN',
            retryReason: 'TEF_UNKNOWN_NO_RETRY',
            cicloCrt: { txStartExecutado: false }
          }
        }
      })
    });
    assert.strictEqual(result.codigo, 'TEF_SLOT_RESULTADO_DESCONHECIDO');
  });

  await test('runtime ou lease não verificável não altera slot nem libera lease', async () => {
    const { service, chamadas } = criarService({
      currentSlot: slot(),
      currentEvidence: evidencia(),
      runtime: { status: 'NOT_VERIFIABLE', allocator: null }
    });
    const resultado = await service.reconciliarSlot('TEF27-DEBITO');
    assert.strictEqual(resultado.status, 'NOT_VERIFIABLE');
    assert.strictEqual(chamadas.finalize, 0);
    assert.strictEqual(chamadas.lease, 0);
  });

  await test('reexecução é idempotente e não toca slots de outras vendas', async () => {
    const currentSlot = slot();
    const slotsFinalizados = [];
    const { service, chamadas } = criarService({
      currentSlot,
      currentEvidence: evidencia(),
      finalize: (pedido, marcarFinalizado, jaFinalizado) => {
        slotsFinalizados.push(pedido.slot_id);
        if (jaFinalizado()) return { ok: true, idempotente: true };
        marcarFinalizado();
        return { ok: true, idempotente: false };
      }
    });
    const primeira = await service.reconciliarSlot('TEF27-DEBITO');
    const segunda = await service.reconciliarSlot('TEF27-DEBITO');
    assert.strictEqual(primeira.status, 'RECOVERED');
    assert.strictEqual(segunda.status, 'ALREADY_RECOVERED');
    assert.strictEqual(chamadas.finalize, 2);
    assert.strictEqual(chamadas.lease, 2);
    assert.deepStrictEqual(slotsFinalizados, ['TEF27-DEBITO', 'TEF27-DEBITO']);
    assert.strictEqual(currentSlot.slot.slotId, 'TEF27-DEBITO');
  });

  await test('venda cancelada com aprovação financeira não libera slot', async () => {
    const { service, chamadas } = criarService({
      currentSlot: slot({
        estado: tef28.ESTADOS_SLOT.PRONTO_REVERSAO,
        tefTransacaoId: 9006,
        pagamentoStatus: tef28.ESTADOS_PERMIT.CONSUMED,
        pagamentoResultado: 'CONFIRMADO'
      }),
      currentEvidence: evidencia({
        vendaStatus: 'cancelada',
        vendaPagamento: 'cancelada',
        vendaTefId: 9006,
        tef: {
          id: 9006,
          provedor: 'DESTAXA',
          status: 'aprovado',
          payload: { financialState: 'CONFIRMED_SUCCESS' }
        },
        pagamentos: { total: 1, tef: 1 },
        recebimentos: { total: 1, tef: 1 }
      })
    });
    const resultado = await service.reconciliarSlot('TEF27-DEBITO');
    assert.strictEqual(resultado.status, 'BLOCKED');
    assert.strictEqual(chamadas.finalize, 0);
    assert.strictEqual(chamadas.lease, 0);
  });

  await test('allocator só resolve lease inconclusiva com evidência correlacionada', async () => {
    const allocator = new TerminalAllocator({ idFactory: () => 'lease-tef-test' });
    const acquired = allocator.adquirir({
      terminalTefId: 'terminal-tef-test',
      provedor: 'destaxa',
      ocupacaoTimeoutMs: 60000
    });
    assert.strictEqual(acquired.ok, true);
    allocator.marcarInconclusivo(acquired.lease.leaseId);
    const semProva = allocator.liberarAposReconciliacao(
      acquired.lease.leaseId,
      RELEASE_REASONS.FALHA_CONFIRMADA,
      {}
    );
    assert.strictEqual(semProva.ok, false);
    assert.strictEqual(allocator.obterLease(acquired.lease.leaseId).liberado, false);

    const liberada = allocator.liberarAposReconciliacao(
      acquired.lease.leaseId,
      RELEASE_REASONS.FALHA_CONFIRMADA,
      {
        verificada: true,
        runtimeVerificado: true,
        vendaId: 501,
        tefTransacaoId: 9007,
        resultado: 'PRE_TX_FAILED'
      }
    );
    assert.strictEqual(liberada.ok, true);
    assert.strictEqual(allocator.obterLease(acquired.lease.leaseId).liberado, true);
  });

  await test('transição persistente é atômica, idempotente e usa ledger/log temporários', async () => {
    const ledgerPath = path.join(testRoot, 'ledger.json');
    const gateAnterior = process.env.DESTAXA_REAL_TRANSACTION_ENABLED;
    process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';
    tef28.configurarCaminhoLedgerParaTeste(ledgerPath);
    try {
      const ativacao = tef28.ativarSessaoTef28({
        confirmacao_operador: true,
        frase_confirmacao: tef28.FRASE_CONFIRMACAO_ATIVACAO
      });
      assert.strictEqual(ativacao.ok, true, ativacao.codigo || ativacao.mensagem);

      const ledger = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
      const alvo = ledger.sessao.slots['TEF27-PIX'];
      alvo.vendaId = 501;
      alvo.estado = tef28.ESTADOS_SLOT.PRONTO_PAGAMENTO;
      const debitoAntes = JSON.stringify(ledger.sessao.slots['TEF27-DEBITO']);
      fs.writeFileSync(ledgerPath, JSON.stringify(ledger, null, 2), 'utf8');

      const pedido = {
        slot_id: 'TEF27-PIX',
        venda_id: 501,
        resultado: 'PRE_TX_FAILED',
        evidencia: {
          verificada: true,
          runtimeVerificado: true,
          vendaId: 501,
          tefTransacaoId: null,
          txStartExecutado: false,
          semPagamento: true
        }
      };
      const primeira = tef28.finalizarSlotTef28Recuperado(pedido);
      const segunda = tef28.finalizarSlotTef28Recuperado(pedido);
      const atualizado = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));

      assert.strictEqual(primeira.ok, true);
      assert.strictEqual(segunda.idempotente, true);
      assert.strictEqual(atualizado.sessao.slots['TEF27-PIX'].estado, tef28.ESTADOS_SLOT.AGUARDANDO_VINCULO);
      assert.strictEqual(atualizado.sessao.slots['TEF27-PIX'].vendaId, null);
      assert.strictEqual(
        atualizado.sessao.slots['TEF27-PIX'].fases.PAGAMENTO.status,
        tef28.ESTADOS_PERMIT.BLOQUEADO
      );
      assert.strictEqual(
        atualizado.sessao.slots['TEF27-PIX'].fases.DEVOLUCAO_PIX.status,
        tef28.ESTADOS_PERMIT.BLOQUEADO
      );
      assert.strictEqual(JSON.stringify(atualizado.sessao.slots['TEF27-DEBITO']), debitoAntes);
      assert.strictEqual(path.dirname(process.env.DESTAXA_OBSERVABILITY_LOG_PATH), testRoot);
    } finally {
      tef28.limparCaminhoLedgerDeTeste();
      if (gateAnterior === undefined) delete process.env.DESTAXA_REAL_TRANSACTION_ENABLED;
      else process.env.DESTAXA_REAL_TRANSACTION_ENABLED = gateAnterior;
    }
  });

  if (falhas.length) {
    console.error(`\n${falhas.length} falha(s), ${ok} teste(s) aprovado(s).`);
    process.exitCode = 1;
  } else {
    console.log(`\n${ok} testes aprovados.`);
  }
}

main().catch((error) => {
  console.error(error.stack || error);
  process.exitCode = 1;
}).finally(() => {
  tef28.limparCaminhoLedgerDeTeste();
  if (previousObservabilityPath === undefined) delete process.env.DESTAXA_OBSERVABILITY_LOG_PATH;
  else process.env.DESTAXA_OBSERVABILITY_LOG_PATH = previousObservabilityPath;
  fs.rmSync(testRoot, { recursive: true, force: true });
});
