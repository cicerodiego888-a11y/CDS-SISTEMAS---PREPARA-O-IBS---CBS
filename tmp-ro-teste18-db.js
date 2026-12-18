'use strict';
const sqlite3 = require('sqlite3').verbose();
const DB = 'C:/ProgramData/MercantilFiscal/dados/mercadao.db';

function all(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows)));
  });
}

(async () => {
  const db = new sqlite3.Database(DB, sqlite3.OPEN_READONLY);
  try {
    const cols = await all(db, `PRAGMA table_info(tef_transacoes)`);
    console.log('COLS', cols.map((c) => c.name).join(','));
    const tef = await all(db, `SELECT * FROM tef_transacoes ORDER BY id DESC LIMIT 5`);
    const logs = await all(db, `SELECT * FROM tef_logs ORDER BY id DESC LIMIT 12`);
    const vendas = await all(db, `SELECT * FROM vendas ORDER BY id DESC LIMIT 3`);
    const slimTef = tef.map((r) => ({
      id: r.id, venda_id: r.venda_id, tipo: r.tipo, valor: r.valor, status: r.status,
      nsu: r.nsu, autorizacao: r.autorizacao, codigo_resposta: r.codigo_resposta,
      mensagem: r.mensagem || r.msg || r.mensagem_retorno || null,
      criado_em: r.criado_em, atualizado_em: r.atualizado_em
    }));
    const slimLogs = logs.map((r) => ({
      id: r.id, transacao_id: r.transacao_id, tipo: r.tipo,
      mensagem: r.mensagem, payload: String(r.payload || '').slice(0, 240), criado_em: r.criado_em
    }));
    const slimVendas = vendas.map((r) => ({
      id: r.id, status: r.status, status_pagamento: r.status_pagamento,
      cancelada: r.cancelada, total: r.total, tef_transacao_id: r.tef_transacao_id, created_at: r.created_at
    }));
    console.log(JSON.stringify({ tef: slimTef, logs: slimLogs, vendas: slimVendas }, null, 2));
  } finally {
    db.close();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
