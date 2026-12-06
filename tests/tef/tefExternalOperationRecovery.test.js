'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  construirRelatorioOperacoesExternas,
  agruparPendenciasOperacoesExternas
} = require('../../backend/services/tef/tefExternalOperationRecovery');
const tefPendenciasService = require('../../backend/services/tef/tefPendenciasService');
const {
  criarTerminalRecoveryService,
  exigeBloqueioFinanceiro,
  formalmenteLiberavel
} = require('../../backend/services/tef/terminalRecovery/TerminalRecoveryService');

function transacao({
  id = 42,
  status = 'aprovado',
  operacao = 'cancelamento',
  state = 'UNKNOWN',
  operationId = 'operation-42',
  iniciadoEm = '2026-12-05T12:00:00.000Z'
} = {}) {
  return {
    id,
    status,
    provedor: 'DESTAXA',
    tipo: 'credito',
    venda_id: 7,
    reversao_executada: status === 'cancelado' ? 1 : 0,
    payload_retorno: {
      tefExternalOperations: {
        [operacao]: { operationId, state, iniciadoEm }
      }
    }
  };
}

function evento({
  id = 1,
  transacao_id = 42,
  tipo = 'CANCELAMENTO_INICIO',
  operationId = 'operation-42',
  state = 'IN_PROGRESS'
} = {}) {
  return {
    id,
    transacao_id,
    tipo,
    payload: JSON.stringify({ operationId, state })
  };
}

test('descobre e bloqueia os estados externos inconclusivos sem duplicar marcadores', () => {
  for (const state of ['IN_PROGRESS', 'UNKNOWN']) {
    const report = construirRelatorioOperacoesExternas(
      [transacao({ state })],
      [
        evento({ state: 'IN_PROGRESS' }),
        evento({ id: 2, tipo: 'CANCELAMENTO_ERRO', state })
      ]
    );

    assert.equal(report.marcadores.length, 1);
    assert.equal(report.pendencias.length, 1);
    assert.equal(report.pendencias[0].estado, state);
    assert.equal(report.pendencias[0].bloqueiaNovasAutorizacoes, true);
  }

  const release = construirRelatorioOperacoesExternas(
    [transacao({
      status: 'aprovado',
      operacao: 'reconciliacaoNativeHost',
      state: 'RELEASE_PERSISTED'
    })],
    [
      evento({
        tipo: 'TEF_RECONCILIACAO_RELEASE_INICIADO',
        state: 'IN_PROGRESS'
      }),
      evento({
        id: 2,
        tipo: 'TEF_RECONCILIACAO_LIBERADA',
        state: 'RELEASE_PERSISTED'
      })
    ]
  );
  assert.equal(release.pendencias[0].estado, 'RELEASE_PERSISTED');

  const duplicated = construirRelatorioOperacoesExternas(
    [transacao({ state: 'UNKNOWN' })],
    [
      evento(),
      evento({ id: 2 }),
      evento({ id: 3, tipo: 'CANCELAMENTO_ERRO', state: 'UNKNOWN' })
    ]
  );
  assert.equal(duplicated.pendencias.length, 1);
});

test('marcador terminal só é aceito com status compatível e histórico correspondente', () => {
  const report = construirRelatorioOperacoesExternas(
    [transacao({ status: 'cancelado', state: 'CONFIRMED' })],
    [
      evento(),
      evento({ id: 2, tipo: 'CANCELAMENTO_RETORNO', state: 'CONFIRMED' })
    ]
  );
  assert.equal(report.marcadores[0].inconclusiva, false);
  assert.equal(report.pendencias.length, 0);

  const inconsistent = construirRelatorioOperacoesExternas(
    [transacao({ status: 'aprovado', state: 'CONFIRMED' })],
    [evento(), evento({ id: 2, tipo: 'CANCELAMENTO_RETORNO', state: 'CONFIRMED' })]
  );
  assert.equal(inconsistent.pendencias.some((item) => item.tipo === 'INCONSISTENTE'), true);

  const committed = construirRelatorioOperacoesExternas(
    [transacao({
      status: 'aprovado',
      operacao: 'reconciliacaoNativeHost',
      state: 'COMMITTED'
    })],
    [
      evento({
        tipo: 'TEF_RECONCILIACAO_RELEASE_INICIADO',
        state: 'IN_PROGRESS'
      }),
      evento({
        id: 2,
        tipo: 'TEF_RECONCILIACAO_LIBERADA',
        state: 'RELEASE_PERSISTED'
      }),
      evento({
        id: 3,
        tipo: 'TEF_RECONCILIACAO_COMMIT_CONFIRMADO',
        state: 'COMMITTED'
      })
    ]
  );
  assert.equal(committed.marcadores[0].inconclusiva, false);
  assert.equal(committed.pendencias.length, 0);
});

test('histórico órfão, ausente ou payload ilegível torna a operação bloqueante', () => {
  const orphan = construirRelatorioOperacoesExternas(
    [transacao()],
    [evento({ operationId: 'missing-operation' })]
  );
  assert.equal(orphan.inconsistencias[0].codigo, 'TEF_EXTERNAL_OPERATION_ORPHAN_EVENT');
  assert.equal(orphan.pendencias.some((item) => item.tipo === 'INCONSISTENTE'), true);

  const missingStart = construirRelatorioOperacoesExternas(
    [transacao()],
    [evento({ tipo: 'CANCELAMENTO_ERRO', state: 'UNKNOWN' })]
  );
  assert.equal(
    missingStart.pendencias.some((item) =>
      item.inconsistencias.includes('TEF_EXTERNAL_OPERATION_START_EVENT_MISSING')),
    true
  );

  const unreadable = construirRelatorioOperacoesExternas(
    [{ ...transacao(), payload_retorno: null, _payloadError: 'TEF_CRYPTO_ERROR' }],
    []
  );
  assert.equal(
    unreadable.pendencias[0].codigo,
    'TEF_EXTERNAL_OPERATION_PAYLOAD_UNREADABLE'
  );
});

test('histórico legado é listado separadamente e bloqueia quando sem desfecho', () => {
  const report = construirRelatorioOperacoesExternas(
    [{ ...transacao(), payload_retorno: {} }],
    [{
      id: 9,
      transacao_id: 42,
      tipo: 'REVERSAO_INICIO',
      payload: '{"legacy":true}'
    }]
  );
  assert.equal(report.legados.length, 1);
  assert.equal(report.legados[0].estado, 'LEGACY_UNVERIFIED');
  assert.equal(report.pendencias[0].tipo, 'LEGADO');
});

test('pendências oficiais expõem operações externas de transações finalizadas', async () => {
  const manager = {
    async garantirRecuperacao() {},
    obterTravaResultadoTardio() { return null; },
    listarTravasPendencias() { return []; }
  };
  const result = await tefPendenciasService.listarPendenciasOperacionais({
    tefManager: manager,
    linhasPendentes: [],
    relatorioOperacoesExternas: {
      marcadores: [],
      legados: [],
      inconsistencias: [],
      pendencias: [{
        tipo: 'MARCADOR',
        transacaoId: '42',
        status: 'aprovado',
        provedor: 'DESTAXA',
        vendaId: 7,
        operacao: 'cancelamento',
        operationId: 'operation-42',
        estado: 'UNKNOWN',
        inconclusiva: true
      }]
    }
  });

  assert.equal(result.quantidade, 1);
  assert.equal(result.bloqueioGlobalAtivo, true);
  assert.equal(result.pendencias[0].status, 'aprovado');
  assert.equal(result.pendencias[0].operacoesExternasInconclusivas[0].operationId, 'operation-42');
});

test('TerminalRecovery mantém hold para marcador inconclusivo mesmo em status final', () => {
  const registro = {
    id: '42',
    status: 'cancelado',
    provedor: 'destaxa',
    venda_id: 7,
    financialState: 'CANCELLED',
    operacoesExternasInconclusivas: [{ operacao: 'cancelamento', estado: 'UNKNOWN' }]
  };
  assert.equal(exigeBloqueioFinanceiro(registro), true);
  assert.equal(formalmenteLiberavel(registro), false);

  let leaseAtual = null;
  const allocator = {
    recuperarAposReinicio() {
      return { liberados: 0, preservados: 0, leasesAnteriores: [] };
    },
    listarLeasesAtivos() { return leaseAtual ? [leaseAtual] : []; },
    statusRuntime() { return { ocupado: false }; },
    adquirir(dados) {
      leaseAtual = {
        leaseId: 'hold-42',
        provedor: dados.provedor,
        meta: dados.meta
      };
      return { ok: true, lease: leaseAtual };
    },
    marcarInconclusivo() {
      leaseAtual.resultadoFinanceiroInconclusivo = true;
      return { ok: true };
    }
  };
  const recovery = criarTerminalRecoveryService({
    getAllocator: () => allocator,
    listarPendencias: () => [],
    monitor: { listarEstados: () => ({}) }
  });
  const result = recovery.recuperarAposReinicio({
    descobertaConfirmada: true,
    pendenciasCompletas: [registro]
  });

  assert.equal(result.ok, true);
  assert.equal(result.holdsAtivos, 1);
  assert.equal(leaseAtual.resultadoFinanceiroInconclusivo, true);
});

test('payload vazio ou ausente nunca vira legado válido', () => {
  for (const payload of [null, '', '{}', '   ']) {
    const report = construirRelatorioOperacoesExternas(
      [transacao({ state: 'UNKNOWN' })],
      [{
        id: 9,
        transacao_id: 42,
        tipo: 'CANCELAMENTO_INICIO',
        payload
      }]
    );
    assert.equal(
      report.inconsistencias.some((item) =>
        item.codigo === 'TEF_EXTERNAL_OPERATION_HISTORY_INVALID'),
      true
    );
  }
});

test('estado terminal contraditório e estado desconhecido bloqueiam', () => {
  const terminalContraditorio = construirRelatorioOperacoesExternas(
    [transacao({ status: 'cancelado', state: 'CONFIRMED' })],
    [
      evento({ tipo: 'CANCELAMENTO_INICIO', state: 'IN_PROGRESS' }),
      evento({ id: 2, tipo: 'CANCELAMENTO_ERRO', state: 'CONFIRMED' })
    ]
  );
  assert.equal(
    terminalContraditorio.pendencias.some((item) =>
      item.codigo === 'TEF_EXTERNAL_OPERATION_TERMINAL_EVENT_MISMATCH'
      || item.inconsistencias?.includes('TEF_EXTERNAL_OPERATION_TERMINAL_EVENT_MISMATCH')),
    true
  );

  const desconhecido = construirRelatorioOperacoesExternas(
    [transacao({ state: 'ORPHAN_STATE' })],
    [
      evento({ tipo: 'CANCELAMENTO_INICIO', state: 'IN_PROGRESS' }),
      evento({ id: 2, tipo: 'CANCELAMENTO_ERRO', state: 'ORPHAN_STATE' })
    ]
  );
  assert.equal(desconhecido.pendencias[0].bloqueiaNovasAutorizacoes, true);
  assert.equal(
    desconhecido.pendencias[0].inconsistencias.includes(
      'TEF_EXTERNAL_OPERATION_STATE_UNKNOWN'
    ),
    true
  );
});

test('agrupamento deduplica mesma operação sem perder operação distinta', () => {
  const agrupado = agruparPendenciasOperacoesExternas([
    { transacaoId: '42', tipo: 'MARCADOR', operationId: 'op-1', estado: 'UNKNOWN' },
    { transacaoId: '42', tipo: 'MARCADOR', operationId: 'op-1', estado: 'UNKNOWN' },
    { transacaoId: '42', tipo: 'MARCADOR', operationId: 'op-2', estado: 'UNKNOWN' }
  ]);
  assert.equal(agrupado.length, 1);
  assert.equal(agrupado[0].operacoes.length, 2);
});

test('TerminalRecovery não limpa leases sem descoberta confirmada', () => {
  let limpezaExecutada = false;
  const allocator = {
    recuperarAposReinicio() {
      limpezaExecutada = true;
      return { liberados: 1, preservados: 0, leasesAnteriores: [] };
    },
    listarLeasesAtivos() { return []; },
    statusRuntime() { return { ocupado: false }; }
  };
  const recovery = criarTerminalRecoveryService({
    getAllocator: () => allocator,
    listarPendencias: () => [],
    monitor: { listarEstados: () => ({}) }
  });
  const result = recovery.recuperarAposReinicio({
    pendenciasCompletas: []
  });
  assert.equal(result.ok, false);
  assert.equal(limpezaExecutada, false);
});

test('descoberta posterior preserva leases ao atualizar um novo hold', () => {
  let limpezaExecutada = false;
  let leaseAtual = null;
  const allocator = {
    recuperarAposReinicio() {
      limpezaExecutada = true;
      return { liberados: 1, preservados: 0, leasesAnteriores: [] };
    },
    listarLeasesAtivos() { return leaseAtual ? [leaseAtual] : []; },
    statusRuntime() { return { ocupado: false }; },
    adquirir(dados) {
      leaseAtual = { leaseId: 'hold-tardio', provedor: dados.provedor, meta: dados.meta };
      return { ok: true, lease: leaseAtual };
    },
    marcarInconclusivo() {
      leaseAtual.resultadoFinanceiroInconclusivo = true;
      return { ok: true };
    }
  };
  const recovery = criarTerminalRecoveryService({
    getAllocator: () => allocator,
    listarPendencias: () => [],
    monitor: { listarEstados: () => ({}) }
  });
  const result = recovery.recuperarAposReinicio({
    descobertaConfirmada: true,
    preservarLeases: true,
    forcar: true,
    pendenciasCompletas: [{
      id: '43',
      status: 'aprovado',
      provedor: 'destaxa',
      venda_id: null,
      operacoesExternasInconclusivas: [{ estado: 'UNKNOWN' }]
    }]
  });
  assert.equal(result.ok, true);
  assert.equal(limpezaExecutada, false);
  assert.equal(leaseAtual.resultadoFinanceiroInconclusivo, true);
});
