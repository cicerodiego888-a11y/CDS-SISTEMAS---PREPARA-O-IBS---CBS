'use strict';

/**
 * Cancela a venda homologação VND-PIXLOOP-20261208163135 (aguardando TEF).
 * Sem TX_START, TX_CONTINUE, QR ou cobranca.
 */
const {
  cancelarVendaAguardandoTefInterno
} = require('../../../../backend/services/vendas/VendaAguardandoTefService');
const sqlite3 = require('sqlite3').verbose();

const DB = process.env.CDS_DB_PATH || 'C:\\ProgramData\\MercantilFiscal\\dados\\mercadao.db';
const CODIGO = 'VND-PIXLOOP-20261208163135';

function getAsync(sql, params = []) {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(DB, (err) => {
      if (err) return reject(err);
      db.get(sql, params, (e2, row) => {
        db.close(() => (e2 ? reject(e2) : resolve(row || null)));
      });
    });
  });
}

(async () => {
  const venda = await getAsync(
    `SELECT id, codigo, status, status_pagamento, cancelada, tef_transacao_id
     FROM vendas WHERE codigo = ?`,
    [CODIGO]
  );
  if (!venda) {
    console.log(JSON.stringify({ ok: false, codigo: 'VENDA_NAO_ENCONTRADA', alvo: CODIGO }, null, 2));
    process.exit(2);
  }
  console.log(JSON.stringify({ antes: venda }, null, 2));

  const out = await cancelarVendaAguardandoTefInterno({
    vendaId: Number(venda.id),
    motivo: 'PO_CANCELAR_VND_PIXLOOP_20261208163135',
    operador: 'po-cancelamento',
    persistirAuditoria: true
  });

  const depois = await getAsync(
    `SELECT id, codigo, status, status_pagamento, cancelada, tef_transacao_id
     FROM vendas WHERE id = ?`,
    [venda.id]
  );

  const ok = out && (out.ok === true || out.sucesso === true);
  console.log(JSON.stringify({ ok, resultado: out, depois }, null, 2));
  process.exit(ok ? 0 : 2);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
