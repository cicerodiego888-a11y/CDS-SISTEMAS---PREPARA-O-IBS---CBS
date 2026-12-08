'use strict';

/**
 * DESTAXA-TESTES-11 — Encerra TEF pendente cujo payload foi cifrado com a chave
 * destruída (SSD / KEY-RECOVERY-04). Sem cobrança, sem FINALIZE DLL, sem inventar NSU.
 * Classificação: nao_realizada + log administrativo. Payload cifrado permanece intacto.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const OUT = __dirname;
const DB_PATH = path.join(
  process.env.ProgramData || 'C:\\ProgramData',
  'MercantilFiscal',
  'dados',
  'mercadao.db'
);
const TRANSACAO_ID = 1;

const db = new DatabaseSync(DB_PATH);
const antes = db.prepare(`
  SELECT id, status, provedor, tipo, valor, venda_id, idempotency_key,
         codigo_transacao, length(payload_retorno) AS plen, criado_em, atualizado_em
  FROM tef_transacoes WHERE id = ?
`).get(TRANSACAO_ID);

if (!antes) {
  console.error(JSON.stringify({ ok: false, code: 'TEF_AUSENTE', id: TRANSACAO_ID }));
  db.close();
  process.exit(1);
}

if (String(antes.status).toLowerCase() !== 'pendente') {
  const evidencia = {
    ok: true,
    code: 'JA_ENCERRADA',
    antes,
    dbPath: DB_PATH
  };
  fs.writeFileSync(
    path.join(OUT, 'EVIDENCIA-ENCERRAR-PENDENTE.json'),
    `${JSON.stringify(evidencia, null, 2)}\n`
  );
  console.log(JSON.stringify(evidencia));
  db.close();
  process.exit(0);
}

const payloadLog = {
  sprint: 'DESTAXA-TESTES-11',
  motivo: 'KEY-RECOVERY-04_PAYLOAD_INDECIFRAVEL',
  fingerprintNova: 'abfd6c4be7598aa8',
  autorizacaoPo: 'CRIAR_NOVA',
  acao: 'marcar_nao_realizada_sem_dll',
  financialState: 'INEXISTENT',
  payloadIndecifravel: true,
  plen: antes.plen,
  idempotency_key: antes.idempotency_key,
  semNsu: true,
  semCobranca: true
};
const mensagem = 'DESTAXA-TESTES-11: pendente legado indecifravel apos KEY-RECOVERY-04; encerrada como nao_realizada/INEXISTENT sem FINALIZE DLL.';
const hashIntegridade = crypto
  .createHash('sha256')
  .update(JSON.stringify({
    transacao_id: TRANSACAO_ID,
    tipo: 'RECONCILIACAO_ADMINISTRATIVA_KEY_RECOVERY',
    mensagem,
    payload: payloadLog,
    timestamp: Date.now()
  }))
  .digest('hex');

db.exec('BEGIN IMMEDIATE');
try {
  const upd = db.prepare(`
    UPDATE tef_transacoes
    SET status = 'nao_realizada', atualizado_em = datetime('now')
    WHERE id = ? AND status = 'pendente'
  `).run(TRANSACAO_ID);
  if (upd.changes !== 1) {
    throw Object.assign(new Error('UPDATE nao afetou 1 linha pendente'), { code: 'CONCORRENTE' });
  }
  db.prepare(`
    INSERT INTO tef_logs (transacao_id, tipo, mensagem, payload, hash_integridade, criado_em)
    VALUES (?, ?, ?, ?, ?, datetime('now'))
  `).run(
    TRANSACAO_ID,
    'RECONCILIACAO_ADMINISTRATIVA_KEY_RECOVERY',
    mensagem,
    JSON.stringify(payloadLog),
    hashIntegridade
  );
  db.exec('COMMIT');
} catch (error) {
  try { db.exec('ROLLBACK'); } catch (_) { /* ignore */ }
  db.close();
  console.error(JSON.stringify({ ok: false, code: error.code || 'FALHA', message: error.message }));
  process.exit(1);
}

const depois = db.prepare(`
  SELECT id, status, tipo, valor, idempotency_key, atualizado_em
  FROM tef_transacoes WHERE id = ?
`).get(TRANSACAO_ID);
const log = db.prepare(`
  SELECT id, tipo, mensagem, criado_em FROM tef_logs
  WHERE transacao_id = ? ORDER BY id DESC LIMIT 1
`).get(TRANSACAO_ID);
db.close();

const evidencia = {
  ok: true,
  code: 'ENCERRADA_NAO_REALIZADA',
  dbPath: DB_PATH,
  antes,
  depois,
  log,
  semCobranca: true,
  semFinalizeDll: true
};
fs.writeFileSync(
  path.join(OUT, 'EVIDENCIA-ENCERRAR-PENDENTE.json'),
  `${JSON.stringify(evidencia, null, 2)}\n`
);
console.log(JSON.stringify({ ok: true, code: evidencia.code, status: depois.status, logId: log?.id }, null, 2));
