'use strict';

/**
 * KEY-RECOVERY-03 — PO autorizou recovery.
 * Tentativas controladas de decrypt; rewrap somente se fingerprint == 1c6d56245ac4e501.
 * Nunca imprime o segredo. Não inicia Host/permits/financeiro.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { app, safeStorage } = require('electron');

const ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const EXPECT_FP = '1c6d56245ac4e501';
const STORE_BC = path.join(
  process.env.ProgramData || 'C:\\ProgramData',
  'MercantilFiscal',
  'dados-bc stire novo',
  '.tef-signing-key.v1'
);
const STORE_OFICIAL = path.join(
  process.env.ProgramData || 'C:\\ProgramData',
  'MercantilFiscal',
  'dados',
  '.tef-signing-key.v1'
);
const SEALED_LS = path.join(
  ROOT,
  'docs',
  'homologacao',
  'tef',
  'MRT-50.58-20261107T191330Z',
  'sealed',
  'Local State'
);
const OUT_DIR = __dirname;
const MODE = process.env.KEY_RECOVERY_03_MODE || 'probe'; // probe | rewrap
const TARGET_STORE = process.env.KEY_RECOVERY_03_TARGET_STORE || STORE_BC;

function sha256File(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

function fingerprintOfSecret(segredo) {
  if (!/^[a-f0-9]{64}$/i.test(String(segredo || ''))) return null;
  return crypto.createHash('sha256')
    .update(Buffer.from(segredo, 'hex'))
    .digest('hex')
    .slice(0, 16);
}

function tentarDecrypt(storePath, label) {
  const r = {
    label,
    storePath,
    exists: fs.existsSync(storePath),
    ok: false,
    code: null,
    fingerprint: null,
    matchHistorico: false,
    causeMessage: null
  };
  if (!r.exists) {
    r.code = 'STORE_AUSENTE';
    return r;
  }
  r.storeSha256 = sha256File(storePath);
  let store;
  try {
    store = JSON.parse(fs.readFileSync(storePath, 'utf8'));
  } catch (error) {
    r.code = 'STORE_PARSE';
    r.causeMessage = error.message;
    return r;
  }
  r.algoritmo = store.algoritmo || null;
  r.versao = store.versao || null;
  try {
    if (!safeStorage.isEncryptionAvailable()) {
      r.code = 'SAFE_STORAGE_UNAVAILABLE';
      return r;
    }
    const segredo = safeStorage.decryptString(Buffer.from(store.ciphertext, 'base64'));
    const fp = fingerprintOfSecret(segredo);
    r.ok = Boolean(fp);
    r.fingerprint = fp;
    r.matchHistorico = fp === EXPECT_FP;
    r.code = r.ok ? (r.matchHistorico ? 'RECOVERED_HISTORICO' : 'RECOVERED_OUTRO_FINGERPRINT') : 'FORMAT_INVALID';
    // segredo sai de escopo sem persistir neste modo probe
    return r;
  } catch (error) {
    r.code = 'TEF_CHAVE_DESCRIPTOGRAFIA_FALHOU';
    r.causeMessage = error && error.message ? error.message : String(error);
    return r;
  }
}

function rewrapSeAutorizado(segredo, destPath) {
  const backupDir = path.join(OUT_DIR, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  if (fs.existsSync(destPath)) {
    const bak = path.join(backupDir, `${path.basename(destPath)}.${stamp}.bak`);
    fs.copyFileSync(destPath, bak);
  }
  const ciphertext = safeStorage.encryptString(segredo).toString('base64');
  const payload = JSON.stringify({
    versao: 1,
    algoritmo: 'electron-safeStorage',
    ciphertext
  }, null, 2);
  const tmp = `${destPath}.${stamp}.tmp`;
  fs.writeFileSync(tmp, payload, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, destPath);
  return {
    destPath,
    destSha256: sha256File(destPath),
    fingerprint: fingerprintOfSecret(segredo),
    backupDir
  };
}

function escrever(meta) {
  const out = path.join(OUT_DIR, `EVIDENCIA-${MODE.toUpperCase()}.json`);
  fs.writeFileSync(out, `${JSON.stringify(meta, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify(meta, null, 2)}\n`);
}

const scenario = process.env.KEY_RECOVERY_03_SCENARIO || 'perfil-atual';
const isolated = process.env.KEY_RECOVERY_03_USERDATA || null;

if (isolated) {
  fs.mkdirSync(isolated, { recursive: true });
  if (scenario === 'sealed-local-state') {
    fs.copyFileSync(SEALED_LS, path.join(isolated, 'Local State'));
  }
  app.setName('cds-sistemas');
  app.setPath('userData', path.resolve(isolated));
}

app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-gpu');

app.whenReady().then(() => {
  const meta = {
    sprint: 'KEY-RECOVERY-03',
    mode: MODE,
    scenario,
    geradoEm: new Date().toISOString(),
    electron: process.versions.electron,
    userDataPath: app.getPath('userData'),
    expectFingerprint: EXPECT_FP,
    encryptionAvailable: safeStorage.isEncryptionAvailable(),
    tentativas: [],
    rewrap: null
  };

  if (scenario === 'sealed-local-state') {
    meta.sealedSha256 = sha256File(SEALED_LS);
    meta.sealedMatchExpected =
      meta.sealedSha256.toUpperCase() === '26052081177AE4A83BD43FE0AB2C435330D8A252D03EF7595BD3C66C1AC86040';
  }

  const tBc = tentarDecrypt(STORE_BC, 'store-bc-historico');
  const tOf = tentarDecrypt(STORE_OFICIAL, 'store-oficial-dados');
  meta.tentativas.push(tBc, tOf);

  if (MODE === 'rewrap') {
    // Só rewrap se alguma tentativa no contexto atual recuperar o fingerprint histórico.
    // Para rewrap precisamos do segredo de novo — re-decrypt apenas o vencedor.
    const vencedor = meta.tentativas.find((t) => t.matchHistorico);
    if (!vencedor) {
      meta.ok = false;
      meta.code = 'SEM_ORIGEM_LEGITIMA_PARA_REWRAP';
      escrever(meta);
      app.exit(2);
      return;
    }
    try {
      const store = JSON.parse(fs.readFileSync(vencedor.storePath, 'utf8'));
      const segredo = safeStorage.decryptString(Buffer.from(store.ciphertext, 'base64'));
      if (fingerprintOfSecret(segredo) !== EXPECT_FP) {
        meta.ok = false;
        meta.code = 'FINGERPRINT_DIVERGENTE_NO_REWRAP';
        escrever(meta);
        app.exit(3);
        return;
      }
      meta.rewrap = {
        origem: vencedor.label,
        oficial: rewrapSeAutorizado(segredo, STORE_OFICIAL),
        bc: rewrapSeAutorizado(segredo, STORE_BC)
      };
      meta.ok = true;
      meta.code = 'REWRAP_OK';
      escrever(meta);
      app.exit(0);
      return;
    } catch (error) {
      meta.ok = false;
      meta.code = 'REWRAP_FALHOU';
      meta.causeMessage = error.message;
      escrever(meta);
      app.exit(4);
      return;
    }
  }

  meta.ok = meta.tentativas.some((t) => t.matchHistorico);
  meta.code = meta.ok
    ? 'ORIGEM_DISPONIVEL'
    : (meta.tentativas.some((t) => t.ok) ? 'CHAVE_RECUPERADA_MAS_FINGERPRINT_DIVERGENTE' : 'NENHUMA_DECRYPT_OK');
  escrever(meta);
  app.exit(meta.ok ? 0 : 1);
}).catch((error) => {
  escrever({ ok: false, code: 'READY_FAILED', message: error.message });
  app.exit(1);
});
