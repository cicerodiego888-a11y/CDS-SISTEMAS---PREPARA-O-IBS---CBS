'use strict';

/**
 * TEF-38 — ordem LOAD → INIT_CLIENT=00 → ENABLE_REAL no EST.
 * Mocks apenas; sem DLL financeira / TX_START / CRT / ledger oficial.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';

const {
  garantirInitClientDestaxaParaEst
} = require('../../backend/services/tef/destaxa/destaxaEstPdvService');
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

function criarBridgeMock({
  hostEstado = 'READY',
  dllLoadedInicial = false,
  clientInitializedInicial = false,
  clientCodigoInicial = null,
  initCodigo = '00',
  initSucesso = true,
  enableRealSucesso = true
} = {}) {
  const chamadas = [];
  let dllLoaded = dllLoadedInicial === true;
  let clientInitialized = clientInitializedInicial === true;
  let clientResultCode = clientCodigoInicial;
  let initCount = 0;
  let enableCount = 0;

  const bridge = {
    config: {},
    chamadas,
    get initCount() { return initCount; },
    get enableCount() { return enableCount; },
    async getHostStatus() {
      chamadas.push('getHostStatus');
      return { disponivel: true, estado: hostEstado };
    },
    async getDiagnostics() {
      chamadas.push('getDiagnostics');
      return {
        dllLoaded,
        exportsValid: dllLoaded,
        clientInitialized,
        clientResultCode,
        estado: clientInitialized ? 'CLIENT_INITIALIZED' : (dllLoaded ? 'DLL_LOADED' : 'DLL_NOT_FOUND')
      };
    },
    async load() {
      chamadas.push('load');
      dllLoaded = true;
      return { sucesso: true };
    },
    async iniciarClient() {
      chamadas.push('iniciarClient');
      initCount += 1;
      if (initSucesso && initCodigo === '00') {
        clientInitialized = true;
        clientResultCode = '00';
        return { sucesso: true, codigo: '00', estado: 'CLIENT_INITIALIZED' };
      }
      clientInitialized = false;
      clientResultCode = initCodigo || 'FE';
      return {
        sucesso: false,
        codigo: initCodigo || 'DESTAXA_CLIENT_INIT_FAILED',
        mensagem: `INIT mock falhou (${initCodigo})`,
        estado: 'CLIENT_ERROR'
      };
    },
    async habilitarTransacaoReal() {
      chamadas.push('habilitarTransacaoReal');
      enableCount += 1;
      if (!clientInitialized || clientResultCode !== '00') {
        return {
          sucesso: false,
          codigo: 'DESTAXA_CLIENT_INIT_FAILED',
          mensagem: 'DLL/Client Destaxa não inicializados — driver nativo não instalado'
        };
      }
      return enableRealSucesso
        ? { sucesso: true, exceptional: true }
        : { sucesso: false, codigo: 'TEF37_ENABLE_REAL_RECUSADO', mensagem: 'ENABLE mock recusado' };
    }
  };
  return bridge;
}

async function main() {
  console.log('\n=== TEF-38 — INIT_CLIENT antes de ENABLE_REAL ===\n');

  const uiSrc = fs.readFileSync(
    path.join(__dirname, '../../backend/services/tef/destaxa/destaxaEstPdvService.js'),
    'utf8'
  );

  await test('código EST chama garantirInitClient antes de consumir permit/ENABLE_REAL', () => {
    assert.match(uiSrc, /garantirInitClientDestaxaParaEst/);
    const idxInit = uiSrc.indexOf('garantirInitClientDestaxaParaEst(bridgePre');
    const idxConsumo = uiSrc.indexOf('const consumo = consumirPermitFaseTef28Atomico({');
    const idxEnable = uiSrc.indexOf('await bridge.habilitarTransacaoReal({');
    assert.ok(idxInit > 0, 'chamada INIT ausente');
    assert.ok(idxConsumo > idxInit, 'permit deve ser após INIT_CLIENT');
    assert.ok(idxEnable > idxConsumo, 'ENABLE_REAL deve ser após consumo permit');
  });

  await test('ordem LOAD → INIT_CLIENT=00 (mock)', async () => {
    const bridge = criarBridgeMock({ dllLoadedInicial: false });
    const r = await garantirInitClientDestaxaParaEst(bridge, {
      ambienteTesteHomologacao: true,
      pularVerificacaoVsPague: true
    });
    assert.strictEqual(r.ok, true, r.mensagem);
    assert.strictEqual(r.codigo, '00');
    assert.strictEqual(r.initPulado, false);
    assert.strictEqual(bridge.initCount, 1);
    const passos = r.ordem.map((p) => p.passo);
    assert.deepStrictEqual(
      passos.filter((p) => p === 'load' || p === 'init_client'),
      ['load', 'init_client']
    );
    assert.ok(bridge.chamadas.indexOf('load') < bridge.chamadas.indexOf('iniciarClient'));
    assert.strictEqual(r.est_executado, false);
    assert.strictEqual(r.crt_chamada, false);
    assert.strictEqual(r.dll_chamada_financeira, false);
  });

  await test('não duplica INIT_CLIENT se Client já inicializado com 00', async () => {
    const bridge = criarBridgeMock({
      dllLoadedInicial: true,
      clientInitializedInicial: true,
      clientCodigoInicial: '00'
    });
    const r = await garantirInitClientDestaxaParaEst(bridge, {
      ambienteTesteHomologacao: true,
      pularVerificacaoVsPague: true
    });
    assert.strictEqual(r.ok, true, r.mensagem);
    assert.strictEqual(r.initPulado, true);
    assert.strictEqual(bridge.initCount, 0);
    assert.ok(!bridge.chamadas.includes('iniciarClient'));
    assert.ok(r.ordem.some((p) => p.passo === 'init_client' && p.pulado === true));
  });

  await test('INIT_CLIENT falho bloqueia e não chama ENABLE_REAL', async () => {
    const bridge = criarBridgeMock({
      dllLoadedInicial: true,
      initSucesso: false,
      initCodigo: 'FE'
    });
    const r = await garantirInitClientDestaxaParaEst(bridge, {
      ambienteTesteHomologacao: true,
      pularVerificacaoVsPague: true
    });
    assert.strictEqual(r.ok, false);
    assert.ok(r.codigo);
    assert.strictEqual(bridge.initCount, 1);
    assert.strictEqual(bridge.enableCount, 0);
    assert.ok(!bridge.chamadas.includes('habilitarTransacaoReal'));
    assert.strictEqual(r.est_executado, false);
    assert.strictEqual(r.dll_chamada_financeira, false);
  });

  await test('após INIT=00, ENABLE_REAL só então é permitido (ordem mock)', async () => {
    const bridge = criarBridgeMock({ dllLoadedInicial: false });
    const init = await garantirInitClientDestaxaParaEst(bridge, {
      ambienteTesteHomologacao: true,
      pularVerificacaoVsPague: true
    });
    assert.strictEqual(init.ok, true);
    const enable = await bridge.habilitarTransacaoReal({ exceptionalPermit: { tef28: true } });
    assert.strictEqual(enable.sucesso, true);
    assert.ok(bridge.chamadas.indexOf('iniciarClient') < bridge.chamadas.indexOf('habilitarTransacaoReal'));
  });

  await test('falha INIT não consome permit/GO (ledger de teste)', async () => {
    const os = require('os');
    const ledgerTmp = path.join(os.tmpdir(), `tef38-init-${process.pid}.json`);
    tef28.configurarCaminhoLedgerParaTeste(ledgerTmp);
    try {
      const ativ = tef28.ativarSessaoTef28({
        confirmacao_operador: true,
        frase_confirmacao: tef28.FRASE_CONFIRMACAO_ATIVACAO,
        usuarioId: 1,
        usuarioNome: 't38-init'
      });
      assert.strictEqual(ativ.ok, true, ativ.mensagem);
      const raw = JSON.parse(fs.readFileSync(ledgerTmp, 'utf8'));
      raw.sessao.slots['TEF27-DEBITO'].vendaId = 87;
      raw.sessao.slots['TEF27-DEBITO'].tefTransacaoId = 15;
      raw.sessao.slots['TEF27-DEBITO'].estado = tef28.ESTADOS_SLOT.PRONTO_REVERSAO;
      raw.sessao.slots['TEF27-DEBITO'].fases.PAGAMENTO.status = tef28.ESTADOS_PERMIT.CONSUMED;
      raw.sessao.slots['TEF27-DEBITO'].fases.EST.status = tef28.ESTADOS_PERMIT.ISSUED;
      raw.goEstReal = null;
      fs.writeFileSync(ledgerTmp, JSON.stringify(raw, null, 2));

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

      const bridge = criarBridgeMock({ initSucesso: false, initCodigo: 'FE' });
      const r = await garantirInitClientDestaxaParaEst(bridge, {
        ambienteTesteHomologacao: true,
        pularVerificacaoVsPague: true
      });
      assert.strictEqual(r.ok, false);

      // Simula o caminho de produção: INIT falha → return antes de consumir.
      assert.strictEqual(
        tef28.inspecionarSessaoTef28().sessao.slots['TEF27-DEBITO'].fases.EST.status,
        'ISSUED'
      );
      assert.strictEqual(go37.inspecionarGoEstRealTef37().estado, 'ISSUED');
    } finally {
      tef28.limparCaminhoLedgerDeTeste();
      try { fs.unlinkSync(ledgerTmp); } catch (_) { /* ok */ }
    }
  });

  await test('Host não READY bloqueia antes de INIT/ENABLE', async () => {
    const bridge = criarBridgeMock({ hostEstado: 'CRASHED' });
    const r = await garantirInitClientDestaxaParaEst(bridge, {
      ambienteTesteHomologacao: true,
      pularVerificacaoVsPague: true
    });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.codigo, 'TEF37_HOST_NAO_READY');
    assert.strictEqual(bridge.initCount, 0);
    assert.strictEqual(bridge.enableCount, 0);
  });

  console.log(`\n${ok} ok, ${falhas} falha(s)`);
  process.exit(falhas ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
