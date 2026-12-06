import { DatabaseSync } from 'node:sqlite';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const db = new DatabaseSync('C:/ProgramData/MercantilFiscal/dados/mercadao.db', { readOnly: true });
const tef = db.prepare(`
  SELECT id, venda_id, status, nsu, autorizacao,
         length(idempotency_key) AS idem_len
  FROM tef_transacoes WHERE id = 13
`).get();
const pend = db.prepare(`SELECT id, status FROM tef_transacoes WHERE lower(status)='pendente'`).all();
const venda = db.prepare(`SELECT id, status, status_pagamento, cancelada FROM vendas WHERE id = 83`).get();
const logs = db.prepare(`
  SELECT id, tipo, substr(mensagem,1,120) AS msg
  FROM tef_logs WHERE transacao_id = 13
  ORDER BY id DESC LIMIT 12
`).all();
db.close();

const out = {
  geradoEm: new Date().toISOString(),
  tef,
  pend,
  venda,
  logs,
  bloqueio: pend.length > 0,
  veredito: (tef?.status === 'nao_realizada' && pend.length === 0)
    ? 'LIBERADO PARA NOVA CRT MANUAL'
    : 'AINDA BLOQUEADO'
};
fs.writeFileSync(path.join(__dirname, 'VERIFY-TEF13-APOS-RECONC.json'), JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));
