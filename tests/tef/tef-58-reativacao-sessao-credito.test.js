'use strict';

/**
 * TEF-58 — Reativação sessão TEF-28 + novo permit crédito.
 * node tests/tef/tef-58-reativacao-sessao-credito.test.js
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tef28 = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
const {
  reativarSessaoHomologacaoTef58,
  VENDAS_PROIBIDAS_CREDITO
} = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef58Reativacao');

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

function simularPosTef57(permitRevogado = 'permit_f5bb9a3e8d0f10382968e608') {
  process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';
  const ativ = tef28.ativarSessaoTef28({
    confirmacao_operador: true,
    frase_confirmacao: tef28.FRASE_CONFIRMACAO_ATIVACAO,
    usuarioNome: 'setup-tef58'
  });
  assert.strictEqual(ativ.ok, true, ativ.mensagem || ativ.codigo);
  const ledgerPath = tef28.obterCaminhoLedger();
  const raw = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
  const slot = raw.sessao.slots['TEF27-CREDITO'];
  slot.estado = tef28.ESTADOS_SLOT.AGUARDANDO_VINCULO;
  slot.vendaId = null;
  slot.fases.PAGAMENTO.permitId = permitRevogado;
  slot.fases.PAGAMENTO.status = tef28.ESTADOS_PERMIT.BLOQUEADO;
  slot.fases.PAGAMENTO.bloqueadoMotivo = 'TEF57_VENDA_CANCELADA_SEM_TX';
  slot.vinculoEncerradoTef57 = {
    vendaId: 99,
    permitRevogado,
    reutilizavel: false,
    novoPermitEmitido: false
  };
  raw.sessao.slots['TEF27-DEBITO'].estado = tef28.ESTADOS_SLOT.PAGAMENTO_EM_CURSO;
  raw.sessao.slots['TEF27-DEBITO'].vendaId = 96;
  fs.writeFileSync(ledgerPath, JSON.stringify(raw, null, 2), 'utf8');
  return { permitRevogado, sessaoId: raw.sessao.id };
}

async function main() {
  console.log('\n=== TEF-58 — Reativação sessão crédito ===\n');
  const ledgerTmp = path.join(os.tmpdir(), `tef58-${process.pid}.json`);
  tef28.configurarCaminhoLedgerParaTeste(ledgerTmp);
  process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';

  await test('abandonos vigentes TEF-58 permanecem em ehVendaProibida', () => {
    for (const id of VENDAS_PROIBIDAS_CREDITO) {
      assert.ok(tef28.ehVendaProibida(id), `falta abandono vigente ${id}`);
    }
    assert.equal(tef28.ehVendaProibida(97), false);
  });

  await test('recusa sem frase / sem confirmação / gate ON', () => {
    const r1 = reativarSessaoHomologacaoTef58({
      confirmacao_operador: true,
      frase_confirmacao: 'errada'
    });
    assert.strictEqual(r1.ok, false);
    assert.strictEqual(r1.codigo, 'TEF58_FRASE_INVALIDA');

    const r2 = reativarSessaoHomologacaoTef58({
      confirmacao_operador: false,
      frase_confirmacao: tef28.FRASE_CONFIRMACAO_ATIVACAO
    });
    assert.strictEqual(r2.ok, false);
    assert.strictEqual(r2.codigo, 'TEF58_CONFIRMACAO_OPERADOR_OBRIGATORIA');

    process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '1';
    const r3 = reativarSessaoHomologacaoTef58({
      confirmacao_operador: true,
      frase_confirmacao: tef28.FRASE_CONFIRMACAO_ATIVACAO
    });
    assert.strictEqual(r3.ok, false);
    assert.strictEqual(r3.codigo, 'TEF58_GATE_GLOBAL_ON_RECUSADO');
    process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';
  });

  await test('encerrar + ativar: crédito ISSUED novo, vendaId null, anti-reuso permit', () => {
    if (fs.existsSync(ledgerTmp)) fs.unlinkSync(ledgerTmp);
    const pre = simularPosTef57();
    const out = reativarSessaoHomologacaoTef58({
      confirmacao_operador: true,
      frase_confirmacao: tef28.FRASE_CONFIRMACAO_ATIVACAO,
      usuarioNome: 'teste-tef58'
    });
    assert.strictEqual(out.ok, true, out.mensagem || out.codigo);
    assert.strictEqual(out.transactionAttempted, false);
    assert.strictEqual(out.vendaCriada, false);
    assert.strictEqual(out.gateGlobalLigado, false);
    assert.ok(out.encerramento && out.encerramento.ok);
    assert.notStrictEqual(out.sessao.id, pre.sessaoId);
    assert.strictEqual(out.sessao.status, 'ATIVA');
    assert.strictEqual(out.credito.estado, 'AGUARDANDO_VINCULO');
    assert.strictEqual(out.credito.vendaId, null);
    assert.strictEqual(out.credito.permitStatus, 'ISSUED');
    assert.notStrictEqual(out.credito.permitId, pre.permitRevogado);
    assert.strictEqual(out.antiReuso.permitRevogadoNaoReutilizado, true);
    assert.ok(out.instrucaoPdv && out.instrucaoPdv.passos.length >= 3);

    // Vincular venda 99 deve falhar
    const vinculo = tef28.vincularVendaAoSlotTef28({
      slot_id: 'TEF27-CREDITO',
      venda_id: 99,
      confirmacao_manual_operador: true
    });
    assert.strictEqual(vinculo.ok, false);
    assert.strictEqual(vinculo.codigo, 'TEF28_VENDA_PROIBIDA');
  });

  await test('evidência estática: rota reativar-sessao-tef58 existe', () => {
    const rotas = fs.readFileSync(
      path.join(__dirname, '../../backend/rotas/tef.js'),
      'utf8'
    );
    assert.ok(rotas.includes("'/homologacao-tef28/reativar-sessao-tef58'"));
    assert.ok(rotas.includes('reativarSessaoHomologacaoTef58'));
  });

  tef28.limparCaminhoLedgerDeTeste();
  try { if (fs.existsSync(ledgerTmp)) fs.unlinkSync(ledgerTmp); } catch (_) { /* ignore */ }

  console.log(`\nResultado TEF-58: ${ok} ok, ${falhas} falha(s)\n`);
  process.exit(falhas > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
