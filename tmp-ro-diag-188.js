'use strict';
const sqlite3 = require('sqlite3').verbose();
const db = new sqlite3.Database(
  'C:/ProgramData/MercantilFiscal/dados/mercadao.db',
  sqlite3.OPEN_READONLY
);
function all(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])));
  });
}
(async () => {
  const vendas = await all(
    `SELECT id, status, status_pagamento, status_venda, cancelada, tef_transacao_id, total, created_at
     FROM vendas ORDER BY id DESC LIMIT 6`
  );
  console.log('VENDAS', JSON.stringify(vendas, null, 2));
  const tef = await all(
    `SELECT id, venda_id, tipo, valor, status, nsu, autorizacao,
            substr(mensagem_resposta,1,200) AS msg, criado_em, atualizado_em
     FROM tef_transacoes ORDER BY id DESC LIMIT 12`
  );
  console.log('TEF', JSON.stringify(tef, null, 2));
  db.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
