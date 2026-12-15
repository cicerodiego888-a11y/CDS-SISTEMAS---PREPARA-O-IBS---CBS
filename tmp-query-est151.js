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
  const venda = await all(
    `SELECT id, codigo, status, status_pagamento, total, operador_id, operador_nome_snapshot
     FROM vendas WHERE id = 151`
  );
  console.log('VENDA', JSON.stringify(venda, null, 2));

  const tef = await all(
    `SELECT id, venda_id, tipo, valor, status, nsu, autorizacao, codigo_resposta,
            mensagem_resposta, reversao_executada, reversao_motivo, reversao_data,
            operador_id, atualizado_em, criado_em
     FROM tef_transacoes WHERE id = 114 OR venda_id = 151 ORDER BY id`
  );
  console.log('TEF', JSON.stringify(tef, null, 2));

  try {
    const cols = await all('PRAGMA table_info(auditoria)');
    console.log('AUD_COLS', cols.map((c) => c.name).join(','));
    const aud = await all(
      `SELECT id, usuario_id, usuario_nome, acao, referencia_tipo, referencia_id, detalhes, criado_em
       FROM auditoria
       WHERE modulo = 'tef'
         AND (
           referencia_id IN (114, 151)
           OR acao LIKE '%estorno%'
           OR acao LIKE '%cancel%'
           OR detalhes LIKE '%151%'
           OR detalhes LIKE '%114%'
           OR detalhes LIKE '%DESTAXA_EST%'
         )
       ORDER BY id DESC
       LIMIT 40`
    );
    console.log('AUD', JSON.stringify(aud, null, 2));
  } catch (e) {
    console.log('AUD_ERR', e.message);
  }

  try {
    const users = await all(
      `SELECT id, username, nome, role, perfil FROM usuarios WHERE id IN (
         SELECT DISTINCT operador_id FROM tef_transacoes WHERE venda_id = 151
         UNION SELECT operador_id FROM vendas WHERE id = 151
       ) OR id IN (SELECT usuario_id FROM auditoria WHERE referencia_id IN (114,151) LIMIT 20)`
    );
    console.log('USERS', JSON.stringify(users, null, 2));
  } catch (e) {
    console.log('USERS_ERR', e.message);
  }

  db.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
