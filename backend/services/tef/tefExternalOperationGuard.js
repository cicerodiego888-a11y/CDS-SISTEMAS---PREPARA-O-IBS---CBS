'use strict';

const crypto = require('crypto');
const defaultRepository = require('./tefRepository');
const {
  ehPayloadIndecifravel,
  criarErroPayloadIndecifravel
} = require('./tefPayloadIntegridade');

const HISTORICO_LEGADO_POR_OPERACAO = Object.freeze({
  cancelamento: new Set([
    'CANCELAMENTO_INICIO',
    'CANCELAMENTO_NAO_CONFIRMADO',
    'CANCELAMENTO_ERRO',
    'CANCELAMENTO_RETORNO',
    'REVERSAO_INICIO',
    'REVERSAO_NAO_CONFIRMADA',
    'REVERSAO_ERRO',
    'REVERSAO_SUCESSO'
  ]),
  reconciliacaoNativeHost: new Set([
    'TEF_RECONCILIACAO_RELEASE_INICIADO',
    'TEF_RECONCILIACAO_RELEASE_UNKNOWN',
    'TEF_RECONCILIACAO_LIBERADA',
    'TEF_RECONCILIACAO_COMMIT_CONFIRMADO'
  ])
});

function criarErro(codigo, mensagem) {
  const error = new Error(mensagem);
  error.code = codigo;
  error.retryAllowed = false;
  error.financialState = 'UNKNOWN';
  return error;
}

function obterTransacao(repository, id) {
  return new Promise((resolve, reject) => {
    repository.obterTransacaoPorId(id, (error, row) => {
      if (error) return reject(error);
      if (!row) {
        return reject(criarErro(
          'TEF_TRANSACAO_NAO_ENCONTRADA',
          `Transação TEF ${id} não encontrada para a operação externa`
        ));
      }
      resolve(row);
    });
  });
}

function listarEventos(repository, id) {
  if (typeof repository.listarEventosOperacaoExterna !== 'function') {
    return Promise.reject(criarErro(
      'TEF_EXTERNAL_OPERATION_HISTORY_UNAVAILABLE',
      'Histórico de operações externas indisponível; nova chamada bloqueada'
    ));
  }
  return new Promise((resolve, reject) => {
    repository.listarEventosOperacaoExterna(id, (error, eventos) => {
      if (error) return reject(error);
      resolve(eventos || []);
    });
  });
}

function opcoesPayload(row) {
  const payload = row.payload_retorno && typeof row.payload_retorno === 'object'
    ? { ...row.payload_retorno }
    : {};
  const operacoes = payload.tefExternalOperations
    && typeof payload.tefExternalOperations === 'object'
    ? { ...payload.tefExternalOperations }
    : {};
  return { payload, operacoes };
}

function criarTefExternalOperationGuard(repository = defaultRepository) {
  async function iniciar(transacaoId, chave, {
    evento,
    statusEsperado,
    detalhes = {}
  } = {}) {
    const row = await obterTransacao(repository, transacaoId);
    if (ehPayloadIndecifravel(row)) {
      throw criarErroPayloadIndecifravel(chave || 'operacao_externa', transacaoId);
    }
    if (statusEsperado && row.status !== statusEsperado) {
      throw criarErro(
        'TEF_EXTERNAL_OPERATION_STATUS_DIVERGENTE',
        `Operação externa recusada; status atual=${row.status}`
      );
    }

    const { payload, operacoes } = opcoesPayload(row);
    if (operacoes[chave]) {
      throw criarErro(
        'TEF_EXTERNAL_OPERATION_PENDING',
        `Operação externa ${chave} já foi iniciada; reconciliação segura obrigatória`
      );
    }

    const eventosLegados = (await listarEventos(repository, transacaoId))
      .filter((item) => HISTORICO_LEGADO_POR_OPERACAO[chave]?.has(item.tipo));
    if (eventosLegados.length) {
      throw criarErro(
        'TEF_EXTERNAL_OPERATION_LEGACY_PENDING',
        'Há histórico externo sem marcador durável; nova chamada bloqueada para reconciliação'
      );
    }

    const operationId = crypto.randomBytes(16).toString('hex');
    const iniciadoEm = new Date().toISOString();
    const marker = {
      operationId,
      state: 'IN_PROGRESS',
      iniciadoEm,
      detalhes
    };
    payload.tefExternalOperations = {
      ...operacoes,
      [chave]: marker
    };

    await repository.atualizarTransacaoComLog(transacaoId, {
      status: row.status,
      payload_retorno: payload
    }, {
      statusEsperado: row.status,
      payloadEsperado: row.payload_retorno_criptografado,
      exigirUmaLinha: true
    }, [{
      tipo: evento.tipo,
      mensagem: evento.mensagem,
      payload: {
        transactionId: String(transacaoId),
        operationId,
        state: marker.state,
        ...detalhes
      }
    }]);

    return { operationId, marker, transaction: await obterTransacao(repository, transacaoId) };
  }

  async function transicionar(transacaoId, chave, operationId, {
    estadoAnterior = 'IN_PROGRESS',
    state,
    status,
    dados = {},
    campos = {},
    payloadPatch = {},
    evento
  } = {}) {
    const row = await obterTransacao(repository, transacaoId);
    if (ehPayloadIndecifravel(row)) {
      throw criarErroPayloadIndecifravel(chave || 'operacao_externa_transicao', transacaoId);
    }
    const { payload: payloadAtual, operacoes } = opcoesPayload(row);
    const atual = operacoes[chave];
    if (!atual || atual.operationId !== operationId) {
      throw criarErro(
        'TEF_EXTERNAL_OPERATION_ID_DIVERGENTE',
        `Marcador durável da operação externa ${chave} não corresponde`
      );
    }
    if (atual.state === state) {
      return { idempotente: true, marker: atual, transaction: row };
    }
    const estadosAceitos = Array.isArray(estadoAnterior) ? estadoAnterior : [estadoAnterior];
    if (!estadosAceitos.includes(atual.state)) {
      throw criarErro(
        'TEF_EXTERNAL_OPERATION_STATE_DIVERGENTE',
        `Transição externa recusada: ${atual.state} -> ${state}`
      );
    }

    const marker = {
      ...atual,
      ...dados,
      state,
      atualizadoEm: new Date().toISOString()
    };
    const payload = { ...payloadAtual, ...payloadPatch };
    payload.tefExternalOperations = { ...operacoes, [chave]: marker };
    const update = {
      ...campos,
      status: status || row.status,
      payload_retorno: payload
    };

    await repository.atualizarTransacaoComLog(transacaoId, update, {
      statusEsperado: row.status,
      payloadEsperado: row.payload_retorno_criptografado,
      exigirUmaLinha: true
    }, [{
      tipo: evento.tipo,
      mensagem: evento.mensagem,
      payload: {
        transactionId: String(transacaoId),
        operationId,
        state,
        ...dados,
        ...(evento.payload || {})
      }
    }]);

    return { marker, transaction: await obterTransacao(repository, transacaoId) };
  }

  return { iniciar, transicionar };
}

module.exports = { criarTefExternalOperationGuard };
