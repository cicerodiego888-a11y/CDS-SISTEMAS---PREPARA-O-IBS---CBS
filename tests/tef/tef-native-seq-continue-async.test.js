'use strict';

process.env.CDS_TEST_ISOLAR_BANCO = '1';
process.env.TEF_ENCRYPTION_KEY = 'ab'.repeat(32);

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  DestaxaNativeHostRuntime
} = require('../../backend/services/tef/destaxa/DestaxaNativeHost');
const {
  OPERACOES_HOST,
  ERROS_HOST,
  criarRequest
} = require('../../backend/services/tef/destaxa/destaxaNativeHostProtocolo');
const { DestaxaNativeHostClient } = require('../../backend/services/tef/destaxa/DestaxaNativeHostClient');
const { obterChavePublica } = require('../../backend/services/tef/tefReconciliationEvidence');

describe('nativeSeq TX_CONTINUE async', () => {
  it('resposta async entrega nativeSeq já incrementado (como path sync)', async () => {
    const enviadas = [];
    const runtime = new DestaxaNativeHostRuntime({
      enviar: (msg) => { enviadas.push(msg); },
      modoTeste: true
    });
    runtime.bridge.continuarTransacaoDestaxaAsync = async () => ({
      sucesso: true,
      codigoDestaxa: '99',
      requerContinuacao: true,
      financialState: 'PENDING',
      contexto: { transactionId: '187', financialState: 'PENDING', estado: 'DISPLAY' }
    });
    runtime._securityBootstrapState = 'SECURITY_BOOTSTRAP_VALIDATED';
    runtime._securityPermit = {
      permitId: 'permit-187',
      operation: OPERACOES_HOST.TX_CONTINUE,
      transactionId: '187'
    };

    const seqAntes = runtime._seqNativo;
    const sentinel = runtime.processar(
      criarRequest(OPERACOES_HOST.TX_CONTINUE, { resposta: { tipo: 'display_ack' } }, '187', seqAntes)
    );
    assert.equal(sentinel.__continueAsync, true);

    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));

    assert.ok(enviadas.length >= 1, 'deve enviar resposta async');
    const resp = enviadas[enviadas.length - 1];
    assert.equal(resp.error, null);
    assert.equal(resp.nativeSeq, seqAntes + 1, 'seq na resposta deve já estar incrementado');
    assert.equal(runtime._seqNativo, seqAntes + 1);
    assert.equal(runtime._operacaoAtiva, null);

    // Sem o fix, o cliente mandaria seqAntes e levaria HOST_BUSY.
    const atrasada = runtime.processar(
      criarRequest(OPERACOES_HOST.TX_CONTINUE, { resposta: { tipo: 'display_ack' } }, '187', seqAntes)
    );
    assert.equal(atrasada.error?.code, ERROS_HOST.HOST_BUSY);

    runtime._securityPermit = {
      permitId: 'permit-187b',
      operation: OPERACOES_HOST.TX_CONTINUE,
      transactionId: '187'
    };
    const seguinte = runtime.processar(
      criarRequest(OPERACOES_HOST.TX_CONTINUE, { resposta: { tipo: 'display_ack' } }, '187', resp.nativeSeq)
    );
    assert.notEqual(seguinte.error?.code, ERROS_HOST.HOST_BUSY);
  });

  it('cliente realinha nativeSeq após SECURITY_BOOTSTRAP antes do envio', async () => {
    const cliente = new DestaxaNativeHostClient({
      reconciliationPublicKey: obterChavePublica(),
      spawner: () => { throw new Error('NativeHost real bloqueado no teste'); }
    });
    cliente._info = { hostSessionId: 'sessao-seq' };
    cliente._estado = 'READY';
    cliente._processo = {
      connected: true,
      enviar(req) {
        this.lastReq = req;
      }
    };
    cliente._nativeSeq = 5;
    cliente._securityBootstrapProvider = async () => ({
      claims: {
        hostSessionId: 'sessao-seq',
        revision: 1,
        permit: { operation: 'TX_CONTINUE', transactionId: '187' }
      },
      signature: 'x'
    });
    // Simula bootstrap que avança o seq do host (como após CONTINUE async).
    cliente._sincronizarBootstrapSeguranca = async () => {
      cliente._nativeSeq = 6;
      return { ok: true, permitAuthorized: true };
    };

    const enviarPromise = cliente.enviar(
      OPERACOES_HOST.TX_CONTINUE,
      { resposta: { tipo: 'display_ack' } },
      { transactionId: '187', timeoutMs: 50 }
    );
    await new Promise((r) => setImmediate(r));
    assert.equal(cliente._processo.lastReq.nativeSeq, 6);
    // Resolve em voo para não deixar timer pendente
    if (cliente._emVoo?.resolve) {
      cliente._emVoo.resolve({ error: null, output: { sucesso: true } });
      cliente._emVoo = null;
      cliente._estado = 'READY';
    }
    await enviarPromise;
  });
});
