'use strict';
process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';
delete process.env.CDS_TEST_ISOLAR_BANCO;

const { DatabaseSync } = require('node:sqlite');
const tef28 = require('./backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
tef28.limparCaminhoLedgerDeTeste();

const dbPath = 'C:/ProgramData/MercantilFiscal/dados/mercadao.db';

const credito = tef28.prepararSlotParaNovaCobrancaTef28({
  slot_id: 'TEF27-CREDITO',
  confirmacao_manual_operador: true,
  motivo: 'DESTRAVA_CREDITO_138_ORFAO'
});

const debito = tef28.prepararSlotParaNovaCobrancaTef28({
  slot_id: 'TEF27-DEBITO',
  venda_id: 139,
  confirmacao_manual_operador: true,
  motivo: 'DESTRAVA_DEBITO_139_POS_TIMEOUT_AC'
});

const db = new DatabaseSync(dbPath);
const before = db.prepare(
  'SELECT id, venda_id, status, nsu, autorizacao, valor, mensagem_resposta FROM tef_transacoes WHERE id = 99'
).get();

if (before && String(before.status).toLowerCase() === 'pendente') {
  db.prepare(`
    UPDATE tef_transacoes
    SET status = 'timeout',
        nsu = COALESCE(NULLIF(TRIM(nsu), ''), ?),
        autorizacao = COALESCE(NULLIF(TRIM(autorizacao), ''), ?),
        mensagem_resposta = ?,
        atualizado_em = datetime('now','localtime')
    WHERE id = 99 AND status = 'pendente'
  `).run(
    '3349',
    '211139',
    'Destaxa aprovou NSU 3349; CDS nao confirmou continuidade a tempo (cancelado pela AC apos 120s). Reconciliar na Destaxa se necessario.'
  );
}

const tef99 = db.prepare(
  'SELECT id, venda_id, status, nsu, autorizacao, valor, mensagem_resposta FROM tef_transacoes WHERE id = 99'
).get();

const pags = db.prepare(`
  SELECT id, tipo, valor, status, tef_transacao_id
  FROM venda_pagamentos
  WHERE venda_id = 139
  ORDER BY id
`).all();

const venda = db.prepare(
  'SELECT id, status, total, restante FROM vendas WHERE id = 139'
).get();
db.close();

const pos = tef28.inspecionarSessaoTef28();
const resumo = (id) => {
  const s = pos.sessao.slots[id];
  const p = s && s.fases && s.fases.PAGAMENTO;
  return {
    estado: s.estado,
    vendaId: s.vendaId,
    tef: s.tefTransacaoId,
    pag: p && { status: p.status, resultado: p.resultado, permitId: p.permitId }
  };
};

console.log(JSON.stringify({
  credito,
  debito,
  before,
  tef99,
  venda,
  pags,
  slots: {
    debito: resumo('TEF27-DEBITO'),
    credito: resumo('TEF27-CREDITO'),
    pix: resumo('TEF27-PIX')
  }
}, null, 2));
