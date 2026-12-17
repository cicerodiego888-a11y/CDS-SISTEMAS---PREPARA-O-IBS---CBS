'use strict';
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync('C:/ProgramData/MercantilFiscal/dados/mercadao.db', { readOnly: true });

const vendas = db.prepare(`
  SELECT id, codigo, status, status_pagamento, cancelada, tef_transacao_id, forma_pagamento,
         total, caixa_id, created_at, data_cancelamento,
         substr(COALESCE(idempotency_response_json,''),1,220) stamp
  FROM vendas
  WHERE created_at >= '2026-12-16 08:00:00' OR id >= 150
  ORDER BY id
`).all();
console.log('VENDAS_HOJE', JSON.stringify(vendas, null, 2));

const tefs = db.prepare(`
  SELECT id, venda_id, tipo, status, nsu, valor, criado_em, atualizado_em
  FROM tef_transacoes WHERE id >= 110 ORDER BY id
`).all();
console.log('TEFS', JSON.stringify(tefs, null, 2));

const pending = db.prepare(`
  SELECT id, codigo, status, status_pagamento, forma_pagamento, total, tef_transacao_id, created_at
  FROM vendas
  WHERE status = 'aguardando_pagamento' OR status_pagamento = 'aguardando_pagamento'
  ORDER BY id
`).all();
console.log('PENDING', JSON.stringify(pending, null, 2));

const aud = db.prepare(`
  SELECT id, acao, referencia_tipo, referencia_id, substr(detalhes,1,280) d, criado_em
  FROM auditoria
  WHERE criado_em >= '2026-12-16 11:40:00'
  ORDER BY id
`).all();
console.log('AUD', JSON.stringify(aud, null, 2));

db.close();
