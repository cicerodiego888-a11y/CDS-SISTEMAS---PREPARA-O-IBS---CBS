'use strict';

const tef28 = require('./destaxaHomologacaoTef28Ativacao');
const SLOT_IDS = ['TEF27-DEBITO', 'TEF27-CREDITO', 'TEF27-PIX'];
const DESTAXA_RUNTIME_KEY = 'runtime:destaxa:global';

function classificarRecuperacao({ runtime, slot, evidencia }) {
  if (!runtime || runtime.status !== 'READY'
    || runtime.host?.operacaoEmVoo === true
    || !runtime.allocator || runtime.allocator.status !== 'OBSERVED') {
    return { ok: false, codigo: 'TEF_SLOT_RUNTIME_NOT_VERIFIABLE' };
  }
  if (!slot || slot.status !== 'OBSERVED' || !slot.slot) {
    return { ok: false, codigo: 'TEF_SLOT_NOT_VERIFIABLE' };
  }
  if (!evidencia || evidencia.erro || evidencia.ambigua === true
    || !evidencia.venda || Number(evidencia.venda.id) !== Number(slot.slot.vendaId)) {
    return { ok: false, codigo: 'TEF_SLOT_EVIDENCIA_DIVERGENTE' };
  }

  const estado = String(slot.slot.estado || '');
  const pagamento = slot.slot.fases?.PAGAMENTO;
  const est = slot.slot.fases?.EST || slot.slot.fases?.DEVOLUCAO_PIX;
  const tef = evidencia.tef || null;
  const tefStatus = String(tef?.status || '').toLowerCase();
  if (tef && !String(tef.provedor || '').toLowerCase().includes('destaxa')) {
    return { ok: false, codigo: 'TEF_SLOT_PROVEDOR_DIVERGENTE' };
  }
  const tefCorrelacionado = !tef
    || Number(tef.venda_id) === Number(evidencia.venda.id)
    || Number(evidencia.venda.tef_transacao_id) === Number(tef.id)
    || Number(slot.slot.tefTransacaoId) === Number(tef.id);
  if (!tefCorrelacionado) {
    return { ok: false, codigo: 'TEF_SLOT_CORRELACAO_TEF_VENDA_DIVERGENTE' };
  }
  const semPagamento = evidencia.pagamentos?.total === 0
    && evidencia.recebimentos?.total === 0;
  const txStartExecutado = tef?.payload?.cicloCrt?.txStartExecutado;

  if (tefStatus === 'pendente'
    || tef?.payload?.financialState === 'UNKNOWN'
    || estado === tef28.ESTADOS_SLOT.BLOQUEADO_RECONCILIACAO
      && evidencia.resultadoDesconhecido === true) {
    return { ok: false, codigo: 'TEF_SLOT_RESULTADO_DESCONHECIDO' };
  }

  const reversaoLedgerConfirmada = estado === tef28.ESTADOS_SLOT.CONCLUIDO
    && est?.status === tef28.ESTADOS_PERMIT.CONSUMED
    && String(est.resultado || '').toUpperCase() === 'CONFIRMADO'
    && Number(slot.slot.tefTransacaoId) === Number(tef?.id);
  if ((tefStatus === 'cancelado'
    && Number(tef.reversao_executada) === 1
    && Number(slot.slot.tefTransacaoId) === Number(tef.id)
    && ['PRONTO_REVERSAO', 'REVERSAO_EM_CURSO', 'CONCLUIDO'].includes(estado))
    || reversaoLedgerConfirmada) {
    return {
      ok: true,
      resultado: 'REVERSAL_CONFIRMED',
      evidencia: {
        reversaoConfirmada: true,
        tefTransacaoId: Number(tef.id)
      }
    };
  }

  const pagamentoIssued = pagamento?.status === tef28.ESTADOS_PERMIT.ISSUED;
  const vendaCancelada = Number(evidencia.venda.cancelada) === 1
    || ['cancelada', 'cancelado'].includes(String(evidencia.venda.status || '').toLowerCase())
    || ['cancelada', 'cancelado'].includes(String(evidencia.venda.status_pagamento || '').toLowerCase());
  const preTxSemRegistro = !tef
    && vendaCancelada
    && semPagamento
    && pagamentoIssued
    && estado === tef28.ESTADOS_SLOT.PRONTO_PAGAMENTO;
  const preTxPersistido = Boolean(tef)
    && txStartExecutado === false
    && !['aprovado', 'pendente'].includes(tefStatus)
    && !tef.nsu
    && !tef.autorizacao
    && semPagamento;
  if (preTxSemRegistro || preTxPersistido) {
    return {
      ok: true,
      resultado: 'PRE_TX_FAILED',
      evidencia: {
        txStartExecutado: false,
        semPagamento: true,
        tefTransacaoId: tef ? Number(tef.id) : null
      }
    };
  }

  if (tefStatus === 'negado'
    && tef.payload?.financialState === 'CONFIRMED_DENIED'
    && semPagamento) {
    return {
      ok: true,
      resultado: 'CONFIRMED_DENIED',
      evidencia: {
        financialState: 'CONFIRMED_DENIED',
        semPagamento: true,
        tefTransacaoId: Number(tef.id)
      }
    };
  }

  const vendaConcluida = String(evidencia.venda.status || '').toLowerCase() === 'concluida'
    && String(evidencia.venda.status_pagamento || '').toLowerCase() === 'quitada'
    && Number(evidencia.venda.tef_transacao_id) === Number(tef?.id);
  const pagamentoVinculado = evidencia.pagamentos?.tef > 0
    && evidencia.recebimentos?.tef > 0;
  const reversaoPendente = estado === tef28.ESTADOS_SLOT.PRONTO_REVERSAO
    || estado === tef28.ESTADOS_SLOT.REVERSAO_EM_CURSO
    || est?.status === tef28.ESTADOS_PERMIT.CONSUMED
      && String(est.resultado || '').toUpperCase() !== 'CONFIRMADO';
  if (tefStatus === 'aprovado'
    && tef.payload?.financialState === 'CONFIRMED_SUCCESS'
    && vendaConcluida
    && pagamentoVinculado
    && !reversaoPendente
    && estado === tef28.ESTADOS_SLOT.CONCLUIDO) {
    return {
      ok: true,
      resultado: 'PAYMENT_CONFIRMED_LINKED',
      evidencia: {
        pagamentoVinculado: true,
        tefTransacaoId: Number(tef.id)
      }
    };
  }

  return {
    ok: false,
    codigo: estado === tef28.ESTADOS_SLOT.PRONTO_REVERSAO
      ? 'TEF_SLOT_REVERSAO_PENDENTE'
      : 'TEF_SLOT_SEM_EVIDENCIA_LIBERACAO'
  };
}

function criarDestaxaSlotRecoveryService(deps = {}) {
  const readRuntime = deps.readRuntime || obterRuntimeAtivo;
  const readSlot = deps.readSlot || ((slotId, runtimeAcessivel) =>
    tef28.obterSlotTef28ReadOnly({ slot_id: slotId, runtimeAcessivel }));
  const readEvidence = deps.readEvidence || obterEvidenciaPersistida;
  const finalizeSlot = deps.finalizeSlot || tef28.finalizarSlotTef28Recuperado;
  const releaseLease = deps.releaseLease || liberarLeaseVerificada;
  const registerResult = deps.registerResult || registrarResultadoPersistido;
  const inFlight = new Map();

  async function reconciliarSlot(slotId, correlacaoEsperada = {}) {
    const id = String(slotId || '').trim().toUpperCase();
    if (!SLOT_IDS.includes(id)) {
      return { ok: false, status: 'BLOCKED', codigo: 'TEF_SLOT_INVALIDO' };
    }
    if (inFlight.has(id)) return inFlight.get(id);

    const operation = (async () => {
      const runtime = await readRuntime();
      const runtimeVerificado = runtime?.status === 'READY'
        && runtime.allocator?.status === 'OBSERVED';
      if (!runtimeVerificado) {
        return { ok: true, status: 'NOT_VERIFIABLE', codigo: 'TEF_SLOT_RUNTIME_NOT_VERIFIABLE' };
      }
      let slot = await readSlot(id, runtimeVerificado);
      if (slot?.status !== 'OBSERVED' || !slot.slot?.vendaId) {
        return {
          ok: true,
          status: slot?.status === 'NOT_VERIFIABLE' ? 'NOT_VERIFIABLE' : 'NOOP',
          codigo: slot?.status || 'TEF_SLOT_SEM_VINCULO'
        };
      }
      if (String(slot.slot.slotId || '').toUpperCase() !== id) {
        return { ok: true, status: 'BLOCKED', codigo: 'TEF_SLOT_IDENTIDADE_DIVERGENTE' };
      }

      const evidencia = await readEvidence(slot.slot);
      if ((correlacaoEsperada.vendaId != null
          && Number(slot.slot.vendaId) !== Number(correlacaoEsperada.vendaId))
        || (correlacaoEsperada.tefTransacaoId != null
          && Number(evidencia.tef?.id) !== Number(correlacaoEsperada.tefTransacaoId))) {
        return { ok: true, status: 'BLOCKED', codigo: 'TEF_SLOT_CORRELACAO_DIVERGENTE' };
      }
      for (const outroId of SLOT_IDS) {
        if (outroId === id) continue;
        const outro = await readSlot(outroId, runtimeVerificado);
        const mesmaVenda = slot.slot.vendaId != null
          && Number(outro?.slot?.vendaId) === Number(slot.slot.vendaId);
        const tefIdAtual = evidencia.tef?.id || slot.slot.tefTransacaoId;
        const mesmoTef = tefIdAtual != null
          && Number(outro?.slot?.tefTransacaoId) === Number(tefIdAtual);
        if (outro?.status === 'OBSERVED' && (mesmaVenda || mesmoTef)) {
          return { ok: true, status: 'BLOCKED', codigo: 'TEF_SLOT_IDENTIDADE_DUPLICADA' };
        }
      }
      const resultadoPersistido = registerResult(slot, evidencia);
      if (resultadoPersistido?.ok === false) {
        return { ok: true, status: 'BLOCKED', codigo: resultadoPersistido.codigo };
      }
      if (resultadoPersistido?.alterado === true) {
        slot = await readSlot(id, runtimeVerificado);
      }
      const decisao = classificarRecuperacao({ runtime, slot, evidencia });
      if (!decisao.ok) {
        return { ok: true, status: 'BLOCKED', codigo: decisao.codigo };
      }

      const tefId = decisao.evidencia.tefTransacaoId
        || (evidencia.tef ? Number(evidencia.tef.id) : null);
      const leaseResult = await releaseLease({
        runtime,
        evidencia,
        vendaId: Number(slot.slot.vendaId),
        tefTransacaoId: tefId,
        resultado: decisao.resultado
      });
      if (leaseResult?.ok !== true) {
        return {
          ok: true,
          status: 'BLOCKED',
          codigo: leaseResult?.codigo || 'TEF_SLOT_LEASE_NAO_LIBERADA'
        };
      }

      const resultado = finalizeSlot({
        slot_id: id,
        venda_id: Number(slot.slot.vendaId),
        tef_transacao_id: tefId,
        resultado: decisao.resultado,
        evidencia: {
          ...decisao.evidencia,
          verificada: true,
          runtimeVerificado: true,
          vendaId: Number(slot.slot.vendaId)
        }
      });
      if (resultado?.ok !== true) {
        return {
          ok: true,
          status: 'BLOCKED',
          codigo: resultado?.codigo || 'TEF_SLOT_TRANSICAO_FALHOU',
          leaseLiberada: true
        };
      }

      // Após recusa/pré-TX o permit fica CONSUMED — reemite para a próxima tentativa
      // (senão o PDV fica sem PIX até rearme manual).
      let rearme = null;
      if (decisao.resultado === 'CONFIRMED_DENIED'
        || decisao.resultado === 'PRE_TX_FAILED') {
        try {
          rearme = tef28.prepararSlotParaNovaCobrancaTef28({
            slot_id: id,
            confirmacao_manual_operador: true,
            motivo: `AUTO_REARME_POS_${decisao.resultado}`
          });
        } catch (erroRearme) {
          rearme = {
            ok: false,
            codigo: 'TEF28_AUTO_REARME_EXCECAO',
            mensagem: erroRearme && erroRearme.message
              ? erroRearme.message
              : String(erroRearme)
          };
        }
      }

      return {
        ok: true,
        status: resultado.idempotente ? 'ALREADY_RECOVERED' : 'RECOVERED',
        slotId: id,
        resultado: decisao.resultado,
        leaseLiberada: true,
        transicao: resultado,
        rearme
      };
    })();

    inFlight.set(id, operation);
    try {
      return await operation;
    } finally {
      inFlight.delete(id);
    }
  }

  async function reconciliarTodos() {
    const resultados = [];
    for (const slotId of SLOT_IDS) {
      resultados.push(await reconciliarSlot(slotId));
    }
    return { ok: true, resultados };
  }

  async function reconciliarVenda(vendaId, tefTransacaoId = null) {
    const id = Number(vendaId);
    if (!Number.isSafeInteger(id) || id <= 0) {
      return { ok: false, status: 'BLOCKED', codigo: 'TEF_SLOT_VENDA_INVALIDA' };
    }
    const runtime = await readRuntime();
    const runtimeVerificado = runtime?.status === 'READY'
      && runtime.allocator?.status === 'OBSERVED';
    if (!runtimeVerificado) {
      return { ok: true, status: 'NOT_VERIFIABLE', codigo: 'TEF_SLOT_RUNTIME_NOT_VERIFIABLE' };
    }
    const encontrados = [];
    for (const slotId of SLOT_IDS) {
      const slot = await readSlot(slotId, runtimeVerificado);
      if (Number(slot?.slot?.vendaId) === id) {
        encontrados.push(await reconciliarSlot(slotId, {
          vendaId: id,
          tefTransacaoId
        }));
      }
    }
    return encontrados.length
      ? { ok: true, resultados: encontrados }
      : { ok: true, status: 'NOOP', codigo: 'TEF_SLOT_VENDA_SEM_VINCULO' };
  }

  return { reconciliarSlot, reconciliarTodos, reconciliarVenda };
}

function obterRuntimeAtivo() {
  const { clienteCompartilhadoExistente } = require('./DestaxaNativeHostClient');
  const { obterTerminalAllocatorExistente } = require('../terminalAllocator');
  const cliente = clienteCompartilhadoExistente();
  const allocator = obterTerminalAllocatorExistente();
  const host = cliente?.obterSnapshotReadOnly?.() || null;
  const leases = allocator?.obterSnapshotLeasesReadOnly?.() || null;
  if (host?.status !== 'READY' || host.operacaoEmVoo === true || !leases) {
    return {
      status: 'NOT_VERIFIABLE',
      host,
      allocator: leases ? { status: 'OBSERVED', ...leases } : null
    };
  }
  return {
    status: 'READY',
    host,
    allocator: { status: 'OBSERVED', ...leases }
  };
}

async function obterEvidenciaPersistida(slot) {
  const db = require('../../../database');
  const [venda, rows, pagamentos, recebimentos] = await Promise.all([
    dbGet(db, `SELECT id, status, status_pagamento, cancelada, tef_transacao_id
               FROM vendas WHERE id = ?`, [slot.vendaId]),
    dbAll(db, `SELECT id FROM tef_transacoes
               WHERE venda_id = ? OR id = ?
               ORDER BY id`, [slot.vendaId, slot.tefTransacaoId || -1]),
    dbAll(db, `SELECT tef_transacao_id FROM venda_pagamentos WHERE venda_id = ?`, [slot.vendaId]),
    dbAll(db, `SELECT tef_transacao_id FROM venda_recebimentos WHERE venda_id = ?`, [slot.vendaId])
  ]);
  if (!venda) return { erro: new Error('Venda vinculada ao slot não encontrada.') };
  let candidatas = rows || [];
  if (slot.tefTransacaoId != null) {
    candidatas = candidatas.filter((row) => Number(row.id) === Number(slot.tefTransacaoId));
  }
  if (candidatas.length > 1 || (slot.tefTransacaoId != null && candidatas.length === 0)) {
    return { venda, ambigua: true };
  }

  const tef = candidatas.length === 1
    ? await obterTransacaoComPayload(db, candidatas[0].id)
    : null;
  const pag = pagamentos || [];
  const rec = recebimentos || [];
  return {
    venda,
    tef,
    pagamentos: {
      total: pag.length,
      tef: tef ? pag.filter((row) => Number(row.tef_transacao_id) === Number(tef.id)).length : 0
    },
    recebimentos: {
      total: rec.length,
      tef: tef ? rec.filter((row) => Number(row.tef_transacao_id) === Number(tef.id)).length : 0
    }
  };
}

async function obterTransacaoComPayload(db, id) {
  const row = await dbGet(db, `SELECT id, status, venda_id, provedor, nsu, autorizacao,
                                      reversao_executada, payload_retorno
                               FROM tef_transacoes WHERE id = ?`, [id]);
  if (!row) return null;
  let payload = null;
  if (row.payload_retorno) {
    try {
      payload = require('../../crypto/cryptoService').descriptografarObjeto(row.payload_retorno);
    } catch (decryptError) {
      try { payload = JSON.parse(row.payload_retorno); } catch (_) {
        return { ...row, erroPayload: decryptError };
      }
    }
  }
  return { ...row, payload };
}

function dbGet(db, sql, params) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (error, row) => (error ? reject(error) : resolve(row || null)));
  });
}

function dbAll(db, sql, params) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (error, rows) => (error ? reject(error) : resolve(rows || [])));
  });
}

function liberarLeaseVerificada({ runtime, evidencia, vendaId, tefTransacaoId, resultado }) {
  const leases = runtime?.allocator?.leases;
  if (!Array.isArray(leases)) {
    return { ok: false, codigo: 'TEF_SLOT_LEASE_NOT_VERIFIABLE' };
  }
  const active = leases.filter((lease) => lease.runtimeKey === DESTAXA_RUNTIME_KEY && !lease.liberado);
  const leaseId = evidencia.tef?.payload?.roteamento?.leaseId || null;
  if (!leaseId) {
    return active.length === 0
      ? { ok: true, idempotente: true }
      : { ok: false, codigo: 'TEF_SLOT_LEASE_SEM_CORRELACAO' };
  }
  const lease = active.find((item) => item.leaseId === leaseId);
  if (!lease) {
    return active.length === 0
      ? { ok: true, idempotente: true }
      : { ok: false, codigo: 'TEF_SLOT_LEASE_DIVERGENTE' };
  }

  const { obterTerminalAllocatorExistente, RELEASE_REASONS } = require('../terminalAllocator');
  const allocator = obterTerminalAllocatorExistente();
  if (typeof allocator?.liberarAposReconciliacao !== 'function') {
    return { ok: false, codigo: 'TEF_SLOT_LEASE_RECUPERACAO_INDISPONIVEL' };
  }
  const motivo = ['PAYMENT_CONFIRMED_LINKED', 'REVERSAL_CONFIRMED'].includes(resultado)
    ? RELEASE_REASONS.SUCESSO_CONFIRMADO
    : RELEASE_REASONS.FALHA_CONFIRMADA;
  return allocator.liberarAposReconciliacao(leaseId, motivo, {
    verificada: true,
    runtimeVerificado: true,
    vendaId,
    tefTransacaoId,
    resultado
  });
}

function registrarResultadoPersistido(slot, evidencia) {
  const tef = evidencia?.tef;
  const fase = slot?.slot?.fases?.PAGAMENTO;
  if (!tef || fase?.status !== tef28.ESTADOS_PERMIT.CONSUMED
    || ![tef28.ESTADOS_SLOT.PAGAMENTO_EM_CURSO,
      tef28.ESTADOS_SLOT.BLOQUEADO_RECONCILIACAO].includes(slot.slot.estado)
    || fase.resultado != null) {
    return { ok: true, alterado: false };
  }

  const status = String(tef.status || '').toLowerCase();
  const financialState = tef.payload?.financialState;
  const resultado = status === 'aprovado' && financialState === 'CONFIRMED_SUCCESS'
    ? 'CONFIRMADO'
    : (status === 'negado' && financialState === 'CONFIRMED_DENIED' ? 'RECUSADO' : null);
  if (!resultado) return { ok: true, alterado: false };

  const transicao = tef28.registrarResultadoFaseTef28({
    slot_id: slot.slotId,
    fase: tef28.FASES.PAGAMENTO,
    resultado,
    tef_transacao_id: Number(tef.id),
    mensagem: 'Resultado derivado de transação TEF persistida pelo TefManager.'
  });
  return transicao.ok === true
    ? { ok: true, alterado: true }
    : { ok: false, codigo: transicao.codigo || 'TEF28_RESULTADO_PERSISTIDO_FALHOU' };
}

let singleton;

function obterDestaxaSlotRecoveryService() {
  if (!singleton) singleton = criarDestaxaSlotRecoveryService();
  return singleton;
}

module.exports = {
  SLOT_IDS,
  classificarRecuperacao,
  criarDestaxaSlotRecoveryService,
  obterDestaxaSlotRecoveryService
};
