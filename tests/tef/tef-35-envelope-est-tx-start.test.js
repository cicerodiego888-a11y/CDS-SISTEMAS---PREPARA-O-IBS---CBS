'use strict';

/**
 * TEF-35 — envelope oficial TefManager para TX_START EST (sem DLL/EST real).
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  INTENT_PURPOSE_TEF28_EST,
  OPERACOES_TX_EST,
  avaliarAutorizacaoTxStartEstTef28,
  intentEstTef28Valido
} = require('../../backend/services/tef/tefNativeHostIntentEst');
const tefManager = require('../../backend/services/tef/TefManager');
const tef28 = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
const {
  iniciarEstornoHomologacaoTef28,
  diagnosticarProntidaoSegurancaEstTef28,
  diagnosticarDisponibilidadeDriverEstTef28,
  criarDriverEstFromBridge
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
  console.log('\n=== TEF-35 — Envelope TX_START EST ===\n');
  process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';

  const ledgerTmp = path.join(os.tmpdir(), `tef35-${process.pid}.json`);
  tef28.configurarCaminhoLedgerParaTeste(ledgerTmp);

  await test('intent EST TEF-28 válido só com purpose+ops completas', () => {
    assert.strictEqual(intentEstTef28Valido(null, '15'), false);
    assert.strictEqual(intentEstTef28Valido({
      purpose: INTENT_PURPOSE_TEF28_EST,
      tef28: true,
      transactionId: '15',
      allowedOperations: OPERACOES_TX_EST
    }, '15'), true);
    assert.strictEqual(intentEstTef28Valido({
      purpose: INTENT_PURPOSE_TEF28_EST,
      tef28: true,
      transactionId: '15',
      allowedOperations: ['TX_START']
    }, '15'), false);
  });

  await test('EST bloqueado sem intent / sem _emExecucao', () => {
    const r = avaliarAutorizacaoTxStartEstTef28({
      intent: null,
      emExecucao: false,
      transactionId: 15,
      linhaTransacao: { id: 15, status: 'aprovado' }
    });
    assert.strictEqual(r.autorizavel, false);
    assert.match(r.motivo, /emExecucao|envelope/i);
  });

  await test('EST bloqueado com TEF não aprovada', () => {
    const intent = {
      purpose: INTENT_PURPOSE_TEF28_EST,
      tef28: true,
      transactionId: '15',
      allowedOperations: [...OPERACOES_TX_EST]
    };
    const r = avaliarAutorizacaoTxStartEstTef28({
      intent,
      emExecucao: true,
      transactionId: 15,
      linhaTransacao: { id: 15, status: 'pendente' }
    });
    assert.strictEqual(r.autorizavel, false);
    assert.match(r.motivo, /aprovada/i);
  });

  await test('EST autorizado localmente com envelope + TEF aprovada + sem pendências', () => {
    const intent = {
      purpose: INTENT_PURPOSE_TEF28_EST,
      tef28: true,
      transactionId: '15',
      allowedOperations: [...OPERACOES_TX_EST]
    };
    const r = avaliarAutorizacaoTxStartEstTef28({
      intent,
      emExecucao: true,
      transactionId: 15,
      linhaTransacao: { id: 15, status: 'aprovado' },
      pendenciasOutras: []
    });
    assert.strictEqual(r.autorizavel, true);
    assert.strictEqual(r.tx_start_enviado, false);
    assert.strictEqual(r.dll_chamada_financeira, false);
  });

  await test('runWithNativeHostIntent registra contexto e limpa _emExecucao', async () => {
    const seen = await tefManager.executarNoEnvelopeEstHomologacaoTef28({
      tefTransacaoId: 15,
      diagnostico: true
    }, async () => {
      const intent = tefManager._nativeHostIntent.getStore();
      assert.strictEqual(intent.purpose, INTENT_PURPOSE_TEF28_EST);
      assert.strictEqual(String(intent.transactionId), '15');
      assert.ok(tefManager._emExecucao.has('15'));
      return { ok: true };
    });
    assert.strictEqual(seen.ok, true);
    assert.strictEqual(tefManager._emExecucao.has('15'), false);
  });

  await test('diagnóstico segurança entra no envelope (sem DLL)', async () => {
    const seg = await diagnosticarProntidaoSegurancaEstTef28({
      tef_transacao_id: 15,
      sincronizarHost: false,
      linhaTransacaoOverride: { id: 15, status: 'aprovado', venda_id: 87 }
    });
    assert.strictEqual(seg.contextoTefManagerRegistrado, true);
    assert.strictEqual(seg.intentAutorizado, true);
    assert.strictEqual(seg.autorizavel, true);
    assert.strictEqual(seg.tx_start_enviado, false);
    assert.strictEqual(seg.dll_chamada_financeira, false);
  });

  await test('iniciar EST: sem confirmação manual não consome permit', async () => {
    const ativ = tef28.ativarSessaoTef28({
      confirmacao_operador: true,
      frase_confirmacao: tef28.FRASE_CONFIRMACAO_ATIVACAO,
      usuarioId: 1,
      usuarioNome: 't35'
    });
    assert.strictEqual(ativ.ok, true, ativ.mensagem);
    const ledgerPath = tef28.obterCaminhoLedger();
    const raw = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
    raw.sessao.slots['TEF27-DEBITO'].vendaId = 87;
    raw.sessao.slots['TEF27-DEBITO'].tefTransacaoId = 15;
    raw.sessao.slots['TEF27-DEBITO'].estado = tef28.ESTADOS_SLOT.PRONTO_REVERSAO;
    raw.sessao.slots['TEF27-DEBITO'].fases.PAGAMENTO.status = tef28.ESTADOS_PERMIT.CONSUMED;
    fs.writeFileSync(ledgerPath, JSON.stringify(raw, null, 2));

    const r = await iniciarEstornoHomologacaoTef28({
      slot_id: 'TEF27-DEBITO',
      venda_id: 87,
      tef_transacao_id: 15,
      confirmacao_manual_operador: false
    }, {
      origemTef28Autenticada: true,
      ambienteTesteHomologacao: true,
      driverEst: criarDriverEstFromBridge({
        async iniciarTransacaoDestaxa() { return { codigo: 'FF' }; },
        async continuarTransacaoDestaxa() { return { codigo: 'FF' }; },
        async finalizarTransacaoDestaxa() { return { codigo: 'FF' }; }
      }),
      tefVinculoOverride: {
        venda: { id: 87, tef_transacao_id: 15, status: 'concluida', cancelada: 0 },
        tef: {
          id: 15, venda_id: 87, status: 'aprovado', valor: 1,
          tipo: 'cartao_debito', nsu: '2906', autorizacao: '211139'
        }
      }
    });
    assert.notStrictEqual(r.permit_consumido, true);
    assert.ok(r.codigo);
    const snap = tef28.inspecionarSessaoTef28();
    assert.strictEqual(snap.sessao.slots['TEF27-DEBITO'].fases.EST.status, tef28.ESTADOS_PERMIT.ISSUED);
  });

  await test('iniciar EST: envelope autoriza TX_START sem consumir permit (sprint)', async () => {
    const r = await iniciarEstornoHomologacaoTef28({
      slot_id: 'TEF27-DEBITO',
      venda_id: 87,
      tef_transacao_id: 15,
      confirmacao_manual_operador: true
    }, {
      origemTef28Autenticada: true,
      ambienteTesteHomologacao: true,
      sincronizarHostSeguranca: false,
      driverEst: {
        async iniciaTransacaoDestaxa() {
          throw new Error('DLL não deve ser chamada');
        },
        async continuaTransacaoDestaxa() { throw new Error('DLL'); },
        async finalizaTransacaoDestaxa() { throw new Error('DLL'); }
      },
      tefVinculoOverride: {
        venda: { id: 87, tef_transacao_id: 15, status: 'concluida', cancelada: 0 },
        tef: {
          id: 15, venda_id: 87, status: 'aprovado', valor: 1,
          tipo: 'cartao_debito', nsu: '2906', autorizacao: '211139'
        }
      }
    });
    assert.strictEqual(r.codigo, 'TEF35_TX_START_AUTORIZADO_SEM_EXECUCAO');
    assert.strictEqual(r.permit_consumido, false);
    assert.strictEqual(r.tx_start_autorizado, true);
    assert.strictEqual(r.dll_chamada_financeira, false);
    assert.strictEqual(r.est_executado, false);
    const snap = tef28.inspecionarSessaoTef28();
    assert.strictEqual(snap.sessao.slots['TEF27-DEBITO'].fases.EST.status, tef28.ESTADOS_PERMIT.ISSUED);
    assert.strictEqual(snap.sessao.slots['TEF27-DEBITO'].estado, tef28.ESTADOS_SLOT.PRONTO_REVERSAO);
  });

  await test('diagnóstico disponibilidade: intent+TX_START com override (sem host)', async () => {
    const bridge = {
      async iniciarTransacaoDestaxa() { return { codigo: '00' }; },
      async continuarTransacaoDestaxa() { return { codigo: '00' }; },
      async finalizarTransacaoDestaxa() { return { codigo: '00' }; },
      async getDiagnostics() {
        return { dllLoaded: true, exportsValid: true, exports: {}, dllPath: 'x' };
      },
      async isLoaded() { return true; }
    };
    const diag = await diagnosticarDisponibilidadeDriverEstTef28({
      bridgeDestaxaServerSide: bridge,
      tef_transacao_id: 15,
      sincronizarHostSeguranca: false,
      linhaTransacaoOverride: { id: 15, status: 'aprovado', venda_id: 87 }
    });
    assert.strictEqual(diag.dllLoaded, true);
    assert.strictEqual(diag.contratoEstDisponivel, true);
    assert.strictEqual(diag.contextoTefManagerRegistrado, true);
    assert.strictEqual(diag.intentAutorizado, true);
    assert.strictEqual(diag.txStartAutorizado, true);
    assert.strictEqual(diag.driverProntoParaEst, true);
    assert.strictEqual(diag.dll_chamada_financeira, false);
    assert.strictEqual(diag.est_executado, false);
  });

  tef28.limparCaminhoLedgerDeTeste();
  try { fs.unlinkSync(ledgerTmp); } catch (_) { /* ok */ }

  console.log(`\n${ok} ok, ${falhas} falha(s)`);
  process.exit(falhas ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
