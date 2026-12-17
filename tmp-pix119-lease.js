'use strict';
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync('C:/ProgramData/MercantilFiscal/dados/mercadao.db', { readOnly: true });
const rows = db.prepare(`
  SELECT id, tipo, mensagem, payload, criado_em
  FROM tef_logs
  WHERE id IN (2334, 2335)
`).all();
for (const row of rows) {
  let payload = null;
  try { payload = JSON.parse(row.payload); } catch (_) { payload = row.payload; }
  const lease = payload && payload.aplicado && payload.aplicado.lease ? payload.aplicado.lease : null;
  console.log(JSON.stringify({
    id: row.id,
    criado_em: row.criado_em,
    motivo: payload && payload.motivo,
    adquiridoEm: lease && lease.adquiridoEm,
    liberadoEm: lease && (lease.liberadoEm || lease.atualizadoEm || lease.encerradoEm),
    leaseKeys: lease ? Object.keys(lease) : [],
    payloadKeys: payload ? Object.keys(payload) : []
  }, null, 2));
  if (lease) console.log('LEASE', JSON.stringify(lease, null, 2));
}
db.close();
