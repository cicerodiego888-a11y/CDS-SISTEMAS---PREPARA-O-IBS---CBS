'use strict';

/**
 * TEF-38 — verificação final de erros do fluxo EST (mocks only).
 * Cenários 1–15. Sem DLL financeira, TX_START, CRT, EST real, Destaxa ou ledger oficial.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';

const sdkDetectorMod = require('../../backend/services/tef/sdkDetector');
const {
  garantirInitClientDestaxaParaEst
} = require('../../backend/services/tef/destaxa/destaxaEstPdvService');
const tef28 = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
const go37 = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef37GoEst');
const ui = require('../../frontend/pdv/js/pdvTefEstornoUi.js');

let ok = 0;
let falhas = 0;
const resultados = [];

function test(nome, fn) {
  return Promise.resolve()
    .then(() => fn())
    .then(() => {
      ok += 1;
      resultados.push({ nome, ok: true });
      console.log(`  OK  ${nome}`);
    })
    .catch((err) => {
      falhas += 1;
      resultados.push({ nome, ok: false, erro: String(err && err.message ? err.message : err) });
      console.error(`  FAIL  ${nome}`);
      console.error(`        ${err && err.stack ? err.stack : err}`);
    });
}

function criarBridgeMock({
  hostDisponivel = true,
  hostEstado = 'READY',
  dllLoadedInicial = false,
  loadSucesso = true,
  loadCodigo = null,
  clientInitializedInicial = false,
  clientCodigoInicial = null,
  initCodigo = '00',
  initSucesso = true,
  exportsValid = true
} = {}) {
  const chamadas = [];
  let dllLoaded = dllLoadedInicial === true;
  let clientInitialized = clientInitializedInicial === true;
  let clientResultCode = clientCodigoInicial;
  let initCount = 0;

  return {
    config: {},
    chamadas,
    get initCount() { return initCount; },
    async getHostStatus() {
      chamadas.push('getHostStatus');
      if (!hostDisponivel) return { disponivel: false, estado: null };
      return { disponivel: true, estado: hostEstado };
    },
    async getDiagnostics() {
      chamadas.push('getDiagnostics');
      return {
        dllLoaded,
        exportsValid: dllLoaded ? exportsValid : false,
        clientInitialized,
        clientResultCode,
        arquiteturaOk: exportsValid,
        estado: clientInitialized
          ? 'CLIENT_INITIALIZED'
          : (dllLoaded ? 'DLL_LOADED' : 'DLL_NOT_FOUND')
      };
    },
    async load() {
      chamadas.push('load');
      if (!loadSucesso) {
        return {
          sucesso: false,
          codigo: loadCodigo || 'DESTAXA_DLL_LOAD_FAILED',
          mensagem: 'LOAD mock falhou'
        };
      }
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
    }
  };
}

function prepararProntoReversao(ledgerPath, extras = {}) {
  const raw = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
  const slot = raw.sessao.slots['TEF27-DEBITO'];
  slot.vendaId = 87;
  slot.tefTransacaoId = 15;
  slot.estado = extras.slotEstado || tef28.ESTADOS_SLOT.PRONTO_REVERSAO;
  slot.fases.PAGAMENTO.status = tef28.ESTADOS_PERMIT.CONSUMED;
  slot.fases.PAGAMENTO.resultado = 'CONFIRMADO';
  slot.fases.EST.status = extras.estPermit || tef28.ESTADOS_PERMIT.ISSUED;
  slot.fases.EST.consumidoEm = extras.estConsumidoEm || null;
  slot.fases.EST.resultado = extras.estResultado || null;
  slot.fases.EST.resultadoMensagem = extras.estResultadoMensagem || null;
  raw.goEstReal = extras.goEstReal === undefined ? null : extras.goEstReal;
  fs.writeFileSync(ledgerPath, JSON.stringify(raw, null, 2));
}

function emitirGo() {
  return go37.emitirGoEstRealTef37({
    confirmacao_manual_operador: true,
    confirmacao_go: go37.FRASE_GO_EST_REAL,
    slot_id: 'TEF27-DEBITO',
    venda_id: 87,
    tef_transacao_id: 15,
    nsu: '2906',
    autorizacao: '211139'
  });
}

async function main() {
  console.log('\n=== TEF-38 — verificação final EST (cenários 1–15) ===\n');

  const estSrc = fs.readFileSync(
    path.join(__dirname, '../../backend/services/tef/destaxa/destaxaEstPdvService.js'),
    'utf8'
  );
  const uiSrc = fs.readFileSync(
    path.join(__dirname, '../../frontend/pdv/js/pdvTefEstornoUi.js'),
    'utf8'
  );
  const rotaSrc = fs.readFileSync(
    path.join(__dirname, '../../backend/rotas/tef.js'),
    'utf8'
  );

  const ledgerTmp = path.join(os.tmpdir(), `tef38-verif-${process.pid}.json`);
  tef28.configurarCaminhoLedgerParaTeste(ledgerTmp);

  try {
    // --- Causa raiz SdkDetector ---
    await test('SdkDetector: export é singleton (não classe) — new falha', () => {
      assert.strictEqual(typeof sdkDetectorMod, 'object');
      assert.strictEqual(typeof sdkDetectorMod.detectarVsPagueClient, 'function');
      assert.throws(() => {
        // eslint-disable-next-line no-new
        new sdkDetectorMod();
      }, /is not a constructor|not a constructor/i);
      assert.match(estSrc, /nunca usar `new`/);
      assert.doesNotMatch(estSrc, /new\s+SdkDetector\s*\(/);
      assert.doesNotMatch(estSrc, /new\s+SDKDetector\s*\(/);
      assert.match(estSrc, /ctx\.sdkDetector\s*\|\|\s*require\('\.\.\/sdkDetector'\)/);
    });

    await test('1. Native Host indisponível / não READY', async () => {
      const b1 = criarBridgeMock({ hostDisponivel: false });
      const r1 = await garantirInitClientDestaxaParaEst(b1, {
        ambienteTesteHomologacao: true,
        pularVerificacaoVsPague: true
      });
      assert.strictEqual(r1.ok, false);
      assert.strictEqual(r1.codigo, 'TEF37_HOST_INDISPONIVEL');
      assert.strictEqual(b1.initCount, 0);

      const b2 = criarBridgeMock({ hostEstado: 'CRASHED' });
      const r2 = await garantirInitClientDestaxaParaEst(b2, {
        ambienteTesteHomologacao: true,
        pularVerificacaoVsPague: true
      });
      assert.strictEqual(r2.ok, false);
      assert.strictEqual(r2.codigo, 'TEF37_HOST_NAO_READY');
      assert.strictEqual(b2.initCount, 0);
      assert.strictEqual(r2.est_executado, false);
      assert.strictEqual(r2.dll_chamada_financeira, false);
    });

    await test('2. DLL ausente / inválida / arquitetura incompatível', async () => {
      const bridge = criarBridgeMock({
        dllLoadedInicial: false,
        loadSucesso: true,
        exportsValid: false
      });
      // Após load, dllLoaded=true mas se getDiagnostics reportar dllLoaded false:
      const bridgeAusente = {
        ...criarBridgeMock({ dllLoadedInicial: false }),
        async load() {
          this.chamadas.push('load');
          return { sucesso: true };
        },
        async getDiagnostics() {
          this.chamadas.push('getDiagnostics');
          return {
            dllLoaded: false,
            exportsValid: false,
            arquiteturaOk: false,
            clientInitialized: false,
            estado: 'DLL_NOT_FOUND'
          };
        }
      };
      bridgeAusente.chamadas = [];
      bridgeAusente.initCount = 0;
      bridgeAusente.config = {};
      Object.defineProperty(bridgeAusente, 'initCount', { get() { return 0; } });

      const r = await garantirInitClientDestaxaParaEst(bridgeAusente, {
        ambienteTesteHomologacao: true,
        pularVerificacaoVsPague: true
      });
      assert.strictEqual(r.ok, false);
      assert.ok(
        r.codigo === 'TEF28_EST_AMBIENTE_SEM_DRIVER'
        || String(r.codigo || '').includes('DLL')
        || String(r.mensagem || '').toLowerCase().includes('dll')
      );
      assert.strictEqual(r.est_executado, false);
      void bridge;
    });

    await test('3. LOAD falha', async () => {
      const bridge = criarBridgeMock({
        dllLoadedInicial: false,
        loadSucesso: false,
        loadCodigo: 'DESTAXA_DLL_LOAD_FAILED'
      });
      const r = await garantirInitClientDestaxaParaEst(bridge, {
        ambienteTesteHomologacao: true,
        pularVerificacaoVsPague: true
      });
      assert.strictEqual(r.ok, false);
      assert.ok(bridge.chamadas.includes('load'));
      assert.ok(!bridge.chamadas.includes('iniciarClient'));
      assert.strictEqual(r.est_executado, false);
    });

    await test('4. INIT_CLIENT retorna diferente de 00', async () => {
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
      assert.strictEqual(bridge.initCount, 1);
      assert.ok(r.ordem.some((p) => p.passo === 'init_client' && p.ok === false));
    });

    await test('5. Client já inicializado em 00 — não repetir INIT', async () => {
      const bridge = criarBridgeMock({
        dllLoadedInicial: true,
        clientInitializedInicial: true,
        clientCodigoInicial: '00'
      });
      const r = await garantirInitClientDestaxaParaEst(bridge, {
        ambienteTesteHomologacao: true,
        pularVerificacaoVsPague: true
      });
      assert.strictEqual(r.ok, true);
      assert.strictEqual(r.initPulado, true);
      assert.strictEqual(bridge.initCount, 0);
    });

    await test('6. V$PagueClient ausente', async () => {
      const bridge = criarBridgeMock({ dllLoadedInicial: true });
      const r = await garantirInitClientDestaxaParaEst(bridge, {
        ambienteTesteHomologacao: false,
        pularVerificacaoVsPague: false,
        sdkDetector: {
          detectarVsPagueClient: () => ({ detectado: false, executando: false })
        }
      });
      assert.strictEqual(r.ok, false);
      assert.ok(
        r.codigo === 'DESTAXA_VSPAGUE_INDISPONIVEL'
        || String(r.mensagem || '').includes('V$Pague')
        || String(r.mensagem || '').includes('VsPague')
        || String(r.mensagem || '').includes('V$PagueClient')
      );
      assert.strictEqual(bridge.initCount, 0);
      assert.strictEqual(r.est_executado, false);
    });

    await test('7. GO AUSENTE / ISSUED / CONSUMED / expirado(permit) / bloqueado(permit)', () => {
      const ativ = tef28.ativarSessaoTef28({
        confirmacao_operador: true,
        frase_confirmacao: tef28.FRASE_CONFIRMACAO_ATIVACAO,
        usuarioId: 1,
        usuarioNome: 't38-verif'
      });
      assert.strictEqual(ativ.ok, true, ativ.mensagem);

      prepararProntoReversao(ledgerTmp);
      assert.strictEqual(go37.inspecionarGoEstRealTef37().estado, 'AUSENTE');

      const emit = emitirGo();
      assert.strictEqual(emit.ok, true, emit.mensagem);
      assert.strictEqual(go37.inspecionarGoEstRealTef37().estado, 'ISSUED');

      const cons = go37.consumirGoEstRealTef37({ goId: emit.goId });
      assert.strictEqual(cons.ok, true);
      assert.strictEqual(go37.inspecionarGoEstRealTef37().estado, 'CONSUMED');

      // Permit EST EXPIRADO
      prepararProntoReversao(ledgerTmp, { estPermit: tef28.ESTADOS_PERMIT.EXPIRADO });
      const consumoExp = tef28.consumirPermitFaseTef28Atomico({
        slot_id: 'TEF27-DEBITO',
        fase: tef28.FASES.EST,
        modalidade: 'cartao_debito',
        valor_centavos: 100,
        venda_id: 87,
        tef_transacao_id: 15,
        confirmacao_manual_operador: true
      });
      assert.strictEqual(consumoExp.ok, false);
      assert.ok(
        consumoExp.codigo === 'TEF28_PERMIT_BLOQUEADO'
        || String(consumoExp.codigo || '').includes('PERMIT')
        || String(consumoExp.mensagem || '').toLowerCase().includes('expir')
      );

      // Permit EST BLOQUEADO
      prepararProntoReversao(ledgerTmp, { estPermit: tef28.ESTADOS_PERMIT.BLOQUEADO });
      const consumoBlk = tef28.consumirPermitFaseTef28Atomico({
        slot_id: 'TEF27-DEBITO',
        fase: tef28.FASES.EST,
        modalidade: 'cartao_debito',
        valor_centavos: 100,
        venda_id: 87,
        tef_transacao_id: 15,
        confirmacao_manual_operador: true
      });
      assert.strictEqual(consumoBlk.ok, false);
      assert.strictEqual(consumoBlk.codigo, 'TEF28_PERMIT_BLOQUEADO');

      // GO BLOQUEADO (estado no ledger)
      prepararProntoReversao(ledgerTmp, {
        goEstReal: {
          goId: 'go37_bloqueado_mock',
          status: go37.ESTADOS_GO.BLOQUEADO,
          fingerprint: 'mock',
          dll_chamada_financeira: false,
          est_executado: false,
          crt_chamada: false
        }
      });
      assert.strictEqual(go37.inspecionarGoEstRealTef37().estado, 'BLOQUEADO');
      const aval = go37.avaliarGoEstRealTef37({
        slotId: 'TEF27-DEBITO',
        vendaId: 87,
        tefTransacaoId: 15,
        nsu: '2906',
        autorizacao: '211139',
        confirmacao_manual_operador: true
      });
      assert.strictEqual(aval.autorizado, false);
    });

    await test('8. Permit EST ISSUED / CONSUMED / expirado', () => {
      prepararProntoReversao(ledgerTmp, { estPermit: tef28.ESTADOS_PERMIT.ISSUED });
      const c1 = tef28.consumirPermitFaseTef28Atomico({
        slot_id: 'TEF27-DEBITO',
        fase: tef28.FASES.EST,
        modalidade: 'cartao_debito',
        valor_centavos: 100,
        venda_id: 87,
        tef_transacao_id: 15,
        confirmacao_manual_operador: true
      });
      assert.strictEqual(c1.ok, true, c1.mensagem);
      assert.strictEqual(
        tef28.inspecionarSessaoTef28().sessao.slots['TEF27-DEBITO'].fases.EST.status,
        'CONSUMED'
      );

      const c2 = tef28.consumirPermitFaseTef28Atomico({
        slot_id: 'TEF27-DEBITO',
        fase: tef28.FASES.EST,
        modalidade: 'cartao_debito',
        valor_centavos: 100,
        venda_id: 87,
        tef_transacao_id: 15,
        confirmacao_manual_operador: true
      });
      assert.strictEqual(c2.ok, false);

      prepararProntoReversao(ledgerTmp, { estPermit: tef28.ESTADOS_PERMIT.EXPIRADO });
      const c3 = tef28.consumirPermitFaseTef28Atomico({
        slot_id: 'TEF27-DEBITO',
        fase: tef28.FASES.EST,
        modalidade: 'cartao_debito',
        valor_centavos: 100,
        venda_id: 87,
        tef_transacao_id: 15,
        confirmacao_manual_operador: true
      });
      assert.strictEqual(c3.ok, false);
    });

    await test('9. Falha antes de TX_START — rollback e preservação GO/permit', () => {
      prepararProntoReversao(ledgerTmp);
      const emit = emitirGo();
      assert.strictEqual(emit.ok, true);

      const consumo = tef28.consumirPermitFaseTef28Atomico({
        slot_id: 'TEF27-DEBITO',
        fase: tef28.FASES.EST,
        modalidade: 'cartao_debito',
        valor_centavos: 100,
        venda_id: 87,
        tef_transacao_id: 15,
        confirmacao_manual_operador: true
      });
      assert.strictEqual(consumo.ok, true);
      const goCons = go37.consumirGoEstRealTef37({ goId: emit.goId });
      assert.strictEqual(goCons.ok, true);

      const rbP = tef28.restaurarPermitEstPreTxAtomico({
        slot_id: 'TEF27-DEBITO',
        motivo: 'mock_pre_tx'
      });
      const rbG = go37.restaurarGoEstRealPreTxTef37({
        goId: emit.goId,
        motivo: 'mock_pre_tx'
      });
      assert.strictEqual(rbP.ok, true, rbP.mensagem);
      assert.strictEqual(rbG.ok, true, rbG.mensagem);
      assert.strictEqual(go37.inspecionarGoEstRealTef37().estado, 'ISSUED');
      assert.strictEqual(
        tef28.inspecionarSessaoTef28().sessao.slots['TEF27-DEBITO'].fases.EST.status,
        'ISSUED'
      );
      assert.strictEqual(
        tef28.inspecionarSessaoTef28().sessao.slots['TEF27-DEBITO'].estado,
        'PRONTO_REVERSAO'
      );
    });

    await test('10. Falha depois de TX_START / resultado desconhecido — bloqueia retry', () => {
      prepararProntoReversao(ledgerTmp);
      const consumo = tef28.consumirPermitFaseTef28Atomico({
        slot_id: 'TEF27-DEBITO',
        fase: tef28.FASES.EST,
        modalidade: 'cartao_debito',
        valor_centavos: 100,
        venda_id: 87,
        tef_transacao_id: 15,
        confirmacao_manual_operador: true
      });
      assert.strictEqual(consumo.ok, true);
      const reg = tef28.registrarResultadoFaseTef28({
        slot_id: 'TEF27-DEBITO',
        fase: tef28.FASES.EST,
        resultado: 'DESCONHECIDO',
        mensagem: 'resultado desconhecido pós TX_START mock'
      });
      assert.strictEqual(reg.ok, true);
      const slot = tef28.inspecionarSessaoTef28().sessao.slots['TEF27-DEBITO'];
      assert.ok(
        slot.estado === tef28.ESTADOS_SLOT.BLOQUEADO_RECONCILIACAO
        || slot.fases.EST.resultado === 'DESCONHECIDO'
      );
      const retry = tef28.consumirPermitFaseTef28Atomico({
        slot_id: 'TEF27-DEBITO',
        fase: tef28.FASES.EST,
        modalidade: 'cartao_debito',
        valor_centavos: 100,
        venda_id: 87,
        tef_transacao_id: 15,
        confirmacao_manual_operador: true
      });
      assert.strictEqual(retry.ok, false);
      assert.match(estSrc, /reconciliacao_obrigatoria:\s*resultadoAudit === 'DESCONHECIDO'/);
    });

    await test('11. HTTP 400/500 — UI exibe código e mensagem reais', () => {
      assert.match(rotaSrc, /res\.status\(400\)\.json\(\{[\s\S]*?\.\.\.out/);
      assert.match(rotaSrc, /res\.status\(500\)\.json\(\{[\s\S]*?error:\s*error\.message/);
      assert.match(uiSrc, /data\?\.mensagem \|\| data\?\.codigo \|\| `Falha HTTP \$\{response\.status\}`/);
      assert.match(uiSrc, /escapeHtml\(data\.codigo \|\| response\.status\)/);
      assert.match(uiSrc, /escapeHtml\(data\.mensagem \|\| ''\)/);
      assert.doesNotMatch(
        uiSrc.slice(uiSrc.indexOf('btnIniciarEstPdv'), uiSrc.indexOf('modalEl.addEventListener')),
        /sucesso:\s*true[\s\S]{0,40}falso|estado falso/i
      );
    });

    await test('12. Reinício Electron — ledger/estados consistentes', () => {
      prepararProntoReversao(ledgerTmp);
      const emit = emitirGo();
      assert.strictEqual(emit.ok, true);
      const conteudo = fs.readFileSync(ledgerTmp, 'utf8');
      tef28.limparCaminhoLedgerDeTeste();
      const ledger2 = path.join(os.tmpdir(), `tef38-verif-reopen-${process.pid}.json`);
      fs.writeFileSync(ledger2, conteudo);
      tef28.configurarCaminhoLedgerParaTeste(ledger2);

      const u = tef28.projetarEstadoUnicoEstHomologacao({
        venda_id: 87,
        tef_transacao_id: 15,
        slot_id: 'TEF27-DEBITO'
      });
      assert.strictEqual(u.goEstado, 'ISSUED');
      assert.strictEqual(u.estPermit, 'ISSUED');
      assert.strictEqual(u.slotEstado, 'PRONTO_REVERSAO');
      assert.strictEqual(u.vendaId, 87);
      assert.strictEqual(u.tefTransacaoId, 15);

      fs.unlinkSync(ledger2);
      tef28.configurarCaminhoLedgerParaTeste(ledgerTmp);
    });

    await test('13. Clique duplo / concorrência — UI impede emissão/início duplicado', () => {
      assert.match(uiSrc, /btnConfirmarGo\.dataset\.emAndamento === '1'/);
      assert.match(uiSrc, /btnIniciar\.dataset\.emAndamento === '1'/);
      assert.match(uiSrc, /dataset\.emAndamento = '1'/);
      // Server: GO já ISSUED bloqueia reemissão
      prepararProntoReversao(ledgerTmp);
      const e1 = emitirGo();
      assert.strictEqual(e1.ok, true);
      const e2 = emitirGo();
      assert.strictEqual(e2.ok, false);
      assert.strictEqual(e2.codigo, 'TEF37_GO_JA_ISSUED');
      assert.strictEqual(e2.estado, 'ISSUED');
    });

    await test('14. GO ISSUED — UI oculta/desabilita emissão e mostra GO existente', () => {
      assert.match(uiSrc, /alertaGoJaIssued|GO já está <code>ISSUED<\/code>/);
      assert.match(uiSrc, /GO \$\{escapeHtml\(extrairEstadoGo\(goInfo\)\)\} — emissão bloqueada/);
      assert.match(uiSrc, /estadoAtual === 'ISSUED' \|\| estadoAtual === 'CONSUMED'/);
      assert.match(uiSrc, /Não emita novamente/);
      assert.strictEqual(ui.extrairEstadoGo({ estado: 'ISSUED', go: { goId: 'x' } }), 'ISSUED');
      assert.strictEqual(
        ui.extrairEstadoGo({ codigo: 'TEF37_GO_JA_ISSUED', go: { status: 'ISSUED', goId: 'g1' } }),
        'ISSUED'
      );
    });

    await test('15. EST concluído — bloquear nova reversão', () => {
      assert.match(uiSrc, /EST concluído/);
      assert.match(uiSrc, /slot_tef27_debito\?\.estado[\s\S]{0,80}CONCLUIDO/);
      prepararProntoReversao(ledgerTmp, {
        slotEstado: tef28.ESTADOS_SLOT.CONCLUIDO,
        estPermit: tef28.ESTADOS_PERMIT.CONSUMED,
        estResultado: 'CONFIRMADO'
      });
      const retry = tef28.consumirPermitFaseTef28Atomico({
        slot_id: 'TEF27-DEBITO',
        fase: tef28.FASES.EST,
        modalidade: 'cartao_debito',
        valor_centavos: 100,
        venda_id: 87,
        tef_transacao_id: 15,
        confirmacao_manual_operador: true
      });
      assert.strictEqual(retry.ok, false);
    });

    await test('Ordem LOAD → INIT_CLIENT=00 → ENABLE_REAL (sem TX_START; SECURITY_BOOTSTRAP ≠ TX)', async () => {
      const bridge = criarBridgeMock({ dllLoadedInicial: false });
      const r = await garantirInitClientDestaxaParaEst(bridge, {
        ambienteTesteHomologacao: true,
        pularVerificacaoVsPague: true
      });
      assert.strictEqual(r.ok, true);
      assert.ok(bridge.chamadas.indexOf('load') < bridge.chamadas.indexOf('iniciarClient'));
      assert.ok(!bridge.chamadas.includes('habilitarTransacaoReal'));
      assert.strictEqual(r.dll_chamada_financeira, false);
      assert.strictEqual(r.est_executado, false);
      assert.match(estSrc, /SECURITY_BOOTSTRAP|segurancaTxStart|txStartAutorizado/);
      assert.match(estSrc, /não é evidência|sem EST executado|TX_START EST autorizado[\s\S]{0,80}não executado/i);
      // ENABLE_REAL só após INIT no fluxo EST
      const idxInit = estSrc.indexOf('garantirInitClientDestaxaParaEst(bridgePre');
      const idxEnable = estSrc.indexOf('await bridge.habilitarTransacaoReal({');
      assert.ok(idxInit > 0 && idxEnable > idxInit);
    });
  } finally {
    tef28.limparCaminhoLedgerDeTeste();
    try { fs.unlinkSync(ledgerTmp); } catch (_) { /* ok */ }
  }

  console.log('\n--- Resumo cenários ---');
  for (const r of resultados) {
    console.log(`${r.ok ? 'OK' : 'FAIL'} | ${r.nome}${r.erro ? ' | ' + r.erro : ''}`);
  }
  console.log(`\n${ok} ok, ${falhas} falha(s)`);
  process.exit(falhas ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
