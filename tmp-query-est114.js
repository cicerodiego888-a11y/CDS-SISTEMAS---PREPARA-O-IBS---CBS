'use strict';
const path = require('path');
const Database = require('better-sqlite3');
const dbPath = 'C:/ProgramData/MercantilFiscal/dados/mercadao.db';
const db = new Database(dbPath, { readonly: true });

const tef = db.prepare(`
  SELECT id, venda_id, status, nsu, autorizacao, valor,
         reversao_executada, reversao_motivo, reversao_data, atualizado_em
  FROM tef_transacoes WHERE id = 114
`).get();

const venda = db.prepare(`
  SELECT id, status, status_pagamento, total, operador_id
  FROM vendas WHERE id = 151
`).get();

let logs = [];
try {
  logs = db.prepare(`
    SELECT id, tipo, mensagem, substr(COALESCE(payload,''),1,200) AS payload_head, criado_em
    FROM tef_logs WHERE tef_transacao_id = 114
    ORDER BY id DESC LIMIT 20
  `).all();
} catch (e) {
  logs = [{ erro: e.message }];
}

const aud = db.prepare(`
  SELECT id, usuario_id, usuario_nome, acao, referencia_id, detalhes, criado_em
  FROM auditoria
  WHERE (referencia_id = 114 AND referencia_tipo = 'tef_transacao')
     OR (detalhes LIKE '%"venda_id":151%')
     OR (acao LIKE '%estorno%' AND criado_em >= '2026-12-15 20:00:00')
  ORDER BY id DESC
  LIMIT 25
`).all();

console.log(JSON.stringify({ tef, venda, logs, aud }, null, 2));
db.close();
