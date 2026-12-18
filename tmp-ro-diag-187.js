'use strict';
const path = require('path');
const fs = require('fs');

const dbPath = 'C:/ProgramData/MercantilFiscal/dados/mercadao.db';
let Database;
try {
  Database = require('better-sqlite3');
} catch (_) {
  Database = null;
}

function viaSqlite3() {
  const sqlite3 = require('sqlite3').verbose();
  const db = new sqlite3.Database(dbPath, sqlite3.OPEN_READONLY);
  function all(sql, params = []) {
    return new Promise((resolve, reject) => {
      db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])));
    });
  }
  return (async () => {
    const cols = await all('PRAGMA table_info(tef_transacoes)');
    const nomes = cols.map((c) => c.name);
    console.log('COLS', nomes.join(','));
    const vendasCols = await all('PRAGMA table_info(vendas)');
    console.log('VENDAS_COLS', vendasCols.map((c) => c.name).join(','));
    const vendas = await all('SELECT * FROM vendas ORDER BY id DESC LIMIT 5');
    console.log('VENDAS', JSON.stringify(vendas, null, 2));
    const tef = await all('SELECT * FROM tef_transacoes ORDER BY id DESC LIMIT 10');
    console.log('TEF', JSON.stringify(tef, null, 2));
    db.close();
  })();
}

if (Database) {
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  const nomes = db.prepare('PRAGMA table_info(tef_transacoes)').all().map((c) => c.name);
  console.log('COLS', nomes.join(','));
  console.log('VENDAS_COLS', db.prepare('PRAGMA table_info(vendas)').all().map((c) => c.name).join(','));
  console.log('VENDAS', JSON.stringify(db.prepare('SELECT * FROM vendas ORDER BY id DESC LIMIT 5').all(), null, 2));
  console.log('TEF', JSON.stringify(db.prepare('SELECT * FROM tef_transacoes ORDER BY id DESC LIMIT 10').all(), null, 2));
  db.close();
} else {
  viaSqlite3().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
