/**
 * Classificação de estado financeiro da tentativa TEF no PDV.
 * Distingue cancelamento/recusa confirmados de UNKNOWN — sem inventar cobrança.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  root.TefTentativaEstado = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const ESTADOS = Object.freeze({
    NOT_STARTED: 'NOT_STARTED',
    CONFIRMED_CANCELLED: 'CONFIRMED_CANCELLED',
    CONFIRMED_DECLINED: 'CONFIRMED_DECLINED',
    CONFIRMED_SUCCESS: 'CONFIRMED_SUCCESS',
    UNKNOWN: 'UNKNOWN',
    RECOVERY_REQUIRED: 'RECOVERY_REQUIRED',
    IN_PROGRESS: 'IN_PROGRESS'
  });

  function texto(v) {
    return String(v == null ? '' : v).trim();
  }

  function upper(v) {
    return texto(v).toUpperCase();
  }

  function lower(v) {
    return texto(v).toLowerCase();
  }

  /**
   * Classifica a resposta/persistência TEF em estado de tentativa.
   */
  function classificarTentativa(data = {}, meta = {}) {
    if (meta.falhaAntesEnvio === true || data.autorizacaoIniciada === false) {
      return {
        estado: ESTADOS.NOT_STARTED,
        podeNovaCobranca: true,
        preservarEvidencias: false,
        mensagemChave: 'NAO_INICIADO'
      };
    }

    const financialState = upper(data.financialState || data.estadoFinanceiro || '');
    const status = lower(data.status);
    const codigo = upper(data.codigo || data.codigo_resposta);
    const mensagem = lower(data.mensagem || data.error || data.mensagem_resposta);

    // Validação fiscal / regras locais: CRT nunca iniciou — pode tentar de novo.
    if (
      codigo === 'VALIDACAO_FISCAL_FALHOU'
      || codigo.indexOf('TEF_CONTEXTO_') === 0
      || codigo.indexOf('DESTAXA_AMBIENTE_') === 0
      || codigo === 'DESTAXA_PINPAD_NAO_DETECTADO'
      || codigo === 'DESTAXA_PINPAD_COMUNICACAO_FALHOU'
      || /valida[cç][aã]o fiscal falhou/.test(mensagem)
      || /falha de conex[aã]o com o pinpad|pinpad n[aã]o detectado|porta .* ausente/.test(mensagem)
    ) {
      return {
        estado: ESTADOS.NOT_STARTED,
        podeNovaCobranca: true,
        preservarEvidencias: false,
        mensagemChave: 'NAO_INICIADO',
        detalhes: Array.isArray(data.erros) ? data.erros : null
      };
    }
    const aprovado = data.aprovado === true
      || data.sucesso === true
      || status === 'aprovado'
      || financialState === 'CONFIRMED_SUCCESS';

    if (aprovado) {
      return {
        estado: ESTADOS.CONFIRMED_SUCCESS,
        podeNovaCobranca: false,
        preservarEvidencias: true,
        mensagemChave: 'APROVADO'
      };
    }

    // Tentativa encerrada sem captura. Código 09 sozinho não basta:
    // exige status nao_realizada, sem NSU/autorização e fora de UNKNOWN.
    const semCaptura = !texto(data.nsu) && !texto(data.autorizacao);
    if (status === 'nao_realizada'
      && semCaptura
      && data.inconclusivo !== true
      && financialState !== 'UNKNOWN'
      && financialState !== 'PENDING') {
      return {
        estado: ESTADOS.CONFIRMED_DECLINED,
        podeNovaCobranca: true,
        preservarEvidencias: true,
        mensagemChave: 'NAO_REALIZADO'
      };
    }

    // Timeout/aborto do Client (09+078) → UNKNOWN; não liberar nova cobrança.
    if (
      financialState === 'UNKNOWN'
      || data.inconclusivo === true
      || codigo === 'TIMEOUT'
      || codigo === '08'
      || codigo === 'TEF_TIMEOUT_NO_RETRY'
      || codigo === 'DESTAXA_CICLO_INCONCLUSIVO'
      || /tempo de resposta foi excedido|problema de conex[aã]o/.test(mensagem)
    ) {
      return {
        estado: ESTADOS.UNKNOWN,
        podeNovaCobranca: false,
        preservarEvidencias: true,
        mensagemChave: 'DESCONHECIDO'
      };
    }

    // Cancelamento explícito do operador/cliente (03/04). "pelo Client" (09) não basta.
    if (
      financialState === 'CONFIRMED_CANCELLED'
      || financialState === 'CANCELLED'
      || status === 'cancelado'
      || codigo === '03'
      || codigo === '04'
      || codigo === 'TEF_CONFIRMED_CANCELLED'
      || (/cancelad/.test(mensagem)
        && !/pelo client/.test(mensagem)
        && !/tempo de resposta|excedid|conex[aã]o/.test(mensagem))
    ) {
      return {
        estado: ESTADOS.CONFIRMED_CANCELLED,
        podeNovaCobranca: true,
        preservarEvidencias: true,
        mensagemChave: 'CANCELADO'
      };
    }

    if (
      financialState === 'CONFIRMED_DENIED'
      || status === 'negado'
      || status === 'erro'
      || codigo === 'TEF_CONFIRMED_DENIED'
      || codigo === 'TEF_CONFIRMED_DENIED_NO_RETRY'
      || codigo === '03'
      || codigo === '04'
      || codigo === '05'
      || codigo === '09'
      || codigo === '51'
    ) {
      return {
        estado: ESTADOS.CONFIRMED_DECLINED,
        podeNovaCobranca: true,
        preservarEvidencias: true,
        mensagemChave: 'RECUSADO'
      };
    }

    if (
      financialState === 'RECOVERY_REQUIRED'
      || codigo === 'RECOVERY_REQUIRED'
      || data.reconciliationRequired === true
      || data.requerReconciliation === true
    ) {
      return {
        estado: ESTADOS.RECOVERY_REQUIRED,
        podeNovaCobranca: false,
        preservarEvidencias: true,
        mensagemChave: 'RECUPERACAO'
      };
    }

    if (
      data.inconclusivo === true
      || financialState === 'UNKNOWN'
      || status === 'pendente'
      || codigo === 'TIMEOUT'
      || codigo === 'TEF_UNKNOWN'
      || codigo === 'TEF_NETWORK'
      || codigo === 'DESTAXA_CICLO_INCONCLUSIVO'
      || meta.networkError === true
      || meta.httpStatus === 0
    ) {
      return {
        estado: ESTADOS.UNKNOWN,
        podeNovaCobranca: false,
        preservarEvidencias: true,
        mensagemChave: 'DESCONHECIDO'
      };
    }

    if (status === 'pendente' || data.requerContinuacao === true) {
      return {
        estado: ESTADOS.IN_PROGRESS,
        podeNovaCobranca: false,
        preservarEvidencias: true,
        mensagemChave: 'EM_ANDAMENTO'
      };
    }

    // Sem evidência financeira confirmada: não liberar nova cobrança.
    return {
      estado: ESTADOS.UNKNOWN,
      podeNovaCobranca: false,
      preservarEvidencias: true,
      mensagemChave: 'DESCONHECIDO'
    };
  }

  function mensagemOperador(classificacao = {}) {
    switch (classificacao.mensagemChave || classificacao.estado) {
      case 'NAO_INICIADO':
      case ESTADOS.NOT_STARTED:
        return 'Falha de conexão com o PinPad — verifique o cabo/USB e tente novamente.';
      case 'CANCELADO':
      case ESTADOS.CONFIRMED_CANCELLED:
        return 'Pagamento cancelado — você pode tentar outra forma.';
      case 'NAO_REALIZADO':
        return 'Pagamento não realizado. Nenhuma cobrança foi confirmada. A venda foi preservada e você pode tentar novamente.';
      case 'RECUSADO':
      case ESTADOS.CONFIRMED_DECLINED:
        return 'Pagamento recusado — escolha outra forma de pagamento.';
      case 'APROVADO':
      case ESTADOS.CONFIRMED_SUCCESS:
        return 'Pagamento aprovado — concluindo venda.';
      case 'RECUPERACAO':
      case ESTADOS.RECOVERY_REQUIRED:
        return 'Resultado exige recuperação — não tente cobrar novamente; verifique a operação.';
      case 'DESCONHECIDO':
      case ESTADOS.UNKNOWN:
      default:
        return 'Resultado desconhecido — não tente cobrar novamente; verifique a operação.';
    }
  }

  return {
    ESTADOS,
    classificarTentativa,
    mensagemOperador
  };
});
