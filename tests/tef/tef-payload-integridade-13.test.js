'use strict';

const assert = require('node:assert/strict');
const { test, beforeEach, afterEach } = require('node:test');
const {
  ESTADO_INTEGRIDADE,
  CODIGO_PAYLOAD_INDECIFRAVEL,
  TIPO_LOG_AUDITORIA,
  RESULTADO_AUDITORIA,
  ehPayloadIndecifravel,
  exigirPayloadFinanceiroLegivel,
  extrairPayloadFinanceiroOuNulo,
  registrarFalhaDescriptografia,
  montarLinhaPayloadIndecifravel,
  definirEmissorAuditoriaPayloadIndecifravel,
  definirConsultaPersistenteAuditoriaPayloadIndecifravel,
  limparDedupAuditoriaPayloadIndecifravel
} = require('../../backend/services/tef/tefPayloadIntegridade');
const {
  construirRelatorioOperacoesExternas
} = require('../../backend/services/tef/tefExternalOperationRecovery');
const { criarTefExternalOperationGuard } = require('../../backend/services/tef/tefExternalOperationGuard');
const { lerPayloadTransacao } = require('../../backend/services/tef/tefAdapterCiclo');

beforeEach(() => {
  limparDedupAuditoriaPayloadIndecifravel();
  definirEmissorAuditoriaPayloadIndecifravel(null);
  definirConsultaPersistenteAuditoriaPayloadIndecifravel(null);
});

afterEach(() => {
  limparDedupAuditoriaPayloadIndecifravel();
  definirEmissorAuditoriaPayloadIndecifravel(null);
  definirConsultaPersistenteAuditoriaPayloadIndecifravel(null);
});

test('payload ilegível não é considerado payload financeiro válido', () => {
  const linha = montarLinhaPayloadIndecifravel(
    { id: 9, status: 'pendente', payload_retorno: 'cipher-fake', idempotency_key: 'k1' },
    { code: 'TEF_CRYPTO_DECRYPTION_FAILED' },
    'teste'
  );
  assert.equal(linha.payloadIndecifravel, true);
  assert.equal(linha.integridadePayload, ESTADO_INTEGRIDADE.INDECIFRAVEL);
  assert.equal(linha.payload_retorno, null);
  assert.equal(extrairPayloadFinanceiroOuNulo(linha), null);
  assert.equal(ehPayloadIndecifravel(linha), true);
  // Não embute financialState sintético no payload_retorno
  assert.notEqual(linha.payload_retorno && linha.payload_retorno.financialState, 'UNKNOWN');
});

test('payload válido permanece legível', () => {
  const linha = {
    id: 3,
    status: 'aprovado',
    payload_retorno: { financialState: 'CONFIRMED_SUCCESS', persistencia: { fingerprint: 'abc' } },
    integridadePayload: ESTADO_INTEGRIDADE.LEGIVEL
  };
  assert.equal(ehPayloadIndecifravel(linha), false);
  assert.deepEqual(extrairPayloadFinanceiroOuNulo(linha).financialState, 'CONFIRMED_SUCCESS');
  assert.equal(lerPayloadTransacao(linha).financialState, 'CONFIRMED_SUCCESS');
});

test('exigirPayloadFinanceiroLegivel bloqueia FINALIZE/captura/estorno/reconciliação', () => {
  const linha = montarLinhaPayloadIndecifravel(
    { id: 1, status: 'aprovado', payload_retorno: 'x' },
    { code: 'TEF_CRYPTO_DECRYPTION_FAILED' },
    'obterTransacaoPorId'
  );
  for (const op of ['TX_FINALIZE', 'captura', 'estorno', 'reconciliarResultadoTardio']) {
    assert.throws(
      () => exigirPayloadFinanceiroLegivel(linha, op),
      (err) => err && err.code === CODIGO_PAYLOAD_INDECIFRAVEL
    );
  }
});

test('lerPayloadTransacao preserva marcador de integridade (13A: não vira {})', () => {
  const linha = {
    id: 1,
    payloadIndecifravel: true,
    payload_retorno: { financialState: 'CONFIRMED_SUCCESS', payloadIndecifravel: true }
  };
  const lido = lerPayloadTransacao(linha);
  assert.notDeepEqual(lido, {});
  assert.equal(lido.payloadIndecifravel, true);
  assert.equal(lido.financialState, undefined);
});

test('pendências externas continuam bloqueadas com _payloadError', () => {
  const report = construirRelatorioOperacoesExternas(
    [{
      id: 42,
      status: 'pendente',
      provedor: 'DESTAXA',
      payload_retorno: null,
      _payloadError: 'TEF_CRYPTO_DECRYPTION_FAILED',
      payloadIndecifravel: true
    }],
    []
  );
  assert.equal(report.inconsistencias[0].codigo, 'TEF_EXTERNAL_OPERATION_PAYLOAD_UNREADABLE');
  assert.equal(report.pendencias.some((p) => p.codigo === 'TEF_EXTERNAL_OPERATION_PAYLOAD_UNREADABLE'), true);
});

test('guard externo recusa iniciar com payload indecifrável', async () => {
  const repo = {
    obterTransacaoPorId(id, cb) {
      cb(null, {
        id,
        status: 'aprovado',
        payloadIndecifravel: true,
        payload_retorno: null,
        _payloadError: 'TEF_CRYPTO_DECRYPTION_FAILED',
        payload_retorno_criptografado: 'cipher'
      });
    },
    listarEventosOperacaoExterna(_id, cb) { cb(null, []); },
    atualizarTransacaoComLog() {
      throw new Error('não deveria atualizar');
    }
  };
  const guard = criarTefExternalOperationGuard(repo);
  await assert.rejects(
    () => guard.iniciar(7, 'cancelamento', {
      evento: { tipo: 'CANCELAMENTO_INICIO', mensagem: 'x' }
    }),
    (err) => err && err.code === CODIGO_PAYLOAD_INDECIFRAVEL
  );
});

test('falha gera trilha de auditoria estruturada sem ciphertext', async () => {
  const emits = [];
  definirEmissorAuditoriaPayloadIndecifravel((transacaoId, tipo, mensagem, payload, cb) => {
    emits.push({ transacaoId, tipo, mensagem, payload });
    if (typeof cb === 'function') cb(null, 1);
  });
  const r = registrarFalhaDescriptografia({
    transacaoId: 11,
    codigoFalha: 'TEF_CRYPTO_DECRYPTION_FAILED',
    origemConsulta: 'listarTransacoesPendentes',
    idempotencyKey: 'abc'
  });
  assert.equal(r.resultado, RESULTADO_AUDITORIA.PENDENTE);
  assert.equal(r.registrado, false);
  assert.equal(r.persistenciaConfirmada, false);
  const final = await r.promise;
  assert.equal(final.resultado, RESULTADO_AUDITORIA.PERSISTIDA);
  assert.equal(final.registrado, true);
  assert.equal(emits.length, 1);
  assert.equal(emits[0].tipo, TIPO_LOG_AUDITORIA);
  assert.equal(emits[0].transacaoId, 11);
  assert.equal(emits[0].payload.integridadePayload, ESTADO_INTEGRIDADE.INDECIFRAVEL);
  assert.equal(emits[0].payload.codigoFalha, 'TEF_CRYPTO_DECRYPTION_FAILED');
  assert.equal(emits[0].payload.origemConsulta, 'listarTransacoesPendentes');
  assert.ok(emits[0].payload.correlacaoId);
  assert.equal(emits[0].payload.ciphertext, undefined);
  assert.equal(emits[0].payload.chave, undefined);
  assert.equal(emits[0].payload.plaintext, undefined);
});

test('leituras repetidas não duplicam auditoria (dedup)', async () => {
  const emits = [];
  definirEmissorAuditoriaPayloadIndecifravel((...args) => {
    emits.push(args);
    const cb = args[4];
    if (typeof cb === 'function') cb(null, 1);
  });
  const a = registrarFalhaDescriptografia({
    transacaoId: 5,
    codigoFalha: 'TEF_CRYPTO_DECRYPTION_FAILED',
    origemConsulta: 'obterTransacaoPorId'
  });
  assert.equal(a.resultado, RESULTADO_AUDITORIA.PENDENTE);
  const aFinal = await a.promise;
  assert.equal(aFinal.resultado, RESULTADO_AUDITORIA.PERSISTIDA);
  const b = registrarFalhaDescriptografia({
    transacaoId: 5,
    codigoFalha: 'TEF_CRYPTO_DECRYPTION_FAILED',
    origemConsulta: 'obterTransacaoPorId'
  });
  assert.equal(b.resultado, RESULTADO_AUDITORIA.JA_EXISTENTE);
  assert.equal(b.registrado, false);
  assert.equal(b.deduplicado, true);
  assert.equal(b.persistenciaConfirmada, true);
  assert.equal(a.correlacaoId, b.correlacaoId);
  assert.equal(emits.length, 1);
});

test('origens distintas geram auditorias distintas (correlação)', async () => {
  const emits = [];
  definirEmissorAuditoriaPayloadIndecifravel((...args) => {
    emits.push(args);
    const cb = args[4];
    if (typeof cb === 'function') cb(null, 1);
  });
  const a = registrarFalhaDescriptografia({
    transacaoId: 5,
    codigoFalha: 'TEF_CRYPTO_DECRYPTION_FAILED',
    origemConsulta: 'listarTransacoesPendentes'
  });
  const b = registrarFalhaDescriptografia({
    transacaoId: 5,
    codigoFalha: 'TEF_CRYPTO_DECRYPTION_FAILED',
    origemConsulta: 'listarTransacoesFinalizadas'
  });
  await Promise.all([a.promise, b.promise]);
  assert.equal(emits.length, 2);
});

test('montarLinha preserva ciphertext criptografado sem expor em payload_retorno', async () => {
  const emits = [];
  definirEmissorAuditoriaPayloadIndecifravel((...a) => {
    emits.push(a);
    const cb = a[4];
    if (typeof cb === 'function') cb(null, 1);
  });
  const linha = montarLinhaPayloadIndecifravel(
    { id: 2, status: 'pendente', payload_retorno: 'BLOB_SECRETO_NAO_LOGAR' },
    { code: 'TEF_CRYPTO_DECRYPTION_FAILED' },
    'decodificar'
  );
  assert.equal(linha.payload_retorno, null);
  assert.equal(linha.payload_retorno_criptografado, 'BLOB_SECRETO_NAO_LOGAR');
  assert.equal(linha._auditoriaPayloadIndecifravel.resultado, RESULTADO_AUDITORIA.PENDENTE);
  await linha._auditoriaPayloadIndecifravel.promise;
  assert.ok(!JSON.stringify(emits).includes('BLOB_SECRETO_NAO_LOGAR'));
});
