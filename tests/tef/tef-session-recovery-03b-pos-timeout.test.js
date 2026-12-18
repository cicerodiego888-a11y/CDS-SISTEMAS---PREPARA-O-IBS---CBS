'use strict';

process.env.CDS_TEST_ISOLAR_BANCO = '1';
process.env.TEF_ENCRYPTION_KEY = 'ab'.repeat(32);

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { DestaxaNativeHostClient } = require('../../backend/services/tef/destaxa/DestaxaNativeHostClient');
const { obterChavePublica } = require('../../backend/services/tef/tefReconciliationEvidence');
const {
  encerrarPendenciaHostReconciliationLocal,
  encerrarTravaHostAposNaoRealizada
} = require('../../backend/services/tef/encerrarPendenciaHostReconciliationLocal');

describe('TEF pós-timeout libera nova cobrança', () => {
  it('pendência HOST_RECONCILIATION_PENDING sem NSU vira não realizada', async () => {
    const linhas = new Map([
      ['182', {
        id: '182',
        venda_id: 223,
        status: 'pendente',
        nsu: null,
        autorizacao: null,
        mensagem_resposta: 'Código não conclusivo após ciclo: HOST_RECONCILIATION_PENDING'
      }],
      ['187', {
        id: '187',
        venda_id: 223,
        status: 'pendente',
        nsu: null,
        autorizacao: null,
        mensagem_resposta: 'Host ocupado em TX_CONTINUE'
      }],
      ['181', {
        id: '181',
        venda_id: 223,
        status: 'nao_realizada',
        nsu: null,
        autorizacao: null,
        mensagem_resposta: 'Tempo esgotado na leitura do QR Code. Transação finalizada sem cobrança.'
      }]
    ]);
    const db = {
      all(sql, params, cb) {
        const vendaId = Number(params[0]);
        const saida = [...linhas.values()].filter((l) => Number(l.venda_id) === vendaId
          && l.status === 'pendente'
          && !l.nsu
          && !l.autorizacao
          && (/HOST_RECONCILIATION_PENDING/.test(String(l.mensagem_resposta || ''))
            || /Host ocupado em TX_CONTINUE/i.test(String(l.mensagem_resposta || ''))));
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
    const r = await encerrarPendenciaHostReconciliationLocal(223, { db, repository });
    assert.equal(r.encerrada, true);
    assert.deepEqual(r.ids.sort(), ['182', '187']);
    assert.equal(linhas.get('182').status, 'nao_realizada');
    assert.equal(linhas.get('187').status, 'nao_realizada');
    assert.equal(linhas.get('181').status, 'nao_realizada');
  });

  it('após não realizada a trava do host da mesma tentativa é encerrada', async () => {
    const cliente = new DestaxaNativeHostClient({
      reconciliationPublicKey: obterChavePublica(),
      spawner: () => { throw new Error('NativeHost real bloqueado no teste'); }
    });
    cliente._info = { hostSessionId: 'sessao-223' };
    cliente._reconciliacaoPendente = {
      transactionId: '181',
      operation: 'TX_CONTINUE',
      requestId: 'req-181',
      em: '2026-12-17T15:29:38.000Z'
    };
    const r = await encerrarTravaHostAposNaoRealizada({
      cliente,
      vendaId: 223,
      empresaId: null,
      leitor: async () => ({
        id: '181',
        venda_id: 223,
        empresa_id: null,
        status: 'nao_realizada',
        nsu: null,
        autorizacao: null,
        financialState: 'INEXISTENT',
        idempotency_key: 'pdv-op-181',
        codigo_transacao: 'op-181'
      })
    });
    assert.equal(r.encerrada, true);
    assert.equal(cliente.getEstado().reconciliacaoPendente, null);
  });

  it('trava de venda anterior (QR expirado) libera TX_START de nova venda', async () => {
    const cliente = new DestaxaNativeHostClient({
      reconciliationPublicKey: obterChavePublica(),
      spawner: () => { throw new Error('NativeHost real bloqueado no teste'); }
    });
    cliente._info = { hostSessionId: 'sessao-224' };
    cliente._reconciliacaoPendente = {
      transactionId: '183',
      operation: 'TX_CONTINUE',
      requestId: 'req-183',
      em: '2026-12-17T15:54:00.000Z'
    };
    const r = await encerrarTravaHostAposNaoRealizada({
      cliente,
      vendaId: null,
      empresaId: null,
      leitor: async () => ({
        id: '183',
        venda_id: 223,
        empresa_id: null,
        status: 'pendente',
        nsu: null,
        autorizacao: null,
        financialState: 'UNKNOWN',
        mensagem_resposta: 'Tempo esgotado na leitura do QR Code. Transação finalizada sem cobrança.',
        idempotency_key: null,
        codigo_transacao: null
      })
    });
    assert.equal(r.encerrada, true, r.motivo);
    assert.equal(cliente.getEstado().reconciliacaoPendente, null);
  });

  it('propaga commit ao NativeHost e libera contexto UNKNOWN residual', async () => {
    const { limparContextoHostResiduoNaoRealizada } = require('../../backend/services/tef/encerrarReconciliacaoNaoRealizadaPersistida');
    const DestaxaTransacaoOrquestrador = require('../../backend/services/tef/destaxa/destaxaTransacaoOrquestrador');
    const orq = new DestaxaTransacaoOrquestrador({ log: () => {} });
    orq._contexto = {
      transactionId: '185',
      estado: 'WAITING_ACTION',
      financialState: 'UNKNOWN',
      operacao: 'PIX'
    };

    const cliente = new DestaxaNativeHostClient({
      reconciliationPublicKey: obterChavePublica(),
      spawner: () => { throw new Error('NativeHost real bloqueado no teste'); }
    });
    cliente._info = { hostSessionId: 'sessao-225' };
    cliente._estado = 'READY';
    cliente._processo = { pid: 1 };
    cliente._reconciliacaoPendente = null;
    let reconcileRecebido = null;
    cliente.enviar = async (op, payload, meta) => {
      if (op === 'STATUS') {
        return {
          output: {
            contexto: {
              transactionId: '185',
              estado: 'WAITING_ACTION',
              financialState: 'UNKNOWN'
            }
          }
        };
      }
      if (op === 'RECONCILE') {
        reconcileRecebido = { payload, meta };
        const claims = payload.autorizacao.claims;
        const encerrado = orq.encerrarContextoNaoRealizadaPersistida(claims);
        return { output: encerrado };
      }
      throw new Error(`op inesperada: ${op}`);
    };

    const r = await limparContextoHostResiduoNaoRealizada({
      cliente,
      leitor: async () => ({
        id: '185',
        venda_id: 225,
        empresa_id: null,
        status: 'nao_realizada',
        nsu: null,
        autorizacao: null,
        financialState: 'INEXISTENT',
        mensagem_resposta: 'Tempo esgotado na leitura do QR Code. Transação finalizada sem cobrança.',
        idempotency_key: 'pdv-op-185',
        codigo_transacao: 'op-185'
      })
    });
    assert.equal(r.limpo, true, r.motivo);
    assert.equal(r.transacaoId, '185');
    assert.ok(reconcileRecebido);
    assert.equal(reconcileRecebido.meta.transactionId, '185');
    assert.equal(orq.getContexto(), null);
  });

  it('encerrar latch local propaga RECONCILE commit antes de limpar trava', async () => {
    const DestaxaTransacaoOrquestrador = require('../../backend/services/tef/destaxa/destaxaTransacaoOrquestrador');
    const {
      encerrarReconciliacaoNaoRealizadaPersistida
    } = require('../../backend/services/tef/encerrarReconciliacaoNaoRealizadaPersistida');
    const orq = new DestaxaTransacaoOrquestrador({ log: () => {} });
    orq._contexto = {
      transactionId: '185',
      estado: 'TIMEOUT',
      financialState: 'UNKNOWN'
    };
    const cliente = new DestaxaNativeHostClient({
      reconciliationPublicKey: obterChavePublica(),
      spawner: () => { throw new Error('NativeHost real bloqueado no teste'); }
    });
    cliente._info = { hostSessionId: 'sessao-225' };
    cliente._estado = 'READY';
    cliente._processo = { pid: 1 };
    cliente._reconciliacaoPendente = {
      transactionId: '185',
      operation: 'TX_CONTINUE',
      requestId: 'req-185',
      em: '2026-12-17T16:00:00.000Z'
    };
    let reconcileOk = false;
    cliente.enviar = async (op, payload) => {
      assert.equal(op, 'RECONCILE');
      const encerrado = orq.encerrarContextoNaoRealizadaPersistida(payload.autorizacao.claims);
      reconcileOk = encerrado.sucesso === true;
      return { output: encerrado };
    };

    const r = await encerrarReconciliacaoNaoRealizadaPersistida({
      cliente,
      leitor: async () => ({
        id: '185',
        venda_id: 225,
        empresa_id: null,
        status: 'nao_realizada',
        nsu: null,
        autorizacao: null,
        financialState: 'INEXISTENT',
        mensagem_resposta: 'Tempo esgotado na leitura do QR Code. Transação finalizada sem cobrança.',
        idempotency_key: 'pdv-op-185',
        codigo_transacao: 'op-185'
      }),
      contexto: {
        vendaId: null,
        empresaId: null,
        hostSessionId: 'sessao-225'
      }
    });
    assert.equal(r.encerrada, true, r.motivo);
    assert.equal(reconcileOk, true);
    assert.equal(cliente.getEstado().reconciliacaoPendente, null);
    assert.equal(orq.getContexto(), null);
  });
});
