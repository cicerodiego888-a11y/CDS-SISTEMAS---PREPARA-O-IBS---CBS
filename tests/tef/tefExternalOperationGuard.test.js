'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { criarTefExternalOperationGuard } = require('../../backend/services/tef/tefExternalOperationGuard');

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function criarRepositoryFalso({ status = 'aprovado', payload = {}, eventos = [] } = {}) {
  let linha = {
    id: 42,
    status,
    payload_retorno: clone(payload),
    payload_retorno_criptografado: JSON.stringify(payload)
  };
  const logs = [];
  let atualizacoes = 0;

  return {
    logs,
    get atualizacoes() {
      return atualizacoes;
    },
    obterTransacaoPorId(id, callback) {
      callback(null, String(id) === String(linha.id) ? clone(linha) : null);
    },
    listarEventosOperacaoExterna(_id, callback) {
      callback(null, clone(eventos));
    },
    async atualizarTransacaoComLog(id, dados, condicoes, novosEventos) {
      if (String(id) !== String(linha.id)
        || linha.status !== condicoes.statusEsperado
        || linha.payload_retorno_criptografado !== condicoes.payloadEsperado) {
        const error = new Error('conflict');
        error.code = 'TEF_TRANSACAO_CONCORRENTE';
        throw error;
      }
      atualizacoes += 1;
      linha = {
        ...linha,
        status: dados.status,
        payload_retorno: clone(dados.payload_retorno),
        payload_retorno_criptografado: JSON.stringify(dados.payload_retorno)
      };
      logs.push(...clone(novosEventos));
      return { changes: 1 };
    }
  };
}

const eventoInicio = {
  tipo: 'CANCELAMENTO_INICIO',
  mensagem: 'Reservado antes do provedor'
};

test('marcador de operação bloqueia nova solicitação após resultado UNKNOWN', async () => {
  const repository = criarRepositoryFalso();
  const guard = criarTefExternalOperationGuard(repository);
  const reserva = await guard.iniciar(42, 'cancelamento', {
    evento: eventoInicio,
    statusEsperado: 'aprovado'
  });

  await guard.transicionar(42, 'cancelamento', reserva.operationId, {
    state: 'UNKNOWN',
    evento: {
      tipo: 'CANCELAMENTO_ERRO',
      mensagem: 'Resultado não confirmado'
    }
  });

  await assert.rejects(
    guard.iniciar(42, 'cancelamento', { evento: eventoInicio }),
    (error) => error.code === 'TEF_EXTERNAL_OPERATION_PENDING'
      && error.retryAllowed === false
      && error.financialState === 'UNKNOWN'
  );
  assert.equal(repository.atualizacoes, 2);
  assert.deepEqual(repository.logs.map((item) => item.tipo), [
    'CANCELAMENTO_INICIO',
    'CANCELAMENTO_ERRO'
  ]);
});

test('histórico legado de tentativa externa bloqueia nova chamada', async () => {
  const repository = criarRepositoryFalso({
    eventos: [{ id: 7, tipo: 'CANCELAMENTO_INICIO', payload: '{}' }]
  });
  const guard = criarTefExternalOperationGuard(repository);

  await assert.rejects(
    guard.iniciar(42, 'cancelamento', { evento: eventoInicio }),
    (error) => error.code === 'TEF_EXTERNAL_OPERATION_LEGACY_PENDING'
  );
  assert.equal(repository.atualizacoes, 0);
});

test('histórico indisponível bloqueia a operação sem atualizar a transação', async () => {
  const repository = criarRepositoryFalso();
  repository.listarEventosOperacaoExterna = undefined;
  const guard = criarTefExternalOperationGuard(repository);

  await assert.rejects(
    guard.iniciar(42, 'cancelamento', { evento: eventoInicio }),
    (error) => error.code === 'TEF_EXTERNAL_OPERATION_HISTORY_UNAVAILABLE'
  );
  assert.equal(repository.atualizacoes, 0);
});

test('solicitações simultâneas produzem no máximo uma reserva durável', async () => {
  const repository = criarRepositoryFalso();
  const guard = criarTefExternalOperationGuard(repository);
  const tentativas = await Promise.allSettled([
    guard.iniciar(42, 'cancelamento', { evento: eventoInicio }),
    guard.iniciar(42, 'cancelamento', { evento: eventoInicio })
  ]);

  assert.equal(tentativas.filter((item) => item.status === 'fulfilled').length, 1);
  assert.equal(tentativas.filter((item) => item.status === 'rejected').length, 1);
  assert.equal(repository.atualizacoes, 1);
  assert.equal(repository.logs.length, 1);
});

test('reconciliação e evento de estado usam uma única atualização composta', async () => {
  const repository = criarRepositoryFalso({ status: 'pendente' });
  const guard = criarTefExternalOperationGuard(repository);
  const reserva = await guard.iniciar(42, 'reconciliacaoNativeHost', {
    evento: {
      tipo: 'TEF_RECONCILIACAO_RELEASE_INICIADO',
      mensagem: 'RELEASE reservado'
    },
    statusEsperado: 'pendente'
  });

  await guard.transicionar(42, 'reconciliacaoNativeHost', reserva.operationId, {
    state: 'RELEASE_PERSISTED',
    status: 'aprovado',
    evento: {
      tipo: 'TEF_RECONCILIACAO_LIBERADA',
      mensagem: 'RELEASE persistido'
    }
  });

  assert.equal(repository.atualizacoes, 2);
  assert.equal(repository.logs.length, 2);
  assert.equal(repository.logs[1].tipo, 'TEF_RECONCILIACAO_LIBERADA');
});
