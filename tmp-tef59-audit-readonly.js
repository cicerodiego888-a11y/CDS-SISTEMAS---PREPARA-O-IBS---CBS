'use strict';
/** TEF-59 — auditoria somente leitura da tentativa PIX mais recente */
process.env.DESTAXA_REAL_TRANSACTION_ENABLED = process.env.DESTAXA_REAL_TRANSACTION_ENABLED || '0';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { DatabaseSync } = require('node:sqlite');
const tef28 = require('./backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');

tef28.limparCaminhoLedgerDeTeste();

const dbPath = path.join('C:/ProgramData/MercantilFiscal/dados', 'mercadao.db');
const db = new DatabaseSync(dbPath, { readOnly: true });

const snap = tef28.inspecionarSessaoTef28();
const pixSlot = snap.sessao && snap.sessao.slots ? snap.sessao.slots['TEF27-PIX'] : null;

const tefsPix = db.prepare(`
  SELECT id, venda_id, tipo, valor, status, nsu, autorizacao, codigo_resposta,
         mensagem_resposta, provedor, idempotency_key, codigo_transacao,
         criado_em, atualizado_em
  FROM tef_transacoes
  WHERE tipo IN ('pix','pix_tef') OR lower(COALESCE(tipo,'')) LIKE '%pix%'
  ORDER BY id DESC
  LIMIT 10
`).all();

const tefsRecentes = db.prepare(`
  SELECT id, venda_id, tipo, valor, status, nsu, autorizacao, codigo_resposta,
         mensagem_resposta, provedor, idempotency_key, criado_em, atualizado_em
  FROM tef_transacoes
  ORDER BY id DESC
  LIMIT 15
`).all();

const pendentes = db.prepare(`
  SELECT id, venda_id, tipo, valor, status, nsu, autorizacao, idempotency_key, criado_em
  FROM tef_transacoes WHERE status = 'pendente' ORDER BY id DESC LIMIT 20
`).all();

const maisRecentePix = tefsPix[0] || null;
let venda = null;
let pagamentos = [];
let logs = [];
let logsCiclo = [];

if (maisRecentePix) {
  venda = db.prepare(`
    SELECT id, codigo, status, status_pagamento, status_venda, total, forma_pagamento,
           tef_transacao_id, cancelada, created_at, idempotency_key
    FROM vendas WHERE id = ?
  `).get(maisRecentePix.venda_id);
  try {
    pagamentos = db.prepare(`SELECT * FROM venda_pagamentos WHERE venda_id = ?`).all(maisRecentePix.venda_id);
  } catch (e) {
    pagamentos = [{ erro: e.message }];
  }
  logs = db.prepare(`
    SELECT id, tipo, mensagem, criado_em,
           substr(COALESCE(payload,''), 1, 800) AS payload_head
    FROM tef_logs WHERE transacao_id = ? ORDER BY id
  `).all(maisRecentePix.id);
  logsCiclo = db.prepare(`
    SELECT id, tipo, mensagem, criado_em,
           substr(COALESCE(payload,''), 1, 1200) AS payload_head
    FROM tef_logs
    WHERE transacao_id = ?
      AND (tipo LIKE '%CICLO%' OR tipo LIKE '%TX_%' OR tipo LIKE '%PIX%'
           OR tipo LIKE '%CRT%' OR tipo LIKE '%INICIO%' OR tipo LIKE '%ERRO%'
           OR tipo LIKE '%UNKNOWN%' OR tipo LIKE '%INCONCLUS%'
           OR mensagem LIKE '%PIX%' OR payload LIKE '%PIX%'
           OR payload LIKE '%TX_START%' OR payload LIKE '%iniciaTransacao%')
    ORDER BY id
  `).all(maisRecentePix.id);
}

// Ledger eventos PIX
let ledgerRaw = null;
try {
  ledgerRaw = JSON.parse(fs.readFileSync(snap.ledgerPath, 'utf8'));
} catch (e) {
  ledgerRaw = { erro: e.message };
}
const eventosPix = Array.isArray(ledgerRaw.eventos)
  ? ledgerRaw.eventos.filter((ev) => {
    const s = JSON.stringify(ev);
    return s.includes('PIX') || s.includes('pix') || s.includes('TEF27-PIX');
  }).slice(-40)
  : [];

db.close();

const out = {
  geradoEm: new Date().toISOString(),
  sprint: 'TEF-59',
  modo: 'somente_leitura',
  gate: process.env.DESTAXA_REAL_TRANSACTION_ENABLED,
  sessao: {
    id: snap.sessao && snap.sessao.id,
    status: snap.sessao && snap.sessao.status,
    ledgerPath: snap.ledgerPath
  },
  pixSlot,
  tefsPix,
  tefsRecentes,
  pendentes,
  tentativa: {
    tef: maisRecentePix,
    venda,
    pagamentos,
    logs,
    logsCicloFiltrados: logsCiclo
  },
  eventosLedgerPix: eventosPix,
  idsProibidos: tef28.IDS_PROIBIDOS
};

const dest = path.join(__dirname, 'docs', 'homologacao', 'tef', 'SPRINT-TEF-59');
fs.mkdirSync(dest, { recursive: true });
const file = path.join(dest, 'AUDITORIA-PIX-INCONCLUSIVO.json');
fs.writeFileSync(file, JSON.stringify(out, null, 2), 'utf8');
console.log(JSON.stringify(out, null, 2));
console.log('GRAVADO', file);
