'use strict';

const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');

function snap(label, dbPath) {
  const out = { label, dbPath, exists: fs.existsSync(dbPath) };
  if (!out.exists) return out;
  const st = fs.statSync(dbPath);
  out.size = st.size;
  out.mtimeUtc = st.mtime.toISOString();
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    out.tefCount = db.prepare('SELECT COUNT(*) AS n FROM tef_transacoes').get().n;
    out.tefPorStatus = db.prepare(
      'SELECT status, COUNT(*) AS n FROM tef_transacoes GROUP BY status ORDER BY status'
    ).all();
    out.tefMinMax = db.prepare(`
      SELECT MIN(id) AS minId, MAX(id) AS maxId,
             MIN(criado_em) AS minCriado, MAX(criado_em) AS maxCriado,
             MAX(atualizado_em) AS maxUpd
      FROM tef_transacoes
    `).get();
    const hasVendas = db.prepare(
      "SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='vendas'"
    ).get().n;
    out.vendaCount = hasVendas
      ? db.prepare('SELECT COUNT(*) AS n FROM vendas').get().n
      : null;
    out.tef19 = db.prepare(
      'SELECT id, status, tipo, venda_id FROM tef_transacoes WHERE id = 19'
    ).get() || null;
    out.tef20 = db.prepare(
      'SELECT id, status, tipo, venda_id FROM tef_transacoes WHERE id = 20'
    ).get() || null;
    const hasPin = db.prepare(
      "SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='tef_pinpads'"
    ).get().n;
    out.pinpad = hasPin
      ? db.prepare(
        'SELECT id, porta_com, habilitado, ativo FROM tef_pinpads ORDER BY id'
      ).all()
      : null;
  } finally {
    db.close();
  }
  return out;
}

const out = {
  geradoEm: new Date().toISOString(),
  sprint: 'DESTAXA-BACKUP-04',
  readOnly: true,
  oficial: snap('oficial-dados', 'C:/ProgramData/MercantilFiscal/dados/mercadao.db'),
  bc: snap('bc-stire', 'C:/ProgramData/MercantilFiscal/dados-bc stire novo/mercadao.db')
};

fs.writeFileSync(
  require('path').join(__dirname, 'EVIDENCIA-DBS-RO.json'),
  JSON.stringify(out, null, 2)
);
process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
