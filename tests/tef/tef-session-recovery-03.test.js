'use strict';

process.env.CDS_TEST_ISOLAR_BANCO = '1';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { DestaxaNativeHostClient } = require('../../backend/services/tef/destaxa/DestaxaNativeHostClient');
const { executarCicloCrt } = require('../../backend/services/tef/destaxa/destaxaCrtCicloOrquestracao');
const { classificarResultadoFinanceiro, FINANCIAL_STATES } = require('../../backend/services/tef/tefFinancialSafetyPolicy');
const {
  provaRecusaLocalAntesDoEnvio,
  registrarRecusaLocalAntesDoEnvio
} = require('../../backend/services/tef/registrarRecusaLocalAntesDoEnvio');

function evidencia(extra = {}) {
  return {
    local: true,
    origem: '_respostaLocal',
    codigo: 'HOST_RECONCILIATION_PENDING',
    txStartEnviado: false,
    inicioNativo: false,
    envioExterno: false,
    nsu: null,
    autorizacao: null,
    transacaoId: '178',
    vendaId: 221,
    empresaId: null,
    hostSessionId: 'sessao-221',
    mensagem: 'Transação 177 sem desfecho conhecido — operação financeira bloqueada',
    ...extra
  };
}

function linha(extra = {}) {
  return {
    id: '178',
    venda_id: 221,
    empresa_id: null,
    status: 'pendente',
    nsu: null,
    autorizacao: null,
    mensagem_resposta: 'Código não conclusivo após ciclo: HOST_RECONCILIATION_PENDING',
    financialState: 'UNKNOWN',
    ...extra
  };
}

function contexto(extra = {}) {
  return {
    transacaoId: '178',
    vendaId: 221,
    empresaId: null,
    hostSessionId: 'sessao-221',
    ...extra
  };
}

function banco(inicial) {
  const linhas = new Map(inicial.map((item) => [String(item.id), { ...item }]));
  let gravacoes = 0;
  return {
    linhas,
    get gravacoes() { return gravacoes; },
    leitor: async (id) => {
      const atual = linhas.get(String(id));
      return atual ? { ...atual } : null;
    },
    gravador: async (pedido) => {
      gravacoes += 1;
      const atual = linhas.get(String(pedido.id));
      if (!atual || atual.status !== 'pendente') return { changes: 0 };
      atual.status = 'nao_realizada';
      if (!atual.mensagem_resposta) atual.mensagem_resposta = pedido.mensagem;
      atual.financialState = 'INEXISTENT';
      return { changes: 1 };
    }
  };
}

describe('TEF-SESSION-RECOVERY-03 recusa local antes do envio', () => {
  it('reconhece a resposta local sem TX_START e sem início nativo', () => {
    const prova = provaRecusaLocalAntesDoEnvio(evidencia());
    assert.equal(prova.ok, true);
    assert.equal(provaRecusaLocalAntesDoEnvio(evidencia({ local: false })).motivo, 'RESPOSTA_NAO_LOCAL');
    assert.equal(provaRecusaLocalAntesDoEnvio(evidencia({ origem: 'ipc' })).motivo, 'RESPOSTA_NAO_LOCAL');
    assert.equal(provaRecusaLocalAntesDoEnvio(evidencia({ txStartEnviado: true })).motivo, 'ENVIO_NAO_DESMENTIDO');
    assert.equal(provaRecusaLocalAntesDoEnvio(evidencia({ inicioNativo: true })).motivo, 'ENVIO_NAO_DESMENTIDO');
    assert.equal(provaRecusaLocalAntesDoEnvio(evidencia({ envioExterno: null })).motivo, 'ENVIO_NAO_DESMENTIDO');
  });

  it('encerra a pendente local e a repetição não grava de novo', async () => {
    const dados = banco([linha(), linha({ id: '177', status: 'nao_realizada', mensagem_resposta: 'timeout' })]);
    const primeiro = await registrarRecusaLocalAntesDoEnvio({
      transacaoId: '178',
      evidencia: evidencia(),
      contexto: contexto(),
      leitor: dados.leitor,
      gravador: dados.gravador
    });
    assert.equal(primeiro.registrado, true);
    assert.equal(primeiro.alterada, true);
    assert.equal(dados.linhas.get('178').status, 'nao_realizada');
    assert.equal(dados.linhas.get('178').nsu, null);
    assert.equal(dados.linhas.get('178').autorizacao, null);
    assert.equal(dados.linhas.get('178').mensagem_resposta, 'Código não conclusivo após ciclo: HOST_RECONCILIATION_PENDING');
    assert.equal(dados.linhas.get('177').status, 'nao_realizada');
    assert.equal(dados.gravacoes, 1);

    const segundo = await registrarRecusaLocalAntesDoEnvio({
      transacaoId: '178',
      evidencia: evidencia(),
      contexto: contexto(),
      leitor: dados.leitor,
      gravador: dados.gravador
    });
    assert.equal(segundo.registrado, true);
    assert.equal(segundo.idempotente, true);
    assert.equal(dados.gravacoes, 1);
  });

  it('aprovada, NSU, autorização, UNKNOWN enviado e falta de prova permanecem protegidos', async () => {
    const aprovada = banco([linha({ status: 'aprovado' })]);
    const recusaAprovada = await registrarRecusaLocalAntesDoEnvio({
      transacaoId: '178', evidencia: evidencia(), contexto: contexto(),
      leitor: aprovada.leitor, gravador: aprovada.gravador
    });
    assert.equal(recusaAprovada.motivo, 'APROVADA_PROTEGIDA');
    assert.equal(aprovada.gravacoes, 0);

    const comNsu = banco([linha({ nsu: '3481' })]);
    assert.equal((await registrarRecusaLocalAntesDoEnvio({
      transacaoId: '178', evidencia: evidencia(), contexto: contexto(),
      leitor: comNsu.leitor, gravador: comNsu.gravador
    })).motivo, 'CAPTURA_PRESENTE');

    const comAut = banco([linha({ autorizacao: 'ABC' })]);
    assert.equal((await registrarRecusaLocalAntesDoEnvio({
      transacaoId: '178', evidencia: evidencia(), contexto: contexto(),
      leitor: comAut.leitor, gravador: comAut.gravador
    })).motivo, 'CAPTURA_PRESENTE');

    const enviada = banco([linha({ enviadoExternamente: true })]);
    assert.equal((await registrarRecusaLocalAntesDoEnvio({
      transacaoId: '178',
      evidencia: evidencia(),
      contexto: contexto(),
      leitor: enviada.leitor,
      gravador: enviada.gravador
    })).motivo, 'UNKNOWN_ENVIADO');
    assert.equal(enviada.linhas.get('178').status, 'pendente');
    assert.equal(enviada.gravacoes, 0);

    const semProva = banco([linha()]);
    assert.equal((await registrarRecusaLocalAntesDoEnvio({
      transacaoId: '178',
      evidencia: evidencia({ local: true, origem: '_respostaLocal', txStartEnviado: null }),
      contexto: contexto(),
      leitor: semProva.leitor,
      gravador: semProva.gravador
    })).motivo, 'ENVIO_NAO_DESMENTIDO');
    assert.equal(semProva.gravacoes, 0);
  });

  it('venda, empresa ou sessão divergentes e falha de gravação não atualizam', async () => {
    const venda = banco([linha()]);
    assert.equal((await registrarRecusaLocalAntesDoEnvio({
      transacaoId: '178', evidencia: evidencia(), contexto: contexto({ vendaId: 999 }),
      leitor: venda.leitor, gravador: venda.gravador
    })).motivo, 'CONTEXTO_DIVERGENTE');

    const empresa = banco([linha({ empresa_id: '1' })]);
    assert.equal((await registrarRecusaLocalAntesDoEnvio({
      transacaoId: '178',
      evidencia: evidencia({ empresaId: '1' }),
      contexto: contexto({ empresaId: '99' }),
      leitor: empresa.leitor, gravador: empresa.gravador
    })).motivo, 'CONTEXTO_DIVERGENTE');

    const sessao = banco([linha()]);
    assert.equal((await registrarRecusaLocalAntesDoEnvio({
      transacaoId: '178', evidencia: evidencia(), contexto: contexto({ hostSessionId: 'outra' }),
      leitor: sessao.leitor, gravador: sessao.gravador
    })).motivo, 'CONTEXTO_DIVERGENTE');
    assert.equal(sessao.linhas.get('178').status, 'pendente');

    const falha = banco([linha()]);
    const resultado = await registrarRecusaLocalAntesDoEnvio({
      transacaoId: '178',
      evidencia: evidencia(),
      contexto: contexto(),
      leitor: falha.leitor,
      gravador: async () => { throw new Error('disco cheio'); }
    });
    assert.equal(resultado.motivo, 'PERSISTENCIA_FALHOU');
    assert.equal(falha.linhas.get('178').status, 'pendente');
  });

  it('duas atualizações concorrentes gravam uma vez e preservam a outra tentativa', async () => {
    const dados = banco([linha(), linha({ id: '177', status: 'pendente' })]);
    const [a, b] = await Promise.all([
      registrarRecusaLocalAntesDoEnvio({
        transacaoId: '178', evidencia: evidencia(), contexto: contexto(),
        leitor: dados.leitor, gravador: dados.gravador
      }),
      registrarRecusaLocalAntesDoEnvio({
        transacaoId: '178', evidencia: evidencia(), contexto: contexto(),
        leitor: dados.leitor, gravador: dados.gravador
      })
    ]);
    assert.equal(a.registrado, true);
    assert.equal(b.registrado, true);
    assert.equal(dados.gravacoes, 1);
    assert.equal(dados.linhas.get('178').status, 'nao_realizada');
    assert.equal(dados.linhas.get('177').status, 'pendente');
  });

  it('encerrar a 178 não libera a reconciliação da 177', async () => {
    const cliente = new DestaxaNativeHostClient({
      spawner: () => { throw new Error('NativeHost real bloqueado no teste'); }
    });
    cliente._info = { hostSessionId: 'sessao-221' };
    cliente._reconciliacaoPendente = {
      transactionId: '177',
      operation: 'TX_CONTINUE',
      requestId: 'req-177',
      em: '2026-12-17T14:01:10.000Z'
    };
    const dados = banco([linha()]);
    await registrarRecusaLocalAntesDoEnvio({
      transacaoId: '178', evidencia: evidencia(), contexto: contexto(),
      leitor: dados.leitor, gravador: dados.gravador
    });
    assert.equal(cliente.getEstado().reconciliacaoPendente.transactionId, '177');
    assert.equal(dados.linhas.get('178').status, 'nao_realizada');
  });

  it('o ciclo devolve não realizada sem marcar TX_START executado', async () => {
    const ciclo = await executarCicloCrt({
      bridge: {
        iniciarTransacaoDestaxa: async () => ({
          sucesso: false,
          codigo: 'HOST_RECONCILIATION_PENDING',
          codigoDestaxa: 'HOST_RECONCILIATION_PENDING',
          mensagem: 'Transação 177 sem desfecho conhecido — operação financeira bloqueada',
          local: true,
          origemResposta: '_respostaLocal',
          txStartEnviado: false,
          inicioNativo: false,
          envioExterno: false,
          hostSessionId: 'sessao-221'
        })
      },
      operacao: 'CRT',
      camposEntrada: { venda_id: 221 },
      transactionId: '178',
      vendaId: 221,
      empresaId: null
    });
    assert.equal(ciclo.recusaLocalAntesDoEnvio, true);
    assert.equal(ciclo.status, 'nao_realizada');
    assert.equal(ciclo.financialState, 'INEXISTENT');
    assert.equal(ciclo.ciclo.txStartExecutado, false);
    assert.equal(ciclo.inconclusivo, false);
    assert.equal(ciclo.reconciliacaoObrigatoria, false);

    const enviado = await executarCicloCrt({
      bridge: {
        iniciarTransacaoDestaxa: async () => ({
          sucesso: false,
          codigo: 'HOST_RECONCILIATION_PENDING',
          local: true,
          origemResposta: '_respostaLocal',
          txStartEnviado: true,
          inicioNativo: true,
          envioExterno: true,
          hostSessionId: 'sessao-221',
          financialState: 'UNKNOWN'
        })
      },
      operacao: 'CRT',
      camposEntrada: { venda_id: 221 },
      transactionId: '178',
      vendaId: 221,
      empresaId: null
    });
    assert.equal(enviado.recusaLocalAntesDoEnvio, undefined);
    assert.equal(enviado.inconclusivo, true);
    assert.equal(enviado.financialState, 'UNKNOWN');
  });

  it('código local sem a prova registrada continua UNKNOWN', () => {
    const semProva = classificarResultadoFinanceiro({ codigo: 'HOST_RECONCILIATION_PENDING' });
    assert.equal(semProva.financialState, FINANCIAL_STATES.UNKNOWN);
    const comProva = classificarResultadoFinanceiro({
      codigo: 'HOST_RECONCILIATION_PENDING',
      recusaLocalAntesDoEnvio: true,
      registroRecusaLocal: { registrado: true },
      status: 'nao_realizada',
      financialState: FINANCIAL_STATES.INEXISTENT
    });
    assert.equal(comProva.financialState, FINANCIAL_STATES.INEXISTENT);
  });
});
