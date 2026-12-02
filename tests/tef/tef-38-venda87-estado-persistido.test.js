'use strict';

/**
 * Espelho do ledger oficial venda87 (somente mock/temp):
 * resultadoMensagem="GO não está ISSUED." → deve classificar PRE_TX e aceitar TEF-34.
 * Sem alterar ledger oficial; sem DLL/TX/CRT.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';

const tef28 = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');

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

function montarEspelhoVenda87(ledgerPath) {
  const ativ = tef28.ativarSessaoTef28({
    confirmacao_operador: true,
    frase_confirmacao: tef28.FRASE_CONFIRMACAO_ATIVACAO,
    usuarioId: 1,
    usuarioNome: 't38-v87'
  });
  assert.strictEqual(ativ.ok, true, ativ.mensagem);

  const raw = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
  const slot = raw.sessao.slots['TEF27-DEBITO'];
  slot.vendaId = 87;
  slot.tefTransacaoId = 15;
  slot.estado = tef28.ESTADOS_SLOT.RECUSADO;
  slot.fases.PAGAMENTO.status = tef28.ESTADOS_PERMIT.CONSUMED;
  slot.fases.PAGAMENTO.resultado = 'CONFIRMADO';
  slot.fases.PAGAMENTO.resultadoMensagem = 'CRT confirmado sincronizado (TEF-30) — sem nova cobrança';
  slot.fases.EST.status = tef28.ESTADOS_PERMIT.CONSUMED;
  slot.fases.EST.permitId = 'permit_1bd6c4fd950c5be50e3f6bb0';
  slot.fases.EST.consumidoEm = '2026-12-02T00:08:30.259Z';
  slot.fases.EST.resultado = 'RECUSADO';
  slot.fases.EST.resultadoEm = '2026-12-02T00:08:30.270Z';
  // Mensagem legada exatamente como no ledger oficial.
  slot.fases.EST.resultadoMensagem = 'GO não está ISSUED.';
  raw.goEstReal = null;
  raw.eventos = [
    {
      em: '2026-12-01T20:13:37.095Z',
      tipo: 'slot.crt_sincronizado_pos_confirmacao',
      slotId: 'TEF27-DEBITO',
      vendaId: 87,
      tefTransacaoId: 15,
      semNovaCobranca: true
    },
    {
      em: '2026-12-02T00:05:46.099Z',
      tipo: 'tef37.go_est_real.emitido',
      sprint: 'TEF-37',
      goId: 'go37_e1b9586ebfdf2c078fd17f1f',
      vendaId: 87,
      tefTransacaoId: 15
    },
    {
      em: '2026-12-02T00:08:30.259Z',
      tipo: 'permit.consumido',
      slotId: 'TEF27-DEBITO',
      fase: 'EST',
      permitId: 'permit_1bd6c4fd950c5be50e3f6bb0',
      vendaId: 87,
      tefTransacaoId: 15
    },
    {
      em: '2026-12-02T00:08:30.270Z',
      tipo: 'fase.recusada',
      slotId: 'TEF27-DEBITO',
      fase: 'EST'
    }
  ];
  fs.writeFileSync(ledgerPath, JSON.stringify(raw, null, 2));
}

async function main() {
  console.log('\n=== TEF-38 — espelho venda87 estado persistido ===\n');
  const ledgerTmp = path.join(os.tmpdir(), `tef38-v87-${process.pid}.json`);
  tef28.configurarCaminhoLedgerParaTeste(ledgerTmp);

  try {
    await test('mensagem "GO não está ISSUED." é pré-TX', () => {
      assert.strictEqual(
        tef28.mensagemIndicaBloqueioPreDll('GO não está ISSUED.'),
        true
      );
    });

    await test('diagnóstico classifica PRE_TX e não pede SYNC_CRT', () => {
      montarEspelhoVenda87(ledgerTmp);
      const evid = tef28.evidenciaPersistidaTxFinanceiraEst('TEF27-DEBITO');
      assert.strictEqual(evid.temEvidenciaTx, false);
      assert.strictEqual(evid.goEstRealPresente, false);

      const diag = tef28.diagnosticarProntidaoEstTef28({
        venda_id: 87,
        tef_transacao_id: 15
      });
      assert.strictEqual(diag.autorizadoTef28, false);
      assert.strictEqual(diag.passos_pendentes[0].codigo, 'TEF28_EST_RECUSADO_PRE_TX');
      assert.strictEqual(diag.passos_pendentes[0].acao, 'reconciliar_est_sem_tx');
      assert.strictEqual(diag.passos_pendentes[0].sync_crt_aplicavel, false);
      assert.strictEqual(diag.passos_pendentes[0].causa_real, 'GO não está ISSUED.');
      assert.doesNotMatch(JSON.stringify(diag.passos_pendentes), /TEF28_SYNC_CRT_PENDENTE/);
    });

    await test('TEF-34 aceita estado espelhado (ledger de teste) sem CRT/EST', () => {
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
      assert.strictEqual(out.crt_chamada, false);
      assert.strictEqual(out.est_executado, false);
      assert.strictEqual(out.dll_chamada_financeira, false);
    });

    await test('UI remove orientação cega de sync CRT quando reconciliação aplica', () => {
      const uiSrc = fs.readFileSync(
        path.join(__dirname, '../../frontend/pdv/js/pdvTefEstornoUi.js'),
        'utf8'
      );
      assert.match(uiSrc, /reconciliar_est_sem_tx/);
      assert.match(uiSrc, /<strong>não<\/strong> sincronize CRT/i);
      assert.match(uiSrc, /Recupere com <strong>reconciliação TEF-34<\/strong>/);
      // Texto antigo genérico não deve ser o único caminho.
      assert.ok(
        uiSrc.includes('sincronize o CRT confirmado apenas se o vínculo')
        || uiSrc.includes('Recupere com')
      );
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
