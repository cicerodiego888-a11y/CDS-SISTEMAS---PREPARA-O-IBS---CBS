'use strict';

/**
 * TEF-34 — reconciliação EST sem TX + diagnóstico segurança (sem EST real).
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tef28 = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
const {
  diagnosticarProntidaoSegurancaEstTef28,
  diagnosticarDisponibilidadeDriverEstTef28,
  criarDriverEstFromBridge
} = require('../../backend/services/tef/destaxa/destaxaEstPdvService');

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

async function main() {
  console.log('\n=== TEF-34 — Reconciliação EST sem TX ===\n');

  const ledgerTmp = path.join(os.tmpdir(), `tef34-${process.pid}.json`);
  tef28.configurarCaminhoLedgerParaTeste(ledgerTmp);

  await test('ativar sessão + sync débito + forçar RECUSADO pré-DLL', () => {
    process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';
    const ativ = tef28.ativarSessaoTef28({
      confirmacao_operador: true,
      frase_confirmacao: tef28.FRASE_CONFIRMACAO_ATIVACAO,
      usuarioId: 1,
      usuarioNome: 'teste'
    });
    assert.strictEqual(ativ.ok, true, ativ.mensagem || ativ.codigo);

    // Monta PRONTO_REVERSAO direto no ledger de teste (sem DB oficial).
    const ledgerPath = tef28.obterCaminhoLedger();
    const raw = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
    const slot = raw.sessao.slots['TEF27-DEBITO'];
    slot.vendaId = 87;
    slot.tefTransacaoId = 15;
    slot.estado = tef28.ESTADOS_SLOT.PRONTO_REVERSAO;
    slot.fases.PAGAMENTO.status = tef28.ESTADOS_PERMIT.CONSUMED;
    slot.fases.PAGAMENTO.consumidoEm = new Date().toISOString();
    slot.fases.PAGAMENTO.resultado = 'CONFIRMADO';
    fs.writeFileSync(ledgerPath, JSON.stringify(raw, null, 2), 'utf8');

    const consumo = tef28.consumirPermitFaseTef28Atomico({
      slot_id: 'TEF27-DEBITO',
      fase: tef28.FASES.EST,
      modalidade: 'cartao_debito',
      valor_centavos: 100,
      venda_id: 87,
      tef_transacao_id: 15,
      confirmacao_manual_operador: true
    });
    assert.strictEqual(consumo.ok, true, consumo.mensagem || consumo.codigo);
    const reg = tef28.registrarResultadoFaseTef28({
      slot_id: 'TEF27-DEBITO',
      fase: tef28.FASES.EST,
      resultado: 'RECUSADO',
      mensagem: 'EST não concluído — código Destaxa HOST_SECURITY_OPERATION_BLOCKED.'
    });
    assert.strictEqual(reg.ok, true, reg.mensagem || reg.codigo);
    const snap = tef28.inspecionarSessaoTef28();
    assert.strictEqual(snap.sessao.slots['TEF27-DEBITO'].estado, tef28.ESTADOS_SLOT.RECUSADO);
  });

  await test('reconciliação restaura PRONTO_REVERSAO + EST ISSUED com auditoria', () => {
    const out = tef28.reconciliarEstRecusadoSemTxFinanceiraTef34({
      slot_id: 'TEF27-DEBITO',
      venda_id: 87,
      tef_transacao_id: 15,
      confirmacao_reconciliacao: tef28.FRASE_RECONCILIACAO_EST_SEM_TX,
      confirmacao_sem_tx_financeira: true,
      evidencia_sem_tx_start: true
    });
    assert.strictEqual(out.ok, true);
    assert.strictEqual(out.estado, tef28.ESTADOS_SLOT.PRONTO_REVERSAO);
    assert.strictEqual(out.permitNovo.status, tef28.ESTADOS_PERMIT.ISSUED);
    assert.strictEqual(out.est_executado, false);
    assert.strictEqual(out.dll_chamada_financeira, false);
    const snap = tef28.inspecionarSessaoTef28();
    const slot = snap.sessao.slots['TEF27-DEBITO'];
    assert.strictEqual(slot.estado, tef28.ESTADOS_SLOT.PRONTO_REVERSAO);
    assert.strictEqual(slot.fases.EST.status, tef28.ESTADOS_PERMIT.ISSUED);
    assert.notStrictEqual(slot.fases.EST.permitId, out.permitAnterior.permitId);
  });

  await test('recusa reconciliação sem frase/evidência', () => {
    const a = tef28.reconciliarEstRecusadoSemTxFinanceiraTef34({
      confirmacao_sem_tx_financeira: true,
      evidencia_sem_tx_start: true
    });
    assert.strictEqual(a.ok, false);
    assert.strictEqual(a.codigo, 'TEF34_FRASE_RECONCILIACAO_OBRIGATORIA');
  });

  await test('segurança TX_START EST sem envelope ativo ⇒ não autorizável (jaNoEnvelope)', async () => {
    const seg = await diagnosticarProntidaoSegurancaEstTef28({
      tef_transacao_id: 15,
      sincronizarHost: false,
      jaNoEnvelope: true,
      linhaTransacaoOverride: { id: 15, status: 'aprovado' }
    });
    assert.strictEqual(seg.autorizavel, false);
    assert.strictEqual(seg.tx_start_enviado, false);
    assert.strictEqual(seg.dll_chamada_financeira, false);
    assert.match(String(seg.motivo), /emExecucao|intent|envelope/i);
  });

  await test('criarDriverEstFromBridge monta contrato sem TX', async () => {
    const bridge = {
      async iniciarTransacaoDestaxa() { return { codigo: '00' }; },
      async continuarTransacaoDestaxa() { return { codigo: '00' }; },
      async finalizarTransacaoDestaxa() { return { codigo: '00' }; },
      async getDiagnostics() {
        return { dllLoaded: true, exportsValid: true, exports: {} };
      },
      async isLoaded() { return true; }
    };
    const driver = criarDriverEstFromBridge(bridge);
    assert.strictEqual(driver.fonte, 'native_host_bridge');
    const diag = await diagnosticarDisponibilidadeDriverEstTef28({
      bridgeDestaxaServerSide: bridge,
      tef_transacao_id: 15,
      sincronizarHostSeguranca: false,
      // TEF não aprovada → envelope não autoriza TX_START
      linhaTransacaoOverride: { id: 15, status: 'pendente', venda_id: 87 }
    });
    assert.strictEqual(diag.dllLoaded, true);
    assert.strictEqual(diag.contratoEstDisponivel, true);
    assert.strictEqual(diag.driverProntoParaEst, false);
    assert.strictEqual(diag.codigo, 'TEF28_EST_SEGURANCA_BLOQUEADA');
    assert.strictEqual(diag.dll_chamada_financeira, false);
    assert.strictEqual(diag.est_executado, false);
  });

  tef28.limparCaminhoLedgerDeTeste();
  try { fs.unlinkSync(ledgerTmp); } catch (_) { /* ok */ }

  console.log(`\n${ok} ok, ${falhas} falha(s)`);
  process.exit(falhas ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
