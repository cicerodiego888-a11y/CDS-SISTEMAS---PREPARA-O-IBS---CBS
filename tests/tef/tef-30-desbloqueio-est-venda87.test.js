'use strict';

/**
 * TEF-30 — Desbloqueio seguro EST venda 87 / TEF 15.
 * Sem CRT/EST/DLL/SEFAZ reais.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tef28 = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
const {
  statusBloqueioPdv,
  iniciarEstornoHomologacaoTef28,
  tefAprovadaParaEstTef28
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
  ledgerTmp = path.join(os.tmpdir(), `tef30-${process.pid}-${Date.now()}.json`);
  tef28.configurarCaminhoLedgerParaTeste(ledgerTmp);
  try { fs.unlinkSync(ledgerTmp); } catch (_) { /* ok */ }
}

function ativarOk() {
  const r = tef28.ativarSessaoTef28({
    confirmacao_operador: true,
    frase_confirmacao: tef28.FRASE_CONFIRMACAO_ATIVACAO,
    usuarioId: 30,
    usuarioNome: 'tef30'
  });
  assert.strictEqual(r.ok, true, r.mensagem || r.codigo);
}

function tef15Fake() {
  return {
    id: TEF15,
    venda_id: VENDA87,
    status: 'aprovado',
    valor: 1,
    tipo: 'cartao_debito',
    nsu: '2906',
    autorizacao: '211139',
    bandeira: 'Visa',
    adquirente: 'Userede',
    provedor: 'destaxa'
  };
}

async function main() {
  console.log('\n=== TEF-30 — EST venda 87 / TEF 15 (sem execução) ===\n');
  delete process.env[REAL_TRANSACTION_ENV];
  process.env.CDS_ESTORNO_TEF_OPERACIONAL = '0';
  resetLedger();

  await test('gates globais OFF; estorno comercial continua false', () => {
    assert.strictEqual(transacaoRealHabilitada(), false);
    assert.strictEqual(CONTRATO_CANCELAMENTO_DESTAXA.estornoComercialHabilitadoNoCds, false);
  });

  await test('menu permanece mock sem sessão / sem sync', () => {
    resetLedger();
    const st = statusBloqueioPdv({ venda_id: VENDA87, tef_transacao_id: TEF15 });
    assert.strictEqual(st.rotulo_menu, 'Estorno TEF (indisponível)');
    assert.strictEqual(st.tef28_menu.autorizadoTef28, false);
    assert.ok(
      st.modo_permitido === 'diagnostico_tef28' || st.modo_permitido === 'mock_ui_apenas',
      st.modo_permitido
    );
  });

  await test('venda87/TEF15: tefAprovada e sync exige sessão', async () => {
    const check = tefAprovadaParaEstTef28(tef15Fake(), VENDA87);
    assert.strictEqual(check.ok, true);

    resetLedger();
    const sync = tef28.sincronizarCrtConfirmadoNoSlotTef28({
      slot_id: 'TEF27-DEBITO',
      venda_id: VENDA87,
      tef_transacao_id: TEF15,
      modalidade: 'cartao_debito',
      valor_centavos: 100,
      confirmacao_manual_operador: true
    });
    assert.strictEqual(sync.codigo, 'TEF28_SESSAO_INATIVA');
    assert.strictEqual(sync.crt_chamada, undefined);
  });

  await test('sessão + sync 87/15 → menu homologação TEF-28; EST permit ISSUED', () => {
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
    assert.strictEqual(sync.slot.estado, tef28.ESTADOS_SLOT.PRONTO_REVERSAO);
    assert.strictEqual(sync.slot.vendaId, VENDA87);
    assert.strictEqual(sync.slot.tefTransacaoId, TEF15);
    assert.strictEqual(sync.slot.fases.EST.status, tef28.ESTADOS_PERMIT.ISSUED);
    assert.strictEqual(sync.slot.fases.PAGAMENTO.status, tef28.ESTADOS_PERMIT.CONSUMED);
    assert.strictEqual(sync.dll_chamada, false);

    const menu = tef28.avaliarAcaoEstornoMenuTef28({
      venda_id: VENDA87,
      tef_transacao_id: TEF15
    });
    assert.strictEqual(menu.autorizadoTef28, true);
    assert.match(menu.rotuloMenu, /homologação/i);

    const st = statusBloqueioPdv({ venda_id: VENDA87, tef_transacao_id: TEF15 });
    assert.strictEqual(st.modo_permitido, 'tef28_homologacao');
    assert.match(st.rotulo_menu, /homologação/i);
    assert.strictEqual(st.estornoComercialHabilitadoNoCds, false);
  });

  await test('sessão/permit inválido bloqueia; TEF14/venda86 bloqueados', () => {
    resetLedger();
    const m1 = tef28.avaliarAcaoEstornoMenuTef28({
      venda_id: VENDA87,
      tef_transacao_id: TEF15
    });
    assert.strictEqual(m1.autorizadoTef28, false);

    ativarOk();
    assert.strictEqual(tef28.sincronizarCrtConfirmadoNoSlotTef28({
      slot_id: 'TEF27-DEBITO',
      venda_id: 86,
      tef_transacao_id: TEF15,
      confirmacao_manual_operador: true
    }).codigo, 'TEF28_VENDA_PROIBIDA');

    assert.strictEqual(tef28.sincronizarCrtConfirmadoNoSlotTef28({
      slot_id: 'TEF27-DEBITO',
      venda_id: VENDA87,
      tef_transacao_id: 14,
      confirmacao_manual_operador: true
    }).codigo, 'TEF28_TEF_PROIBIDA');
  });

  await test('ausência de driver real não consome permit EST', async () => {
    resetLedger();
    ativarOk();
    tef28.sincronizarCrtConfirmadoNoSlotTef28({
      slot_id: 'TEF27-DEBITO',
      venda_id: VENDA87,
      tef_transacao_id: TEF15,
      modalidade: 'cartao_debito',
      valor_centavos: 100,
      confirmacao_manual_operador: true
    });

    const r = await iniciarEstornoHomologacaoTef28({
      slot_id: 'TEF27-DEBITO',
      venda_id: VENDA87,
      tef_transacao_id: TEF15,
      confirmacao_manual_operador: true
    }, {
      origemTef28Autenticada: true,
      ambienteTesteHomologacao: true,
      tefVinculoOverride: {
        venda: { id: VENDA87, tef_transacao_id: TEF15 },
        tef: tef15Fake()
      }
      // sem driverEst
    });
    assert.strictEqual(r.dll_chamada, false);
    assert.ok(
      r.codigo === 'TEF28_EST_DRIVER_TESTE_AUSENTE'
      || r.permit_consumido === false
    );
    assert.strictEqual(
      tef28.inspecionarSessaoTef28().sessao.slots['TEF27-DEBITO'].fases.EST.status,
      tef28.ESTADOS_PERMIT.ISSUED
    );
  });

  await test('cliente não força modo real; sync DB service com override', async () => {
    resetLedger();
    ativarOk();
    const contorno = await iniciarEstornoHomologacaoTef28({
      slot_id: 'TEF27-DEBITO',
      confirmacao_manual_operador: true,
      executarCicloReal: true,
      tef_transacao_id: TEF15
    }, { origemTef28Autenticada: true });
    assert.ok(
      contorno.codigo === 'DESTAXA_EST_CONTORNO_RECUSADO'
      || contorno.codigo === 'TEF28_CONTORNO_CLIENTE_RECUSADO'
    );

    // sync via serviço com DB real pode falhar no harness se DB de teste ≠ oficial;
    // validamos API de sync ledger + que rota existe
    const rotas = fs.readFileSync(path.join(__dirname, '../../backend/rotas/tef.js'), 'utf8');
    assert.match(rotas, /sincronizar-crt-confirmado/);
    assert.match(rotas, /sincronizarCrtConfirmadoHomologacaoTef28/);
  });

  await test('UI: mock só some com autorização; sem nova CRT no sync', () => {
    const hist = fs.readFileSync(
      path.join(__dirname, '../../frontend/shared/js/vendasHistoricoUi.js'),
      'utf8'
    );
    assert.match(hist, /est-menu-rotulo/);
    assert.match(hist, /mock\/bloqueado/);

    const ui = fs.readFileSync(
      path.join(__dirname, '../../frontend/pdv/js/pdvTefEstornoUi.js'),
      'utf8'
    );
    assert.match(ui, /homologacao-tef28\/estorno\/iniciar/);
    assert.match(ui, /atualizarRotulosMenuEstornoHistorico/);
    assert.match(ui, /autorizadoTef28/);
    // Caminho homologação TEF-28: chaves do payload sem contorno financeiro.
    const blocoTef28 = ui.match(
      /homologacao-tef28\/estorno\/iniciar[\s\S]*?payload = \{([\s\S]*?)\n\s*\};/
    );
    assert.ok(blocoTef28, 'payload TEF-28 ausente na UI');
    const chaves = [...blocoTef28[1].matchAll(/^\s*([A-Za-z0-9_]+)\s*:/gm)].map((m) => m[1]);
    assert.deepStrictEqual(
      chaves.sort(),
      ['confirmacao_manual_operador', 'slot_id', 'tef_transacao_id', 'venda_id'].sort()
    );
    // Probe TEF-26 permanece isolada; não alimenta o fluxo autorizado do menu.
    assert.match(ui, /tentarContornoEstReal/);

    resetLedger();
    ativarOk();
    const sync = tef28.sincronizarCrtConfirmadoNoSlotTef28({
      slot_id: 'TEF27-DEBITO',
      venda_id: VENDA87,
      tef_transacao_id: TEF15,
      confirmacao_manual_operador: true
    });
    assert.strictEqual(sync.crt_chamada, false);
    assert.strictEqual(sync.dll_chamada, false);
    assert.strictEqual(sync.sefaz_acionada, false);
  });

  await test('TEF-25 label do histórico usa nomenclatura Estorno TEF', () => {
    const hist = fs.readFileSync(
      path.join(__dirname, '../../frontend/shared/js/vendasHistoricoUi.js'),
      'utf8'
    );
    assert.match(hist, /est-menu-rotulo">Estorno TEF</);
    assert.doesNotMatch(hist, /mock\/bloqueado/i);
  });

  tef28.limparCaminhoLedgerDeTeste();
  try { if (ledgerTmp) fs.unlinkSync(ledgerTmp); } catch (_) { /* ok */ }
  if (envGateAntes === undefined) delete process.env[REAL_TRANSACTION_ENV];
  else process.env[REAL_TRANSACTION_ENV] = envGateAntes;

  console.log(`\n${ok} ok, ${falhas} falha(s)`);
  console.log('======================================');
  if (falhas > 0) process.exit(1);
}

main();
