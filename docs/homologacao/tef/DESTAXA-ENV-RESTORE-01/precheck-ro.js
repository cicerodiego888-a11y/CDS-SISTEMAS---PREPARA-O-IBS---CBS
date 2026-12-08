'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const CAND = 'C:\\ProgramData\\MercantilFiscal\\dados-bc stire novo';
const OFIC = 'C:\\ProgramData\\MercantilFiscal\\dados';
const EXPECT_STORE = '875ecf8addf7a0addcca778a7fadc157a275d8f81c66b68805a2dced95459167';
const EXPECT_DB = 'decd94101e6e1bb0af39a6e037f8cfc0a38623bfe234f3d4d1439d1b6082ddcb';

function meta(filePath) {
  if (!fs.existsSync(filePath)) return { exists: false, path: filePath };
  const st = fs.statSync(filePath);
  const buf = fs.readFileSync(filePath);
  return {
    exists: true,
    path: filePath,
    size: st.size,
    mtimeUtc: st.mtime.toISOString(),
    sha256: crypto.createHash('sha256').update(buf).digest('hex')
  };
}

function integrity(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const row = db.prepare('PRAGMA integrity_check').get();
    const tef = db.prepare('SELECT COUNT(*) AS n FROM tef_transacoes').get().n;
    const pin = db.prepare(
      'SELECT id, porta_com FROM tef_pinpads WHERE id = 1'
    ).get() || null;
    return {
      integrityCheck: row && (row.integrity_check || row['integrity_check'] || Object.values(row)[0]),
      tefCount: tef,
      pinpad: pin
    };
  } finally {
    db.close();
  }
}

function storeMeta(filePath) {
  const m = meta(filePath);
  if (!m.exists) return m;
  const j = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  m.formato = {
    keys: Object.keys(j).sort(),
    versao: j.versao,
    algoritmo: j.algoritmo,
    ciphertextLen: typeof j.ciphertext === 'string' ? j.ciphertext.length : null
  };
  return m;
}

const out = {
  sprint: 'DESTAXA-ENV-RESTORE-01',
  geradoEm: new Date().toISOString(),
  readOnly: true,
  candidato: {
    dir: CAND,
    dirExists: fs.existsSync(CAND),
    db: meta(path.join(CAND, 'mercadao.db')),
    wal: meta(path.join(CAND, 'mercadao.db-wal')),
    shm: meta(path.join(CAND, 'mercadao.db-shm')),
    store: storeMeta(path.join(CAND, '.tef-signing-key.v1'))
  },
  oficial: {
    dir: OFIC,
    dirExists: fs.existsSync(OFIC),
    db: meta(path.join(OFIC, 'mercadao.db')),
    wal: meta(path.join(OFIC, 'mercadao.db-wal')),
    shm: meta(path.join(OFIC, 'mercadao.db-shm')),
    store: storeMeta(path.join(OFIC, '.tef-signing-key.v1'))
  }
};

out.candidato.integridade = integrity(path.join(CAND, 'mercadao.db'));
out.oficial.integridade = integrity(path.join(OFIC, 'mercadao.db'));

out.aceiteHashes = {
  storeCandidatoEsperado: EXPECT_STORE,
  storeCandidatoOk: out.candidato.store.sha256 === EXPECT_STORE,
  dbCandidatoEsperado: EXPECT_DB,
  dbCandidatoOk: out.candidato.db.sha256 === EXPECT_DB,
  paresDistintos:
    out.candidato.db.sha256 !== out.oficial.db.sha256
    && out.candidato.store.sha256 !== out.oficial.store.sha256
};

fs.writeFileSync(
  path.join(__dirname, 'EVIDENCIA-PRECHECK-RO.json'),
  JSON.stringify(out, null, 2)
);
process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
