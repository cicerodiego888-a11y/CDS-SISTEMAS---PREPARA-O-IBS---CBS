const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const vsDir = 'C:\\VBI\\V$Pague\\Client\\logs';
console.log('==== VS logs dir exists', fs.existsSync(vsDir));
if (fs.existsSync(vsDir)) {
  const files = fs.readdirSync(vsDir)
    .map((n) => {
      const p = path.join(vsDir, n);
      const st = fs.statSync(p);
      return { n, size: st.size, mtime: st.mtime.toISOString() };
    })
    .sort((a, b) => b.mtime.localeCompare(a.mtime))
    .slice(0, 12);
  console.log(JSON.stringify(files, null, 2));
  const main = path.join(vsDir, 'vspague-client.log');
  if (fs.existsSync(main)) {
    const txt = fs.readFileSync(main, 'utf8');
    const lines = txt.split(/\r?\n/);
    console.log('==== VS tail');
    console.log(lines.slice(-40).join('\n'));
  }
}

const obs = path.join(process.env.LOCALAPPDATA, 'CDS-SISTEMAS', 'logs', 'destaxa-nativehost-observability.jsonl');
const ot = fs.readFileSync(obs, 'utf8').trim().split(/\r?\n/);
console.log('==== NH tail');
console.log(ot.slice(-20).join('\n'));

const candidates = [
  'C:\\ProgramData\\MercantilFiscal\\dados\\mercadao.db',
  path.join(__dirname, 'dados', 'mercadao.db'),
  path.join(__dirname, 'database', 'mercadao.db'),
];
for (const dbp of candidates) {
  if (!fs.existsSync(dbp)) continue;
  try {
    const db = new Database(dbp, { readonly: true, fileMustExist: true });
    const tef = db.prepare(`
      SELECT id, venda_id, tipo, valor, status, nsu, codigo_resposta,
             substr(COALESCE(msg,''),1,140) AS msg, criado_em, atualizado_em
      FROM tef_transacoes ORDER BY id DESC LIMIT 4
    `).all();
    const logs = db.prepare(`
      SELECT id, transacao_id, tipo, substr(COALESCE(mensagem,''),1,120) AS mensagem,
             substr(COALESCE(payload,''),1,180) AS payload, criado_em
      FROM tef_logs ORDER BY id DESC LIMIT 8
    `).all();
    console.log('==== DB', dbp);
    console.log(JSON.stringify({ tef, logs }, null, 2));
    db.close();
    break;
  } catch (e) {
    console.log('DB fail', dbp, e.message);
  }
}
