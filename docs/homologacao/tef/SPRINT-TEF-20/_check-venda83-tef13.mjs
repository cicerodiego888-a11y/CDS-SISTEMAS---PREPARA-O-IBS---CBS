'use strict';
import { DatabaseSync } from 'node:sqlite';

const db = new DatabaseSync('C:/ProgramData/MercantilFiscal/dados/mercadao.db', { readOnly: true });

const vCols = db.prepare('PRAGMA table_info(vendas)').all().map((c) => c.name);
const vSelect = [
  'id', 'codigo', 'status', 'status_pagamento', 'total', 'forma_pagamento',
  'tef_transacao_id', 'cancelada', 'created_at', 'updated_at'
].filter((c) => vCols.includes(c));
const venda83 = db.prepare(`SELECT ${vSelect.join(', ')} FROM vendas WHERE id = 83`).get();

const tef13 = db.prepare(`
  SELECT id, venda_id, status, valor, tipo, nsu, autorizacao, provedor,
         codigo_transacao, length(idempotency_key) AS idem_len,
         substr(idempotency_key,1,12) AS idem_prefix,
         length(payload_retorno) AS payload_len, criado_em, atualizado_em
  FROM tef_transacoes WHERE id = 13
`).get();

const logs = (() => {
  try {
    const tables = db.prepare(
      `SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'tef%'`
    ).all().map((r) => r.name);
    const logTable = tables.find((n) => /log/i.test(n));
    if (!logTable) return [];
    const cols = db.prepare(`PRAGMA table_info(${logTable})`).all().map((c) => c.name);
    const colTx = cols.find((c) => /transacao/i.test(c));
    const colTipo = cols.find((c) => /tipo|evento/i.test(c)) || 'tipo';
    const colMsg = cols.find((c) => /mensagem|message/i.test(c));
    if (!colTx) return [];
    return db.prepare(
      `SELECT id, ${colTipo} AS tipo, ${colMsg || "''"} AS mensagem
       FROM ${logTable} WHERE ${colTx} = 13 ORDER BY id`
    ).all();
  } catch (e) {
    return [{ erro: String(e.message || e) }];
  }
})();

const pendentes = db.prepare(
  `SELECT id, venda_id, status FROM tef_transacoes WHERE lower(status)='pendente' ORDER BY id`
).all();

db.close();
console.log(JSON.stringify({
  venda83,
  tef13,
  logsCount: Array.isArray(logs) ? logs.length : 0,
  logsTipos: Array.isArray(logs) ? logs.map((l) => l.tipo) : logs,
  pendentes,
  bloqueioExclusividade: pendentes.length > 0,
  vendaRetiradaDoFluxoHomologacao:
    venda83
    && ['cancelada', 'cancelado'].includes(String(venda83.status || '').toLowerCase())
}, null, 2));
