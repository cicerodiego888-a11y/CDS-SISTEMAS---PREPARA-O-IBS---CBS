'use strict';

/**
 * DESTAXA-TESTES-10 — tenta decrypt do store em cada perfil CDS (sem expor segredo).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { app, safeStorage } = require('electron');

const ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const DB_DIR = path.join(process.env.ProgramData || 'C:\\ProgramData', 'MercantilFiscal', 'dados');
const OUT = path.join(__dirname, 'EVIDENCIA-CHAVE-PERFIS.json');
const perfilArg = (process.argv.find((a) => a.startsWith('--perfil=')) || '--perfil=erp').slice(9);

const PROFILE_DIR = {
  erp: 'cds-sistemas-erp',
  default: 'cds-sistemas',
  license: 'cds-license-manager-enterprise'
}[perfilArg] || 'cds-sistemas-erp';

app.setName('cds-sistemas');
app.setPath('userData', path.join(process.env.APPDATA, PROFILE_DIR));

app.whenReady().then(() => {
  const out = {
    sprint: 'DESTAXA-TESTES-10',
    geradoEm: new Date().toISOString(),
    perfilArg,
    appName: app.getName(),
    userDataPath: app.getPath('userData'),
    safeStorageAvailable: safeStorage.isEncryptionAvailable()
  };
  try {
    const probe = `p-${Date.now()}`;
    const enc = safeStorage.encryptString(probe);
    out.roundtrip = safeStorage.decryptString(enc) === probe;
    const { lerChaveTefPersistida } = require(path.join(
      ROOT, 'backend', 'services', 'tef', 'tefSigningKeyProvisioner'
    ));
    const segredo = lerChaveTefPersistida({ safeStorage, dbDir: DB_DIR });
    out.chave = {
      ok: true,
      formatoOk: /^[a-f0-9]{64}$/i.test(segredo),
      fingerprintSha256Prefix: crypto
        .createHash('sha256')
        .update(Buffer.from(segredo, 'hex'))
        .digest('hex')
        .slice(0, 16)
    };
  } catch (error) {
    out.chave = {
      ok: false,
      code: error.code || null,
      message: error.message,
      causeMessage: error.cause?.message || null
    };
  }
  fs.writeFileSync(OUT, JSON.stringify(out, null, 2));
  process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
  app.exit(out.chave && out.chave.ok ? 0 : 1);
}).catch((error) => {
  fs.writeFileSync(OUT, JSON.stringify({ fatal: error.message }, null, 2));
  app.exit(1);
});
