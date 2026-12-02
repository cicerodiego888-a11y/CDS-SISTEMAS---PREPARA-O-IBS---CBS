'use strict';
const path = require('path');
const fs = require('fs');

function trySqlite() {
  let Database;
  try {
    Database = require('better-sqlite3');
  } catch (_) {
    try {
      Database = require('./backend/node_modules/better-sqlite3');
    } catch (e) {
      console.log('NO_SQLITE', e.message);
      return null;
    }
  }
  const dbPath = 'C:/ProgramData/MercantilFiscal/dados/mercadao.db';
  const db = new Database(dbPath, { readonly: true });
  const tef = db.prepare(`
    SELECT id, venda_id, tipo, valor, status, nsu, autorizacao, codigo_resposta,
           mensagem_resposta, provedor, idempotency_key
    FROM tef_transacoes WHERE id = 17
  `).get();
  const venda = db.prepare(`
    SELECT id, status, total, tef_transacao_id FROM vendas WHERE id = 97
  `).get();
  let pagamentos = [];
  try {
    pagamentos = db.prepare(`SELECT * FROM venda_pagamentos WHERE venda_id = 97`).all();
  } catch (e) {
    pagamentos = [{ erro: e.message }];
  }
  const logs = db.prepare(`
    SELECT id, tipo, mensagem, criado_em FROM tef_logs WHERE transacao_id = 17 ORDER BY id
  `).all();
  db.close();
  return { tef, venda, pagamentos, logs };
}

const ledgerPath = path.join(
  process.env.LOCALAPPDATA || '',
  'CDS-SISTEMAS',
  'tef',
  'destaxa-homologacao-tef28.json'
);
const ledger = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
const credito = ledger.sessao.slots['TEF27-CREDITO'];

console.log(JSON.stringify({
  gate: process.env.DESTAXA_REAL_TRANSACTION_ENABLED || '(unset)',
  db: trySqlite(),
  credito: {
    estado: credito.estado,
    vendaId: credito.vendaId,
    tefTransacaoId: credito.tefTransacaoId,
    pagamento: credito.fases.PAGAMENTO,
    est: { status: credito.fases.EST.status, permitId: credito.fases.EST.permitId }
  },
  sessao: { id: ledger.sessao.id, status: ledger.sessao.status }
}, null, 2));
