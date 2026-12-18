'use strict';
const fs = require('fs');
const path = require('path');
const LOG = path.join('C:\\VBI', 'V$Pague', 'Client', 'logs', 'vspague-client.log');
const lines = fs.readFileSync(LOG, 'utf8').split(/\r?\n/);

// Print full timeline for both sequentials and any 078/cancel/finalize/CLO today
const interesting = [];
for (let i = 0; i < lines.length; i++) {
  const l = lines[i] || '';
  if (!l) continue;
  if (!/2026-12-17/.test(l) && !interesting.length) continue;
  if (/10100017281503|10100017281506|27321|27322|078|coletaRetorno:9|servico:finalizar|FINALIZE|cancel|Cancel|CLO|CKE|QRCode|aprovada|interrompida|abort/i.test(l)
    || /perna:|Digital Pagar|Shipay|coletaMensagem/i.test(l)) {
    interesting.push({ i: i + 1, l: l.slice(0, 1200) });
  }
}
for (const h of interesting) console.log(`L${h.i}|${h.l}`);

// Also dump lines 300-379 fully (later session)
console.log('\n--- TAIL 300+ ---');
for (let i = 299; i < lines.length; i++) {
  if (lines[i]) console.log(`L${i + 1}|${lines[i].slice(0, 1200)}`);
}
