'use strict';
process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';
const { DatabaseSync } = require('node:sqlite');
const tef28 = require('./backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
const db = new DatabaseSync('C:/ProgramData/MercantilFiscal/dados/mercadao.db', { readOnly: true });
const v = db.prepare(`SELECT id,status,status_pagamento,status_venda,cancelada,tef_transacao_id,total,forma_pagamento FROM vendas WHERE id=99`).get();
const tefs = db.prepare(`SELECT id,status FROM tef_transacoes WHERE venda_id=99`).all();
let pags = [];
try { pags = db.prepare(`SELECT id FROM venda_pagamentos WHERE venda_id=99`).all(); } catch (e) { pags = [{ e: e.message }]; }
const snap = tef28.inspecionarSessaoTef28();
const c = snap.sessao && snap.sessao.slots && snap.sessao.slots['TEF27-CREDITO'];
console.log(JSON.stringify({ v, tefs, pags, credito: c && { estado: c.estado, vendaId: c.vendaId, permit: c.fases.PAGAMENTO }, gate: process.env.DESTAXA_REAL_TRANSACTION_ENABLED }, null, 2));
db.close();
