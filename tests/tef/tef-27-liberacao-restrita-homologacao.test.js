'use strict';

/**
 * TEF-27 — Liberação restrita para homologação real (scaffold DESATIVADO).
 * Nenhuma DLL/SEFAZ/CRT/EST/PIX real.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const {
  LIBERACAO_OPERACIONAL_ATIVA,
  PLANO,
  SLOTS,
  IDS_PROIBIDOS,
  inspecionarEstadoGatesTef27,
  avaliarPedidoHomologacaoTef27,
  assertGatesNaoLigadosPorTef27
} = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef27Permit');

const {
  CONTRATO_CANCELAMENTO_DESTAXA
} = require('../../backend/services/tef/destaxa/destaxaCancelamentoPolitica');

const {
  REAL_TRANSACTION_ENV,
  VALOR_HOMOLOGACAO_CENTAVOS,
  transacaoRealHabilitada
} = require('../../backend/services/tef/destaxa/destaxaConstantes');

const {
  iniciarEstornoPdv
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
  console.log('\n=== TEF-27 — Liberação restrita (desativada) ===\n');

  await test('liberação operacional TEF27 desativada', () => {
    assert.strictEqual(LIBERACAO_OPERACIONAL_ATIVA, false);
    assert.strictEqual(PLANO.liberacaoOperacionalAtiva, false);
    assert.strictEqual(PLANO.habilitarDestaxaRealTransactionEnabled, false);
    assert.strictEqual(PLANO.habilitarEstornoComercialGlobal, false);
    const st = inspecionarEstadoGatesTef27();
    assert.strictEqual(st.liberacaoOperacionalAtiva, false);
    assert.strictEqual(st.prontoParaAtivacaoOperacional, false);
    assert.match(st.mensagem, /DESATIVADA/i);
  });

  await test('escopo: 3 slots × R$1,00 = R$3,00; PIX separado de EST', () => {
    assert.strictEqual(SLOTS.length, 3);
    assert.strictEqual(PLANO.totalAutorizadoCentavos, 300);
    assert.strictEqual(PLANO.valorPorTesteCentavos, VALOR_HOMOLOGACAO_CENTAVOS);
    assert.ok(SLOTS.some((s) => s.id === 'TEF27-DEBITO' && s.operacaoEstorno === 'EST'));
    assert.ok(SLOTS.some((s) => s.id === 'TEF27-CREDITO' && s.operacaoEstorno === 'EST'));
    const pix = SLOTS.find((s) => s.id === 'TEF27-PIX');
    assert.strictEqual(pix.proibeChamarEstDestaxa, true);
    assert.strictEqual(pix.devolucaoPixSeparadaDeEstCartao, true);
    assert.strictEqual(pix.operacaoEstorno, null);
  });

  await test('IDs proibidos históricos por PAR (não bloqueia TEF reciclada)', () => {
    const { ehTefProibida, ehVendaProibida } = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef27Permit');
    assert.ok(IDS_PROIBIDOS.tefTransacaoIds.includes(14));
    assert.ok(IDS_PROIBIDOS.vendaIds.includes(86));
    assert.equal(ehVendaProibida(86), true);
    assert.equal(ehTefProibida(14, 86), true);
    // Autoincrement reciclou TEF #14 na venda 30 — NÃO proibir
    assert.equal(ehTefProibida(14, 30), false);
    assert.equal(ehTefProibida(14, null), false);
  });

  await test('gates globais não ligados por TEF27', () => {
    const a = assertGatesNaoLigadosPorTef27();
    assert.strictEqual(a.confirmadoLiberacaoOperacionalDesligada, true);
    assert.strictEqual(LIBERACAO_OPERACIONAL_ATIVA, false);
    assert.strictEqual(a.estornoComercialContinuaFalse, true);
    assert.strictEqual(CONTRATO_CANCELAMENTO_DESTAXA.estornoComercialHabilitadoNoCds, false);
    assert.strictEqual(typeof transacaoRealHabilitada(), 'boolean');
    assert.strictEqual(a.envKey, REAL_TRANSACTION_ENV);
  });

  await test('pedido válido ainda não executa (operacional OFF)', () => {
    const r = avaliarPedidoHomologacaoTef27({
      slot_id: 'TEF27-DEBITO',
      modalidade: 'cartao_debito',
      valor_centavos: 100,
      fase: 'PAGAMENTO',
      confirmacao_manual_operador: true,
      venda_id: 10001
    });
    assert.strictEqual(r.permitidoExecutar, false);
    assert.strictEqual(r.dll_chamada, false);
    assert.strictEqual(r.sefaz_acionada, false);
    assert.ok(r.erros.some((e) => e.codigo === 'TEF27_LIBERACAO_OPERACIONAL_DESATIVADA'));
  });

  await test('contorno por payload cliente bloqueado', () => {
    const r = avaliarPedidoHomologacaoTef27({
      slot_id: 'TEF27-DEBITO',
      valor_centavos: 100,
      forcar_real: true,
      DESTAXA_REAL_TRANSACTION_ENABLED: 1,
      confirmacao_manual_operador: true,
      fase: 'PAGAMENTO'
    });
    assert.strictEqual(r.permitidoExecutar, false);
    assert.ok(r.erros.some((e) => e.codigo === 'TEF27_CONTORNO_CLIENTE_RECUSADO'));
  });

  await test('rejeita TEF14+venda86 / venda86 / valor inválido / PIX+EST', () => {
    const r1 = avaliarPedidoHomologacaoTef27({
      slot_id: 'TEF27-DEBITO',
      valor_centavos: 100,
      tef_transacao_id: 14,
      venda_id: 86,
      confirmacao_manual_operador: true,
      fase: 'EST'
    });
    assert.ok(r1.erros.some((e) => e.codigo === 'TEF27_TEF_PROIBIDA'));

    const r2 = avaliarPedidoHomologacaoTef27({
      slot_id: 'TEF27-CREDITO',
      valor_centavos: 100,
      venda_id: 86,
      confirmacao_manual_operador: true,
      fase: 'PAGAMENTO'
    });
    assert.ok(r2.erros.some((e) => e.codigo === 'TEF27_VENDA_PROIBIDA'));

    // TEF-HML-VALOR-01: 200 centavos é válido; zero/negativo continuam fora do escopo.
    const r3ok = avaliarPedidoHomologacaoTef27({
      slot_id: 'TEF27-DEBITO',
      valor_centavos: 200,
      confirmacao_manual_operador: true,
      fase: 'PAGAMENTO',
      venda_id: 10002
    });
    assert.ok(!r3ok.erros.some((e) => e.codigo === 'TEF27_VALOR_FORA_DO_ESCOPO'));

    const r3 = avaliarPedidoHomologacaoTef27({
      slot_id: 'TEF27-DEBITO',
      valor_centavos: 0,
      confirmacao_manual_operador: true,
      fase: 'PAGAMENTO'
    });
    assert.ok(r3.erros.some((e) => e.codigo === 'TEF27_VALOR_FORA_DO_ESCOPO'));

    const r4 = avaliarPedidoHomologacaoTef27({
      slot_id: 'TEF27-PIX',
      valor_centavos: 100,
      fase: 'EST',
      confirmacao_manual_operador: true
    });
    assert.ok(r4.erros.some((e) => e.codigo === 'TEF27_PIX_SEM_EST_CARTAO'));
  });

  await test('caminhos EST reais continuam bloqueados (TEF26)', async () => {
    const r = await iniciarEstornoPdv({
      modo: 'real',
      forcar_real: true,
      confirmar_operador: true,
      tef_transacao_id: 14
    });
    assert.strictEqual(r.dll_chamada, false);
    assert.strictEqual(r.cancelConfirmed, false);
  });

  await test('rotas TEF27 somente leitura/avaliação no código', () => {
    const rotas = fs.readFileSync(path.join(__dirname, '../../backend/rotas/tef.js'), 'utf8');
    assert.match(rotas, /homologacao-tef27\/status/);
    assert.match(rotas, /homologacao-tef27\/avaliar/);
    assert.match(rotas, /inspecionarEstadoGatesTef27/);
  });

  await test('confirmação: módulo TEF27 não aciona DLL/SEFAZ', () => {
    const src = fs.readFileSync(
      path.join(__dirname, '../../backend/services/tef/destaxa/destaxaHomologacaoTef27Permit.js'),
      'utf8'
    );
    assert.doesNotMatch(src, /NativeHost|iniciaTransacaoDestaxa|finalizaTransacaoDestaxa|koffi/i);
    assert.doesNotMatch(src, /transmitirNfce|emitirNfce|consultarSefaz|enviarSefaz/i);
    assert.match(src, /dll_chamada: false/);
    assert.match(src, /sefaz_acionada: false/);
    assert.match(src, /LIBERACAO_OPERACIONAL_ATIVA = false/);
    assert.match(src, /permitidoExecutar = false/);
  });

  console.log(`\n${ok} ok, ${falhas} falha(s)`);
  console.log('======================================');
  if (falhas > 0) process.exit(1);
}

main();
