'use strict';
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync('C:/ProgramData/MercantilFiscal/dados/mercadao.db', { readOnly: true });

const rows = db.prepare(`
  SELECT id, forma_pagamento, status, status_pagamento, tef_transacao_id,
         idempotency_key, origem_operacao, caixa_sessao_id, operador_id, terminal_id,
         valor_fiscal, valor_nao_fiscal, dados_pdv,
         substr(COALESCE(idempotency_response_json,''),1,900) stamp
  FROM vendas WHERE id BETWEEN 157 AND 165
  ORDER BY id
`).all();
console.log(JSON.stringify(rows, null, 2));

const pagsCols = db.prepare('PRAGMA table_info(venda_pagamentos)').all().map((c) => c.name);
console.log('PAG_COLS', JSON.stringify(pagsCols));
for (const id of [157, 158, 159, 165]) {
  console.log('PAG_' + id, JSON.stringify(db.prepare('SELECT * FROM venda_pagamentos WHERE venda_id = ?').all(id)));
  console.log('REC_' + id, JSON.stringify(db.prepare('SELECT * FROM venda_recebimentos WHERE venda_id = ?').all(id)));
}

const itens = db.prepare('SELECT venda_id, produto_id, quantidade, preco_unitario FROM vendas_itens WHERE venda_id BETWEEN 157 AND 165 ORDER BY venda_id, id').all();
console.log('ITENS', JSON.stringify(itens, null, 2));
db.close();
