'use strict';

const assert = require('node:assert/strict');
const { test, beforeEach, afterEach } = require('node:test');
const {
  ESTADO_INTEGRIDADE,
  CODIGO_PAYLOAD_INDECIFRAVEL,
  RESULTADO_AUDITORIA,
  ehPayloadIndecifravel,
  ehMarcadorLeituraIndecifravel,
  extrairPayloadFinanceiroOuNulo,
  registrarFalhaDescriptografia,
  definirEmissorAuditoriaPayloadIndecifravel,
  definirConsultaPersistenteAuditoriaPayloadIndecifravel,
  limparDedupAuditoriaPayloadIndecifravel,
  hidratarDedupAuditoriaPayloadIndecifravel
} = require('../../backend/services/tef/tefPayloadIntegridade');
const {
  lerPayloadTransacao,
  mesclarPayloadPreservandoIdentidade,
  hidratarTransacaoParaCiclo,
  extrairIdentidadeTransacao
} = require('../../backend/services/tef/tefAdapterCiclo');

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

test('lerPayloadTransacao não converte ilegível em {} silencioso', () => {
  const linha = {
    id: 1,
    status: 'pendente',
    payloadIndecifravel: true,
    _payloadError: 'TEF_CRYPTO_DECRYPTION_FAILED',
    payload_retorno: null
  };
  const lido = lerPayloadTransacao(linha);
  assert.notDeepEqual(lido, {});
  assert.equal(ehMarcadorLeituraIndecifravel(lido), true);
  assert.equal(lido.payloadIndecifravel, true);
  assert.equal(lido.integridadePayload, ESTADO_INTEGRIDADE.INDECIFRAVEL);
  assert.equal(extrairPayloadFinanceiroOuNulo({ ...linha, payload_retorno: lido }), null);
});

test('payload válido em lerPayloadTransacao permanece intacto', () => {
  const linha = {
    id: 2,
    payload_retorno: { financialState: 'CONFIRMED_SUCCESS', continuidade: { x: 1 } }
  };
  const lido = lerPayloadTransacao(linha);
  assert.equal(lido.financialState, 'CONFIRMED_SUCCESS');
  assert.equal(lido.continuidade.x, 1);
  assert.equal(ehMarcadorLeituraIndecifravel(lido), false);
});

test('mesclar/hidratar/identidade bloqueiam ilegível', () => {
  const marcador = lerPayloadTransacao({
    id: 3,
    payloadIndecifravel: true,
    _payloadError: 'TEF_CRYPTO_DECRYPTION_FAILED'
  });
  assert.throws(
    () => mesclarPayloadPreservandoIdentidade({ a: 1 }, marcador),
    (err) => err && err.code === CODIGO_PAYLOAD_INDECIFRAVEL
  );
  const hidratada = hidratarTransacaoParaCiclo({
    id: 3,
    provedor: 'destaxa',
    payloadIndecifravel: true,
    payload_retorno: null
  });
  assert.equal(hidratada.payload_retorno, null);
  assert.equal(hidratada.payloadIndecifravel, true);
  const id = extrairIdentidadeTransacao({
    id: 3,
    provedor: 'destaxa',
    payloadIndecifravel: true
  });
  assert.equal(id.ok, false);
  assert.equal(id.codigo, CODIGO_PAYLOAD_INDECIFRAVEL);
});

test('dedup concorrente compartilha correlacaoId (inflight)', async () => {
  const emits = [];
  definirEmissorAuditoriaPayloadIndecifravel((...args) => {
    emits.push(args);
    const cb = args[4];
    if (typeof cb === 'function') setImmediate(() => cb(null, 1));
  });
  const a = registrarFalhaDescriptografia({
    transacaoId: 77,
    codigoFalha: 'TEF_CRYPTO_DECRYPTION_FAILED',
    origemConsulta: 'obterTransacaoPorId'
  });
  const b = registrarFalhaDescriptografia({
    transacaoId: 77,
    codigoFalha: 'TEF_CRYPTO_DECRYPTION_FAILED',
    origemConsulta: 'obterTransacaoPorId'
  });
  assert.equal(a.correlacaoId, b.correlacaoId);
  assert.equal(a.resultado, RESULTADO_AUDITORIA.PENDENTE);
  assert.equal(b.resultado, RESULTADO_AUDITORIA.PENDENTE);
  assert.equal(b.camada, 'inflight');
  const [fa, fb] = await Promise.all([a.promise, b.promise]);
  assert.equal(fa.resultado, RESULTADO_AUDITORIA.PERSISTIDA);
  assert.equal(fb.resultado, RESULTADO_AUDITORIA.PERSISTIDA);
  assert.equal(emits.length, 1);
});

test('dedup sobrevive reinício via hidratação (simula tef_logs)', async () => {
  const store = [];
  definirEmissorAuditoriaPayloadIndecifravel((id, tipo, msg, payload, cb) => {
    store.push({ transacaoId: id, tipo, payload });
    if (typeof cb === 'function') cb(null, 1);
  });
  definirConsultaPersistenteAuditoriaPayloadIndecifravel(async (id, codigo, origem) => {
    const hit = store.find((s) => String(s.transacaoId) === String(id)
      && s.payload.codigoFalha === codigo
      && s.payload.origemConsulta === origem);
    return hit
      ? { disponivel: true, existe: true, correlacaoId: hit.payload.correlacaoId }
      : { disponivel: true, existe: false };
  });

  const primeiro = registrarFalhaDescriptografia({
    transacaoId: 88,
    codigoFalha: 'TEF_CRYPTO_DECRYPTION_FAILED',
    origemConsulta: 'listarTransacoesPendentes'
  });
  const primeiroFinal = await primeiro.promise;
  assert.equal(primeiroFinal.resultado, RESULTADO_AUDITORIA.PERSISTIDA);
  assert.equal(store.length, 1);

  limparDedupAuditoriaPayloadIndecifravel();
  hidratarDedupAuditoriaPayloadIndecifravel([{
    transacaoId: 88,
    codigoFalha: 'TEF_CRYPTO_DECRYPTION_FAILED',
    origemConsulta: 'listarTransacoesPendentes',
    correlacaoId: store[0].payload.correlacaoId
  }]);

  const segundo = registrarFalhaDescriptografia({
    transacaoId: 88,
    codigoFalha: 'TEF_CRYPTO_DECRYPTION_FAILED',
    origemConsulta: 'listarTransacoesPendentes'
  });
  assert.equal(segundo.resultado, RESULTADO_AUDITORIA.JA_EXISTENTE);
  assert.equal(segundo.deduplicado, true);
  assert.equal(segundo.persistenciaConfirmada, true);
  assert.equal(segundo.correlacaoId, primeiro.correlacaoId);
  assert.equal(store.length, 1);
});

test('consulta persistente evita reinsert após limpar memória', async () => {
  const store = [];
  definirEmissorAuditoriaPayloadIndecifravel((id, tipo, msg, payload, cb) => {
    store.push({ transacaoId: id, payload });
    if (typeof cb === 'function') cb(null, 1);
  });
  definirConsultaPersistenteAuditoriaPayloadIndecifravel(async (id, codigo, origem) => {
    const hit = store.find((s) => String(s.transacaoId) === String(id)
      && s.payload.codigoFalha === codigo
      && s.payload.origemConsulta === origem);
    return hit
      ? { disponivel: true, existe: true, correlacaoId: hit.payload.correlacaoId }
      : { disponivel: true, existe: false };
  });

  const r1 = registrarFalhaDescriptografia({
    transacaoId: 91,
    codigoFalha: 'TEF_CRYPTO_DECRYPTION_FAILED',
    origemConsulta: 'listarTransacoesFinalizadas'
  });
  assert.equal((await r1.promise).resultado, RESULTADO_AUDITORIA.PERSISTIDA);
  assert.equal(store.length, 1);

  limparDedupAuditoriaPayloadIndecifravel();
  const r2 = registrarFalhaDescriptografia({
    transacaoId: 91,
    codigoFalha: 'TEF_CRYPTO_DECRYPTION_FAILED',
    origemConsulta: 'listarTransacoesFinalizadas'
  });
  assert.equal(r2.resultado, RESULTADO_AUDITORIA.PENDENTE);
  const r2Final = await r2.promise;
  assert.equal(r2Final.resultado, RESULTADO_AUDITORIA.JA_EXISTENTE);
  assert.equal(store.length, 1);
  assert.ok(r2.correlacaoId);
});

test('auditoria não expõe material criptográfico', async () => {
  const emits = [];
  definirEmissorAuditoriaPayloadIndecifravel((...a) => {
    emits.push(a);
    const cb = a[4];
    if (typeof cb === 'function') cb(null, 1);
  });
  const r = registrarFalhaDescriptografia({
    transacaoId: 1,
    codigoFalha: 'TEF_CRYPTO_DECRYPTION_FAILED',
    origemConsulta: 'teste',
    idempotencyKey: 'k'
  });
  await r.promise;
  const raw = JSON.stringify(emits);
  assert.equal(raw.includes('ciphertext'), false);
  assert.equal(raw.includes('TEF_ENCRYPTION_KEY'), false);
  assert.ok(emits.length >= 1);
  assert.ok(!/payload_retorno/.test(JSON.stringify(emits[0][3])));
});
