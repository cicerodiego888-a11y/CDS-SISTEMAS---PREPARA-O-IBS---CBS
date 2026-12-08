'use strict';

const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3').verbose();

const LEDGER = path.join(
  process.env.LOCALAPPDATA || '',
  'CDS-SISTEMAS',
  'tef',
  'destaxa-homologacao-tef28.json'
);
const DB = process.env.CDS_DB_PATH || 'C:\\ProgramData\\MercantilFiscal\\dados\\mercadao.db';
const ALVO = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'ALVO-NOVO.json'), 'utf8')
);

function dbGet(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row || null)));
  });
}

function dbAll(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])));
  });
}

(async () => {
  const ledger = JSON.parse(fs.readFileSync(LEDGER, 'utf8'));
  const slot = ledger.sessao && ledger.sessao.slots
    ? ledger.sessao.slots['TEF27-PIX']
    : null;
  const pag = slot && slot.fases ? slot.fases.PAGAMENTO : null;
  const db = await new Promise((resolve, reject) => {
    const h = new sqlite3.Database(DB, (err) => (err ? reject(err) : resolve(h)));
  });
  try {
    const venda = await dbGet(
      db,
      `SELECT id, codigo, total, status, status_pagamento, cancelada, tef_transacao_id
       FROM vendas WHERE id = ?`,
      [ALVO.vendaId]
    );
    const tefs = await dbAll(
      db,
      `SELECT id, venda_id, tipo, status, nsu, autorizacao, codigo_resposta
       FROM tef_transacoes
       WHERE venda_id = ? OR id IN (6,7)
       ORDER BY id DESC`,
      [ALVO.vendaId]
    );
    const pronto = Boolean(
      ledger.sessao
      && ledger.sessao.status === 'ATIVA'
      && slot
      && slot.estado === 'PRONTO_PAGAMENTO'
      && Number(slot.vendaId) === Number(ALVO.vendaId)
      && pag
      && pag.status === 'ISSUED'
      && pag.consumidoEm == null
      && Number(pag.valorCentavos) === 100
      && String(pag.permitId) === String(ALVO.permitId)
      && venda
      && Number(venda.cancelada) === 0
      && String(venda.status_pagamento) === 'aguardando_pagamento'
    );
    console.log(JSON.stringify({
      pronto,
      alvo: ALVO,
      sessao: ledger.sessao && {
        id: ledger.sessao.id,
        status: ledger.sessao.status,
        expiraEm: ledger.sessao.expiraEm
      },
      pix: {
        estado: slot && slot.estado,
        vendaId: slot && slot.vendaId,
        permit: pag && {
          id: pag.permitId,
          status: pag.status,
          consumidoEm: pag.consumidoEm,
          valorCentavos: pag.valorCentavos
        }
      },
      venda,
      tefs
    }, null, 2));
    process.exit(pronto ? 0 : 2);
  } finally {
    await new Promise((resolve) => db.close(() => resolve()));
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
