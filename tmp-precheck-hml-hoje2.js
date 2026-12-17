'use strict';
const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3');

function all(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows)));
  });
}

(async () => {
  const candidates = [
    path.join(process.env.LOCALAPPDATA || '', 'CDS-SISTEMAS', 'tef', 'destaxa-homologacao-tef28.json'),
    path.join(process.env.APPDATA || '', 'CDS-SISTEMAS', 'tef', 'destaxa-homologacao-tef28.json'),
    path.join(process.env.PROGRAMDATA || '', 'CDS-SISTEMAS', 'tef', 'destaxa-homologacao-tef28.json')
  ];
  const ledgers = candidates.map((p) => {
    const existe = fs.existsSync(p);
    if (!existe) return { path: p, existe: false };
    const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
    const s = parsed.sessao || null;
    return {
      path: p,
      existe: true,
      sessaoStatus: s?.status || null,
      expiraEm: s?.expiraEm || null,
      slots: s?.slots
        ? Object.fromEntries(Object.entries(s.slots).map(([k, v]) => [k, {
          estado: v.estado,
          pagamento: v.fases?.PAGAMENTO?.status || null,
          resultado: v.fases?.PAGAMENTO?.resultado || null
        }]))
        : null
    };
  });

  const db = new sqlite3.Database(
    'C:/ProgramData/MercantilFiscal/dados/mercadao.db',
    sqlite3.OPEN_READONLY
  );
  const cfg = await all(db, 'SELECT * FROM tef_configuracao LIMIT 3');
  const pin = await all(db, 'SELECT * FROM tef_pinpads');
  const srv = await all(db, 'SELECT * FROM tef_servidores');
  const tefsPend = await all(
    db,
    `SELECT id, venda_id, tipo, status, valor, nsu FROM tef_transacoes
     WHERE status IN ('pendente','processando') OR venda_id IS NULL
     ORDER BY id DESC LIMIT 20`
  );
  const vendasAndamento = await all(
    db,
    `SELECT id, status, status_pagamento, total FROM vendas
     WHERE status IN ('aguardando_pagamento','aberta','pendente')
     ORDER BY id DESC LIMIT 20`
  );
  console.log(JSON.stringify({
    LOCALAPPDATA: process.env.LOCALAPPDATA,
    ledgers,
    cfg: cfg.map((c) => ({
      id: c.id,
      provedor: c.provedor || c.tef_provedor,
      ambiente: c.ambiente,
      pinpad_habilitado: c.pinpad_habilitado,
      porta_com: c.porta_com,
      pinpad_modelo: c.pinpad_modelo || c.pinpad_codigo
    })),
    pin,
    srv,
    tefsPend,
    vendasAndamento
  }, null, 2));
  db.close();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
