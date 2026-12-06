/**
 * TEF-22 — Auditoria READ-ONLY venda 86 / TEF 14.
 * Somente SELECT. Não altera banco.
 */
import { DatabaseSync } from 'node:sqlite';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DB = 'C:/ProgramData/MercantilFiscal/dados/mercadao.db';
const db = new DatabaseSync(DB, { readOnly: true });

function cols(table) {
  return db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
}

function pick(row, names) {
  if (!row) return null;
  const out = {};
  for (const n of names) {
    if (Object.prototype.hasOwnProperty.call(row, n)) out[n] = row[n];
  }
  return out;
}

const vendaCols = cols('vendas');
const tefCols = cols('tef_transacoes');
const logCols = cols('tef_logs');

const vendaSelect = [
  'id', 'status', 'status_pagamento', 'status_venda', 'total', 'forma_pagamento',
  'cancelada', 'tef_transacao_id', 'origem', 'data_venda', 'caixa_id',
  'cliente_id', 'usuario_id', 'criado_em', 'atualizado_em',
  'nfce_numero', 'nfce_chave', 'chave_acesso', 'protocolo', 'numero_nfce',
  'status_fiscal', 'documento_fiscal_status', 'aguardando_documento_fiscal',
  'tipo_venda', 'prestacao_realizada'
].filter((c) => vendaCols.includes(c));

const tefSelect = [
  'id', 'venda_id', 'tipo', 'valor', 'parcelas', 'status', 'provedor',
  'nsu', 'autorizacao', 'bandeira', 'adquirente', 'codigo_transacao',
  'idempotency_key', 'comprovante_cliente', 'comprovante_estabelecimento',
  'nfce_numero', 'nfce_chave', 'criado_em', 'atualizado_em',
  'length(payload_retorno) AS payload_len',
  'length(idempotency_key) AS idem_len'
].filter((c) => {
  if (c.includes(' AS ')) return true;
  return tefCols.includes(c);
});

const venda86 = db.prepare(
  `SELECT ${vendaSelect.join(', ')} FROM vendas WHERE id = 86`
).get();

const tef14 = db.prepare(
  `SELECT ${tefSelect.join(', ')} FROM tef_transacoes WHERE id = 14`
).get();

const tef13 = db.prepare(`
  SELECT id, venda_id, status, nsu, autorizacao, valor, tipo, provedor
  FROM tef_transacoes WHERE id = 13
`).get();

const tefsDaVenda86 = db.prepare(`
  SELECT id, status, valor, tipo, nsu, autorizacao, bandeira, adquirente, criado_em
  FROM tef_transacoes WHERE venda_id = 86 ORDER BY id
`).all();

const pendentes = db.prepare(`
  SELECT id, venda_id, status, valor, tipo, provedor
  FROM tef_transacoes WHERE lower(status) = 'pendente' ORDER BY id
`).all();

const vendaPorTef14 = tef14?.venda_id != null
  ? db.prepare(`SELECT id, status, status_pagamento, tef_transacao_id, total, cancelada FROM vendas WHERE id = ?`).get(tef14.venda_id)
  : null;

const pagamentos86 = (() => {
  try {
    return db.prepare(`
      SELECT id, venda_id, forma_pagamento, valor, status, nsu, autorizacao, bandeira, adquirente, tef_transacao_id, criado_em
      FROM venda_pagamentos WHERE venda_id = 86 ORDER BY id
    `).all();
  } catch (e) {
    return { erro: String(e.message) };
  }
})();

const recebimentos86 = (() => {
  try {
    const c = cols('venda_recebimentos');
    const fields = ['id', 'venda_id', 'forma_pagamento', 'valor', 'status', 'nsu', 'autorizacao', 'bandeira', 'tef_transacao_id', 'criado_em']
      .filter((f) => c.includes(f));
    if (!fields.length) return [];
    return db.prepare(`SELECT ${fields.join(', ')} FROM venda_recebimentos WHERE venda_id = 86 ORDER BY id`).all();
  } catch (e) {
    return { erro: String(e.message) };
  }
})();

const nfce86 = (() => {
  try {
    const c = cols('nfce_notas');
    const fields = ['id', 'venda_id', 'status', 'chave_acesso', 'numero', 'protocolo', 'created_at', 'origem']
      .filter((f) => c.includes(f));
    return db.prepare(`SELECT ${fields.join(', ')} FROM nfce_notas WHERE venda_id = 86 ORDER BY id`).all();
  } catch (e) {
    return { erro: String(e.message) };
  }
})();

const nfe86 = (() => {
  try {
    const c = cols('nfe_notas');
    const fields = ['id', 'venda_id', 'status', 'chave_acesso', 'numero', 'protocolo', 'created_at']
      .filter((f) => c.includes(f));
    return db.prepare(`SELECT ${fields.join(', ')} FROM nfe_notas WHERE venda_id = 86 ORDER BY id`).all();
  } catch (e) {
    return { erro: String(e.message) };
  }
})();

const fechamentos86 = (() => {
  try {
    const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name LIKE '%fechamento%'`).all();
    return { tables: tables.map((t) => t.name) };
  } catch (e) {
    return { erro: String(e.message) };
  }
})();

const logsTef14 = db.prepare(`
  SELECT id, tipo, substr(mensagem, 1, 160) AS msg, criado_em
  FROM tef_logs WHERE transacao_id = 14 ORDER BY id ASC
`).all();

const logsTef13 = db.prepare(`
  SELECT id, tipo, substr(mensagem, 1, 120) AS msg, criado_em
  FROM tef_logs WHERE transacao_id = 13 AND tipo LIKE '%RECONCILIACAO%' ORDER BY id DESC LIMIT 6
`).all();

const auditoria86 = (() => {
  try {
    return db.prepare(`
      SELECT id, modulo, acao, referencia_tipo, referencia_id,
             substr(CAST(detalhes AS TEXT), 1, 240) AS detalhes,
             usuario_nome, criado_em
      FROM auditoria
      WHERE (referencia_tipo LIKE '%venda%' AND referencia_id = 86)
         OR (referencia_tipo LIKE '%tef%' AND referencia_id = 14)
         OR (detalhes LIKE '%venda%86%' OR detalhes LIKE '%"venda_id":86%' OR detalhes LIKE '%transacao%14%')
      ORDER BY id DESC LIMIT 40
    `).all();
  } catch (e) {
    return { erro: String(e.message) };
  }
})();

const auditoriaConclusao = (() => {
  try {
    return db.prepare(`
      SELECT id, modulo, acao, referencia_tipo, referencia_id,
             substr(CAST(detalhes AS TEXT), 1, 300) AS detalhes,
             usuario_nome, criado_em
      FROM auditoria
      WHERE modulo IN ('tef', 'vendas', 'pdv', 'caixa', 'fiscal')
        AND (
          acao LIKE '%conclu%' OR acao LIKE '%aprov%' OR acao LIKE '%tef%'
          OR acao LIKE '%pagamento%' OR acao LIKE '%venda%'
          OR referencia_id IN (86, 14)
        )
      ORDER BY id DESC LIMIT 50
    `).all();
  } catch (e) {
    return { erro: String(e.message) };
  }
})();

const itens86 = (() => {
  try {
    return db.prepare(`
      SELECT id, venda_id, produto_id, quantidade, preco_unitario, subtotal, nome_produto
      FROM vendas_itens WHERE venda_id = 86 ORDER BY id
    `).all();
  } catch (e) {
    return { erro: String(e.message) };
  }
})();

// --- avaliações ---
const checks = [];

function check(id, ok, evidencia, nota) {
  checks.push({ id, ok: ok === true, evidencia, nota: nota || null });
}

check(
  'V1_venda_86_existe',
  Boolean(venda86),
  venda86 ? pick(venda86, ['id', 'status', 'status_pagamento', 'total', 'forma_pagamento', 'tef_transacao_id', 'cancelada']) : null
);

check(
  'T1_tef_14_existe',
  Boolean(tef14),
  tef14 ? pick(tef14, ['id', 'venda_id', 'status', 'valor', 'tipo', 'nsu', 'autorizacao', 'bandeira', 'adquirente']) : null
);

const statusAprovado = String(tef14?.status || '').toLowerCase() === 'aprovado';
check('T2_tef14_status_aprovado', statusAprovado, { status: tef14?.status ?? null });

const vinculoTefParaVenda = Number(tef14?.venda_id) === 86;
const vinculoVendaParaTef = Number(venda86?.tef_transacao_id) === 14;
check('V2_vinculo_tef_para_venda', vinculoTefParaVenda, { tef14_venda_id: tef14?.venda_id ?? null });
check('V3_vinculo_venda_para_tef', vinculoVendaParaTef, { venda86_tef_transacao_id: venda86?.tef_transacao_id ?? null },
  vinculoVendaParaTef ? null : 'Campo vendas.tef_transacao_id pode não espelhar TEF 14');

const valorOk = Number(tef14?.valor) === 1 || Number(tef14?.valor) === 1.0;
const totalVendaOk = Number(venda86?.total) === 1 || Number(venda86?.total) === 1.0;
const tipoDebito = ['cartao_debito', 'debito', 'débito'].includes(String(tef14?.tipo || '').toLowerCase())
  || String(venda86?.forma_pagamento || '').toLowerCase().includes('debito');
const nsuOk = String(tef14?.nsu || '') === '2904';
const autOk = String(tef14?.autorizacao || '') === '211139';
check('T3_valor_1', valorOk && totalVendaOk, { tef_valor: tef14?.valor, venda_total: venda86?.total });
check('T4_modalidade_debito', tipoDebito, { tef_tipo: tef14?.tipo, venda_forma: venda86?.forma_pagamento });
check('T5_nsu_2904', nsuOk, { nsu: tef14?.nsu ?? null });
check('T6_autorizacao_211139', autOk, { autorizacao: tef14?.autorizacao ?? null });

const tefsAprovadas = (tefsDaVenda86 || []).filter((t) => String(t.status).toLowerCase() === 'aprovado');
const semDuplicidade = tefsDaVenda86.length === 1 && tefsAprovadas.length === 1 && tefsAprovadas[0].id === 14;
check('T7_sem_duplicidade_tef_venda86', semDuplicidade, {
  tefsDaVenda86,
  count: tefsDaVenda86.length,
  aprovadas: tefsAprovadas.length
});

const tef13Ok = tef13
  && String(tef13.status).toLowerCase() === 'nao_realizada'
  && tef13.nsu == null
  && tef13.autorizacao == null;
check('T8_tef13_nao_realizada', tef13Ok, tef13);

const pendOk = pendentes.length === 0;
check('T9_pendencias_zero', pendOk, { quantidade: pendentes.length, pendentes });

const aguardandoFiscalHints = [
  venda86?.status,
  venda86?.status_venda,
  venda86?.status_pagamento,
  venda86?.status_fiscal,
  venda86?.documento_fiscal_status
].map((v) => String(v || '').toLowerCase());
const pareceAguardandoFiscal = aguardandoFiscalHints.some((s) =>
  s.includes('aguard') || s.includes('fiscal') || s.includes('documento') || s === 'paga' || s === 'concluida' || s === 'concluída' || s === 'finalizada'
);
const semNfce = Array.isArray(nfce86) && nfce86.length === 0;
const semNfe = Array.isArray(nfe86) && nfe86.length === 0;
const semChaveFiscalNaVenda = !venda86?.nfce_chave && !venda86?.chave_acesso && !venda86?.numero_nfce && !venda86?.nfce_numero;
check('F1_sem_documento_fiscal_emitido', semNfce && semNfe && semChaveFiscalNaVenda, {
  nfce_count: Array.isArray(nfce86) ? nfce86.length : nfce86,
  nfe_count: Array.isArray(nfe86) ? nfe86.length : nfe86,
  venda_fiscal_fields: pick(venda86 || {}, ['nfce_numero', 'nfce_chave', 'chave_acesso', 'numero_nfce', 'protocolo', 'status_fiscal'])
});
check('F2_estado_comercial_pos_tef', Boolean(venda86) && String(venda86.cancelada) !== '1' && Number(venda86.cancelada) !== 1, {
  status: venda86?.status,
  status_pagamento: venda86?.status_pagamento,
  status_venda: venda86?.status_venda,
  cancelada: venda86?.cancelada,
  hints: aguardandoFiscalHints,
  pareceAguardandoFiscal
});

const temLogAprovacao = logsTef14.some((l) =>
  /APROV|SUCESSO|FINALIZ|CONCLU|COMERCIAL|CONFIRMED_SUCCESS|RETORNO/i.test(`${l.tipo} ${l.msg}`)
);
check('A1_logs_tef14_presentes', logsTef14.length > 0 && temLogAprovacao, {
  qtd: logsTef14.length,
  tipos: logsTef14.map((l) => l.tipo)
});

const essenciaisFinanceirosOk = checks
  .filter((c) => ['V1_venda_86_existe', 'T1_tef_14_existe', 'T2_tef14_status_aprovado', 'V2_vinculo_tef_para_venda',
    'T3_valor_1', 'T4_modalidade_debito', 'T5_nsu_2904', 'T6_autorizacao_211139',
    'T7_sem_duplicidade_tef_venda86', 'T8_tef13_nao_realizada', 'T9_pendencias_zero',
    'F1_sem_documento_fiscal_emitido'].includes(c.id))
  .every((c) => c.ok);
const essenciaisOk = essenciaisFinanceirosOk && checks.find((c) => c.id === 'F2_estado_comercial_pos_tef')?.ok === true;

const out = {
  geradoEm: new Date().toISOString(),
  sprint: 'TEF-22',
  modo: 'READ_ONLY',
  db: DB,
  schema: {
    vendaColsSample: vendaCols.slice(0, 40),
    tefColsSample: tefCols.slice(0, 40),
    logCols
  },
  snapshots: {
    venda86,
    tef14: tef14 ? { ...tef14, idempotency_key: tef14.idempotency_key ? `${String(tef14.idempotency_key).slice(0, 12)}…` : null } : null,
    tef13,
    tefsDaVenda86,
    pendentes,
    vendaPorTef14,
    pagamentos86,
    recebimentos86,
    nfce86,
    nfe86,
    itens86,
    fechamentos86,
    logsTef14,
    logsTef13Recentes: logsTef13,
    auditoria86,
    auditoriaConclusao: Array.isArray(auditoriaConclusao)
      ? auditoriaConclusao.slice(0, 25)
      : auditoriaConclusao
  },
  checks,
  conclusao: {
    essenciaisFinanceirosOk,
    essenciaisOk,
    veredito: essenciaisOk
      ? 'CONSISTENTE — venda 86 / TEF 14 alinhadas; TEF-13 preservada; sem pendência; sem documento fiscal emitido'
      : (essenciaisFinanceirosOk
        ? 'FINANCEIRO TEF OK · COMERCIAL DIVERGENTE (venda não aguarda fiscal) — não declarar homologação completa'
        : 'INCONCLUSIVO OU DIVERGENTE — não declarar homologação completa'),
    observacoes: [
      vinculoVendaParaTef ? null : 'Verificar se o vínculo inverso vendas.tef_transacao_id=14 é obrigatório no contrato comercial atual',
      Number(venda86?.cancelada) === 1
        ? `Venda 86 cancelada em ${venda86?.data_cancelamento || 'data não lida'} — não está aguardando documento fiscal`
        : null,
      'Auditoria não emite juízo de homologação Destaxa completa; apenas persistência/consistência local pós-CRT'
    ].filter(Boolean)
  }
};

fs.writeFileSync(path.join(__dirname, 'AUDIT-VENDA86-TEF14.json'), JSON.stringify(out, null, 2), 'utf8');
console.log(JSON.stringify({
  veredito: out.conclusao.veredito,
  essenciaisOk,
  checks: checks.map((c) => ({ id: c.id, ok: c.ok })),
  venda86: pick(venda86 || {}, ['id', 'status', 'status_pagamento', 'total', 'forma_pagamento', 'tef_transacao_id', 'cancelada']),
  tef14: pick(tef14 || {}, ['id', 'venda_id', 'status', 'valor', 'tipo', 'nsu', 'autorizacao', 'bandeira', 'adquirente']),
  tef13: tef13,
  pendentes: pendentes.length,
  nfce: Array.isArray(nfce86) ? nfce86.length : nfce86,
  logsTef14: logsTef14.length
}, null, 2));

db.close();
