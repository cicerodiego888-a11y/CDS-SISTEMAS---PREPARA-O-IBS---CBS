'use strict';

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const OUT = __dirname;
const DB = path.join('C:/ProgramData/MercantilFiscal/dados', 'mercadao.db');

function snap(db) {
  return db.prepare(`
    SELECT id, fabricante, modelo, codigo, porta_com, habilitado, ativo, status
    FROM tef_pinpads WHERE id = 1
  `).get();
}

const preDb = new DatabaseSync(DB, { readOnly: true });
let pre;
try { pre = snap(preDb); } finally { preDb.close(); }

if (!pre) throw new Error('pinpad id=1 ausente');
if (String(pre.codigo) !== 'GERTEC_PPC930') throw new Error(`codigo inesperado ${pre.codigo}`);

const alteradoEm = new Date().toISOString();
let changes = 0;
let idempotente = false;

if (String(pre.porta_com).toUpperCase() === 'COM5') {
  idempotente = true;
} else if (String(pre.porta_com).toUpperCase() !== 'COM4') {
  throw new Error(`Recusa: porta atual "${pre.porta_com}" ≠ COM4 — ambiguidade`);
} else {
  const db = new DatabaseSync(DB);
  try {
    db.prepare('BEGIN IMMEDIATE').run();
    try {
      const info = db.prepare(`
        UPDATE tef_pinpads
        SET porta_com = 'COM5'
        WHERE id = 1 AND codigo = 'GERTEC_PPC930' AND UPPER(porta_com) = 'COM4'
      `).run();
      changes = info.changes;
      if (changes !== 1) throw new Error(`UPDATE changes=${changes}`);
      db.prepare('COMMIT').run();
    } catch (e) {
      try { db.prepare('ROLLBACK').run(); } catch (_) {}
      throw e;
    }
  } finally {
    try { db.close(); } catch (_) {}
  }
}

const posDb = new DatabaseSync(DB, { readOnly: true });
let pos;
let outros;
try {
  pos = snap(posDb);
  outros = posDb.prepare(`SELECT id, codigo, porta_com FROM tef_pinpads WHERE id != 1`).all();
} finally { posDb.close(); }

const out = {
  geradoEm: alteradoEm,
  sprint: 'DESTAXA-TESTES-09',
  idempotente,
  changes,
  valorAnterior: pre.porta_com,
  valorNovo: pos.porta_com,
  evidenciaRuntime: {
    serialComm: 'USBSER000→COM5',
    win32: 'COM5 OK',
    vidPid: 'VID_1753&PID_C902',
    instancia: 'USB\\VID_1753&PID_C902\\6&388EC12&0&3'
  },
  pre,
  pos,
  outrosPinpads: outros,
  gatePinpad: pos && String(pos.porta_com).toUpperCase() === 'COM5' ? 'APROVADO' : 'BLOQUEADO'
};

fs.writeFileSync(path.join(OUT, 'EVIDENCIA-PINPAD-COM5.json'), JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));
if (out.gatePinpad !== 'APROVADO') process.exitCode = 2;
