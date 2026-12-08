'use strict';

/**
 * DESTAXA-TESTES-11 — Pós chave nova (KEY-RECOVERY-04).
 * 1) Decrypt store + fingerprint
 * 2) Claims bootstrap (sem TX)
 * 3) LOAD + INIT_CLIENT Native Host com gate OFF
 * Sem débito/crédito/PIX/estorno.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { app, safeStorage } = require('electron');

const ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const OUT = __dirname;
const DB_DIR = path.join(process.env.ProgramData || 'C:\\ProgramData', 'MercantilFiscal', 'dados');
const EXPECT_FP = 'abfd6c4be7598aa8'; // KEY-RECOVERY-04

process.env.DB_DIR = DB_DIR;
process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';
delete process.env.TEF_ENCRYPTION_KEY;

const {
  selecionarPerfilTefExistente
} = require(path.join(ROOT, 'backend', 'services', 'tef', 'tefCryptoProfileProvisioner'));
selecionarPerfilTefExistente({ app, modulo: 'erp' });

function gravar(nome, obj) {
  const alvo = path.join(OUT, nome);
  fs.writeFileSync(alvo, `${JSON.stringify(obj, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify({ arquivo: nome, ok: obj.ok !== false, code: obj.code || obj.classificacao || null }, null, 2)}\n`);
}

app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-gpu');

app.whenReady().then(async () => {
  const evidencias = {
    sprint: 'DESTAXA-TESTES-11',
    geradoEm: new Date().toISOString(),
    userDataPath: app.getPath('userData'),
    dbDir: DB_DIR,
    gateReal: process.env.DESTAXA_REAL_TRANSACTION_ENABLED,
    expectFingerprint: EXPECT_FP,
    chave: {},
    bootstrapClaims: {},
    nativeHost: {},
    initClient: {},
    ok: false
  };

  let client = null;
  try {
    if (!safeStorage.isEncryptionAvailable()) {
      throw Object.assign(new Error('safeStorage indisponível'), { code: 'SAFE_STORAGE' });
    }

    const { lerChaveTefPersistida } = require(path.join(
      ROOT, 'backend', 'services', 'tef', 'tefSigningKeyProvisioner'
    ));
    const segredo = lerChaveTefPersistida({ safeStorage, dbDir: DB_DIR });
    process.env.TEF_ENCRYPTION_KEY = segredo;
    const fp = crypto.createHash('sha256').update(Buffer.from(segredo, 'hex')).digest('hex').slice(0, 16);
    const { obterChavePublica } = require(path.join(
      ROOT, 'backend', 'services', 'tef', 'tefReconciliationEvidence'
    ));
    evidencias.chave = {
      provisionada: true,
      fingerprintSha16: fp,
      matchEsperado: fp === EXPECT_FP,
      publicKeyPrefix: String(obterChavePublica() || '').slice(0, 24)
    };
    if (!evidencias.chave.matchEsperado) {
      throw Object.assign(new Error(`Fingerprint diverge: ${fp}`), { code: 'FP_DIVERGENTE' });
    }

    const tefManager = require(path.join(ROOT, 'backend', 'services', 'tef', 'TefManager'));
    evidencias.cryptoConfig = tefManager.obterEstadoConfiguracaoCriptografica();
    const autorizacao = await tefManager._criarBootstrapSeguranca({
      hostSessionId: 'diag-testes-11-session',
      revision: 1,
      operation: null,
      transactionId: null
    });
    evidencias.bootstrapClaims = {
      ok: true,
      securityState: autorizacao?.claims?.securityState || null,
      revision: autorizacao?.claims?.revision || null,
      blockedIdentitiesCount: Array.isArray(autorizacao?.claims?.blockedIdentities)
        ? autorizacao.claims.blockedIdentities.length
        : null,
      recoveryComplete: autorizacao?.claims?.recoveryComplete === true,
      hasSignature: Boolean(autorizacao?.signature || autorizacao?.assinatura)
    };

    const DestaxaHostBridge = require(path.join(
      ROOT, 'backend', 'services', 'tef', 'destaxa', 'DestaxaHostBridge'
    ));
    const { obterAdapter } = require(path.join(ROOT, 'backend', 'services', 'tef', 'tefFactory'));
    const {
      obterClienteCompartilhado
    } = require(path.join(ROOT, 'backend', 'services', 'tef', 'destaxa', 'DestaxaNativeHostClient'));
    const { OPERACOES_HOST } = require(path.join(
      ROOT, 'backend', 'services', 'tef', 'destaxa', 'destaxaNativeHostProtocolo'
    ));

    const adapter = await obterAdapter();
    if (!(adapter.bridge instanceof DestaxaHostBridge)) {
      throw Object.assign(new Error('Bridge não Destaxa'), { code: 'BRIDGE' });
    }
    client = adapter.bridge.client;
    const compartilhado = obterClienteCompartilhado();
    if (client !== compartilhado || tefManager._nativeHostClient !== compartilhado) {
      throw Object.assign(new Error('Singleton NativeHost divergente'), { code: 'SINGLETON' });
    }

    const carga = await adapter.bridge.load();
    evidencias.load = {
      sucesso: carga?.sucesso === true,
      codigo: carga?.codigo || null,
      mensagem: carga?.mensagem || null
    };
    if (carga && carga.sucesso === false) {
      throw Object.assign(new Error(carga.mensagem || 'LOAD falhou'), {
        code: carga.codigo || 'LOAD'
      });
    }

    const estadoAposLoad = client.getEstado();
    evidencias.nativeHost.aposLoad = {
      pid: estadoAposLoad.pid || null,
      hostSessionId: estadoAposLoad.hostSessionId || null,
      estado: estadoAposLoad.estado || null,
      securityBootstrapState: estadoAposLoad.securityBootstrapState || null
    };

    const init = await adapter.bridge.iniciarClient(adapter.config);
    const codigo = String(
      init?.codigoDestaxa || init?.diagnostico?.clientResultCode || ''
    ).toUpperCase();
    const estadoAposInit = client.getEstado();
    evidencias.initClient = {
      codigoDestaxa: codigo || null,
      clientSucesso: init?.sucesso === true,
      clientInitialized: init?.diagnostico?.clientInitialized === true,
      mensagem: init?.mensagem || null
    };
    evidencias.nativeHost.aposInit = {
      pid: estadoAposInit.pid || null,
      hostSessionId: estadoAposInit.hostSessionId || null,
      estado: estadoAposInit.estado || null,
      securityBootstrapState: estadoAposInit.securityBootstrapState || null
    };

    try {
      const status = await client.enviar(OPERACOES_HOST.STATUS);
      evidencias.status = {
        error: status.error || null,
        clientInitialized: status.output?.diagnostics?.clientInitialized
          ?? status.output?.clientInitialized ?? null,
        clientResultCode: status.output?.diagnostics?.clientResultCode
          ?? status.output?.clientResultCode ?? null,
        gateReal: status.output?.gateReal ?? null,
        operacaoAtiva: status.output?.operacaoAtiva ?? null,
        dllLoaded: status.output?.diagnostics?.dllLoaded ?? status.output?.dllLoaded ?? null
      };
    } catch (error) {
      evidencias.status = { error: error.message, code: error.code || null };
    }

    const bootstrapState = String(
      evidencias.nativeHost.aposLoad.securityBootstrapState || ''
    ).toUpperCase();
    const bootstrapValidated = bootstrapState === 'SECURITY_BOOTSTRAP_VALIDATED'
      || bootstrapState === 'VALIDATED'
      || bootstrapState.endsWith('_VALIDATED');
    evidencias.ok = evidencias.chave.matchEsperado === true
      && evidencias.bootstrapClaims.ok === true
      && bootstrapValidated === true
      && String(evidencias.bootstrapClaims.securityState || '').toUpperCase().includes('VALIDATED')
      && Number(evidencias.bootstrapClaims.blockedIdentitiesCount || 0) === 0
      && codigo === '00'
      && evidencias.status.clientInitialized === true
      && String(evidencias.status.clientResultCode) === '00'
      && evidencias.status.gateReal === false
      && evidencias.status.operacaoAtiva == null;

    evidencias.classificacao = evidencias.ok
      ? 'HOST_VALIDATED_INIT_OK'
      : 'PARCIAL_OU_BLOQUEADO';
    evidencias.code = evidencias.classificacao;
  } catch (error) {
    evidencias.ok = false;
    evidencias.code = error.code || 'FALHA';
    evidencias.message = error.message;
    evidencias.stack = String(error.stack || '').split('\n').slice(0, 10);
  }

  // Encerrar Host se spawnado (sem deixar processo órfão)
  try {
    if (client && typeof client.encerrar === 'function') {
      await client.encerrar({ motivo: 'testes-11-fim' });
      evidencias.hostEncerrado = true;
    } else if (client && typeof client.shutdown === 'function') {
      await client.shutdown();
      evidencias.hostEncerrado = true;
    }
  } catch (error) {
    evidencias.hostEncerrado = false;
    evidencias.hostEncerrarErro = error.message;
  }

  try {
    const db = require(path.join(ROOT, 'backend', 'database'));
    if (typeof db.closeDatabaseAfterStartupFailure === 'function') {
      await db.closeDatabaseAfterStartupFailure({ motivo: 'testes-11-fim' });
      evidencias.dbFechado = true;
    }
  } catch (error) {
    evidencias.dbFechado = false;
    evidencias.dbFecharErro = error.message;
  }

  gravar('EVIDENCIA-BOOTSTRAP-HOST.json', evidencias);
  app.exit(evidencias.ok ? 0 : 1);
}).catch(async (error) => {
  try {
    const db = require(path.join(ROOT, 'backend', 'database'));
    if (typeof db.closeDatabaseAfterStartupFailure === 'function') {
      await db.closeDatabaseAfterStartupFailure({ motivo: 'testes-11-erro' });
    }
  } catch (_) { /* ignore */ }
  gravar('EVIDENCIA-BOOTSTRAP-HOST.json', { ok: false, message: error.message });
  app.exit(1);
});
