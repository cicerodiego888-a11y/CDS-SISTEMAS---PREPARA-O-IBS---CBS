'use strict';

process.env.CDS_TEST_ISOLAR_BANCO = '1';
process.env.TEF_ENCRYPTION_KEY = 'ab'.repeat(32);

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { DestaxaNativeHostClient } = require('../../backend/services/tef/destaxa/DestaxaNativeHostClient');
const { obterChavePublica } = require('../../backend/services/tef/tefReconciliationEvidence');
const {
  encerrarReconciliacaoNaoRealizadaPersistida
} = require('../../backend/services/tef/encerrarReconciliacaoNaoRealizadaPersistida');

function linha177(extra = {}) {
  return {
    id: '177',
    venda_id: 221,
    empresa_id: '1',
    status: 'nao_realizada',
    nsu: null,
    autorizacao: null,
    financialState: 'INEXISTENT',
    idempotency_key: 'pdv-op-177',
    codigo_transacao: 'op-177',
    valor: 7,
    ...extra
  };
}

function clienteComTrava(transacaoId, sessao = 'sessao-221') {
  const cliente = new DestaxaNativeHostClient({
    reconciliationPublicKey: obterChavePublica(),
    spawner: () => { throw new Error('NativeHost real bloqueado no teste'); }
  });
  cliente._info = { hostSessionId: sessao };
  cliente._reconciliacaoPendente = {
    transactionId: String(transacaoId),
    operation: 'TX_CONTINUE',
    requestId: `req-${transacaoId}`,
    em: '2026-12-17T14:01:10.000Z'
  };
  return cliente;
}

function contexto(extra = {}) {
  return {
    vendaId: 221,
    empresaId: '1',
    hostSessionId: 'sessao-221',
    ...extra
  };
}

describe('TEF-SESSION-RECOVERY-02 reconciliação persistida', () => {
  it('UNKNOWN no host e não realizada no banco encerra só essa reconciliação', async () => {
    const cliente = clienteComTrava('177');
    const historico = linha177();
    const resultado = await encerrarReconciliacaoNaoRealizadaPersistida({
      cliente,
      leitor: async () => ({ ...historico }),
      contexto: contexto()
    });
    assert.equal(resultado.encerrada, true);
    assert.equal(resultado.transacaoId, '177');
    assert.equal(cliente.getEstado().reconciliacaoPendente, null);
    assert.equal(historico.status, 'nao_realizada');
    assert.equal(historico.nsu, null);
  });

  it('depois da confirmação a trava não bloqueia nova identidade na mesma venda', async () => {
    const cliente = clienteComTrava('177');
    await encerrarReconciliacaoNaoRealizadaPersistida({
      cliente,
      leitor: async () => linha177(),
      contexto: contexto()
    });
    assert.equal(cliente.getEstado().reconciliacaoPendente, null);
    const deNovo = await encerrarReconciliacaoNaoRealizadaPersistida({
      cliente,
      leitor: async () => linha177(),
      contexto: contexto()
    });
    assert.equal(deNovo.encerrada, false);
    assert.equal(deNovo.motivo, 'SEM_TRAVA');
  });

  it('UNKNOWN persistido continua bloqueado', async () => {
    const cliente = clienteComTrava('177');
    const resultado = await encerrarReconciliacaoNaoRealizadaPersistida({
      cliente,
      leitor: async () => linha177({ status: 'pendente', financialState: 'UNKNOWN' }),
      contexto: contexto()
    });
    assert.equal(resultado.encerrada, false);
    assert.equal(resultado.motivo, 'RESULTADO_NAO_COMPROVADO');
    assert.equal(cliente.getEstado().reconciliacaoPendente.transactionId, '177');
  });

  it('TIMEOUT já persistido como não realizada encerra a trava', async () => {
    const cliente = clienteComTrava('181');
    const resultado = await encerrarReconciliacaoNaoRealizadaPersistida({
      cliente,
      leitor: async () => linha177({
        id: '181',
        status: 'nao_realizada',
        financialState: 'TIMEOUT',
        mensagem_resposta: 'Tempo esgotado na leitura do QR Code. Transação finalizada sem cobrança.'
      }),
      contexto: contexto()
    });
    assert.equal(resultado.encerrada, true);
    assert.equal(cliente.getEstado().reconciliacaoPendente, null);
  });

  it('não realizada sem a segunda leitura igual continua bloqueada', async () => {
    const cliente = clienteComTrava('177');
    let vez = 0;
    const resultado = await encerrarReconciliacaoNaoRealizadaPersistida({
      cliente,
      leitor: async () => {
        vez += 1;
        return vez === 1 ? linha177() : linha177({ status: 'pendente', financialState: 'UNKNOWN' });
      },
      contexto: contexto()
    });
    assert.equal(resultado.encerrada, false);
    assert.equal(resultado.motivo, 'PERSISTENCIA_NAO_CONFIRMADA');
    assert.ok(cliente.getEstado().reconciliacaoPendente);
  });

  it('NSU ou autorização impedem a liberação', async () => {
    const comNsu = clienteComTrava('177');
    const nsu = await encerrarReconciliacaoNaoRealizadaPersistida({
      cliente: comNsu,
      leitor: async () => linha177({ nsu: '999' }),
      contexto: contexto()
    });
    assert.equal(nsu.encerrada, false);
    assert.ok(comNsu.getEstado().reconciliacaoPendente);

    const comAut = clienteComTrava('177');
    const aut = await encerrarReconciliacaoNaoRealizadaPersistida({
      cliente: comAut,
      leitor: async () => linha177({ autorizacao: 'ABC' }),
      contexto: contexto()
    });
    assert.equal(aut.encerrada, false);
    assert.ok(comAut.getEstado().reconciliacaoPendente);
  });

  it('transação, empresa ou sessão divergentes impedem a liberação', async () => {
    const outraTransacao = clienteComTrava('177');
    const tx = await encerrarReconciliacaoNaoRealizadaPersistida({
      cliente: outraTransacao,
      leitor: async () => linha177(),
      contexto: contexto({ transacaoId: '178' })
    });
    assert.equal(tx.motivo, 'CONTEXTO_DIVERGENTE');
    assert.equal(outraTransacao.getEstado().reconciliacaoPendente.transactionId, '177');

    const outraEmpresa = clienteComTrava('177');
    const emp = await encerrarReconciliacaoNaoRealizadaPersistida({
      cliente: outraEmpresa,
      leitor: async () => linha177({ empresa_id: '1' }),
      contexto: contexto({ empresaId: '99' })
    });
    assert.equal(emp.motivo, 'CONTEXTO_DIVERGENTE');

    const empresaSoNoContexto = clienteComTrava('177');
    const empOk = await encerrarReconciliacaoNaoRealizadaPersistida({
      cliente: empresaSoNoContexto,
      leitor: async () => linha177({ empresa_id: null }),
      contexto: contexto({ empresaId: '1' })
    });
    assert.equal(empOk.encerrada, true);

    const outraSessao = clienteComTrava('177', 'sessao-221');
    const ses = await encerrarReconciliacaoNaoRealizadaPersistida({
      cliente: outraSessao,
      leitor: async () => linha177(),
      contexto: contexto({ hostSessionId: 'sessao-outra' })
    });
    assert.equal(ses.motivo, 'CONTEXTO_DIVERGENTE');
    assert.ok(outraSessao.getEstado().reconciliacaoPendente);
  });

  it('encerrar uma reconciliação não libera a outra', async () => {
    const primeira = clienteComTrava('177');
    const segunda = clienteComTrava('180', 'sessao-221');
    await encerrarReconciliacaoNaoRealizadaPersistida({
      cliente: primeira,
      leitor: async () => linha177(),
      contexto: contexto()
    });
    assert.equal(primeira.getEstado().reconciliacaoPendente, null);
    assert.equal(segunda.getEstado().reconciliacaoPendente.transactionId, '180');
    const tentativaNaSegunda = await encerrarReconciliacaoNaoRealizadaPersistida({
      cliente: segunda,
      leitor: async () => linha177({ id: '180', status: 'pendente', financialState: 'UNKNOWN' }),
      contexto: contexto()
    });
    assert.equal(tentativaNaSegunda.encerrada, false);
    assert.equal(segunda.getEstado().reconciliacaoPendente.transactionId, '180');
  });

  it('falha na leitura mantém a proteção', async () => {
    const cliente = clienteComTrava('177');
    const resultado = await encerrarReconciliacaoNaoRealizadaPersistida({
      cliente,
      leitor: async () => { throw new Error('banco indisponível'); },
      contexto: contexto()
    });
    assert.equal(resultado.motivo, 'LEITURA_FALHOU');
    assert.equal(cliente.getEstado().reconciliacaoPendente.transactionId, '177');
  });

  it('venda divergente impede a liberação', async () => {
    const cliente = clienteComTrava('177');
    const resultado = await encerrarReconciliacaoNaoRealizadaPersistida({
      cliente,
      leitor: async () => linha177(),
      contexto: contexto({ vendaId: 999 })
    });
    assert.equal(resultado.motivo, 'CONTEXTO_DIVERGENTE');
    assert.ok(cliente.getEstado().reconciliacaoPendente);
  });
});
