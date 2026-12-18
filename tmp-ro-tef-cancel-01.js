'use strict';
const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3').verbose();

const LOG = path.join('C:\\VBI', 'V$Pague', 'Client', 'logs', 'vspague-client.log');
const KEYS = [
  '10100017281503',
  '27321',
  '078',
  '78',
  'PIX',
  'Shipay',
  'shipay',
  'cancel',
  'Cancel',
  'CANCEL',
  'QR',
  'pending',
  'finalizar',
  'CLO',
  '3,00',
  '3.00',
  '300'
];

function exists(p) {
  try { return fs.existsSync(p); } catch (_) { return false; }
}

function listLogs() {
  const dir = path.dirname(LOG);
  if (!exists(dir)) return { dir, files: [] };
  return {
    dir,
    files: fs.readdirSync(dir).map((f) => {
      const full = path.join(dir, f);
      const st = fs.statSync(full);
      return { name: f, full, size: st.size, mtime: st.mtime.toISOString() };
    }).sort((a, b) => b.mtime.localeCompare(a.mtime))
  };
}

function extractFromFile(filePath, maxHits = 400) {
  if (!exists(filePath)) return { filePath, exists: false, hits: [] };
  const raw = fs.readFileSync(filePath, 'utf8');
  const lines = raw.split(/\r?\n/);
  const hits = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    // Prefer 2026-12-17 window when present
    const isToday = /2026-12-17|17\/12\/2026|17-12-2026/.test(line)
      || /2026-12-17/.test(line);
    const hasKey = KEYS.some((k) => line.includes(k));
    if (!hasKey) continue;
    // Keep strong keys always; weak keys only if today-ish or near strong
    const strong = /10100017281503|27321/.test(line)
      || (/078|[^0-9]78[^0-9]/.test(line) && /cancel|Cancel|CANCEL|Transa/i.test(line));
    if (!strong && !isToday && !/10100017281503|27321|Shipay|PIX/.test(line)) continue;
    hits.push({ i: i + 1, line: line.slice(0, 2000) });
    if (hits.length >= maxHits) break;
  }
  // Also pull a window around the sequential id if found
  const idx = lines.findIndex((l) => l && l.includes('10100017281503'));
  let window = [];
  if (idx >= 0) {
    const from = Math.max(0, idx - 40);
    const to = Math.min(lines.length, idx + 80);
    for (let i = from; i < to; i++) {
      if (lines[i]) window.push({ i: i + 1, line: lines[i].slice(0, 2000) });
    }
  }
  return {
    filePath,
    exists: true,
    size: fs.statSync(filePath).size,
    mtime: fs.statSync(filePath).mtime.toISOString(),
    totalLines: lines.length,
    hits,
    window
  };
}

function queryDb() {
  const dbPath = 'C:/ProgramData/MercantilFiscal/dados/mercadao.db';
  const db = new sqlite3.Database(dbPath, sqlite3.OPEN_READONLY);
  const all = (sql, params = []) => new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])));
  });
  return (async () => {
    const tef = await all(
      `SELECT id, venda_id, tipo, valor, status, nsu, autorizacao, codigo_resposta,
              substr(mensagem_resposta,1,240) AS msg, criado_em, atualizado_em
       FROM tef_transacoes
       WHERE nsu = '27321'
          OR mensagem_resposta LIKE '%10100017281503%'
          OR (valor = 3 AND date(criado_em) = '2026-12-17')
          OR (valor = 3.0 AND date(criado_em) = '2026-12-17')
       ORDER BY id DESC LIMIT 20`
    );
    const tefHoje = await all(
      `SELECT id, venda_id, tipo, valor, status, nsu, autorizacao, codigo_resposta,
              substr(mensagem_resposta,1,240) AS msg, criado_em, atualizado_em
       FROM tef_transacoes
       WHERE date(criado_em) = '2026-12-17' OR date(atualizado_em) = '2026-12-17'
       ORDER BY id DESC LIMIT 25`
    );
    const venda165 = await all(
      `SELECT id, status, status_pagamento, cancelada, total, tef_transacao_id, created_at
       FROM vendas WHERE id = 165`
    );
    db.close();
    return { tef, tefHoje, venda165 };
  })();
}

(async () => {
  const listing = listLogs();
  console.log('LOG_DIR', JSON.stringify(listing, null, 2));
  const primary = extractFromFile(LOG);
  console.log('PRIMARY_META', JSON.stringify({
    filePath: primary.filePath,
    exists: primary.exists,
    size: primary.size,
    mtime: primary.mtime,
    totalLines: primary.totalLines,
    hits: primary.hits?.length,
    window: primary.window?.length
  }, null, 2));
  console.log('PRIMARY_WINDOW');
  for (const h of primary.window || []) console.log(`L${h.i}|${h.line}`);
  console.log('PRIMARY_HITS_STRONG');
  for (const h of (primary.hits || []).filter((x) => /10100017281503|27321|078|Transação cancelada|cancelada/i.test(x.line)).slice(0, 120)) {
    console.log(`L${h.i}|${h.line}`);
  }
  // archived logs today
  for (const f of listing.files || []) {
    if (f.name === 'vspague-client.log') continue;
    if (!/2026-12-17|20261217|12-17|dec/i.test(f.name) && !/vspague-client/i.test(f.name)) continue;
    const ext = extractFromFile(f.full, 80);
    if ((ext.window && ext.window.length) || (ext.hits || []).some((h) => /10100017281503|27321/.test(h.line))) {
      console.log('ARCHIVE_HIT', f.full);
      for (const h of ext.window || []) console.log(`L${h.i}|${h.line}`);
    }
  }
  const db = await queryDb();
  console.log('DB', JSON.stringify(db, null, 2));
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
