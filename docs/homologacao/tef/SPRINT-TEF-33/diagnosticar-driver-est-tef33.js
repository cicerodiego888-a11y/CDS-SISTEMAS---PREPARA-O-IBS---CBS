'use strict';

/**
 * TEF-33 — diagnóstico de disponibilidade do driver EST (sem operação financeira).
 * Usa DestaxaHostBridge + STATUS/LOAD apenas. Não chama inicia/continua/finaliza.
 */

process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '../../../..');
const OUT = path.join(__dirname, 'evidencia-driver-est-tef33.json');

async function main() {
  const DestaxaHostBridge = require(path.join(
    ROOT,
    'backend/services/tef/destaxa/DestaxaHostBridge'
  ));
  const {
    criarDriverEstFromBridge,
    diagnosticarDisponibilidadeDriverEstTef28
  } = require(path.join(
    ROOT,
    'backend/services/tef/destaxa/destaxaEstPdvService'
  ));
  const destaxaDllResolver = require(path.join(
    ROOT,
    'backend/services/tef/destaxa/destaxaDllResolver'
  ));

  let resolucaoDll = null;
  try {
    const r = destaxaDllResolver.diagnosticarResolucao
      ? destaxaDllResolver.diagnosticarResolucao({})
      : destaxaDllResolver.resolverDll({});
    resolucaoDll = {
      sucesso: r && r.sucesso === true,
      dllPath: r && r.dllPath || null,
      dllExists: r && r.dllExists === true,
      processArch: r && r.processArch || null,
      codigo: r && r.codigo || null,
      mensagem: r && r.mensagem || null,
      classeDiagnostico: r && r.classeDiagnostico || null
    };
  } catch (error) {
    resolucaoDll = { erro: error.message };
  }

  // Bootstrap de segurança só existe no processo Electron (TefManager).
  // Fora do Electron o Native Host cai em HOST_CRASHED — esperado.
  let bootstrapNota = null;
  try {
    require(path.join(ROOT, 'backend/services/tef/TefManager'));
    bootstrapNota = 'TefManager carregado (provedor de bootstrap no processo atual).';
  } catch (error) {
    bootstrapNota = `TefManager indisponível neste processo: ${error.message}`;
  }

  const { obterClienteCompartilhado } = require(path.join(
    ROOT,
    'backend/services/tef/destaxa/DestaxaNativeHostClient'
  ));
  const bridge = new DestaxaHostBridge({ client: obterClienteCompartilhado() });
  // LOAD só se necessário para STATUS refletir dllLoaded — não inicia TX.
  let loadResult = null;
  let hostStart = null;
  try {
    const client = bridge.client;
    if (client && typeof client.iniciar === 'function') {
      hostStart = await client.iniciar();
    }
    const loaded = await bridge.isLoaded();
    if (!loaded) {
      loadResult = await bridge.load();
    } else {
      loadResult = { jaCarregada: true };
    }
  } catch (error) {
    loadResult = { erro: error.message };
  }

  const diag = await diagnosticarDisponibilidadeDriverEstTef28({
    bridgeDestaxaServerSide: bridge
  });
  const driver = criarDriverEstFromBridge(bridge);

  const evidencia = {
    geradoEm: new Date().toISOString(),
    vendaPreservada: { vendaId: 87, tefTransacaoId: 15, nsu: '2906', autorizacao: '211139' },
    componenteOficial: 'DestaxaHostBridge → TEF Native Host (DestaxaNativeHost) → DLL Destaxa (resolver oficial)',
    processo: {
      electron: Boolean(process.versions.electron),
      bootstrapNota,
      hostStart
    },
    resolucaoDll,
    loadResult,
    diagnostico: diag,
    driverMontado: Boolean(driver),
    fonteDriver: driver ? driver.fonte : null,
    contratoEst: {
      inicia: Boolean(driver && typeof driver.iniciaTransacaoDestaxa === 'function'),
      continua: Boolean(driver && typeof driver.continuaTransacaoDestaxa === 'function'),
      finaliza: Boolean(driver && typeof driver.finalizaTransacaoDestaxa === 'function')
    },
    dll_chamada_financeira: false,
    est_executado: false,
    crt_chamada: false,
    permit_consumido: false,
    gatesGlobais: {
      DESTAXA_REAL_TRANSACTION_ENABLED: process.env.DESTAXA_REAL_TRANSACTION_ENABLED
    }
  };

  fs.writeFileSync(OUT, JSON.stringify(evidencia, null, 2), 'utf8');
  console.log(JSON.stringify({
    ok: diag.ok === true,
    dllLoaded: diag.dllLoaded,
    fonteDriver: evidencia.fonteDriver,
    codigo: diag.codigo,
    mensagem: diag.mensagem,
    evidencia: OUT
  }, null, 2));

  // Encerra host se o cliente permitir (sem TX em voo).
  try {
    if (typeof bridge.unload === 'function') await bridge.unload();
  } catch (_) { /* ignore */ }
  try {
    const client = bridge.client;
    if (client && typeof client.encerrar === 'function') await client.encerrar();
    else if (client && typeof client.stop === 'function') await client.stop();
  } catch (_) { /* ignore */ }

  process.exit(diag.ok === true ? 0 : 2);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
