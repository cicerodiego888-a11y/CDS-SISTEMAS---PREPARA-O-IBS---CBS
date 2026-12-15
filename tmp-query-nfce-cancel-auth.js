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
  const aud = await all(`
    SELECT id, usuario_id, usuario_nome, modulo, acao, referencia_tipo, referencia_id,
           substr(detalhes,1,220) AS detalhes, criado_em
    FROM auditoria
    WHERE referencia_id IN (151, 74)
       OR (acao LIKE '%cancel%' AND criado_em BETWEEN '2026-12-15 17:20:00' AND '2026-12-15 17:35:00')
       OR (acao LIKE '%nfce%' AND criado_em >= '2026-12-15 17:00:00')
    ORDER BY id DESC
    LIMIT 40
  `);
  console.log(JSON.stringify(aud, null, 2));
  db.close();
})().catch((e) => {
  console.error(e);
  db.close();
});
