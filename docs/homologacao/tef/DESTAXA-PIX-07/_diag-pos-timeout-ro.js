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
  const venda = await get(
    `SELECT id, codigo, total, status, status_pagamento, status_venda,
            forma_pagamento, cancelada, tef_transacao_id
     FROM vendas WHERE id = 14`
  );
  const tefs = await all(
    `SELECT id, venda_id, tipo, valor, status, nsu, autorizacao, codigo_resposta,
            mensagem_resposta, provedor, idempotency_key,
            criado_em, atualizado_em
     FROM tef_transacoes
     ORDER BY id DESC
     LIMIT 12`
  );
  const tefsVenda14 = await all(
    `SELECT id, venda_id, tipo, valor, status, nsu, autorizacao, codigo_resposta,
            mensagem_resposta, provedor, idempotency_key
     FROM tef_transacoes WHERE venda_id = 14 ORDER BY id DESC`
  );
  const recentes = (ledger.eventos || []).slice(-20);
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
      operacao: pag.operacao,
      valorCentavos: pag.valorCentavos
    } : null,
    venda14: venda,
    tefsVenda14,
    tefRecentes: tefs,
    eventosRecentes: recentes.map((e) => ({
      tipo: e.tipo || e.evento,
      em: e.em || e.ts,
      slotId: e.slotId,
      vendaId: e.vendaId,
      permitId: e.permitId,
      tefTransacaoId: e.tefTransacaoId,
      codigo: e.codigo || e.resultado || null
    }))
  }, null, 2));
  process.exit(0);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
