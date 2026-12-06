import { DatabaseSync } from 'node:sqlite';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const db = new DatabaseSync('C:/ProgramData/MercantilFiscal/dados/mercadao.db', { readOnly: true });

const vendaCols = db.prepare('PRAGMA table_info(vendas)').all().map((c) => c.name);
const nfceCols = db.prepare('PRAGMA table_info(nfce_notas)').all().map((c) => c.name);
const nfeCols = db.prepare('PRAGMA table_info(nfe_notas)').all().map((c) => c.name);
const vpCols = db.prepare('PRAGMA table_info(venda_pagamentos)').all().map((c) => c.name);
const audCols = db.prepare('PRAGMA table_info(auditoria)').all().map((c) => c.name);

const v86 = db.prepare('SELECT * FROM vendas WHERE id = 86').get();
const safeVenda = {};
for (const k of Object.keys(v86 || {})) {
  const v = v86[k];
  if (typeof v === 'string' && v.length > 180) safeVenda[k] = `${v.slice(0, 80)}…(len ${v.length})`;
  else safeVenda[k] = v;
}

const nfceFields = ['id', 'venda_id', 'status', 'chave_acesso', 'numero', 'protocolo', 'criado_em', 'origem', 'cStat', 'xMotivo', 'cstat', 'xmotivo']
  .filter((f) => nfceCols.includes(f));
const nfce = nfceFields.length
  ? db.prepare(`SELECT ${nfceFields.join(', ')} FROM nfce_notas WHERE venda_id = 86`).all()
  : [];

const nfeFields = ['id', 'venda_id', 'status', 'chave_acesso', 'numero', 'protocolo', 'criado_em']
  .filter((f) => nfeCols.includes(f));
const nfe = nfeFields.length
  ? db.prepare(`SELECT ${nfeFields.join(', ')} FROM nfe_notas WHERE venda_id = 86`).all()
  : [];

const pags = db.prepare('SELECT * FROM venda_pagamentos WHERE venda_id = 86').all();

let recs = [];
try {
  recs = db.prepare('SELECT * FROM venda_recebimentos WHERE venda_id = 86').all();
} catch (e) {
  recs = { erro: e.message };
}

const aud = db.prepare(`
  SELECT id, modulo, acao, referencia_tipo, referencia_id,
         substr(CAST(detalhes AS TEXT), 1, 400) AS d,
         usuario_nome, criado_em
  FROM auditoria
  WHERE referencia_id IN (86, 14)
     OR (
       detalhes LIKE '%"86"%'
       AND (
         modulo IN ('vendas', 'tef', 'pdv', 'caixa', 'fiscal')
         OR acao LIKE '%cancel%'
         OR acao LIKE '%venda%'
         OR acao LIKE '%tef%'
         OR acao LIKE '%conclu%'
         OR acao LIKE '%aprov%'
       )
     )
  ORDER BY id DESC
  LIMIT 80
`).all();

const audCancel = db.prepare(`
  SELECT id, modulo, acao, referencia_tipo, referencia_id,
         substr(CAST(detalhes AS TEXT), 1, 400) AS d,
         usuario_nome, criado_em
  FROM auditoria
  WHERE referencia_id = 86
     OR (detalhes LIKE '%venda%86%' OR detalhes LIKE '%"venda_id":86%')
  ORDER BY id DESC
  LIMIT 40
`).all();

const logs = db.prepare(`
  SELECT id, tipo, substr(mensagem, 1, 200) AS msg, criado_em
  FROM tef_logs WHERE transacao_id = 14 ORDER BY id
`).all();

const tef14full = db.prepare(`
  SELECT id, venda_id, status, valor, tipo, nsu, autorizacao, bandeira, adquirente,
         provedor, codigo_transacao, criado_em, atualizado_em,
         length(payload_retorno) AS payload_len,
         length(comprovante_cliente) AS comp_cli_len,
         length(comprovante_estabelecimento) AS comp_est_len
  FROM tef_transacoes WHERE id = 14
`).get();

const vendasCanceladas = (() => {
  try {
    return db.prepare(`
      SELECT * FROM vendas_canceladas WHERE venda_id = 86 ORDER BY id DESC LIMIT 10
    `).all();
  } catch (e) {
    return { erro: e.message };
  }
})();

const out = {
  geradoEm: new Date().toISOString(),
  schema: { vendaCols, nfceCols, nfeCols, vpCols, audCols },
  safeVenda,
  tef14full,
  nfce,
  nfe,
  pags,
  recs,
  vendasCanceladas,
  aud,
  audCancel,
  logs
};

fs.writeFileSync(path.join(__dirname, 'AUDIT-DEEP-VENDA86.json'), JSON.stringify(out, null, 2));
console.log(JSON.stringify({
  status: safeVenda.status,
  status_pagamento: safeVenda.status_pagamento,
  cancelada: safeVenda.cancelada,
  tef_transacao_id: safeVenda.tef_transacao_id,
  total: safeVenda.total,
  forma_pagamento: safeVenda.forma_pagamento,
  nfce_count: nfce.length,
  nfe_count: nfe.length,
  pags_count: Array.isArray(pags) ? pags.length : pags,
  recs_count: Array.isArray(recs) ? recs.length : recs,
  canceladas_count: Array.isArray(vendasCanceladas) ? vendasCanceladas.length : vendasCanceladas,
  aud_count: aud.length,
  log_tipos: logs.map((l) => l.tipo),
  aud_acoes: aud.slice(0, 20).map((a) => `${a.id}:${a.modulo}/${a.acao}`)
}, null, 2));
db.close();
