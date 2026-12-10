'use strict';

/**
 * TEF-29 — Auditoria do caminho operacional EST TEF-28.
 * Sem DLL/NativeHost/SEFAZ/CRT/EST real.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tef28 = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
const {
  CONTRATO_CANCELAMENTO_DESTAXA
} = require('../../backend/services/tef/destaxa/destaxaCancelamentoPolitica');
const {
  REAL_TRANSACTION_ENV,
  transacaoRealHabilitada
} = require('../../backend/services/tef/destaxa/destaxaConstantes');
const {
  iniciarEstornoHomologacaoTef28,
  iniciarDevolucaoPixHomologacaoTef28
} = require('../../backend/services/tef/destaxa/destaxaEstPdvService');

function driverMockEst({ nsu = 'NSU29', valor = '1.00' } = {}) {
  const fila = [
    { codigo: '99', saida: 'mensagem=Confirma?;opcao=Sim;Nao' },
    { codigo: '99', saida: 'mensagem=CANCELAMENTO OK;timeout=120' },
    { codigo: '00', saida: `transacao_nsu=MOCK${nsu};transacao_valor=${valor}` }
  ];
  return {
    tipo: 'mock_tef29',
    async iniciaTransacaoDestaxa() { return fila.shift(); },
    async continuaTransacaoDestaxa() { return fila.shift() || { codigo: 'FE' }; },
    async finalizaTransacaoDestaxa() { return { codigo: '00', saida: '' }; }
  };
}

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
  ledgerTmp = path.join(os.tmpdir(), `tef29-test-${process.pid}-${Date.now()}.json`);
  tef28.configurarCaminhoLedgerParaTeste(ledgerTmp);
  try { fs.unlinkSync(ledgerTmp); } catch (_) { /* ok */ }
}

function ativarOk() {
  const r = tef28.ativarSessaoTef28({
    confirmacao_operador: true,
    frase_confirmacao: tef28.FRASE_CONFIRMACAO_ATIVACAO,
    usuarioId: 9,
    usuarioNome: 'tef29'
  });
  assert.strictEqual(r.ok, true, r.mensagem || r.codigo);
  return r;
}

function prepararSlotDebitoProntoEst({ vendaId = 9501, tefId = 8801 } = {}) {
  ativarOk();
  assert.strictEqual(tef28.vincularVendaAoSlotTef28({
    slot_id: 'TEF27-DEBITO',
    venda_id: vendaId,
    confirmacao_manual_operador: true
  }).ok, true);
  assert.strictEqual(tef28.consumirPermitFaseTef28Atomico({
    slot_id: 'TEF27-DEBITO',
    fase: 'PAGAMENTO',
    valor_centavos: 100,
    venda_id: vendaId,
    confirmacao_manual_operador: true
  }).ok, true);
  assert.strictEqual(tef28.registrarResultadoFaseTef28({
    slot_id: 'TEF27-DEBITO',
    fase: 'PAGAMENTO',
    resultado: 'CONFIRMADO',
    tef_transacao_id: tefId
  }).ok, true);
  return {
    vendaId,
    tefId,
    tefVinculoOverride: {
      venda: { id: vendaId, status: 'finalizada' },
      tef: {
        id: tefId,
        venda_id: vendaId,
        status: 'aprovado',
        valor: 1,
        nsu: 'NSU29',
        autorizacao: 'AUT29'
      }
    }
  };
}

async function main() {
  console.log('\n=== TEF-29 — Caminho EST TEF-28 (sem DLL) ===\n');
  delete process.env[REAL_TRANSACTION_ENV];
  resetLedger();

  await test('causa TEF-28: rota não hardcoda mais executarCicloReal:false', () => {
    const rotas = fs.readFileSync(path.join(__dirname, '../../backend/rotas/tef.js'), 'utf8');
    assert.doesNotMatch(rotas, /executarCicloReal:\s*false/);
    assert.match(rotas, /origemTef28Autenticada:\s*true/);
    assert.match(rotas, /detectarContornoCliente/);
  });

  await test('gates globais OFF; sessão inativa por padrão', () => {
    resetLedger();
    assert.strictEqual(transacaoRealHabilitada(), false);
    assert.strictEqual(CONTRATO_CANCELAMENTO_DESTAXA.estornoComercialHabilitadoNoCds, false);
    const st = tef28.inspecionarSessaoTef28();
    assert.strictEqual(st.sessao.ativa, false);
  });

  await test('bloqueio com sessão inativa', async () => {
    resetLedger();
    const r = await iniciarEstornoHomologacaoTef28({
      slot_id: 'TEF27-DEBITO',
      confirmacao_manual_operador: true,
      tef_transacao_id: 1
    }, { origemTef28Autenticada: true });
    assert.strictEqual(r.codigo, 'TEF28_SESSAO_INATIVA');
    assert.strictEqual(r.dll_chamada, false);
  });

  await test('bloqueio de todos os contornos pelo payload', async () => {
    resetLedger();
    const prep = prepararSlotDebitoProntoEst({ vendaId: 9510, tefId: 8810 });
    for (const body of [
      { slot_id: 'TEF27-DEBITO', confirmacao_manual_operador: true, forcar_real: true },
      { slot_id: 'TEF27-DEBITO', confirmacao_manual_operador: true, executarCicloReal: true },
      { slot_id: 'TEF27-DEBITO', confirmacao_manual_operador: true, modo: 'real' },
      { slot_id: 'TEF27-DEBITO', confirmacao_manual_operador: true, driver: { x: 1 } }
    ]) {
      const r = await iniciarEstornoHomologacaoTef28(body, {
        origemTef28Autenticada: true,
        ambienteTesteHomologacao: true,
        driverEst: driverMockEst(),
        tefVinculoOverride: prep.tefVinculoOverride
      });
      assert.ok(
        r.codigo === 'DESTAXA_EST_CONTORNO_RECUSADO'
        || r.codigo === 'TEF28_CONTORNO_CLIENTE_RECUSADO',
        `esperado contorno, veio ${r.codigo}`
      );
      assert.strictEqual(r.dll_chamada, false);
    }
  });

  await test('bloqueio EST sem TEF aprovado / valor / vínculo', async () => {
    resetLedger();
    const prep = prepararSlotDebitoProntoEst({ vendaId: 9520, tefId: 8820 });

    let r = await iniciarEstornoHomologacaoTef28({
      slot_id: 'TEF27-DEBITO',
      tef_transacao_id: 8820,
      confirmacao_manual_operador: true
    }, {
      origemTef28Autenticada: true,
      ambienteTesteHomologacao: true,
      driverEst: driverMockEst(),
      tefVinculoOverride: {
        venda: { id: 9520 },
        tef: { id: 8820, venda_id: 9520, status: 'pendente', valor: 1, nsu: 'X' }
      }
    });
    assert.strictEqual(r.codigo, 'TEF28_TEF_NAO_APROVADA');

    r = await iniciarEstornoHomologacaoTef28({
      slot_id: 'TEF27-DEBITO',
      tef_transacao_id: 8820,
      confirmacao_manual_operador: true
    }, {
      origemTef28Autenticada: true,
      ambienteTesteHomologacao: true,
      driverEst: driverMockEst(),
      tefVinculoOverride: {
        venda: { id: 9520 },
        tef: { id: 8820, venda_id: 9999, status: 'aprovado', valor: 1, nsu: 'X' }
      }
    });
    assert.strictEqual(r.codigo, 'TEF28_TEF_VENDA_DIVERGENTE');

    r = await iniciarEstornoHomologacaoTef28({
      slot_id: 'TEF27-DEBITO',
      tef_transacao_id: 8820,
      confirmacao_manual_operador: true
    }, {
      origemTef28Autenticada: true,
      ambienteTesteHomologacao: true,
      driverEst: driverMockEst(),
      tefVinculoOverride: {
        venda: { id: 9520 },
        // TEF-HML-VALOR-01: R$50,00 é valor válido; zero continua fora do escopo.
        tef: { id: 8820, venda_id: 9520, status: 'aprovado', valor: 0, nsu: 'X' }
      }
    });
    assert.strictEqual(r.codigo, 'TEF28_VALOR_FORA_DO_ESCOPO');
    assert.strictEqual(prep.tefId, 8820);
  });

  await test('sem driver server-side: não consome permit', async () => {
    resetLedger();
    const prep = prepararSlotDebitoProntoEst({ vendaId: 9530, tefId: 8830 });
    const r = await iniciarEstornoHomologacaoTef28({
      slot_id: 'TEF27-DEBITO',
      tef_transacao_id: 8830,
      confirmacao_manual_operador: true
    }, {
      origemTef28Autenticada: true,
      tefVinculoOverride: prep.tefVinculoOverride
      // sem ambienteTeste / driver → produção sem bridge
    });
    // Sem override de teste e sem bridge: ou TEF não localizada no DB, ou sem driver.
    // Com override só ativo em ambienteTeste, aqui cai em TEF do DB.
    assert.strictEqual(r.dll_chamada, false);
    assert.ok(
      r.codigo === 'TEF28_TEF_NAO_LOCALIZADA'
      || r.codigo === 'TEF28_EST_AMBIENTE_SEM_DRIVER'
      || r.permit_consumido === false
      || r.codigo === 'TEF28_TEF_NAO_APROVADA'
    );
    // Permit EST ainda ISSUED
    const slot = tef28.inspecionarSessaoTef28().sessao.slots['TEF27-DEBITO'];
    assert.strictEqual(slot.fases.EST.status, tef28.ESTADOS_PERMIT.ISSUED);
  });

  await test('caminho permitido: sessão+permit+vínculo+driver teste (sem DLL nativa)', async () => {
    resetLedger();
    const prep = prepararSlotDebitoProntoEst({ vendaId: 9540, tefId: 8840 });
    const r = await iniciarEstornoHomologacaoTef28({
      slot_id: 'TEF27-DEBITO',
      tef_transacao_id: 8840,
      confirmacao_manual_operador: true
    }, {
      origemTef28Autenticada: true,
      ambienteTesteHomologacao: true,
      permitirExecucaoEstReal: true,
      driverEst: driverMockEst(),
      tefVinculoOverride: prep.tefVinculoOverride
    });
    assert.strictEqual(r.autorizacao_ciclo_server_side, true);
    assert.strictEqual(r.autorizacao_financeira_via_payload, false);
    assert.strictEqual(r.dll_chamada, false);
    assert.strictEqual(r.driver_fonte, 'teste_homologacao');
    assert.strictEqual(r.cancelConfirmed, true);
    assert.strictEqual(r.cancelamento_fiscal_automatico, false);
    const slot = tef28.inspecionarSessaoTef28().sessao.slots['TEF27-DEBITO'];
    assert.strictEqual(slot.fases.EST.status, tef28.ESTADOS_PERMIT.CONSUMED);
  });

  await test('reuso do permit EST bloqueado; PIX nunca EST', async () => {
    resetLedger();
    const prep = prepararSlotDebitoProntoEst({ vendaId: 9550, tefId: 8850 });
    await iniciarEstornoHomologacaoTef28({
      slot_id: 'TEF27-DEBITO',
      tef_transacao_id: 8850,
      confirmacao_manual_operador: true
    }, {
      origemTef28Autenticada: true,
      ambienteTesteHomologacao: true,
      permitirExecucaoEstReal: true,
      driverEst: driverMockEst(),
      tefVinculoOverride: prep.tefVinculoOverride
    });
    const r2 = await iniciarEstornoHomologacaoTef28({
      slot_id: 'TEF27-DEBITO',
      tef_transacao_id: 8850,
      confirmacao_manual_operador: true
    }, {
      origemTef28Autenticada: true,
      ambienteTesteHomologacao: true,
      permitirExecucaoEstReal: true,
      driverEst: driverMockEst(),
      tefVinculoOverride: prep.tefVinculoOverride
    });
    assert.ok(
      r2.codigo === 'TEF28_PERMIT_JA_CONSUMIDO'
      || r2.codigo === 'TEF28_REVERSAO_NAO_LIBERADA'
      || r2.codigo === 'TEF28_PERMIT_INDISPONIVEL'
    );

    const pixEst = tef28.avaliarCaminhoEstTef28({
      slot_id: 'TEF27-PIX',
      confirmacao_manual_operador: true
    });
    assert.strictEqual(pixEst.codigo, 'TEF28_PIX_SEM_EST_CARTAO');
  });

  await test('timeout bloqueia e exige reconciliação; encerramento revoga permits', () => {
    resetLedger();
    ativarOk();
    tef28.vincularVendaAoSlotTef28({
      slot_id: 'TEF27-CREDITO',
      venda_id: 9560,
      confirmacao_manual_operador: true
    });
    tef28.consumirPermitFaseTef28Atomico({
      slot_id: 'TEF27-CREDITO',
      fase: 'PAGAMENTO',
      valor_centavos: 100,
      venda_id: 9560,
      confirmacao_manual_operador: true
    });
    const bloq = tef28.registrarResultadoFaseTef28({
      slot_id: 'TEF27-CREDITO',
      fase: 'PAGAMENTO',
      resultado: 'DESCONHECIDO'
    });
    assert.strictEqual(bloq.slot.estado, tef28.ESTADOS_SLOT.BLOQUEADO_RECONCILIACAO);
    assert.strictEqual(bloq.slot.fases.EST.status, tef28.ESTADOS_PERMIT.BLOQUEADO);

    resetLedger();
    ativarOk();
    const enc = tef28.encerrarSessaoTef28({ motivo: 'TEF29' });
    assert.ok(enc.permitsRevogados >= 1);
    const slots = tef28.inspecionarSessaoTef28().sessao.slots;
    for (const s of Object.values(slots)) {
      for (const f of Object.values(s.fases)) {
        assert.notStrictEqual(f.status, tef28.ESTADOS_PERMIT.ISSUED);
      }
    }
  });

  await test('PIX devolução sem EST Destaxa', () => {
    resetLedger();
    ativarOk();
    tef28.vincularVendaAoSlotTef28({
      slot_id: 'TEF27-PIX',
      venda_id: 9570,
      confirmacao_manual_operador: true
    });
    tef28.consumirPermitFaseTef28Atomico({
      slot_id: 'TEF27-PIX',
      fase: 'PAGAMENTO',
      modalidade: 'pix',
      valor_centavos: 100,
      venda_id: 9570,
      confirmacao_manual_operador: true
    });
    tef28.registrarResultadoFaseTef28({
      slot_id: 'TEF27-PIX',
      fase: 'PAGAMENTO',
      resultado: 'CONFIRMADO',
      tef_transacao_id: 8860
    });
    const pix = iniciarDevolucaoPixHomologacaoTef28({
      venda_id: 9570,
      tef_transacao_id: 8860,
      confirmacao_manual_operador: true,
      fase: 'EST'
    }, { origemTef28Autenticada: true });
    assert.strictEqual(pix.est_destaxa_chamado, false);
    assert.ok(pix.codigo === 'TEF28_PIX_SEM_EST_CARTAO' || pix.dll_chamada === false);
  });

  await test('módulo/rota sem NativeHost na decisão de payload', () => {
    const svc = fs.readFileSync(
      path.join(__dirname, '../../backend/services/tef/destaxa/destaxaEstPdvService.js'),
      'utf8'
    );
    assert.match(svc, /autorizacaoCicloServerSide/);
    assert.match(svc, /resolverDriverEstTef28ServerSide/);
    assert.doesNotMatch(svc, /ctx\.executarCicloReal === true/);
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
