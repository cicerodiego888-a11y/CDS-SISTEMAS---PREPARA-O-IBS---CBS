'use strict';
const sqlite3 = require('sqlite3').verbose();
const DB = 'C:/ProgramData/MercantilFiscal/dados/mercadao.db';

function run(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function onRun(err) {
      if (err) reject(err);
      else resolve({ changes: this.changes });
    });
  });
}
function get(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row || null)));
  });
}

(async () => {
  const db = new sqlite3.Database(DB);
  try {
    await run(db, 'BEGIN IMMEDIATE');
    const antes = await get(db, `SELECT id,status,nsu,autorizacao,mensagem_resposta FROM tef_transacoes WHERE id=193`);
    console.log('antes', JSON.stringify(antes));
    if (!antes) throw new Error('TEF 193 ausente');
    if (String(antes.status) !== 'pendente') {
      console.log('noop', antes.status);
      await run(db, 'ROLLBACK');
      return;
    }
    if (antes.nsu || antes.autorizacao) throw new Error('TEF 193 tem captura');
    const upd = await run(db, `
      UPDATE tef_transacoes
         SET status='nao_realizada',
             mensagem_resposta=COALESCE(mensagem_resposta,'Timeout/inconclusivo em TX_START'),
             atualizado_em=datetime('now','localtime')
       WHERE id=193 AND status='pendente'
         AND (nsu IS NULL OR TRIM(nsu)='')
         AND (autorizacao IS NULL OR TRIM(autorizacao)='')`);
    if (upd.changes !== 1) throw new Error('UPDATE falhou');
    await run(db, `
      INSERT INTO tef_logs (transacao_id,tipo,mensagem,payload,criado_em)
      VALUES (193,'TIMEOUT_SEM_CAPTURA',
        'Encerramento de pendência Timeout/inconclusivo em TX_START sem NSU/autorização',
        ?, datetime('now','localtime'))`,
    [JSON.stringify({ transacaoId: '193', codigo: 'TIMEOUT_START', motivo: 'Liberacao para reteste Teste 18' })]);
    await run(db, 'COMMIT');
    const depois = await get(db, `SELECT id,status,mensagem_resposta,atualizado_em FROM tef_transacoes WHERE id=193`);
    const pend = await get(db, `SELECT COUNT(*) AS c FROM tef_transacoes WHERE status='pendente'`);
    console.log('depois', JSON.stringify(depois));
    console.log('pendentes', JSON.stringify(pend));
  } catch (e) {
    try { await run(db, 'ROLLBACK'); } catch (_) { /* ignore */ }
    throw e;
  } finally {
    db.close();
  }
})().catch((e) => { console.error(e); process.exit(1); });
