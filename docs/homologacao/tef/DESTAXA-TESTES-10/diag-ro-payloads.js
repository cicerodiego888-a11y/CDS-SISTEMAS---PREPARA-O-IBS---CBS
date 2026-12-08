'use strict';

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const OUT = __dirname;
const DB = path.join('C:/ProgramData/MercantilFiscal/dados', 'mercadao.db');
const db = new DatabaseSync(DB, { readOnly: true });

try {
  const rows = db.prepare(`
    SELECT id, status,
           length(payload_retorno) AS len,
           substr(payload_retorno, 1, 48) AS head
    FROM tef_transacoes
    WHERE payload_retorno IS NOT NULL
    ORDER BY id
  `).all();

  const logs = db.prepare(`
    SELECT id, transacao_id, tipo, length(payload) AS len,
           substr(payload, 1, 80) AS head
    FROM tef_logs
    WHERE tipo IN (
      'TEF_RECONCILIACAO_LIBERADA',
      'TEF_RECONCILIACAO_COMMIT_CONFIRMADO',
      'RECONCILIACAO_RESULTADO_TARDIO',
      'RECONCILIACAO_ADMINISTRATIVA_INEXISTENTE'
    )
    ORDER BY id
  `).all();

  const tentativa = db.prepare(`
    SELECT DISTINCT transacao_id
    FROM tef_logs
    WHERE tipo = 'RECONCILIACAO_RESULTADO_TARDIO'
      AND transacao_id IS NOT NULL
    ORDER BY transacao_id
  `).all();

  const finalizadas = db.prepare(`
    SELECT id, status, length(payload_retorno) AS len
    FROM tef_transacoes
    WHERE status IN ('aprovado', 'negado', 'cancelado', 'nao_realizada')
    ORDER BY id
  `).all();

  const out = {
    geradoEm: new Date().toISOString(),
    sprint: 'DESTAXA-TESTES-10',
    payloadsCount: rows.length,
    payloads: rows,
    finalizadasCount: finalizadas.length,
    finalizadasSemPayload: finalizadas.filter((r) => r.len == null).map((r) => r.id),
    evidenciaLogs: logs,
    idsComTentativaReconciliacao: tentativa.map((r) => String(r.transacao_id)),
    tef19: db.prepare(`
      SELECT id, status, tipo, venda_id, nsu, autorizacao,
             length(payload_retorno) AS payloadLen
      FROM tef_transacoes WHERE id = 19
    `).get(),
    tef20: db.prepare(`
      SELECT id, status, tipo, venda_id, nsu, autorizacao,
             length(payload_retorno) AS payloadLen
      FROM tef_transacoes WHERE id = 20
    `).get(),
    pinpad: db.prepare(`
      SELECT id, codigo, porta_com, habilitado, ativo FROM tef_pinpads WHERE id = 1
    `).get()
  };

  fs.writeFileSync(path.join(OUT, 'EVIDENCIA-PAYLOADS-RO.json'), JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
} finally {
  db.close();
}
