'use strict';
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync('C:/ProgramData/MercantilFiscal/dados/mercadao.db', { readOnly: true });

function cols(table) {
  try {
    return db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  } catch (e) {
    return [String(e.message || e)];
  }
}

const vendas = db.prepare(`
  SELECT id, status, status_pagamento, cancelada, tef_transacao_id, forma_pagamento,
         total, valor_recebido, caixa_id, created_at
  FROM vendas WHERE id BETWEEN 157 AND 166
  ORDER BY id
`).all();
console.log('VENDAS_157_166', JSON.stringify(vendas, null, 2));

const tefs = db.prepare(`
  SELECT id, venda_id, tipo, status, nsu, autorizacao, valor, codigo_resposta,
         mensagem_resposta, nfce_numero, criado_em, atualizado_em
  FROM tef_transacoes WHERE id >= 117 ORDER BY id
`).all();
console.log('TEFS', JSON.stringify(tefs, null, 2));

for (const id of [157, 159, 161, 163, 165]) {
  let pags = [];
  let recs = [];
  let nfce = [];
  try {
    pags = db.prepare(`SELECT * FROM venda_pagamentos WHERE venda_id = ?`).all(id);
  } catch (e) { pags = [{ erro: e.message }]; }
  try {
    recs = db.prepare(`SELECT * FROM venda_recebimentos WHERE venda_id = ?`).all(id);
  } catch (e) { recs = [{ erro: e.message }]; }
  try {
    nfce = db.prepare(`SELECT id, venda_id, numero, status, protocolo, chave_acesso FROM nfce_notas WHERE venda_id = ?`).all(id);
  } catch (e) { nfce = [{ erro: e.message }]; }
  console.log('VENDA_' + id, JSON.stringify({ pags, recs, nfce }, null, 2));
}

const logsInicio = db.prepare(`
  SELECT id, transacao_id, tipo, mensagem, substr(COALESCE(payload,''),1,500) p, criado_em
  FROM tef_logs
  WHERE criado_em >= '2026-12-16 11:45:00'
  ORDER BY id
`).all();
console.log('LOGS_HOJE', JSON.stringify(logsInicio, null, 2));

console.log('COLS_VENDAS', JSON.stringify(cols('vendas')));
db.close();
