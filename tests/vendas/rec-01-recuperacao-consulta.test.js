'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const {
  classificarTentativa,
  classificarVendaInterrompida,
  listarVendasInterrompidas
} = require('../../backend/services/vendas/vendaRecuperacaoConsulta');

function banco(responder) {
  const sqls = [];
  return {
    sqls,
    all(sql, params, callback) {
      sqls.push(String(sql));
      callback(null, responder(String(sql), params || []) || []);
    }
  };
}

function reqOperador(id, extras) {
  return {
    user: { id, ...(extras || {}) },
    query: { terminal_id: 3 },
    headers: {},
    multiCaixaAtivo: true
  };
}

describe('REC-01 consulta de vendas interrompidas', () => {
  it('não trata NSU como aprovação e mantém a venda 165 sem confirmação comercial', () => {
    const tentativa = classificarTentativa({
      id: 119,
      origem: 'tef',
      tipo: 'pix_tef',
      status: 'aprovado',
      nsu: '27252',
      estado_financeiro: 'SUCESSO_CONFIRMADO',
      valor: 27.4
    });
    assert.equal(tentativa.classificacao, 'TRANSACAO_COM_NSU');
    assert.equal(tentativa.aprovacao_inferida_pelo_nsu, false);
    assert.equal(tentativa.status_registrado, 'aprovado');

    const venda = classificarVendaInterrompida({
      id: 165,
      total: 27.4,
      status: 'aguardando_pagamento',
      status_pagamento: 'aguardando_pagamento',
      forma_pagamento: 'pix_tef',
      tef_transacao_id: null
    }, [
      tentativa,
      classificarTentativa({ id: 118, origem: 'tef', status: 'pendente', tipo: 'pix_tef', valor: 27.4 })
    ]);
    assert.equal(venda.venda_id, 165);
    assert.equal(venda.classificacao, 'TRANSACAO_COM_NSU');
    assert.notEqual(venda.classificacao, 'PAGAMENTO_APROVADO');
    assert.equal(venda.confirmacao_comercial, false);
    assert.equal(venda.mais_de_uma_tentativa, true);
    assert.equal(venda.tentativas.length, 2);
    assert.equal(venda.tentativas[0].nsu, '27252');
  });

  it('separa recebimento aberto, inconclusivo e aprovado sem NSU', () => {
    const aberta = classificarVendaInterrompida({ id: 1, status: 'aguardando_pagamento' }, []);
    assert.equal(aberta.classificacao, 'RECEBIMENTO_ABERTO');

    const inconclusiva = classificarVendaInterrompida({ id: 2 }, [
      classificarTentativa({ origem: 'tef', status: 'pendente', estado_financeiro: 'UNKNOWN' })
    ]);
    assert.equal(inconclusiva.classificacao, 'PAGAMENTO_INCONCLUSIVO');

    const aprovada = classificarVendaInterrompida({ id: 3 }, [
      classificarTentativa({ origem: 'tef', status: 'aprovado' })
    ]);
    assert.equal(aprovada.classificacao, 'PAGAMENTO_APROVADO');
    assert.equal(aprovada.tentativas[0].nsu_registrado, false);
  });

  it('lista só o operador e o caixa do terminal e preserva a venda 165', async () => {
    const vendas = [
      {
        id: 165, codigo: 'VND-165', total: 27.4, status: 'aguardando_pagamento',
        status_pagamento: 'aguardando_pagamento', forma_pagamento: 'pix_tef',
        operador_id: 4, caixa_id: 7, caixa_sessao_id: 9, empresa_id: 1, tef_transacao_id: null
      },
      {
        id: 200, total: 10, status: 'aguardando_pagamento', status_pagamento: 'aguardando_pagamento',
        operador_id: 8, caixa_id: 7, caixa_sessao_id: 9, empresa_id: 1
      },
      {
        id: 201, total: 12, status: 'aguardando_pagamento', status_pagamento: 'aguardando_pagamento',
        operador_id: 4, caixa_id: 7, caixa_sessao_id: 3, empresa_id: 1
      },
      {
        id: 202, total: 8, status: 'aguardando_pagamento', status_pagamento: 'aguardando_pagamento',
        operador_id: 4, caixa_id: 7, caixa_sessao_id: 9, empresa_id: 2
      },
      {
        id: 203, total: 5, status: 'aguardando_pagamento', status_pagamento: 'aguardando_pagamento',
        operador_id: 4, caixa_id: 7, caixa_sessao_id: 9, empresa_id: 1
      }
    ];
    const db = banco((sql) => {
      if (sql.includes('PRAGMA')) {
        return [{ name: 'id' }, { name: 'empresa_id' }, { name: 'operador_id' }, { name: 'caixa_sessao_id' }];
      }
      if (sql.includes('FROM caixa_sessoes')) {
        return [{ id: 9, caixa_id: 1, caixa_turno_id: 7, terminal_id: 3, operador_id: 4, status: 'aberto' }];
      }
      if (sql.includes('FROM vendas')) return vendas;
      if (sql.includes('FROM tef_transacoes')) {
        return [
          { id: 119, venda_id: 165, status: 'aprovado', tipo: 'pix_tef', valor: 27.4, nsu: '27252', autorizacao: 'cd3', estado_financeiro: 'SUCESSO_CONFIRMADO' },
          { id: 130, venda_id: 203, status: 'pendente', tipo: 'cartao_debito', valor: 5, nsu: null, estado_financeiro: 'UNKNOWN' }
        ];
      }
      return [];
    });

    const resultado = await listarVendasInterrompidas(db, reqOperador(4, { empresa_id: 1 }));
    assert.equal(resultado.somente_leitura, true);
    assert.equal(resultado.acoes_financeiras, false);
    assert.equal(resultado.escopo.usuario_id, 4);
    assert.equal(resultado.escopo.empresa_id, 1);
    assert.equal(resultado.escopo.caixa_sessao_id, 9);
    assert.equal(resultado.escopo.caixa_id, 7);
    assert.deepEqual(resultado.vendas.map((v) => v.venda_id), [165, 203]);
    const venda165 = resultado.vendas.find((v) => v.venda_id === 165);
    assert.equal(venda165.classificacao, 'TRANSACAO_COM_NSU');
    assert.equal(venda165.confirmacao_comercial, false);
    assert.equal(venda165.tentativas[0].nsu, '27252');
    assert.equal(resultado.vendas.find((v) => v.venda_id === 203).classificacao, 'PAGAMENTO_INCONCLUSIVO');
    assert.equal(db.sqls.some((sql) => /\b(INSERT|UPDATE|DELETE|REPLACE)\b/i.test(sql)), false);
  });

  it('não chama cobrança, confirmação ou DLL', () => {
    const fonte = fs.readFileSync(
      path.join(__dirname, '../../backend/services/vendas/vendaRecuperacaoConsulta.js'),
      'utf8'
    );
    assert.equal(/\b(INSERT|UPDATE|DELETE|REPLACE)\b/.test(fonte), false);
    assert.equal(fonte.includes('/tef/pagar'), false);
    assert.equal(fonte.includes('confirmar-tef'), false);
    assert.equal(fonte.includes('NativeHost'), false);
  });
});
