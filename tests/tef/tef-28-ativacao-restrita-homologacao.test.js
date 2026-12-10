'use strict';

/**
 * TEF-28 — Ativação operacional restrita (permits tipados).
 * Nenhuma DLL/SEFAZ/CRT/EST/PIX real.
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
  LIBERACAO_OPERACIONAL_ATIVA
} = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef27Permit');
const {
  iniciarEstornoPdv,
  iniciarEstornoHomologacaoTef28,
  iniciarDevolucaoPixHomologacaoTef28
} = require('../../backend/services/tef/destaxa/destaxaEstPdvService');
const {
  validarPermitExcepcional
} = require('../../backend/services/tef/destaxa/destaxaAutorizacaoExcepcional');

let ok = 0;
let falhas = 0;
let ledgerTmp = null;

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
  ledgerTmp = path.join(os.tmpdir(), `tef28-test-${process.pid}-${Date.now()}.json`);
  tef28.configurarCaminhoLedgerParaTeste(ledgerTmp);
  try { fs.unlinkSync(ledgerTmp); } catch (_) { /* ok */ }
  try { fs.unlinkSync(`${ledgerTmp}.lock`); } catch (_) { /* ok */ }
}

function ativarOk() {
  // Ledger ausente: init legítima já deixa sessão ATIVA (não reativar em seguida).
  if (!fs.existsSync(ledgerTmp)) {
    const authInicializacao = tef28.emitirAutorizacaoInternaInicializacaoLedgerTef28();
    const inicializacao = tef28.inicializarLedgerTef28Legitimo({
      autorizacaoInterna: authInicializacao,
      confirmacao_operador: true,
      frase_confirmacao: tef28.FRASE_CONFIRMACAO_ATIVACAO,
      usuarioId: 1,
      usuarioNome: 'tester-interno'
    });
    assert.strictEqual(inicializacao.ok, true, inicializacao.mensagem || inicializacao.codigo);
    assert.strictEqual(inicializacao.sessao && inicializacao.sessao.ativa, true);
    return inicializacao;
  }
  const r = tef28.ativarSessaoTef28({
    confirmacao_operador: true,
    frase_confirmacao: tef28.FRASE_CONFIRMACAO_ATIVACAO,
    usuarioId: 1,
    usuarioNome: 'tester'
  });
  assert.strictEqual(r.ok, true, r.mensagem || r.codigo);
  return r;
}

async function main() {
  console.log('\n=== TEF-28 — Ativação restrita (sem DLL) ===\n');

  // Isola o processo de teste: TEF-28 exige gate env OFF (não altera preferência permanente).
  const envGateAntes = process.env[REAL_TRANSACTION_ENV];
  delete process.env[REAL_TRANSACTION_ENV];

  resetLedger();

  await test('gates globais continuam OFF; TEF27 operacional ainda false', () => {
    assert.strictEqual(transacaoRealHabilitada(), false);
    assert.strictEqual(CONTRATO_CANCELAMENTO_DESTAXA.estornoComercialHabilitadoNoCds, false);
    assert.strictEqual(LIBERACAO_OPERACIONAL_ATIVA, false);
    const g = tef28.assertGatesGlobaisOff();
    assert.strictEqual(g.confirmadoGatesGlobaisOff, true);
    assert.strictEqual(g.envKey, REAL_TRANSACTION_ENV);
  });

  await test('ativação recusada se DESTAXA_REAL_TRANSACTION_ENABLED=1', () => {
    process.env[REAL_TRANSACTION_ENV] = '1';
    const r = tef28.ativarSessaoTef28({
      confirmacao_operador: true,
      frase_confirmacao: tef28.FRASE_CONFIRMACAO_ATIVACAO
    });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.codigo, 'TEF28_GATE_GLOBAL_ON_RECUSADO');
    delete process.env[REAL_TRANSACTION_ENV];
  });

  await test('ativação exige frase e confirmação; contorno recusado', () => {
    resetLedger();
    const r1 = tef28.ativarSessaoTef28({ confirmacao_operador: true, frase_confirmacao: 'errada' });
    assert.strictEqual(r1.ok, false);
    assert.strictEqual(r1.codigo, 'TEF28_FRASE_CONFIRMACAO_INVALIDA');

    const r2 = tef28.ativarSessaoTef28({
      confirmacao_operador: true,
      frase_confirmacao: tef28.FRASE_CONFIRMACAO_ATIVACAO,
      forcar_real: true
    });
    assert.strictEqual(r2.codigo, 'TEF28_CONTORNO_CLIENTE_RECUSADO');

    ativarOk();
    const st = tef28.inspecionarSessaoTef28();
    assert.strictEqual(st.sessao.ativa, true);
    assert.strictEqual(Object.keys(st.sessao.slots).length, 3);
    assert.strictEqual(st.sessao.totalPagamentosAutorizadosCentavos, 300);
  });

  await test('três slots tipados: DEBITO/CREDITO/PIX; PIX sem EST', () => {
    resetLedger();
    ativarOk();
    const slots = tef28.inspecionarSessaoTef28().sessao.slots;
    assert.ok(slots['TEF27-DEBITO'].fases.PAGAMENTO);
    assert.ok(slots['TEF27-DEBITO'].fases.EST);
    assert.ok(slots['TEF27-CREDITO'].fases.EST);
    assert.ok(slots['TEF27-PIX'].fases.DEVOLUCAO_PIX);
    assert.strictEqual(slots['TEF27-PIX'].proibeChamarEstDestaxa, true);
    assert.strictEqual(slots['TEF27-PIX'].fases.EST, undefined);
  });

  await test('vínculo venda + consumo PAGAMENTO atômico; reuso bloqueado', () => {
    resetLedger();
    ativarOk();
    const v = tef28.vincularVendaAoSlotTef28({
      slot_id: 'TEF27-DEBITO',
      venda_id: 9001,
      confirmacao_manual_operador: true
    });
    assert.strictEqual(v.ok, true);

    const c1 = tef28.consumirPermitFaseTef28Atomico({
      slot_id: 'TEF27-DEBITO',
      fase: 'PAGAMENTO',
      modalidade: 'cartao_debito',
      valor_centavos: 100,
      venda_id: 9001,
      confirmacao_manual_operador: true
    });
    assert.strictEqual(c1.ok, true);
    assert.strictEqual(c1.permit.tef28, true);
    assert.strictEqual(c1.dll_chamada, false);

    const c2 = tef28.consumirPermitFaseTef28Atomico({
      slot_id: 'TEF27-DEBITO',
      fase: 'PAGAMENTO',
      modalidade: 'cartao_debito',
      valor_centavos: 100,
      venda_id: 9001,
      confirmacao_manual_operador: true
    });
    assert.strictEqual(c2.ok, false);
    assert.strictEqual(c2.codigo, 'TEF28_PERMIT_JA_CONSUMIDO');
  });

  await test('rejeita venda 86, TEF 14, valor inválido, modalidade divergente, venda não vinculada', () => {
    resetLedger();
    ativarOk();
    assert.strictEqual(tef28.vincularVendaAoSlotTef28({
      slot_id: 'TEF27-CREDITO',
      venda_id: 86,
      confirmacao_manual_operador: true
    }).codigo, 'TEF28_VENDA_PROIBIDA');

    tef28.vincularVendaAoSlotTef28({
      slot_id: 'TEF27-CREDITO',
      venda_id: 9002,
      confirmacao_manual_operador: true
    });

    // TEF-HML-VALOR-01: 200 centavos é válido; zero continua fora do escopo.
    assert.ok(tef28.consumirPermitFaseTef28Atomico({
      slot_id: 'TEF27-CREDITO',
      fase: 'PAGAMENTO',
      valor_centavos: 0,
      venda_id: 9002,
      confirmacao_manual_operador: true
    }).codigo === 'TEF28_VALOR_FORA_DO_ESCOPO');

    assert.ok(tef28.consumirPermitFaseTef28Atomico({
      slot_id: 'TEF27-CREDITO',
      fase: 'PAGAMENTO',
      modalidade: 'cartao_debito',
      valor_centavos: 100,
      venda_id: 9002,
      confirmacao_manual_operador: true
    }).codigo === 'TEF28_MODALIDADE_DIVERGENTE');

    assert.ok(tef28.consumirPermitFaseTef28Atomico({
      slot_id: 'TEF27-DEBITO',
      fase: 'PAGAMENTO',
      valor_centavos: 100,
      confirmacao_manual_operador: true
    }).codigo === 'TEF28_VENDA_NAO_VINCULADA');

    // EST antes de confirmar pagamento
    assert.ok(tef28.consumirPermitFaseTef28Atomico({
      slot_id: 'TEF27-CREDITO',
      fase: 'EST',
      valor_centavos: 100,
      venda_id: 9002,
      tef_transacao_id: 999,
      confirmacao_manual_operador: true
    }).codigo === 'TEF28_REVERSAO_NAO_LIBERADA');
  });

  await test('fluxo débito: pagamento confirmado → EST com TEF vinculada; PIX sem EST', () => {
    resetLedger();
    ativarOk();
    tef28.vincularVendaAoSlotTef28({
      slot_id: 'TEF27-DEBITO',
      venda_id: 9100,
      confirmacao_manual_operador: true
    });
    tef28.consumirPermitFaseTef28Atomico({
      slot_id: 'TEF27-DEBITO',
      fase: 'PAGAMENTO',
      valor_centavos: 100,
      venda_id: 9100,
      confirmacao_manual_operador: true
    });
    const conf = tef28.registrarResultadoFaseTef28({
      slot_id: 'TEF27-DEBITO',
      fase: 'PAGAMENTO',
      resultado: 'CONFIRMADO',
      tef_transacao_id: 501
    });
    assert.strictEqual(conf.ok, true);
    assert.strictEqual(conf.slot.estado, tef28.ESTADOS_SLOT.PRONTO_REVERSAO);

    const est = tef28.consumirPermitFaseTef28Atomico({
      slot_id: 'TEF27-DEBITO',
      fase: 'EST',
      valor_centavos: 100,
      venda_id: 9100,
      tef_transacao_id: 501,
      confirmacao_manual_operador: true
    });
    assert.strictEqual(est.ok, true);
    assert.strictEqual(est.permit.operacao, 'EST');

    // TEF divergente
    resetLedger();
    ativarOk();
    tef28.vincularVendaAoSlotTef28({
      slot_id: 'TEF27-DEBITO',
      venda_id: 9101,
      confirmacao_manual_operador: true
    });
    tef28.consumirPermitFaseTef28Atomico({
      slot_id: 'TEF27-DEBITO',
      fase: 'PAGAMENTO',
      valor_centavos: 100,
      venda_id: 9101,
      confirmacao_manual_operador: true
    });
    tef28.registrarResultadoFaseTef28({
      slot_id: 'TEF27-DEBITO',
      fase: 'PAGAMENTO',
      resultado: 'CONFIRMADO',
      tef_transacao_id: 502
    });
    // Venda 86 é bloqueada antes (VENDA_PROIBIDA); o par histórico 14+86 permanece proibido.
    const bloqueioHistorico = tef28.consumirPermitFaseTef28Atomico({
      slot_id: 'TEF27-DEBITO',
      fase: 'EST',
      valor_centavos: 100,
      venda_id: 86,
      tef_transacao_id: 14,
      confirmacao_manual_operador: true
    }).codigo;
    assert.ok(
      bloqueioHistorico === 'TEF28_TEF_PROIBIDA'
      || bloqueioHistorico === 'TEF28_VENDA_PROIBIDA',
      bloqueioHistorico
    );
    // TEF #14 com venda nova: não cai em TEF_PROIBIDA (pode falhar por vínculo/NSU do slot).
    assert.notEqual(tef28.consumirPermitFaseTef28Atomico({
      slot_id: 'TEF27-DEBITO',
      fase: 'EST',
      valor_centavos: 100,
      venda_id: 9101,
      tef_transacao_id: 14,
      confirmacao_manual_operador: true
    }).codigo, 'TEF28_TEF_PROIBIDA');

    assert.strictEqual(tef28.consumirPermitFaseTef28Atomico({
      slot_id: 'TEF27-PIX',
      fase: 'EST',
      valor_centavos: 100,
      confirmacao_manual_operador: true
    }).codigo, 'TEF28_PIX_SEM_EST_CARTAO');
  });

  await test('timeout/desconhecido bloqueia novas tentativas (reconciliação)', () => {
    resetLedger();
    ativarOk();
    tef28.vincularVendaAoSlotTef28({
      slot_id: 'TEF27-CREDITO',
      venda_id: 9200,
      confirmacao_manual_operador: true
    });
    tef28.consumirPermitFaseTef28Atomico({
      slot_id: 'TEF27-CREDITO',
      fase: 'PAGAMENTO',
      valor_centavos: 100,
      venda_id: 9200,
      confirmacao_manual_operador: true
    });
    const r = tef28.registrarResultadoFaseTef28({
      slot_id: 'TEF27-CREDITO',
      fase: 'PAGAMENTO',
      resultado: 'TIMEOUT'
    });
    assert.strictEqual(r.slot.estado, tef28.ESTADOS_SLOT.BLOQUEADO_RECONCILIACAO);
    assert.strictEqual(r.slot.fases.EST.status, tef28.ESTADOS_PERMIT.BLOQUEADO);
  });

  await test('validarPermitExcepcional aceita crédito TEF28', () => {
    const permit = {
      exceptional: true,
      oneShot: true,
      tef28: true,
      valorCentavos: 100,
      operacao: 'CRT',
      tipoPermitido: ['cartao_credito', 'credito']
    };
    const v = validarPermitExcepcional(permit, {
      valorCentavos: 100,
      tipoPdv: 'cartao_credito',
      operacao: 'CRT'
    });
    assert.strictEqual(v.ok, true);
    assert.strictEqual(v.tef28, true);
  });

  await test('EST PDV legado continua bloqueado; TEF28 EST sem origem autenticada falha', async () => {
    const r = await iniciarEstornoPdv({
      modo: 'real',
      forcar_real: true,
      confirmar_operador: true,
      tef_transacao_id: 14
    });
    assert.strictEqual(r.dll_chamada, false);

    const r2 = await iniciarEstornoHomologacaoTef28({
      slot_id: 'TEF27-DEBITO',
      confirmacao_manual_operador: true
    }, {});
    assert.strictEqual(r2.codigo, 'TEF28_ORIGEM_NAO_AUTENTICADA');
    assert.strictEqual(r2.dll_chamada, false);
  });

  await test('EST TEF28 sem driver server-side não consome permit; PIX devolução sem EST', async () => {
    resetLedger();
    ativarOk();
    tef28.vincularVendaAoSlotTef28({
      slot_id: 'TEF27-DEBITO',
      venda_id: 9300,
      confirmacao_manual_operador: true
    });
    tef28.consumirPermitFaseTef28Atomico({
      slot_id: 'TEF27-DEBITO',
      fase: 'PAGAMENTO',
      valor_centavos: 100,
      venda_id: 9300,
      confirmacao_manual_operador: true
    });
    tef28.registrarResultadoFaseTef28({
      slot_id: 'TEF27-DEBITO',
      fase: 'PAGAMENTO',
      resultado: 'CONFIRMADO',
      tef_transacao_id: 777
    });

    // TEF-29: sem bridge/driver no servidor → não consome permit; dll_chamada=false
    const est = await iniciarEstornoHomologacaoTef28({
      slot_id: 'TEF27-DEBITO',
      tef_transacao_id: 777,
      confirmacao_manual_operador: true
    }, { origemTef28Autenticada: true });
    assert.strictEqual(est.dll_chamada, false);
    assert.ok(
      est.codigo === 'TEF28_TEF_NAO_LOCALIZADA'
      || est.codigo === 'TEF28_EST_AMBIENTE_SEM_DRIVER'
      || est.permit_consumido === false
    );
    assert.strictEqual(
      tef28.inspecionarSessaoTef28().sessao.slots['TEF27-DEBITO'].fases.EST.status,
      tef28.ESTADOS_PERMIT.ISSUED
    );

    tef28.vincularVendaAoSlotTef28({
      slot_id: 'TEF27-PIX',
      venda_id: 9301,
      confirmacao_manual_operador: true
    });
    tef28.consumirPermitFaseTef28Atomico({
      slot_id: 'TEF27-PIX',
      fase: 'PAGAMENTO',
      modalidade: 'pix',
      valor_centavos: 100,
      venda_id: 9301,
      confirmacao_manual_operador: true
    });
    tef28.registrarResultadoFaseTef28({
      slot_id: 'TEF27-PIX',
      fase: 'PAGAMENTO',
      resultado: 'CONFIRMADO',
      tef_transacao_id: 778
    });
    // Função é async — await obrigatório (TEF-HML-VALOR-02: falha de regressão era Promise não awaited).
    const pix = await iniciarDevolucaoPixHomologacaoTef28({
      venda_id: 9301,
      tef_transacao_id: 778,
      confirmacao_manual_operador: true
    }, { origemTef28Autenticada: true });
    assert.strictEqual(pix.est_destaxa_chamado, false);
    assert.strictEqual(pix.dll_chamada, false);
    // Sem TEF no banco de teste o caminho falha cedo; nunca chama EST Destaxa cartão.
    assert.ok(
      pix.codigo === 'TEF28_DEVOLUCAO_PIX_PERMIT_CONSUMIDO'
      || pix.codigo === 'TEF28_TEF_NAO_LOCALIZADA'
      || pix.codigo === 'TEF28_EST_AMBIENTE_SEM_DRIVER'
      || pix.permit_consumido === false
      || pix.sucesso === false,
      pix.codigo || JSON.stringify(pix)
    );
  });

  await test('encerramento impede novas operações; módulo sem NativeHost/SEFAZ call', () => {
    resetLedger();
    ativarOk();
    const enc = tef28.encerrarSessaoTef28({ motivo: 'TESTE', usuarioNome: 'tester' });
    assert.strictEqual(enc.ok, true);
    assert.strictEqual(tef28.vincularVendaAoSlotTef28({
      slot_id: 'TEF27-DEBITO',
      venda_id: 9400,
      confirmacao_manual_operador: true
    }).codigo, 'TEF28_SESSAO_INATIVA');

    const src = fs.readFileSync(
      path.join(__dirname, '../../backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao.js'),
      'utf8'
    );
    assert.doesNotMatch(src, /require\(['\"]\.\/DestaxaNativeHost|require\(['\"]\.\/DestaxaNativeBridge|koffi/i);
    assert.doesNotMatch(src, /transmitirNfce|emitirNfce|enviarSefaz/i);
    assert.match(src, /dll_chamada: false/);
  });

  await test('rotas TEF28 presentes no código', () => {
    const rotas = fs.readFileSync(path.join(__dirname, '../../backend/rotas/tef.js'), 'utf8');
    assert.match(rotas, /homologacao-tef28\/ativar/);
    assert.match(rotas, /homologacao-tef28\/encerrar/);
    assert.match(rotas, /homologacao-tef28\/estorno\/iniciar/);
    assert.match(rotas, /homologacao-tef28\/pix\/devolucao/);
    assert.doesNotMatch(rotas, /executarCicloReal:\s*false/);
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
