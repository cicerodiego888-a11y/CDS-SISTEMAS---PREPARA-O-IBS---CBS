'use strict';

/**
 * TEF-23 — Integridade pós-CRT no cancelamento de venda.
 *
 * Distingue estados comerciais vs financeiros. Não executa estorno Destaxa.
 * Não altera status TEF aprovado só porque a venda foi cancelada localmente.
 */

const tefContrato = require('../tef/tefContrato');
const {
  CONTRATO_CANCELAMENTO_DESTAXA,
  OUTCOMES: OUTCOMES_DESTAXA
} = require('../tef/destaxa/destaxaCancelamentoPolitica');

const ESTADOS_FINANCEIROS_CDS = Object.freeze({
  SEM_TEF: 'SEM_TEF',
  TEF_PENDENTE_OU_DESCONHECIDO: 'TEF_PENDENTE_OU_DESCONHECIDO',
  TEF_APROVADA_SEM_ESTORNO: 'TEF_APROVADA_SEM_ESTORNO',
  TEF_NEGADA_OU_NAO_REALIZADA: 'TEF_NEGADA_OU_NAO_REALIZADA',
  ESTORNO_SOLICITADO: 'ESTORNO_SOLICITADO',
  ESTORNO_CONFIRMADO: 'ESTORNO_CONFIRMADO',
  ESTORNO_RECUSADO_OU_INCONCLUSIVO: 'ESTORNO_RECUSADO_OU_INCONCLUSIVO',
  DIVERGENCIA_VENDA_CANCELADA_TEF_APROVADA: 'DIVERGENCIA_VENDA_CANCELADA_TEF_APROVADA'
});

const CODIGOS = Object.freeze({
  TEF_APROVADA_SEM_ESTORNO_CONFIRMADO: 'TEF_APROVADA_SEM_ESTORNO_CONFIRMADO',
  TEF_PENDENTE_EXIGE_RECONCILIACAO: 'TEF_PENDENTE_EXIGE_RECONCILIACAO',
  TEF_ESTORNO_INCONCLUSIVO: 'TEF_ESTORNO_INCONCLUSIVO',
  DIVERGENCIA_COMERCIAL_FINANCEIRA: 'DIVERGENCIA_COMERCIAL_FINANCEIRA'
});

const STATUS_TEF_TERMINAL_SEM_COBRANCA = new Set([
  tefContrato.STATUS.NEGADO,
  tefContrato.STATUS.NAO_REALIZADA,
  'erro'
]);

function normalizarStatus(v) {
  return String(v || '').trim().toLowerCase();
}

function dbAll(database, sql, params = []) {
  return new Promise((resolve, reject) => {
    database.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])));
  });
}

function dbGet(database, sql, params = []) {
  return new Promise((resolve, reject) => {
    database.get(sql, params, (err, row) => (err ? reject(err) : resolve(row || null)));
  });
}

function lerPayload(row) {
  const p = row?.payload_retorno;
  if (!p) return {};
  if (typeof p === 'object' && !Array.isArray(p)) return p;
  if (typeof p === 'string') {
    try {
      return JSON.parse(p);
    } catch (_) {
      return {};
    }
  }
  return {};
}

/**
 * Classifica uma linha tef_transacoes quanto ao cancelamento/estorno financeiro.
 * Não chama Destaxa. financialState UNCHANGED se aprovada sem estorno confirmado.
 */
function classificarEstadoFinanceiroTef(tefRow) {
  if (!tefRow) {
    return {
      estado: ESTADOS_FINANCEIROS_CDS.SEM_TEF,
      permiteCancelamentoComercialSimples: true,
      bloqueio: null
    };
  }

  const status = normalizarStatus(tefRow.status);
  const payload = lerPayload(tefRow);
  const reconciliacao = payload.reconciliacao || null;
  const estorno = payload.estorno || payload.cancelamento_financeiro || payload.devolucao_pix || null;
  const financialState = String(
    reconciliacao?.financialState
      || estorno?.financialState
      || payload.financialState
      || ''
  ).toUpperCase();
  // Coluna SoT: payload_retorno pode estar cifrado — reversao_executada libera cancelamento fiscal.
  const reversaoExecutada = Number(tefRow.reversao_executada) === 1
    || tefRow.reversao_executada === true
    || tefRow.reversao_executada === '1';

  if (status === tefContrato.STATUS.PENDENTE
    || status === 'unknown'
    || financialState === 'UNKNOWN'
    || financialState === 'PENDING'
    || financialState === 'UNCONFIRMED') {
    return {
      estado: ESTADOS_FINANCEIROS_CDS.TEF_PENDENTE_OU_DESCONHECIDO,
      permiteCancelamentoComercialSimples: false,
      bloqueio: {
        codigo: CODIGOS.TEF_PENDENTE_EXIGE_RECONCILIACAO,
        mensagem: `TEF #${tefRow.id} está pendente/inconclusiva. Cancele só após reconciliação explícita; não há baixa financeira automática.`
      },
      tef: resumoTef(tefRow),
      financialState: financialState || null,
      retryFinanceiroProibido: true
    };
  }

  if (status === tefContrato.STATUS.CANCELADO
    || status === 'estornada'
    || status === 'estornado'
    || financialState === 'CANCELLED'
    || reversaoExecutada
    || estorno?.confirmado === true
    || estorno?.cancelConfirmed === true) {
    return {
      estado: ESTADOS_FINANCEIROS_CDS.ESTORNO_CONFIRMADO,
      permiteCancelamentoComercialSimples: true,
      bloqueio: null,
      tef: resumoTef(tefRow),
      financialState: financialState || 'CANCELLED',
      estornoConfirmado: true
    };
  }

  if (STATUS_TEF_TERMINAL_SEM_COBRANCA.has(status)) {
    return {
      estado: ESTADOS_FINANCEIROS_CDS.TEF_NEGADA_OU_NAO_REALIZADA,
      permiteCancelamentoComercialSimples: true,
      bloqueio: null,
      tef: resumoTef(tefRow),
      financialState: financialState || null
    };
  }

  if (estorno?.solicitado === true && estorno?.confirmado !== true) {
    const recusado = estorno?.recusado === true
      || ['RECUSADO', 'INCONCLUSIVO', 'TIMEOUT'].includes(String(estorno?.outcome || '').toUpperCase());
    return {
      estado: recusado
        ? ESTADOS_FINANCEIROS_CDS.ESTORNO_RECUSADO_OU_INCONCLUSIVO
        : ESTADOS_FINANCEIROS_CDS.ESTORNO_SOLICITADO,
      permiteCancelamentoComercialSimples: false,
      bloqueio: {
        codigo: CODIGOS.TEF_ESTORNO_INCONCLUSIVO,
        mensagem: recusado
          ? `TEF #${tefRow.id} permanece aprovada: estorno não confirmado/recusado. Não baixar recebimento como se houvesse estorno na adquirente.`
          : `TEF #${tefRow.id}: estorno solicitado sem confirmação. Aguarde desfecho ou reconcilie; retry financeiro automático proibido.`
      },
      tef: resumoTef(tefRow),
      financialState: financialState || 'UNCHANGED',
      retryFinanceiroProibido: true
    };
  }

  if (status === tefContrato.STATUS.APROVADO) {
    return {
      estado: ESTADOS_FINANCEIROS_CDS.TEF_APROVADA_SEM_ESTORNO,
      permiteCancelamentoComercialSimples: false,
      bloqueio: {
        codigo: CODIGOS.TEF_APROVADA_SEM_ESTORNO_CONFIRMADO,
        mensagem: [
          `Venda vinculada à TEF #${tefRow.id} aprovada (NSU ${tefRow.nsu || '—'} / aut. ${tefRow.autorizacao || '—'}).`,
          'Cancelamento comercial simples bloqueado enquanto não houver estorno/cancelamento financeiro confirmado pelo provedor.',
          CONTRATO_CANCELAMENTO_DESTAXA.estornoComercialHabilitadoNoCds
            ? 'Use o fluxo explícito de estorno financeiro Destaxa.'
            : `Estorno comercial Destaxa ainda não habilitado no CDS (${CONTRATO_CANCELAMENTO_DESTAXA.motivoBloqueioEstorno}).`
        ].join(' '),
        contratoDestaxa: {
          estornoComercialHabilitadoNoCds: CONTRATO_CANCELAMENTO_DESTAXA.estornoComercialHabilitadoNoCds,
          operacaoEstorno: CONTRATO_CANCELAMENTO_DESTAXA.operacaoEstorno,
          outcomePadrao: OUTCOMES_DESTAXA.NAO_SUPORTADO
        }
      },
      tef: resumoTef(tefRow),
      financialState: 'UNCHANGED',
      naoAlterarStatusTefPorCancelamentoLocal: true
    };
  }

  return {
    estado: ESTADOS_FINANCEIROS_CDS.TEF_PENDENTE_OU_DESCONHECIDO,
    permiteCancelamentoComercialSimples: false,
    bloqueio: {
      codigo: CODIGOS.TEF_PENDENTE_EXIGE_RECONCILIACAO,
      mensagem: `TEF #${tefRow.id} em status "${status}" sem desfecho financeiro seguro para cancelamento comercial.`
    },
    tef: resumoTef(tefRow),
    retryFinanceiroProibido: true
  };
}

function resumoTef(tefRow) {
  return {
    id: Number(tefRow.id),
    venda_id: tefRow.venda_id != null ? Number(tefRow.venda_id) : null,
    status: tefRow.status || null,
    valor: tefRow.valor != null ? Number(tefRow.valor) : null,
    tipo: tefRow.tipo || null,
    nsu: tefRow.nsu || null,
    autorizacao: tefRow.autorizacao || null,
    bandeira: tefRow.bandeira || null,
    adquirente: tefRow.adquirente || null,
    provedor: tefRow.provedor || null
  };
}

async function listarTefsDaVenda(database, venda) {
  const id = Number(venda?.id);
  const tefId = venda?.tef_transacao_id != null ? Number(venda.tef_transacao_id) : null;
  const rows = await dbAll(
    database,
    `SELECT id, venda_id, status, valor, tipo, nsu, autorizacao, bandeira, adquirente, provedor,
            reversao_executada, reversao_motivo, reversao_data, payload_retorno
     FROM tef_transacoes
     WHERE venda_id = ?
        OR (? IS NOT NULL AND id = ?)
     ORDER BY id ASC`,
    [id, tefId, tefId]
  );
  const byId = new Map();
  for (const row of rows) byId.set(Number(row.id), row);
  return [...byId.values()];
}

/**
 * Avalia se o cancelamento comercial simples da venda é permitido frente à TEF.
 */
async function avaliarTefParaCancelamentoVenda(vendaId, deps = {}) {
  const database = deps.db || require('../../database');
  const id = Number(vendaId);
  const venda = id > 0
    ? await dbGet(database, 'SELECT id, status, cancelada, tef_transacao_id, status_pagamento, total FROM vendas WHERE id = ?', [id])
    : null;

  if (!venda) {
    const err = new Error('Venda não encontrada.');
    err.statusCode = 404;
    throw err;
  }

  const tefs = await listarTefsDaVenda(database, venda);
  if (!tefs.length) {
    return {
      venda_id: id,
      estado: ESTADOS_FINANCEIROS_CDS.SEM_TEF,
      cancelar_venda_permitido: true,
      bloqueio: null,
      tefs: [],
      divergencia: null,
      mensagem: 'Venda sem TEF vinculada: cancelamento comercial segue regras fiscais existentes.'
    };
  }

  const classificacoes = tefs.map((t) => classificarEstadoFinanceiroTef(t));
  const bloqueante = classificacoes.find((c) => c.permiteCancelamentoComercialSimples === false);
  const vendaJaCancelada = Number(venda.cancelada) === 1 || normalizarStatus(venda.status) === 'cancelada';
  const temAprovada = classificacoes.some((c) => c.estado === ESTADOS_FINANCEIROS_CDS.TEF_APROVADA_SEM_ESTORNO);

  let divergencia = null;
  if (vendaJaCancelada && temAprovada) {
    divergencia = {
      codigo: CODIGOS.DIVERGENCIA_COMERCIAL_FINANCEIRA,
      estado: ESTADOS_FINANCEIROS_CDS.DIVERGENCIA_VENDA_CANCELADA_TEF_APROVADA,
      mensagem: `Divergência: venda #${id} cancelada localmente com TEF ainda aprovada. Status TEF não deve ser alterado para cancelado só por isso; exigido estorno/reconciliação financeira explícita.`,
      naoAlterarStatusTef: true
    };
  }

  if (bloqueante) {
    return {
      venda_id: id,
      estado: bloqueante.estado,
      cancelar_venda_permitido: false,
      bloqueio: bloqueante.bloqueio,
      tefs: classificacoes.map((c) => c.tef).filter(Boolean),
      classificacoes,
      divergencia,
      mensagem: bloqueante.bloqueio?.mensagem || 'Cancelamento comercial bloqueado por integridade TEF.',
      retryFinanceiroProibido: bloqueante.retryFinanceiroProibido === true,
      contratoEstornoDestaxaHabilitado: CONTRATO_CANCELAMENTO_DESTAXA.estornoComercialHabilitadoNoCds === true
    };
  }

  return {
    venda_id: id,
    estado: classificacoes[0]?.estado || ESTADOS_FINANCEIROS_CDS.SEM_TEF,
    cancelar_venda_permitido: true,
    bloqueio: null,
    tefs: classificacoes.map((c) => c.tef).filter(Boolean),
    classificacoes,
    divergencia,
    mensagem: divergencia
      ? divergencia.mensagem
      : 'TEF sem cobrança ativa (negada/não realizada/estornada): cancelamento comercial pode seguir avaliação fiscal.'
  };
}

/**
 * Guarda defensiva: não marcar recebimento TEF como cancelado como se fosse estorno.
 */
function podeCancelarRecebimentoLocal(recebimento, tefRow) {
  if (!recebimento) return { permitido: true };
  const temVinculoTef = recebimento.tef_transacao_id != null || tefRow;
  if (!temVinculoTef) return { permitido: true };

  const classif = classificarEstadoFinanceiroTef(tefRow || {
    id: recebimento.tef_transacao_id,
    status: tefContrato.STATUS.APROVADO,
    nsu: recebimento.nsu,
    autorizacao: recebimento.autorizacao
  });

  if (classif.permiteCancelamentoComercialSimples) {
    return { permitido: true, classif };
  }

  return {
    permitido: false,
    classif,
    codigo: CODIGOS.TEF_APROVADA_SEM_ESTORNO_CONFIRMADO,
    mensagem: 'Recebimento vinculado a TEF aprovada não pode ser marcado cancelado como prova de estorno na adquirente.'
  };
}

module.exports = {
  ESTADOS_FINANCEIROS_CDS,
  CODIGOS,
  CONTRATO_CANCELAMENTO_DESTAXA,
  classificarEstadoFinanceiroTef,
  avaliarTefParaCancelamentoVenda,
  podeCancelarRecebimentoLocal,
  listarTefsDaVenda
};
