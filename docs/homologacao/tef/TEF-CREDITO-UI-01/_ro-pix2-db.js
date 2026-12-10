'use strict';

const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3');

const DB = process.env.CDS_DB_PATH
  || 'C:\\ProgramData\\MercantilFiscal\\dados\\mercadao.db';
const OUT = path.join(__dirname, 'EVIDENCIA-PIX2-RO.json');

function all(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])));
  });
}

async function main() {
  const ev = { registradoEm: new Date().toISOString(), db: DB, dbExists: fs.existsSync(DB) };
  if (!ev.dbExists) {
    fs.writeFileSync(OUT, JSON.stringify(ev, null, 2));
    console.log(JSON.stringify(ev, null, 2));
    process.exit(2);
  }
  const db = new sqlite3.Database(DB, sqlite3.OPEN_READONLY);
  try {
    ev.transacoesRecentes = await all(db, `
      SELECT id, venda_id, tipo, valor, status, provedor, nsu, autorizacao,
             codigo_transacao, idempotency_key, criado_em, atualizado_em
      FROM tef_transacoes ORDER BY id DESC LIMIT 12`);
    ev.vendasRecentes = await all(db, `
      SELECT id, status, total, forma_pagamento, created_at, data_venda
      FROM vendas ORDER BY id DESC LIMIT 12`).catch(() => null);
    ev.logsRecentes = await all(db, `
      SELECT id, transacao_id, tipo, substr(mensagem,1,200) AS mensagem, criado_em
      FROM tef_logs ORDER BY id DESC LIMIT 40`);
    ev.logsErro = await all(db, `
      SELECT id, transacao_id, tipo, substr(mensagem,1,220) AS mensagem, criado_em
      FROM tef_logs
      WHERE tipo LIKE '%ERRO%' OR mensagem LIKE '%transaction within%'
         OR mensagem LIKE '%reconcil%' OR mensagem LIKE '%SQLITE%'
         OR tipo LIKE '%PIX%' OR tipo LIKE '%TEF28%'
      ORDER BY id DESC LIMIT 50`);
    ev.pixPendentes = await all(db, `
      SELECT id, venda_id, tipo, valor, status, provedor, criado_em, atualizado_em
      FROM tef_transacoes
      WHERE lower(tipo) LIKE '%pix%' OR lower(provedor) LIKE '%destaxa%'
      ORDER BY id DESC LIMIT 15`);
  } finally {
    db.close();
  }

  // TEF-28 ledger
  const ledger = path.join(
    process.env.LOCALAPPDATA || '',
    'CDS-SISTEMAS', 'tef', 'destaxa-homologacao-tef28.json'
  );
  ev.ledgerPath = ledger;
  ev.ledgerExists = fs.existsSync(ledger);
  if (ev.ledgerExists) {
    try {
      process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';
      const tef28 = require('../../../../backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
      const snap = tef28.inspecionarSessaoTef28();
      const pix = snap.sessao && snap.sessao.slots && snap.sessao.slots['TEF27-PIX'];
      ev.tef28 = {
        sessaoId: snap.sessao && snap.sessao.id,
        status: snap.sessao && snap.sessao.status,
        ativa: snap.sessao && snap.sessao.ativa,
        pix: pix ? {
          estado: pix.estado,
          vendaId: pix.vendaId,
          tefTransacaoId: pix.tefTransacaoId,
          pag: pix.fases && pix.fases.PAGAMENTO,
          dev: pix.fases && pix.fases.DEVOLUCAO_PIX
        } : null,
        credito: snap.sessao && snap.sessao.slots && snap.sessao.slots['TEF27-CREDITO']
          ? {
              estado: snap.sessao.slots['TEF27-CREDITO'].estado,
              vendaId: snap.sessao.slots['TEF27-CREDITO'].vendaId,
              pagStatus: snap.sessao.slots['TEF27-CREDITO'].fases?.PAGAMENTO?.status,
              pagResultado: snap.sessao.slots['TEF27-CREDITO'].fases?.PAGAMENTO?.resultado
            }
          : null,
        debito: snap.sessao && snap.sessao.slots && snap.sessao.slots['TEF27-DEBITO']
          ? {
              estado: snap.sessao.slots['TEF27-DEBITO'].estado,
              vendaId: snap.sessao.slots['TEF27-DEBITO'].vendaId,
              pagStatus: snap.sessao.slots['TEF27-DEBITO'].fases?.PAGAMENTO?.status,
              pagResultado: snap.sessao.slots['TEF27-DEBITO'].fases?.PAGAMENTO?.resultado
            }
          : null
      };
    } catch (e) {
      ev.tef28Erro = { mensagem: e.message, codigo: e.codigo, ledgerState: e.ledgerState };
    }
  }

  fs.writeFileSync(OUT, JSON.stringify(ev, null, 2));
  console.log(JSON.stringify(ev, null, 2));
}

main().catch((e) => { console.error(e); process.exit(1); });
