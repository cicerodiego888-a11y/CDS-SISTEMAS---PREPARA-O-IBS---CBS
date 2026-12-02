'use strict';

/**
 * TEF-60 — Liberação administrativa PIX pré-TX (TEF-19 / venda 105).
 * node tests/tef/tef-60-liberacao-pix-pre-tx.test.js
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tef28 = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
const {
  executarLiberacaoPixPreTxTef60,
  FRASE_LIBERACAO,
  VENDA_ALVO,
  TEF_ALVO,
  PERMIT_ALVO
} = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef60LiberacaoPix');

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

function prepararSlotPixConsumidoPreTx(permitId = PERMIT_ALVO) {
  process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';
  const ativ = tef28.ativarSessaoTef28({
    confirmacao_operador: true,
    frase_confirmacao: tef28.FRASE_CONFIRMACAO_ATIVACAO,
    usuarioNome: 'teste-tef60'
  });
  assert.strictEqual(ativ.ok, true, ativ.mensagem || ativ.codigo);
  const ledgerPath = tef28.obterCaminhoLedger();
  const raw = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
  const slot = raw.sessao.slots['TEF27-PIX'];
  slot.vendaId = 105;
  slot.tefTransacaoId = null;
  slot.estado = tef28.ESTADOS_SLOT.PAGAMENTO_EM_CURSO;
  slot.fases.PAGAMENTO.permitId = permitId;
  slot.fases.PAGAMENTO.status = tef28.ESTADOS_PERMIT.CONSUMED;
  slot.fases.PAGAMENTO.consumidoEm = new Date().toISOString();
  slot.fases.PAGAMENTO.resultado = null;
  if (slot.fases.DEVOLUCAO_PIX) {
    slot.fases.DEVOLUCAO_PIX.status = tef28.ESTADOS_PERMIT.ISSUED;
  }
  raw.sessao.slots['TEF27-DEBITO'].vendaId = 96;
  raw.sessao.slots['TEF27-DEBITO'].estado = tef28.ESTADOS_SLOT.PAGAMENTO_EM_CURSO;
  raw.sessao.slots['TEF27-CREDITO'].vendaId = null;
  raw.sessao.slots['TEF27-CREDITO'].estado = tef28.ESTADOS_SLOT.AGUARDANDO_VINCULO;
  fs.writeFileSync(ledgerPath, JSON.stringify(raw, null, 2), 'utf8');
  return {
    ledgerPath,
    permitId,
    debitoEstado: raw.sessao.slots['TEF27-DEBITO'].estado,
    debitoVenda: raw.sessao.slots['TEF27-DEBITO'].vendaId,
    creditoEstado: raw.sessao.slots['TEF27-CREDITO'].estado
  };
}

function pedidoOk(overrides = {}) {
  return {
    venda_id: 105,
    tef_transacao_id: 19,
    confirmacao_liberacao: FRASE_LIBERACAO,
    confirmacao_explicita_operador: true,
    evidencia_sem_tx_start: true,
    evidencia_sem_nsu_txid: true,
    evidencia_sem_pagamento_venda: true,
    operador: 'teste-tef60',
    motivo: 'teste TEF-60',
    permit_id: PERMIT_ALVO,
    ...overrides
  };
}

async function main() {
  console.log('\n=== TEF-60 — Liberação PIX pré-TX ===\n');
  const ledgerTmp = path.join(os.tmpdir(), `tef60-${process.pid}.json`);
  tef28.configurarCaminhoLedgerParaTeste(ledgerTmp);
  process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';

  await test('ledger: libera PIX, revoga CONSUMED, não emite novo, preserva débito/crédito', () => {
    if (fs.existsSync(ledgerTmp)) fs.unlinkSync(ledgerTmp);
    const pre = prepararSlotPixConsumidoPreTx();
    const out = tef28.liberarPixPreTxTef60({
      confirmacao_liberacao: tef28.FRASE_LIBERACAO_PIX_TEF60,
      confirmacao_explicita_operador: true,
      evidencia_sem_tx_start: true,
      evidencia_sem_nsu_txid: true,
      evidencia_sem_pagamento_venda: true,
      venda_id: 105,
      tef_transacao_id: 19,
      permit_id: pre.permitId
    });
    assert.strictEqual(out.ok, true, out.mensagem || out.codigo);
    assert.strictEqual(out.estado, tef28.ESTADOS_SLOT.AGUARDANDO_VINCULO);
    assert.strictEqual(out.permitNovo, null);
    assert.strictEqual(out.novoPermitEmitido, false);
    assert.strictEqual(out.vendaCancelada, false);
    assert.strictEqual(out.transactionAttempted, false);
    assert.strictEqual(out.dll_chamada_financeira, false);

    const snap = tef28.inspecionarSessaoTef28();
    const pix = snap.sessao.slots['TEF27-PIX'];
    assert.strictEqual(pix.vendaId, null);
    assert.strictEqual(pix.estado, 'AGUARDANDO_VINCULO');
    assert.strictEqual(pix.fases.PAGAMENTO.status, 'BLOQUEADO');
    assert.strictEqual(pix.fases.PAGAMENTO.permitId, pre.permitId);
    assert.strictEqual(pix.fases.PAGAMENTO.resultado, 'REVOGADO_PRE_TX');
    assert.ok(pix.vinculoEncerradoTef60);
    assert.strictEqual(pix.vinculoEncerradoTef60.reutilizavel, false);
    assert.strictEqual(pix.vinculoEncerradoTef60.vendaCanceladaNestaSprint, false);

    assert.strictEqual(snap.sessao.slots['TEF27-DEBITO'].estado, pre.debitoEstado);
    assert.strictEqual(snap.sessao.slots['TEF27-DEBITO'].vendaId, pre.debitoVenda);
    assert.strictEqual(snap.sessao.slots['TEF27-CREDITO'].estado, pre.creditoEstado);
    assert.strictEqual(snap.sessao.status, 'ATIVA');
  });

  await test('recusa evidência de TX_START / NSU / pagamento / inconclusivo real', () => {
    if (fs.existsSync(ledgerTmp)) fs.unlinkSync(ledgerTmp);
    prepararSlotPixConsumidoPreTx();
    const base = {
      confirmacao_liberacao: tef28.FRASE_LIBERACAO_PIX_TEF60,
      confirmacao_explicita_operador: true,
      evidencia_sem_tx_start: true,
      evidencia_sem_nsu_txid: true,
      evidencia_sem_pagamento_venda: true,
      venda_id: 105
    };
    let out = tef28.liberarPixPreTxTef60({ ...base, evidencia_com_tx_start: true });
    assert.strictEqual(out.ok, false);
    assert.strictEqual(out.codigo, 'TEF60_RECONCILIACAO_OBRIGATORIA');

    out = tef28.liberarPixPreTxTef60({ ...base, evidencia_com_nsu_txid: true });
    assert.strictEqual(out.codigo, 'TEF60_RECONCILIACAO_OBRIGATORIA');

    out = tef28.liberarPixPreTxTef60({ ...base, estado_realmente_inconclusivo: true });
    assert.strictEqual(out.codigo, 'TEF60_RECONCILIACAO_OBRIGATORIA');
  });

  await test('recusa permit CONFIRMADO', () => {
    if (fs.existsSync(ledgerTmp)) fs.unlinkSync(ledgerTmp);
    prepararSlotPixConsumidoPreTx();
    const ledgerPath = tef28.obterCaminhoLedger();
    const raw = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
    raw.sessao.slots['TEF27-PIX'].fases.PAGAMENTO.resultado = 'CONFIRMADO';
    fs.writeFileSync(ledgerPath, JSON.stringify(raw, null, 2), 'utf8');
    const out = tef28.liberarPixPreTxTef60({
      confirmacao_liberacao: tef28.FRASE_LIBERACAO_PIX_TEF60,
      confirmacao_explicita_operador: true,
      evidencia_sem_tx_start: true,
      evidencia_sem_nsu_txid: true,
      evidencia_sem_pagamento_venda: true,
      venda_id: 105
    });
    assert.strictEqual(out.ok, false);
    assert.strictEqual(out.codigo, 'TEF60_PERMIT_JA_CONFIRMADO');
  });

  await test('recusa vínculo divergente / permit ISSUED', () => {
    if (fs.existsSync(ledgerTmp)) fs.unlinkSync(ledgerTmp);
    prepararSlotPixConsumidoPreTx();
    let out = tef28.liberarPixPreTxTef60({
      confirmacao_liberacao: tef28.FRASE_LIBERACAO_PIX_TEF60,
      confirmacao_explicita_operador: true,
      evidencia_sem_tx_start: true,
      evidencia_sem_nsu_txid: true,
      evidencia_sem_pagamento_venda: true,
      venda_id: 104
    });
    assert.strictEqual(out.codigo, 'TEF60_VINCULO_DIVERGENTE');

    const ledgerPath = tef28.obterCaminhoLedger();
    const raw = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
    raw.sessao.slots['TEF27-PIX'].vendaId = 105;
    raw.sessao.slots['TEF27-PIX'].fases.PAGAMENTO.status = 'ISSUED';
    fs.writeFileSync(ledgerPath, JSON.stringify(raw, null, 2), 'utf8');
    out = tef28.liberarPixPreTxTef60({
      confirmacao_liberacao: tef28.FRASE_LIBERACAO_PIX_TEF60,
      confirmacao_explicita_operador: true,
      evidencia_sem_tx_start: true,
      evidencia_sem_nsu_txid: true,
      evidencia_sem_pagamento_venda: true,
      venda_id: 105
    });
    assert.strictEqual(out.codigo, 'TEF60_PERMIT_NAO_CONSUMIDO');
  });

  await test('orquestração: NSU na linha TEF bloqueia', () => {
    if (fs.existsSync(ledgerTmp)) fs.unlinkSync(ledgerTmp);
    prepararSlotPixConsumidoPreTx();
    const out = executarLiberacaoPixPreTxTef60(pedidoOk(), {
      linhaTef19: { id: 19, status: 'erro', nsu: '123456', autorizacao: null },
      liberarLease: () => ({ ok: true })
    });
    assert.strictEqual(out.ok, false);
    assert.strictEqual(out.codigo, 'TEF60_RECONCILIACAO_OBRIGATORIA');
  });

  await test('orquestração: pagamento registrado bloqueia', () => {
    if (fs.existsSync(ledgerTmp)) fs.unlinkSync(ledgerTmp);
    prepararSlotPixConsumidoPreTx();
    const out = executarLiberacaoPixPreTxTef60(pedidoOk(), {
      pagamentos: [{ id: 1, venda_id: 105, valor: 1 }],
      liberarLease: () => ({ ok: true })
    });
    assert.strictEqual(out.ok, false);
    assert.strictEqual(out.codigo, 'TEF60_VENDA_COM_PAGAMENTO');
  });

  await test('orquestração segura completa + ids + gate OFF + sem cancelar venda', () => {
    if (fs.existsSync(ledgerTmp)) fs.unlinkSync(ledgerTmp);
    prepararSlotPixConsumidoPreTx();
    let leaseChamado = false;
    const out = executarLiberacaoPixPreTxTef60(pedidoOk(), {
      linhaTef19: {
        id: 19,
        status: 'erro',
        nsu: null,
        autorizacao: null,
        txid: null
      },
      venda105: {
        id: 105,
        status_pagamento: 'aguardando_pagamento',
        tef_transacao_id: null
      },
      pagamentos: [],
      liberarLease: (id, motivo) => {
        leaseChamado = true;
        assert.ok(id);
        assert.strictEqual(motivo, 'FORCAR_ADMIN');
        return { ok: true, leaseId: id };
      }
    });
    assert.strictEqual(out.ok, true, out.mensagem || out.codigo);
    assert.strictEqual(out.gateGlobalLigado, false);
    assert.strictEqual(out.novoPermitEmitido, false);
    assert.strictEqual(out.transactionAttempted, false);
    assert.strictEqual(out.vendaCancelada, false);
    assert.strictEqual(out.venda105.canceladaNestaSprint, false);
    assert.strictEqual(leaseChamado, true);
    assert.ok(tef28.IDS_PROIBIDOS.vendaIds.includes(VENDA_ALVO));
    assert.ok(tef28.IDS_PROIBIDOS.tefTransacaoIds.includes(TEF_ALVO));
    assert.strictEqual(out.ledger.permitNovo, null);
    assert.strictEqual(out.ledger.estado, 'AGUARDANDO_VINCULO');
  });

  await test('orquestração recusa gate ON', () => {
    process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '1';
    const out = executarLiberacaoPixPreTxTef60(pedidoOk(), {
      liberarLease: () => ({ ok: true })
    });
    assert.strictEqual(out.ok, false);
    assert.strictEqual(out.codigo, 'TEF60_GATE_GLOBAL_ON_RECUSADO');
    process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';
  });

  await test('orquestração recusa venda ≠ 105', () => {
    const out = executarLiberacaoPixPreTxTef60(pedidoOk({ venda_id: 106 }), {
      liberarLease: () => ({ ok: true })
    });
    assert.strictEqual(out.ok, false);
    assert.strictEqual(out.codigo, 'TEF60_VENDA_NAO_AUTORIZADA');
  });

  await test('rota TEF-60 registrada sem DLL financeira', () => {
    const rotas = fs.readFileSync(
      path.join(__dirname, '../../backend/rotas/tef.js'),
      'utf8'
    );
    assert.ok(rotas.includes("/homologacao-tef28/liberar-pix-tef60"));
    const trecho = rotas.split('liberar-pix-tef60')[1].slice(0, 2500);
    assert.ok(!/TX_START|iniciaTransacaoDestaxa|FINALIZE|executarCicloCrt/.test(trecho));
  });

  tef28.limparCaminhoLedgerDeTeste();
  try { if (fs.existsSync(ledgerTmp)) fs.unlinkSync(ledgerTmp); } catch (_) { /* ignore */ }

  console.log(`\nResultado TEF-60: ${ok} ok, ${falhas} falha(s)\n`);
  process.exit(falhas > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
