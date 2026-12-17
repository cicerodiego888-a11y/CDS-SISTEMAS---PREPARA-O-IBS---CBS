'use strict';
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync('C:/ProgramData/MercantilFiscal/dados/mercadao.db', { readOnly: true });

const acoes = db.prepare(`
  SELECT acao, COUNT(*) c
  FROM auditoria
  WHERE criado_em >= '2026-12-16 11:45:00'
  GROUP BY acao
  ORDER BY c DESC
`).all();
console.log('ACOES', JSON.stringify(acoes, null, 2));

const tefAud = db.prepare(`
  SELECT id, acao, referencia_tipo, referencia_id, substr(detalhes,1,400) d, criado_em
  FROM auditoria
  WHERE criado_em >= '2026-12-16 11:47:00'
    AND (modulo = 'tef' OR acao LIKE '%continuar%' OR acao LIKE '%confirmar%' OR acao LIKE '%pagar%')
  ORDER BY id
`).all();
console.log('TEF_AUD', JSON.stringify(tefAud, null, 2));

const last = db.prepare(`
  SELECT id, acao, modulo, referencia_id, criado_em
  FROM auditoria
  ORDER BY id DESC LIMIT 15
`).all();
console.log('LAST_AUD', JSON.stringify(last, null, 2));

const maxVenda = db.prepare('SELECT MAX(id) m FROM vendas').get();
const maxTef = db.prepare('SELECT MAX(id) m FROM tef_transacoes').get();
console.log('MAX', JSON.stringify({ maxVenda, maxTef }));

db.close();
