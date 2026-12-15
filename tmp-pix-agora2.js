'use strict';
const sqlite3 = require('sqlite3').verbose();
const db = new sqlite3.Database(
  'C:\\ProgramData\\MercantilFiscal\\dados\\mercadao.db',
  sqlite3.OPEN_READONLY
);

db.serialize(() => {
  db.all(
    `SELECT id, venda_id, tipo, status, nsu, autorizacao, valor,
            codigo_resposta, mensagem_resposta, codigo_transacao,
            criado_em, atualizado_em
     FROM tef_transacoes
     ORDER BY id DESC LIMIT 5`,
    (e, rows) => console.log('TEF', JSON.stringify(rows, null, 2))
  );
  db.all(
    `SELECT id, status, status_pagamento, cancelada, tef_transacao_id, total
     FROM vendas ORDER BY id DESC LIMIT 4`,
    (e, rows) => console.log('VENDAS', JSON.stringify(rows, null, 2))
  );
  db.all(
    `SELECT id, tipo, mensagem, substr(COALESCE(payload, ''), 1, 700) AS p, criado_em
     FROM tef_logs
     WHERE tipo IN ('RETORNO','CICLO_CRT','DECISAO_RETRY','INICIO','TEF28_SLOT_RECOVERY')
     ORDER BY id DESC LIMIT 12`,
    (e, rows) => {
      console.log('LOGS', JSON.stringify(rows, null, 2));
      db.close();
    }
  );
});
