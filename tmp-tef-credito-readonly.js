'use strict';

const sqlite3 = require('sqlite3');
const fs = require('fs');
const path = require('path');

const DB = 'C:\\ProgramData\\MercantilFiscal\\dados\\mercadao.db';

function open() {
  return new sqlite3.Database(DB, sqlite3.OPEN_READONLY);
}

function all(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])));
  });
}

function get(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row || null)));
  });
}

(async () => {
  const db = open();
  const out = { db: DB, registradoEm: new Date().toISOString() };

  out.tables = (await all(
    db,
    `SELECT name FROM sqlite_master
     WHERE type='table'
       AND (name LIKE '%tef%' OR name LIKE '%venda%' OR name LIKE '%pagamento%'
            OR name LIKE '%destaxa%' OR name LIKE '%parcel%')
     ORDER BY name`
  )).map((r) => r.name);

  out.tefCols = (await all(db, 'PRAGMA table_info(tef_transacoes)')).map((c) => c.name);
  out.tefLogCols = out.tables.includes('tef_logs')
    ? (await all(db, 'PRAGMA table_info(tef_logs)')).map((c) => c.name)
    : [];

  out.recentTef = await all(
    db,
    `SELECT * FROM tef_transacoes ORDER BY id DESC LIMIT 20`
  );

  const credito = await all(
    db,
    `SELECT * FROM tef_transacoes
     WHERE (LOWER(COALESCE(tipo,'')) LIKE '%credit%'
         OR LOWER(COALESCE(tipo,'')) LIKE '%créd%'
         OR LOWER(COALESCE(tipo,'')) = 'credito'
         OR LOWER(COALESCE(tipo,'')) = 'cartao_credito')
       AND CAST(valor AS REAL) BETWEEN 0.99 AND 1.01
     ORDER BY id DESC LIMIT 10`
  );
  out.creditoR1 = credito;

  const alvo = credito[0] || out.recentTef.find((t) => Number(t.valor) === 1 || Number(t.valor) === 1.0) || out.recentTef[0];
  out.alvoId = alvo ? alvo.id : null;

  if (alvo) {
    out.alvo = alvo;
    if (alvo.venda_id != null) {
      out.venda = await get(db, 'SELECT * FROM vendas WHERE id = ?', [alvo.venda_id]);
      if (out.tables.includes('venda_pagamentos')) {
        out.vendaPagamentos = await all(
          db,
          'SELECT * FROM venda_pagamentos WHERE venda_id = ? ORDER BY id',
          [alvo.venda_id]
        );
      }
      if (out.tables.includes('venda_formas_pagamento')) {
        out.vendaFormas = await all(
          db,
          'SELECT * FROM venda_formas_pagamento WHERE venda_id = ? ORDER BY id',
          [alvo.venda_id]
        );
      }
      if (out.tables.includes('vendas_pagamentos')) {
        out.vendasPagamentos = await all(
          db,
          'SELECT * FROM vendas_pagamentos WHERE venda_id = ? ORDER BY id',
          [alvo.venda_id]
        );
      }
    }
    if (out.tables.includes('tef_logs')) {
      out.logs = await all(
        db,
        'SELECT * FROM tef_logs WHERE transacao_id = ? ORDER BY id',
        [alvo.id]
      );
    }
    if (out.tables.includes('tef_eventos')) {
      out.eventos = await all(
        db,
        'SELECT * FROM tef_eventos WHERE transacao_id = ? ORDER BY id',
        [alvo.id]
      );
    }
    // outras TEFs da mesma venda
    if (alvo.venda_id != null) {
      out.tefsDaVenda = await all(
        db,
        'SELECT * FROM tef_transacoes WHERE venda_id = ? ORDER BY id',
        [alvo.venda_id]
      );
    }
  }

  out.vendaCols = (await all(db, 'PRAGMA table_info(vendas)')).map((c) => c.name);
  out.vendasRecentes = await all(db, 'SELECT * FROM vendas ORDER BY id DESC LIMIT 8');

  db.close();

  // ledger TEF-28 (somente leitura)
  const ledgerPath = path.join(
    process.env.LOCALAPPDATA || '',
    'CDS-SISTEMAS',
    'tef',
    'destaxa-homologacao-tef28.json'
  );
  if (fs.existsSync(ledgerPath)) {
    const ledger = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
    const slot = ledger.sessao && ledger.sessao.slots && ledger.sessao.slots['TEF27-CREDITO'];
    out.tef28Credito = {
      sessaoId: ledger.sessao && ledger.sessao.id,
      sessaoStatus: ledger.sessao && ledger.sessao.status,
      slot: slot
        ? {
          estado: slot.estado,
          vendaId: slot.vendaId,
          tefTransacaoId: slot.tefTransacaoId,
          pag: slot.fases && slot.fases.PAGAMENTO
            ? {
              status: slot.fases.PAGAMENTO.status,
              operacao: slot.fases.PAGAMENTO.operacao,
              permitId: slot.fases.PAGAMENTO.permitId,
              consumidoEm: slot.fases.PAGAMENTO.consumidoEm,
              resultado: slot.fases.PAGAMENTO.resultado,
              resultadoMensagem: slot.fases.PAGAMENTO.resultadoMensagem
            }
            : null
        }
        : null,
      eventosRecentes: (ledger.eventos || []).slice(-8)
    };
  }

  console.log(JSON.stringify(out, null, 2));
})().catch((e) => {
  console.error(String(e && e.stack || e));
  process.exit(1);
});
