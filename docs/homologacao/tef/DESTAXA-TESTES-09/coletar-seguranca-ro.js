'use strict';

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const OUT = __dirname;
const DB = path.join('C:/ProgramData/MercantilFiscal/dados', 'mercadao.db');
const db = new DatabaseSync(DB, { readOnly: true });
try {
  const pendentes = db.prepare(`
    SELECT id, status, tipo, venda_id, nsu, autorizacao, idempotency_key, codigo_transacao
    FROM tef_transacoes WHERE status = 'pendente' ORDER BY id
  `).all();
  const out = {
    geradoEm: new Date().toISOString(),
    sprint: 'DESTAXA-TESTES-09',
    readOnly: true,
    pendentes,
    blockedIdentitiesDiagnostico: pendentes.map((p) => ({ transactionId: String(p.id) })),
    securityStateDiagnostico: pendentes.length ? 'BLOCKED' : 'VALIDATED',
    tef19: db.prepare(`SELECT id,status,tipo,venda_id,nsu,autorizacao FROM tef_transacoes WHERE id=19`).get(),
    tef20: db.prepare(`SELECT id,status,tipo,venda_id,nsu,autorizacao FROM tef_transacoes WHERE id=20`).get(),
    pinpad: db.prepare(`SELECT id,codigo,porta_com,habilitado,ativo FROM tef_pinpads WHERE id=1`).get(),
    porStatus: db.prepare(`SELECT status,COUNT(*) n FROM tef_transacoes GROUP BY status`).all(),
    ressalvaTef19: 'erro ≠ reconciliada; sem NSU/auth; não entra em listarTransacoesPendentes',
    keyStoreMeta: (() => {
      const kp = path.join('C:/ProgramData/MercantilFiscal/dados', '.tef-signing-key.v1');
      if (!fs.existsSync(kp)) return { exists: false };
      const raw = JSON.parse(fs.readFileSync(kp, 'utf8'));
      return {
        exists: true,
        algoritmo: raw.algoritmo,
        versao: raw.versao,
        ciphertextLen: raw.ciphertext ? String(raw.ciphertext).length : 0
      };
    })()
  };
  fs.writeFileSync(path.join(OUT, 'EVIDENCIA-SEGURANCA-RO.json'), JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
} finally {
  db.close();
}
