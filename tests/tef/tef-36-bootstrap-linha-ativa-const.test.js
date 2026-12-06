'use strict';

/**
 * TEF-36 — recuperação bootstrap EST sem TypeError "Assignment to constant variable".
 * Sem CRT/EST/DLL financeira.
 */

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';
process.env.TEF_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');

const repository = require('../../backend/services/tef/tefRepository');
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
const chamadasFinanceiras = { crt: 0, est: 0, txStart: 0 };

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

function driverProibido() {
  return criarDriverEstFromBridge({
    async iniciarTransacaoDestaxa() {
      chamadasFinanceiras.est += 1;
      chamadasFinanceiras.txStart += 1;
      throw new Error('DLL financeira proibida no TEF-36');
    },
    async continuarTransacaoDestaxa() {
      chamadasFinanceiras.est += 1;
      throw new Error('DLL financeira proibida');
    },
    async finalizarTransacaoDestaxa() {
      chamadasFinanceiras.est += 1;
      throw new Error('DLL financeira proibida');
    },
    async getDiagnostics() {
      return { dllLoaded: true, exportsValid: true, exports: {}, dllPath: 'mock' };
    },
    async isLoaded() { return true; }
  });
}

function tefVinculoOk() {
  return {
    venda: { id: 87, tef_transacao_id: 15, status: 'concluida', cancelada: 0 },
    tef: {
      id: 15, venda_id: 87, status: 'aprovado', valor: 1,
      tipo: 'cartao_debito', nsu: '2906', autorizacao: '211139'
    }
  };
}

function prepararSlotDebitoPronto(ledgerPath) {
  const raw = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
  raw.sessao.slots['TEF27-DEBITO'].vendaId = 87;
  raw.sessao.slots['TEF27-DEBITO'].tefTransacaoId = 15;
  raw.sessao.slots['TEF27-DEBITO'].estado = tef28.ESTADOS_SLOT.PRONTO_REVERSAO;
  raw.sessao.slots['TEF27-DEBITO'].fases.PAGAMENTO.status = tef28.ESTADOS_PERMIT.CONSUMED;
  raw.sessao.slots['TEF27-DEBITO'].fases.EST.status = tef28.ESTADOS_PERMIT.ISSUED;
  raw.sessao.slots['TEF27-DEBITO'].fases.EST.consumidoEm = null;
  raw.sessao.slots['TEF27-DEBITO'].fases.EST.resultado = null;
  fs.writeFileSync(ledgerPath, JSON.stringify(raw, null, 2));
}

async function main() {
  console.log('\n=== TEF-36 — Bootstrap EST (linhaAtiva const) ===\n');

  const ledgerTmp = path.join(os.tmpdir(), `tef36-${process.pid}.json`);
  tef28.configurarCaminhoLedgerParaTeste(ledgerTmp);

  const cryptoAntes = { ...tefManager._configuracaoCriptografica };
  tefManager._configuracaoCriptografica = { disponivel: true, codigo: null };

  const origListar = repository.listarTransacoesPendentes;
  const origObter = repository.obterTransacaoPorId;
  const origGarantir = tefManager.garantirRecuperacao;
  const origRecarregar = tefManager.recarregarPendencias;
  const origSyncDiag = tefManager._sincronizarBootstrapDiagnosticoEst;
  const client = tefManager._nativeHostClient;
  const estadoHostAntes = client?._estado;

  tefManager.garantirRecuperacao = async () => ({ ok: true });
  tefManager.recarregarPendencias = async () => {};

  repository.listarTransacoesPendentes = (cb) => cb(null, []);
  repository.obterTransacaoPorId = (id, cb) => {
    cb(null, {
      id: Number(id),
      status: 'aprovado',
      venda_id: 87,
      valor: 1,
      tipo: 'cartao_debito'
    });
  };

  try {
    await test('bootstrap EST com TEF aprovada não lança Assignment to constant variable', async () => {
      const auth = await tefManager.executarNoEnvelopeEstHomologacaoTef28({
        tefTransacaoId: 15,
        diagnostico: true
      }, async () => tefManager._criarBootstrapSeguranca({
        hostSessionId: 'tef36-host-session',
        revision: 1,
        operation: 'TX_START',
        transactionId: '15'
      }));

      assert.ok(auth && auth.claims, 'claims assinados esperados');
      assert.strictEqual(auth.claims.permit?.operation, 'TX_START');
      assert.strictEqual(String(auth.claims.permit?.transactionId), '15');
      assert.notStrictEqual(
        String(auth.claims.securityState || ''),
        '',
        'securityState presente'
      );
      assert.ok(
        !String(auth.message || auth.mensagem || '').includes('Assignment to constant variable')
      );
    });

    await test('intent autorizado somente dentro do envelope oficial', async () => {
      const fora = await diagnosticarProntidaoSegurancaEstTef28({
        tef_transacao_id: 15,
        sincronizarHost: false,
        jaNoEnvelope: true,
        linhaTransacaoOverride: { id: 15, status: 'aprovado', venda_id: 87 }
      });
      assert.strictEqual(fora.autorizavel, false);
      assert.strictEqual(fora.contextoTefManagerRegistrado, false);

      const dentro = await tefManager.executarNoEnvelopeEstHomologacaoTef28({
        tefTransacaoId: 15
      }, async () => diagnosticarProntidaoSegurancaEstTef28({
        tef_transacao_id: 15,
        sincronizarHost: false,
        jaNoEnvelope: true,
        linhaTransacaoOverride: { id: 15, status: 'aprovado', venda_id: 87 }
      }));
      assert.strictEqual(dentro.autorizavel, true);
      assert.strictEqual(dentro.intentAutorizado, true);
      assert.strictEqual(dentro.contextoTefManagerRegistrado, true);
      assert.strictEqual(dentro.tx_start_enviado, false);
      assert.strictEqual(dentro.dll_chamada_financeira, false);
    });

    await test('host offline mantém TX_START bloqueado', async () => {
      if (client) {
        client._estado = 'OFFLINE';
        const origIniciar = client.iniciar.bind(client);
        client.iniciar = async () => false;
        try {
          const seg = await tefManager.diagnosticarAutorizacaoTxStartEstTef28({
            tefTransacaoId: 15,
            sincronizarHost: true,
            linhaTransacaoOverride: { id: 15, status: 'aprovado', venda_id: 87 }
          });
          assert.strictEqual(seg.txStartAutorizado, false);
          assert.strictEqual(seg.autorizavel, false);
          assert.ok(
            seg.hostBootstrap?.motivo === 'native_host_indisponivel'
            || /indispon/i.test(String(seg.motivo || ''))
          );
          assert.strictEqual(seg.tx_start_enviado, false);
          assert.strictEqual(seg.dll_chamada_financeira, false);
        } finally {
          client.iniciar = origIniciar;
          client._estado = estadoHostAntes;
        }
      } else {
        assert.fail('nativeHostClient ausente');
      }
    });

    await test('bootstrap recusado mantém permit EST ISSUED', async () => {
      const ativ = tef28.ativarSessaoTef28({
        confirmacao_operador: true,
        frase_confirmacao: tef28.FRASE_CONFIRMACAO_ATIVACAO,
        usuarioId: 1,
        usuarioNome: 't36'
      });
      assert.strictEqual(ativ.ok, true, ativ.mensagem);
      prepararSlotDebitoPronto(ledgerTmp);

      tefManager._sincronizarBootstrapDiagnosticoEst = async (_id, local) => ({
        ...local,
        autorizavel: false,
        txStartAutorizado: false,
        hostBootstrap: { ok: false, permitAuthorized: false, mensagem: 'bootstrap recusado (teste)' },
        motivo: 'bootstrap recusado (teste)',
        tx_start_enviado: false,
        dll_chamada_financeira: false
      });

      const r = await iniciarEstornoHomologacaoTef28({
        slot_id: 'TEF27-DEBITO',
        venda_id: 87,
        tef_transacao_id: 15,
        confirmacao_manual_operador: true
      }, {
        origemTef28Autenticada: true,
        ambienteTesteHomologacao: true,
        sincronizarHostSeguranca: true,
        driverEst: driverProibido(),
        tefVinculoOverride: tefVinculoOk()
      });

      assert.strictEqual(r.codigo, 'TEF28_EST_SEGURANCA_BLOQUEADA');
      assert.strictEqual(r.permit_consumido, false);
      assert.strictEqual(r.dll_chamada_financeira, false);
      assert.strictEqual(r.venda_cancelada, false);
      assert.match(String(r.mensagem || r.segurancaTxStart?.motivo || ''), /bootstrap recusado/i);
      const snap = tef28.inspecionarSessaoTef28();
      assert.strictEqual(
        snap.sessao.slots['TEF27-DEBITO'].fases.EST.status,
        tef28.ESTADOS_PERMIT.ISSUED
      );
    });

    await test('diagnóstico sem DLL financeira / sem TX_START', async () => {
      tefManager._sincronizarBootstrapDiagnosticoEst = origSyncDiag;
      const bridge = {
        async iniciarTransacaoDestaxa() {
          chamadasFinanceiras.txStart += 1;
          return { codigo: '00' };
        },
        async continuarTransacaoDestaxa() { return { codigo: '00' }; },
        async finalizarTransacaoDestaxa() { return { codigo: '00' }; },
        async getDiagnostics() {
          return { dllLoaded: true, exportsValid: true, exports: {}, dllPath: 'x' };
        },
        async isLoaded() { return true; }
      };
      const antes = { ...chamadasFinanceiras };
      const diag = await diagnosticarDisponibilidadeDriverEstTef28({
        bridgeDestaxaServerSide: bridge,
        tef_transacao_id: 15,
        sincronizarHostSeguranca: false,
        linhaTransacaoOverride: { id: 15, status: 'aprovado', venda_id: 87 }
      });
      assert.strictEqual(diag.dll_chamada_financeira, false);
      assert.strictEqual(diag.est_executado, false);
      assert.strictEqual(diag.contratoEstDisponivel, true);
      assert.strictEqual(diag.txStartAutorizado, true);
      assert.strictEqual(chamadasFinanceiras.txStart, antes.txStart);
      assert.strictEqual(chamadasFinanceiras.est, antes.est);
      assert.strictEqual(chamadasFinanceiras.crt, 0);
    });

    await test('diagnóstico sem tef_transacao_id não lança Assignment/transactionId obrigatório no envelope', async () => {
      const seg = await diagnosticarProntidaoSegurancaEstTef28({
        tef_transacao_id: null,
        sincronizarHost: false
      });
      assert.strictEqual(seg.autorizavel, false);
      assert.strictEqual(seg.tx_start_enviado, false);
      assert.strictEqual(seg.dll_chamada_financeira, false);
      assert.match(String(seg.motivo || ''), /tef_transacao_id obrigatório/i);
      assert.ok(!/Assignment to constant variable/i.test(String(seg.motivo || '')));
    });

    await test('status resolve TEF pelo slot quando query não traz tef_transacao_id', async () => {
      const {
        montarStatusEstornoPdvCompleto
      } = require('../../backend/services/tef/destaxa/destaxaEstPdvService');
      // Sessão já pode estar ativa por testes anteriores — só garante slot débito.
      prepararSlotDebitoPronto(ledgerTmp);
      const snap = tef28.inspecionarSessaoTef28();
      assert.ok(snap?.sessao?.slots?.['TEF27-DEBITO']?.tefTransacaoId === 15
        || Number(snap?.sessao?.slots?.['TEF27-DEBITO']?.tefTransacaoId) === 15);

      const status = await montarStatusEstornoPdvCompleto({
        venda_id: 87,
        // sem tef_transacao_id — bug do histórico
        sincronizarHostSeguranca: false
      });
      assert.strictEqual(Number(status.tef_transacao_id), 15);
      assert.notStrictEqual(
        status.driver_est?.mensagem,
        'transactionId obrigatório para nativeHostIntent'
      );
      assert.ok(!/transactionId obrigatório para nativeHostIntent/i.test(
        String(status.driver_est?.mensagem || status.driver_est?.segurancaTxStart?.motivo || '')
      ));
    });

    await test('nenhuma chamada CRT ou EST durante a suite', () => {
      assert.strictEqual(chamadasFinanceiras.crt, 0);
      assert.strictEqual(chamadasFinanceiras.est, 0);
      assert.strictEqual(chamadasFinanceiras.txStart, 0);
    });
  } finally {
    repository.listarTransacoesPendentes = origListar;
    repository.obterTransacaoPorId = origObter;
    tefManager.garantirRecuperacao = origGarantir;
    tefManager.recarregarPendencias = origRecarregar;
    tefManager._sincronizarBootstrapDiagnosticoEst = origSyncDiag;
    tefManager._configuracaoCriptografica = cryptoAntes;
    if (client && estadoHostAntes != null) client._estado = estadoHostAntes;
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
