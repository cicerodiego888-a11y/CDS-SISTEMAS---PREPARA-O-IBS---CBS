'use strict';
/** TEF-55 — diagnóstico somente leitura: slot crédito ↔ venda 99 */
process.env.DESTAXA_REAL_TRANSACTION_ENABLED = process.env.DESTAXA_REAL_TRANSACTION_ENABLED || '0';

const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const fs = require('fs');
const tef28 = require('./backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');

const dbPath = process.env.CDS_DB_PATH
  || path.join('C:/ProgramData/MercantilFiscal/dados', 'mercadao.db');
const PERMIT_ALVO = 'permit_f5bb9a3e8d0f10382968e608';
const VENDA_ALVO = 99;

const snap = tef28.inspecionarSessaoTef28();
const credito = snap.sessao && snap.sessao.slots
  ? snap.sessao.slots['TEF27-CREDITO']
  : null;

const eventosCredito = (snap.eventosRecentes || []).filter((e) => {
  const raw = JSON.stringify(e);
  return raw.includes('CREDITO') || raw.includes('99') || raw.includes('tef54') || raw.includes(PERMIT_ALVO);
});

// Ledger bruto (eventos completos)
let ledgerRaw = null;
try {
  ledgerRaw = JSON.parse(fs.readFileSync(snap.ledgerPath, 'utf8'));
} catch (e) {
  ledgerRaw = { erro: e.message };
}

const eventosLedger = Array.isArray(ledgerRaw.eventos)
  ? ledgerRaw.eventos.filter((ev) => {
    const s = JSON.stringify(ev);
    return s.includes('CREDITO') || s.includes('"vendaId":99') || s.includes('venda 99')
      || s.includes(PERMIT_ALVO) || s.includes('tef54') || s.includes('slot.venda_vinculada');
  }).slice(-30)
  : [];

const db = new DatabaseSync(dbPath, { readOnly: true });
try {
  const venda = db.prepare(`
    SELECT id, codigo, status, status_pagamento, status_venda, total, forma_pagamento,
           tef_transacao_id, cancelada, created_at, idempotency_key
    FROM vendas WHERE id = ?
  `).get(VENDA_ALVO);

  let pagamentos = [];
  try {
    pagamentos = db.prepare(`SELECT * FROM venda_pagamentos WHERE venda_id = ?`).all(VENDA_ALVO);
  } catch (e) {
    pagamentos = [{ erro: e.message }];
  }

  const tefs = db.prepare(`
    SELECT id, venda_id, tipo, valor, status, nsu, autorizacao, codigo_resposta,
           mensagem_resposta, provedor, idempotency_key, codigo_transacao,
           criado_em, atualizado_em
    FROM tef_transacoes WHERE venda_id = ? ORDER BY id
  `).all(VENDA_ALVO);

  const tefsCreditoPendentes = db.prepare(`
    SELECT id, venda_id, tipo, valor, status, nsu, autorizacao, idempotency_key, criado_em
    FROM tef_transacoes
    WHERE tipo IN ('cartao_credito','credito')
      AND status = 'pendente'
    ORDER BY id DESC LIMIT 10
  `).all();

  const logsPorTef = {};
  for (const t of tefs) {
    logsPorTef[t.id] = db.prepare(`
      SELECT id, tipo, mensagem, criado_em,
             substr(COALESCE(payload,''), 1, 400) AS payload_head
      FROM tef_logs WHERE transacao_id = ? ORDER BY id
    `).all(t.id);
  }

  // Busca TX_START / CICLO_CRT relacionados a venda 99 nos logs recentes
  const logsTxStart = db.prepare(`
    SELECT l.id, l.transacao_id, l.tipo, l.mensagem, l.criado_em,
           substr(COALESCE(l.payload,''), 1, 500) AS payload_head
    FROM tef_logs l
    JOIN tef_transacoes t ON t.id = l.transacao_id
    WHERE t.venda_id = ?
       OR l.payload LIKE '%"venda_id":99%'
       OR l.payload LIKE '%venda_id\":99%'
       OR l.payload LIKE '%TEF27-CREDITO%'
    ORDER BY l.id DESC
    LIMIT 40
  `).all(VENDA_ALVO);

  const out = {
    geradoEm: new Date().toISOString(),
    sprint: 'TEF-55',
    gate: process.env.DESTAXA_REAL_TRANSACTION_ENABLED,
    sessao: {
      id: snap.sessao && snap.sessao.id,
      status: snap.sessao && snap.sessao.status,
      ativa: snap.sessao && snap.sessao.ativa,
      ledgerPath: snap.ledgerPath
    },
    credito: credito,
    permitAlvo: {
      esperado: PERMIT_ALVO,
      atual: credito && credito.fases && credito.fases.PAGAMENTO
        ? credito.fases.PAGAMENTO.permitId
        : null,
      status: credito && credito.fases && credito.fases.PAGAMENTO
        ? credito.fases.PAGAMENTO.status
        : null,
      mesmoPermit: credito
        && credito.fases
        && credito.fases.PAGAMENTO
        && credito.fases.PAGAMENTO.permitId === PERMIT_ALVO
    },
    venda99: venda,
    pagamentos99: pagamentos,
    tefsVenda99: tefs,
    tefsCreditoPendentes,
    logsPorTef,
    logsRelacionados: logsTxStart,
    eventosLedgerFiltrados: eventosLedger,
    idsProibidos: tef28.IDS_PROIBIDOS
  };

  const dest = path.join(__dirname, 'docs', 'homologacao', 'tef', 'SPRINT-TEF-55');
  fs.mkdirSync(dest, { recursive: true });
  const file = path.join(dest, 'DIAGNOSTICO-SLOT-CREDITO-VENDA99.json');
  fs.writeFileSync(file, JSON.stringify(out, null, 2), 'utf8');
  console.log(JSON.stringify(out, null, 2));
  console.log('GRAVADO', file);
} finally {
  db.close();
}
