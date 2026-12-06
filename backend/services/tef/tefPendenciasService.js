'use strict';

/**
 * TEF-14 — Consulta e reconciliação segura de pendências/órfãs.
 * Nunca aprova automaticamente. Timeout ≠ cancelamento.
 * Bloqueio global de nova autorização permanece enquanto houver pendente (provider/instalação).
 */

const repository = require('./tefRepository');
const { FINANCIAL_STATES } = require('./tefFinancialSafetyPolicy');
const {
  agruparPendenciasOperacoesExternas
} = require('./tefExternalOperationRecovery');

const ESTADOS_OPERACIONAIS = Object.freeze({
  AGUARDANDO_RESULTADO_TARDIO: 'AGUARDANDO_RESULTADO_TARDIO',
  RECONCILIACAO_PENDENTE: 'RECONCILIACAO_PENDENTE',
  PENDENTE_SEM_TRAVA_MEMORIA: 'PENDENTE_SEM_TRAVA_MEMORIA',
  ORFA_SEM_VENDA: 'ORFA_SEM_VENDA',
  TIMEOUT_DESCONHECIDO: 'TIMEOUT_DESCONHECIDO',
  OPERACAO_EXTERNA_INCONCLUSIVA: 'OPERACAO_EXTERNA_INCONCLUSIVA'
});

const ESTADOS_FINANCEIROS_RECONCILIACAO = Object.freeze({
  CONFIRMED_SUCCESS: FINANCIAL_STATES.CONFIRMED_SUCCESS,
  CONFIRMED_DENIED: FINANCIAL_STATES.CONFIRMED_DENIED,
  CANCELLED: FINANCIAL_STATES.CANCELLED || 'CANCELLED',
  /**
   * Não houve cobrança (TEF-21). Fluxo oficial:
   * reconciliarExplicita → reconciliarResultadoTardio → status operacional `nao_realizada`.
   * Distinto de CANCELLED. Path admin 51.27 (só id=1) permanece separado.
   */
  INEXISTENT: FINANCIAL_STATES.INEXISTENT
});

const POLITICA_BLOQUEIO = Object.freeze({
  escopo: 'instalacao_global',
  motivo: 'Uma linha tef_transacoes.status=pendente bloqueia nova autorização (criarTransacaoExclusiva + trava em memória).',
  multiPdv: false,
  nota: 'Não liberar outro pagamento para contornar pendência. Destaxa/instalação CDS é singleton.'
});

function criarErro(codigo, mensagem) {
  const error = new Error(mensagem);
  error.code = codigo;
  return error;
}

function classificarPendencia(row, trava) {
  const tags = [];
  const vendaId = row.venda_id;
  const semVenda = vendaId == null || vendaId === '';
  if (semVenda) tags.push(ESTADOS_OPERACIONAIS.ORFA_SEM_VENDA);

  const payload = row.payload_retorno && typeof row.payload_retorno === 'object'
    ? row.payload_retorno
    : {};
  const resultadoTardio = payload.resultadoTardio || (trava && trava.resultadoTardio) || null;
  const codigo = String(
    (trava && trava.codigo)
    || resultadoTardio?.codigo
    || row.codigo_transacao
    || ''
  ).toUpperCase();

  if (codigo === 'TIMEOUT' || codigo === 'TEF_UNKNOWN' || resultadoTardio) {
    tags.push(ESTADOS_OPERACIONAIS.TIMEOUT_DESCONHECIDO);
  }

  let estadoOperacional = ESTADOS_OPERACIONAIS.PENDENTE_SEM_TRAVA_MEMORIA;
  if (trava?.estado === 'AGUARDANDO_RESULTADO_TARDIO') {
    estadoOperacional = ESTADOS_OPERACIONAIS.AGUARDANDO_RESULTADO_TARDIO;
  } else if (trava?.estado === 'RECONCILIACAO_PENDENTE') {
    estadoOperacional = ESTADOS_OPERACIONAIS.RECONCILIACAO_PENDENTE;
  }

  const podeReconciliarExplicitamente = estadoOperacional === ESTADOS_OPERACIONAIS.RECONCILIACAO_PENDENTE;
  const bloqueiaNovasAutorizacoes = true;

  return {
    id: row.id,
    venda_id: vendaId == null ? null : vendaId,
    tipo: row.tipo || null,
    valor: row.valor != null ? Number(row.valor) : null,
    status: row.status,
    provedor: row.provedor || null,
    idempotency_key: row.idempotency_key || null,
    criado_em: row.criado_em || null,
    atualizado_em: row.atualizado_em || null,
    estadoOperacional,
    tags,
    orfaSemVenda: semVenda,
    podeReconciliarExplicitamente,
    bloqueiaNovasAutorizacoes,
    liberacaoAutomaticaProibida: true,
    timeoutNaoECancelamento: true,
    trava: trava
      ? {
        estado: trava.estado,
        financialState: trava.financialState || null,
        codigo: trava.codigo || null,
        resultadoTardio: trava.resultadoTardio || null
      }
      : null,
    resultadoTardio
  };
}

function listarPendenciasDoBanco(db) {
  return new Promise((resolve, reject) => {
    db.all(
      `SELECT id, venda_id, tipo, valor, status, provedor, idempotency_key,
              codigo_transacao, payload_retorno, criado_em, atualizado_em
       FROM tef_transacoes
       WHERE status = 'pendente'
       ORDER BY id ASC`,
      [],
      (err, rows) => {
        if (err) return reject(err);
        resolve(rows || []);
      }
    );
  });
}

function listarRelatorioOperacoesExternas(opcoes) {
  if (opcoes.relatorioOperacoesExternas) {
    return Promise.resolve(opcoes.relatorioOperacoesExternas);
  }
  const listar = opcoes.listarOperacoesExternas
    || repository.listarOperacoesExternasParaRecuperacao;
  if (typeof listar !== 'function') {
    const error = new Error('Consulta de marcadores externos indisponível');
    error.code = 'TEF_EXTERNAL_OPERATION_RECOVERY_UNAVAILABLE';
    return Promise.reject(error);
  }
  return new Promise((resolve, reject) => {
    listar((error, report) => (error ? reject(error) : resolve(report)));
  });
}

function validarRelatorioOperacoesExternas(report) {
  if (report
    && Array.isArray(report.marcadores)
    && Array.isArray(report.legados)
    && Array.isArray(report.inconsistencias)
    && Array.isArray(report.pendencias)) {
    return report;
  }
  const error = new Error('Relatório de recuperação externa inválido');
  error.code = 'TEF_EXTERNAL_OPERATION_RECOVERY_REPORT_INVALID';
  throw error;
}

function descriptografarPayloadSeNecessario(row, cryptoService) {
  if (!row || row.payload_retorno == null) return row;
  if (typeof row.payload_retorno === 'object') return row;
  if (!cryptoService) {
    const error = new Error('Serviço criptográfico TEF indisponível.');
    error.code = 'TEF_CRYPTO_KEY_UNAVAILABLE';
    throw error;
  }
  return {
    ...row,
    payload_retorno: cryptoService.descriptografarObjeto(row.payload_retorno)
  };
}

/**
 * Lista operacional: banco (fonte da verdade) + trava em memória.
 */
async function listarPendenciasOperacionais(opcoes = {}) {
  const manager = opcoes.tefManager || require('./TefManager');

  if (typeof manager.garantirRecuperacao === 'function') {
    await manager.garantirRecuperacao();
  }

  let rows = [];
  if (typeof opcoes.linhasPendentes === 'function') {
    rows = await opcoes.linhasPendentes();
  } else if (opcoes.linhasPendentes) {
    rows = opcoes.linhasPendentes;
  } else {
    rows = await listarPendenciasDoBanco(opcoes.db || require('../../database'));
  }
  const cryptoService = opcoes.cryptoService
    || (rows.some((row) => typeof row.payload_retorno === 'string')
      ? require('../crypto/cryptoService')
      : null);
  const relatorioOperacoesExternas = validarRelatorioOperacoesExternas(
    await listarRelatorioOperacoesExternas(opcoes)
  );

  const travaAtual = typeof manager.obterTravaResultadoTardio === 'function'
    ? manager.obterTravaResultadoTardio()
    : null;
  const mapaTrava = new Map();
  const travas = typeof manager.listarTravasPendencias === 'function'
    ? manager.listarTravasPendencias()
    : [];
  for (const trava of travas) {
    mapaTrava.set(String(trava.transacaoId), trava);
  }

  const itens = rows.map((rowBruto) => {
    const row = descriptografarPayloadSeNecessario(rowBruto, cryptoService);
    const trava = mapaTrava.get(String(row.id)) || null;
    return classificarPendencia(row, trava);
  });
  const itensPorId = new Map(
    itens.filter((item) => item.id != null).map((item) => [String(item.id), item])
  );
  const pendenciasExternasPorId = agruparPendenciasOperacoesExternas(
    relatorioOperacoesExternas.pendencias
  );
  for (const { transacaoId: id, operacoes } of pendenciasExternasPorId) {
    const existente = itensPorId.get(id);
    if (existente) {
      existente.operacoesExternasInconclusivas = operacoes;
      existente.operacaoExternaInconclusiva = true;
      existente.financialState = 'UNKNOWN';
      existente.terminalTefId = operacoes[0].terminalTefId || existente.terminalTefId || null;
      existente.pdvId = operacoes[0].pdvId || existente.pdvId || null;
      existente.tags.push(ESTADOS_OPERACIONAIS.OPERACAO_EXTERNA_INCONCLUSIVA);
      existente.bloqueiaNovasAutorizacoes = true;
      existente.liberacaoAutomaticaProibida = true;
      continue;
    }
    const primeira = operacoes[0];
    const item = {
      id: id === '__TEF_EXTERNAL_OPERATION_RECOVERY_BLOCK__' ? null : id,
      venda_id: primeira.vendaId == null ? null : primeira.vendaId,
      tipo: primeira.tipoTransacao || primeira.operacao || null,
      valor: null,
      status: primeira.status || 'pendente',
      provedor: primeira.provedor || null,
      idempotency_key: null,
      criado_em: primeira.iniciadoEm || null,
      atualizado_em: primeira.atualizadoEm || null,
      terminalTefId: primeira.terminalTefId || null,
      pdvId: primeira.pdvId || null,
      estadoOperacional: ESTADOS_OPERACIONAIS.OPERACAO_EXTERNA_INCONCLUSIVA,
      tags: [ESTADOS_OPERACIONAIS.OPERACAO_EXTERNA_INCONCLUSIVA],
      orfaSemVenda: primeira.vendaId == null,
      podeReconciliarExplicitamente: false,
      bloqueiaNovasAutorizacoes: true,
      liberacaoAutomaticaProibida: true,
      timeoutNaoECancelamento: true,
      financialState: 'UNKNOWN',
      operacaoExternaInconclusiva: true,
      operacoesExternasInconclusivas: operacoes,
      marcadorLegado: operacoes.some((item) => item.tipo === 'LEGADO'),
      inconsistencias: operacoes.filter((item) => item.tipo === 'INCONSISTENTE')
    };
    itens.push(item);
    itensPorId.set(id, item);
  }

  return {
    sucesso: true,
    quantidade: itens.length,
    bloqueioGlobalAtivo: itens.length > 0
      || (relatorioOperacoesExternas.pendencias || []).some((item) => item.transacaoId == null),
    politicaBloqueio: POLITICA_BLOQUEIO,
    travaResumo: travaAtual
      ? {
        transacaoId: travaAtual.transacaoId,
        estado: travaAtual.estado,
        pendentes: travaAtual.pendentes || []
      }
      : null,
    pendencias: itens,
    marcadoresOperacoesExternas: relatorioOperacoesExternas.marcadores || [],
    marcadoresLegados: relatorioOperacoesExternas.legados || [],
    inconsistenciasOperacoesExternas: relatorioOperacoesExternas.inconsistencias || [],
    regras: {
      nuncaAprovarAutomaticamente: true,
      timeoutNaoECancelamento: true,
      naoAssociarPorValorOuOrdem: true,
      reconciliacaoExigeConfirmacaoExplicita: true,
      estadosFinanceirosPermitidos: Object.keys(ESTADOS_FINANCEIROS_RECONCILIACAO)
    }
  };
}

/**
 * Recusa explícita a qualquer tentativa de liberar operação ainda inconclusiva
 * sem desfecho financeiro confirmado pelo operador.
 */
function tentarLiberarInconclusiva() {
  return {
    sucesso: false,
    liberada: false,
    codigo: 'TEF_LIBERACAO_INCONCLUSIVA_PROIBIDA',
    mensagem: 'Operação financeira inconclusiva não pode ser liberada nem descartada. Use reconciliação explícita após desfecho conhecido.'
  };
}

/**
 * Reconciliação explícita de uma pendência (nunca em lote silencioso).
 */
async function reconciliarExplicita(opcoes = {}) {
  const manager = opcoes.tefManager || tefManager;
  const {
    transacaoId,
    financialState,
    usuario,
    observacao,
    confirmacao_explicita: confirmacaoExplicita
  } = opcoes;

  if (confirmacaoExplicita !== true) {
    throw criarErro(
      'TEF_RECONCILIACAO_SEM_CONFIRMACAO',
      'Reconciliação exige confirmacao_explicita=true'
    );
  }
  if (!ESTADOS_FINANCEIROS_RECONCILIACAO[financialState]
    && !Object.values(ESTADOS_FINANCEIROS_RECONCILIACAO).includes(financialState)) {
    throw criarErro(
      'TEF_RECONCILIACAO_INVALIDA',
      `Estado financeiro inválido: ${financialState}`
    );
  }

  if (typeof manager.reconciliarNativeHost !== 'function') {
    throw criarErro(
      'TEF_RECONCILIACAO_NATIVE_HOST_INDISPONIVEL',
      'Reconciliação exige validação e liberação controlada pelo TefManager'
    );
  }

  const resultado = await manager.reconciliarResultadoTardio(transacaoId, {
    financialState,
    usuario,
    observacao,
    confirmacao_explicita: true,
    adiarPersistencia: true
  });
  if (resultado.jaConcluida === true) {
    return {
      sucesso: true,
      ...resultado,
      travaLiberada: true,
      historicoRegistrado: false
    };
  }

  const liberacao = await manager.reconciliarNativeHost(transacaoId, {
    financialState,
    usuario,
    observacao,
    confirmacao_explicita: true
  }, resultado);

  const repo = opcoes.repository || repository;
  let historicoRegistrado = false;
  if (repo && typeof repo.registrarLog === 'function') {
    repo.registrarLog(
      Number(transacaoId),
      'TEF14_RECONCILIACAO_EXPLICITA',
      `Operador confirmou reconciliação como ${financialState}`,
      {
        financialState,
        usuario: String(usuario || ''),
        observacao: String(observacao || ''),
        travaLiberada: resultado.travaLiberada === true,
        confirmacao_explicita: true
      }
    );
    historicoRegistrado = true;
  }

  return {
    sucesso: true,
    ...resultado,
    ...liberacao,
    travaLiberada: liberacao.travaLiberada === true,
    historicoRegistrado
  };
}

/**
 * Substitui o lote inseguro: não atualiza status por consulta automática.
 */
function rejeitarReconcilicaoEmLoteAutomatica() {
  return {
    sucesso: false,
    codigo: 'TEF_RECONCILIACAO_LOTE_PROIBIDA',
    mensagem: 'Reconciliação em lote automática é proibida (risco de aprovar/descartar inconclusivas). Use POST /api/tef/transacao/:id/reconciliar com confirmacao_explicita.',
    reconciliadas: 0
  };
}

module.exports = {
  ESTADOS_OPERACIONAIS,
  ESTADOS_FINANCEIROS_RECONCILIACAO,
  POLITICA_BLOQUEIO,
  classificarPendencia,
  listarPendenciasOperacionais,
  tentarLiberarInconclusiva,
  reconciliarExplicita,
  rejeitarReconcilicaoEmLoteAutomatica
};
