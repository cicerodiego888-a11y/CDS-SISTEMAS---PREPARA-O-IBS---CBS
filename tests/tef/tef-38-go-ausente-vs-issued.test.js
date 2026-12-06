'use strict';

/**
 * TEF-38 — UI/GET não pode mostrar AUSENTE quando ledger/POST acusam ISSUED.
 * Mocks + ledger temporário; sem EST/CRT/DLL financeira.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';

const tef28 = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
const go37 = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef37GoEst');
const ui = require('../../frontend/pdv/js/pdvTefEstornoUi.js');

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
  console.log('\n=== TEF-38 — GO AUSENTE vs ISSUED ===\n');
  const ledgerTmp = path.join(os.tmpdir(), `tef38-go-ui-${process.pid}.json`);
  tef28.configurarCaminhoLedgerParaTeste(ledgerTmp);
  const uiSrc = fs.readFileSync(
    path.join(__dirname, '../../frontend/pdv/js/pdvTefEstornoUi.js'),
    'utf8'
  );

  try {
    await test('GET/inspecionar e POST emit leem o mesmo goEstReal ISSUED', () => {
      const ativ = tef28.ativarSessaoTef28({
        confirmacao_operador: true,
        frase_confirmacao: tef28.FRASE_CONFIRMACAO_ATIVACAO,
        usuarioId: 1,
        usuarioNome: 't38-go-ui'
      });
      assert.strictEqual(ativ.ok, true, ativ.mensagem);
      const raw = JSON.parse(fs.readFileSync(ledgerTmp, 'utf8'));
      raw.sessao.slots['TEF27-DEBITO'].vendaId = 87;
      raw.sessao.slots['TEF27-DEBITO'].tefTransacaoId = 15;
      raw.sessao.slots['TEF27-DEBITO'].estado = tef28.ESTADOS_SLOT.PRONTO_REVERSAO;
      raw.sessao.slots['TEF27-DEBITO'].fases.PAGAMENTO.status = tef28.ESTADOS_PERMIT.CONSUMED;
      raw.sessao.slots['TEF27-DEBITO'].fases.EST.status = tef28.ESTADOS_PERMIT.ISSUED;
      raw.goEstReal = null;
      fs.writeFileSync(ledgerTmp, JSON.stringify(raw, null, 2));

      const emit = go37.emitirGoEstRealTef37({
        confirmacao_manual_operador: true,
        confirmacao_go: go37.FRASE_GO_EST_REAL,
        slot_id: 'TEF27-DEBITO',
        venda_id: 87,
        tef_transacao_id: 15,
        nsu: '2906',
        autorizacao: '211139'
      });
      assert.strictEqual(emit.ok, true, emit.mensagem);

      const get = go37.inspecionarGoEstRealTef37();
      assert.strictEqual(get.estado, 'ISSUED');
      assert.strictEqual(get.go.goId, emit.goId);

      const reemit = go37.emitirGoEstRealTef37({
        confirmacao_manual_operador: true,
        confirmacao_go: go37.FRASE_GO_EST_REAL,
        slot_id: 'TEF27-DEBITO',
        venda_id: 87,
        tef_transacao_id: 15,
        nsu: '2906',
        autorizacao: '211139'
      });
      assert.strictEqual(reemit.ok, false);
      assert.strictEqual(reemit.codigo, 'TEF37_GO_JA_ISSUED');
      assert.strictEqual(reemit.estado, 'ISSUED');
      assert.strictEqual(reemit.goId, emit.goId);
      assert.ok(reemit.go && reemit.go.status === 'ISSUED');
    });

    await test('extrairEstadoGo: TEF37_GO_JA_ISSUED / go.status não vira AUSENTE', () => {
      assert.strictEqual(ui.extrairEstadoGo({ codigo: 'TEF37_GO_JA_ISSUED' }), 'ISSUED');
      assert.strictEqual(ui.extrairEstadoGo({ go: { status: 'ISSUED', goId: 'x' } }), 'ISSUED');
      assert.strictEqual(ui.extrairEstadoGo({ estado: 'ISSUED' }), 'ISSUED');
      // Resposta antiga só com goId + mensagem (regressão).
      assert.strictEqual(
        ui.extrairEstadoGo({
          ok: false,
          codigo: 'TEF37_GO_JA_ISSUED',
          mensagem: 'Já existe GO EST real ISSUED — consuma ou bloqueie antes de reemitir.',
          goId: 'go37_x'
        }),
        'ISSUED'
      );
      assert.strictEqual(ui.extrairEstadoGo(null), 'AUSENTE');
    });

    await test('UI trata TEF37_GO_JA_ISSUED como ISSUED no label', () => {
      assert.match(uiSrc, /TEF37_GO_JA_ISSUED/);
      assert.match(uiSrc, /extrairEstadoGo/);
      assert.match(uiSrc, /lblGoExecucaoFinanceira/);
      assert.doesNotMatch(
        uiSrc.slice(
          uiSrc.indexOf("btnConfirmarGo.addEventListener('click'"),
          uiSrc.indexOf('const btnIniciar')
        ),
        /normalizarEstadoGo\(\s*data\?\.go\?\.status \|\| data\?\.estado \|\| \(data\?\.ok \|\| data\?\.sucesso \? 'ISSUED' : null\)\s*\)/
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
