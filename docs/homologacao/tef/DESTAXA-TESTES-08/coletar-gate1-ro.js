'use strict';

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const OUT = __dirname;
const DB = path.join('C:/ProgramData/MercantilFiscal/dados', 'mercadao.db');

const db = new DatabaseSync(DB, { readOnly: true });
try {
  const out = {
    geradoEm: new Date().toISOString(),
    sprint: 'DESTAXA-TESTES-08',
    readOnly: true,
    dbPath: DB,
    pendentes: db.prepare(`
      SELECT id, status, tipo, venda_id, nsu, autorizacao, idempotency_key, codigo_transacao
      FROM tef_transacoes WHERE status = 'pendente' ORDER BY id
    `).all(),
    porStatus: db.prepare(`
      SELECT status, COUNT(*) AS n FROM tef_transacoes GROUP BY status ORDER BY status
    `).all(),
    tef19: db.prepare(`
      SELECT id, status, tipo, venda_id, nsu, autorizacao, atualizado_em
      FROM tef_transacoes WHERE id = 19
    `).get(),
    tef20: db.prepare(`
      SELECT id, status, tipo, venda_id, nsu, autorizacao, atualizado_em
      FROM tef_transacoes WHERE id = 20
    `).get(),
    pinpad: db.prepare(`
      SELECT id, fabricante, modelo, codigo, porta_com, habilitado, ativo, status
      FROM tef_pinpads WHERE id = 1
    `).get(),
    aprovadosOrfaos: db.prepare(`
      SELECT id, status, tipo, venda_id FROM tef_transacoes
      WHERE status = 'aprovado' AND venda_id IS NULL
    `).all(),
    venda105: (() => {
      try {
        return db.prepare(`SELECT id, status, total FROM vendas WHERE id = 105`).get();
      } catch (e) {
        return { erro: e.message };
      }
    })(),
    ressalvaTef19:
      'TEF19 permanece erro/inconclusiva até reconciliação comprovada; sem NSU/auth no CDS'
  };
  out.blockedIdentitiesDiagnostico = out.pendentes.map((p) => ({
    transactionId: String(p.id),
    status: 'pendente'
  }));
  out.securityStateDiagnostico = out.pendentes.length ? 'BLOCKED' : 'VALIDATED';
  fs.writeFileSync(path.join(OUT, 'EVIDENCIA-GATE1-RO.json'), JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
} finally {
  db.close();
}
