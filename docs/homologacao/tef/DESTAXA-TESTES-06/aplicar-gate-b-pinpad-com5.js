'use strict';

/**
 * DESTAXA-TESTES-06 Gate B — alinha tef_pinpads.id=1 porta_com COM4 → COM5.
 * Somente o cadastro Gertec PPC930 id=1. Sem Host/TX/DLL.
 */

process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';
delete process.env.CDS_TEST_ISOLAR_BANCO;

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const OUT_DIR = __dirname;
const DB_PATH = path.join('C:/ProgramData/MercantilFiscal/dados', 'mercadao.db');
const PINPAD_ID = 1;
const PORTA_ESPERADA_ANTERIOR = 'COM4';
const PORTA_NOVA = 'COM5';
const VID_PID = 'VID_1753&PID_C902';

function snapshot(db) {
  return db.prepare(`
    SELECT id, fabricante, modelo, codigo, porta_com, habilitado, ativo, status, ultima_conexao
    FROM tef_pinpads WHERE id = ?
  `).get(PINPAD_ID);
}

function main() {
  const preRo = new DatabaseSync(DB_PATH, { readOnly: true });
  let pre;
  try {
    pre = snapshot(preRo);
  } finally {
    preRo.close();
  }

  if (!pre) throw new Error('PinPad id=1 ausente');
  if (String(pre.codigo) !== 'GERTEC_PPC930') {
    throw new Error(`Codigo inesperado: ${pre.codigo}`);
  }
  if (String(pre.porta_com).toUpperCase() === PORTA_NOVA) {
    const out = {
      ok: true,
      idempotente: true,
      mensagem: 'porta_com já era COM5',
      pre,
      pos: pre,
      vidPid: VID_PID
    };
    fs.writeFileSync(path.join(OUT_DIR, 'EVIDENCIA-GATE-B-PINPAD.json'), JSON.stringify(out, null, 2));
    console.log(JSON.stringify(out, null, 2));
    return;
  }
  if (String(pre.porta_com).toUpperCase() !== PORTA_ESPERADA_ANTERIOR) {
    throw new Error(
      `Recusa: porta atual "${pre.porta_com}" ≠ COM4 esperada — não alterar sob ambiguidade`
    );
  }

  const alteradoEm = new Date().toISOString();
  const db = new DatabaseSync(DB_PATH);
  let changes;
  try {
    const begin = db.prepare('BEGIN IMMEDIATE');
    const commit = db.prepare('COMMIT');
    const rollback = db.prepare('ROLLBACK');
    begin.run();
    try {
      const info = db.prepare(`
        UPDATE tef_pinpads
        SET porta_com = ?
        WHERE id = ?
          AND codigo = 'GERTEC_PPC930'
          AND UPPER(porta_com) = 'COM4'
      `).run(PORTA_NOVA, PINPAD_ID);
      changes = info.changes;
      if (changes !== 1) {
        throw new Error(`UPDATE afetou ${changes} linhas (esperado 1)`);
      }
      commit.run();
    } catch (error) {
      try { rollback.run(); } catch (_) { /* ignore */ }
      throw error;
    }
  } finally {
    try { db.close(); } catch (_) { /* ignore */ }
  }

  const posRo = new DatabaseSync(DB_PATH, { readOnly: true });
  let pos;
  let outros;
  try {
    pos = snapshot(posRo);
    outros = posRo.prepare(`
      SELECT id, codigo, porta_com FROM tef_pinpads WHERE id != ? ORDER BY id
    `).all(PINPAD_ID);
  } finally {
    posRo.close();
  }

  const out = {
    ok: true,
    sprint: 'DESTAXA-TESTES-06',
    etapa: 'GATE_B',
    alteradoEm,
    dbPath: DB_PATH,
    pinpadId: PINPAD_ID,
    valorAnterior: pre.porta_com,
    valorNovo: pos.porta_com,
    changes,
    vidPid: VID_PID,
    evidenciaRuntime: {
      win32SerialUnico: 'COM5',
      serialComm: 'USBSER000→COM5',
      instanciaAtiva: 'USB\\VID_1753&PID_C902\\6&388EC12&0&3'
    },
    pre,
    pos,
    outrosPinpadsIntocados: outros,
    gateB: pos && String(pos.porta_com).toUpperCase() === PORTA_NOVA ? 'APROVADO' : 'BLOQUEADO'
  };

  fs.writeFileSync(
    path.join(OUT_DIR, 'EVIDENCIA-GATE-B-PINPAD.json'),
    JSON.stringify(out, null, 2),
    'utf8'
  );
  console.log(JSON.stringify(out, null, 2));
  if (out.gateB !== 'APROVADO') process.exitCode = 2;
}

main();
