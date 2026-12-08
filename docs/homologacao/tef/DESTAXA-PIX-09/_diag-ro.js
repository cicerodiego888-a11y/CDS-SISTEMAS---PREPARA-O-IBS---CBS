'use strict';

const tef28 = require('../../../../backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
const {
  inspecionarGateFinanceiro,
  OPERACOES_REAIS_PERMITIDAS
} = require('../../../../backend/services/tef/destaxa/destaxaConstantes');
const db = require('../../../../backend/database');

function get(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row || null)));
  });
}

function all(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])));
  });
}

(async () => {
  const ledger = tef28.lerLedgerSnapshotReadOnly();
  const sessao = ledger && ledger.sessao;
  const slot = sessao && sessao.slots && sessao.slots['TEF27-PIX'];
  const pag = slot && slot.fases && slot.fases.PAGAMENTO;
  const tefs = await all(
    `SELECT id, venda_id, tipo, valor, status, nsu, autorizacao, codigo_resposta,
            mensagem_resposta, criado_em, atualizado_em
     FROM tef_transacoes
     ORDER BY id DESC LIMIT 8`
  );
  const vendas = await all(
    `SELECT id, codigo, total, status, status_pagamento, cancelada, tef_transacao_id
     FROM vendas WHERE id IN (14,16) OR codigo LIKE 'VND-PIX08%' OR codigo LIKE 'VND-PIX09%'
     ORDER BY id DESC LIMIT 10`
  );
  console.log(JSON.stringify({
    gate: inspecionarGateFinanceiro().habilitado,
    allowlist: OPERACOES_REAIS_PERMITIDAS,
    sessao: sessao ? {
      id: sessao.id,
      status: sessao.status,
      expiraEm: sessao.expiraEm
    } : null,
    slotPix: slot ? {
      estado: slot.estado,
      vendaId: slot.vendaId,
      tefTransacaoId: slot.tefTransacaoId
    } : null,
    permit: pag ? {
      id: pag.permitId,
      status: pag.status,
      consumidoEm: pag.consumidoEm,
      resultado: pag.resultado,
      valorCentavos: pag.valorCentavos
    } : null,
    tefs,
    vendas
  }, null, 2));
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
