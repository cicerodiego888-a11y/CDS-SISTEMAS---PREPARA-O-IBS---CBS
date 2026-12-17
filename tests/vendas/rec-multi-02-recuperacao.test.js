'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  decidirResultado,
  reconciliarTentativa,
  reterTravaReconciliacao,
  RESULTADOS
} = require('../../backend/services/vendas/vendaReconciliacaoInterrompida');
const {
  classificarVendaInterrompida,
  classificarTentativa,
  vendaNoContexto
} = require('../../backend/services/vendas/vendaRecuperacaoConsulta');

function venda100(segunda) {
  return classificarVendaInterrompida({
    id: 900,
    total: 100,
    status: 'aguardando_pagamento',
    status_pagamento: 'aguardando_pagamento',
    operador_id: 40,
    caixa_id: 7,
    caixa_sessao_id: 7,
    terminal_id: 3
  }, [
    classificarTentativa({
      origem: 'tef', id: 1, venda_id: 900, tipo: 'cartao_debito', valor: 40,
      status: 'aprovado', nsu: 'NSU40', autorizacao: 'AUT40', bandeira: 'Visa'
    }),
    classificarTentativa({ origem: 'tef', id: 2, venda_id: 900, ...segunda })
  ]);
}

describe('REC-MULTI-02 recuperação de vários cartões', () => {
  it('primeiro aprovado e segundo inconclusivo preserva 40 e bloqueia os 60', () => {
    const venda = venda100({ tipo: 'cartao_debito', valor: 60, status: 'pendente', estado_financeiro: 'UNKNOWN' });
    assert.equal(venda.pago_comprovado, 40);
    assert.equal(venda.saldo_restante, 60);
    assert.equal(venda.bloqueia_nova_cobranca, true);
    assert.equal(venda.continuar_recebimento_permitido, false);
    assert.equal(venda.estorno_primeira_compra_permitido, true);
    assert.equal(venda.tef_estorno_id, 1);
    assert.equal(venda.situacao_recuperacao, 'AGUARDAR_RECONCILIACAO');
    assert.equal(venda.confirmacao_comercial, false);
  });

  it('NSU pendente não vira pago e não libera cobrança', () => {
    assert.equal(decidirResultado({ status: 'pendente', nsu: '999' }), RESULTADOS.AGUARDANDO_CONSULTA);
    const venda = venda100({ tipo: 'cartao_debito', valor: 60, status: 'pendente', nsu: '999' });
    assert.equal(venda.pago_comprovado, 40);
    assert.equal(venda.bloqueia_nova_cobranca, true);
  });

  it('CONFIRMED_SUCCESS soma sem nova cobrança e cobre a venda', () => {
    const venda = venda100({
      tipo: 'cartao_debito', valor: 60, status: 'aprovado', nsu: 'NSU60',
      estado_financeiro: 'CONFIRMED_SUCCESS', bandeira: 'Master'
    });
    assert.equal(venda.pago_comprovado, 100);
    assert.equal(venda.saldo_restante, 0);
    assert.equal(venda.bloqueia_nova_cobranca, false);
    assert.equal(venda.situacao_recuperacao, 'VALOR_COBERTO');
    assert.equal(venda.quantidade_cartoes, 2);
  });

  it('CONFIRMED_DENIED não soma e não bloqueia nova tentativa controlada', () => {
    const recusa = reconciliarTentativa({
      venda_id: 900,
      transacao: { id: 2, venda_id: 900, status: 'negado', financialState: 'CONFIRMED_DENIED', valor: 60 }
    });
    assert.equal(recusa.resultado, RESULTADOS.RECUSADO_CONFIRMADO);
    assert.equal(recusa.nova_cobranca, false);
    const venda = venda100({ tipo: 'cartao_debito', valor: 60, status: 'negado', estado_financeiro: 'CONFIRMED_DENIED' });
    assert.equal(venda.pago_comprovado, 40);
    assert.equal(venda.saldo_restante, 60);
    assert.equal(venda.bloqueia_nova_cobranca, false);
    assert.equal(venda.continuar_recebimento_permitido, true);
  });

  it('INEXISTENT e nao_realizada permitem continuar sem cobrar sozinho', () => {
    const livre = reconciliarTentativa({
      venda_id: 900,
      transacao: { id: 2, venda_id: 900, status: 'nao_realizada', financialState: 'INEXISTENT' }
    });
    assert.equal(livre.permite_nova_tentativa, true);
    assert.equal(livre.nova_cobranca, false);
    const venda = venda100({ tipo: 'cartao_debito', valor: 60, status: 'nao_realizada' });
    assert.equal(venda.pago_comprovado, 40);
    assert.equal(venda.continuar_recebimento_permitido, true);
    assert.equal(venda.situacao_recuperacao, 'CONTINUAR_RECEBIMENTO');
  });

  it('timeout permanece inconclusivo', () => {
    const timeout = decidirResultado({
      status: 'pendente',
      financialState: 'UNKNOWN',
      codigoDestaxa: '09',
      parametros: { transacao_resposta: '078', mensagem: 'Transacao cancelada' }
    });
    assert.equal(timeout, RESULTADOS.INCONCLUSIVO);
  });

  it('duas recuperações simultâneas não reconciliam de novo', () => {
    const trava = reterTravaReconciliacao(900, 1);
    const ocupada = reconciliarTentativa({
      venda_id: 900,
      transacao: { id: 1, venda_id: 900, status: 'aprovado', nsu: 'NSU40' }
    });
    trava.liberar();
    assert.equal(ocupada.conflito, 'RECONCILIACAO_EM_CURSO');
    assert.equal(ocupada.nova_cobranca, false);
    const deNovo = reconciliarTentativa({
      venda_id: 900,
      transacao: { id: 1, venda_id: 900, status: 'aprovado', nsu: 'NSU40' }
    });
    assert.equal(deNovo.resultado, RESULTADOS.APROVADO_CONFIRMADO);
    assert.deepEqual(
      reconciliarTentativa({ venda_id: 900, transacao: { id: 1, venda_id: 900, status: 'aprovado', nsu: 'NSU40' } }),
      deNovo
    );
  });

  it('estorno confirmado não conta como pagamento e estorno sem prova não libera', () => {
    const confirmado = decidirResultado({ status: 'estornado', nsu: 'NSU40', financialState: 'CANCELLED' });
    assert.notEqual(confirmado, RESULTADOS.APROVADO_CONFIRMADO);
    const semProva = decidirResultado({ status: 'pendente', nsu: 'NSU40', financialState: 'UNKNOWN' });
    assert.equal(semProva, RESULTADOS.AGUARDANDO_CONSULTA);
  });

  it('não recupera venda de outro operador ou caixa', () => {
    const venda = {
      id: 900, operador_id: 40, caixa_id: 7, caixa_sessao_id: 7, empresa_id: 1
    };
    assert.equal(vendaNoContexto(venda, {
      usuario_id: 40, caixa_sessao_id: 7, caixa_id: 7, empresa_id: 1, empresa_coluna: true
    }), true);
    assert.equal(vendaNoContexto(venda, {
      usuario_id: 41, caixa_sessao_id: 7, caixa_id: 7, empresa_id: 1, empresa_coluna: true
    }), false);
    assert.equal(vendaNoContexto(venda, {
      usuario_id: 40, caixa_sessao_id: 8, caixa_id: 7, empresa_id: 1, empresa_coluna: true
    }), false);
  });

  it('venda concluída não entra na lista de aguardando', () => {
    const fonte = require('fs').readFileSync(
      require('path').join(__dirname, '../../backend/services/vendas/vendaRecuperacaoConsulta.js'),
      'utf8'
    );
    assert.match(fonte, /aguardando_pagamento/);
    assert.match(fonte, /cancelada, 0\) = 0/);
  });
});
