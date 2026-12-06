'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  analisarEstadoFinanceiroPersistido,
  exigirFonteEvidenciaVerificavel,
  obterPayloadFinanceiro,
  reconciliarNoBanco,
  validarLinhaElegivel,
  validarPedido
} = require('../../backend/services/tef/tefInexistentReconciliationService');

function pedido(overrides = {}) {
  return {
    transacaoId: 3201,
    identidade: {
      provedor: 'DESTAXA',
      tipo: 'pix_tef',
      valor: 1,
      idempotency_key: 'pix-op-3201',
      codigo_transacao: 'op-3201'
    },
    operador: { id: 7, nome: 'Operador autorizado' },
    justificativa: 'Consulta formal confirmou ausência de transação.',
    evidencia: {
      origem: 'ADQUIRENTE',
      referencia: 'protocolo-8842',
      resumo: 'Consulta da adquirente sem registro de transação.',
      inexistenciaConfirmada: true
    },
    confirmacao_explicita: true,
    confirmacao_explicita_inexistencia: true,
    ...overrides
  };
}

function linha(overrides = {}) {
  return {
    id: 3201,
    status: 'pendente',
    provedor: 'DESTAXA',
    tipo: 'pix_tef',
    valor: 1,
    venda_id: null,
    nsu: null,
    autorizacao: null,
    idempotency_key: 'pix-op-3201',
    codigo_transacao: 'op-3201',
    comprovante_cliente: null,
    comprovante_estabelecimento: null,
    ...overrides
  };
}

test('declaração e confirmação do operador não substituem uma fonte oficial', () => {
  assert.doesNotThrow(() => validarPedido(pedido()));
  assert.throws(
    () => exigirFonteEvidenciaVerificavel(),
    { code: 'TEF_INEXISTENT_FONTE_EVIDENCIA_INDISPONIVEL' }
  );
});

test('reconciliação falha antes de validar ou acessar a conexão do banco', () => {
  assert.throws(
    () => reconciliarNoBanco(null, pedido()),
    { code: 'TEF_INEXISTENT_FONTE_EVIDENCIA_INDISPONIVEL' }
  );
});

test('estado pendente e UNKNOWN permanecem inconclusivos, nunca INEXISTENT', () => {
  const estado = analisarEstadoFinanceiroPersistido(linha(), {
    financialState: 'UNKNOWN',
    resultadoTardio: { financialState: 'UNKNOWN' }
  });

  assert.equal(estado.financialState, 'UNKNOWN');
  assert.equal(estado.exigeProvaExternaVerificavel, true);
  assert.deepEqual(estado.estadosObservados, ['UNKNOWN', 'UNKNOWN']);
});

test('resultado financeiro terminal contraditório bloqueia reconciliação', () => {
  for (const financialState of [
    'CONFIRMED_SUCCESS',
    'CONFIRMED_DENIED',
    'CANCELLED',
    'INEXISTENT'
  ]) {
    assert.throws(
      () => analisarEstadoFinanceiroPersistido(linha(), { financialState }),
      { code: 'TEF_INEXISTENT_ESTADO_FINANCEIRO_CONTRADITORIO' }
    );
  }
});

test('status terminal localizado também é tratado como contraditório', () => {
  assert.throws(
    () => analisarEstadoFinanceiroPersistido(linha(), { status: 'aprovado' }),
    { code: 'TEF_INEXISTENT_ESTADO_FINANCEIRO_CONTRADITORIO' }
  );
});

test('resposta financeira persistida impede inferir inexistência', () => {
  assert.throws(
    () => analisarEstadoFinanceiroPersistido(linha({ codigo_resposta: '00' }), null),
    { code: 'TEF_INEXISTENT_RESPOSTA_FINANCEIRA_PRESENTE' }
  );
});

test('payload criptografado ilegível bloqueia a verificação financeira', () => {
  assert.throws(
    () => obterPayloadFinanceiro(linha({ payload_retorno: 'ciphertext' }), {
      descriptografarObjeto() {
        throw new Error('chave indisponível');
      }
    }),
    { code: 'TEF_INEXISTENT_PAYLOAD_INDISPONIVEL' }
  );
});

test('NSU, autorização ou comprovante impedem classificar como inexistente', () => {
  const pedidoValidado = validarPedido(pedido());
  for (const dadosFinanceiros of [
    { nsu: '12345' },
    { autorizacao: 'A1' },
    { comprovante_cliente: 'comprovante' }
  ]) {
    assert.throws(
      () => validarLinhaElegivel(linha(dadosFinanceiros), pedidoValidado),
      { code: 'TEF_INEXISTENT_EVIDENCIA_FINANCEIRA_PRESENTE' }
    );
  }
});

test('transação aprovada não é elegível para esta reconciliação', () => {
  assert.throws(
    () => validarLinhaElegivel(linha({ status: 'aprovado' }), validarPedido(pedido())),
    { code: 'TEF_INEXISTENT_ESTADO_INVALIDO' }
  );
});

test('evidência com origem não reconhecida é recusada como entrada inválida', () => {
  assert.throws(
    () => validarPedido(pedido({
      evidencia: {
        origem: 'LOG_LOCAL',
        referencia: 'ref-1',
        resumo: 'Log local não comprova estado na adquirente.',
        inexistenciaConfirmada: true
      }
    })),
    { code: 'TEF_INEXISTENT_EVIDENCIA_INVALIDA' }
  );
});
