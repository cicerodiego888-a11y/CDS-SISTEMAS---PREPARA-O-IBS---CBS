'use strict';
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync('C:/ProgramData/MercantilFiscal/dados/mercadao.db', { readOnly: true });

const vendas = db.prepare(`
  SELECT id, status, status_pagamento, cancelada, tef_transacao_id, total,
         valor_fiscal, valor_nao_fiscal, created_at
  FROM vendas ORDER BY id DESC LIMIT 6
`).all();
console.log('VENDAS', JSON.stringify(vendas, null, 2));

const ultima = vendas[0];
if (ultima) {
  const tefs = db.prepare(`
    SELECT id, venda_id, tipo, status, nsu, autorizacao, valor, criado_em, atualizado_em
    FROM tef_transacoes WHERE venda_id = ? ORDER BY id
  `).all(ultima.id);
  console.log('TEF_VENDA', JSON.stringify(tefs, null, 2));

  let pags = [];
  try {
    pags = db.prepare(`
      SELECT id, venda_id, forma_pagamento, valor, tef_transacao_id
      FROM venda_pagamentos WHERE venda_id = ? ORDER BY id
    `).all(ultima.id);
  } catch (_) {
    try {
      pags = db.prepare(`SELECT * FROM venda_pagamentos WHERE venda_id = ?`).all(ultima.id);
    } catch (e2) {
      pags = [{ erro: String(e2.message || e2) }];
    }
  }
  console.log('PAGS', JSON.stringify(pags, null, 2));
}

const tefRecente = db.prepare(`
  SELECT id, venda_id, tipo, status, nsu, autorizacao, valor, criado_em
  FROM tef_transacoes ORDER BY id DESC LIMIT 8
`).all();
console.log('TEF_RECENTE', JSON.stringify(tefRecente, null, 2));

const logs = db.prepare(`
  SELECT id, tipo, mensagem, substr(COALESCE(payload,''),1,400) p, criado_em
  FROM tef_logs ORDER BY id DESC LIMIT 12
`).all();
console.log('LOGS', JSON.stringify(logs, null, 2));
db.close();
