'use strict';

/**
 * DESTAXA-RECOVERY-01C — ops externas inconclusivas entram em blockedIdentities
 * e o Native Host (runtime isolado / modo teste) recusa TX_START.
 * Sem cobrança, DLL financeira ou banco oficial.
 */

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test, after } = require('node:test');

const isolado = fs.mkdtempSync(path.join(os.tmpdir(), 'cds-recovery-01c-'));
process.env.CDS_TEST_ISOLAR_BANCO = '1';
process.env.DB_DIR = isolado;
process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';
process.env.DESTAXA_NATIVE_HOST_TEST_MODE = '1';
process.env.TEF_ENCRYPTION_KEY = process.env.TEF_ENCRYPTION_KEY
  || crypto.randomBytes(32).toString('hex');
process.env.NODE_ENV = 'test';

const repository = require('../../backend/services/tef/tefRepository');
const tefManager = require('../../backend/services/tef/TefManager');
const {
  DestaxaNativeHostRuntime
} = require('../../backend/services/tef/destaxa/DestaxaNativeHost');
const {
  OPERACOES_HOST,
  ESTADOS_BOOTSTRAP
} = require('../../backend/services/tef/destaxa/destaxaNativeHostProtocolo');
const { obterChavePublica } = require('../../backend/services/tef/tefReconciliationEvidence');
const { FINANCIAL_STATES } = require('../../backend/services/tef/tefFinancialSafetyPolicy');
const {
  ESTADOS_TRAVA_RESULTADO_TARDIO
} = require('../../backend/services/tef/TefManager');

const cryptoAntes = { ...tefManager._configuracaoCriptografica };
const origListar = repository.listarTransacoesPendentes;
const origGarantir = tefManager.garantirRecuperacao;
const origRecarregar = tefManager.recarregarPendencias;
const pendenciasAntes = new Map(tefManager._pendencias);

tefManager._configuracaoCriptografica = { disponivel: true, codigo: null };
tefManager.garantirRecuperacao = async () => ({ ok: true });
tefManager.recarregarPendencias = async () => {};
repository.listarTransacoesPendentes = (cb) => cb(null, []);

after(() => {
  tefManager._configuracaoCriptografica = cryptoAntes;
  tefManager.garantirRecuperacao = origGarantir;
  tefManager.recarregarPendencias = origRecarregar;
  repository.listarTransacoesPendentes = origListar;
  tefManager._pendencias.clear();
  for (const [id, trava] of pendenciasAntes.entries()) {
    tefManager._pendencias.set(id, trava);
  }
});

function limparPendencias() {
  tefManager._pendencias.clear();
}

function travaCancelamentoUnknown(transacaoId) {
  return {
    transacaoId: String(transacaoId),
    estado: ESTADOS_TRAVA_RESULTADO_TARDIO.RECONCILIACAO_PENDENTE,
    financialState: FINANCIAL_STATES.UNKNOWN,
    reconciliacaoPersistenciaIncompleta: false,
    operacoesExternasInconclusivas: [{
      tipo: 'MARCADOR',
      operacao: 'cancelamento',
      estado: 'UNKNOWN',
      status: 'aprovado',
      operationId: `op-cancel-${transacaoId}`,
      bloqueiaNovasAutorizacoes: true,
      inconclusiva: true
    }],
    recuperacao: {
      operation_id: `op-cancel-${transacaoId}`,
      idempotency_key: `idem-ext-${transacaoId}`,
      fingerprint: `fp-ext-${transacaoId}`
    }
  };
}

function criarRequest(operation, payload = {}, transactionId = null) {
  return {
    protocol: 'cds-tef-native-host/1',
    requestId: crypto.randomBytes(8).toString('hex'),
    operation,
    transactionId,
    payload,
    nativeSeq: 0,
    sentAt: Date.now()
  };
}

function novoHostIsolado() {
  const chamadas = { inicia: 0, continua: 0, finaliza: 0 };
  const bridge = {
    getTransacaoContexto: () => null,
    getOrquestradorTransacao: () => ({
      reconciliarTransacao: () => ({ sucesso: false })
    }),
    iniciarTransacaoDestaxa() {
      chamadas.inicia += 1;
      return { codigo: '00', saida: '' };
    },
    continuarTransacaoDestaxa() {
      chamadas.continua += 1;
      return { codigo: '00', saida: '' };
    },
    finalizarTransacaoDestaxa() {
      chamadas.finaliza += 1;
      return { codigo: '00', saida: '' };
    },
    isLoaded: () => false,
    getDiagnostics: () => ({ dllLoaded: false })
  };
  const host = new DestaxaNativeHostRuntime({
    bridge,
    modoTeste: true,
    reconciliationPublicKey: obterChavePublica(),
    encerrarProcesso: () => {}
  });
  return { host, chamadas };
}

test('01C: operação externa inconclusiva entra em blockedIdentities', async () => {
  limparPendencias();
  tefManager._pendencias.set('42', travaCancelamentoUnknown(42));

  const auth = await tefManager._criarBootstrapSeguranca({
    hostSessionId: 'recovery-01c-host',
    revision: 1
  });

  assert.equal(auth.claims.securityState, ESTADOS_BOOTSTRAP.BLOCKED);
  assert.equal(auth.claims.permit, null);
  assert.ok(auth.claims.blockedIdentities.some((id) => id.transactionId === '42'));
  assert.equal(
    auth.claims.blockedIdentities.find((id) => id.transactionId === '42').financialState,
    FINANCIAL_STATES.UNKNOWN
  );
});

test('01C: cancelamento UNKNOWN em TX aprovada bloqueia identidade', async () => {
  limparPendencias();
  tefManager._pendencias.set('66', {
    ...travaCancelamentoUnknown(66),
    operacao: 'cancelamento'
  });

  const auth = await tefManager._criarBootstrapSeguranca({
    hostSessionId: 'recovery-01c-cancel-unknown',
    revision: 1
  });

  const bloqueada = auth.claims.blockedIdentities.find((id) => id.transactionId === '66');
  assert.ok(bloqueada, 'TX aprovada com cancelamento UNKNOWN deve bloquear');
  assert.equal(auth.claims.securityState, ESTADOS_BOOTSTRAP.BLOCKED);
  assert.equal(bloqueada.idempotency_key, 'idem-ext-66');
});

test('01C: Native Host recusa TX_START com identidade externa inconclusiva', async () => {
  limparPendencias();
  tefManager._pendencias.set('77', travaCancelamentoUnknown(77));

  const { host, chamadas } = novoHostIsolado();
  const auth = await tefManager._criarBootstrapSeguranca({
    hostSessionId: host.hostSessionId,
    revision: 1
  });

  const applied = host._processar(criarRequest(
    OPERACOES_HOST.SECURITY_BOOTSTRAP,
    { autorizacao: auth }
  ));
  assert.equal(applied.error, null);
  assert.equal(host.status().securityBootstrapState, ESTADOS_BOOTSTRAP.BLOCKED);
  assert.ok(host._blockedFinancialIdentities.has('77'));

  const txStart = host._processar(criarRequest(
    OPERACOES_HOST.TX_START,
    { operacao: 'CRT', campos: {} },
    'probe-nova-cobranca'
  ));
  assert.ok(txStart.error, 'TX_START deve ser recusado');
  assert.equal(txStart.error.code, 'HOST_SECURITY_OPERATION_BLOCKED');
  assert.deepEqual(chamadas, { inicia: 0, continua: 0, finaliza: 0 });
});

test('01C: recovery sem pendências externas mantém VALIDATED', async () => {
  limparPendencias();

  const auth = await tefManager._criarBootstrapSeguranca({
    hostSessionId: 'recovery-01c-limpo',
    revision: 1
  });

  assert.equal(auth.claims.securityState, ESTADOS_BOOTSTRAP.VALIDATED);
  assert.equal(auth.claims.blockedIdentities.length, 0);
});

test('01C: pendência clássica (reconciliação incompleta) continua bloqueando', async () => {
  limparPendencias();
  tefManager._pendencias.set('99', {
    transacaoId: '99',
    estado: ESTADOS_TRAVA_RESULTADO_TARDIO.RECONCILIACAO_PENDENTE,
    reconciliacaoPersistenciaIncompleta: true,
    operacoesExternasInconclusivas: [],
    recuperacao: {
      operation_id: 'op-99',
      idempotency_key: 'idem-99',
      fingerprint: 'fp-99'
    }
  });

  const auth = await tefManager._criarBootstrapSeguranca({
    hostSessionId: 'recovery-01c-legado',
    revision: 1
  });

  assert.equal(auth.claims.securityState, ESTADOS_BOOTSTRAP.BLOCKED);
  assert.ok(auth.claims.blockedIdentities.some((id) => id.transactionId === '99'));
});
