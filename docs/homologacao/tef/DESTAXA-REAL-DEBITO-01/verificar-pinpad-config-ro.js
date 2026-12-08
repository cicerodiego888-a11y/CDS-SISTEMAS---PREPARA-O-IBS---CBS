'use strict';

const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3').verbose();

const DB_PATH = 'C:\\ProgramData\\MercantilFiscal\\dados\\mercadao.db';
const OUT = path.join(__dirname, 'EVIDENCIA-PINPAD-CONFIG-RO.json');

function allAsync(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])));
  });
}

function openReadonly(dbPath) {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(dbPath, sqlite3.OPEN_READONLY, (err) => {
      if (err) reject(err);
      else resolve(db);
    });
  });
}

(async () => {
  const db = await openReadonly(DB_PATH);
  try {
    const pinpads = await allAsync(db, 'SELECT * FROM tef_pinpads');
    const colsCfg = await allAsync(db, 'PRAGMA table_info(tef_configuracao)');
    const colsCfgs = await allAsync(db, 'PRAGMA table_info(tef_configuracoes)');
    let configuracao = [];
    let configuracoes = [];
    try {
      configuracao = await allAsync(db, 'SELECT * FROM tef_configuracao');
    } catch (e) {
      configuracao = [{ erro: e.message }];
    }
    try {
      configuracoes = await allAsync(db, 'SELECT * FROM tef_configuracoes');
    } catch (e) {
      configuracoes = [{ erro: e.message }];
    }
    const out = {
      lidoEm: new Date().toISOString(),
      pinpads,
      tef_configuracao_cols: colsCfg.map((c) => c.name),
      tef_configuracoes_cols: colsCfgs.map((c) => c.name),
      tef_configuracao: configuracao,
      tef_configuracoes: configuracoes
    };
    fs.writeFileSync(OUT, JSON.stringify(out, null, 2));
    console.log(JSON.stringify(out, null, 2));
  } finally {
    db.close();
  }
})().catch((e) => {
  console.error(e.stack || e.message);
  process.exitCode = 1;
});
