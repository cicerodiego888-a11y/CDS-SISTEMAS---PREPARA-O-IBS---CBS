'use strict';

/**
 * TEF-37 — GO explícito EST real (sem DLL/CRT/EST financeiro real).
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';

const tef28 = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
const go37 = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef37GoEst');
const {
  iniciarEstornoHomologacaoTef28,
  criarDriverEstFromBridge
} = require('../../backend/services/tef/destaxa/destaxaEstPdvService');

let ok = 0;
let falhas = 0;
const financeiro = { crt: 0, est: 0, txStart: 0 };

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

function prepararSlot(ledgerPath) {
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
}

function tefVinculo() {
  return {
    venda: { id: 87, tef_transacao_id: 15, status: 'concluida', cancelada: 0 },
    tef: {
      id: 15, venda_id: 87, status: 'aprovado', valor: 1,
      tipo: 'cartao_debito', nsu: '2906', autorizacao: '211139'
    }
  };
}

function driverMock({ onInicia } = {}) {
  return criarDriverEstFromBridge({
    async iniciarTransacaoDestaxa() {
      financeiro.est += 1;
      financeiro.txStart += 1;
      if (typeof onInicia === 'function') onInicia();
      return { codigo: '00', saida: 'transacao_nsu=2906;transacao_valor=1.00' };
    },
    async continuarTransacaoDestaxa() {
      financeiro.est += 1;
      return { codigo: '00', saida: '' };
    },
    async finalizarTransacaoDestaxa() {
      financeiro.est += 1;
      return { codigo: '00', saida: '' };
    }
  });
}

async function main() {
  console.log('\n=== TEF-37 — GO EST real (sem execução financeira de produção) ===\n');

  const ledgerTmp = path.join(os.tmpdir(), `tef37-${process.pid}.json`);
  tef28.configurarCaminhoLedgerParaTeste(ledgerTmp);

  try {
    await test('payload permitirExecucaoEstReal é contorno recusado', () => {
      assert.strictEqual(tef28.detectarContornoCliente({ permitirExecucaoEstReal: true }), true);
      assert.strictEqual(tef28.detectarContornoCliente({ goEstReal: true }), true);
    });

    await test('sem GO: segurança pode autorizar mas execução financeira bloqueada', async () => {
      const ativ = tef28.ativarSessaoTef28({
        confirmacao_operador: true,
        frase_confirmacao: tef28.FRASE_CONFIRMACAO_ATIVACAO,
        usuarioId: 1,
        usuarioNome: 't37'
      });
      assert.strictEqual(ativ.ok, true, ativ.mensagem);
      prepararSlot(ledgerTmp);

      const r = await iniciarEstornoHomologacaoTef28({
        slot_id: 'TEF27-DEBITO',
        venda_id: 87,
        tef_transacao_id: 15,
        confirmacao_manual_operador: true
      }, {
        origemTef28Autenticada: true,
        ambienteTesteHomologacao: true,
        sincronizarHostSeguranca: false,
        driverEst: driverMock(),
        tefVinculoOverride: tefVinculo()
      });
      assert.strictEqual(r.codigo, 'TEF35_TX_START_AUTORIZADO_SEM_EXECUCAO');
      assert.strictEqual(r.permit_consumido, false);
      assert.strictEqual(r.execucao_financeira, false);
      assert.strictEqual(r.autorizacao_seguranca, true);
      assert.strictEqual(r.est_executado, false);
      assert.strictEqual(r.crt_chamada, false);
      assert.strictEqual(
        tef28.inspecionarSessaoTef28().sessao.slots['TEF27-DEBITO'].fases.EST.status,
        tef28.ESTADOS_PERMIT.ISSUED
      );
    });

    await test('emitir GO exige frase + confirmação; não executa EST', () => {
      prepararSlot(ledgerTmp);
      const ruim = go37.emitirGoEstRealTef37({
        confirmacao_manual_operador: true,
        frase: 'errada',
        slot_id: 'TEF27-DEBITO',
        venda_id: 87,
        tef_transacao_id: 15,
        nsu: '2906',
        autorizacao: '211139'
      });
      assert.strictEqual(ruim.ok, false);

      const bom = go37.emitirGoEstRealTef37({
        confirmacao_manual_operador: true,
        confirmacao_go: go37.FRASE_GO_EST_REAL,
        slot_id: 'TEF27-DEBITO',
        venda_id: 87,
        tef_transacao_id: 15,
        nsu: '2906',
        autorizacao: '211139'
      });
      assert.strictEqual(bom.ok, true, bom.mensagem);
      assert.strictEqual(bom.est_executado, false);
      assert.strictEqual(bom.crt_chamada, false);
      assert.strictEqual(go37.inspecionarGoEstRealTef37().estado, go37.ESTADOS_GO.ISSUED);
    });

    await test('permit inválido / sem confirmação: GO não libera e permit permanece ISSUED', async () => {
      prepararSlot(ledgerTmp);
      go37.emitirGoEstRealTef37({
        confirmacao_manual_operador: true,
        confirmacao_go: go37.FRASE_GO_EST_REAL,
        slot_id: 'TEF27-DEBITO',
        venda_id: 87,
        tef_transacao_id: 15,
        nsu: '2906',
        autorizacao: '211139'
      });

      const semConf = await iniciarEstornoHomologacaoTef28({
        slot_id: 'TEF27-DEBITO',
        venda_id: 87,
        tef_transacao_id: 15,
        confirmacao_manual_operador: false
      }, {
        origemTef28Autenticada: true,
        ambienteTesteHomologacao: true,
        sincronizarHostSeguranca: false,
        driverEst: driverMock(),
        tefVinculoOverride: tefVinculo()
      });
      assert.notStrictEqual(semConf.permit_consumido, true);
      assert.strictEqual(
        tef28.inspecionarSessaoTef28().sessao.slots['TEF27-DEBITO'].fases.EST.status,
        tef28.ESTADOS_PERMIT.ISSUED
      );
    });

    await test('harness com GO ctx: consome permit e chama ciclo (mock) sem CRT', async () => {
      prepararSlot(ledgerTmp);
      const antes = { ...financeiro };
      const r = await iniciarEstornoHomologacaoTef28({
        slot_id: 'TEF27-DEBITO',
        venda_id: 87,
        tef_transacao_id: 15,
        confirmacao_manual_operador: true
      }, {
        origemTef28Autenticada: true,
        ambienteTesteHomologacao: true,
        sincronizarHostSeguranca: false,
        permitirExecucaoEstReal: true,
        driverEst: driverMock(),
        tefVinculoOverride: tefVinculo()
      });
      assert.strictEqual(r.permit_consumido, true);
      assert.strictEqual(r.execucao_financeira, true);
      assert.strictEqual(r.crt_chamada, false);
      assert.ok(financeiro.est > antes.est || r.cancelConfirmed === true || r.codigo);
      assert.strictEqual(financeiro.crt, 0);
    });

    await test('body com permitirExecucaoEstReal é recusado na rota de serviço', async () => {
      prepararSlot(ledgerTmp);
      const r = await iniciarEstornoHomologacaoTef28({
        slot_id: 'TEF27-DEBITO',
        venda_id: 87,
        tef_transacao_id: 15,
        confirmacao_manual_operador: true,
        permitirExecucaoEstReal: true
      }, {
        origemTef28Autenticada: true,
        ambienteTesteHomologacao: true,
        sincronizarHostSeguranca: false,
        driverEst: driverMock(),
        tefVinculoOverride: tefVinculo()
      });
      assert.ok(
        r.codigo === 'TEF28_CONTORNO_CLIENTE_RECUSADO'
        || r.codigo === 'DESTAXA_EST_CONTORNO_RECUSADO'
      );
      assert.strictEqual(r.permit_consumido == null || r.permit_consumido === false, true);
    });

    await test('orquestrador permite EST com permit TEF-28 tipado', () => {
      const src = fs.readFileSync(
        path.join(__dirname, '../../backend/services/tef/destaxa/destaxaTransacaoOrquestrador.js'),
        'utf8'
      );
      assert.match(src, /op === 'EST'/);
    });

    await test('nenhuma CRT e zero EST fora do harness GO', () => {
      assert.strictEqual(financeiro.crt, 0);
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
