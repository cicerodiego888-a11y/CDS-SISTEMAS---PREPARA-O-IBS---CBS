'use strict';

/**
 * MRT-07 — Recuperação segura de alocações após reinício/falha.
 *
 * Regras obrigatórias:
 * - NÃO aprovar pagamento
 * - NÃO cancelar pagamento
 * - NÃO repetir autorização
 * - NÃO liberar inconclusivo financeiro (TEF-14)
 * - NÃO presumir cancelamento por timeout
 *
 * Após reinício: limpa leases voláteis e aplica HOLD de recuperação no runtime
 * Destaxa (GLOBAL_SERIALIZE) enquanto houver pendência TEF-14 — até reconciliação
 * explícita existente (fora desta sprint).
 */

const {
  RECOVERY_CODES,
  ACOES_PROIBIDAS,
  MONITOR_STATES
} = require('./contracts');
const { RELEASE_REASONS } = require('../terminalAllocator/contracts');
const { criarTerminalMonitor } = require('./TerminalMonitor');

const HOLD_TERMINAL_PREFIX = 'recuperacao:tef_transacao:';

function vendaInformada(registro) {
  const vendaId = registro?.venda_id != null ? registro.venda_id : registro?.vendaId;
  return vendaId != null && vendaId !== '';
}

/**
 * Fonte durável: linha de tef_transacoes pendente, inconclusiva ou aprovada
 * sem venda. Pendente, UNKNOWN e inconclusivo não são liberação.
 */
function exigeBloqueioFinanceiro(registro = {}) {
  if (registro.operacaoExternaInconclusiva === true
    || (Array.isArray(registro.operacoesExternasInconclusivas)
      && registro.operacoesExternasInconclusivas.length > 0)) {
    return true;
  }
  if (formalmenteLiberavel(registro)) return false;
  const status = String(registro.status || '').toLowerCase();
  const estado = String(registro.estado || '');
  const financial = String(registro.financialState || '');
  if (status === 'negado' || status === 'cancelado' || status === 'nao_realizada') return false;
  if (status === 'pendente'
    || estado === 'RECONCILIACAO_PENDENTE'
    || estado === 'AGUARDANDO_RESULTADO_TARDIO') {
    return true;
  }
  if (financial === 'UNKNOWN' || financial === 'PENDING') return true;
  if (registro.resultadoFinanceiroInconclusivo === true) return true;
  if (!vendaInformada(registro) && (status === 'aprovado' || financial === 'CONFIRMED_SUCCESS')) {
    return true;
  }
  if ((registro.transacaoId != null || registro.id != null) && !status && !financial && !estado) {
    return true;
  }
  return false;
}

function formalmenteLiberavel(registro = {}) {
  if (registro.operacaoExternaInconclusiva === true
    || (Array.isArray(registro.operacoesExternasInconclusivas)
      && registro.operacoesExternasInconclusivas.length > 0)) {
    return false;
  }
  const status = String(registro.status || '').toLowerCase();
  const reconciliada = registro.reconciliada === true
    || registro.reconciliacaoConcluida === true;
  return status === 'aprovado' && vendaInformada(registro) && reconciliada;
}

function mesclarFonteDuravel(travas = [], linhas = []) {
  const porId = new Map();
  for (const trava of travas || []) {
    const id = String(trava.transacaoId || trava.id || '');
    if (!id) continue;
    porId.set(id, { ...trava, transacaoId: id });
  }
  for (const linha of linhas || []) {
    const id = String(linha.transacaoId || linha.id || '');
    if (!id) continue;
    const atual = porId.get(id) || { transacaoId: id };
    porId.set(id, {
      ...atual,
      transacaoId: id,
      provedor: atual.provedor || linha.provedor || null,
      status: linha.status || atual.status || null,
      vendaId: linha.venda_id != null ? linha.venda_id : (linha.vendaId != null ? linha.vendaId : atual.vendaId),
      financialState: atual.financialState || linha.financialState || null,
      estado: atual.estado || linha.estado || null
    });
  }
  return [...porId.values()];
}

class TerminalRecoveryService {
  constructor(opcoes = {}) {
    this._getAllocator = opcoes.getAllocator
      || (() => require('../terminalAllocator').obterTerminalAllocator());
    this._listarPendencias = opcoes.listarPendencias
      || (() => {
        try {
          return require('../TefManager').listarTravasPendencias();
        } catch (_) {
          return [];
        }
      });
    this._monitor = opcoes.monitor || criarTerminalMonitor({
      getAllocator: this._getAllocator,
      listarPendencias: this._listarPendencias,
      getRegistry: opcoes.getRegistry
    });
    this._ultimaRecuperacao = null;
    this._recuperacaoEmCurso = false;
  }

  /**
   * Recuperação idempotente pós-reinício.
   * @returns {object}
   */
  recuperarAposReinicio(opcoes = {}) {
    if (opcoes.descobertaConfirmada !== true) {
      return {
        ok: false,
        codigo: 'RECUPERACAO_DESCOBERTA_NAO_CONFIRMADA',
        mensagem: 'Limpeza de leases proibida sem descoberta confirmada das operações externas.',
        autoAprovacao: false,
        autoCancelamento: false,
        autoRetry: false,
        acoesProibidas: ACOES_PROIBIDAS,
        holdsAtivos: 0
      };
    }
    if (this._recuperacaoEmCurso) {
      return {
        ok: true,
        codigo: RECOVERY_CODES.RECUPERACAO_DUPLICADA,
        mensagem: 'Recuperação já em curso — ignorada (idempotente)',
        autoAprovacao: false,
        autoCancelamento: false,
        autoRetry: false,
        acoesProibidas: ACOES_PROIBIDAS
      };
    }

    // Segunda chamada no mesmo ciclo de vida com mesmos holds → duplicada
    if (
      this._ultimaRecuperacao
      && this._ultimaRecuperacao.holdsAtivos > 0
      && opcoes.forcar !== true
    ) {
      const allocator = this._getAllocator();
      const holdsExistentes = allocator.listarLeasesAtivos()
        .filter((l) => l.meta?.recuperacao === true);
      if (holdsExistentes.length > 0) {
        return {
          ok: true,
          codigo: RECOVERY_CODES.RECUPERACAO_DUPLICADA,
          mensagem: 'Holds de recuperação já aplicados — sem nova ação',
          holdsAtivos: holdsExistentes.length,
          leaseIds: holdsExistentes.map((l) => l.leaseId),
          autoAprovacao: false,
          autoCancelamento: false,
          autoRetry: false,
          acoesProibidas: ACOES_PROIBIDAS,
          monitor: this._monitor.listarEstados({
            pendenciasCompletas: opcoes.pendenciasCompletas
          })
        };
      }
    }

    this._recuperacaoEmCurso = true;
    try {
      const allocator = this._getAllocator();
      const limpeza = opcoes.preservarLeases === true
        ? { liberados: 0, preservados: 0, leasesAnteriores: allocator.listarLeasesAtivos() }
        : allocator.recuperarAposReinicio();
      const pendencias = Array.isArray(opcoes.pendenciasCompletas)
        ? opcoes.pendenciasCompletas
        : (this._listarPendencias() || []);

      const holds = [];
      let recuperacaoAssistida = false;
      let leaseOriginalPreservado = false;
      const protegidas = pendencias.filter((p) => exigeBloqueioFinanceiro(p));
      const destaxaPendentes = protegidas.filter(
        (p) => String(p.provedor || '').toLowerCase() === 'destaxa'
      );

      // Um único bloqueio GLOBAL_SERIALIZE cobre as pendências Destaxa.
      // Lease inconclusivo já residente permanece; não há segunda ocupação.
      if (destaxaPendentes.length > 0) {
        const runtime = allocator.statusRuntime('runtime:destaxa:global');
        const leaseAtual = runtime.ocupado ? runtime.lease : null;
        const bloqueioExistente = leaseAtual
          && (leaseAtual.resultadoFinanceiroInconclusivo === true
            || leaseAtual.meta?.protecaoFinanceira === true
            || leaseAtual.meta?.recuperacao === true);
        if (bloqueioExistente) {
          holds.push(leaseAtual);
          leaseOriginalPreservado = leaseAtual.meta?.recuperacao !== true
            && leaseAtual.meta?.recuperacaoAssistida !== true;
          recuperacaoAssistida = leaseAtual.meta?.recuperacaoAssistida === true;
        } else {
          const ancora = destaxaPendentes[0];
          const terminalHold = ancora.terminalTefId
            || (ancora.payload_retorno?.roteamento?.terminalTefId)
            || `${HOLD_TERMINAL_PREFIX}${ancora.transacaoId || ancora.id}`;
          const aq = allocator.adquirir({
            terminalTefId: String(terminalHold),
            pdvId: ancora.pdvId || null,
            provedor: 'destaxa',
            ocupacaoTimeoutMs: 86400000 * 30,
            meta: {
              recuperacao: true,
              recuperacaoAssistida: true,
              protecaoFinanceira: true,
              motivo: 'LEASE_ORIGINAL_NAO_RECONSTRUIDO',
              transacaoId: String(ancora.transacaoId || ancora.id),
              pendenciasDestaxa: destaxaPendentes.map((p) => String(p.transacaoId || p.id)),
              naoAprovar: true,
              naoCancelar: true,
              naoRepetir: true
            }
          });

          if (aq.ok) {
            allocator.marcarInconclusivo(aq.lease.leaseId);
            holds.push(aq.lease);
            recuperacaoAssistida = true;
          } else {
            holds.push({
              leaseId: null,
              conflito: aq.conflito || null,
              codigo: aq.codigo,
              meta: { recuperacao: true, recuperacaoAssistida: true, aquisicaoParcial: true }
            });
            recuperacaoAssistida = true;
          }
        }
      }

      // Holds por terminal explícito (não-Destaxa) com tip no payload — só ocupação, sem financeiro
      for (const p of protegidas) {
        if (String(p.provedor || '').toLowerCase() === 'destaxa') continue;
        const tip = p.terminalTefId || p.payload_retorno?.roteamento?.terminalTefId;
        if (!tip) continue;
        const st = allocator.statusTerminal(tip);
        if (st.ocupado) continue;
        const aq = allocator.adquirir({
          terminalTefId: String(tip),
          provedor: p.provedor || 'default',
          pdvId: p.pdvId || null,
          ocupacaoTimeoutMs: 86400000 * 30,
          meta: {
            recuperacao: true,
            transacaoId: String(p.transacaoId || p.id),
            naoAprovar: true,
            naoCancelar: true,
            naoRepetir: true
          }
        });
        if (aq.ok) {
          allocator.marcarInconclusivo(aq.lease.leaseId);
          holds.push(aq.lease);
        }
      }

      const monitor = this._monitor.listarEstados({
        pendenciasCompletas: pendencias
      });

      const resultado = {
        ok: true,
        codigo: holds.length
          ? RECOVERY_CODES.HOLDS_APLICADOS
          : (pendencias.length ? RECOVERY_CODES.RECUPERACAO_OK : RECOVERY_CODES.SEM_PENDENCIAS),
        mensagem: holds.length
          ? 'Leases voláteis limpos; holds de recuperação aplicados (financeiro intacto)'
          : (pendencias.length
            ? 'Leases limpos; pendências financeiras permanecem no TEF-14 sem hold de terminal'
            : 'Leases limpos; nenhuma pendência financeira'),
        leasesLimpos: limpeza.liberados || 0,
        leasesPreservados: limpeza.preservados || 0,
        leasesAnteriores: limpeza.leasesAnteriores || [],
        holdsAtivos: holds.filter((h) => h.leaseId).length,
        holds,
        pendenciasFinanceiras: protegidas.length,
        recuperacaoAssistida,
        leaseOriginalPreservado,
        autoAprovacao: false,
        autoCancelamento: false,
        autoRetry: false,
        liberouInconclusivoFinanceiro: false,
        acoesProibidas: ACOES_PROIBIDAS,
        monitor,
        recuperadoEm: new Date().toISOString()
      };

      this._ultimaRecuperacao = resultado;
      return resultado;
    } catch (error) {
      return {
        ok: false,
        codigo: RECOVERY_CODES.RECUPERACAO_ERRO,
        mensagem: error.message,
        autoAprovacao: false,
        autoCancelamento: false,
        autoRetry: false,
        acoesProibidas: ACOES_PROIBIDAS
      };
    } finally {
      this._recuperacaoEmCurso = false;
    }
  }

  /**
   * Remove hold de recuperação APENAS quando a pendência financeira correspondente
   * já não existe (reconciliação TEF-14 concluída externamente).
   * Nunca remove se ainda houver pendência.
   */
  sincronizarHoldsComPendencias(opcoes = {}) {
    const allocator = this._getAllocator();
    const pendencias = Array.isArray(opcoes.pendenciasCompletas)
      ? opcoes.pendenciasCompletas
      : (this._listarPendencias() || []);
    const idsPendentes = new Set(
      pendencias.map((p) => String(p.transacaoId || p.id))
    );

    const removidos = [];
    const mantidos = [];
    for (const lease of allocator.listarLeasesAtivos()) {
      if (lease.meta?.recuperacao !== true && lease.resultadoFinanceiroInconclusivo !== true) continue;
      if (lease.resultadoFinanceiroInconclusivo === true
        || lease.meta?.protecaoFinanceira === true
        || lease.meta?.recuperacao === true) {
        mantidos.push(lease.leaseId);
        continue;
      }
      const txId = lease.meta?.transacaoId != null ? String(lease.meta.transacaoId) : null;
      const lista = Array.isArray(lease.meta?.pendenciasDestaxa)
        ? lease.meta.pendenciasDestaxa.map(String)
        : (txId ? [txId] : []);

      const aindaPendente = lista.some((id) => idsPendentes.has(id))
        || (lista.length === 0 && idsPendentes.size > 0 && lease.provedor === 'destaxa');

      if (aindaPendente) {
        mantidos.push(lease.leaseId);
        continue;
      }

      const lib = allocator.liberar(lease.leaseId, RELEASE_REASONS.RECUPERACAO_REINICIO);
      if (lib.ok) removidos.push(lease.leaseId);
      else mantidos.push(lease.leaseId);
    }

    return {
      ok: true,
      removidos,
      mantidos,
      pendenciasRestantes: idsPendentes.size,
      autoAprovacao: false,
      autoCancelamento: false,
      autoRetry: false
    };
  }

  obterUltimaRecuperacao() {
    return this._ultimaRecuperacao;
  }

  /**
   * Única saída do bloqueio: transação aprovada, reconciliada e vinculada,
   * com confirmação explícita. O boot não chama este método.
   */
  liberarBloqueioFormal(opcoes = {}) {
    if (opcoes.confirmacao_explicita !== true) {
      return {
        ok: false,
        liberado: false,
        codigo: 'LIBERACAO_FORMAL_SEM_CONFIRMACAO',
        mensagem: 'O bloqueio só sai por confirmação explícita do fluxo formal'
      };
    }
    const transacao = opcoes.transacao || {};
    if (!formalmenteLiberavel(transacao)) {
      return {
        ok: false,
        liberado: false,
        codigo: 'LIBERACAO_FORMAL_NAO_AUTORIZADA',
        mensagem: 'A transação ainda não está reconciliada e vinculada à venda'
      };
    }
    const outras = Array.isArray(opcoes.outrasProtegidas) ? opcoes.outrasProtegidas : [];
    if (outras.some((item) => exigeBloqueioFinanceiro(item))) {
      return {
        ok: false,
        liberado: false,
        codigo: 'LIBERACAO_FORMAL_BLOQUEIO_RESTANTE',
        mensagem: 'Ainda há outra transação financeira sem desfecho seguro'
      };
    }
    const allocator = this._getAllocator();
    const id = String(transacao.transacaoId || transacao.id || '');
    const liberados = [];
    for (const lease of allocator.listarLeasesAtivos()) {
      const ids = [
        lease.meta?.transacaoId,
        ...(Array.isArray(lease.meta?.pendenciasDestaxa) ? lease.meta.pendenciasDestaxa : [])
      ].filter((item) => item != null).map(String);
      const bloqueio = lease.resultadoFinanceiroInconclusivo === true
        || lease.meta?.recuperacao === true
        || lease.meta?.protecaoFinanceira === true;
      if (!bloqueio) continue;
      if (ids.some((item) => item !== id)) {
        return {
          ok: false,
          liberado: false,
          codigo: 'LIBERACAO_FORMAL_BLOQUEIO_RESTANTE',
          mensagem: 'O bloqueio ainda cobre outra transação sem desfecho seguro'
        };
      }
      const cobre = ids.length === 0 || ids.includes(id);
      if (!cobre) continue;
      lease.resultadoFinanceiroInconclusivo = false;
      if (lease.meta) lease.meta.protecaoFinanceira = false;
      const lib = allocator.liberar(lease.leaseId, RELEASE_REASONS.SUCESSO_CONFIRMADO);
      if (lib.ok) liberados.push(lease.leaseId);
    }
    return {
      ok: liberados.length > 0,
      liberado: liberados.length > 0,
      codigo: liberados.length ? 'LIBERACAO_FORMAL_CONCLUIDA' : 'LIBERACAO_FORMAL_SEM_LEASE',
      liberados,
      autoRetry: false
    };
  }

  monitorar(opcoes = {}) {
    return this._monitor.listarEstados(opcoes);
  }
}

function criarTerminalRecoveryService(opcoes = {}) {
  return new TerminalRecoveryService(opcoes);
}

let compartilhado = null;
function obterTerminalRecoveryService() {
  if (!compartilhado) compartilhado = criarTerminalRecoveryService();
  return compartilhado;
}

function resetTerminalRecoveryServiceParaTestes() {
  compartilhado = null;
}

module.exports = {
  TerminalRecoveryService,
  criarTerminalRecoveryService,
  obterTerminalRecoveryService,
  resetTerminalRecoveryServiceParaTestes,
  HOLD_TERMINAL_PREFIX,
  MONITOR_STATES,
  exigeBloqueioFinanceiro,
  formalmenteLiberavel,
  mesclarFonteDuravel
};
