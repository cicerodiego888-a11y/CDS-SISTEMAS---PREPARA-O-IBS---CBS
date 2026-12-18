'use strict';
const fs = require('fs');
const path = require('path');
const readline = require('readline');

const VSP = path.join('C:\\VBI', 'V$Pague', 'Client', 'logs', 'vspague-client.log');
const OBS = path.join(process.env.LOCALAPPDATA || '', 'CDS-SISTEMAS', 'logs', 'destaxa-nativehost-observability.jsonl');

const lines = fs.readFileSync(VSP, 'utf8').split(/\r?\n/);
console.log('=== VSPAGUE 14:15 session (lines 250-379) ===');
for (let i = 249; i < lines.length; i++) {
  if (lines[i]) console.log(`L${i + 1}|${lines[i].slice(0, 1500)}`);
}

console.log('\n=== OBSERVABILITY matches ===');
async function scanObs() {
  if (!fs.existsSync(OBS)) {
    console.log('missing', OBS);
    return;
  }
  const rl = readline.createInterface({ input: fs.createReadStream(OBS, { encoding: 'utf8' }), crlfDelay: Infinity });
  const keys = /2026-12-17T17:0[56]|2026-12-17T17:1[45]|TX_FINALIZE|abort|cancelDuranteContinue|101000172815|27321|"transactionId":"189"|"transactionId":"190"|FINALIZE|confirmacao.:9|coletaRetorno/;
  let n = 0;
  const hits = [];
  for await (const line of rl) {
    n++;
    if (!line) continue;
    if (!keys.test(line) && !/17:05:|17:06:|17:15:/.test(line)) continue;
    if (/registradoEm":"2026-12-17T17:(05|06|15)/.test(line)
      || /TX_FINALIZE|cancelDuranteContinue|abortPinpad|confirmacao.:\s*9/.test(line)
      || /"transactionId":"19[0]|27321|101000172815/.test(line)) {
      hits.push(line.slice(0, 900));
      if (hits.length >= 80) break;
    }
  }
  console.log('scannedApproxLines', n, 'hits', hits.length);
  for (const h of hits) console.log(h);
}
scanObs().catch((e) => { console.error(e); process.exit(1); });
