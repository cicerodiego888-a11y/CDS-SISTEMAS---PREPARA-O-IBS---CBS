'use strict';

const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3');

const DB = process.env.CDS_DB_PATH
  || 'C:\\ProgramData\\MercantilFiscal\\dados\\mercadao.db';
const LEASE = 'lease_631c62b3e8c39967';
const OUT = path.join(__dirname, 'EVIDENCIA-LEASE-RO.json');

function all(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])));
  });
}

async function main() {
  const evidencia = {
    registradoEm: new Date().toISOString(),
    db: DB,
    dbExists: fs.existsSync(DB),
    leaseAlvo: LEASE
  };
  if (!evidencia.dbExists) {
    fs.writeFileSync(OUT, JSON.stringify(evidencia, null, 2));
    console.log(JSON.stringify(evidencia, null, 2));
    process.exit(2);
  }

  const db = new sqlite3.Database(DB, sqlite3.OPEN_READONLY);
  try {
    evidencia.tabelasTef = (await all(
      db,
      "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE '%tef%' ORDER BY 1"
    )).map((r) => r.name);

    if (evidencia.tabelasTef.includes('tef_logs')) {
      const cols = await all(db, 'PRAGMA table_info(tef_logs)');
      evidencia.tef_logs_cols = cols.map((c) => c.name);
      const timeCol = cols.find((c) => /^(created_at|criado_em|data_hora|timestamp|ts)$/i.test(c.name))
        || cols.find((c) => /data|hora|time|at$/i.test(c.name));
      const timeSel = timeCol ? `, ${timeCol.name} AS ts` : '';
      evidencia.logsLease = await all(
        db,
        `SELECT id, transacao_id, tipo, substr(mensagem,1,180) AS mensagem,
                substr(COALESCE(payload,''),1,500) AS payload${timeSel}
         FROM tef_logs
         WHERE COALESCE(payload,'') LIKE ? OR COALESCE(mensagem,'') LIKE ?
         ORDER BY id DESC LIMIT 40`,
        [`%${LEASE}%`, `%${LEASE}%`]
      );
      evidencia.logsRecentes = await all(
        db,
        `SELECT id, transacao_id, tipo, substr(mensagem,1,160) AS mensagem${timeSel}
         FROM tef_logs ORDER BY id DESC LIMIT 40`
      );
      evidencia.logsMrtLease = await all(
        db,
        `SELECT id, transacao_id, tipo, substr(mensagem,1,160) AS mensagem,
                substr(COALESCE(payload,''),1,500) AS payload${timeSel}
         FROM tef_logs WHERE tipo LIKE '%LEASE%' OR tipo LIKE '%MRT06%' OR tipo LIKE '%TERMINAL%'
         ORDER BY id DESC LIMIT 40`
      );
    }

    if (evidencia.tabelasTef.includes('tef_transacoes')) {
      const cols = await all(db, 'PRAGMA table_info(tef_transacoes)');
      evidencia.tef_transacoes_cols = cols.map((c) => c.name);
      const sel = cols
        .map((c) => c.name)
        .filter((n) => /^(id|venda_id|status|tipo|valor|provedor|pendente|codigo|nsu|autorizacao|criado|created|atualizado|modalidade|forma)/i.test(n)
          || n.includes('venda') || n.includes('status') || n.includes('valor'))
        .slice(0, 20);
      evidencia.transacoesRecentes = await all(
        db,
        `SELECT ${sel.join(', ')} FROM tef_transacoes ORDER BY id DESC LIMIT 10`
      );
    }

    if (evidencia.tabelasTef.includes('tef_terminal_leases')) {
      evidencia.leasesPersistidos = await all(
        db,
        `SELECT * FROM tef_terminal_leases
         WHERE lease_id = ? OR liberado = 0
         ORDER BY rowid DESC LIMIT 20`,
        [LEASE]
      );
    }

    const vendasCols = await all(db, 'PRAGMA table_info(vendas)').catch(() => []);
    if (vendasCols.length) {
      const names = vendasCols.map((c) => c.name);
      const pick = ['id', 'status', 'total', 'valor_total', 'forma_pagamento', 'tipo_pagamento', 'created_at', 'criado_em', 'data_venda']
        .filter((n) => names.includes(n));
      evidencia.vendasRecentes = await all(
        db,
        `SELECT ${pick.join(', ')} FROM vendas ORDER BY id DESC LIMIT 10`
      );
    }
  } finally {
    db.close();
  }

  fs.writeFileSync(OUT, JSON.stringify(evidencia, null, 2));
  console.log(JSON.stringify(evidencia, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
