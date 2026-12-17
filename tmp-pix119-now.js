'use strict';
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync('C:/ProgramData/MercantilFiscal/dados/mercadao.db', { readOnly: true });

const vendas = db.prepare(`
  SELECT id, codigo, status, status_pagamento, cancelada, tef_transacao_id, forma_pagamento,
         total, valor_recebido, caixa_id, created_at, data_cancelamento
  FROM vendas WHERE id BETWEEN 157 AND 170
  ORDER BY id
`).all();
console.log('VENDAS', JSON.stringify(vendas, null, 2));

const tefs = db.prepare(`
  SELECT id, venda_id, tipo, status, nsu, autorizacao, valor, codigo_resposta,
         mensagem_resposta, nfce_numero, criado_em, atualizado_em
  FROM tef_transacoes WHERE id >= 117 ORDER BY id
`).all();
console.log('TEFS', JSON.stringify(tefs, null, 2));

const aud = db.prepare(`
  SELECT id, acao, modulo, referencia_tipo, referencia_id, detalhes, criado_em
  FROM auditoria
  WHERE criado_em >= '2026-12-16 11:50:00'
  ORDER BY id
`).all();
console.log('AUD', JSON.stringify(aud, null, 2));

for (const id of [159, 160, 161, 162, 163, 164, 165, 166, 167]) {
  let pags = [];
  let recs = [];
  let nfce = [];
  try { pags = db.prepare('SELECT id, forma_pagamento, valor, nsu, tef_transacao_id, status FROM venda_pagamentos WHERE venda_id = ?').all(id); }
  catch (e) { pags = [{ erro: e.message }]; }
  try { recs = db.prepare('SELECT id, forma_pagamento, valor, status FROM venda_recebimentos WHERE venda_id = ?').all(id); }
  catch (e) { recs = [{ erro: e.message }]; }
  try { nfce = db.prepare('SELECT id, venda_id, numero, status, protocolo FROM nfce_notas WHERE venda_id = ?').all(id); }
  catch (e) { nfce = [{ erro: e.message }]; }
  console.log('COMP_' + id, JSON.stringify({ pags, recs, nfce }));
}

const tef119 = db.prepare('SELECT * FROM tef_transacoes WHERE id = 119').get();
if (tef119) {
  const copy = { ...tef119 };
  if (copy.comprovante) copy.comprovante = String(copy.comprovante).slice(0, 200);
  if (copy.comprovante_cliente) copy.comprovante_cliente = String(copy.comprovante_cliente).slice(0, 200);
  if (copy.retorno_json) copy.retorno_json = String(copy.retorno_json).slice(0, 400);
  console.log('TEF119_KEYS', Object.keys(tef119));
  console.log('TEF119', JSON.stringify(copy, null, 2));
}

const logs119 = db.prepare(`
  SELECT id, transacao_id, tipo, mensagem, substr(COALESCE(payload,''),1,350) p, criado_em
  FROM tef_logs
  WHERE criado_em >= '2026-12-16 11:57:00'
  ORDER BY id
`).all();
console.log('LOGS', JSON.stringify(logs119, null, 2));

const stamps = db.prepare(`
  SELECT id, status, status_pagamento, tef_transacao_id,
         substr(COALESCE(idempotency_response_json,''),1,1200) stamp
  FROM vendas WHERE id IN (159,161,163,164,165)
`).all();
console.log('STAMPS', JSON.stringify(stamps, null, 2));

const colsVendas = db.prepare('PRAGMA table_info(vendas)').all().map((c) => c.name);
console.log('COLS_VENDAS', JSON.stringify(colsVendas));

try {
  const caixa = db.prepare('SELECT * FROM caixa ORDER BY id DESC LIMIT 2').all();
  console.log('CAIXA', JSON.stringify(caixa, null, 2));
} catch (e) {
  console.log('CAIXA_ERR', e.message);
}

db.close();
