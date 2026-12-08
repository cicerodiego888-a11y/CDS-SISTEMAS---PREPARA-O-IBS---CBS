'use strict';
/** DESTAXA-TESTES-12 — somente leitura. Não altera DB. */
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const OUT = __dirname;
const DB_PATH = path.join(
  process.env.ProgramData || 'C:\\ProgramData',
  'MercantilFiscal',
  'dados',
  'mercadao.db'
);

const db = new DatabaseSync(DB_PATH, { readOnly: true });
const tef = db.prepare(`
  SELECT id, status, provedor, tipo, valor, venda_id, idempotency_key, codigo_transacao,
         adquirente, bandeira, nsu, autorizacao,
         CASE WHEN comprovante_cliente IS NULL THEN 0 ELSE length(comprovante_cliente) END AS len_comp_cli,
         CASE WHEN comprovante_estabelecimento IS NULL THEN 0 ELSE length(comprovante_estabelecimento) END AS len_comp_est,
         CASE WHEN payload_retorno IS NULL THEN NULL ELSE length(payload_retorno) END AS plen,
         CASE WHEN payload_retorno IS NULL THEN 0 ELSE 1 END AS tem_payload,
         criado_em, atualizado_em, reversao_executada
  FROM tef_transacoes WHERE id = 1
`).get();

const logs = db.prepare(`
  SELECT id, tipo, mensagem,
         CASE WHEN payload IS NULL THEN NULL ELSE length(payload) END AS plen_log,
         substr(COALESCE(payload,''), 1, 400) AS payload_prefix,
         hash_integridade, criado_em
  FROM tef_logs WHERE transacao_id = 1 ORDER BY id ASC
`).all();

const pendentes = db.prepare(`
  SELECT id, status FROM tef_transacoes WHERE status = 'pendente'
`).all();

const storeMeta = (() => {
  const storePath = path.join(path.dirname(DB_PATH), '.tef-signing-key.v1');
  try {
    const st = fs.statSync(storePath);
    const buf = fs.readFileSync(storePath);
    const crypto = require('crypto');
    return {
      path: storePath,
      bytes: st.size,
      mtime: st.mtime.toISOString(),
      sha256: crypto.createHash('sha256').update(buf).digest('hex')
    };
  } catch (e) {
    return { path: storePath, error: e.message };
  }
})();

const out = {
  sprint: 'DESTAXA-TESTES-12',
  geradoEm: new Date().toISOString(),
  modo: 'READ_ONLY',
  dbPath: DB_PATH,
  tef1: tef,
  logsTef1: logs,
  pendentesCount: pendentes.length,
  pendentes,
  storeAtual: storeMeta,
  nota: 'Sem decrypt de payload; plen/prefix apenas.'
};
fs.writeFileSync(path.join(OUT, 'EVIDENCIA-AUDIT-RO-TEF1.json'), `${JSON.stringify(out, null, 2)}\n`);
console.log(JSON.stringify({
  status: tef?.status,
  plen: tef?.plen,
  nsu: tef?.nsu,
  autorizacao: tef?.autorizacao,
  logs: logs.map((l) => ({ id: l.id, tipo: l.tipo, criado_em: l.criado_em })),
  pendentes: pendentes.length,
  storeSha: storeMeta.sha256
}, null, 2));
db.close();
