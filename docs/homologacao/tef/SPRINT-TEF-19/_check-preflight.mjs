'use strict';
import { DatabaseSync } from 'node:sqlite';

const db = new DatabaseSync('C:/ProgramData/MercantilFiscal/dados/mercadao.db', { readOnly: true });
const t13 = db.prepare(
  `SELECT id, venda_id, status, valor, tipo, nsu, autorizacao, provedor, codigo_transacao,
          length(idempotency_key) AS idem_len, substr(idempotency_key,1,12) AS idem_prefix,
          criado_em, atualizado_em
   FROM tef_transacoes WHERE id = 13`
).get();
const pend = db.prepare(
  `SELECT id, venda_id, status, valor, tipo, provedor FROM tef_transacoes
   WHERE lower(status) = 'pendente' ORDER BY id`
).all();
const v83 = db.prepare(
  `SELECT id, status, total, forma_pagamento FROM vendas WHERE id = 83`
).get();
db.close();

console.log(JSON.stringify({
  tef13: t13,
  venda83: v83,
  pendentes: pend,
  bloqueioPorPendente: pend.length > 0
}, null, 2));
