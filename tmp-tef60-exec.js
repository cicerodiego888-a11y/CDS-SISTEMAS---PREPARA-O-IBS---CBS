'use strict';

/**
 * Execução TEF-60 — libera slot PIX pré-TX (venda 105 / TEF 19).
 * Não cancela a venda. Não chama DLL financeira. Gate OFF.
 */
process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';
delete process.env.CDS_TEST_ISOLAR_BANCO;
delete process.env.NODE_ENV;

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const tef28 = require('./backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
tef28.limparCaminhoLedgerDeTeste();

const {
  executarLiberacaoPixPreTxTef60,
  FRASE_LIBERACAO,
  PERMIT_ALVO,
  LEASE_ALVO,
  VENDA_ALVO,
  TEF_ALVO
} = require('./backend/services/tef/destaxa/destaxaHomologacaoTef60LiberacaoPix');

const dbPath = path.join('C:/ProgramData/MercantilFiscal/dados', 'mercadao.db');

function lerEstadoDb() {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const venda = db.prepare(`
      SELECT id, status, status_pagamento, cancelada, tef_transacao_id, total
      FROM vendas WHERE id = ?
    `).get(VENDA_ALVO);
    const tef = db.prepare(`
      SELECT id, venda_id, tipo, valor, status, nsu, autorizacao, codigo_resposta,
             mensagem_resposta, codigo_transacao
      FROM tef_transacoes WHERE id = ?
    `).get(TEF_ALVO);
    let pagamentos = [];
    try {
      pagamentos = db.prepare(`SELECT id, valor FROM venda_pagamentos WHERE venda_id = ?`).all(VENDA_ALVO);
    } catch (_) {
      pagamentos = [];
    }
    return { venda, tef, pagamentos };
  } finally {
    db.close();
  }
}

function resumoSlot(slot) {
  if (!slot) return null;
  const pag = slot.fases && slot.fases.PAGAMENTO ? slot.fases.PAGAMENTO : null;
  return {
    estado: slot.estado,
    vendaId: slot.vendaId,
    tefTransacaoId: slot.tefTransacaoId || null,
    permitId: pag && pag.permitId,
    permitStatus: pag && pag.status,
    permitResultado: pag && pag.resultado,
    vinculoEncerradoTef60: slot.vinculoEncerradoTef60 || null
  };
}

async function main() {
  const preDb = lerEstadoDb();
  const preSnap = tef28.inspecionarSessaoTef28();
  const pre = {
    gate: process.env.DESTAXA_REAL_TRANSACTION_ENABLED,
    db: preDb,
    sessao: preSnap.sessao
      ? { id: preSnap.sessao.id, status: preSnap.sessao.status }
      : null,
    pix: resumoSlot(preSnap.sessao && preSnap.sessao.slots['TEF27-PIX']),
    debito: resumoSlot(preSnap.sessao && preSnap.sessao.slots['TEF27-DEBITO']),
    credito: resumoSlot(preSnap.sessao && preSnap.sessao.slots['TEF27-CREDITO']),
    idsProibidos: tef28.IDS_PROIBIDOS
  };

  console.log('PRE', JSON.stringify(pre, null, 2));

  const out = executarLiberacaoPixPreTxTef60({
    venda_id: VENDA_ALVO,
    tef_transacao_id: TEF_ALVO,
    confirmacao_liberacao: FRASE_LIBERACAO,
    confirmacao_explicita_operador: true,
    evidencia_sem_tx_start: true,
    evidencia_sem_nsu_txid: true,
    evidencia_sem_pagamento_venda: true,
    permit_id: PERMIT_ALVO,
    lease_id: LEASE_ALVO,
    operador: 'Operador Homologação CDS — TEF-60',
    motivo:
      'TEF-60: liberar PIX TEF-19/venda 105 após falha pré-TX (sem TX_START/NSU/TXID); '
      + 'venda permanece pendente'
  }, {
    linhaTef19: preDb.tef,
    venda105: preDb.venda,
    pagamentos: preDb.pagamentos
  });

  const posDb = lerEstadoDb();
  const posSnap = tef28.inspecionarSessaoTef28();
  const relatorio = {
    geradoEm: new Date().toISOString(),
    sprint: 'TEF-60',
    gate: process.env.DESTAXA_REAL_TRANSACTION_ENABLED,
    operacaoFinanceiraRealExecutada: false,
    txStart: false,
    dllFinanceira: false,
    finalize: false,
    estorno: false,
    vendaCancelada: false,
    resultado: out,
    antes: pre,
    depois: {
      db: posDb,
      sessao: posSnap.sessao
        ? { id: posSnap.sessao.id, status: posSnap.sessao.status }
        : null,
      pix: resumoSlot(posSnap.sessao && posSnap.sessao.slots['TEF27-PIX']),
      debito: resumoSlot(posSnap.sessao && posSnap.sessao.slots['TEF27-DEBITO']),
      credito: resumoSlot(posSnap.sessao && posSnap.sessao.slots['TEF27-CREDITO']),
      idsProibidos: tef28.IDS_PROIBIDOS
    }
  };

  const dir = path.join(__dirname, 'docs', 'homologacao', 'tef', 'SPRINT-TEF-60');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'EXEC-LIBERACAO-PIX-PRE-TX.json');
  fs.writeFileSync(file, JSON.stringify(relatorio, null, 2), 'utf8');
  console.log(JSON.stringify(relatorio, null, 2));
  console.log('GRAVADO', file);
  if (!out.ok) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
