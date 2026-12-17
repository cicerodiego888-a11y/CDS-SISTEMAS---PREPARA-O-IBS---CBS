'use strict';
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync('C:/ProgramData/MercantilFiscal/dados/mercadao.db', { readOnly: true });

const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name LIKE '%audit%' OR name LIKE '%log%' ORDER BY name`).all();
console.log('TABLES', JSON.stringify(tables));

function dump(sql, label) {
  try {
    const rows = db.prepare(sql).all();
    console.log(label, JSON.stringify(rows, null, 2));
  } catch (e) {
    console.log(label + '_ERR', e.message);
  }
}

dump(`SELECT id, acao, modulo, detalhes, criado_em FROM auditoria WHERE criado_em >= '2026-12-16 11:55:00' ORDER BY id DESC LIMIT 40`, 'AUDITORIA');
dump(`SELECT id, acao, modulo, detalhes, data_hora FROM auditoria WHERE data_hora >= '2026-12-16 11:55:00' ORDER BY id DESC LIMIT 40`, 'AUDITORIA2');
dump(`SELECT * FROM vendas_canceladas WHERE venda_id IN (160,162,164)`, 'CANCELADAS');
dump(`SELECT id, venda_id, motivo, created_at FROM vendas_canceladas ORDER BY id DESC LIMIT 8`, 'CANCELADAS_ULT');

const v = db.prepare(`SELECT id, status, status_pagamento, tef_transacao_id, forma_pagamento, idempotency_key, substr(COALESCE(idempotency_response_json,''),1,800) resp, dados_pdv FROM vendas WHERE id IN (161,163,165)`).all();
console.log('VENDAS_PEND', JSON.stringify(v, null, 2));

const logs = db.prepare(`SELECT id, transacao_id, tipo, mensagem, payload, criado_em FROM tef_logs WHERE id IN (2334,2335,2336)`).all();
console.log('LEASE_FAIL', JSON.stringify(logs, null, 2));

db.close();
