'use strict';

/**
 * DESTAXA-TESTES-04 — Reconciliação administrativa INEXISTENT exclusiva de tef_transacoes.id=20.
 *
 * Não reutiliza o allowlist hardcoded de id=1 (TEF-DESTAXA-51.27).
 * Não chama DLL / NativeHost / EST / FINALIZE / PIX / débito / crédito.
 * Não altera vendas nem ledger TEF-28.
 */

const crypto = require('crypto');
const tefContrato = require('./tefContrato');
const { FINANCIAL_STATES } = require('./tefFinancialSafetyPolicy');

const SPRINT = 'DESTAXA-TESTES-04';
const RELATORIO_TESTES_03 =
  'docs/homologacao/tef/DESTAXA-TESTES-03/RELATORIO-RECONCILIACAO-TEF20.md';

/** Allowlist exclusiva — única identidade autorizada nesta sprint. */
const OPERACAO_AUTORIZADA_TEF20 = Object.freeze({
  id: 20,
  valor: 1,
  modalidade: 'pix_tef',
  provedor: 'destaxa',
  codigo_transacao: 'smoke1',
  idempotency_key: 'smoke1',
  sprint: SPRINT
});

const FRASE_RECONCILIACAO =
  'CONFIRMO RECONCILIACAO INEXISTENT TEF20 SMOKE1 SEM NSU SEM AUTORIZACAO';

const STATUS_ADMINISTRATIVO = tefContrato.STATUS.NAO_REALIZADA;
const FINANCIAL_STATE_ALVO = FINANCIAL_STATES.INEXISTENT;
const TIPO_LOG = 'RECONCILIACAO_ADMINISTRATIVA_INEXISTENTE';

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

function validarPedidoReconciliacaoTef20(pedido = {}, linha = null) {
  const idPedido = Number(pedido.transacaoId ?? pedido.id ?? pedido.tef_transacao_id);
  if (idPedido !== OPERACAO_AUTORIZADA_TEF20.id) {
    throw criarErro(
      'TEF20_RECONC_ID_NAO_AUTORIZADO',
      `Reconciliação DESTAXA-TESTES-04 autorizada somente para id=${OPERACAO_AUTORIZADA_TEF20.id}.`,
      { idInformado: idPedido }
    );
  }

  const frase = normalizarTexto(
    pedido.confirmacao_reconciliacao
      || pedido.frase
      || pedido.confirmacaoReconciliacao
  );
  if (frase !== FRASE_RECONCILIACAO) {
    throw criarErro(
      'TEF20_RECONC_FRASE_INVALIDA',
      'Frase de confirmação PO inválida ou ausente.',
      { esperada: FRASE_RECONCILIACAO }
    );
  }

  if (!normalizarTexto(pedido.operador)) {
    throw criarErro('TEF20_RECONC_OPERADOR_AUSENTE', 'Operador responsável é obrigatório.');
  }

  if (!normalizarTexto(pedido.observacao)) {
    throw criarErro(
      'TEF20_RECONC_OBSERVACAO_AUSENTE',
      'Observação/justificativa obrigatória para auditoria.'
    );
  }

  if (pedido.confirmacaoExplicitaPo !== true
      && pedido.confirmacao_explicita_po !== true) {
    throw criarErro(
      'TEF20_RECONC_CONFIRMACAO_PO_AUSENTE',
      'Confirmação explícita do Product Owner é obrigatória.'
    );
  }

  const refRelatorio = normalizarTexto(
    pedido.referenciaRelatorioTestes03
      || pedido.referencia_relatorio_testes_03
      || pedido.referenciaRelatorio
  );
  if (!refRelatorio.includes('DESTAXA-TESTES-03')) {
    throw criarErro(
      'TEF20_RECONC_REF_TESTES03_AUSENTE',
      'Referência ao relatório DESTAXA-TESTES-03 é obrigatória.'
    );
  }

  if (linha == null || typeof linha !== 'object') {
    throw criarErro('TEF20_RECONC_LINHA_AUSENTE', 'Linha atual da operação é obrigatória.');
  }

  if (Number(linha.id) !== OPERACAO_AUTORIZADA_TEF20.id) {
    throw criarErro(
      'TEF20_RECONC_ID_NAO_AUTORIZADO',
      `Linha id=${linha.id} fora do allowlist exclusivo (somente 20).`,
      { idLinha: linha.id }
    );
  }

  const idem = normalizarTexto(linha.idempotency_key);
  if (idem !== OPERACAO_AUTORIZADA_TEF20.idempotency_key) {
    throw criarErro(
      'TEF20_RECONC_IDEMPOTENCY_DIVERGENTE',
      'idempotency_key diverge de smoke1 (TESTES-03).',
      { esperado: OPERACAO_AUTORIZADA_TEF20.idempotency_key, atual: idem || null }
    );
  }

  const codigo = normalizarTexto(linha.codigo_transacao);
  if (codigo !== OPERACAO_AUTORIZADA_TEF20.codigo_transacao) {
    throw criarErro(
      'TEF20_RECONC_CODIGO_DIVERGENTE',
      'codigo_transacao diverge de smoke1 (TESTES-03).',
      { esperado: OPERACAO_AUTORIZADA_TEF20.codigo_transacao, atual: codigo || null }
    );
  }

  if (valorNumerico(linha.valor) !== OPERACAO_AUTORIZADA_TEF20.valor) {
    throw criarErro(
      'TEF20_RECONC_VALOR_DIVERGENTE',
      'Valor diverge da operação autorizada.',
      { esperado: OPERACAO_AUTORIZADA_TEF20.valor, atual: linha.valor }
    );
  }

  const modalidade = normalizarTexto(linha.tipo || linha.modalidade).toLowerCase();
  if (modalidade !== OPERACAO_AUTORIZADA_TEF20.modalidade) {
    throw criarErro(
      'TEF20_RECONC_MODALIDADE_DIVERGENTE',
      'Modalidade diverge de pix_tef.',
      { esperado: OPERACAO_AUTORIZADA_TEF20.modalidade, atual: modalidade || null }
    );
  }

  const provedor = normalizarTexto(linha.provedor).toLowerCase();
  if (provedor && provedor !== OPERACAO_AUTORIZADA_TEF20.provedor) {
    throw criarErro(
      'TEF20_RECONC_PROVEDOR_DIVERGENTE',
      'Provedor diverge de Destaxa.',
      { esperado: OPERACAO_AUTORIZADA_TEF20.provedor, atual: provedor }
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
      'TEF 20 smoke1 órfã (pix_tef pendente): sem NSU/autorização/vias/tef_logs; '
      + 'classificada INEXISTENT conforme DESTAXA-TESTES-03. Sem cobrança/EST/FINALIZE.',
    operador: normalizarTexto(pedido.operador),
    observacao: normalizarTexto(pedido.observacao),
    confirmacaoExplicitaPo: true,
    fraseConfirmacao: FRASE_RECONCILIACAO,
    referenciaRelatorioTestes03: normalizarTexto(
      pedido.referenciaRelatorioTestes03
        || pedido.referencia_relatorio_testes_03
        || pedido.referenciaRelatorio
        || RELATORIO_TESTES_03
    ),
    identidade: {
      id: OPERACAO_AUTORIZADA_TEF20.id,
      valor: OPERACAO_AUTORIZADA_TEF20.valor,
      modalidade: OPERACAO_AUTORIZADA_TEF20.modalidade,
      provedor: OPERACAO_AUTORIZADA_TEF20.provedor,
      codigo_transacao: OPERACAO_AUTORIZADA_TEF20.codigo_transacao,
      idempotency_key: OPERACAO_AUTORIZADA_TEF20.idempotency_key
    },
    preservacoes: {
      nsu: null,
      autorizacao: null,
      venda_id: null,
      nsuDevePermanecerNull: true,
      autorizacaoDevePermanecerNull: true,
      vendaDevePermanecerNull: true,
      comprovantesIntocados: true,
      payloadRetornoPreservado: true,
      vendasNaoAlteradas: true,
      ledgerTef28NaoAlterado: true,
      semLancamentoFinanceiro: true,
      semEventoFiscal: true,
      semChamadaDll: true,
      semHost: true,
      semPermitSlotLease: true
    },
    timestamps: {
      criado_em_original: linha.criado_em || null,
      atualizado_em_anterior: linha.atualizado_em || null,
      reconciliado_em: reconciliadoEm
    },
    naoInventar: {
      FINALIZE: true,
      EST: true,
      nsu: true,
      autorizacao: true,
      comprovante: true,
      pixDebitoCredito: true
    }
  };
}

function reconciliarAdministrativamenteTef20Inexistente({
  linha,
  pedido = {},
  persistir,
  agora = null
} = {}) {
  validarPedidoReconciliacaoTef20(pedido, linha);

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
      transacaoId: OPERACAO_AUTORIZADA_TEF20.id,
      statusAnterior: estadoAnterior,
      statusPosterior: STATUS_ADMINISTRATIVO,
      financialState: FINANCIAL_STATE_ALVO,
      nsu: null,
      autorizacao: null,
      venda_id: null,
      auditoria,
      dll_chamada: false,
      transactionAttempted: false,
      mensagem: 'TEF 20 já encerrada como nao_realizada/INEXISTENT (idempotente).'
    };
  }

  if (!ePendenciaOperacionalAtiva(estadoAnterior)) {
    throw criarErro(
      'TEF20_RECONC_ESTADO_INVALIDO',
      `Estado atual "${estadoAnterior}" não é elegível (exige pendente).`,
      { status: estadoAnterior }
    );
  }

  if (linha.nsu != null && String(linha.nsu).trim() !== '') {
    throw criarErro(
      'TEF20_RECONC_NSU_PRESENTE',
      'Operação com NSU não pode ser marcada como INEXISTENT.'
    );
  }
  if (linha.autorizacao != null && String(linha.autorizacao).trim() !== '') {
    throw criarErro(
      'TEF20_RECONC_AUTORIZACAO_PRESENTE',
      'Operação com autorização não pode ser marcada como INEXISTENT.'
    );
  }
  if (linha.venda_id != null && String(linha.venda_id).trim() !== '') {
    throw criarErro(
      'TEF20_RECONC_VENDA_VINCULADA',
      'Operação com venda vinculada fora do escopo DESTAXA-TESTES-04.'
    );
  }

  const viaCliente = Number(linha.comprovante_cliente_len
    || (linha.comprovante_cliente && String(linha.comprovante_cliente).length)
    || 0);
  const viaEstab = Number(linha.comprovante_estab_len
    || linha.comprovante_estabelecimento_len
    || (linha.comprovante_estabelecimento && String(linha.comprovante_estabelecimento).length)
    || 0);
  if (viaCliente > 0 || viaEstab > 0) {
    throw criarErro(
      'TEF20_RECONC_COMPROVANTE_PRESENTE',
      'Comprovantes presentes — fora do escopo INEXISTENT desta sprint.'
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
    id: OPERACAO_AUTORIZADA_TEF20.id,
    statusEsperado: tefContrato.STATUS.PENDENTE,
    status: STATUS_ADMINISTRATIVO,
    nsu: null,
    autorizacao: null,
    venda_id: null,
    mensagem_resposta:
      'RECONCILIACAO_ADMINISTRATIVA DESTAXA-TESTES-04 INEXISTENT/nao_realizada — '
      + 'TEF20 smoke1 sem NSU/autorização/vias; ref TESTES-03; sem DLL/Host/FINALIZE.',
    codigo_resposta: null,
    preservaPayloadRetorno: true,
    preservaComprovantes: true,
    reconciliadoEm
  };

  const log = {
    transacaoId: OPERACAO_AUTORIZADA_TEF20.id,
    tipo: TIPO_LOG,
    mensagem:
      'DESTAXA-TESTES-04: reconciliação administrativa INEXISTENT (TEF 20 smoke1)',
    payload: auditoria
  };

  if (typeof persistir !== 'function') {
    throw criarErro('TEF20_RECONC_PERSISTIR_AUSENTE', 'Callback persistir é obrigatório.');
  }

  const resultadoPersistencia = persistir({ update, log, auditoria });

  return {
    ok: true,
    idempotente: false,
    alterado: true,
    transacaoId: OPERACAO_AUTORIZADA_TEF20.id,
    statusAnterior: estadoAnterior,
    statusPosterior: STATUS_ADMINISTRATIVO,
    financialState: FINANCIAL_STATE_ALVO,
    nsu: null,
    autorizacao: null,
    venda_id: null,
    auditoria,
    persistencia: resultadoPersistencia || null,
    dll_chamada: false,
    transactionAttempted: false,
    mensagem: 'TEF 20 encerrada administrativamente como nao_realizada/INEXISTENT.'
  };
}

/**
 * Persistência síncrona via DatabaseSync (node:sqlite) no banco oficial.
 * Preserva payload_retorno e comprovantes; não toca vendas/ledger.
 */
function persistirTef20SqliteSync(db, { update, log }) {
  if (!db || typeof db.prepare !== 'function') {
    throw criarErro('TEF20_RECONC_DB_INVALIDO', 'Conexão SQLite inválida.');
  }

  const begin = db.prepare('BEGIN IMMEDIATE');
  const commit = db.prepare('COMMIT');
  const rollback = db.prepare('ROLLBACK');

  begin.run();
  try {
    const stmt = db.prepare(`
      UPDATE tef_transacoes
      SET
        status = ?,
        nsu = NULL,
        autorizacao = NULL,
        venda_id = NULL,
        mensagem_resposta = ?,
        codigo_resposta = NULL,
        atualizado_em = datetime('now')
      WHERE id = ?
        AND status = ?
        AND idempotency_key = ?
        AND codigo_transacao = ?
        AND nsu IS NULL
        AND autorizacao IS NULL
        AND venda_id IS NULL
        AND tipo = ?
    `);
    const info = stmt.run(
      update.status,
      update.mensagem_resposta,
      update.id,
      update.statusEsperado,
      OPERACAO_AUTORIZADA_TEF20.idempotency_key,
      OPERACAO_AUTORIZADA_TEF20.codigo_transacao,
      OPERACAO_AUTORIZADA_TEF20.modalidade
    );
    if (info.changes !== 1) {
      throw criarErro(
        'TEF20_RECONC_UPDATE_CONFLITO',
        'UPDATE não afetou exatamente 1 linha (concorrência ou precondição falhou).',
        { changes: info.changes }
      );
    }

    // Guardrail: nenhuma outra identidade TEF pode ter sido tocada neste UPDATE.
    if (Number(update.id) !== OPERACAO_AUTORIZADA_TEF20.id) {
      throw criarErro('TEF20_RECONC_ALLOWLIST', 'Update fora do allowlist id=20.');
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
      hashIntegridade,
      transacaoId: OPERACAO_AUTORIZADA_TEF20.id
    };
  } catch (error) {
    try { rollback.run(); } catch (_) { /* ignore */ }
    throw error;
  }
}

module.exports = {
  SPRINT,
  RELATORIO_TESTES_03,
  OPERACAO_AUTORIZADA_TEF20,
  FRASE_RECONCILIACAO,
  STATUS_ADMINISTRATIVO,
  FINANCIAL_STATE_ALVO,
  TIPO_LOG,
  ePendenciaOperacionalAtiva,
  eTerminalAdministrativoInexistente,
  validarPedidoReconciliacaoTef20,
  reconciliarAdministrativamenteTef20Inexistente,
  persistirTef20SqliteSync,
  montarPayloadAuditoria
};
