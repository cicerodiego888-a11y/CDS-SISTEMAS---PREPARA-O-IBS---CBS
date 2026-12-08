'use strict';

/**
 * KEY-RECOVERY-04 — PO autorizou CRIAR NOVA (SSD antigo destruído).
 * Gera TEF_ENCRYPTION_KEY nova no safeStorage do perfil User/ERP.
 * Não imprime o segredo. Não inicia Host/permits/financeiro.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { app, safeStorage } = require('electron');

const PROGRAMDATA = process.env.ProgramData || 'C:\\ProgramData';
const DESTINOS = [
  path.join(PROGRAMDATA, 'MercantilFiscal', 'dados', '.tef-signing-key.v1'),
  path.join(PROGRAMDATA, 'MercantilFiscal', 'dados-bc stire novo', '.tef-signing-key.v1')
];
const OUT = __dirname;
const USER_DATA = path.join(
  process.env.APPDATA || path.join(require('os').homedir(), 'AppData', 'Roaming'),
  'cds-sistemas-erp'
);

function sha256File(p) {
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}

function fingerprint(segredo) {
  return crypto.createHash('sha256')
    .update(Buffer.from(segredo, 'hex'))
    .digest('hex')
    .slice(0, 16);
}

app.setName('cds-sistemas');
app.setPath('userData', USER_DATA);
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-gpu');

app.whenReady().then(() => {
  const meta = {
    sprint: 'KEY-RECOVERY-04',
    geradoEm: new Date().toISOString(),
    electron: process.versions.electron,
    userDataPath: app.getPath('userData'),
    encryptionAvailable: safeStorage.isEncryptionAvailable(),
    ok: false,
    gravados: []
  };

  try {
    if (!meta.encryptionAvailable) {
      throw Object.assign(new Error('safeStorage indisponível'), { code: 'SAFE_STORAGE' });
    }

    // Roundtrip de sanidade do perfil atual
    const probe = `cds-kr04-${Date.now()}`;
    const round = safeStorage.decryptString(safeStorage.encryptString(probe));
    if (round !== probe) {
      throw Object.assign(new Error('safeStorage roundtrip falhou'), { code: 'ROUNDTRIP' });
    }

    const segredo = crypto.randomBytes(32).toString('hex');
    if (!/^[a-f0-9]{64}$/.test(segredo)) {
      throw Object.assign(new Error('segredo gerado inválido'), { code: 'FORMAT' });
    }

    const fp = fingerprint(segredo);
    const ciphertext = safeStorage.encryptString(segredo).toString('base64');
    const payload = `${JSON.stringify({
      versao: 1,
      algoritmo: 'electron-safeStorage',
      ciphertext
    }, null, 2)}\n`;

    for (const dest of DESTINOS) {
      const dir = path.dirname(dest);
      fs.mkdirSync(dir, { recursive: true });
      // quarentena no mesmo volume (C:) — rename cross-device (C:→E:) falha com EXDEV
      if (fs.existsSync(dest)) {
        const qDir = path.join(dir, '_quarentena-tef-chave');
        fs.mkdirSync(qDir, { recursive: true });
        const q = path.join(qDir, `.tef-signing-key.v1.${Date.now()}.bak`);
        fs.renameSync(dest, q);
        meta.gravados.push({ acao: 'quarentena', path: q, sha256: sha256File(q) });
      }
      const tmp = `${dest}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, payload, { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmp, dest);

      // verificar decrypt imediato
      const lido = JSON.parse(fs.readFileSync(dest, 'utf8'));
      const aberto = safeStorage.decryptString(Buffer.from(lido.ciphertext, 'base64'));
      const fpLido = fingerprint(aberto);
      if (aberto !== segredo || fpLido !== fp) {
        throw Object.assign(new Error(`verificação falhou em ${dest}`), { code: 'VERIFY' });
      }
      meta.gravados.push({
        acao: 'gravado',
        path: dest,
        sha256: sha256File(dest),
        decryptOk: true,
        fingerprintMatch: fpLido === fp
      });
    }

    meta.ok = true;
    meta.code = 'CHAVE_NOVA_OK';
    meta.fingerprintSha16 = fp;
    meta.fingerprintMethod = 'sha256-decrypted-key-bytes-truncated-16';
    meta.nota = 'Segredo não exportado. Stores órfãos preservados em backups/.';
    // limpar referência local
  } catch (error) {
    meta.ok = false;
    meta.code = error.code || 'FALHA';
    meta.message = error.message;
  }

  const outFile = path.join(OUT, 'EVIDENCIA-CHAVE-NOVA.json');
  fs.writeFileSync(outFile, `${JSON.stringify(meta, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify(meta, null, 2)}\n`);
  app.exit(meta.ok ? 0 : 1);
}).catch((error) => {
  fs.writeFileSync(
    path.join(OUT, 'EVIDENCIA-CHAVE-NOVA.json'),
    `${JSON.stringify({ ok: false, message: error.message }, null, 2)}\n`
  );
  app.exit(1);
});
