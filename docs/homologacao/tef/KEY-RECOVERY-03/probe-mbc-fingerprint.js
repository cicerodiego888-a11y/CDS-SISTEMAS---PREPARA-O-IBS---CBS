'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const EXPECT_FP = '1c6d56245ac4e501';
const candidates = [
  'C:\\ProgramData\\MercantilFiscal\\dados-bc stire novo\\mbc-secret-store.key',
  'C:\\ProgramData\\MercantilFiscal\\dados\\mbc-secret-store.key'
];

function fingerprintHexKey(raw) {
  const t = String(raw || '').trim();
  if (!/^[a-f0-9]{64}$/i.test(t)) {
    return { ok: false, reason: 'formato-nao-64hex', len: t.length };
  }
  const fp = crypto.createHash('sha256').update(Buffer.from(t, 'hex')).digest('hex').slice(0, 16);
  return { ok: true, fingerprint: fp, match: fp === EXPECT_FP };
}

const out = { sprint: 'KEY-RECOVERY-03', expectFingerprint: EXPECT_FP, candidatos: [] };
for (const p of candidates) {
  const item = { path: p, exists: fs.existsSync(p) };
  if (!item.exists) {
    out.candidatos.push(item);
    continue;
  }
  const st = fs.statSync(p);
  item.size = st.size;
  item.mtimeUtc = st.mtime.toISOString();
  item.fileSha256 = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
  const raw = fs.readFileSync(p, 'utf8');
  item.vinculo = fingerprintHexKey(raw);
  out.candidatos.push(item);
}
fs.writeFileSync(
  path.join('docs', 'homologacao', 'tef', 'KEY-RECOVERY-03', 'EVIDENCIA-VINCULO-MBC.json'),
  JSON.stringify(out, null, 2)
);
process.stdout.write(JSON.stringify(out, null, 2) + '\n');
