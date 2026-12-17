'use strict';
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const sqlite3 = require('sqlite3');

const ledgerPath = path.join(
  process.env.PROGRAMDATA || 'C:\\ProgramData',
  'CDS-SISTEMAS',
  'tef',
  'destaxa-homologacao-tef28.json'
);

function all(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows)));
  });
}

(async () => {
  const out = {
    envGate: process.env.DESTAXA_REAL_TRANSACTION_ENABLED || null,
    userEnv: null,
    vspague: null,
    com5: null,
    ledger: null
  };
  try {
    out.userEnv = execSync(
      'powershell -NoProfile -Command "[Environment]::GetEnvironmentVariable(\'DESTAXA_REAL_TRANSACTION_ENABLED\',\'User\'); [Environment]::GetEnvironmentVariable(\'DESTAXA_REAL_TRANSACTION_ENABLED\',\'Machine\')"',
      { encoding: 'utf8' }
    ).trim();
  } catch (e) {
    out.userEnv = e.message;
  }
  try {
    out.vspague = execSync(
      'powershell -NoProfile -Command "Get-Process VSPagueClient -ErrorAction SilentlyContinue | Select-Object Id,ProcessName,StartTime | ConvertTo-Json"',
      { encoding: 'utf8' }
    ).trim();
  } catch (e) {
    out.vspague = 'ausente: ' + e.message;
  }
  try {
    out.com5 = execSync(
      'powershell -NoProfile -Command "Get-PnpDevice -Class Ports -ErrorAction SilentlyContinue | Where-Object { $_.FriendlyName -match \'COM5|PPC\' } | Select-Object Status,FriendlyName | ConvertTo-Json"',
      { encoding: 'utf8' }
    ).trim();
  } catch (e) {
    out.com5 = e.message;
  }

  if (fs.existsSync(ledgerPath)) {
    const raw = fs.readFileSync(ledgerPath, 'utf8');
    const parsed = JSON.parse(raw);
    const sessao = parsed.sessao || null;
    out.ledger = {
      path: ledgerPath,
      sessaoStatus: sessao?.status || null,
      sessaoId: sessao?.id || null,
      expiraEm: sessao?.expiraEm || null,
      slots: sessao?.slots
        ? Object.fromEntries(
          Object.entries(sessao.slots).map(([k, v]) => [k, {
            estado: v.estado,
            fases: v.fases
              ? Object.fromEntries(
                Object.entries(v.fases).map(([fk, fv]) => [fk, {
                  status: fv.status,
                  resultado: fv.resultado || null
                }])
              )
              : null
          }])
        )
        : null
    };
  } else {
    out.ledger = { path: ledgerPath, existe: false };
  }

  const db = new sqlite3.Database(
    'C:/ProgramData/MercantilFiscal/dados/mercadao.db',
    sqlite3.OPEN_READONLY
  );
  const cfg = await all(db, `SELECT chave, valor FROM configuracao_tef LIMIT 80`).catch(() => []);
  const ops = await all(db, `SELECT * FROM tef_operacoes LIMIT 5`).catch((e) => [{ erro: e.message }]);
  const tefCfg = await all(
    db,
    `SELECT name FROM sqlite_master WHERE type='table' AND name LIKE '%tef%'`
  );
  console.log(JSON.stringify({
    ...out,
    tabelasTef: tefCfg.map((t) => t.name),
    cfgSample: cfg.slice(0, 30),
    ops
  }, null, 2));
  db.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
