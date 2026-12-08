/**
 * TEF-23 — Integridade cancelamento com TEF aprovada.
 * node tests/tef/tef-23-integridade-cancelamento-tef-aprovada.test.js
 */
'use strict';

const assert = require('assert');
const path = require('path');
const fs = require('fs');

const {
  ESTADOS_FINANCEIROS_CDS,
  CODIGOS,
  CONTRATO_CANCELAMENTO_DESTAXA,
  classificarEstadoFinanceiroTef,
  avaliarTefParaCancelamentoVenda,
  podeCancelarRecebimentoLocal
} = require('../../backend/services/vendas/VendaTefIntegridadeCancelamento');

let passou = 0;
let falhou = 0;

function test(nome, fn) {
  return Promise.resolve()
    .then(() => fn())
    .then(() => {
      passou += 1;
      console.log(`  OK  ${nome}`);
    })
    .catch((error) => {
      falhou += 1;
      console.error(`  FALHOU  ${nome}`);
      console.error(`         ${error && error.stack ? error.stack : error}`);
    });
}

function mockDb({ venda, tefs = [] }) {
  return {
    get(sql, params, cb) {
      if (/FROM vendas/i.test(sql)) return cb(null, venda);
      return cb(null, null);
    },
    all(sql, params, cb) {
      if (/FROM tef_transacoes/i.test(sql)) return cb(null, tefs);
      return cb(null, []);
    }
  };
}

async function main() {
  console.log('\n=== TEF-23 — Integridade cancelamento TEF aprovada ===\n');

  await test('contrato Destaxa: estorno comercial desabilitado no CDS', () => {
    assert.strictEqual(CONTRATO_CANCELAMENTO_DESTAXA.estornoComercialHabilitadoNoCds, false);
    assert.strictEqual(CONTRATO_CANCELAMENTO_DESTAXA.operacaoEstorno, 'EST');
    assert.ok(String(CONTRATO_CANCELAMENTO_DESTAXA.motivoBloqueioEstorno).length > 10);
  });

  await test('1) venda sem TEF: cancelamento comercial permitido', async () => {
    const r = await avaliarTefParaCancelamentoVenda(10, {
      db: mockDb({ venda: { id: 10, cancelada: 0, status: 'concluida', tef_transacao_id: null }, tefs: [] })
    });
    assert.strictEqual(r.cancelar_venda_permitido, true);
    assert.strictEqual(r.estado, ESTADOS_FINANCEIROS_CDS.SEM_TEF);
    assert.strictEqual(r.bloqueio, null);
  });

  await test('2) TEF aprovada: cancelamento simples bloqueado', async () => {
    const r = await avaliarTefParaCancelamentoVenda(86, {
      db: mockDb({
        venda: { id: 86, cancelada: 0, status: 'concluida', tef_transacao_id: 14, status_pagamento: 'quitada' },
        tefs: [{
          id: 14,
          venda_id: 86,
          status: 'aprovado',
          nsu: '2904',
          autorizacao: '211139',
          valor: 1,
          tipo: 'cartao_debito',
          bandeira: 'Visa',
          adquirente: 'Userede',
          provedor: 'destaxa'
        }]
      })
    });
    assert.strictEqual(r.cancelar_venda_permitido, false);
    assert.strictEqual(r.estado, ESTADOS_FINANCEIROS_CDS.TEF_APROVADA_SEM_ESTORNO);
    assert.strictEqual(r.bloqueio.codigo, CODIGOS.TEF_APROVADA_SEM_ESTORNO_CONFIRMADO);
    assert.ok(r.mensagem.includes('2904'));
  });

  await test('3) estorno confirmado (TEF cancelada): permite concluir cancelamento comercial', async () => {
    const r = await avaliarTefParaCancelamentoVenda(90, {
      db: mockDb({
        venda: { id: 90, cancelada: 0, status: 'concluida', tef_transacao_id: 20 },
        tefs: [{
          id: 20,
          venda_id: 90,
          status: 'cancelado',
          nsu: '111',
          autorizacao: '222',
          payload_retorno: { estorno: { confirmado: true, financialState: 'CANCELLED' } }
        }]
      })
    });
    assert.strictEqual(r.cancelar_venda_permitido, true);
    assert.strictEqual(r.estado, ESTADOS_FINANCEIROS_CDS.ESTORNO_CONFIRMADO);
  });

  await test('3b) reversao_executada=1 libera cancelamento mesmo com status aprovado (payload cifrado)', () => {
    const classif = classificarEstadoFinanceiroTef({
      id: 14,
      status: 'aprovado',
      nsu: '27111',
      autorizacao: 'fa166',
      reversao_executada: 1,
      reversao_motivo: 'Devolução PIX TEF-28 confirmada'
    });
    assert.strictEqual(classif.permiteCancelamentoComercialSimples, true);
    assert.strictEqual(classif.estado, ESTADOS_FINANCEIROS_CDS.ESTORNO_CONFIRMADO);
    assert.strictEqual(classif.estornoConfirmado, true);
  });

  await test('4) estorno recusado: preserva TEF aprovada e impede falsa baixa', () => {
    const classif = classificarEstadoFinanceiroTef({
      id: 21,
      status: 'aprovado',
      nsu: '333',
      autorizacao: '444',
      payload_retorno: {
        estorno: { solicitado: true, confirmado: false, recusado: true, outcome: 'RECUSADO' }
      }
    });
    assert.strictEqual(classif.permiteCancelamentoComercialSimples, false);
    assert.strictEqual(classif.estado, ESTADOS_FINANCEIROS_CDS.ESTORNO_RECUSADO_OU_INCONCLUSIVO);
    assert.strictEqual(classif.financialState, 'UNCHANGED');
    const guarda = podeCancelarRecebimentoLocal(
      { tef_transacao_id: 21, nsu: '333', autorizacao: '444' },
      { id: 21, status: 'aprovado', nsu: '333', autorizacao: '444' }
    );
    assert.strictEqual(guarda.permitido, false);
  });

  await test('5) estorno desconhecido/timeout/pendente: bloqueia retry e exige reconciliação', () => {
    const pend = classificarEstadoFinanceiroTef({
      id: 22,
      status: 'pendente',
      payload_retorno: { financialState: 'UNKNOWN' }
    });
    assert.strictEqual(pend.permiteCancelamentoComercialSimples, false);
    assert.strictEqual(pend.retryFinanceiroProibido, true);
    assert.strictEqual(pend.bloqueio.codigo, CODIGOS.TEF_PENDENTE_EXIGE_RECONCILIACAO);

    const timeoutEstorno = classificarEstadoFinanceiroTef({
      id: 23,
      status: 'aprovado',
      payload_retorno: {
        estorno: { solicitado: true, confirmado: false, outcome: 'TIMEOUT' }
      }
    });
    assert.strictEqual(timeoutEstorno.retryFinanceiroProibido, true);
    assert.notStrictEqual(timeoutEstorno.estado, ESTADOS_FINANCEIROS_CDS.ESTORNO_CONFIRMADO);
  });

  await test('6) venda cancelada localmente com TEF aprovada: sinaliza divergência sem mudar TEF', async () => {
    const r = await avaliarTefParaCancelamentoVenda(86, {
      db: mockDb({
        venda: { id: 86, cancelada: 1, status: 'cancelada', tef_transacao_id: 14 },
        tefs: [{
          id: 14,
          venda_id: 86,
          status: 'aprovado',
          nsu: '2904',
          autorizacao: '211139'
        }]
      })
    });
    assert.ok(r.divergencia);
    assert.strictEqual(r.divergencia.codigo, CODIGOS.DIVERGENCIA_COMERCIAL_FINANCEIRA);
    assert.strictEqual(r.divergencia.naoAlterarStatusTef, true);
    assert.strictEqual(r.cancelar_venda_permitido, false);
    // classificar não muta status
    assert.strictEqual(r.tefs[0].status, 'aprovado');
  });

  await test('7) regressão TEF-13 INEXISTENT e TEF-14 aprovada', async () => {
    const inexistente = classificarEstadoFinanceiroTef({
      id: 13,
      status: 'nao_realizada',
      nsu: null,
      autorizacao: null,
      payload_retorno: { reconciliacao: { financialState: 'INEXISTENT' } }
    });
    assert.strictEqual(inexistente.permiteCancelamentoComercialSimples, true);
    assert.strictEqual(inexistente.estado, ESTADOS_FINANCEIROS_CDS.TEF_NEGADA_OU_NAO_REALIZADA);

    const aprovada = classificarEstadoFinanceiroTef({
      id: 14,
      status: 'aprovado',
      nsu: '2904',
      autorizacao: '211139'
    });
    assert.strictEqual(aprovada.permiteCancelamentoComercialSimples, false);
    assert.strictEqual(aprovada.naoAlterarStatusTefPorCancelamentoLocal, true);
  });

  await test('avaliação fiscal integra bloqueio TEF (fonte)', () => {
    const src = fs.readFileSync(
      path.join(__dirname, '../../backend/services/vendas/VendaCancelamentoAvaliacaoService.js'),
      'utf8'
    );
    assert.ok(src.includes('avaliarTefParaCancelamentoVenda'));
    assert.ok(src.includes('TEF-23'));
    const cancelSrc = fs.readFileSync(
      path.join(__dirname, '../../backend/services/vendas/VendaCancelamentoService.js'),
      'utf8'
    );
    assert.ok(cancelSrc.includes('classificarEstadoFinanceiroTef'));
    assert.ok(cancelSrc.includes('TEF-23'));
  });

  console.log(`\n${passou} ok, ${falhou} falha(s)`);
  if (falhou > 0) process.exitCode = 1;
}

main();
