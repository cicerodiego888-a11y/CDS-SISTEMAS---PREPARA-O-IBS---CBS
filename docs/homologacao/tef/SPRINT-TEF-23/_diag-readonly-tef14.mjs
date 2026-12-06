/** TEF-23 — snapshot READ-ONLY TEF-14 / venda 86 (sem escrita). */
import { DatabaseSync } from 'node:sqlite';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const {
  classificarEstadoFinanceiroTef,
  ESTADOS_FINANCEIROS_CDS
} = require('../../../../backend/services/vendas/VendaTefIntegridadeCancelamento.js');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const db = new DatabaseSync('C:/ProgramData/MercantilFiscal/dados/mercadao.db', { readOnly: true });

const tef14 = db.prepare(`
  SELECT id, venda_id, status, valor, tipo, nsu, autorizacao, bandeira, adquirente, provedor,
         criado_em, atualizado_em
  FROM tef_transacoes WHERE id = 14
`).get();
const venda86 = db.prepare(`
  SELECT id, status, cancelada, status_pagamento, tef_transacao_id, total, data_cancelamento
  FROM vendas WHERE id = 86
`).get();
const cancel = db.prepare(`SELECT * FROM vendas_canceladas WHERE venda_id = 86`).get();
const rec = db.prepare(`
  SELECT id, status, tef_transacao_id, nsu, autorizacao FROM venda_recebimentos WHERE venda_id = 86
`).all();
const tef13 = db.prepare(`SELECT id, status, nsu, autorizacao FROM tef_transacoes WHERE id = 13`).get();
const pend = db.prepare(`SELECT COUNT(*) AS n FROM tef_transacoes WHERE lower(status)='pendente'`).get();

const classif = classificarEstadoFinanceiroTef({ ...tef14, payload_retorno: null });

const out = {
  geradoEm: new Date().toISOString(),
  tef14,
  classif14: {
    estado: classif.estado,
    financialState: classif.financialState,
    permiteCancelamentoComercialSimples: classif.permiteCancelamentoComercialSimples,
    esperado: ESTADOS_FINANCEIROS_CDS.TEF_APROVADA_SEM_ESTORNO
  },
  venda86,
  cancel,
  recebimentos: rec,
  tef13,
  pendentes: pend?.n ?? null,
  evidenciaEstornoExterno: {
    tef14_status_ainda_aprovado: tef14?.status === 'aprovado',
    nsu_preservado: tef14?.nsu === '2904',
    autorizacao_preservada: tef14?.autorizacao === '211139',
    sem_mudanca_nesta_sprint: true
  }
};

fs.writeFileSync(path.join(__dirname, 'DIAG-TEF14-READONLY.json'), JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));
db.close();
