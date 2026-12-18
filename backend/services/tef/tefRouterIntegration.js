'use strict';

/**
 * MRT-06 — Integração controlada Terminal Router ↔ TefManager.
 *
 * Não reescreve o ciclo financeiro: só monta o pedido de resolve,
 * classifica liberação de lease e carrega mapa PDV→estação (read-only).
 * TEF-13/14/15/17 permanecem no TefManager.
 */

const { obterTerminalRouter } = require('./terminalRouter');
const { RELEASE_REASONS } = require('./terminalAllocator');
const { LOCALIDADE_EXECUCAO } = require('./executionContext');
const tefContrato = require('./tefContrato');
const { FINANCIAL_STATES } = require('./tefFinancialSafetyPolicy');

/**
 * Monta o pedido de resolve para autorização.
 * allocate=true + exigirExecucaoLocal=true: bloqueia REMOTA sem bridge;
 * serializa Destaxa via Allocator.
 */
function montarPedidoAutorizacao(dados = {}, extras = {}) {
  return {
    pdvId: dados.pdv_id ?? dados.pdvId ?? dados.terminal_id ?? dados.terminalId ?? null,
    empresaId: dados.empresa_id ?? dados.empresaId ?? null,
    lojaId: dados.loja_id ?? dados.lojaId ?? null,
    operacao: 'autorizar',
    provedorPreferido: dados.provedor_preferido ?? dados.provedorPreferido ?? null,
    hostHints: {
      hostname: dados.hostname || null,
      mac: dados.mac || null
    },
    mapaPdvEstacao: extras.mapaPdvEstacao || dados.mapaPdvEstacao || null,
    allocate: extras.allocate !== false,
    exigirExecucaoLocal: extras.exigirExecucaoLocal !== false,
    exigirDispositivo: extras.exigirDispositivo,
    exigirEstacaoVinculada: extras.exigirEstacaoVinculada,
    ocupacaoTimeoutMs: extras.ocupacaoTimeoutMs
  };
}

/**
 * Carrega mapa PDV→hostname da tabela terminais (somente leitura; sem migration).
 */
async function carregarMapaPdvEstacao(dependencias = {}) {
  if (Array.isArray(dependencias.mapaPdvEstacao)) {
    return dependencias.mapaPdvEstacao;
  }
  const getAll = dependencias.getAll || defaultGetAll;
  try {
    const rows = await getAll(
      `SELECT id AS pdvId, hostname FROM terminais WHERE ativo = 1 AND hostname IS NOT NULL AND TRIM(hostname) != ''`
    );
    return (rows || []).map((r) => ({
      pdvId: String(r.pdvId),
      hostname: r.hostname || null,
      mac: null
    }));
  } catch (_) {
    return [];
  }
}

function defaultGetAll(sql, params = []) {
  const db = require('../../database');
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => {
      if (err) return reject(err);
      resolve(rows || []);
    });
  });
}

function extrairLeaseId(routeDecision) {
  if (!routeDecision) return null;
  return routeDecision.isolamento?.leaseId
    || routeDecision.executionContext?.meta?.leaseId
    || routeDecision.meta?.lease?.leaseId
    || null;
}

/**
 * Classifica se o resultado financeiro permite liberar o lease de ocupação.
 * Inconclusivo / PENDENTE / UNKNOWN / TIMEOUT com TX → NÃO liberar (marcar inconclusivo),
 * exceto timeout/ciclo fechado Destaxa SEM NSU/autorização (alinha a liberar-forma-tef).
 */
function classificarPosAutorizacao(resultado = {}, contexto = {}) {
  const status = resultado.status || null;
  const financialState = resultado.financialState || null;
  const codigo = String(resultado.codigo || '');
  const temTransacao = contexto.transacaoId != null || resultado.transacao_id != null || resultado.transacaoId != null;
  const semEvidenciaFinanceira = contexto.semEvidenciaFinanceira === true
    || (
      contexto.semEvidenciaFinanceira !== false
      && !String(resultado.nsu || '').trim()
      && !String(resultado.autorizacao || '').trim()
    );
  const cicloFechadoInconclusivo = resultado.inconclusivo === true
    || resultado.reconciliacaoObrigatoria === true
    || (codigo === 'TIMEOUT' && resultado.requerContinuacao !== true);

  const inconclusivo = (
    status === tefContrato.STATUS.PENDENTE
    || financialState === FINANCIAL_STATES.UNKNOWN
    || financialState === FINANCIAL_STATES.PENDING
    || codigo === 'TIMEOUT'
    || codigo === 'TEF_UNKNOWN'
    || resultado.protocolState === 'TIMEOUT'
    || contexto.marcarInconclusivo === true
  );

  const tipo = String(contexto.tipo || resultado.tipo || resultado.operacao || '').toUpperCase();
  const pixSemCaptura = tipo.includes('PIX')
    && semEvidenciaFinanceira
    && resultado.requerContinuacao !== true
    && contexto.forcarInconclusivo !== true;
  if (pixSemCaptura && (
    inconclusivo
    || status === tefContrato.STATUS.NAO_REALIZADA
    || financialState === 'TIMEOUT'
  )) {
    return {
      acao: 'LIBERAR',
      motivo: RELEASE_REASONS.FALHA_CONFIRMADA,
      mensagem: 'PIX sem NSU (QR não lido ou timeout) — libera o canal Destaxa'
    };
  }

  if (inconclusivo && (temTransacao || contexto.forcarInconclusivo === true)) {
    // Destaxa 09/78 / TIMEOUT sem NSU: Destaxa pede nova tentativa — não trava o PDV.
    // Continuidade 99 (requerContinuacao) e forçar inconclusivo mantêm o bloqueio.
    if (
      cicloFechadoInconclusivo
      && semEvidenciaFinanceira
      && resultado.requerContinuacao !== true
      && contexto.forcarInconclusivo !== true
      && contexto.marcarInconclusivo !== true
    ) {
      return {
        acao: 'LIBERAR',
        motivo: RELEASE_REASONS.FALHA_CONFIRMADA,
        mensagem: 'Timeout/inconclusivo sem NSU/autorização — libera ocupação para nova cobrança'
      };
    }
    return {
      acao: 'MARCAR_INCONCLUSIVO',
      motivo: null,
      mensagem: 'Operação financeira inconclusiva — lease de terminal permanece (TEF-14)'
    };
  }

  if (resultado.sucesso === true || status === tefContrato.STATUS.APROVADO) {
    return {
      acao: 'LIBERAR',
      motivo: RELEASE_REASONS.SUCESSO_CONFIRMADO,
      mensagem: 'Resultado financeiro confirmado (sucesso)'
    };
  }

  if (
    status === tefContrato.STATUS.NEGADO
    || status === tefContrato.STATUS.CANCELADO
    || status === tefContrato.STATUS.ERRO
    || resultado.sucesso === false
  ) {
    return {
      acao: 'LIBERAR',
      motivo: RELEASE_REASONS.FALHA_CONFIRMADA,
      mensagem: 'Resultado financeiro confirmado (falha/negado/erro)'
    };
  }

  // Sem TX criada e falha pré-financeira (ex. prepare): libera
  if (!temTransacao) {
    return {
      acao: 'LIBERAR',
      motivo: RELEASE_REASONS.FALHA_CONFIRMADA,
      mensagem: 'Falha antes da execução financeira — libera ocupação'
    };
  }

  return {
    acao: 'MARCAR_INCONCLUSIVO',
    motivo: null,
    mensagem: 'Desfecho não classificado com TX — mantém bloqueio'
  };
}

/**
 * Aplica liberação ou marca inconclusivo no Router/Allocator.
 */
function aplicarPosAutorizacao(leaseId, classificacao, opcoes = {}) {
  if (!leaseId) {
    return { ok: true, ignorado: true, mensagem: 'Sem lease' };
  }
  const router = opcoes.router || obterTerminalRouter();
  if (classificacao.acao === 'MARCAR_INCONCLUSIVO') {
    return {
      ...router.marcarAlocacaoInconclusiva(leaseId),
      acao: 'MARCAR_INCONCLUSIVO'
    };
  }
  if (classificacao.acao === 'LIBERAR') {
    // Timeout sem NSU classificado como LIBERAR: limpa flag inconclusiva se ainda
    // estiver setada (ex.: tentativa anterior) para FALHA_CONFIRMADA poder sair.
    try {
      const { obterTerminalAllocatorExistente } = require('./terminalAllocator');
      const allocator = obterTerminalAllocatorExistente();
      const lease = allocator && typeof allocator.obterLease === 'function'
        ? allocator.obterLease(leaseId)
        : null;
      if (lease && lease.resultadoFinanceiroInconclusivo === true
        && classificacao.motivo === RELEASE_REASONS.FALHA_CONFIRMADA) {
        lease.resultadoFinanceiroInconclusivo = false;
      }
    } catch (_) { /* best-effort */ }
    return {
      ...router.liberarAlocacao(leaseId, classificacao.motivo || RELEASE_REASONS.FALHA_CONFIRMADA),
      acao: 'LIBERAR'
    };
  }
  return { ok: false, mensagem: 'Ação desconhecida', acao: classificacao.acao };
}

/**
 * Resolve rota com alocação para autorização (ponto único MRT-06).
 */
function hostDestaxaOcioso() {
  const { clienteCompartilhadoExistente } = require('./destaxa/DestaxaNativeHostClient');
  const cliente = clienteCompartilhadoExistente();
  if (!cliente || typeof cliente.getEstado !== 'function') return false;
  const emVoo = cliente.getEstado()?.emVoo;
  if (emVoo && emVoo.expirado !== true) return false;
  return true;
}

/**
 * QR PIX não lido deixa o lease global sem prazo. Se a maquineta já não está
 * em chamada e o último TEF é PIX sem NSU, encerra essa tentativa e solta o canal.
 * Cartão inconclusivo (Teste 14) não entra aqui.
 */
async function liberarCanalPixSemCaptura(router) {
  if (!hostDestaxaOcioso()) return false;
  const { obterTerminalAllocatorExistente } = require('./terminalAllocator');
  const allocator = obterTerminalAllocatorExistente();
  if (!allocator) return false;
  const runtime = allocator.statusRuntime('runtime:destaxa:global');
  if (!runtime.ocupado || !runtime.lease) return false;

  const db = require('../../database');
  const ultimo = await new Promise((resolve) => {
    db.get(
      `SELECT id, tipo, status, nsu, autorizacao
       FROM tef_transacoes ORDER BY id DESC LIMIT 1`,
      (err, row) => resolve(err ? null : row)
    );
  });
  if (!ultimo) return false;
  const tipo = String(ultimo.tipo || '').toLowerCase();
  const status = String(ultimo.status || '').toLowerCase();
  if (!tipo.includes('pix')) return false;
  if (String(ultimo.nsu || '').trim() || String(ultimo.autorizacao || '').trim()) return false;
  if (status !== 'pendente' && status !== 'processando') return false;

  const alterou = await new Promise((resolve) => {
    db.run(
      `UPDATE tef_transacoes
       SET status = 'nao_realizada',
           mensagem_resposta = ?,
           atualizado_em = datetime('now','localtime')
       WHERE id = ?
         AND nsu IS NULL
         AND (autorizacao IS NULL OR trim(autorizacao) = '')
         AND lower(COALESCE(status, '')) IN ('pendente', 'processando')`,
      [
        'Tempo esgotado na leitura do QR Code. Transação finalizada sem cobrança.',
        ultimo.id
      ],
      function onRun(err) {
        resolve(!err && this.changes === 1);
      }
    );
  });
  if (!alterou) return false;

  const liberado = allocator.liberar(runtime.lease.leaseId, RELEASE_REASONS.FORCAR_ADMIN, { forcar: true });
  if (!liberado || liberado.ok !== true) {
    try { router.liberarAlocacao(runtime.lease.leaseId, RELEASE_REASONS.FORCAR_ADMIN, { forcar: true }); } catch (_) { /* ignore */ }
  }
  return true;
}

async function resolverRotaAutorizacao(dados, dependencias = {}) {
  const router = dependencias.router || obterTerminalRouter();
  const mapaPdvEstacao = await carregarMapaPdvEstacao(dependencias);
  const pedido = montarPedidoAutorizacao(dados, {
    mapaPdvEstacao,
    allocate: dependencias.allocate !== false,
    exigirExecucaoLocal: dependencias.exigirExecucaoLocal !== false,
    exigirDispositivo: dependencias.exigirDispositivo,
    ocupacaoTimeoutMs: dependencias.ocupacaoTimeoutMs
  });
  let routeDecision = await router.resolve(pedido);
  if (routeDecision.sucesso !== true && routeDecision.codigo === 'RUNTIME_OCUPADO') {
    const liberou = await liberarCanalPixSemCaptura(router);
    if (liberou === true) {
      routeDecision = await router.resolve(pedido);
    }
  }
  const leaseId = routeDecision.sucesso ? extrairLeaseId(routeDecision) : null;

  // Blindagem extra: REMOTA_REQUERIDA sem bridge nunca autoriza (mesmo se resolver não bloqueou)
  const localidade = routeDecision.executionContext?.localidadeExecucao;
  if (
    routeDecision.sucesso
    && localidade === LOCALIDADE_EXECUCAO.REMOTA_REQUERIDA
    && dependencias.exigirExecucaoLocal !== false
  ) {
    if (leaseId) {
      router.liberarAlocacao(leaseId, RELEASE_REASONS.FALHA_CONFIRMADA);
    }
    return {
      sucesso: false,
      routeDecision: {
        ...routeDecision,
        sucesso: false,
        codigo: 'ESTACAO_REMOTA_NAO_SUPORTADA',
        mensagem: 'Topologia REMOTA_REQUERIDA sem bridge entre computadores — autorização bloqueada (MRT-06)'
      },
      leaseId: null,
      pedido
    };
  }

  return {
    sucesso: routeDecision.sucesso === true,
    routeDecision,
    leaseId,
    pedido
  };
}

module.exports = {
  montarPedidoAutorizacao,
  carregarMapaPdvEstacao,
  extrairLeaseId,
  classificarPosAutorizacao,
  aplicarPosAutorizacao,
  resolverRotaAutorizacao,
  RELEASE_REASONS,
  LOCALIDADE_EXECUCAO
};
