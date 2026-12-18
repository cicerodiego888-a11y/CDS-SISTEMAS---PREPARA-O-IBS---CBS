'use strict';
/** TEF-CANCEL Teste 17 — auditoria RO somente. Não altera nada. */
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const sqlite3 = require('sqlite3').verbose();

const LOG_DIR = path.join('C:\\VBI', 'V$Pague', 'Client', 'logs');
const OBS = path.join(process.env.LOCALAPPDATA || '', 'CDS-SISTEMAS', 'logs', 'destaxa-nativehost-observability.jsonl');
const DB = 'C:/ProgramData/MercantilFiscal/dados/mercadao.db';

function listLogs() {
  if (!fs.existsSync(LOG_DIR)) return [];
  return fs.readdirSync(LOG_DIR).map((n) => {
    const full = path.join(LOG_DIR, n);
    const st = fs.statSync(full);
    return { name: n, full, size: st.size, mtime: st.mtime.toISOString(), isFile: st.isFile() };
  });
}

function extractVspague(filePath) {
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    return { filePath, exists: false, lines: [] };
  }
  const raw = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  const lines = [];
  for (let i = 0; i < raw.length; i++) {
    const l = raw[i] || '';
    if (!/2026-12-17 14:15:/.test(l) && !/10100017281506|27322/.test(l)) continue;
    // Redact QR PNG payloads
    let safe = l;
    if (/coletaMensagem:\[QRCODE,/i.test(safe)) {
      safe = safe.replace(/coletaMensagem:\[QRCODE,[^\]]*/, 'coletaMensagem:[QRCODE,<REDACTED_PNG>]');
    }
    if (safe.length > 900) safe = safe.slice(0, 900) + '…';
    lines.push({ n: i + 1, text: safe });
  }
  return { filePath, exists: true, size: fs.statSync(filePath).size, mtime: fs.statSync(filePath).mtime.toISOString(), lines };
}

async function extractObs() {
  if (!fs.existsSync(OBS)) return { exists: false, hits: [] };
  const rl = readline.createInterface({
    input: fs.createReadStream(OBS, { encoding: 'utf8' }),
    crlfDelay: Infinity
  });
  const hits = [];
  for await (const line of rl) {
    if (!/2026-12-17T17:15:/.test(line)) continue;
    if (!/TX_START|TX_CONTINUE|TX_FINALIZE|transactionId.:.190|continuidade|cancelDuranteContinue|abort/.test(line)) {
      continue;
    }
    hits.push(line.slice(0, 500));
  }
  return { exists: true, path: OBS, hits };
}

function all(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])));
  });
}

async function extractDb() {
  const db = new sqlite3.Database(DB, sqlite3.OPEN_READONLY);
  try {
    const tef = await all(db,
      `SELECT id,venda_id,tipo,valor,status,nsu,autorizacao,codigo_resposta,
              substr(mensagem_resposta,1,200) msg,criado_em,atualizado_em
       FROM tef_transacoes WHERE id = 190 OR (valor = 1 AND date(criado_em)='2026-12-17'
         AND (mensagem_resposta LIKE '%Cancelamento PIX%' OR nsu = '27322'))`
    );
    const logs = await all(db,
      `SELECT id,transacao_id,tipo,mensagem,substr(payload,1,280) payload,criado_em
       FROM tef_logs WHERE transacao_id = 190
       AND tipo IN ('PIX_ABORT_FINALIZE9','CICLO_CRT','TEF_FORMA_PAGAMENTO_LIBERADA',
                    'TEF_TRAVA_LIBERADA_SEM_EFEITO','ERRO_FINANCEIRO_INCONCLUSIVO')
       ORDER BY id`
    );
    const venda = await all(db,
      `SELECT id,status,status_pagamento,cancelada,total,tef_transacao_id,created_at
       FROM vendas WHERE id = 231`
    );
    return { tef, logs, venda };
  } finally {
    db.close();
  }
}

(async () => {
  const listing = listLogs();
  console.log('LOG_FILES', JSON.stringify(listing, null, 2));

  const candidates = listing.filter((f) => f.isFile && /vspague-client/i.test(f.name));
  const extracts = {};
  for (const c of candidates) {
    extracts[c.name] = extractVspague(c.full);
  }
  // also try explicit (1)
  const alt = path.join(LOG_DIR, 'vspague-client(1).log');
  if (!extracts['vspague-client(1).log']) {
    extracts['vspague-client(1).log'] = extractVspague(alt);
  }

  for (const [name, ex] of Object.entries(extracts)) {
    console.log('\n====', name, 'exists=', ex.exists, 'lines=', (ex.lines || []).length);
    for (const row of ex.lines || []) {
      // skip dense pinpad MLR spam unless key
      if (/commandId:'MLR'/.test(row.text) && !/10100017281506|27322|078|cancel|CKE|CLO|coletaRetorno|servico:|QRCode|perna|Shipay|finaliz/i.test(row.text)) {
        continue;
      }
      console.log(`L${row.n}|${row.text}`);
    }
  }

  const obs = await extractObs();
  console.log('\n==== OBS hits', obs.hits.length, obs.path || '');
  for (const h of obs.hits) console.log(h);

  const db = await extractDb();
  console.log('\n==== DB', JSON.stringify(db, null, 2));
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
