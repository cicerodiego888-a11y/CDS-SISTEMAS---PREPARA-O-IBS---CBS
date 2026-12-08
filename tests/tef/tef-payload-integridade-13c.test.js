'use strict';

/**
 * DESTAXA-TESTES-13C — Integridade do registro persistente de payload indecifrável.
 * Harness isolado com mocks/fixtures. Não homologa banco oficial.
 */

const assert = require('node:assert/strict');
const { test, beforeEach, afterEach } = require('node:test');
const {
  ESTADO_INTEGRIDADE,
  CODIGO_PAYLOAD_INDECIFRAVEL,
  RESULTADO_AUDITORIA,
  exigirPayloadFinanceiroLegivel,
  registrarFalhaDescriptografia,
  montarLinhaPayloadIndecifravel,
  definirEmissorAuditoriaPayloadIndecifravel,
  definirConsultaPersistenteAuditoriaPayloadIndecifravel,
  limparDedupAuditoriaPayloadIndecifravel,
  hidratarDedupAuditoriaPayloadIndecifravel
} = require('../../backend/services/tef/tefPayloadIntegridade');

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

function emissorOk(store) {
  return (id, tipo, msg, payload, cb) => {
    store.push({ transacaoId: id, tipo, payload });
    if (typeof cb === 'function') cb(null, store.length);
  };
}

function consultaSobreStore(store) {
  return async (id, codigo, origem) => {
    const hit = store.find((s) => String(s.transacaoId) === String(id)
      && s.payload.codigoFalha === codigo
      && s.payload.origemConsulta === origem);
    if (hit) {
      return {
        disponivel: true,
        existe: true,
        correlacaoId: hit.payload.correlacaoId
      };
    }
    return { disponivel: true, existe: false };
  };
}

test('13C-1 primeira ocorrência com gravação confirmada', async () => {
  const store = [];
  definirEmissorAuditoriaPayloadIndecifravel(emissorOk(store));
  const sync = registrarFalhaDescriptografia({
    transacaoId: 101,
    codigoFalha: 'TEF_CRYPTO_DECRYPTION_FAILED',
    origemConsulta: 'obterTransacaoPorId'
  });
  assert.equal(sync.resultado, RESULTADO_AUDITORIA.PENDENTE);
  assert.equal(sync.registrado, false);
  assert.equal(sync.persistenciaConfirmada, false);
  const final = await sync.promise;
  assert.equal(final.resultado, RESULTADO_AUDITORIA.PERSISTIDA);
  assert.equal(final.registrado, true);
  assert.equal(final.persistenciaConfirmada, true);
  assert.equal(store.length, 1);
  assert.equal(store[0].payload.correlacaoId, final.correlacaoId);
});

test('13C-2 ocorrência já existente em tef_logs (mock)', async () => {
  const store = [{
    transacaoId: 102,
    tipo: 'TEF_PAYLOAD_INDECIFRAVEL',
    payload: {
      correlacaoId: 'persistido-abc',
      codigoFalha: 'TEF_CRYPTO_DECRYPTION_FAILED',
      origemConsulta: 'listarTransacoesPendentes',
      integridadePayload: ESTADO_INTEGRIDADE.INDECIFRAVEL
    }
  }];
  let emits = 0;
  definirEmissorAuditoriaPayloadIndecifravel((...a) => {
    emits += 1;
    const cb = a[4];
    if (typeof cb === 'function') cb(null, 1);
  });
  definirConsultaPersistenteAuditoriaPayloadIndecifravel(consultaSobreStore(store));
  const sync = registrarFalhaDescriptografia({
    transacaoId: 102,
    codigoFalha: 'TEF_CRYPTO_DECRYPTION_FAILED',
    origemConsulta: 'listarTransacoesPendentes'
  });
  assert.equal(sync.resultado, RESULTADO_AUDITORIA.PENDENTE);
  const final = await sync.promise;
  assert.equal(final.resultado, RESULTADO_AUDITORIA.JA_EXISTENTE);
  assert.equal(final.correlacaoId, 'persistido-abc');
  assert.equal(final.registrado, false);
  assert.equal(emits, 0);
});

test('13C-3 falha de consulta ao repositório', async () => {
  let emits = 0;
  definirEmissorAuditoriaPayloadIndecifravel((...a) => {
    emits += 1;
    const cb = a[4];
    if (typeof cb === 'function') cb(null, 1);
  });
  definirConsultaPersistenteAuditoriaPayloadIndecifravel(async () => ({
    disponivel: false,
    existe: false,
    codigoOperacional: 'CONSULTA_INDISPONIVEL'
  }));
  const sync = registrarFalhaDescriptografia({
    transacaoId: 103,
    codigoFalha: 'TEF_CRYPTO_DECRYPTION_FAILED',
    origemConsulta: 'obterTransacaoPorId'
  });
  const final = await sync.promise;
  assert.equal(final.resultado, RESULTADO_AUDITORIA.FALHOU);
  assert.equal(final.codigoOperacional, 'CONSULTA_INDISPONIVEL');
  assert.equal(final.persistenciaConfirmada, false);
  assert.equal(emits, 0);
  // Sem marcador confirmado: nova tentativa possível
  definirConsultaPersistenteAuditoriaPayloadIndecifravel(async () => ({
    disponivel: true,
    existe: false
  }));
  const retry = registrarFalhaDescriptografia({
    transacaoId: 103,
    codigoFalha: 'TEF_CRYPTO_DECRYPTION_FAILED',
    origemConsulta: 'obterTransacaoPorId'
  });
  assert.equal(retry.resultado, RESULTADO_AUDITORIA.PENDENTE);
  assert.equal((await retry.promise).resultado, RESULTADO_AUDITORIA.PERSISTIDA);
  assert.equal(emits, 1);
});

test('13C-4 falha de gravação em registrarLog', async () => {
  definirEmissorAuditoriaPayloadIndecifravel((_id, _t, _m, _p, cb) => {
    cb(new Error('SQLITE_BUSY'));
  });
  const sync = registrarFalhaDescriptografia({
    transacaoId: 104,
    codigoFalha: 'TEF_CRYPTO_DECRYPTION_FAILED',
    origemConsulta: 'obterTransacaoPorId'
  });
  assert.equal(sync.resultado, RESULTADO_AUDITORIA.PENDENTE);
  const final = await sync.promise;
  assert.equal(final.resultado, RESULTADO_AUDITORIA.FALHOU);
  assert.equal(final.codigoOperacional, 'GRAVACAO_FALHOU');
  assert.equal(final.persistenciaConfirmada, false);
  assert.equal(final.registrado, false);
});

test('13C-5 nova tentativa após falha de gravação', async () => {
  let falhar = true;
  const store = [];
  definirEmissorAuditoriaPayloadIndecifravel((id, tipo, msg, payload, cb) => {
    if (falhar) return cb(new Error('falha-temporaria'));
    store.push({ transacaoId: id, payload });
    cb(null, 1);
  });
  const t1 = await registrarFalhaDescriptografia({
    transacaoId: 105,
    codigoFalha: 'TEF_CRYPTO_DECRYPTION_FAILED',
    origemConsulta: 'listarTransacoesPendentes'
  }).promise;
  assert.equal(t1.resultado, RESULTADO_AUDITORIA.FALHOU);
  assert.equal(store.length, 0);

  falhar = false;
  const t2 = await registrarFalhaDescriptografia({
    transacaoId: 105,
    codigoFalha: 'TEF_CRYPTO_DECRYPTION_FAILED',
    origemConsulta: 'listarTransacoesPendentes'
  }).promise;
  assert.equal(t2.resultado, RESULTADO_AUDITORIA.PERSISTIDA);
  assert.equal(store.length, 1);

  const t3 = registrarFalhaDescriptografia({
    transacaoId: 105,
    codigoFalha: 'TEF_CRYPTO_DECRYPTION_FAILED',
    origemConsulta: 'listarTransacoesPendentes'
  });
  assert.equal(t3.resultado, RESULTADO_AUDITORIA.JA_EXISTENTE);
  assert.equal(store.length, 1);
});

test('13C-6 duas chamadas concorrentes', async () => {
  const store = [];
  let liberar;
  const barreira = new Promise((resolve) => { liberar = resolve; });
  definirEmissorAuditoriaPayloadIndecifravel((id, tipo, msg, payload, cb) => {
    store.push({ transacaoId: id, payload });
    barreira.then(() => cb(null, 1));
  });
  const a = registrarFalhaDescriptografia({
    transacaoId: 106,
    codigoFalha: 'TEF_CRYPTO_DECRYPTION_FAILED',
    origemConsulta: 'obterTransacaoPorId'
  });
  const b = registrarFalhaDescriptografia({
    transacaoId: 106,
    codigoFalha: 'TEF_CRYPTO_DECRYPTION_FAILED',
    origemConsulta: 'obterTransacaoPorId'
  });
  assert.equal(a.correlacaoId, b.correlacaoId);
  assert.equal(b.camada, 'inflight');
  assert.equal(a.resultado, RESULTADO_AUDITORIA.PENDENTE);
  assert.equal(b.resultado, RESULTADO_AUDITORIA.PENDENTE);
  liberar();
  const [fa, fb] = await Promise.all([a.promise, b.promise]);
  assert.equal(fa.resultado, RESULTADO_AUDITORIA.PERSISTIDA);
  assert.equal(fb.resultado, RESULTADO_AUDITORIA.PERSISTIDA);
  assert.equal(store.length, 1);
});

test('13C-7 reinicialização após persistência confirmada', async () => {
  const store = [];
  definirEmissorAuditoriaPayloadIndecifravel(emissorOk(store));
  definirConsultaPersistenteAuditoriaPayloadIndecifravel(consultaSobreStore(store));
  const primeiro = await registrarFalhaDescriptografia({
    transacaoId: 107,
    codigoFalha: 'TEF_CRYPTO_DECRYPTION_FAILED',
    origemConsulta: 'listarTransacoesPendentes'
  }).promise;
  assert.equal(primeiro.resultado, RESULTADO_AUDITORIA.PERSISTIDA);

  limparDedupAuditoriaPayloadIndecifravel();
  const segundo = await registrarFalhaDescriptografia({
    transacaoId: 107,
    codigoFalha: 'TEF_CRYPTO_DECRYPTION_FAILED',
    origemConsulta: 'listarTransacoesPendentes'
  }).promise;
  assert.equal(segundo.resultado, RESULTADO_AUDITORIA.JA_EXISTENTE);
  assert.equal(store.length, 1);
  assert.equal(segundo.correlacaoId, store[0].payload.correlacaoId);
});

test('13C-8 reinicialização após tentativa de gravação malsucedida', async () => {
  let modo = 'falha';
  const store = [];
  definirEmissorAuditoriaPayloadIndecifravel((id, tipo, msg, payload, cb) => {
    if (modo === 'falha') return cb(new Error('disk'));
    store.push({ transacaoId: id, payload });
    cb(null, 1);
  });
  definirConsultaPersistenteAuditoriaPayloadIndecifravel(consultaSobreStore(store));

  const t1 = await registrarFalhaDescriptografia({
    transacaoId: 108,
    codigoFalha: 'TEF_CRYPTO_DECRYPTION_FAILED',
    origemConsulta: 'obterTransacaoPorId'
  }).promise;
  assert.equal(t1.resultado, RESULTADO_AUDITORIA.FALHOU);
  assert.equal(store.length, 0);

  limparDedupAuditoriaPayloadIndecifravel();
  modo = 'ok';
  const t2 = await registrarFalhaDescriptografia({
    transacaoId: 108,
    codigoFalha: 'TEF_CRYPTO_DECRYPTION_FAILED',
    origemConsulta: 'obterTransacaoPorId'
  }).promise;
  assert.equal(t2.resultado, RESULTADO_AUDITORIA.PERSISTIDA);
  assert.equal(store.length, 1);
});

test('13C-9 ausência de dados criptográficos nos registros', async () => {
  const store = [];
  definirEmissorAuditoriaPayloadIndecifravel(emissorOk(store));
  const linha = montarLinhaPayloadIndecifravel(
    {
      id: 109,
      status: 'pendente',
      payload_retorno: 'CIPHERTEXT_SECRETO',
      idempotency_key: 'idem-109'
    },
    { code: 'TEF_CRYPTO_DECRYPTION_FAILED' },
    'decodificarPayloadsTransacao'
  );
  assert.equal(linha.payloadIndecifravel, true);
  assert.equal(linha.payload_retorno, null);
  await linha._auditoriaPayloadIndecifravel.promise;
  const raw = JSON.stringify(store);
  assert.equal(raw.includes('CIPHERTEXT_SECRETO'), false);
  assert.equal(raw.includes('ciphertext'), false);
  assert.equal(raw.includes('TEF_ENCRYPTION_KEY'), false);
  assert.equal(store[0].payload.integridadePayload, ESTADO_INTEGRIDADE.INDECIFRAVEL);
  assert.equal(store[0].payload.payload_retorno, undefined);
});

test('13C-10 guards financeiros independentes da auditoria', async () => {
  definirEmissorAuditoriaPayloadIndecifravel((_i, _t, _m, _p, cb) => cb(new Error('log-down')));
  const linha = montarLinhaPayloadIndecifravel(
    { id: 110, status: 'aprovado', payload_retorno: 'x' },
    { code: 'TEF_CRYPTO_DECRYPTION_FAILED' },
    'obterTransacaoPorId'
  );
  assert.equal(linha.payloadIndecifravel, true);
  assert.equal(linha._auditoriaPayloadIndecifravel.resultado, RESULTADO_AUDITORIA.PENDENTE);
  const final = await linha._auditoriaPayloadIndecifravel.promise;
  assert.equal(final.resultado, RESULTADO_AUDITORIA.FALHOU);
  // Mesmo com auditoria FALHOU, o guard permanece fail-closed.
  assert.throws(
    () => exigirPayloadFinanceiroLegivel(linha, 'TX_FINALIZE'),
    (err) => err && err.code === CODIGO_PAYLOAD_INDECIFRAVEL
  );
});

test('13C-11 hidratação confirma JA_EXISTENTE sem nova gravação', async () => {
  let emits = 0;
  definirEmissorAuditoriaPayloadIndecifravel((...a) => {
    emits += 1;
    const cb = a[4];
    if (typeof cb === 'function') cb(null, 1);
  });
  hidratarDedupAuditoriaPayloadIndecifravel([{
    transacaoId: 111,
    codigoFalha: 'TEF_CRYPTO_DECRYPTION_FAILED',
    origemConsulta: 'obterTransacaoPorId',
    correlacaoId: 'hydrated-111'
  }]);
  const r = registrarFalhaDescriptografia({
    transacaoId: 111,
    codigoFalha: 'TEF_CRYPTO_DECRYPTION_FAILED',
    origemConsulta: 'obterTransacaoPorId'
  });
  assert.equal(r.resultado, RESULTADO_AUDITORIA.JA_EXISTENTE);
  assert.equal(r.persistenciaConfirmada, true);
  assert.equal((await r.promise).resultado, RESULTADO_AUDITORIA.JA_EXISTENTE);
  assert.equal(emits, 0);
});
