'use strict';

/**
 * DESTAXA-TESTES-10 — diagnóstico Electron: chave safeStorage + decrypt + claims bootstrap.
 * Sem TX financeira. Sem alterar banco. Sem commit.
 */

const fs = require('fs');
const path = require('path');
const { app, safeStorage } = require('electron');

const ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const OUT = __dirname;
const DB_DIR = path.join(process.env.ProgramData || 'C:\\ProgramData', 'MercantilFiscal', 'dados');
const KEY_PATH = path.join(DB_DIR, '.tef-signing-key.v1');

process.env.DB_DIR = DB_DIR;
delete process.env.TEF_ENCRYPTION_KEY;

// Perfil oficial ERP: appName + userData (OSCrypt/safeStorage amarrados ao Local State).
const {
  selecionarPerfilTefExistente
} = require(path.join(ROOT, 'backend', 'services', 'tef', 'tefCryptoProfileProvisioner'));
const perfil = selecionarPerfilTefExistente({ app, modulo: 'erp' });

function escrever(obj) {
  const alvo = path.join(OUT, 'EVIDENCIA-BOOTSTRAP-DIAG.json');
  fs.writeFileSync(alvo, JSON.stringify(obj, null, 2));
  process.stdout.write(`${JSON.stringify(obj, null, 2)}\n`);
}

app.whenReady().then(async () => {
  const evidencias = {
    sprint: 'DESTAXA-TESTES-10',
    geradoEm: new Date().toISOString(),
    perfil,
    appName: app.getName(),
    userDataPath: app.getPath('userData'),
    safeStorageAvailable: false,
    roundtripSafeStorage: null,
    chave: {},
    decryptPayloads: {},
    bootstrapClaims: {},
    hostLive: null
  };

  try {
    evidencias.safeStorageAvailable = safeStorage.isEncryptionAvailable();
    if (!evidencias.safeStorageAvailable) {
      throw Object.assign(new Error('safeStorage indisponível'), { code: 'TEF_SAFE_STORAGE' });
    }

    try {
      const probe = `probe-${Date.now()}`;
      const enc = safeStorage.encryptString(probe);
      const dec = safeStorage.decryptString(enc);
      evidencias.roundtripSafeStorage = {
        ok: dec === probe,
        ciphertextBytes: Buffer.isBuffer(enc) ? enc.length : null
      };
    } catch (error) {
      evidencias.roundtripSafeStorage = {
        ok: false,
        message: error.message
      };
    }

    const { lerChaveTefPersistida } = require(path.join(
      ROOT, 'backend', 'services', 'tef', 'tefSigningKeyProvisioner'
    ));
    let segredo;
    try {
      segredo = lerChaveTefPersistida({ safeStorage, dbDir: DB_DIR });
    } catch (error) {
      evidencias.chave = {
        provisionada: false,
        code: error.code || null,
        message: error.message,
        causeName: error.cause?.name || null,
        causeMessage: error.cause?.message || null
      };
      throw error;
    }
    process.env.TEF_ENCRYPTION_KEY = segredo;
    evidencias.chave = {
      provisionada: true,
      formatoOk: /^[a-f0-9]{64}$/i.test(segredo),
      storeExists: fs.existsSync(KEY_PATH),
      fingerprintSha256Prefix: require('crypto')
        .createHash('sha256')
        .update(Buffer.from(segredo, 'hex'))
        .digest('hex')
        .slice(0, 16)
    };

    const { obterChavePublica } = require(path.join(
      ROOT, 'backend', 'services', 'tef', 'tefReconciliationEvidence'
    ));
    evidencias.chave.publicKeyPrefix = String(obterChavePublica() || '').slice(0, 24);

    const cryptoService = require(path.join(ROOT, 'backend', 'services', 'crypto', 'cryptoService'));
    const { DatabaseSync } = require('node:sqlite');
    const db = new DatabaseSync(path.join(DB_DIR, 'mercadao.db'), { readOnly: true });
    const rows = db.prepare(`
      SELECT id, status, payload_retorno
      FROM tef_transacoes
      WHERE payload_retorno IS NOT NULL
      ORDER BY id
    `).all();
    const decrypt = [];
    for (const row of rows) {
      try {
        const payload = cryptoService.descriptografarObjeto(row.payload_retorno);
        decrypt.push({
          id: row.id,
          status: row.status,
          ok: true,
          keys: payload && typeof payload === 'object' ? Object.keys(payload).slice(0, 12) : [],
          financialState: payload?.financialState || payload?.resultadoTardio?.financialState || null,
          hasReconciliacao: Boolean(payload?.reconciliacao)
        });
      } catch (error) {
        decrypt.push({
          id: row.id,
          status: row.status,
          ok: false,
          code: error.code || null,
          message: error.message
        });
      }
    }
    db.close();
    evidencias.decryptPayloads = {
      total: decrypt.length,
      ok: decrypt.filter((d) => d.ok).length,
      falhas: decrypt.filter((d) => !d.ok),
      amostra: decrypt
    };

    // Claims bootstrap via TefManager oficial (sem spawn Host ainda).
    const tefManager = require(path.join(ROOT, 'backend', 'services', 'tef', 'TefManager'));
    evidencias.cryptoConfig = tefManager.obterEstadoConfiguracaoCriptografica();
    const t0 = Date.now();
    try {
      const autorizacao = await tefManager._criarBootstrapSeguranca({
        hostSessionId: 'diag-testes-10-session',
        revision: 1,
        operation: null,
        transactionId: null
      });
      evidencias.bootstrapClaims = {
        ok: true,
        ms: Date.now() - t0,
        securityState: autorizacao?.claims?.securityState || null,
        revision: autorizacao?.claims?.revision || null,
        blockedIdentities: autorizacao?.claims?.blockedIdentities || [],
        recoveryComplete: autorizacao?.claims?.recoveryComplete === true,
        hasSignature: Boolean(autorizacao?.signature || autorizacao?.assinatura)
      };
    } catch (error) {
      evidencias.bootstrapClaims = {
        ok: false,
        ms: Date.now() - t0,
        code: error.code || null,
        message: error.message,
        stack: String(error.stack || '').split('\n').slice(0, 8)
      };
    }

    evidencias.hostLive = {
      skipped: true,
      motivo: 'Diagnóstico de chave/claims apenas; Host vivo via fluxo oficial CDS/PDV'
    };
  } catch (error) {
    evidencias.fatal = {
      code: error.code || null,
      message: error.message,
      causeName: error.cause?.name || null,
      causeMessage: error.cause?.message || null,
      stack: String(error.stack || '').split('\n').slice(0, 12)
    };
  }

  escrever(evidencias);
  app.exit(evidencias.fatal || (evidencias.bootstrapClaims && evidencias.bootstrapClaims.ok === false) ? 1 : 0);
}).catch((error) => {
  escrever({ fatal: { message: error.message, stack: String(error.stack || '').split('\n').slice(0, 12) } });
  app.exit(1);
});
