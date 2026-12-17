'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const {
  reconciliarTentativa,
  reterTravaReconciliacao
} = require('../../backend/services/vendas/vendaReconciliacaoInterrompida');

const venda165 = {
  venda_id: 165,
  transacao: {
    id: 119,
    venda_id: 165,
    tipo: 'pix_tef',
    status: 'aprovado',
    nsu: '27252',
    autorizacao: 'cd3de43fd6c0478c96696aa80940df48',
    financialState: 'CONFIRMED_SUCCESS',
    valor: 27.4
  },
  tentativas: [
    { id: 119, nsu: '27252', status: 'aprovado' },
    { id: 118, nsu: null, status: 'pendente' }
  ]
};

describe('REC-02 reconciliação simulada', () => {
  it('reconhece aprovação comprovada sem nova cobrança e sem confirmar a venda', () => {
    const primeira = reconciliarTentativa(venda165);
    const segunda = reconciliarTentativa(venda165);
    assert.equal(primeira.resultado, 'APROVADO_CONFIRMADO');
    assert.equal(primeira.nova_cobranca, false);
    assert.equal(primeira.transacao_nova, null);
    assert.equal(primeira.confirmacao_comercial, false);
    assert.equal(primeira.venda_alterada, false);
    assert.equal(primeira.transacao_original_id, 119);
    assert.deepEqual(segunda, primeira);
    assert.equal(segunda.tentativas_preservadas.length, 2);
    assert.equal(segunda.tentativas_preservadas[1].id, 118);
  });

  it('não trata NSU nem timeout como recusa ou aprovação', () => {
    const soNsu = reconciliarTentativa({
      venda_id: 165,
      transacao: { id: 119, venda_id: 165, status: 'pendente', nsu: '27252' }
    });
    assert.equal(soNsu.resultado, 'AGUARDANDO_CONSULTA');
    assert.equal(soNsu.nova_cobranca, false);
    assert.notEqual(soNsu.resultado, 'APROVADO_CONFIRMADO');

    const timeout = reconciliarTentativa({
      venda_id: 177,
      transacao: {
        id: 125,
        venda_id: 177,
        status: 'pendente',
        financialState: 'UNKNOWN',
        codigoDestaxa: '09',
        parametros: { transacao_resposta: '078', mensagem: 'Transacao cancelada' }
      }
    });
    assert.equal(timeout.resultado, 'INCONCLUSIVO');
    assert.notEqual(timeout.resultado, 'RECUSADO_CONFIRMADO');
    assert.equal(timeout.permite_nova_tentativa, false);
    assert.equal(timeout.bloqueia_pinpad, true);
  });

  it('recusa comprovada não vira aprovação e não cobra', () => {
    const recusa = reconciliarTentativa({
      venda_id: 10,
      transacao: { id: 9, venda_id: 10, status: 'negado', financialState: 'CONFIRMED_DENIED' },
      consultaSimulada: { simulada: true, financialState: 'CONFIRMED_DENIED' }
    });
    assert.equal(recusa.resultado, 'RECUSADO_CONFIRMADO');
    assert.equal(recusa.nova_cobranca, false);
    assert.equal(recusa.permite_nova_tentativa, false);
  });

  it('não realizada confirmada permite nova tentativa só na decisão, sem executá-la', () => {
    const livre = reconciliarTentativa({
      venda_id: 11,
      transacao: { id: 8, venda_id: 11, status: 'nao_realizada', financialState: 'INEXISTENT' }
    });
    assert.equal(livre.resultado, 'NAO_REALIZADO_CONFIRMADO');
    assert.equal(livre.permite_nova_tentativa, true);
    assert.equal(livre.nova_cobranca, false);
    assert.equal(livre.transacao_nova, null);
  });

  it('a segunda rotina simultânea não reconcilia de novo', () => {
    const trava = reterTravaReconciliacao(165, 119);
    assert.equal(trava.ok, true);
    const ocupada = reconciliarTentativa(venda165);
    trava.liberar();
    assert.equal(ocupada.resultado, 'AGUARDANDO_CONSULTA');
    assert.equal(ocupada.conflito, 'RECONCILIACAO_EM_CURSO');
    assert.equal(ocupada.nova_cobranca, false);
    assert.equal(ocupada.tentativas_preservadas.length, 2);
  });

  it('recusa operação real e não grava nada', () => {
    assert.throws(
      () => reconciliarTentativa({ consultaReal: true, transacao: { id: 1, venda_id: 1 } }),
      (erro) => erro.codigo === 'OPERACAO_REAL_BLOQUEADA'
    );
    const fonte = fs.readFileSync(
      path.join(__dirname, '../../backend/services/vendas/vendaReconciliacaoInterrompida.js'),
      'utf8'
    );
    assert.equal(/\b(INSERT|UPDATE|DELETE)\b/.test(fonte), false);
    assert.equal(fonte.includes('iniciaTransacaoDestaxa'), false);
    assert.equal(fonte.includes('DestaxaNativeHostClient'), false);
  });
});
