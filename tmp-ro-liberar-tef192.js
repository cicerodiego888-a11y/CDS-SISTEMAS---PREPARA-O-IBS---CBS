'use strict';
/**
 * Homologação — encerra TEF 192 (F1/TX_START sem NSU) como nao_realizada.
 * Não chama DLL, não estorna, não cria cobrança.
 */
const path = require('path');
process.chdir(path.join(__dirname));

const { STATUS } = require('./backend/services/tef/tefContrato');
const {
  encerrarPendenciaHostReconciliationLocal
} = require('./backend/services/tef/encerrarPendenciaHostReconciliationLocal');
const sqlite3 = require('sqlite3').verbose();
const DB = 'C:/ProgramData/MercantilFiscal/dados/mercadao.db';

function get(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row || null)));
  });
}

(async () => {
  const out = await encerrarPendenciaHostReconciliationLocal(234);
  console.log('encerrar_venda_234', JSON.stringify(out));

  const db = new sqlite3.Database(DB, sqlite3.OPEN_READONLY);
  try {
    const row = await get(db, `
      SELECT id, venda_id, status, nsu, autorizacao, mensagem_resposta, atualizado_em
      FROM tef_transacoes WHERE id = 192`);
    console.log('tef_192', JSON.stringify(row));
    const pend = await get(db, `
      SELECT COUNT(*) AS c FROM tef_transacoes WHERE status = ?`, [STATUS.PENDENTE]);
    console.log('pendentes', JSON.stringify(pend));
  } finally {
    db.close();
  }
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
