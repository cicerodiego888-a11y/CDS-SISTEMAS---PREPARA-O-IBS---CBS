'use strict';
const sqlite3 = require('sqlite3').verbose();
const DB = 'C:\\ProgramData\\MercantilFiscal\\dados\\mercadao.db';
function all(db, sql, p = []) {
  return new Promise((res, rej) => db.all(sql, p, (e, r) => (e ? rej(e) : res(r || []))));
}
(async () => {
  const db = await new Promise((res, rej) => {
    const d = new sqlite3.Database(DB, sqlite3.OPEN_READONLY, (e) => (e ? rej(e) : res(d)));
  });
  try {
    const notas = await all(db, `
      SELECT id, venda_id, numero, serie, chave_acesso, status,
             substr(COALESCE(xml_retorno,''),1,180) AS retorno,
             created_at, updated_at
      FROM nfce_notas ORDER BY id`);
    const num = await all(db, `SELECT * FROM fiscal_numeracao`);
    const ocup = await all(db, `
      SELECT id, numero, chave, cstat, substr(xmotivo,1,160) AS xmotivo, origem, created_at
      FROM nfce_numeros_ocupados_sefaz ORDER BY id DESC LIMIT 10`);
    const pags = await all(db, `
      SELECT * FROM venda_pagamentos WHERE venda_id IN (8,11,12) ORDER BY venda_id, id`);
    console.log(JSON.stringify({ notas, num, ocup, pags }, null, 2));
  } finally {
    db.close();
  }
})().catch((e) => { console.error(e); process.exit(1); });
