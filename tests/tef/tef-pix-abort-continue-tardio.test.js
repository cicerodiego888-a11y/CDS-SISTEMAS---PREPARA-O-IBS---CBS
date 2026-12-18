'use strict';

process.env.CDS_TEST_ISOLAR_BANCO = '1';
process.env.TEF_ENCRYPTION_KEY = 'ab'.repeat(32);

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const sinal = require('../../backend/services/tef/destaxa/destaxaPixAbortSinal');
const DestaxaTransacaoOrquestrador = require('../../backend/services/tef/destaxa/destaxaTransacaoOrquestrador');
const { DestaxaNativeHostClient } = require('../../backend/services/tef/destaxa/DestaxaNativeHostClient');
const { obterChavePublica } = require('../../backend/services/tef/tefReconciliationEvidence');
const {
  encerrarPendenciaHostReconciliationLocal
} = require('../../backend/services/tef/encerrarPendenciaHostReconciliationLocal');

describe('PIX abort vs CONTINUE tardio F1', () => {
  it('obterResultadoAbortPix preserva cancelConfirmed após resolver', async () => {
    sinal.limparAbortSinalTeste();
    const p = sinal.solicitarAbortPixNoCiclo('188');
    assert.equal(sinal.obterResultadoAbortPix('188'), null);
    sinal.resolverAbortPixNoCiclo('188', {
      cancelConfirmed: true,
      codigo: '00',
      mensagem: 'QR cancelado'
    });
    const r = await p;
    assert.equal(r.cancelConfirmed, true);
    assert.equal(sinal.obterResultadoAbortPix('188').cancelConfirmed, true);
  });

  it('FINALIZE(9) com código 00 limpa contexto e marca cancelConfirmed', () => {
    const orq = new DestaxaTransacaoOrquestrador({ log: () => {} });
    orq._contexto = {
      transactionId: '188',
      estado: 'DISPLAY',
      financialState: 'PENDING',
      operacao: 'PIX'
    };
    orq._driver = {
      nome: 'mock',
      finalizaTransacaoDestaxa: () => ({ codigo: '00', mensagem: 'ok' })
    };
    orq._permitirTransacaoReal = true;
    const r = orq.finalizarTransacao(9);
    assert.equal(r.cancelConfirmed, true);
    assert.equal(r.financialState, 'CONFIRMED_CANCELLED');
    assert.equal(orq.getContexto(), null);
  });

  it('CONTINUE UNKNOWN após abort pinpad confirmado não relatcha reconciliação', () => {
    const cliente = new DestaxaNativeHostClient({
      reconciliationPublicKey: obterChavePublica(),
      spawner: () => { throw new Error('bloqueado'); }
    });
    cliente._info = { hostSessionId: 's' };
    cliente._abortPinpadConfirmado = { transactionId: '188', em: Date.now() };
    cliente._reconciliacaoPendente = {
      transactionId: '188',
      operation: 'TX_CONTINUE',
      requestId: 'x',
      em: new Date().toISOString()
    };
    cliente._observarResultadoFinanceiro({
      requestId: 'c1',
      output: {
        financialState: 'UNKNOWN',
        contexto: { transactionId: '188', financialState: 'UNKNOWN' }
      }
    }, { operation: 'TX_CONTINUE', transactionId: '188' });
    assert.equal(cliente.getEstado().reconciliacaoPendente, null);
  });

  it('pendência Timeout/inconclusivo em TX_CONTINUE sem NSU vira não realizada', async () => {
    const linhas = new Map([
      ['188', {
        id: '188',
        venda_id: 227,
        status: 'pendente',
        nsu: null,
        autorizacao: null,
        mensagem_resposta: 'Timeout/inconclusivo em TX_CONTINUE'
      }]
    ]);
    const db = {
      all(sql, params, cb) {
        const vendaId = Number(params[0]);
        const saida = [...linhas.values()].filter((l) => Number(l.venda_id) === vendaId
          && l.status === 'pendente'
          && !l.nsu
          && !l.autorizacao
          && (/HOST_RECONCILIATION_PENDING|Host ocupado em TX_CONTINUE|Timeout\/inconclusivo em TX_CONTINUE/i
            .test(String(l.mensagem_resposta || ''))));
        cb(null, saida);
      }
    };
    const repository = {
      atualizarTransacaoComLog(id, dados) {
        const atual = linhas.get(String(id));
        if (!atual || atual.status !== 'pendente') return Promise.resolve({ changes: 0 });
        atual.status = dados.status;
        return Promise.resolve({ changes: 1 });
      }
    };
    const r = await encerrarPendenciaHostReconciliationLocal(227, { db, repository });
    assert.equal(r.encerrada, true);
    assert.deepEqual(r.ids, ['188']);
    assert.equal(linhas.get('188').status, 'nao_realizada');
  });
});
