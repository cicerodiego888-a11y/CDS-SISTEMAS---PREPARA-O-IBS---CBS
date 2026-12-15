'use strict';
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync('C:/ProgramData/MercantilFiscal/dados/mercadao.db');
const logs = db.prepare(`
  SELECT id, tipo, mensagem, cast(payload as text) AS p, criado_em
  FROM tef_logs
  WHERE transacao_id = 99
  ORDER BY id
`).all();
for (const l of logs) {
  if (l.tipo === 'CICLO_CRT') {
    try {
      const j = JSON.parse(l.p);
      console.log('=== CICLO_CRT ===');
      console.log(JSON.stringify(j.passos, null, 2));
      console.log('continues', j.continues, 'finalizado', j.finalizado);
    } catch (e) {
      console.log(l.p.slice(0, 5000));
    }
    continue;
  }
  console.log(`${l.criado_em} | ${l.tipo} | ${(l.p || '').slice(0, 220)}`);
}
db.close();
