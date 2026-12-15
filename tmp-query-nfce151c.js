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
  const cols = await all('PRAGMA table_info(nfce_notas)');
  console.log('COLS', cols.map((c) => c.name).join(','));
  const rows = await all(
    'SELECT * FROM nfce_notas WHERE venda_id = 151 ORDER BY id DESC LIMIT 5'
  );
  console.log('NFCE', JSON.stringify(rows, null, 2));
  db.close();
})().catch((e) => {
  console.error(e);
  db.close();
});
