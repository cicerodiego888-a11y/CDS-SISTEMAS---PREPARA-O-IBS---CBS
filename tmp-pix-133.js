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
     ORDER BY id DESC LIMIT 8`,
    (e, rows) => console.log('TEF', JSON.stringify(rows, null, 2))
  );
  db.get(
    `SELECT id, venda_id, tipo, status, nsu, autorizacao, valor,
            codigo_resposta, mensagem_resposta, codigo_transacao,
            dados_requisicao, dados_resposta, criado_em, atualizado_em
     FROM tef_transacoes WHERE id = 92`,
    (e, row) => console.log('TEF92', JSON.stringify(row, null, 2))
  );
  db.get(
    `SELECT id, status, status_pagamento, cancelada, tef_transacao_id, total
     FROM vendas WHERE id = 133`,
    (e, row) => console.log('VENDA133', JSON.stringify(row, null, 2))
  );
  db.all(
    `SELECT id, tipo, mensagem, substr(COALESCE(payload, ''), 1, 600) AS p, criado_em
     FROM tef_logs
     WHERE mensagem LIKE '%92%' OR mensagem LIKE '%PIX%' OR mensagem LIKE '%133%'
        OR payload LIKE '%92%' OR payload LIKE '%PIX%'
     ORDER BY id DESC LIMIT 25`,
    (e, rows) => {
      console.log('LOGS', JSON.stringify(rows, null, 2));
      db.close();
    }
  );
});
