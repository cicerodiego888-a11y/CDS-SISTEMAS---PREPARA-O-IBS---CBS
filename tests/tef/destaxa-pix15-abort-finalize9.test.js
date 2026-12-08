'use strict';

/**
 * DESTAXA-PIX-15 — testes isolados FINALIZE(9) (sem DLL real / sem banco oficial).
 */
const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const {
  ESTADOS_ABORT,
  FINALIZACAO_CANCELAR,
  FINALIZACAO_CONFIRMAR,
  classificarResultadoAbortPix,
  abortarPixEmAndamento,
  limparEstadoAbortTeste,
  ehTipoPix
} = require('../../backend/services/tef/destaxa/destaxaPixAbortService');

describe('DESTAXA-PIX-15 — abort PIX FINALIZE(9)', () => {
  beforeEach(() => {
    limparEstadoAbortTeste();
  });

  it('1) solicita FINALIZE(9) e nunca FINALIZE(0)', async () => {
    const chamadas = [];
    const r = await abortarPixEmAndamento({
      transacaoId: 100,
      vendaId: 50
    }, {
      transacao: { id: 100, tipo: 'pix_tef', status: 'pendente' },
      continuidade: { transacaoId: 100, sessaoHost: { pid: 1 } },
      async executarFinalize9(pedido) {
        chamadas.push(pedido);
        assert.equal(pedido.confirmacao, FINALIZACAO_CANCELAR);
        assert.equal(pedido.confirmacaoProibida, FINALIZACAO_CONFIRMAR);
        return {
          dll_chamada: true,
          cancelConfirmed: true,
          status: 'cancelado',
          financialState: 'CONFIRMED_CANCELLED',
          confirmacaoEnviada: 9
        };
      }
    });
    assert.equal(chamadas.length, 1);
    assert.equal(chamadas[0].confirmacao, 9);
    assert.notEqual(chamadas[0].confirmacao, 0);
    assert.equal(r.cancelConfirmed, true);
    assert.equal(r.confirmacaoEnviada, 9);
  });

  it('2) FINALIZE(0) nunca utilizado como abortamento (guarda)', async () => {
    const r = await abortarPixEmAndamento({ transacaoId: 101 }, {
      transacao: { tipo: 'pix_tef', status: 'pendente' },
      async executarFinalize9() {
        return { confirmacaoEnviada: 0, sucesso: true, status: 'cancelado' };
      }
    });
    assert.equal(r.codigo, 'PIX_ABORT_FINALIZE0_PROIBIDO');
    assert.equal(r.cancelConfirmed, false);
    assert.equal(r.podeNovaCobranca, false);
  });

  it('3) mesmo identificador de sessão e transação', async () => {
    const r = await abortarPixEmAndamento({ transacaoId: 102 }, {
      transacao: { tipo: 'pix_tef', status: 'pendente' },
      continuidade: { transacaoId: 999, sessaoHost: { pid: 7 } },
      async executarFinalize9() {
        throw new Error('não deve chamar');
      }
    });
    assert.equal(r.estado, ESTADOS_ABORT.SESSAO_DIVERGENTE);
    assert.equal(r.dll_chamada, false);
  });

  it('4) duplo clique / concorrência', async () => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const p1 = abortarPixEmAndamento({ transacaoId: 103 }, {
      transacao: { tipo: 'pix_tef', status: 'pendente' },
      async executarFinalize9() {
        await gate;
        return { cancelConfirmed: true, status: 'cancelado', financialState: 'CONFIRMED_CANCELLED', dll_chamada: true };
      }
    });
    await Promise.resolve();
    const p2 = await abortarPixEmAndamento({ transacaoId: 103 }, {
      transacao: { tipo: 'pix_tef', status: 'pendente' },
      async executarFinalize9() {
        throw new Error('segundo não deve executar');
      }
    });
    assert.equal(p2.estado, ESTADOS_ABORT.JA_EM_ANDAMENTO);
    assert.equal(p2.podeNovaCobranca, false);
    release();
    const r1 = await p1;
    assert.equal(r1.cancelConfirmed, true);
  });

  it('5) cancelamento repetido é idempotente', async () => {
    const exec = async () => ({
      cancelConfirmed: true,
      status: 'cancelado',
      financialState: 'CONFIRMED_CANCELLED',
      dll_chamada: true
    });
    const a = await abortarPixEmAndamento({ transacaoId: 104 }, {
      transacao: { tipo: 'pix_tef', status: 'pendente' },
      executarFinalize9: exec
    });
    const b = await abortarPixEmAndamento({ transacaoId: 104 }, {
      transacao: { tipo: 'pix_tef', status: 'pendente' },
      executarFinalize9: async () => {
        throw new Error('não repetir FINALIZE(9)');
      }
    });
    assert.equal(a.cancelConfirmed, true);
    assert.equal(b.idempotente, true);
    assert.equal(b.cancelConfirmed, true);
    assert.equal(b.dll_chamada, false);
  });

  it('6) resposta de cancelamento confirmado', () => {
    const c = classificarResultadoAbortPix({
      cancelConfirmed: true,
      status: 'cancelado',
      financialState: 'CONFIRMED_CANCELLED'
    });
    assert.equal(c.estado, ESTADOS_ABORT.CANCELAMENTO_CONFIRMADO);
    assert.equal(c.podeLiberarVenda, true);
    assert.equal(c.podeNovaCobranca, true);
  });

  it('7) pagamento aprovado durante corrida de cancelamento', () => {
    const c = classificarResultadoAbortPix({
      aprovado: true,
      status: 'aprovado',
      nsu: '27199',
      financialState: 'CONFIRMED_SUCCESS'
    });
    assert.equal(c.estado, ESTADOS_ABORT.PAGAMENTO_APROVADO);
    assert.equal(c.cancelConfirmed, false);
    assert.equal(c.podeNovaCobranca, false);
    assert.equal(c.nsu, '27199');
  });

  it('8) resultado negado', () => {
    const c = classificarResultadoAbortPix({ status: 'negado', financialState: 'CONFIRMED_DENIED' });
    assert.equal(c.estado, ESTADOS_ABORT.NEGADO);
    assert.equal(c.cancelConfirmed, false);
    assert.equal(c.podeLiberarVenda, true);
  });

  it('9) timeout', () => {
    const c = classificarResultadoAbortPix({ codigo: '09', mensagem: 'timeout', timeout: true });
    assert.equal(c.estado, ESTADOS_ABORT.TIMEOUT);
    assert.equal(c.cancelConfirmed, false);
    assert.equal(c.podeNovaCobranca, false);
  });

  it('10) UNKNOWN nunca vira cancelamento confirmado', () => {
    const c = classificarResultadoAbortPix({ status: 'pendente', financialState: 'UNKNOWN', inconclusivo: true });
    assert.equal(c.estado, ESTADOS_ABORT.UNKNOWN);
    assert.equal(c.cancelConfirmed, false);
    assert.equal(c.podeLiberarVenda, false);
  });

  it('11) falha de comunicação com NativeHost', async () => {
    const r = await abortarPixEmAndamento({ transacaoId: 105 }, {
      transacao: { tipo: 'pix_tef', status: 'pendente' },
      async executarFinalize9() {
        throw new Error('host down');
      }
    });
    assert.equal(r.estado, ESTADOS_ABORT.FALHA_COMUNICACAO);
    assert.equal(r.podeNovaCobranca, false);
    assert.equal(r.dll_chamada, false);
  });

  it('12) reconciliação antes de liberar a venda', async () => {
    const r = await abortarPixEmAndamento({ transacaoId: 106 }, {
      transacao: { tipo: 'pix_tef', status: 'pendente' },
      async executarFinalize9() {
        return { status: 'pendente', financialState: 'UNKNOWN', inconclusivo: true, dll_chamada: true };
      }
    });
    assert.equal(r.podeLiberarVenda, false);
    assert.equal(r.cancelConfirmed, false);
  });

  it('13) bloqueio de nova cobrança em inconclusivo + segundo FINALIZE(9) bloqueado', async () => {
    await abortarPixEmAndamento({ transacaoId: 107 }, {
      transacao: { tipo: 'pix_tef', status: 'pendente' },
      async executarFinalize9() {
        return { status: 'pendente', financialState: 'UNKNOWN', inconclusivo: true, dll_chamada: true };
      }
    });
    const r2 = await abortarPixEmAndamento({ transacaoId: 107 }, {
      transacao: { tipo: 'pix_tef', status: 'pendente' },
      async executarFinalize9() {
        throw new Error('segundo FINALIZE(9) proibido');
      }
    });
    assert.equal(r2.codigo, 'PIX_ABORT_JA_SOLICITADO_INCONCLUSIVO');
    assert.equal(r2.podeNovaCobranca, false);
  });

  it('14) regressão continuidade PIX — código PDV chama /tef/abortar-pix', () => {
    const pdv = fs.readFileSync(path.join(__dirname, '../../frontend/pdv/js/pdv.js'), 'utf8');
    assert.match(pdv, /\/tef\/abortar-pix/);
    assert.match(pdv, /Cancelando pagamento/);
    assert.match(pdv, /Pagamento cancelado/);
    assert.match(pdv, /Verificando pagamento anterior/);
    const rota = fs.readFileSync(path.join(__dirname, '../../backend/rotas/tef.js'), 'utf8');
    assert.match(rota, /abortar-pix/);
    assert.match(rota, /abortarPixEmAndamento/);
  });

  it('15) preservação débito/crédito — abort só para PIX', () => {
    assert.equal(ehTipoPix('pix_tef'), true);
    assert.equal(ehTipoPix('cartao_debito'), false);
    assert.equal(ehTipoPix('cartao_credito'), false);
  });

  it('débito/crédito rejeitados no serviço', async () => {
    const r = await abortarPixEmAndamento({ transacaoId: 108 }, {
      transacao: { tipo: 'cartao_debito', status: 'pendente' },
      async executarFinalize9() {
        throw new Error('não deve');
      }
    });
    assert.equal(r.codigo, 'PIX_ABORT_NAO_E_PIX');
  });

  it('evidência FINALIZE(9) no TefManager', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../backend/services/tef/TefManager.js'), 'utf8');
    assert.match(src, /abortarPixCorrente/);
    assert.match(src, /FINALIZACAO_CANCELAR/);
    assert.match(src, /confirmacao: FINALIZACAO_CANCELAR/);
    assert.match(src, /DESTAXA_PIX_ABORT_REAL_ENABLED/);
    assert.doesNotMatch(
      src.slice(src.indexOf('abortarPixCorrente'), src.indexOf('abortarPixCorrente') + 2500),
      /confirmacao: FINALIZACAO_CONFIRMAR/
    );
  });
});
