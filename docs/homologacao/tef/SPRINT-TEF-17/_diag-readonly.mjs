'use strict';

import fs from 'fs';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';

const ROOT = path.resolve('C:/projetos/CDS-SISTEMAS - PREPARAÇÃO IBS - CBS');
const outDir = path.join(ROOT, 'docs/homologacao/tef/SPRINT-TEF-17');
fs.mkdirSync(outDir, { recursive: true });

const dbPath = 'C:/ProgramData/MercantilFiscal/dados/mercadao.db';
const obsPath = path.join(process.env.LOCALAPPDATA, 'CDS-SISTEMAS/logs/destaxa-nativehost-observability.jsonl');
const vspagueLog = 'C:/VBI/V$Pague/Client/logs/vspague-client.log';

const db = new DatabaseSync(dbPath, { readOnly: true });
const txs = db.prepare(`
  SELECT id, venda_id, tipo, valor, status, provedor, codigo_transacao, idempotency_key,
         nsu, autorizacao, criado_em, atualizado_em, payload_retorno
  FROM tef_transacoes
  ORDER BY id DESC LIMIT 5
`).all();

const vendaCols = db.prepare(`PRAGMA table_info(vendas)`).all().map((c) => c.name);
const vendaSelect = ['id', 'status', 'total', 'forma_pagamento', 'created_at', 'updated_at', 'criado_em', 'atualizado_em']
  .filter((c) => vendaCols.includes(c));
const venda = vendaSelect.length
  ? db.prepare(`SELECT ${vendaSelect.join(', ')} FROM vendas WHERE id = 83`).get()
  : null;

db.close();

function tailLines(file, maxBytes = 3 * 1024 * 1024) {
  if (!fs.existsSync(file)) return { ok: false, lines: [] };
  const st = fs.statSync(file);
  const start = st.size > maxBytes ? st.size - maxBytes : 0;
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.alloc(st.size - start);
  fs.readSync(fd, buf, 0, buf.length, start);
  fs.closeSync(fd);
  return { ok: true, lines: buf.toString('utf8').split(/\r?\n/) };
}

const obs = tailLines(obsPath);
const obsHits = obs.lines.filter((l) =>
  /"transactionId":"13"|TX_START|TX_CONTINUE|bloqueado|PERSISTENCIA|pinpad_ack|continuidade|UNKNOWN|COLETA|DISPLAY|INSIRA|cartao|fingerprint|despacho/i.test(l)
).slice(-120);

const vsp = tailLines(vspagueLog);
const vspHits = vsp.lines.filter((l) => {
  if (!/2026-12-01 11:5[7-9]|2026-12-01 12:0/.test(l)) return false;
  return /TLI|TABELA|Configura|078|78|cart[aã]o|GCR|CKE|DSP|PROCESS|Connect|Desconect|VISA|ELECTRON|pinpad|OPN|TLI|TLE|servico|timeout|erro|ERROR|99/i.test(l);
}).slice(-200);

const sanitizar = (obj) => {
  const s = JSON.stringify(obj);
  return JSON.parse(s
    .replace(/\b\d{13,19}\b/g, '[PAN]')
    .replace(/("idempotency_key"\s*:\s*")[^"]+"/gi, '$1[REDACTED]"')
    .replace(/(senha|password|pin|cvv)\s*[=:]\s*\S+/gi, '$1=[REDACTED]'));
};

const report = sanitizar({
  geradoEm: new Date().toISOString(),
  venda83: venda || null,
  tefRecentes: txs.map((t) => ({
    id: t.id,
    venda_id: t.venda_id,
    tipo: t.tipo,
    valor: t.valor,
    status: t.status,
    provedor: t.provedor,
    codigo_transacao: t.codigo_transacao,
    nsu: t.nsu,
    autorizacao: t.autorizacao,
    criado_em: t.criado_em,
    atualizado_em: t.atualizado_em,
    payload: (() => {
      try { return JSON.parse(t.payload_retorno || '{}'); } catch { return { raw: String(t.payload_retorno || '').slice(0, 500) }; }
    })()
  })),
  observabilityHits: obsHits,
  vspagueHitsCount: vspHits.length,
  vspagueHits: vspHits
});

fs.writeFileSync(path.join(outDir, 'diag-forense.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify({
  out: path.join(outDir, 'diag-forense.json'),
  tefIds: txs.map((t) => t.id),
  venda83: venda?.status || null,
  obsHits: obsHits.length,
  vspHits: vspHits.length
}, null, 2));
