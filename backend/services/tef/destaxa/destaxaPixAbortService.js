'use strict';

/**
 * DESTAXA-PIX-15 — Abortamento controlado de PIX em andamento via FINALIZE(9).
 *
 * Distinto de:
 * - liberar-forma-tef (só UI/comercial)
 * - FINALIZE(0) (confirma aprovação)
 * - EST / DEVOLUCAO_PIX (pós-aprovação)
 *
 * Homologação real com DLL exige auditoria TL (não executar FINALIZE(9) real
 * sem autorização / sem bridge injetado nos testes).
 */

const {
  FINALIZACAO_CANCELAR,
  FINALIZACAO_CONFIRMAR,
  OPERACOES
} = require('./destaxaConstantes');

const ESTADOS_ABORT = Object.freeze({
  CANCELAMENTO_CONFIRMADO: 'CANCELAMENTO_CONFIRMADO',
  PAGAMENTO_APROVADO: 'PAGAMENTO_APROVADO',
  NEGADO: 'NEGADO',
  UNKNOWN: 'UNKNOWN',
  TIMEOUT: 'TIMEOUT',
  FALHA_COMUNICACAO: 'FALHA_COMUNICACAO',
  AGUARDANDO_CONFIRMACAO_OPERADOR: 'AGUARDANDO_CONFIRMACAO_OPERADOR',
  JA_EM_ANDAMENTO: 'JA_EM_ANDAMENTO',
  JA_ABORTADO: 'JA_ABORTADO',
  NAO_ELEGIVEL: 'NAO_ELEGIVEL',
  SESSAO_DIVERGENTE: 'SESSAO_DIVERGENTE'
});

/** Idempotência em memória do processo (por transação CDS). */
const _abortState = new Map();

function limparEstadoAbortTeste() {
  _abortState.clear();
}

function ehTipoPix(tipo) {
  const t = String(tipo || '').toLowerCase();
  return t === 'pix_tef' || t === 'pix' || t.includes('pix');
}

function ehStatusEmAndamento(status) {
  const s = String(status || '').toLowerCase();
  return [
    'pendente',
    'processando',
    'iniciada',
    'em_curso',
    'aguardando',
    'pending'
  ].includes(s);
}

/**
 * Classifica retorno do Client/bridge após FINALIZE(9).
 * Nunca promove UNKNOWN/timeout a cancelamento confirmado.
 */
function classificarResultadoAbortPix(retornoBruto = {}) {
  const r = retornoBruto && typeof retornoBruto === 'object' ? retornoBruto : {};
  const codigo = String(r.codigo || r.codigoDestaxa || r.resultado || '').trim().toUpperCase();
  const status = String(r.status || '').toLowerCase();
  const financialState = String(r.financialState || r.estadoFinanceiro || '').toUpperCase();
  const msg = String(r.mensagem || r.message || r.error || '').toLowerCase();

  if (r.falhaComunicacao === true || r.networkError === true || codigo === 'TEF_NETWORK') {
    return {
      estado: ESTADOS_ABORT.FALHA_COMUNICACAO,
      cancelConfirmed: false,
      podeLiberarVenda: false,
      podeNovaCobranca: false,
      financialState: 'UNKNOWN',
      mensagem: 'Falha de comunicação com NativeHost — reconciliação obrigatória.'
    };
  }

  if (r.requerContinuacao === true
    || (r.acao && String(r.acao.tipo || '').toUpperCase() === 'OPCAO')) {
    return {
      estado: ESTADOS_ABORT.AGUARDANDO_CONFIRMACAO_OPERADOR,
      cancelConfirmed: false,
      podeLiberarVenda: false,
      podeNovaCobranca: false,
      financialState: 'UNKNOWN',
      requerContinuacao: true,
      acao: r.acao || null,
      mensagem: 'Client Destaxa solicita confirmação adicional do operador (contrato DLL).'
    };
  }

  const aprovado = r.aprovado === true
    || r.sucesso === true && (status === 'aprovado' || financialState === 'CONFIRMED_SUCCESS')
    || financialState === 'CONFIRMED_SUCCESS'
    || Boolean(r.nsu && (status === 'aprovado' || codigo === '00'));
  if (aprovado) {
    return {
      estado: ESTADOS_ABORT.PAGAMENTO_APROVADO,
      cancelConfirmed: false,
      podeLiberarVenda: false,
      podeNovaCobranca: false,
      financialState: 'CONFIRMED_SUCCESS',
      nsu: r.nsu || null,
      autorizacao: r.autorizacao || null,
      mensagem: 'Pagamento aprovado durante o abort — não classificar como cancelado.'
    };
  }

  const negado = status === 'negado'
    || financialState === 'CONFIRMED_DENIED'
    || ['05', '06', '07'].includes(codigo);
  if (negado) {
    return {
      estado: ESTADOS_ABORT.NEGADO,
      cancelConfirmed: false,
      podeLiberarVenda: true,
      podeNovaCobranca: true,
      financialState: 'CONFIRMED_DENIED',
      mensagem: 'Transação negada pelo Client/adquirente.'
    };
  }

  const timeout = financialState === 'TIMEOUT'
    || codigo === '08'
    || codigo === '09'
    || /timeout|tempo (de resposta|limite)/i.test(msg)
    || r.timeout === true;
  if (timeout && !r.cancelConfirmed) {
    return {
      estado: ESTADOS_ABORT.TIMEOUT,
      cancelConfirmed: false,
      podeLiberarVenda: false,
      podeNovaCobranca: false,
      financialState: 'UNKNOWN',
      mensagem: 'Timeout/inconclusivo — não liberar nova cobrança.'
    };
  }

  const cancelOk = r.cancelConfirmed === true
    || financialState === 'CONFIRMED_CANCELLED'
    || status === 'cancelado'
    || (r.sucesso === true && (codigo === '03' || codigo === '04' || String(r.confirmacao) === '9'));
  // Só confirma cancel se evidência explícita — nunca por ausência de erro.
  if (cancelOk && r.inconclusivo !== true && financialState !== 'UNKNOWN') {
    return {
      estado: ESTADOS_ABORT.CANCELAMENTO_CONFIRMADO,
      cancelConfirmed: true,
      podeLiberarVenda: true,
      podeNovaCobranca: true,
      financialState: 'CONFIRMED_CANCELLED',
      mensagem: 'Cancelamento PIX confirmado pelo Client.'
    };
  }

  return {
    estado: ESTADOS_ABORT.UNKNOWN,
    cancelConfirmed: false,
    podeLiberarVenda: false,
    podeNovaCobranca: false,
    financialState: 'UNKNOWN',
    mensagem: 'Não foi possível confirmar o cancelamento. Verifique a transação antes de tentar novamente.'
  };
}

function montarRespostaBase(pedido, extra = {}) {
  return {
    sprint: 'DESTAXA-PIX-15',
    operacao: OPERACOES.PIX,
    confirmacaoEnviada: FINALIZACAO_CANCELAR,
    confirmacaoProibida: FINALIZACAO_CONFIRMAR,
    transacao_id: pedido.transacaoId != null ? Number(pedido.transacaoId) || pedido.transacaoId : null,
    venda_id: pedido.vendaId != null ? Number(pedido.vendaId) || pedido.vendaId : null,
    sessaoHostId: pedido.sessaoHostId || null,
    dll_chamada: false,
    ...extra
  };
}

/**
 * Núcleo do abort (testável com deps.executarFinalize9 mockado).
 *
 * @param {object} pedido
 * @param {object} deps
 * @param {Function} deps.executarFinalize9 - async ({ confirmacao, transactionId, sessaoHostId }) => retorno
 * @param {object} [deps.transacao] - registro TEF pré-carregado
 * @param {object} [deps.continuidade] - { transacaoId, sessaoHost }
 */
async function abortarPixEmAndamento(pedido = {}, deps = {}) {
  const transacaoId = pedido.transacaoId ?? pedido.transacao_id;
  const vendaId = pedido.vendaId ?? pedido.venda_id;
  const chave = String(transacaoId == null ? '' : transacaoId);

  if (transacaoId == null || String(transacaoId).trim() === '') {
    return montarRespostaBase(pedido, {
      ok: false,
      codigo: 'PIX_ABORT_SEM_TRANSACAO',
      estado: ESTADOS_ABORT.NAO_ELEGIVEL,
      cancelConfirmed: false,
      podeLiberarVenda: false,
      podeNovaCobranca: false,
      mensagem: 'transacao_id obrigatório para abort PIX'
    });
  }

  const transacao = deps.transacao || null;
  if (transacao) {
    if (!ehTipoPix(transacao.tipo)) {
      return montarRespostaBase(pedido, {
        ok: false,
        codigo: 'PIX_ABORT_NAO_E_PIX',
        estado: ESTADOS_ABORT.NAO_ELEGIVEL,
        cancelConfirmed: false,
        podeLiberarVenda: false,
        podeNovaCobranca: false,
        mensagem: 'Abort FINALIZE(9) somente para PIX em andamento'
      });
    }
    if (!ehStatusEmAndamento(transacao.status)
      && String(transacao.status || '').toLowerCase() !== 'cancelado') {
      if (String(transacao.status || '').toLowerCase() === 'aprovado') {
        return montarRespostaBase(pedido, {
          ok: false,
          codigo: 'PIX_ABORT_JA_APROVADO',
          estado: ESTADOS_ABORT.PAGAMENTO_APROVADO,
          cancelConfirmed: false,
          podeLiberarVenda: false,
          podeNovaCobranca: false,
          financialState: 'CONFIRMED_SUCCESS',
          nsu: transacao.nsu || null,
          mensagem: 'PIX já aprovado — use estorno/devolução oficial'
        });
      }
    }
  }

  const continuidade = deps.continuidade || null;
  if (continuidade && continuidade.transacaoId != null
    && String(continuidade.transacaoId) !== String(transacaoId)) {
    return montarRespostaBase(pedido, {
      ok: false,
      codigo: 'PIX_ABORT_SESSAO_DIVERGENTE',
      estado: ESTADOS_ABORT.SESSAO_DIVERGENTE,
      cancelConfirmed: false,
      podeLiberarVenda: false,
      podeNovaCobranca: false,
      mensagem: `Continuidade ativa em outra transação (${continuidade.transacaoId})`
    });
  }

  const prev = _abortState.get(chave);
  if (prev && prev.emAndamento === true) {
    return montarRespostaBase(pedido, {
      ok: false,
      codigo: 'PIX_ABORT_EM_ANDAMENTO',
      estado: ESTADOS_ABORT.JA_EM_ANDAMENTO,
      cancelConfirmed: false,
      podeLiberarVenda: false,
      podeNovaCobranca: false,
      mensagem: 'Abort PIX já em execução — ignore duplo clique',
      idempotente: true
    });
  }
  if (prev && prev.resultado && prev.resultado.cancelConfirmed === true) {
    return {
      ...prev.resultado,
      ok: true,
      codigo: 'PIX_ABORT_IDEMPOTENTE',
      estado: ESTADOS_ABORT.JA_ABORTADO,
      idempotente: true,
      dll_chamada: false,
      mensagem: prev.resultado.mensagem || 'Abort já confirmado anteriormente'
    };
  }
  if (prev && prev.finalize9Enviado === true && prev.resultado
    && prev.resultado.cancelConfirmed !== true
    && prev.resultado.estado === ESTADOS_ABORT.UNKNOWN) {
    return {
      ...prev.resultado,
      ok: false,
      codigo: 'PIX_ABORT_JA_SOLICITADO_INCONCLUSIVO',
      idempotente: true,
      dll_chamada: false,
      podeNovaCobranca: false,
      podeLiberarVenda: false,
      mensagem: 'FINALIZE(9) já enviado e inconclusivo — sem segundo FINALIZE(9); reconcilie'
    };
  }

  if (typeof deps.executarFinalize9 !== 'function') {
    return montarRespostaBase(pedido, {
      ok: false,
      codigo: 'PIX_ABORT_SEM_EXECUTOR',
      estado: ESTADOS_ABORT.UNKNOWN,
      cancelConfirmed: false,
      podeLiberarVenda: false,
      podeNovaCobranca: false,
      financialState: 'UNKNOWN',
      mensagem: 'Executor FINALIZE(9) indisponível — reconciliação obrigatória'
    });
  }

  _abortState.set(chave, {
    emAndamento: true,
    finalize9Enviado: false,
    iniciadoEm: new Date().toISOString(),
    vendaId,
    sessaoHostId: continuidade?.sessaoHost?.pid
      || continuidade?.sessaoHost?.id
      || pedido.sessaoHostId
      || null
  });

  let retornoBruto;
  let dllChamada = false;
  try {
    retornoBruto = await deps.executarFinalize9({
      confirmacao: FINALIZACAO_CANCELAR,
      // Trava de segurança: executor NÃO deve aceitar 0 neste caminho.
      confirmacaoProibida: FINALIZACAO_CONFIRMAR,
      transactionId: String(transacaoId),
      vendaId: vendaId != null ? Number(vendaId) || vendaId : null,
      sessaoHostId: _abortState.get(chave).sessaoHostId,
      operacao: OPERACOES.PIX
    });
    dllChamada = retornoBruto && retornoBruto.dll_chamada === true;
  } catch (err) {
    const falha = classificarResultadoAbortPix({
      falhaComunicacao: true,
      codigo: 'TEF_NETWORK',
      mensagem: err && err.message ? err.message : 'Falha ao solicitar FINALIZE(9)'
    });
    const resposta = montarRespostaBase(pedido, {
      ok: false,
      codigo: 'PIX_ABORT_FALHA_COMUNICACAO',
      ...falha,
      dll_chamada: false,
      sessaoHostId: _abortState.get(chave)?.sessaoHostId || null
    });
    _abortState.set(chave, {
      emAndamento: false,
      finalize9Enviado: false,
      resultado: resposta
    });
    return resposta;
  }

  // Guarda: se o executor devolver evidência de FINALIZE(0), rejeitar classificação de cancel.
  if (retornoBruto && Number(retornoBruto.confirmacaoEnviada) === FINALIZACAO_CONFIRMAR) {
    const resposta = montarRespostaBase(pedido, {
      ok: false,
      codigo: 'PIX_ABORT_FINALIZE0_PROIBIDO',
      estado: ESTADOS_ABORT.UNKNOWN,
      cancelConfirmed: false,
      podeLiberarVenda: false,
      podeNovaCobranca: false,
      financialState: 'UNKNOWN',
      dll_chamada: dllChamada,
      mensagem: 'FINALIZE(0) detectado no caminho de abort — operação rejeitada'
    });
    _abortState.set(chave, { emAndamento: false, finalize9Enviado: true, resultado: resposta });
    return resposta;
  }

  const classificado = classificarResultadoAbortPix(retornoBruto);
  const resposta = montarRespostaBase(pedido, {
    ok: classificado.cancelConfirmed === true
      || classificado.estado === ESTADOS_ABORT.NEGADO
      || classificado.estado === ESTADOS_ABORT.PAGAMENTO_APROVADO,
    codigo: classificado.estado === ESTADOS_ABORT.CANCELAMENTO_CONFIRMADO
      ? 'PIX_ABORT_CONFIRMADO'
      : (classificado.estado === ESTADOS_ABORT.PAGAMENTO_APROVADO
        ? 'PIX_ABORT_CORRIDA_APROVADO'
        : (classificado.estado === ESTADOS_ABORT.NEGADO
          ? 'PIX_ABORT_NEGADO'
          : (classificado.estado === ESTADOS_ABORT.AGUARDANDO_CONFIRMACAO_OPERADOR
            ? 'PIX_ABORT_AGUARDA_OPERADOR'
            : 'PIX_ABORT_INCONCLUSIVO'))),
    ...classificado,
    dll_chamada: dllChamada,
    retornoBrutoResumo: {
      codigo: retornoBruto && (retornoBruto.codigo || retornoBruto.codigoDestaxa) || null,
      status: retornoBruto && retornoBruto.status || null,
      nsu: retornoBruto && retornoBruto.nsu || null,
      confirmacao: FINALIZACAO_CANCELAR
    },
    sessaoHostId: _abortState.get(chave)?.sessaoHostId || null
  });

  _abortState.set(chave, {
    emAndamento: false,
    finalize9Enviado: true,
    resultado: resposta
  });
  return resposta;
}

module.exports = {
  ESTADOS_ABORT,
  FINALIZACAO_CANCELAR,
  FINALIZACAO_CONFIRMAR,
  ehTipoPix,
  ehStatusEmAndamento,
  classificarResultadoAbortPix,
  abortarPixEmAndamento,
  limparEstadoAbortTeste
};
