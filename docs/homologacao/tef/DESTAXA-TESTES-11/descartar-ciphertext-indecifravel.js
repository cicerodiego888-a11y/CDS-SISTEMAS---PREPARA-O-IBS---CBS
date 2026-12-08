'use strict';

/**
 * Após encerrar TEF #1 como nao_realizada, o ciphertext legado ainda gera
 * TEF_EXTERNAL_OPERATION_PAYLOAD_UNREADABLE e bloqueia SECURITY_BOOTSTRAP.
 * Descarta o blob indecifrável (chave antiga / SSD). Sem cobrança.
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
  SELECT id, status, length(payload_retorno) AS plen, idempotency_key
  FROM tef_transacoes WHERE id = ?
`).get(TRANSACAO_ID);

if (!antes) {
  console.error(JSON.stringify({ ok: false, code: 'AUSENTE' }));
  db.close();
  process.exit(1);
}
if (String(antes.status).toLowerCase() !== 'nao_realizada') {
  console.error(JSON.stringify({ ok: false, code: 'STATUS_INESPERADO', status: antes.status }));
  db.close();
  process.exit(1);
}
if (!antes.plen) {
  const evidencia = { ok: true, code: 'JA_SEM_PAYLOAD', antes };
  fs.writeFileSync(path.join(OUT, 'EVIDENCIA-DESCARTAR-CIPHERTEXT.json'), `${JSON.stringify(evidencia, null, 2)}\n`);
  console.log(JSON.stringify(evidencia));
  db.close();
  process.exit(0);
}

const payloadLog = {
  sprint: 'DESTAXA-TESTES-11',
  motivo: 'DESCARTAR_CIPHERTEXT_CHAVE_ANTIGA',
  plenAntes: antes.plen,
  fingerprintNova: 'abfd6c4be7598aa8'
};
const mensagem = 'DESTAXA-TESTES-11: ciphertext TEF #1 indecifravel descartado apos KEY-RECOVERY-04; status permanece nao_realizada.';
const hashIntegridade = crypto.createHash('sha256')
  .update(JSON.stringify({
    transacao_id: TRANSACAO_ID,
    tipo: 'PAYLOAD_CIPHERTEXT_DESCARTADO_KEY_RECOVERY',
    mensagem,
    payload: payloadLog,
    timestamp: Date.now()
  }))
  .digest('hex');

db.exec('BEGIN IMMEDIATE');
try {
  const upd = db.prepare(`
    UPDATE tef_transacoes
    SET payload_retorno = NULL, atualizado_em = datetime('now')
    WHERE id = ? AND status = 'nao_realizada' AND payload_retorno IS NOT NULL
  `).run(TRANSACAO_ID);
  if (upd.changes !== 1) {
    throw Object.assign(new Error('UPDATE payload nao afetou 1 linha'), { code: 'CONCORRENTE' });
  }
  db.prepare(`
    INSERT INTO tef_logs (transacao_id, tipo, mensagem, payload, hash_integridade, criado_em)
    VALUES (?, ?, ?, ?, ?, datetime('now'))
  `).run(
    TRANSACAO_ID,
    'PAYLOAD_CIPHERTEXT_DESCARTADO_KEY_RECOVERY',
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
  SELECT id, status, length(payload_retorno) AS plen, atualizado_em FROM tef_transacoes WHERE id = ?
`).get(TRANSACAO_ID);
db.close();

const evidencia = {
  ok: true,
  code: 'CIPHERTEXT_DESCARTADO',
  antes,
  depois,
  semCobranca: true
};
fs.writeFileSync(path.join(OUT, 'EVIDENCIA-DESCARTAR-CIPHERTEXT.json'), `${JSON.stringify(evidencia, null, 2)}\n`);
console.log(JSON.stringify({ ok: true, code: evidencia.code, plenAntes: antes.plen, plenDepois: depois.plen }, null, 2));
