'use strict';

/**
 * DESTAXA-TESTES-10 — Etapa 1: ler chave com Local State MRT (hash 26052081…).
 * Não imprime o segredo. Grava somente em arquivo temporário com ACL restrita.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { app, safeStorage } = require('electron');

const ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const DB_DIR = path.join(process.env.ProgramData || 'C:\\ProgramData', 'MercantilFiscal', 'dados');
const SEALED = path.join(
  ROOT,
  'docs',
  'homologacao',
  'tef',
  'MRT-50.58-20261107T191330Z',
  'sealed',
  'Local State'
);
const EXPECTED = '26052081177AE4A83BD43FE0AB2C435330D8A252D03EF7595BD3C66C1AC86040';
const OUT_DIR = path.join(__dirname, '_rewrap-tmp');
const SECRET_FILE = path.join(OUT_DIR, 'secret.hex');
const META_FILE = path.join(__dirname, 'EVIDENCIA-CHAVE-ETAPA1.json');

fs.mkdirSync(OUT_DIR, { recursive: true });
const userData = path.join(OUT_DIR, 'userdata-sealed');
fs.mkdirSync(userData, { recursive: true });
fs.copyFileSync(SEALED, path.join(userData, 'Local State'));

app.setName('cds-sistemas');
app.setPath('userData', userData);

app.whenReady().then(() => {
  const meta = {
    sprint: 'DESTAXA-TESTES-10',
    etapa: 1,
    geradoEm: new Date().toISOString(),
    userDataPath: app.getPath('userData'),
    sealedSha256: crypto.createHash('sha256').update(fs.readFileSync(SEALED)).digest('hex').toUpperCase()
  };
  meta.sealedMatchExpected = meta.sealedSha256 === EXPECTED;

  try {
    if (!meta.sealedMatchExpected) {
      throw Object.assign(new Error('Local State sealed diverge do hash MRT esperado'), {
        code: 'TEF_LOCAL_STATE_HASH_DIVERGENTE'
      });
    }
    if (!safeStorage.isEncryptionAvailable()) {
      throw Object.assign(new Error('safeStorage indisponível'), { code: 'TEF_SAFE_STORAGE' });
    }
    const { lerChaveTefPersistida } = require(path.join(
      ROOT, 'backend', 'services', 'tef', 'tefSigningKeyProvisioner'
    ));
    const segredo = lerChaveTefPersistida({ safeStorage, dbDir: DB_DIR });
    if (!/^[a-f0-9]{64}$/i.test(segredo)) {
      throw Object.assign(new Error('Segredo recuperado com formato inválido'), {
        code: 'TEF_CHAVE_INVALIDA'
      });
    }
    fs.writeFileSync(SECRET_FILE, segredo, { encoding: 'utf8', mode: 0o600 });
    meta.ok = true;
    meta.fingerprintSha256Prefix = crypto
      .createHash('sha256')
      .update(Buffer.from(segredo, 'hex'))
      .digest('hex')
      .slice(0, 16);
    meta.secretFileWritten = true;
  } catch (error) {
    meta.ok = false;
    meta.code = error.code || null;
    meta.message = error.message;
    meta.causeMessage = error.cause?.message || null;
  }

  fs.writeFileSync(META_FILE, JSON.stringify(meta, null, 2));
  process.stdout.write(`${JSON.stringify(meta, null, 2)}\n`);
  app.exit(meta.ok ? 0 : 1);
}).catch((error) => {
  fs.writeFileSync(META_FILE, JSON.stringify({ ok: false, message: error.message }, null, 2));
  app.exit(1);
});
