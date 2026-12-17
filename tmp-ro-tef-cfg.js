'use strict';
const sqlite3 = require('sqlite3');
const db = new sqlite3.Database(
  'C:/ProgramData/MercantilFiscal/dados/mercadao.db',
  sqlite3.OPEN_READONLY
);
function all(sql) {
  return new Promise((resolve, reject) => {
    db.all(sql, (err, rows) => (err ? reject(err) : resolve(rows)));
  });
}
(async () => {
  const cols = await all('PRAGMA table_info(tef_configuracao)');
  const cfg = await all('SELECT * FROM tef_configuracao LIMIT 2');
  const pin = await all('SELECT * FROM tef_pinpads LIMIT 5');
  const vendas = await all(`
    SELECT id, status, status_pagamento FROM vendas
    WHERE status IN ('aguardando_pagamento','pendente')
    ORDER BY id DESC LIMIT 10
  `);
  const tefs = await all(`
    SELECT id, venda_id, tipo, status, nsu FROM tef_transacoes
    WHERE status IN ('pendente','processando')
    ORDER BY id DESC LIMIT 10
  `);
  const cfgSafe = cfg.map((c) => {
    const o = {};
    for (const [k, v] of Object.entries(c)) {
      if (/token|secret|chave|senha|password/i.test(k)) continue;
      o[k] = v;
    }
    return o;
  });
  console.log(JSON.stringify({
    cols: cols.map((c) => c.name),
    cfg: cfgSafe,
    pin,
    vendasAndamento: vendas,
    tefsPendentes: tefs
  }, null, 2));
  db.close();
})().catch((e) => {
  console.error(e);
  db.close();
  process.exit(1);
});
