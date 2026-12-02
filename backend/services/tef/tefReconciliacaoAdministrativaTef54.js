'use strict';

/**
 * TEF-54 — Encerramento administrativo da TEF-17 (crédito) inconclusiva.
 *
 * Escopo exclusivo: tef_transacoes.id=17 / venda 97 / cartão crédito R$1,00.
 * Não chama DLL / NativeHost / TX_START / EST / SEFAZ.
 * Não liga DESTAXA_REAL_TRANSACTION_ENABLED.
 * Não apaga logs nem sobrescreve evidências originais (apenas UPDATE de status + INSERT de log).
 *
 * Classificação: INEXISTENT → status operacional `nao_realizada`
 * (abortada/encerrada sem autorização financeira; NSU/autorização permanecem null).
 *
 * Distinto de CANCELLED (cancelamento financeiro efetivo na adquirente).
 */

const crypto = require('crypto');
const tefContrato = require('./tefContrato');
const { FINANCIAL_STATES } = require('./tefFinancialSafetyPolicy');

const SPRINT = 'TEF-54';

const OPERACAO_AUTORIZADA_TEF54 = Object.freeze({
  id: 17,
  vendaId: 97,
  valor: 1,
  modalidade: 'cartao_credito',
  provedor: 'destaxa',
  idempotency_key: 'pdv-op-ceb63428-32ef-425f-be89-4edd1210365c',
  slotId: 'TEF27-CREDITO',
  sprint: SPRINT
});

const STATUS_ADMINISTRATIVO = tefContrato.STATUS.NAO_REALIZADA;
const FINANCIAL_STATE_ALVO = FINANCIAL_STATES.INEXISTENT;
const TIPO_LOG = 'RECONCILIACAO_ADMINISTRATIVA_TEF54_INEXISTENTE';

const FRASE_ENCERRAMENTO = 'CONFIRMO ENCERRAMENTO ADMINISTRATIVO TEF54 CREDITO 17';

const EVIDENCIA_DESTAXA_ESPERADA = Object.freeze({
  canal: 'V$PagueClient Destaxa',
  codigoResposta: '78',
  mensagem:
    'Timeout aguardando resposta da aplicação comercial — Transação cancelada pela Aplicação Comercial',
  semSenha: true,
  semNsu: true,
  semAutorizacao: true
});

function criarErro(codigo, mensagem, detalhes = null) {
  const error = new Error(mensagem);
  error.code = codigo;
  if (detalhes) error.detalhes = detalhes;
  return error;
}

function normalizarTexto(v) {
  if (v == null) return '';
  return String(v).trim();
}

function normalizarStatus(v) {
  return normalizarTexto(v).toLowerCase();
}

function valorNumerico(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
}

function ePendenciaOperacionalAtiva(status) {
  return normalizarStatus(status) === tefContrato.STATUS.PENDENTE;
}

function eTerminalAdministrativoInexistente(status) {
  return normalizarStatus(status) === STATUS_ADMINISTRATIVO;
}

function contaComoPendenciaBloqueadora(status) {
  return ePendenciaOperacionalAtiva(status);
}

/**
 * Valida pedido administrativo TEF-54. Não escreve no banco.
 */
function validarPedidoEncerramentoTef54(pedido = {}, linha = null) {
  const idPedido = Number(pedido.transacaoId ?? pedido.id ?? pedido.tef_transacao_id);
  if (idPedido !== OPERACAO_AUTORIZADA_TEF54.id) {
    throw criarErro(
      'TEF54_ID_NAO_AUTORIZADO',
      `Encerramento TEF-54 autorizado somente para id=${OPERACAO_AUTORIZADA_TEF54.id}.`,
      { idInformado: idPedido }
    );
  }

  const frase = normalizarTexto(pedido.confirmacao_encerramento || pedido.frase);
  if (frase !== FRASE_ENCERRAMENTO) {
    throw criarErro(
      'TEF54_FRASE_ENCERRAMENTO_OBRIGATORIA',
      `Informe a frase exata: ${FRASE_ENCERRAMENTO}`
    );
  }

  if (!normalizarTexto(pedido.operador) && !normalizarTexto(pedido.operadorNome)) {
    throw criarErro('TEF54_OPERADOR_AUSENTE', 'Operador responsável é obrigatório.');
  }

  if (!normalizarTexto(pedido.observacao)) {
    throw criarErro('TEF54_OBSERVACAO_AUSENTE', 'Observação obrigatória para encerramento administrativo.');
  }

  if (
    pedido.confirmacao_explicita_operador !== true
    && pedido.confirmacaoExplicitaOperador !== true
    && pedido.confirmacao_explicita !== true
    && pedido.confirmacaoExplicita !== true
  ) {
    throw criarErro(
      'TEF54_CONFIRMACAO_OPERADOR_AUSENTE',
      'Confirmação explícita do operador é obrigatória.'
    );
  }

  if (pedido.evidencia_destaxa_78 !== true && pedido.evidenciaDestaxa78 !== true) {
    throw criarErro(
      'TEF54_EVIDENCIA_78_OBRIGATORIA',
      'evidencia_destaxa_78=true obrigatório (log V$PagueClient resposta 78).'
    );
  }

  if (
    pedido.evidencia_sem_autorizacao_financeira !== true
    && pedido.evidenciaSemAutorizacaoFinanceira !== true
  ) {
    throw criarErro(
      'TEF54_EVIDENCIA_SEM_AUTORIZACAO_OBRIGATORIA',
      'evidencia_sem_autorizacao_financeira=true obrigatório (sem NSU/senha/autorização).'
    );
  }

  if (!normalizarTexto(pedido.referencia_log_destaxa) && !normalizarTexto(pedido.referenciaLogDestaxa)) {
    throw criarErro(
      'TEF54_REF_LOG_DESTAXA_AUSENTE',
      'Referência ao log Destaxa/V$PagueClient é obrigatória.'
    );
  }

  if (linha == null || typeof linha !== 'object') {
    throw criarErro('TEF54_LINHA_AUSENTE', 'Linha atual da TEF-17 é obrigatória para auditoria.');
  }

  if (Number(linha.id) !== OPERACAO_AUTORIZADA_TEF54.id) {
    throw criarErro(
      'TEF54_ID_NAO_AUTORIZADO',
      `Linha id=${linha.id} fora do escopo autorizado.`,
      { idLinha: linha.id }
    );
  }

  const idem = normalizarTexto(linha.idempotency_key);
  if (idem !== OPERACAO_AUTORIZADA_TEF54.idempotency_key) {
    throw criarErro(
      'TEF54_IDEMPOTENCY_DIVERGENTE',
      'idempotency_key diverge da operação autorizada TEF-54.',
      { esperado: OPERACAO_AUTORIZADA_TEF54.idempotency_key, atual: idem || null }
    );
  }

  if (valorNumerico(linha.valor) !== OPERACAO_AUTORIZADA_TEF54.valor) {
    throw criarErro(
      'TEF54_VALOR_DIVERGENTE',
      'Valor diverge da operação autorizada.',
      { esperado: OPERACAO_AUTORIZADA_TEF54.valor, atual: linha.valor }
    );
  }

  const modalidade = normalizarTexto(linha.tipo || linha.modalidade).toLowerCase();
  if (modalidade !== OPERACAO_AUTORIZADA_TEF54.modalidade && modalidade !== 'credito') {
    throw criarErro(
      'TEF54_MODALIDADE_DIVERGENTE',
      'Modalidade diverge da operação autorizada (cartao_credito).',
      { esperado: OPERACAO_AUTORIZADA_TEF54.modalidade, atual: modalidade || null }
    );
  }

  const vendaId = linha.venda_id != null ? Number(linha.venda_id) : null;
  if (vendaId !== OPERACAO_AUTORIZADA_TEF54.vendaId) {
    throw criarErro(
      'TEF54_VENDA_DIVERGENTE',
      `venda_id deve ser ${OPERACAO_AUTORIZADA_TEF54.vendaId}.`,
      { atual: vendaId }
    );
  }

  if (linha.nsu != null && String(linha.nsu).trim() !== '') {
    throw criarErro(
      'TEF54_NSU_PRESENTE',
      'Operação com NSU não pode ser encerrada como INEXISTENT/nao_realizada nesta sprint.'
    );
  }
  if (linha.autorizacao != null && String(linha.autorizacao).trim() !== '') {
    throw criarErro(
      'TEF54_AUTORIZACAO_PRESENTE',
      'Operação com autorização não pode ser encerrada como INEXISTENT nesta sprint.'
    );
  }

  return { ok: true };
}

function montarPayloadAuditoria({ linha, pedido, estadoAnterior, estadoPosterior, reconciliadoEm }) {
  return {
    sprint: SPRINT,
    cenario: 'INEXISTENT',
    financialState: FINANCIAL_STATE_ALVO,
    statusAnterior: estadoAnterior,
    statusPosterior: estadoPosterior,
    motivoAdministrativo:
      'Encerramento administrativo TEF-54: Destaxa V$PagueClient respondeu 78 '
      + '(timeout aguardando aplicação comercial / cancelada pela Aplicação Comercial); '
      + 'sem senha, NSU ou autorização. Classificada como nao_realizada/INEXISTENT.',
    operador: normalizarTexto(pedido.operador || pedido.operadorNome),
    observacao: normalizarTexto(pedido.observacao),
    confirmacaoExplicitaOperador: true,
    evidenciaDestaxa78: true,
    evidenciaSemAutorizacaoFinanceira: true,
    referenciaLogDestaxa: normalizarTexto(
      pedido.referencia_log_destaxa || pedido.referenciaLogDestaxa
    ),
    evidenciaDestaxaEsperada: EVIDENCIA_DESTAXA_ESPERADA,
    identidade: {
      id: OPERACAO_AUTORIZADA_TEF54.id,
      vendaId: OPERACAO_AUTORIZADA_TEF54.vendaId,
      valor: OPERACAO_AUTORIZADA_TEF54.valor,
      modalidade: OPERACAO_AUTORIZADA_TEF54.modalidade,
      provedor: OPERACAO_AUTORIZADA_TEF54.provedor,
      idempotency_key: OPERACAO_AUTORIZADA_TEF54.idempotency_key,
      slotId: OPERACAO_AUTORIZADA_TEF54.slotId
    },
    preservacoes: {
      nsu: null,
      autorizacao: null,
      venda_id: OPERACAO_AUTORIZADA_TEF54.vendaId,
      nsuDevePermanecerNull: true,
      autorizacaoDevePermanecerNull: true,
      vendaPermaneceSemPagamento: true,
      semLancamentoFinanceiro: true,
      semEventoFiscal: true,
      semChamadaDll: true,
      semTxStartNovo: true,
      logsOriginaisPreservados: true
    },
    timestamps: {
      criado_em_original: linha.criado_em || null,
      atualizado_em_anterior: linha.atualizado_em || null,
      reconciliado_em: reconciliadoEm
    },
    naoInventar: {
      nsu: true,
      autorizacao: true,
      comprovante: true,
      pagamentoVenda: true
    }
  };
}

/**
 * Aplica encerramento administrativo INEXISTENT da TEF-17.
 *
 * @param {object} opcoes
 * @param {object} opcoes.linha
 * @param {object} opcoes.pedido
 * @param {function} opcoes.persistir — ({ update, log, auditoria }) => resultado
 */
function encerrarAdministrativamenteTef17Inexistente({
  linha,
  pedido = {},
  persistir,
  agora = null
} = {}) {
  validarPedidoEncerramentoTef54(pedido, linha);

  const reconciliadoEm = agora || new Date().toISOString();
  const estadoAnterior = normalizarStatus(linha.status) || null;

  if (eTerminalAdministrativoInexistente(estadoAnterior)) {
    const auditoria = montarPayloadAuditoria({
      linha,
      pedido,
      estadoAnterior,
      estadoPosterior: STATUS_ADMINISTRATIVO,
      reconciliadoEm
    });
    return {
      ok: true,
      idempotente: true,
      alterado: false,
      transacaoId: OPERACAO_AUTORIZADA_TEF54.id,
      vendaId: OPERACAO_AUTORIZADA_TEF54.vendaId,
      statusAnterior: estadoAnterior,
      statusPosterior: STATUS_ADMINISTRATIVO,
      financialState: FINANCIAL_STATE_ALVO,
      nsu: null,
      autorizacao: null,
      auditoria,
      dll_chamada: false,
      transactionAttempted: false,
      mensagem: 'TEF-17 já encerrada como nao_realizada (idempotente).'
    };
  }

  if (!ePendenciaOperacionalAtiva(estadoAnterior)) {
    throw criarErro(
      'TEF54_ESTADO_INVALIDO',
      `Estado atual "${estadoAnterior}" não é elegível (exige pendente).`,
      { status: estadoAnterior }
    );
  }

  const auditoria = montarPayloadAuditoria({
    linha,
    pedido,
    estadoAnterior,
    estadoPosterior: STATUS_ADMINISTRATIVO,
    reconciliadoEm
  });

  const update = {
    id: OPERACAO_AUTORIZADA_TEF54.id,
    statusEsperado: tefContrato.STATUS.PENDENTE,
    status: STATUS_ADMINISTRATIVO,
    nsu: null,
    autorizacao: null,
    venda_id: OPERACAO_AUTORIZADA_TEF54.vendaId,
    mensagem_resposta:
      'RECONCILIACAO_ADMINISTRATIVA TEF-54 INEXISTENT/nao_realizada — Destaxa 78 '
      + '(cancelada pela Aplicação Comercial / timeout AC); sem NSU/autorização; sem nova TX.',
    codigo_resposta: '78',
    preservaPayloadRetorno: true,
    preservaComprovantes: true,
    reconciliadoEm
  };

  const log = {
    transacaoId: OPERACAO_AUTORIZADA_TEF54.id,
    tipo: TIPO_LOG,
    mensagem:
      'TEF-54: encerramento administrativo INEXISTENT (crédito sem autorização financeira)',
    payload: auditoria
  };

  if (typeof persistir !== 'function') {
    throw criarErro('TEF54_PERSISTIR_AUSENTE', 'Callback persistir é obrigatório.');
  }

  const resultadoPersistencia = persistir({ update, log, auditoria });

  return {
    ok: true,
    idempotente: false,
    alterado: true,
    transacaoId: OPERACAO_AUTORIZADA_TEF54.id,
    vendaId: OPERACAO_AUTORIZADA_TEF54.vendaId,
    statusAnterior: estadoAnterior,
    statusPosterior: STATUS_ADMINISTRATIVO,
    financialState: FINANCIAL_STATE_ALVO,
    nsu: null,
    autorizacao: null,
    auditoria,
    persistencia: resultadoPersistencia || null,
    dll_chamada: false,
    transactionAttempted: false,
    mensagem: 'TEF-17 encerrada administrativamente como nao_realizada/INEXISTENT.'
  };
}

/**
 * Persistência síncrona via DatabaseSync (node:sqlite).
 * Preserva payload_retorno criptografado e não toca venda_pagamentos.
 */
function persistirTef54SqliteSync(db, { update, log }) {
  if (!db || typeof db.prepare !== 'function') {
    throw criarErro('TEF54_DB_INVALIDO', 'Conexão SQLite inválida.');
  }

  const tx = db.prepare('BEGIN IMMEDIATE');
  const commit = db.prepare('COMMIT');
  const rollback = db.prepare('ROLLBACK');

  tx.run();
  try {
    const stmt = db.prepare(`
      UPDATE tef_transacoes
      SET
        status = ?,
        nsu = NULL,
        autorizacao = NULL,
        codigo_resposta = ?,
        mensagem_resposta = ?,
        atualizado_em = datetime('now')
      WHERE id = ?
        AND status = ?
        AND idempotency_key = ?
        AND nsu IS NULL
        AND autorizacao IS NULL
        AND venda_id = ?
    `);
    const info = stmt.run(
      update.status,
      update.codigo_resposta,
      update.mensagem_resposta,
      update.id,
      update.statusEsperado,
      OPERACAO_AUTORIZADA_TEF54.idempotency_key,
      OPERACAO_AUTORIZADA_TEF54.vendaId
    );
    if (info.changes !== 1) {
      throw criarErro(
        'TEF54_UPDATE_CONFLITO',
        'UPDATE não afetou exatamente 1 linha (concorrência ou precondição falhou).',
        { changes: info.changes }
      );
    }

    // Confirma que a venda 97 permanece sem pagamento vinculado
    const venda = db.prepare(`
      SELECT id, status, status_pagamento, tef_transacao_id
      FROM vendas WHERE id = ?
    `).get(OPERACAO_AUTORIZADA_TEF54.vendaId);

    if (!venda) {
      throw criarErro('TEF54_VENDA_AUSENTE', 'Venda 97 não encontrada.');
    }
    if (venda.tef_transacao_id != null && Number(venda.tef_transacao_id) !== 0) {
      throw criarErro(
        'TEF54_VENDA_JA_PAGA',
        'Venda 97 já possui tef_transacao_id — encerramento abortado.',
        { tef_transacao_id: venda.tef_transacao_id }
      );
    }

    let qtdPag = 0;
    try {
      const row = db.prepare(`
        SELECT COUNT(*) AS c FROM venda_pagamentos WHERE venda_id = ?
      `).get(OPERACAO_AUTORIZADA_TEF54.vendaId);
      qtdPag = Number(row && row.c) || 0;
    } catch (_) {
      qtdPag = 0;
    }
    if (qtdPag > 0) {
      throw criarErro(
        'TEF54_VENDA_COM_PAGAMENTO',
        'Venda 97 possui registro em venda_pagamentos — encerramento abortado.',
        { quantidade: qtdPag }
      );
    }

    const hashIntegridade = crypto
      .createHash('sha256')
      .update(JSON.stringify({
        transacao_id: log.transacaoId,
        tipo: log.tipo,
        mensagem: log.mensagem,
        payload: log.payload,
        timestamp: Date.now()
      }))
      .digest('hex');

    db.prepare(`
      INSERT INTO tef_logs (
        transacao_id, tipo, mensagem, payload, hash_integridade, criado_em
      ) VALUES (?, ?, ?, ?, ?, datetime('now'))
    `).run(
      log.transacaoId,
      log.tipo,
      log.mensagem,
      JSON.stringify(log.payload || {}),
      hashIntegridade
    );

    commit.run();
    return {
      changes: info.changes,
      logTipo: log.tipo,
      venda: {
        id: venda.id,
        status: venda.status,
        status_pagamento: venda.status_pagamento,
        tef_transacao_id: venda.tef_transacao_id,
        venda_pagamentos: qtdPag
      }
    };
  } catch (error) {
    try { rollback.run(); } catch (_) { /* ignore */ }
    throw error;
  }
}

function simularExclusividadeAposStatus(statusesExistentes) {
  const bloqueadores = (statusesExistentes || []).filter(contaComoPendenciaBloqueadora);
  return {
    bloqueada: bloqueadores.length > 0,
    pendentesAtivos: bloqueadores.length,
    idsBloqueadores: bloqueadores
  };
}

module.exports = {
  SPRINT,
  OPERACAO_AUTORIZADA_TEF54,
  STATUS_ADMINISTRATIVO,
  FINANCIAL_STATE_ALVO,
  TIPO_LOG,
  FRASE_ENCERRAMENTO,
  EVIDENCIA_DESTAXA_ESPERADA,
  ePendenciaOperacionalAtiva,
  eTerminalAdministrativoInexistente,
  contaComoPendenciaBloqueadora,
  validarPedidoEncerramentoTef54,
  encerrarAdministrativamenteTef17Inexistente,
  persistirTef54SqliteSync,
  simularExclusividadeAposStatus,
  montarPayloadAuditoria
};
