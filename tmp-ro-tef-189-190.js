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
  console.log('TEF', JSON.stringify(await all(
    `SELECT id,venda_id,tipo,valor,status,nsu,autorizacao,codigo_resposta,
            substr(mensagem_resposta,1,240) msg,criado_em,atualizado_em
     FROM tef_transacoes WHERE id IN (189,190)`
  ), null, 2));
  const cols = await all(`PRAGMA table_info(tef_logs)`);
  console.log('LOG_COLS', cols.map((c) => c.name).join(','));
  const logs = await all(
    `SELECT * FROM tef_logs WHERE transacao_id IN (189,190) ORDER BY id DESC LIMIT 40`
  );
  console.log('LOGS', JSON.stringify(logs.map((l) => {
    const o = { ...l };
    for (const k of Object.keys(o)) {
      if (typeof o[k] === 'string' && o[k].length > 400) o[k] = o[k].slice(0, 400) + '…';
    }
    return o;
  }), null, 2));
  const vendas = await all(
    `SELECT id,status,status_pagamento,cancelada,total,tef_transacao_id,created_at
     FROM vendas WHERE id IN (230,231,165)`
  );
  console.log('VENDAS', JSON.stringify(vendas, null, 2));
  db.close();
})().catch((e) => { console.error(e); process.exit(1); });
