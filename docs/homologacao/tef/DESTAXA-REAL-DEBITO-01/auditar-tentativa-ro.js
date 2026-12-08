'use strict';

const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3').verbose();

const DB_PATH = 'C:\\ProgramData\\MercantilFiscal\\dados\\mercadao.db';
const OUT = path.join(__dirname, 'EVIDENCIA-AUDITORIA-TENTATIVA-RO.json');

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

function closeAsync(db) {
  return new Promise((resolve, reject) => {
    db.close((err) => (err ? reject(err) : resolve()));
  });
}

(async () => {
  const db = await openReadonly(DB_PATH);
  try {
    const pinpads = await allAsync(db, `
      SELECT id, codigo, porta_com, habilitado, ativo, status
      FROM tef_pinpads ORDER BY id
    `);
    const vendaCols = await allAsync(db, `PRAGMA table_info(vendas)`);
    const colNames = vendaCols.map((c) => c.name);
    const pick = (...names) => names.filter((n) => colNames.includes(n));
    const vendaSelect = pick(
      'id', 'status', 'total', 'forma_pagamento', 'tef_transacao_id', 'cancelada',
      'status_pagamento', 'criado_em', 'atualizado_em', 'data_venda', 'hora_venda'
    ).join(', ') || 'id, status, total';
    const venda6 = await allAsync(db, `SELECT ${vendaSelect} FROM vendas WHERE id = 6`);
    const vendasRecentes = await allAsync(db, `
      SELECT ${vendaSelect} FROM vendas ORDER BY id DESC LIMIT 8
    `);
    const tefRecentes = await allAsync(db, `
      SELECT id, status, tipo, valor, provedor, venda_id, nsu, autorizacao,
             criado_em, atualizado_em
      FROM tef_transacoes ORDER BY id DESC LIMIT 8
    `);
    const pendentes = await allAsync(db, `
      SELECT id, status, tipo, valor, venda_id, criado_em
      FROM tef_transacoes WHERE lower(status) = 'pendente' ORDER BY id
    `);
    const logs = await allAsync(db, `
      SELECT id, transacao_id, tipo, substr(mensagem, 1, 200) AS mensagem, criado_em
      FROM tef_logs ORDER BY id DESC LIMIT 20
    `);

    const out = {
      lidoEm: new Date().toISOString(),
      dbPath: DB_PATH,
      readOnly: true,
      pinpads,
      venda6,
      vendasRecentes,
      tefRecentes,
      pendentes,
      logs
    };
    fs.writeFileSync(OUT, JSON.stringify(out, null, 2), 'utf8');
    process.stdout.write(JSON.stringify(out, null, 2) + '\n');
  } finally {
    await closeAsync(db);
  }
})().catch((error) => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
