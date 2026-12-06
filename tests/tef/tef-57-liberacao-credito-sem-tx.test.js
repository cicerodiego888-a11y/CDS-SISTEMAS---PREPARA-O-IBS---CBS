'use strict';

/**
 * TEF-57 — Cancelamento venda 99 + liberação slot crédito sem TX.
 * node tests/tef/tef-57-liberacao-credito-sem-tx.test.js
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tef28 = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
const {
  executarEncerramentoTef57,
  FRASE_LIBERACAO,
  VENDA_ALVO,
  PERMIT_ALVO
} = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef57Encerramento');

let ok = 0;
let falhas = 0;

function test(nome, fn) {
  return Promise.resolve()
    .then(() => fn())
    .then(() => {
      ok += 1;
      console.log(`  OK  ${nome}`);
    })
    .catch((err) => {
      falhas += 1;
      console.error(`  FAIL  ${nome}`);
      console.error(`        ${err && err.stack ? err.stack : err}`);
    });
}

function prepararSlotCreditoVinculado99(permitId = PERMIT_ALVO) {
  process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';
  const ativ = tef28.ativarSessaoTef28({
    confirmacao_operador: true,
    frase_confirmacao: tef28.FRASE_CONFIRMACAO_ATIVACAO,
    usuarioNome: 'teste-tef57'
  });
  assert.strictEqual(ativ.ok, true, ativ.mensagem || ativ.codigo);
  const ledgerPath = tef28.obterCaminhoLedger();
  const raw = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
  const slot = raw.sessao.slots['TEF27-CREDITO'];
  slot.vendaId = 99;
  slot.estado = tef28.ESTADOS_SLOT.PRONTO_PAGAMENTO;
  slot.fases.PAGAMENTO.permitId = permitId;
  slot.fases.PAGAMENTO.status = tef28.ESTADOS_PERMIT.ISSUED;
  slot.fases.PAGAMENTO.consumidoEm = null;
  slot.fases.PAGAMENTO.resultado = null;
  // Débito com estado distinto para verificar preservação
  raw.sessao.slots['TEF27-DEBITO'].vendaId = 96;
  raw.sessao.slots['TEF27-DEBITO'].estado = tef28.ESTADOS_SLOT.PAGAMENTO_EM_CURSO;
  fs.writeFileSync(ledgerPath, JSON.stringify(raw, null, 2), 'utf8');
  return {
    ledgerPath,
    permitId,
    debitoEstado: raw.sessao.slots['TEF27-DEBITO'].estado,
    debitoVenda: raw.sessao.slots['TEF27-DEBITO'].vendaId,
    pixEstado: raw.sessao.slots['TEF27-PIX'].estado
  };
}

function pedidoOk(overrides = {}) {
  return {
    venda_id: 99,
    confirmacao_liberacao: FRASE_LIBERACAO,
    confirmacao_explicita_operador: true,
    evidencia_sem_tx_financeira: true,
    operador: 'teste-tef57',
    motivo: 'teste TEF-57',
    permit_id: PERMIT_ALVO,
    ...overrides
  };
}

async function main() {
  console.log('\n=== TEF-57 — Liberação crédito sem TX ===\n');
  const ledgerTmp = path.join(os.tmpdir(), `tef57-${process.pid}.json`);
  tef28.configurarCaminhoLedgerParaTeste(ledgerTmp);
  process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';

  await test('ledger: libera vínculo, revoga permit, não emite novo, preserva débito/PIX', () => {
    if (fs.existsSync(ledgerTmp)) fs.unlinkSync(ledgerTmp);
    const pre = prepararSlotCreditoVinculado99();
    const out = tef28.liberarCreditoSemTxTef57({
      confirmacao_liberacao: tef28.FRASE_LIBERACAO_CREDITO_TEF57,
      confirmacao_explicita_operador: true,
      evidencia_sem_tx_financeira: true,
      venda_cancelada_confirmada: true,
      venda_id: 99,
      permit_id: pre.permitId
    });
    assert.strictEqual(out.ok, true, out.mensagem || out.codigo);
    assert.strictEqual(out.estado, tef28.ESTADOS_SLOT.AGUARDANDO_VINCULO);
    assert.strictEqual(out.permitNovo, null);
    assert.strictEqual(out.novoPermitEmitido, false);
    assert.strictEqual(out.exigeReativacaoOuReemissaoPermit, true);
    assert.strictEqual(out.permitAnterior.permitId, pre.permitId);
    assert.ok(out.permitsRevogados.length >= 1);

    const snap = tef28.inspecionarSessaoTef28();
    const credito = snap.sessao.slots['TEF27-CREDITO'];
    assert.strictEqual(credito.vendaId, null);
    assert.strictEqual(credito.estado, 'AGUARDANDO_VINCULO');
    assert.strictEqual(credito.fases.PAGAMENTO.status, 'BLOQUEADO');
    assert.strictEqual(credito.fases.PAGAMENTO.permitId, pre.permitId);
    assert.ok(credito.vinculoEncerradoTef57);
    assert.strictEqual(credito.vinculoEncerradoTef57.reutilizavel, false);

    assert.strictEqual(snap.sessao.slots['TEF27-DEBITO'].estado, pre.debitoEstado);
    assert.strictEqual(snap.sessao.slots['TEF27-DEBITO'].vendaId, pre.debitoVenda);
    assert.strictEqual(snap.sessao.slots['TEF27-PIX'].estado, pre.pixEstado);
    assert.strictEqual(snap.sessao.status, 'ATIVA');
  });

  await test('recusa permit CONSUMED', () => {
    if (fs.existsSync(ledgerTmp)) fs.unlinkSync(ledgerTmp);
    prepararSlotCreditoVinculado99();
    const ledgerPath = tef28.obterCaminhoLedger();
    const raw = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
    raw.sessao.slots['TEF27-CREDITO'].fases.PAGAMENTO.status = 'CONSUMED';
    raw.sessao.slots['TEF27-CREDITO'].fases.PAGAMENTO.consumidoEm = new Date().toISOString();
    fs.writeFileSync(ledgerPath, JSON.stringify(raw, null, 2), 'utf8');
    const out = tef28.liberarCreditoSemTxTef57({
      confirmacao_liberacao: tef28.FRASE_LIBERACAO_CREDITO_TEF57,
      confirmacao_explicita_operador: true,
      evidencia_sem_tx_financeira: true,
      venda_cancelada_confirmada: true,
      venda_id: 99
    });
    assert.strictEqual(out.ok, false);
    assert.strictEqual(out.codigo, 'TEF57_PERMIT_CONSUMIDO');
  });

  await test('recusa slot divergente / inconclusivo', () => {
    if (fs.existsSync(ledgerTmp)) fs.unlinkSync(ledgerTmp);
    prepararSlotCreditoVinculado99();
    let out = tef28.liberarCreditoSemTxTef57({
      confirmacao_liberacao: tef28.FRASE_LIBERACAO_CREDITO_TEF57,
      confirmacao_explicita_operador: true,
      evidencia_sem_tx_financeira: true,
      venda_cancelada_confirmada: true,
      venda_id: 98
    });
    assert.strictEqual(out.ok, false);
    assert.strictEqual(out.codigo, 'TEF57_VINCULO_DIVERGENTE');

    const ledgerPath = tef28.obterCaminhoLedger();
    const raw = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
    raw.sessao.slots['TEF27-CREDITO'].estado = 'PAGAMENTO_EM_CURSO';
    fs.writeFileSync(ledgerPath, JSON.stringify(raw, null, 2), 'utf8');
    out = tef28.liberarCreditoSemTxTef57({
      confirmacao_liberacao: tef28.FRASE_LIBERACAO_CREDITO_TEF57,
      confirmacao_explicita_operador: true,
      evidencia_sem_tx_financeira: true,
      venda_cancelada_confirmada: true,
      venda_id: 99
    });
    assert.strictEqual(out.ok, false);
    assert.strictEqual(out.codigo, 'TEF57_SLOT_INCONCLUSIVO');
  });

  await test('orquestração: venda com pagamento bloqueia', async () => {
    if (fs.existsSync(ledgerTmp)) fs.unlinkSync(ledgerTmp);
    prepararSlotCreditoVinculado99();
    const out = await executarEncerramentoTef57(pedidoOk(), {
      cancelarVenda: async () => {
        const err = new Error('Venda possui pagamento registrado');
        err.code = 'TEF57_VENDA_COM_PAGAMENTO';
        throw err;
      }
    });
    assert.strictEqual(out.ok, false);
    assert.strictEqual(out.codigo, 'TEF57_VENDA_COM_PAGAMENTO');
  });

  await test('orquestração: venda com TEF bloqueia', async () => {
    if (fs.existsSync(ledgerTmp)) fs.unlinkSync(ledgerTmp);
    prepararSlotCreditoVinculado99();
    const out = await executarEncerramentoTef57(pedidoOk(), {
      cancelarVenda: async () => {
        const err = new Error('Existem transações TEF');
        err.code = 'TEF57_VENDA_COM_TEF';
        throw err;
      }
    });
    assert.strictEqual(out.ok, false);
    assert.strictEqual(out.codigo, 'TEF57_VENDA_COM_TEF');
  });

  await test('orquestração segura completa + ids proíbem 99 + gate OFF', async () => {
    if (fs.existsSync(ledgerTmp)) fs.unlinkSync(ledgerTmp);
    prepararSlotCreditoVinculado99();
    let cancelou = false;
    const out = await executarEncerramentoTef57(pedidoOk(), {
      cancelarVenda: async (o) => {
        assert.strictEqual(o.vendaId, 99);
        assert.strictEqual(o.exigirSemTefNemPagamento, true);
        cancelou = true;
        return {
          ok: true,
          alterado: true,
          venda_id: 99,
          status: 'cancelada',
          status_pagamento: 'cancelada',
          cancelada: 1
        };
      }
    });
    assert.strictEqual(cancelou, true);
    assert.strictEqual(out.ok, true, out.mensagem || out.codigo);
    assert.strictEqual(out.gateGlobalLigado, false);
    assert.strictEqual(out.novoPermitEmitido, false);
    assert.strictEqual(out.transactionAttempted, false);
    assert.strictEqual(out.exigeReativacaoOuReemissaoPermit, true);
    assert.ok(tef28.IDS_PROIBIDOS.vendaIds.includes(VENDA_ALVO));
    assert.strictEqual(out.venda.status, 'cancelada');
    assert.strictEqual(out.ledger.permitNovo, null);
  });

  await test('orquestração recusa gate ON', async () => {
    process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '1';
    const out = await executarEncerramentoTef57(pedidoOk(), {
      cancelarVenda: async () => { throw new Error('não deve cancelar'); }
    });
    assert.strictEqual(out.ok, false);
    assert.strictEqual(out.codigo, 'TEF57_GATE_GLOBAL_ON_RECUSADO');
    process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';
  });

  await test('orquestração recusa venda ≠ 99', async () => {
    const out = await executarEncerramentoTef57(pedidoOk({ venda_id: 100 }), {
      cancelarVenda: async () => { throw new Error('não'); }
    });
    assert.strictEqual(out.ok, false);
    assert.strictEqual(out.codigo, 'TEF57_VENDA_NAO_AUTORIZADA');
  });

  tef28.limparCaminhoLedgerDeTeste();
  try { if (fs.existsSync(ledgerTmp)) fs.unlinkSync(ledgerTmp); } catch (_) { /* ignore */ }

  console.log(`\nResultado TEF-57: ${ok} ok, ${falhas} falha(s)\n`);
  process.exit(falhas > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
