'use strict';

/**
 * Restaura TEF27-PIX após abort Destaxa 09 (confirmação vazia) — sem TX financeira concluída.
 */
const path = require('path');
const ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const tef28 = require(path.join(ROOT, 'backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao'));

const out = tef28.comLockLedgerTef28Central((ledger, ledgerPath) => {
  const sessao = ledger.sessao;
  if (!sessao || !sessao.slots || !sessao.slots['TEF27-PIX']) {
    return { ok: false, codigo: 'SLOT_AUSENTE' };
  }
  const s = sessao.slots['TEF27-PIX'];
  const f = s.fases && s.fases.DEVOLUCAO_PIX;
  if (s.estado !== 'RECUSADO') {
    return { ok: false, codigo: 'NAO_RECUSADO', estado: s.estado };
  }
  if (!f || f.status !== 'CONSUMED') {
    return { ok: false, codigo: 'DEV_NAO_CONSUMED', status: f && f.status };
  }
  const msg = String(f.resultadoMensagem || '');
  if (!/09|Informacao nao recebida|Informação não recebida/i.test(msg)) {
    return { ok: false, codigo: 'CAUSA_NAO_09', msg };
  }

  f.status = 'ISSUED';
  f.consumidoEm = null;
  f.resultado = null;
  f.resultadoEm = null;
  f.resultadoMensagem = null;
  f.bloqueadoMotivo = null;
  s.estado = 'PRONTO_REVERSAO';
  s.proibeChamarEstDestaxa = true;
  s.vendaId = 22;
  s.tefTransacaoId = 10;
  if (!Array.isArray(ledger.eventos)) ledger.eventos = [];
  ledger.eventos.push({
    tipo: 'permit.devolucao_pix.restaurado_pos_09',
    em: new Date().toISOString(),
    slotId: 'TEF27-PIX',
    vendaId: 22,
    tefTransacaoId: 10,
    motivo: 'Abort Destaxa 09 sem TX financeira concluída — reabrir DEVOLUCAO_PIX',
    dll_chamada_financeira: false,
    est_executado: false
  });
  tef28.gravarLedgerTef28Central(ledgerPath, ledger);
  return {
    ok: true,
    estado: s.estado,
    devolucao: f.status,
    vendaId: s.vendaId,
    tefTransacaoId: s.tefTransacaoId
  };
});

console.log(JSON.stringify(out, null, 2));
process.exit(out && out.ok ? 0 : 2);
