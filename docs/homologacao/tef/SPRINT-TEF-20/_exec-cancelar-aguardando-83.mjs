'use strict';

/**
 * Mesmo UPDATE de VendaAguardandoTefService.cancelarAguardandoPorRecusa
 * (POST /vendas/:id/cancelar-aguardando-tef).
 * Soft-cancel da venda; não toca tef_transacoes.
 */

import { DatabaseSync } from 'node:sqlite';
import fs from 'fs';
import path from 'path';

const outDir = path.resolve(
  'C:/projetos/CDS-SISTEMAS - PREPARAÇÃO IBS - CBS/docs/homologacao/tef/SPRINT-TEF-20'
);
const dbPath = 'C:/ProgramData/MercantilFiscal/dados/mercadao.db';
const STATUS_AGUARDANDO = 'aguardando_pagamento';
const VENDA_ID = 83;

const db = new DatabaseSync(dbPath);

const antes = db.prepare(`
  SELECT id, status, status_pagamento, cancelada, tef_transacao_id
  FROM vendas WHERE id = ?
`).get(VENDA_ID);

const tefAntes = db.prepare(`
  SELECT id, venda_id, status, nsu, autorizacao,
         length(idempotency_key) AS idem_len, length(payload_retorno) AS payload_len
  FROM tef_transacoes WHERE id = 13
`).get();

if (!antes) {
  db.close();
  throw new Error('Venda 83 não encontrada');
}

const elegivel = String(antes.status) === STATUS_AGUARDANDO
  || String(antes.status_pagamento) === STATUS_AGUARDANDO;

let changes = 0;
if (elegivel) {
  const info = db.prepare(`
    UPDATE vendas
    SET status = 'cancelada',
        status_pagamento = 'cancelada'
    WHERE id = ? AND (status = ? OR status_pagamento = ?)
  `).run(VENDA_ID, STATUS_AGUARDANDO, STATUS_AGUARDANDO);
  changes = info.changes;
}

const depois = db.prepare(`
  SELECT id, status, status_pagamento, cancelada, tef_transacao_id
  FROM vendas WHERE id = ?
`).get(VENDA_ID);

const tefDepois = db.prepare(`
  SELECT id, venda_id, status, nsu, autorizacao,
         length(idempotency_key) AS idem_len, length(payload_retorno) AS payload_len
  FROM tef_transacoes WHERE id = 13
`).get();

const pendentes = db.prepare(
  `SELECT id, venda_id, status FROM tef_transacoes WHERE lower(status)='pendente'`
).all();

db.close();

const out = {
  geradoEm: new Date().toISOString(),
  procedimento: 'cancelarAguardandoPorRecusa (UPDATE vendas only)',
  vendaId: VENDA_ID,
  elegivel,
  changes,
  antes,
  depois,
  tef13: {
    antes: tefAntes,
    depois: tefDepois,
    preservada: JSON.stringify(tefAntes) === JSON.stringify(tefDepois)
  },
  pendentes,
  bloqueioExclusividade: pendentes.length > 0,
  crtExecutado: false
};

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(
  path.join(outDir, 'EXEC-CANCELAR-AGUARDANDO-83.json'),
  JSON.stringify(out, null, 2),
  'utf8'
);

console.log(JSON.stringify({
  changes,
  elegivel,
  vendaDepois: depois,
  tefPreservada: out.tef13.preservada,
  bloqueioExclusividade: out.bloqueioExclusividade,
  pendentes
}, null, 2));
