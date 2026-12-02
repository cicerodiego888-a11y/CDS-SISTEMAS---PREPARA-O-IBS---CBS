'use strict';

/**
 * TEF-33 — Preparação operacional venda 87 (sem EST).
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');

const ROOT = path.join(__dirname, '../..');
const EVIDENCIA = path.join(
  ROOT,
  'docs/homologacao/tef/SPRINT-TEF-33/evidencia-preparacao-tef33.json'
);

const {
  REAL_TRANSACTION_ENV,
  transacaoRealHabilitada
} = require('../../backend/services/tef/destaxa/destaxaConstantes');
const {
  CONTRATO_CANCELAMENTO_DESTAXA
} = require('../../backend/services/tef/destaxa/destaxaCancelamentoPolitica');
const {
  lerVariavelUsuarioWindows
} = require('../../backend/services/tef/destaxa/destaxaGateEnvBootstrap');
const tef28 = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
const {
  statusBloqueioPdv,
  montarStatusEstornoPdvCompleto
} = require('../../backend/services/tef/destaxa/destaxaEstPdvService');

let ok = 0;
let falhas = 0;
const envAntes = process.env[REAL_TRANSACTION_ENV];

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
  console.log('\n=== TEF-33 — Preparação operacional venda 87 ===\n');
  process.env[REAL_TRANSACTION_ENV] = '0';

  await test('gate User/Process OFF; flag comercial false', () => {
    const user = lerVariavelUsuarioWindows(REAL_TRANSACTION_ENV);
    assert.ok(user === '0' || user === '' || user == null, `User=${user}`);
    assert.notStrictEqual(String(process.env[REAL_TRANSACTION_ENV] || ''), '1');
    assert.strictEqual(transacaoRealHabilitada(), false);
    assert.strictEqual(CONTRATO_CANCELAMENTO_DESTAXA.estornoComercialHabilitadoNoCds, false);
  });

  await test('evidência TEF-33: sessão+sync 87/15 sem CRT/EST', () => {
    assert.ok(fs.existsSync(EVIDENCIA), 'evidencia-preparacao-tef33.json ausente');
    const ev = JSON.parse(fs.readFileSync(EVIDENCIA, 'utf8'));
    assert.strictEqual(ev.est_executado, false);
    assert.strictEqual(ev.crt_chamada, false);
    assert.strictEqual(ev.gate.transacaoRealHabilitada, false);
    assert.strictEqual(ev.ativacao.ok, true);
    assert.ok(ev.ativacao.sessaoId);
    assert.deepStrictEqual(ev.ativacao.slots, ['TEF27-DEBITO', 'TEF27-CREDITO', 'TEF27-PIX']);
    assert.strictEqual(ev.sync.ok, true);
    assert.strictEqual(ev.sync.crt_chamada, false);
    assert.strictEqual(ev.sync.slotEstado, 'PRONTO_REVERSAO');
    assert.strictEqual(ev.sync.vendaId, 87);
    assert.strictEqual(ev.sync.tefTransacaoId, 15);
    assert.strictEqual(ev.sync.estPermit, 'ISSUED');
    assert.match(ev.status.rotulo_menu, /homologação TEF-28/i);
    assert.strictEqual(ev.status.modo_permitido, 'tef28_homologacao');
  });

  await test('ledger atual: sessão ativa e menu autorizado 87/15', () => {
    const snap = tef28.inspecionarSessaoTef28();
    assert.ok(snap.sessao && snap.sessao.ativa === true);
    const st = statusBloqueioPdv({ venda_id: 87, tef_transacao_id: 15 });
    assert.strictEqual(st.modo_permitido, 'tef28_homologacao');
    assert.match(st.rotulo_menu, /homologação TEF-28/i);
    assert.strictEqual(st.slot_tef27_debito.estado, tef28.ESTADOS_SLOT.PRONTO_REVERSAO);
    assert.strictEqual(st.slot_tef27_debito.estPermit, tef28.ESTADOS_PERMIT.ISSUED);
    assert.deepStrictEqual(st.passos_pendentes, []);
  });

  await test('UI EST: confirmação TEF-28 com NSU/valor; sem mock/auto', () => {
    const ui = fs.readFileSync(
      path.join(ROOT, 'frontend/pdv/js/pdvTefEstornoUi.js'),
      'utf8'
    );
    assert.match(ui, /Transação TEF \(confirmação\)/);
    assert.match(ui, /NSU/);
    assert.match(ui, /homologacao-tef28\/estorno\/iniciar/);
    assert.match(ui, /chkConfirmarOperadorEst/);
    assert.doesNotMatch(ui, /Iniciar EST mockado/);
    assert.doesNotMatch(ui, /path = '\/tef\/estorno\/iniciar'/);
    assert.match(ui, /Autoexecução:\s*<strong>não<\/strong>/);
  });

  await test('status completo expõe tef_resumo e rota TEF-28', async () => {
    // Harness sem DB oficial pode não achar TEF; valida contrato do montador.
    const ledgerTmp = path.join(os.tmpdir(), `tef33-status-${process.pid}.json`);
    // Não altera ledger oficial: só checa shape com sessão já ativa do ambiente de prep.
    const completo = await montarStatusEstornoPdvCompleto({
      venda_id: 87,
      tef_transacao_id: 15
    });
    assert.ok(completo.modo_permitido === 'tef28_homologacao' || completo.bloqueado === true);
    assert.ok(Object.prototype.hasOwnProperty.call(completo, 'tef_resumo'));
    assert.ok(Object.prototype.hasOwnProperty.call(completo, 'driver_est'));
    assert.strictEqual(completo.est_autoexecuta, false);
    assert.strictEqual(completo.crt_chamada, false);
    if (completo.modo_permitido === 'tef28_homologacao') {
      assert.strictEqual(
        completo.rota_est_tef28,
        '/api/tef/homologacao-tef28/estorno/iniciar'
      );
    }
    try { fs.unlinkSync(ledgerTmp); } catch (_) { /* ok */ }
  });

  await test('script restart gate-off e preparador existem', () => {
    assert.ok(fs.existsSync(path.join(
      ROOT,
      'docs/homologacao/tef/SPRINT-TEF-33/_restart-com-gate-off.ps1'
    )));
    assert.ok(fs.existsSync(path.join(
      ROOT,
      'docs/homologacao/tef/SPRINT-TEF-33/preparar-homologacao-tef28-venda87.js'
    )));
  });

  if (envAntes === undefined) delete process.env[REAL_TRANSACTION_ENV];
  else process.env[REAL_TRANSACTION_ENV] = envAntes;

  console.log(`\n${ok} ok, ${falhas} falha(s)`);
  process.exit(falhas ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
