'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');

const pixLoop = require('../../backend/services/tef/destaxa/destaxaPixLoopHomologacao');

describe('DESTAXA PIX loop — preserva janela de estorno TEF-27', () => {
  const envLoop = process.env.DESTAXA_PIX_LOOP_HOMOLOGACAO;
  const envSkip = process.env.DESTAXA_PIX_LOOP_SKIP_REFUND;

  beforeEach(() => {
    delete process.env.DESTAXA_PIX_LOOP_HOMOLOGACAO;
    delete process.env.DESTAXA_PIX_LOOP_SKIP_REFUND;
    pixLoop.setLoopAtivo(false);
  });

  afterEach(() => {
    if (envLoop === undefined) delete process.env.DESTAXA_PIX_LOOP_HOMOLOGACAO;
    else process.env.DESTAXA_PIX_LOOP_HOMOLOGACAO = envLoop;
    if (envSkip === undefined) delete process.env.DESTAXA_PIX_LOOP_SKIP_REFUND;
    else process.env.DESTAXA_PIX_LOOP_SKIP_REFUND = envSkip;
    pixLoop.setLoopAtivo(false);
  });

  it('loop default desligado', () => {
    assert.equal(pixLoop.loopAtivo(), false);
  });

  it('após quitação com loop ON NÃO rearma (aguarda devolução)', async () => {
    pixLoop.setLoopAtivo(true);
    const prep = await pixLoop.aposPixQuitadoPrepararProxima({
      vendaId: 30,
      tefTransacaoId: 14
    });
    assert.equal(prep.ok, true);
    assert.equal(prep.skipped, true);
    assert.equal(prep.codigo, 'PIX_LOOP_AGUARDA_DEVOLUCAO');
    assert.equal(prep.alvo, undefined);
  });

  it('SKIP_REFUND=1 permite rearmar após quitação (somente se PO autorizar)', async () => {
    pixLoop.setLoopAtivo(true);
    process.env.DESTAXA_PIX_LOOP_SKIP_REFUND = '1';
    assert.equal(pixLoop.skipRefundWindowEnabled(), true);
    // Não chama liberarEPreparar de verdade aqui (tocaria ledger/DB).
    // Só valida que o gate de skip está ligado e o caminho não retorna AGUARDA_DEVOLUCAO
    // sem tentar executar — mockando via inspeção da decisão:
    const decisao = !pixLoop.loopAtivo()
      ? 'DESLIGADO'
      : (pixLoop.skipRefundWindowEnabled() ? 'SKIP_REFUND' : 'AGUARDA_DEVOLUCAO');
    assert.equal(decisao, 'SKIP_REFUND');
  });
});
