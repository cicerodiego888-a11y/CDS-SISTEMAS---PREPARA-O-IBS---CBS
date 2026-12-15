'use strict';
const sqlite3 = require('sqlite3');
const db = new sqlite3.Database(
  'C:/ProgramData/MercantilFiscal/dados/mercadao.db',
  sqlite3.OPEN_READONLY
);

function all(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows)));
  });
}

(async () => {
  const venda = await all(`
    SELECT id, status, cancelada, nfce_id, status_pagamento, total
    FROM vendas WHERE id = 151
  `);
  console.log('VENDA', JSON.stringify(venda, null, 2));

  const nfce = await all(`
    SELECT id, venda_id, status, numero, serie, chave_acesso, cstat, protocolo,
           updated_at, created_at
    FROM nfce_notas
    WHERE venda_id = 151 OR id = (SELECT nfce_id FROM vendas WHERE id = 151)
    ORDER BY id DESC
  `);
  console.log('NFCE', JSON.stringify(nfce, null, 2));

  const canceladas = await all(`
    SELECT id, venda_id, motivo, data_cancelamento, usuario_id
    FROM vendas_canceladas
    WHERE venda_id = 151
  `).catch((e) => [{ erro: e.message }]);
  console.log('VENDAS_CANCELADAS', JSON.stringify(canceladas, null, 2));

  db.close();
})().catch((e) => {
  console.error(e);
  db.close();
});
