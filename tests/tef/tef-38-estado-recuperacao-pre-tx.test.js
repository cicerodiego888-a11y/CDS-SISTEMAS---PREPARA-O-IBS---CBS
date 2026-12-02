'use strict';

/**
 * TEF-38 — máquina de estados: falha pré-TX não deixa RECUSADO irreversível;
 * diagnóstico aponta reconciliação (não sync CRT); ledger persistido sobrevive a reinício.
 * Sem DLL / TX_START real / rede Destaxa / fiscal.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';

const tef28 = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
const go37 = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef37GoEst');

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

function prepararProntoReversao(ledgerPath) {
  const raw = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
  const slot = raw.sessao.slots['TEF27-DEBITO'];
  slot.vendaId = 87;
  slot.tefTransacaoId = 15;
  slot.estado = tef28.ESTADOS_SLOT.PRONTO_REVERSAO;
  slot.fases.PAGAMENTO.status = tef28.ESTADOS_PERMIT.CONSUMED;
  slot.fases.PAGAMENTO.resultado = 'CONFIRMADO';
  slot.fases.EST.status = tef28.ESTADOS_PERMIT.ISSUED;
  slot.fases.EST.consumidoEm = null;
  slot.fases.EST.resultado = null;
  slot.fases.EST.resultadoMensagem = null;
  raw.goEstReal = null;
  fs.writeFileSync(ledgerPath, JSON.stringify(raw, null, 2));
}

function emitirGo() {
  return go37.emitirGoEstRealTef37({
    confirmacao_manual_operador: true,
    confirmacao_go: go37.FRASE_GO_EST_REAL,
    slot_id: 'TEF27-DEBITO',
    venda_id: 87,
    tef_transacao_id: 15,
    nsu: '2906',
    autorizacao: '211139'
  });
}

async function main() {
  console.log('\n=== TEF-38 — estado / recuperação pré-TX ===\n');

  const ledgerTmp = path.join(os.tmpdir(), `tef38-recup-${process.pid}.json`);
  tef28.configurarCaminhoLedgerParaTeste(ledgerTmp);

  try {
    await test('fonte única projeta GO+permit+slot do mesmo ledger', () => {
      const ativ = tef28.ativarSessaoTef28({
        confirmacao_operador: true,
        frase_confirmacao: tef28.FRASE_CONFIRMACAO_ATIVACAO,
        usuarioId: 1,
        usuarioNome: 't38-recup'
      });
      assert.strictEqual(ativ.ok, true, ativ.mensagem);
      prepararProntoReversao(ledgerTmp);
      const emit = emitirGo();
      assert.strictEqual(emit.ok, true, emit.mensagem);

      const u = tef28.projetarEstadoUnicoEstHomologacao({
        venda_id: 87,
        tef_transacao_id: 15,
        slot_id: 'TEF27-DEBITO'
      });
      assert.strictEqual(u.fonte, 'ledger_tef28');
      assert.strictEqual(u.slotEstado, 'PRONTO_REVERSAO');
      assert.strictEqual(u.estPermit, 'ISSUED');
      assert.strictEqual(u.pagamentoPermit, 'CONSUMED');
      assert.strictEqual(u.goEstado, 'ISSUED');
      assert.strictEqual(u.goId, emit.goId);
      assert.strictEqual(u.prontoParaEst, true);
      assert.strictEqual(u.crt_chamada, false);
      assert.strictEqual(u.est_executado, false);
    });

    await test('falha pós-consumo permit (GO ausente) restaura ISSUED — não RECUSADO', () => {
      prepararProntoReversao(ledgerTmp);
      emitirGo();
      // Simula wipe do GO após avaliação (bug antigo) + consumo de permit.
      const consumo = tef28.consumirPermitFaseTef28Atomico({
        slot_id: 'TEF27-DEBITO',
        fase: tef28.FASES.EST,
        modalidade: 'cartao_debito',
        valor_centavos: 100,
        venda_id: 87,
        tef_transacao_id: 15,
        confirmacao_manual_operador: true
      });
      assert.strictEqual(consumo.ok, true, consumo.mensagem);

      const raw = JSON.parse(fs.readFileSync(ledgerTmp, 'utf8'));
      raw.goEstReal = null;
      fs.writeFileSync(ledgerTmp, JSON.stringify(raw, null, 2));

      const goCons = go37.consumirGoEstRealTef37({ goId: 'inexistente' });
      assert.strictEqual(goCons.ok, false);
      assert.strictEqual(goCons.codigo, 'TEF37_GO_INDISPONIVEL');

      const rb = tef28.restaurarPermitEstPreTxAtomico({
        slot_id: 'TEF27-DEBITO',
        motivo: 'TEF37_GO_INDISPONIVEL:GO ausente no ledger'
      });
      assert.strictEqual(rb.ok, true, rb.mensagem);
      assert.strictEqual(rb.estado, 'PRONTO_REVERSAO');
      assert.strictEqual(rb.estPermit, 'ISSUED');

      const snap = tef28.inspecionarSessaoTef28();
      const slot = snap.sessao.slots['TEF27-DEBITO'];
      assert.strictEqual(slot.estado, 'PRONTO_REVERSAO');
      assert.strictEqual(slot.fases.EST.status, 'ISSUED');
      assert.strictEqual(slot.fases.EST.resultado, null);
    });

    await test('ENABLE_REAL falho: rollback permit+GO sem RECUSADO', () => {
      prepararProntoReversao(ledgerTmp);
      const emit = emitirGo();
      assert.strictEqual(emit.ok, true);

      const consumo = tef28.consumirPermitFaseTef28Atomico({
        slot_id: 'TEF27-DEBITO',
        fase: tef28.FASES.EST,
        modalidade: 'cartao_debito',
        valor_centavos: 100,
        venda_id: 87,
        tef_transacao_id: 15,
        confirmacao_manual_operador: true
      });
      assert.strictEqual(consumo.ok, true);

      const goCons = go37.consumirGoEstRealTef37({ goId: emit.goId });
      assert.strictEqual(goCons.ok, true);
      assert.strictEqual(go37.inspecionarGoEstRealTef37().estado, 'CONSUMED');

      // Simula falha ENABLE_REAL → rollback.
      const rbP = tef28.restaurarPermitEstPreTxAtomico({
        slot_id: 'TEF27-DEBITO',
        motivo: 'TEF37_ENABLE_REAL_RECUSADO:mock'
      });
      const rbG = go37.restaurarGoEstRealPreTxTef37({
        goId: emit.goId,
        motivo: 'TEF37_ENABLE_REAL_RECUSADO:mock'
      });
      assert.strictEqual(rbP.ok, true, rbP.mensagem);
      assert.strictEqual(rbG.ok, true, rbG.mensagem);
      assert.strictEqual(go37.inspecionarGoEstRealTef37().estado, 'ISSUED');
      assert.strictEqual(
        tef28.inspecionarSessaoTef28().sessao.slots['TEF27-DEBITO'].fases.EST.status,
        'ISSUED'
      );
      assert.strictEqual(
        tef28.inspecionarSessaoTef28().sessao.slots['TEF27-DEBITO'].estado,
        'PRONTO_REVERSAO'
      );
    });

    await test('diagnóstico RECUSADO pré-TX aponta reconciliação — não SYNC_CRT', () => {
      prepararProntoReversao(ledgerTmp);
      const consumo = tef28.consumirPermitFaseTef28Atomico({
        slot_id: 'TEF27-DEBITO',
        fase: tef28.FASES.EST,
        modalidade: 'cartao_debito',
        valor_centavos: 100,
        venda_id: 87,
        tef_transacao_id: 15,
        confirmacao_manual_operador: true
      });
      assert.strictEqual(consumo.ok, true);
      const reg = tef28.registrarResultadoFaseTef28({
        slot_id: 'TEF27-DEBITO',
        fase: tef28.FASES.EST,
        resultado: 'RECUSADO',
        mensagem: 'TEF37_GO_INDISPONIVEL: GO ausente no ledger no momento do consumo'
      });
      assert.strictEqual(reg.ok, true);

      const diag = tef28.diagnosticarProntidaoEstTef28({
        venda_id: 87,
        tef_transacao_id: 15
      });
      assert.strictEqual(diag.autorizadoTef28, false);
      assert.ok(Array.isArray(diag.passos_pendentes) && diag.passos_pendentes.length > 0);
      const primeiro = diag.passos_pendentes[0];
      assert.strictEqual(primeiro.codigo, 'TEF28_EST_RECUSADO_PRE_TX');
      assert.strictEqual(primeiro.acao, 'reconciliar_est_sem_tx');
      assert.ok(primeiro.frase);
      assert.doesNotMatch(JSON.stringify(diag.passos_pendentes), /TEF28_SYNC_CRT_PENDENTE/);
      assert.match(String(primeiro.passo), /reconcilia/i);
      assert.doesNotMatch(String(primeiro.passo), /Sincronizar CRT/i);
    });

    await test('reconciliação TEF-34 recupera estado atual (GO TEF37) sem CRT/EST', () => {
      // Estado já RECUSADO do teste anterior (ledger persistido).
      const out = tef28.reconciliarEstRecusadoSemTxFinanceiraTef34({
        slot_id: 'TEF27-DEBITO',
        venda_id: 87,
        tef_transacao_id: 15,
        confirmacao_reconciliacao: tef28.FRASE_RECONCILIACAO_EST_SEM_TX,
        confirmacao_sem_tx_financeira: true,
        evidencia_sem_tx_start: true
      });
      assert.strictEqual(out.ok, true, out.mensagem || out.codigo);
      assert.strictEqual(out.estado, 'PRONTO_REVERSAO');
      assert.strictEqual(out.permitNovo.status, 'ISSUED');
      assert.strictEqual(out.est_executado, false);
      assert.strictEqual(out.crt_chamada, false);
      assert.strictEqual(out.dll_chamada_financeira, false);

      const u = tef28.projetarEstadoUnicoEstHomologacao({
        venda_id: 87,
        tef_transacao_id: 15
      });
      assert.strictEqual(u.prontoParaEst, true);
      assert.strictEqual(u.slotEstado, 'PRONTO_REVERSAO');
      assert.strictEqual(u.estPermit, 'ISSUED');
    });

    await test('reinício: relê ledger persistido e mantém fonte única', () => {
      // Simula "reinício" limpando só o path de teste em memória e reapontando.
      const conteudo = fs.readFileSync(ledgerTmp, 'utf8');
      tef28.limparCaminhoLedgerDeTeste();
      const ledger2 = path.join(os.tmpdir(), `tef38-recup-reopen-${process.pid}.json`);
      fs.writeFileSync(ledger2, conteudo);
      tef28.configurarCaminhoLedgerParaTeste(ledger2);

      const u = tef28.projetarEstadoUnicoEstHomologacao({
        venda_id: 87,
        tef_transacao_id: 15
      });
      assert.strictEqual(u.prontoParaEst, true);
      assert.strictEqual(u.vendaId, 87);
      assert.strictEqual(u.tefTransacaoId, 15);
      assert.strictEqual(u.estPermit, 'ISSUED');
      assert.strictEqual(u.slotEstado, 'PRONTO_REVERSAO');

      fs.unlinkSync(ledger2);
      tef28.configurarCaminhoLedgerParaTeste(ledgerTmp);
    });

    await test('UI expõe recuperação TEF-34 e não manda sync CRT no bloco', () => {
      const uiSrc = fs.readFileSync(
        path.join(__dirname, '../../frontend/pdv/js/pdvTefEstornoUi.js'),
        'utf8'
      );
      assert.match(uiSrc, /renderRecuperacaoEstPreTx/);
      assert.match(uiSrc, /reconciliar-est-sem-tx/);
      assert.match(uiSrc, /Reconciliar EST sem TX \(TEF-34\)/);
      assert.match(uiSrc, /não sync CRT \/ não repetir EST/);
      assert.match(uiSrc, /evidencia_sem_tx_start:\s*true/);
    });
  } finally {
    tef28.limparCaminhoLedgerDeTeste();
    try { fs.unlinkSync(ledgerTmp); } catch (_) { /* ok */ }
  }

  console.log(`\n${ok} ok, ${falhas} falha(s)`);
  process.exit(falhas ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
