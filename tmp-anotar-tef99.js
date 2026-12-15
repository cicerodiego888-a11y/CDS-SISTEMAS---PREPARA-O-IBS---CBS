'use strict';
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync('C:/ProgramData/MercantilFiscal/dados/mercadao.db');
db.prepare(`
  UPDATE tef_transacoes
  SET nsu = COALESCE(NULLIF(TRIM(nsu), ''), '3349'),
      autorizacao = COALESCE(NULLIF(TRIM(autorizacao), ''), '211139'),
      mensagem_resposta = ?,
      atualizado_em = datetime('now', 'localtime')
  WHERE id = 99
`).run(
  'Destaxa mostrou aprovacao NSU 3349/aut 211139; CDS nao confirmou TX_CONTINUE a tempo e Destaxa cancelou pela AC (120s). Tentativa marcada nao_realizada — sem pagamento no CDS. Reconciliar Destaxa se houver captura residual.'
);
console.log(JSON.stringify(
  db.prepare(
    'SELECT id, status, nsu, autorizacao, substr(mensagem_resposta,1,220) msg FROM tef_transacoes WHERE id = 99'
  ).get(),
  null,
  2
));
db.close();
