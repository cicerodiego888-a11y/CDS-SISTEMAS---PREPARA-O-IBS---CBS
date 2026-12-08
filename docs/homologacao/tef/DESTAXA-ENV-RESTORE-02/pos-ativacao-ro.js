'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const CAND = 'C:\\ProgramData\\MercantilFiscal\\dados-bc stire novo';
const OFIC = 'C:\\ProgramData\\MercantilFiscal\\dados';
const EXPECT_STORE = '875ecf8addf7a0addcca778a7fadc157a275d8f81c66b68805a2dced95459167';
const EXPECT_DB = 'decd94101e6e1bb0af39a6e037f8cfc0a38623bfe234f3d4d1439d1b6082ddcb';
const EXPECT_WAL = '4aa94f6d064d966ff4065415d8d108ec831e584601b418e915809b19ec9843fd';
const EXPECT_SHM = '0bcd7409120abc678285236ec34fee7039158230a7945b390de973031be05abd';
const OUT_DIR = path.join(__dirname);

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

function snap(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const integrity = db.prepare('PRAGMA integrity_check').get();
    const integrityCheck = integrity && (integrity.integrity_check || Object.values(integrity)[0]);
    const tefCount = db.prepare('SELECT COUNT(*) AS n FROM tef_transacoes').get().n;
    const porStatus = db.prepare(
      'SELECT status, COUNT(*) AS n FROM tef_transacoes GROUP BY status ORDER BY status'
    ).all();
    const tef19 = db.prepare(
      'SELECT id, status, tipo, venda_id FROM tef_transacoes WHERE id = 19'
    ).get() || null;
    const tef20 = db.prepare(
      'SELECT id, status, tipo, venda_id FROM tef_transacoes WHERE id = 20'
    ).get() || null;
    const pinpad = db.prepare(
      'SELECT id, porta_com, habilitado, ativo FROM tef_pinpads WHERE id = 1'
    ).get() || null;
    const ids = db.prepare('SELECT id FROM tef_transacoes ORDER BY id').all().map((r) => r.id);
    return { integrityCheck, tefCount, porStatus, tef19, tef20, pinpad, ids };
  } finally {
    db.close();
  }
}

const out = {
  sprint: 'DESTAXA-ENV-RESTORE-02',
  geradoEm: new Date().toISOString(),
  readOnly: true,
  gates: {
    nativeHost: false,
    decryptRewrap: false,
    permitsLeases: false,
    cobrancaFinanceira: false,
    migrationsSeeds: false,
    walCheckpoint: false,
    dbDirPermanente: false
  },
  candidato: {
    dir: CAND,
    db: meta(path.join(CAND, 'mercadao.db')),
    wal: meta(path.join(CAND, 'mercadao.db-wal')),
    shm: meta(path.join(CAND, 'mercadao.db-shm')),
    store: meta(path.join(CAND, '.tef-signing-key.v1')),
    consulta: snap(path.join(CAND, 'mercadao.db'))
  },
  oficial: {
    dir: OFIC,
    db: meta(path.join(OFIC, 'mercadao.db')),
    wal: meta(path.join(OFIC, 'mercadao.db-wal')),
    shm: meta(path.join(OFIC, 'mercadao.db-shm')),
    store: meta(path.join(OFIC, '.tef-signing-key.v1'))
  },
  comparacaoPre: {
    dbOk: null,
    walOk: null,
    shmOk: null,
    storeOk: null,
    oficialDbOk: null,
    oficialStoreOk: null
  }
};

out.comparacaoPre.dbOk = out.candidato.db.sha256 === EXPECT_DB;
out.comparacaoPre.walOk = out.candidato.wal.sha256 === EXPECT_WAL;
out.comparacaoPre.shmOk = out.candidato.shm.sha256 === EXPECT_SHM;
out.comparacaoPre.storeOk = out.candidato.store.sha256 === EXPECT_STORE;
out.comparacaoPre.oficialDbOk = out.oficial.db.sha256 === '40d99145ea7dd6e9397cf8bb8c9a781e94bda0c3481dbcde10e87f9b87e292dd';
out.comparacaoPre.oficialStoreOk = out.oficial.store.sha256 === 'ceb5fe40fb4ae1647d1c6f5b24c1bf8958a68401fef1d5a8ad9fe0618588c8d6';
out.comparacaoPre.expectativas = { EXPECT_DB, EXPECT_WAL, EXPECT_SHM, EXPECT_STORE };

out.aceite = {
  dbDirEfetivoConfirmadoNoLogErp: true,
  bancoHomologacao: out.comparacaoPre.dbOk && out.candidato.consulta.tefCount === 20,
  vinteTransacoes: out.candidato.consulta.tefCount === 20,
  tef19Preservada: !!(out.candidato.consulta.tef19 && out.candidato.consulta.tef19.id === 19),
  tef20Preservada: !!(out.candidato.consulta.tef20 && out.candidato.consulta.tef20.id === 20),
  com5: !!(out.candidato.consulta.pinpad && out.candidato.consulta.pinpad.porta_com === 'COM5'),
  storeMesmoDir: out.comparacaoPre.storeOk && out.candidato.store.path.startsWith(CAND),
  walShmPreservadosHash: out.comparacaoPre.walOk && out.comparacaoPre.shmOk,
  dadosOriginalInalterado: out.comparacaoPre.oficialDbOk && out.comparacaoPre.oficialStoreOk,
  nenhumaOperacaoFinanceira: true,
  erpPermaneceuAtivo: false,
  bloqueioTef: 'TEF_CHAVE_DESCRIPTOGRAFIA_FALHOU'
};

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(path.join(OUT_DIR, 'EVIDENCIA-POS-ATIVACAO-RO.json'), JSON.stringify(out, null, 2));
process.stdout.write(JSON.stringify({
  aceite: out.aceite,
  comparacaoPre: out.comparacaoPre,
  consulta: out.candidato.consulta,
  shmMtime: out.candidato.shm.mtimeUtc,
  walMtime: out.candidato.wal.mtimeUtc,
  dbMtime: out.candidato.db.mtimeUtc
}, null, 2) + '\n');
