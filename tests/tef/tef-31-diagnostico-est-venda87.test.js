'use strict';

/**
 * TEF-31 — Diagnóstico EST venda 87 (sem execução).
 * Clique não pode ser silencioso; status expõe motivo e passos pendentes.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tef28 = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
const {
  statusBloqueioPdv
} = require('../../backend/services/tef/destaxa/destaxaEstPdvService');
const {
  REAL_TRANSACTION_ENV,
  transacaoRealHabilitada
} = require('../../backend/services/tef/destaxa/destaxaConstantes');
const {
  CONTRATO_CANCELAMENTO_DESTAXA
} = require('../../backend/services/tef/destaxa/destaxaCancelamentoPolitica');

const VENDA87 = 87;
const TEF15 = 15;

let ok = 0;
let falhas = 0;
let ledgerTmp = null;
const envGateAntes = process.env[REAL_TRANSACTION_ENV];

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

function resetLedger() {
  ledgerTmp = path.join(os.tmpdir(), `tef31-${process.pid}-${Date.now()}.json`);
  tef28.configurarCaminhoLedgerParaTeste(ledgerTmp);
  try { fs.unlinkSync(ledgerTmp); } catch (_) { /* ok */ }
}

function ativarOk() {
  const r = tef28.ativarSessaoTef28({
    confirmacao_operador: true,
    frase_confirmacao: tef28.FRASE_CONFIRMACAO_ATIVACAO,
    usuarioId: 31,
    usuarioNome: 'tef31'
  });
  assert.strictEqual(r.ok, true, r.mensagem || r.codigo);
}

async function main() {
  console.log('\n=== TEF-31 — Diagnóstico EST venda 87 (sem execução) ===\n');
  delete process.env[REAL_TRANSACTION_ENV];
  process.env.CDS_ESTORNO_TEF_OPERACIONAL = '0';
  resetLedger();

  await test('gates comerciais OFF; env gate limpo no harness', () => {
    assert.strictEqual(transacaoRealHabilitada(), false);
    assert.strictEqual(CONTRATO_CANCELAMENTO_DESTAXA.estornoComercialHabilitadoNoCds, false);
  });

  await test('status 87/15: sessão inativa + sync pendente; motivo concreto', () => {
    resetLedger();
    const st = statusBloqueioPdv({ venda_id: VENDA87, tef_transacao_id: TEF15 });
    assert.strictEqual(st.rotulo_menu, 'Estorno TEF (indisponível)');
    assert.strictEqual(st.tef28_menu.autorizadoTef28, false);
    assert.ok(st.motivo_bloqueio);
    assert.ok(Array.isArray(st.passos_pendentes));
    assert.ok(st.passos_pendentes.some((p) => p.codigo === 'TEF28_SESSAO_INATIVA'));
    assert.ok(st.passos_pendentes.some((p) => p.codigo === 'TEF28_SYNC_CRT_PENDENTE'));
    assert.match(st.mensagem, /sessão|Ativar|sincronizar/i);
    assert.strictEqual(st.diagnostico_tef28.sessaoAtiva, false);
    assert.strictEqual(st.diagnostico_tef28.syncCrtConfirmado, false);
    assert.strictEqual(st.slot_tef27_debito, null);
    assert.strictEqual(st.venda_id, VENDA87);
    assert.strictEqual(st.tef_transacao_id, TEF15);
  });

  await test('diagnosticarProntidao lista gate ON quando env=1', () => {
    process.env[REAL_TRANSACTION_ENV] = '1';
    try {
      resetLedger();
      const d = tef28.diagnosticarProntidaoEstTef28({
        venda_id: VENDA87,
        tef_transacao_id: TEF15
      });
      assert.strictEqual(d.autorizadoTef28, false);
      assert.ok(d.passos_pendentes.some((p) => p.codigo === 'TEF28_GATE_GLOBAL_ON_RECUSADO'));
      assert.ok(d.passos_pendentes.some((p) => p.codigo === 'TEF28_SESSAO_INATIVA'));
    } finally {
      delete process.env[REAL_TRANSACTION_ENV];
    }
  });

  await test('após ativar+sync: status autoriza e limpa passos', () => {
    resetLedger();
    ativarOk();
    const sync = tef28.sincronizarCrtConfirmadoNoSlotTef28({
      slot_id: 'TEF27-DEBITO',
      venda_id: VENDA87,
      tef_transacao_id: TEF15,
      modalidade: 'cartao_debito',
      valor_centavos: 100,
      confirmacao_manual_operador: true
    });
    assert.strictEqual(sync.ok, true, sync.mensagem || sync.codigo);
    assert.strictEqual(sync.crt_chamada, false);

    const st = statusBloqueioPdv({ venda_id: VENDA87, tef_transacao_id: TEF15 });
    assert.strictEqual(st.modo_permitido, 'tef28_homologacao');
    assert.match(st.rotulo_menu, /homologação/i);
    assert.strictEqual(st.motivo_bloqueio, null);
    assert.deepStrictEqual(st.passos_pendentes, []);
    assert.strictEqual(st.slot_tef27_debito.estado, tef28.ESTADOS_SLOT.PRONTO_REVERSAO);
    assert.strictEqual(st.slot_tef27_debito.vendaId, VENDA87);
    assert.strictEqual(st.slot_tef27_debito.tefTransacaoId, TEF15);
    assert.strictEqual(st.slot_tef27_debito.estPermit, tef28.ESTADOS_PERMIT.ISSUED);
  });

  await test('UI: clique seguro; sem rota mock; diagnóstico no modal', () => {
    const ui = fs.readFileSync(
      path.join(__dirname, '../../frontend/pdv/js/pdvTefEstornoUi.js'),
      'utf8'
    );
    assert.match(ui, /abrirEstornoTefPdvSeguro/);
    assert.match(ui, /Passos pendentes/);
    assert.match(ui, /Atualizar diagnóstico/);
    assert.match(ui, /EST bloqueado/);
    assert.match(ui, /homologacao-tef28\/estorno\/iniciar/);
    assert.doesNotMatch(ui, /Iniciar EST mockado/);
    assert.doesNotMatch(ui, /path = '\/tef\/estorno\/iniciar'/);
    assert.doesNotMatch(ui, /modo:\s*'mock'/);
    // Probe de contorno TEF-26 isolada
    assert.match(ui, /tentarContornoEstReal/);

    const hist = fs.readFileSync(
      path.join(__dirname, '../../frontend/shared/js/vendasHistoricoUi.js'),
      'utf8'
    );
    assert.match(hist, /acionarEstornoTefHistorico/);
    assert.match(hist, /data-venda-id/);
    assert.match(hist, /data-tef-id/);
    assert.match(hist, /event\.preventDefault/);
  });

  await test('rota status e sync existem; EST não autoexecuta no status', () => {
    const rotas = fs.readFileSync(path.join(__dirname, '../../backend/rotas/tef.js'), 'utf8');
    assert.match(rotas, /\/estorno\/status/);
    assert.match(rotas, /sincronizar-crt-confirmado/);
    assert.match(rotas, /homologacao-tef28\/estorno\/iniciar/);
    const svc = fs.readFileSync(
      path.join(__dirname, '../../backend/services/tef/destaxa/destaxaEstPdvService.js'),
      'utf8'
    );
    assert.match(svc, /passos_pendentes/);
    assert.match(svc, /motivo_bloqueio/);
    assert.match(svc, /diagnostico_tef28/);
  });

  await test('IDs 14/86 continuam proibidos no diagnóstico', () => {
    resetLedger();
    const d86 = tef28.diagnosticarProntidaoEstTef28({ venda_id: 86, tef_transacao_id: TEF15 });
    assert.strictEqual(d86.autorizadoTef28, false);
    const d14 = tef28.diagnosticarProntidaoEstTef28({ venda_id: VENDA87, tef_transacao_id: 14 });
    assert.strictEqual(d14.autorizadoTef28, false);
  });

  tef28.limparCaminhoLedgerDeTeste();
  try { if (ledgerTmp) fs.unlinkSync(ledgerTmp); } catch (_) { /* ok */ }

  if (envGateAntes === undefined) delete process.env[REAL_TRANSACTION_ENV];
  else process.env[REAL_TRANSACTION_ENV] = envGateAntes;

  console.log(`\n${ok} ok, ${falhas} falha(s)`);
  process.exit(falhas ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
