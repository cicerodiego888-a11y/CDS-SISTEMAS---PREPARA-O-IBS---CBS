'use strict';

/**
 * Máquina de estados financeira do TEF, comum a todos os PDVs.
 * Timeout não encerra a identidade. UNKNOWN não vira recusa, cancelamento
 * ou liberação. Aprovação tardia não pede outra cobrança.
 */

const ESTADOS = Object.freeze({
  INICIADA: 'INICIADA',
  EM_PROCESSAMENTO: 'EM_PROCESSAMENTO',
  UNKNOWN: 'UNKNOWN',
  CONFIRMED_SUCCESS: 'CONFIRMED_SUCCESS',
  CONFIRMED_DENIED: 'CONFIRMED_DENIED',
  CANCELLED: 'CANCELLED',
  VENDA_VINCULADA: 'VENDA_VINCULADA'
});

const TRANSICOES = Object.freeze({
  INICIADA: [ESTADOS.EM_PROCESSAMENTO],
  EM_PROCESSAMENTO: [ESTADOS.UNKNOWN, ESTADOS.CONFIRMED_SUCCESS, ESTADOS.CONFIRMED_DENIED],
  UNKNOWN: [ESTADOS.CONFIRMED_SUCCESS, ESTADOS.CONFIRMED_DENIED],
  CONFIRMED_SUCCESS: [ESTADOS.VENDA_VINCULADA],
  CONFIRMED_DENIED: [],
  CANCELLED: [],
  VENDA_VINCULADA: []
});

const RECUSA_CONFIRMADA = new Set(['03', '04', '09']);

function transicaoPermitida(origem, destino) {
  return (TRANSICOES[origem] || []).includes(destino);
}

function transicionar(origem, destino) {
  if (!transicaoPermitida(origem, destino)) {
    const error = new Error(`Transição TEF proibida: ${origem} → ${destino}`);
    error.code = 'TEF_TRANSICAO_PROIBIDA';
    throw error;
  }
  return destino;
}

function estadoAtual(registro = {}) {
  if (registro.venda_id != null && registro.venda_id !== '') return ESTADOS.VENDA_VINCULADA;
  const explicito = registro.payload_retorno?.estadoMaquina || registro.estadoMaquina;
  if (explicito && TRANSICOES[explicito]) return explicito;
  const financeiro = String(registro.payload_retorno?.financialState || registro.financialState || '');
  const status = String(registro.status || '').toLowerCase();
  if (financeiro === 'CONFIRMED_SUCCESS' || status === 'aprovado') return ESTADOS.CONFIRMED_SUCCESS;
  if (financeiro === 'CONFIRMED_DENIED' || status === 'negado') return ESTADOS.CONFIRMED_DENIED;
  if (status === 'cancelado') return ESTADOS.CANCELLED;
  if (financeiro === 'UNKNOWN' || registro.payload_retorno?.timeoutLocal === true) return ESTADOS.UNKNOWN;
  if (status === 'pendente') return ESTADOS.EM_PROCESSAMENTO;
  return ESTADOS.INICIADA;
}

function mesmoValor(a, b) {
  return Math.round(Number(a || 0) * 100) === Math.round(Number(b || 0) * 100);
}

function marcarTimeout(registro = {}) {
  const origem = estadoAtual(registro);
  const destino = origem === ESTADOS.UNKNOWN ? ESTADOS.UNKNOWN : transicionar(
    origem === ESTADOS.INICIADA ? ESTADOS.EM_PROCESSAMENTO : origem,
    ESTADOS.UNKNOWN
  );
  return {
    estado: destino,
    financialState: 'UNKNOWN',
    status: 'pendente',
    idempotency_key: registro.idempotency_key || registro.payload_retorno?.persistencia?.idempotency_key || null,
    transacaoId: registro.id != null ? String(registro.id) : null,
    bloqueada: true,
    novaCobranca: false,
    recusa: false,
    cancelada: false,
    liberarLease: false
  };
}

function aplicarResultadoTardio(registro = {}, evento = {}) {
  const id = registro.id != null ? String(registro.id) : null;
  const eventoId = evento.transacaoId != null ? String(evento.transacaoId) : id;
  if (id && eventoId && id !== eventoId) {
    const error = new Error('Resultado tardio não correlaciona com a transação persistida');
    error.code = 'TEF_RESULTADO_TARDIO_CORRELACAO';
    throw error;
  }
  const codigo = String(evento.codigo || evento.resultCode || '').trim().toUpperCase();
  const origem = estadoAtual(registro);
  const sequenciaAnterior = Number(registro.payload_retorno?.resultadoTardio?.sequencia || 0);
  const mesmoCodigo = String(registro.payload_retorno?.resultadoTardio?.codigo || '') === codigo;
  const mesmoNsu = !evento.nsu || String(registro.nsu || '') === String(evento.nsu);
  if ((origem === ESTADOS.CONFIRMED_SUCCESS || origem === ESTADOS.CONFIRMED_DENIED) && mesmoCodigo && mesmoNsu) {
    return {
      permitido: true,
      idempotente: true,
      estado: origem,
      novaCobranca: false,
      liberarLease: false,
      sequencia: sequenciaAnterior,
      correlacao: id
    };
  }
  let destino = ESTADOS.UNKNOWN;
  const mensagemEvento = String(evento.mensagem || evento.parametros?.mensagem || '').toLowerCase();
  const respostaEvento = String(
    evento.parametros?.transacao_resposta || evento.transacao_resposta || ''
  ).replace(/^0+/, '');
  const timeoutAbort = codigo === 'TIMEOUT'
    || codigo === '08'
    || respostaEvento === '78'
    || /tempo de resposta foi excedido|problema de conex[aã]o/.test(mensagemEvento);
  if (codigo === '00') {
    if (!evento.nsu || !evento.autorizacao) {
      const error = new Error('Aprovação tardia exige NSU e autorização');
      error.code = 'TEF_RESULTADO_TARDIO_INCOMPLETO';
      throw error;
    }
    destino = ESTADOS.CONFIRMED_SUCCESS;
  } else if (timeoutAbort) {
    destino = ESTADOS.UNKNOWN;
  } else if (RECUSA_CONFIRMADA.has(codigo)) {
    destino = ESTADOS.CONFIRMED_DENIED;
  } else if (codigo === '') {
    destino = ESTADOS.UNKNOWN;
  }
  if ((origem === ESTADOS.CONFIRMED_SUCCESS || origem === ESTADOS.CONFIRMED_DENIED) && destino === origem) {
    return {
      permitido: true,
      idempotente: true,
      estado: origem,
      novaCobranca: false,
      liberarLease: false,
      sequencia: sequenciaAnterior,
      correlacao: id
    };
  }
  if (destino !== origem) {
    transicionar(origem === ESTADOS.INICIADA ? ESTADOS.EM_PROCESSAMENTO : origem, destino);
  }
  return {
    permitido: true,
    idempotente: destino === origem && origem === ESTADOS.UNKNOWN,
    estado: destino,
    financialState: destino,
    novaCobranca: false,
    liberarLease: false,
    sequencia: sequenciaAnterior + 1,
    correlacao: id,
    campos: {
      nsu: evento.nsu || null,
      autorizacao: evento.autorizacao || null,
      codigo_transacao: evento.codigo_transacao || null,
      codigo
    }
  };
}

function decidirConsumoTef(opcoes = {}) {
  const pagamento = opcoes.pagamento || {};
  const transacao = opcoes.transacao || null;
  const informado = pagamento.tef_transacao_id != null && pagamento.tef_transacao_id !== '';
  if (!informado && !transacao) {
    return { novaCobranca: true, reutilizar: false, preservar: false };
  }
  if (!transacao) {
    return {
      novaCobranca: false,
      reutilizar: false,
      preservar: true,
      erro: 'Transação TEF informada não existe na persistência'
    };
  }
  if (opcoes.itensComerciais != null && (!Array.isArray(opcoes.itensComerciais) || opcoes.itensComerciais.length === 0)) {
    return {
      novaCobranca: false,
      reutilizar: false,
      preservar: true,
      estado: 'APROVACAO_PENDENTE_DE_VENDA',
      exigeConfirmacaoOperador: true,
      erro: 'A venda precisa dos itens comerciais do PDV para consumir a aprovação TEF'
    };
  }
  const estado = estadoAtual(transacao);
  if (!mesmoValor(transacao.valor, pagamento.valor)) {
    return {
      novaCobranca: false,
      reutilizar: false,
      preservar: true,
      erro: 'Valor da venda não confere com a transação TEF persistida'
    };
  }
  if (transacao.venda_id != null && String(transacao.venda_id) !== String(opcoes.vendaId || transacao.venda_id)) {
    return {
      novaCobranca: false,
      reutilizar: false,
      preservar: true,
      erro: 'A transação TEF já está vinculada a outra venda'
    };
  }
  const reconciliada = transacao.reconciliada === true
    || transacao.reconciliacaoConcluida === true
    || (String(transacao.status || '').toLowerCase() === 'aprovado'
      && transacao.payload_retorno?.reconciliacao?.financialState === 'CONFIRMED_SUCCESS');
  if (estado === ESTADOS.CONFIRMED_SUCCESS && (String(transacao.status || '').toLowerCase() !== 'aprovado' || !reconciliada)) {
    return {
      novaCobranca: false,
      reutilizar: false,
      preservar: true,
      estado: 'APROVACAO_PENDENTE_DE_VENDA',
      erro: 'A aprovação TEF ainda não está reconciliada para fechar a venda'
    };
  }
  if ((estado === ESTADOS.CONFIRMED_SUCCESS && reconciliada) || (transacao.venda_id != null && estado === ESTADOS.VENDA_VINCULADA && String(transacao.venda_id) === String(opcoes.vendaId || ''))) {
    return {
      novaCobranca: false,
      reutilizar: true,
      preservar: true,
      estado: transacao.venda_id != null ? ESTADOS.VENDA_VINCULADA : 'APROVACAO_PENDENTE_DE_VENDA',
      transacaoId: String(transacao.id),
      nsu: transacao.nsu || null,
      autorizacao: transacao.autorizacao || null
    };
  }
  if (estado === ESTADOS.VENDA_VINCULADA && opcoes.vendaId != null && String(transacao.venda_id) === String(opcoes.vendaId)) {
    return {
      novaCobranca: false,
      reutilizar: true,
      preservar: true,
      transacaoId: String(transacao.id),
      nsu: transacao.nsu || null,
      autorizacao: transacao.autorizacao || null
    };
  }
  return {
    novaCobranca: false,
    reutilizar: false,
    preservar: true,
    erro: 'Resultado TEF ainda indefinido; nova cobrança bloqueada'
  };
}

function concluirVinculoVenda(aprovacao, vendaOk, vendaId) {
  if (!vendaOk) {
    return {
      estado: aprovacao.estado || ESTADOS.CONFIRMED_SUCCESS,
      venda_id: null,
      preservada: true,
      novaCobranca: false,
      liberarLease: false
    };
  }
  transicionar(aprovacao.estado || ESTADOS.CONFIRMED_SUCCESS, ESTADOS.VENDA_VINCULADA);
  return {
    estado: ESTADOS.VENDA_VINCULADA,
    venda_id: vendaId,
    preservada: true,
    novaCobranca: false,
    liberarLease: aprovacao.reconciliada === true
  };
}

function repetirPostVenda(vendas, chave) {
  const existente = (vendas || []).find((venda) => venda && venda.idempotency_key === chave);
  if (!existente) return { criar: true, novaCobranca: false };
  return { criar: false, venda: existente, novaCobranca: false, duplicada: false };
}

function reservarTerminal(estado = {}) {
  if (estado.ocupado || estado.financeiroIndefinido) {
    return { ok: false, novaCobranca: false, liberarLease: false };
  }
  return { ok: true, ocupado: true, novaCobranca: true };
}

function persistirSeHostDisponivel(registro, hostDisponivel, persistir) {
  if (!hostDisponivel) return { persistiu: false, registro };
  return { persistiu: true, registro: persistir(registro) };
}

module.exports = {
  ESTADOS,
  TRANSICOES,
  transicaoPermitida,
  transicionar,
  estadoAtual,
  marcarTimeout,
  aplicarResultadoTardio,
  decidirConsumoTef,
  concluirVinculoVenda,
  repetirPostVenda,
  reservarTerminal,
  persistirSeHostDisponivel
};
