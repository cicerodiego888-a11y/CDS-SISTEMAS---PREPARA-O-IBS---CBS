'use strict';

/**
 * TEF-66 — ação manual de sincronização do CRT confirmado da venda 102.
 * node tests/tef/tef-66-sync-crt-confirmado-venda102.test.js
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const tef28 = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
const {
  REAL_TRANSACTION_ENV,
  transacaoRealHabilitada
} = require('../../backend/services/tef/destaxa/destaxaConstantes');
const {
  statusBloqueioPdv
} = require('../../backend/services/tef/destaxa/destaxaEstPdvService');

const ledgerPath = path.join(os.tmpdir(), `tef66-${process.pid}.json`);
const gateAntes = process.env[REAL_TRANSACTION_ENV];
let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  OK  ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`  FAIL  ${name}`);
    console.error(`        ${error && error.stack ? error.stack : error}`);
  }
}

function prepararLedger(tefVinculado = null) {
  for (const file of [ledgerPath, `${ledgerPath}.lock`]) {
    if (fs.existsSync(file)) fs.unlinkSync(file);
  }
  tef28.configurarCaminhoLedgerParaTeste(ledgerPath);
  const ativacao = tef28.ativarSessaoTef28({
    confirmacao_operador: true,
    frase_confirmacao: tef28.FRASE_CONFIRMACAO_ATIVACAO,
    usuarioNome: 'teste-tef66'
  });
  assert.strictEqual(ativacao.ok, true, ativacao.mensagem || ativacao.codigo);

  const raw = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
  const credito = raw.sessao.slots['TEF27-CREDITO'];
  credito.vendaId = 102;
  credito.tefTransacaoId = tefVinculado;
  credito.estado = tef28.ESTADOS_SLOT.PAGAMENTO_EM_CURSO;
  credito.fases.PAGAMENTO.status = tef28.ESTADOS_PERMIT.CONSUMED;
  credito.fases.PAGAMENTO.consumidoEm = new Date().toISOString();
  credito.fases.PAGAMENTO.resultado = null;
  fs.writeFileSync(ledgerPath, JSON.stringify(raw, null, 2), 'utf8');
}

function main() {
  process.env[REAL_TRANSACTION_ENV] = '0';
  try {
    console.log('\n=== TEF-66 — sync CRT confirmado venda 102 ===\n');

    test('seleciona TEF27-CREDITO e não confunde o slot de débito', () => {
      prepararLedger();
      const status = statusBloqueioPdv({ venda_id: 102, tef_transacao_id: 18 });
      assert.strictEqual(transacaoRealHabilitada(), false);
      assert.strictEqual(status.tef28_menu.autorizadoTef28, false);
      assert.strictEqual(status.diagnostico_tef28.slotId, 'TEF27-CREDITO');
      assert.strictEqual(status.slot_tef27.slotId, 'TEF27-CREDITO');
      assert.strictEqual(status.slot_tef27_credito.estado, 'PAGAMENTO_EM_CURSO');
      assert.strictEqual(status.slot_tef27_debito.estado, 'AGUARDANDO_VINCULO');
      const sync = status.passos_pendentes.find((passo) => passo.acao === 'sincronizar_crt');
      assert.ok(sync);
      assert.strictEqual(sync.slotId, 'TEF27-CREDITO');
      assert.match(sync.passo, /TEF27-CREDITO/);
    });

    test('vínculo TEF divergente bloqueia sync e orienta análise', () => {
      prepararLedger(123);
      const status = statusBloqueioPdv({ venda_id: 102, tef_transacao_id: 18 });
      assert.strictEqual(status.diagnostico_tef28.slotId, 'TEF27-CREDITO');
      assert.ok(status.passos_pendentes.some(
        (passo) => passo.codigo === 'TEF28_SLOT_VINCULO_DIVERGENTE'
      ));
      assert.ok(!status.passos_pendentes.some((passo) => passo.acao === 'sincronizar_crt'));
    });

    test('UI usa rota autenticada somente após frase e confirmação; não libera EST para este alvo', () => {
      const ui = fs.readFileSync(
        path.join(__dirname, '../../frontend/pdv/js/pdvTefEstornoUi.js'),
        'utf8'
      );
      const rota = ui.indexOf('/tef/homologacao-tef28/reconciliar-credito-tef65');
      const confirmacao = ui.indexOf('if (!confirmado)');
      assert.ok(rota > 0);
      assert.ok(confirmacao > 0 && confirmacao < rota);
      assert.match(ui, /CONFIRMO RECONCILIACAO TEF65 TEF18 VENDA102 CREDITO/);
      assert.match(ui, /confirmacao_explicita_operador: true/);
      assert.match(ui, /transacao_id: 18/);
      assert.match(ui, /EST bloqueado para este alvo/);
      assert.strictEqual(transacaoRealHabilitada(), false);
    });
  } finally {
    tef28.limparCaminhoLedgerDeTeste();
    for (const file of [ledgerPath, `${ledgerPath}.lock`]) {
      if (fs.existsSync(file)) fs.unlinkSync(file);
    }
    if (gateAntes === undefined) delete process.env[REAL_TRANSACTION_ENV];
    else process.env[REAL_TRANSACTION_ENV] = gateAntes;
  }

  console.log(`\nResultado TEF-66: ${passed} ok, ${failed} falha(s)`);
  process.exit(failed ? 1 : 0);
}

main();
