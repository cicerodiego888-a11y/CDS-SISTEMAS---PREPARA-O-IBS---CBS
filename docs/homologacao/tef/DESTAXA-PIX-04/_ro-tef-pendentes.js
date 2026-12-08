'use strict';

const fs = require('fs');
const sqlite3 = require('sqlite3').verbose();

const DB_PATH = 'C:\\ProgramData\\MercantilFiscal\\dados\\mercadao.db';
const out = {
  dbPath: DB_PATH,
  exists: fs.existsSync(DB_PATH),
  pendentes: [],
  pixRecentes: [],
  erro: null
};

if (!out.exists) {
  console.log(JSON.stringify(out, null, 2));
  process.exit(0);
}

const db = new sqlite3.Database(DB_PATH, sqlite3.OPEN_READONLY, (err) => {
  if (err) {
    out.erro = String(err.message || err);
    console.log(JSON.stringify(out, null, 2));
    process.exit(1);
  }
});

const sqlPend = `
  SELECT id, venda_id, tipo, status, valor, nsu, autorizacao, codigo_transacao,
         criado_em, atualizado_em
  FROM tef_transacoes
  WHERE status = 'pendente'
  ORDER BY id DESC
  LIMIT 50`;

const sqlPix = `
  SELECT id, venda_id, tipo, status, valor, nsu, autorizacao, codigo_transacao,
         criado_em, atualizado_em
  FROM tef_transacoes
  WHERE lower(COALESCE(tipo, '')) LIKE '%pix%'
  ORDER BY id DESC
  LIMIT 10`;

db.serialize(() => {
  db.all(sqlPend, [], (e1, rows1) => {
    if (e1) out.erro = String(e1.message || e1);
    else out.pendentes = rows1 || [];
    db.all(sqlPix, [], (e2, rows2) => {
      if (e2) out.erro = String(e2.message || e2);
      else out.pixRecentes = rows2 || [];
      db.close(() => {
        console.log(JSON.stringify(out, null, 2));
      });
    });
  });
});
