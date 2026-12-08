'use strict';
const sqlite3 = require('sqlite3').verbose();
const DB = 'C:\\ProgramData\\MercantilFiscal\\dados\\mercadao.db';
const db = new sqlite3.Database(DB, sqlite3.OPEN_READONLY);

function all(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])));
  });
}

(async () => {
  try {
    const tef = await all(
      `SELECT id, venda_id, status, tipo, valor, nsu, codigo_autorizacao,
              substr(created_at,1,19) AS created_at
       FROM tef_transacoes
       WHERE id = 5 OR codigo_autorizacao = '211139' OR nsu = '3091' OR nsu = 3091
       ORDER BY id DESC`
    );
    const venda = await all(
      `SELECT id, status, total, forma_pagamento, substr(created_at,1,19) AS created_at
       FROM vendas WHERE id = 13`
    );
    const nfce = await all(
      `SELECT id, venda_id, numero, status, chave_acesso FROM nfce_notas WHERE venda_id = 13 OR id = 7`
    );
    console.log(JSON.stringify({ tef, venda, nfce }, null, 2));
  } catch (e) {
    console.error(String(e.message || e));
    process.exit(1);
  } finally {
    db.close();
  }
})();
