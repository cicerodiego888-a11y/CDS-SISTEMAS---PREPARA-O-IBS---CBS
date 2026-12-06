'use strict';

/**
 * TEF-33 — resolução do driver EST via DestaxaHostBridge (sem TX financeira).
 */

const assert = require('assert');
const path = require('path');

const {
  criarDriverEstFromBridge,
  diagnosticarDisponibilidadeDriverEstTef28,
  resolverDriverEstTef28ServerSide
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

function criarBridgeHostFake({ dllLoaded = true } = {}) {
  const chamadasFinanceiras = [];
  return {
    _chamadasFinanceiras: chamadasFinanceiras,
    async isLoaded() {
      return dllLoaded === true;
    },
    async load() {
      return { ok: true };
    },
    async getDiagnostics() {
      return {
        dllLoaded: dllLoaded === true,
        exportsValid: dllLoaded === true,
        exports: dllLoaded
          ? {
            iniciaTransacaoDestaxa: true,
            continuaTransacaoDestaxa: true,
            finalizaTransacaoDestaxa: true
          }
          : {},
        clientInitialized: false
      };
    },
    async iniciarTransacaoDestaxa(operacao, campos) {
      chamadasFinanceiras.push({ op: 'inicia', operacao, campos });
      return { codigo: '00', saida: 'ok=1', codigoDestaxa: '00' };
    },
    async continuarTransacaoDestaxa(resposta) {
      chamadasFinanceiras.push({ op: 'continua', resposta });
      return { codigo: '00', saida: '' };
    },
    async finalizarTransacaoDestaxa(confirmacao) {
      chamadasFinanceiras.push({ op: 'finaliza', confirmacao });
      return { codigo: '00', saida: '' };
    }
  };
}

async function main() {
  console.log('\n=== TEF-33 — Driver EST via HostBridge ===\n');

  await test('criarDriverEstFromBridge monta contrato EST a partir do HostBridge', () => {
    const bridge = criarBridgeHostFake({ dllLoaded: true });
    const driver = criarDriverEstFromBridge(bridge);
    assert.ok(driver);
    assert.strictEqual(driver.fonte, 'native_host_bridge');
    assert.strictEqual(typeof driver.iniciaTransacaoDestaxa, 'function');
    assert.strictEqual(typeof driver.continuaTransacaoDestaxa, 'function');
    assert.strictEqual(typeof driver.finalizaTransacaoDestaxa, 'function');
  });

  await test('diagnóstico com bridge mock: dllLoaded + contrato; sem TX financeira', async () => {
    const bridge = criarBridgeHostFake({ dllLoaded: true });
    const diag = await diagnosticarDisponibilidadeDriverEstTef28({
      bridgeDestaxaServerSide: bridge,
      tef_transacao_id: 15,
      sincronizarHostSeguranca: false,
      linhaTransacaoOverride: { id: 15, status: 'aprovado', venda_id: 87 }
    });
    assert.strictEqual(diag.bridgeDisponivel, true);
    assert.strictEqual(diag.dllLoaded, true);
    assert.strictEqual(diag.driverResolvido, true);
    assert.strictEqual(diag.fonteDriver, 'native_host_bridge');
    assert.strictEqual(diag.contratoEst.inicia, true);
    assert.strictEqual(diag.contratoEst.continua, true);
    assert.strictEqual(diag.contratoEst.finaliza, true);
    assert.strictEqual(diag.contratoEstDisponivel, true);
    assert.strictEqual(diag.dll_chamada_financeira, false);
    assert.strictEqual(diag.est_executado, false);
    assert.strictEqual(diag.crt_chamada, false);
    assert.deepStrictEqual(bridge._chamadasFinanceiras, []);
  });

  await test('diagnóstico com dllLoaded=false: SEM_DRIVER e sem TX', async () => {
    const bridge = criarBridgeHostFake({ dllLoaded: false });
    const diag = await diagnosticarDisponibilidadeDriverEstTef28({
      bridgeDestaxaServerSide: bridge
    });
    assert.strictEqual(diag.ok, false);
    assert.strictEqual(diag.driverResolvido, true);
    assert.strictEqual(diag.dllLoaded, false);
    assert.strictEqual(diag.codigo, 'TEF28_EST_AMBIENTE_SEM_DRIVER');
    assert.strictEqual(diag.dll_chamada_financeira, false);
    assert.deepStrictEqual(bridge._chamadasFinanceiras, []);
  });

  await test('resolver server-side com HostBridge mock + dllLoaded consome só contrato', async () => {
    const bridge = criarBridgeHostFake({ dllLoaded: true });
    const res = await resolverDriverEstTef28ServerSide({
      bridgeDestaxaServerSide: bridge
    });
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.fonte, 'native_host_bridge');
    assert.ok(res.driver);
    assert.deepStrictEqual(bridge._chamadasFinanceiras, []);
  });

  await test('resolver sem dllLoaded não devolve driver (permit não seria consumido)', async () => {
    const bridge = criarBridgeHostFake({ dllLoaded: false });
    // isLoaded false e load não altera — simula host sem DLL
    bridge.load = async () => ({ ok: false });
    const res = await resolverDriverEstTef28ServerSide({
      bridgeDestaxaServerSide: bridge
    });
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.codigo, 'TEF28_EST_AMBIENTE_SEM_DRIVER');
    assert.strictEqual(res.driver, null);
  });

  await test('código não aceita driver/caminho DLL do cliente no serviço', () => {
    const src = require('fs').readFileSync(
      path.join(__dirname, '../../backend/services/tef/destaxa/destaxaEstPdvService.js'),
      'utf8'
    );
    assert.match(src, /criarDriverEstFromBridge/);
    assert.match(src, /native_host_bridge/);
    assert.match(src, /diagnosticarDisponibilidadeDriverEstTef28/);
    assert.doesNotMatch(src, /body\.driverEst|req\.body\.dllPath|body\.caminhoDll/);
  });

  console.log(`\n${ok} ok, ${falhas} falha(s)`);
  process.exit(falhas ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
