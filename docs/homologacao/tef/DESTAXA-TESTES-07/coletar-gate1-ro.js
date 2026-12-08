'use strict';

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const OUT_DIR = __dirname;
const DB_PATH = path.join('C:/ProgramData/MercantilFiscal/dados', 'mercadao.db');

function main() {
  const db = new DatabaseSync(DB_PATH, { readOnly: true });
  try {
    const pendentes = db.prepare(`
      SELECT id, status, tipo, valor, venda_id, nsu, autorizacao,
             idempotency_key, codigo_transacao, atualizado_em
      FROM tef_transacoes WHERE status = 'pendente' ORDER BY id
    `).all();

    const out = {
      geradoEm: new Date().toISOString(),
      sprint: 'DESTAXA-TESTES-07',
      readOnly: true,
      dbPath: DB_PATH,
      branch: 'main',
      pendentes,
      blockedIdentitiesDiagnostico: pendentes.map((p) => ({
        transactionId: String(p.id),
        status: 'pendente'
      })),
      securityStateDiagnostico: pendentes.length ? 'BLOCKED' : 'VALIDATED',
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
        'status erro ≠ reconciliada; sem NSU/auth; não entra em listarTransacoesPendentes'
    };

    fs.writeFileSync(
      path.join(OUT_DIR, 'EVIDENCIA-GATE1-RO.json'),
      JSON.stringify(out, null, 2),
      'utf8'
    );
    console.log(JSON.stringify(out, null, 2));
  } finally {
    db.close();
  }
}

main();
