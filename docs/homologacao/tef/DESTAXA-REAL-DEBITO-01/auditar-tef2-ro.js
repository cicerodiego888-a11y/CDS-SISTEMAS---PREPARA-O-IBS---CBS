'use strict';
const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3').verbose();
const DB = 'C:\\ProgramData\\MercantilFiscal\\dados\\mercadao.db';
const OUT = path.join(__dirname, 'EVIDENCIA-TEF2-VENDA8-RO.json');

function all(db, sql, p = []) {
  return new Promise((res, rej) => db.all(sql, p, (e, r) => (e ? rej(e) : res(r || []))));
}

(async () => {
  const db = await new Promise((res, rej) => {
    const d = new sqlite3.Database(DB, sqlite3.OPEN_READONLY, (e) => (e ? rej(e) : res(d)));
  });
  try {
    const tef = await all(db, `
      SELECT id, status, tipo, valor, provedor, venda_id, nsu, autorizacao,
             CASE WHEN payload_retorno IS NULL THEN 'NULL' ELSE 'PRESENT' END AS payload,
             criado_em, atualizado_em
      FROM tef_transacoes WHERE id IN (1,2) OR venda_id IN (8) ORDER BY id`);
    const vendas = await all(db, `
      SELECT id, status, total, forma_pagamento, tef_transacao_id, cancelada, status_pagamento
      FROM vendas WHERE id IN (6,7,8) ORDER BY id`);
    const pend = await all(db, `
      SELECT id, status, tipo, valor, venda_id FROM tef_transacoes WHERE lower(status)='pendente'`);
    const logs = await all(db, `
      SELECT id, transacao_id, tipo, substr(mensagem,1,220) AS mensagem, criado_em
      FROM tef_logs WHERE transacao_id=2 OR id > (
        SELECT COALESCE(MAX(id),0)-30 FROM tef_logs
      ) ORDER BY id DESC LIMIT 25`);
    const out = { lidoEm: new Date().toISOString(), tef, vendas, pendentes: pend, logs };
    fs.writeFileSync(OUT, JSON.stringify(out, null, 2));
    console.log(JSON.stringify(out, null, 2));
  } finally {
    db.close();
  }
})().catch((e) => { console.error(e); process.exit(1); });
