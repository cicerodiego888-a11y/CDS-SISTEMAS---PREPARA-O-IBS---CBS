'use strict';
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const OBS = path.join(process.env.LOCALAPPDATA || '', 'CDS-SISTEMAS', 'logs', 'destaxa-nativehost-observability.jsonl');
const rl = readline.createInterface({
  input: fs.createReadStream(OBS, { encoding: 'utf8' }),
  crlfDelay: Infinity
});
const hits = [];
rl.on('line', (l) => {
  if (!l) return;
  if (!/2026-12-17T17:1[45]/.test(l) && !/2026-12-17T17:05|2026-12-17T17:06/.test(l)) return;
  if (/TX_FINALIZE|TX_CONTINUE|TX_START|cancelDuranteContinue|abort|190|"transactionId":"190"|confirmacao/.test(l)) {
    hits.push(l.slice(0, 900));
  }
});
rl.on('close', () => {
  console.log('hits', hits.length);
  for (const h of hits) console.log(h + '\n---');
});
