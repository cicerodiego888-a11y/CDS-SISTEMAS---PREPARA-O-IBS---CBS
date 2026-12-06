'use strict';

/**
 * TEF-38 — GO ISSUED não pode sumir quando TEF-28 regrava o ledger (ex.: permit EST).
 * Sem EST/CRT/DLL financeira; ledger temporário.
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

function prepararSlotComGo(ledgerPath) {
  const raw = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
  raw.sessao.slots['TEF27-DEBITO'].vendaId = 87;
  raw.sessao.slots['TEF27-DEBITO'].tefTransacaoId = 15;
  raw.sessao.slots['TEF27-DEBITO'].estado = tef28.ESTADOS_SLOT.PRONTO_REVERSAO;
  raw.sessao.slots['TEF27-DEBITO'].fases.PAGAMENTO.status = tef28.ESTADOS_PERMIT.CONSUMED;
  raw.sessao.slots['TEF27-DEBITO'].fases.EST.status = tef28.ESTADOS_PERMIT.ISSUED;
  raw.sessao.slots['TEF27-DEBITO'].fases.EST.consumidoEm = null;
  raw.sessao.slots['TEF27-DEBITO'].fases.EST.resultado = null;
  raw.goEstReal = null;
  fs.writeFileSync(ledgerPath, JSON.stringify(raw, null, 2));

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
  return emit;
}

async function main() {
  console.log('\n=== TEF-38 — preservação GO no ledger TEF-28 ===\n');

  const ledgerTmp = path.join(os.tmpdir(), `tef38-go-preserv-${process.pid}.json`);
  tef28.configurarCaminhoLedgerParaTeste(ledgerTmp);

  try {
    await test('GET/inspeção e avaliar leem a mesma fonte goEstReal (ISSUED)', () => {
      const ativ = tef28.ativarSessaoTef28({
        confirmacao_operador: true,
        frase_confirmacao: tef28.FRASE_CONFIRMACAO_ATIVACAO,
        usuarioId: 1,
        usuarioNome: 't38-preserv'
      });
      assert.strictEqual(ativ.ok, true, ativ.mensagem);
      const emit = prepararSlotComGo(ledgerTmp);
      const insp = go37.inspecionarGoEstRealTef37();
      assert.strictEqual(insp.estado, 'ISSUED');
      assert.strictEqual(insp.go?.goId, emit.goId);

      const aval = go37.avaliarGoEstRealTef37({
        slotId: 'TEF27-DEBITO',
        vendaId: 87,
        tefTransacaoId: 15,
        nsu: '2906',
        autorizacao: '211139',
        confirmacao_manual_operador: true
      });
      assert.strictEqual(aval.autorizado, true, aval.motivo);
      assert.strictEqual(aval.fonte, 'ledger_go_issued');
      assert.strictEqual(aval.go?.goId, emit.goId);
      assert.strictEqual(aval.go?.status, 'ISSUED');
    });

    await test('gravação TEF-28 (consumo permit EST) preserva GO ISSUED', () => {
      prepararSlotComGo(ledgerTmp);
      const antes = go37.inspecionarGoEstRealTef37();
      assert.strictEqual(antes.estado, 'ISSUED');
      const goId = antes.go.goId;

      const consumoPermit = tef28.consumirPermitFaseTef28Atomico({
        slot_id: 'TEF27-DEBITO',
        fase: tef28.FASES.EST,
        modalidade: 'cartao_debito',
        valor_centavos: 100,
        venda_id: 87,
        tef_transacao_id: 15,
        confirmacao_manual_operador: true
      });
      assert.strictEqual(consumoPermit.ok, true, consumoPermit.mensagem);

      const depois = go37.inspecionarGoEstRealTef37();
      assert.strictEqual(
        depois.estado,
        'ISSUED',
        `GO sumiu após gravação TEF-28 (estado=${depois.estado})`
      );
      assert.strictEqual(depois.go?.goId, goId);

      const raw = JSON.parse(fs.readFileSync(ledgerTmp, 'utf8'));
      assert.ok(raw.goEstReal, 'campo goEstReal ausente no JSON do ledger');
      assert.strictEqual(raw.goEstReal.status, 'ISSUED');
      assert.strictEqual(raw.goEstReal.goId, goId);
    });

    await test('consumo GO após gravação TEF-28 não retorna TEF37_GO_INDISPONIVEL genérico', () => {
      prepararSlotComGo(ledgerTmp);
      const insp = go37.inspecionarGoEstRealTef37();
      assert.strictEqual(insp.estado, 'ISSUED');

      tef28.consumirPermitFaseTef28Atomico({
        slot_id: 'TEF27-DEBITO',
        fase: tef28.FASES.EST,
        modalidade: 'cartao_debito',
        valor_centavos: 100,
        venda_id: 87,
        tef_transacao_id: 15,
        confirmacao_manual_operador: true
      });

      const cons = go37.consumirGoEstRealTef37({ goId: insp.go.goId });
      assert.strictEqual(cons.ok, true, `${cons.codigo}: ${cons.mensagem}`);
      assert.strictEqual(go37.inspecionarGoEstRealTef37().estado, 'CONSUMED');
    });

    await test('TEF37_GO_INDISPONIVEL reporta estado real quando GO ausente', () => {
      prepararSlotComGo(ledgerTmp);
      const goId = go37.inspecionarGoEstRealTef37().go.goId;
      // Remove GO sem passar pelo fluxo financeiro — só para mock do erro específico.
      const raw = JSON.parse(fs.readFileSync(ledgerTmp, 'utf8'));
      raw.goEstReal = null;
      fs.writeFileSync(ledgerTmp, JSON.stringify(raw, null, 2));

      const cons = go37.consumirGoEstRealTef37({ goId });
      assert.strictEqual(cons.ok, false);
      assert.strictEqual(cons.codigo, 'TEF37_GO_INDISPONIVEL');
      assert.strictEqual(cons.estado, 'AUSENTE');
      assert.match(String(cons.motivo || cons.mensagem), /ausente/i);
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
