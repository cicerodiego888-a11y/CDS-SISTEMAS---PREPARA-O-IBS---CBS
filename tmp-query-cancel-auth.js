'use strict';
const sqlite3 = require('sqlite3');
const db = new sqlite3.Database(
  'C:/ProgramData/MercantilFiscal/dados/mercadao.db',
  sqlite3.OPEN_READONLY
);

function all(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows)));
  });
}

(async () => {
  const aud = await all(`
    SELECT id, usuario_id, usuario_nome, modulo, acao, referencia_tipo, referencia_id,
           detalhes, criado_em
    FROM auditoria
    WHERE acao IN (
      'cancelar_venda', 'cancelar_nfce', 'cancelar_nfce_fechamento',
      'autorizar_cancelamento_nfce', 'autorizar_cancelamento'
    )
    OR (acao LIKE '%cancel%' AND criado_em >= datetime('now', '-2 hours'))
    ORDER BY id DESC
    LIMIT 30
  `);
  console.log('AUD', JSON.stringify(aud, null, 2));

  const users = await all(`
    SELECT id, username, nome, role, perfil FROM usuarios
    WHERE id IN (1, 3, 40) OR role != 'admin'
    ORDER BY id
  `);
  console.log('USERS', JSON.stringify(users, null, 2));

  const perms = await all(`
    SELECT usuario_id, permissao FROM usuario_permissoes
    WHERE permissao IN ('nfe_cancelar', 'cancelar_tef', 'fiscal', 'pdv')
    ORDER BY usuario_id, permissao
  `);
  console.log('PERMS', JSON.stringify(perms, null, 2));

  const vendas = await all(`
    SELECT id, status, cancelada, total, operador_id, data_venda
    FROM vendas
    WHERE cancelada = 1 OR status = 'cancelada'
    ORDER BY id DESC
    LIMIT 5
  `);
  console.log('VENDAS_CANCEL', JSON.stringify(vendas, null, 2));

  db.close();
})().catch((e) => {
  console.error(e);
  db.close();
});
