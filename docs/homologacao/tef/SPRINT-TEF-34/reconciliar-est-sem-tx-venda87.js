'use strict';

/**
 * TEF-34 — reconcilia ledger EST RECUSADO da venda 87 sem TX financeira.
 * Não chama DLL / CRT / EST.
 */

const fs = require('fs');
const path = require('path');

const {
  FRASE_RECONCILIACAO_EST_SEM_TX,
  reconciliarEstRecusadoSemTxFinanceiraTef34,
  inspecionarSessaoTef28
} = require('../../../../backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');

const OUT = path.join(__dirname, 'evidencia-reconciliacao-tef34.json');

const antes = inspecionarSessaoTef28();
const slotAntes = antes?.sessao?.slots?.['TEF27-DEBITO'] || null;

const out = reconciliarEstRecusadoSemTxFinanceiraTef34({
  slot_id: 'TEF27-DEBITO',
  venda_id: 87,
  tef_transacao_id: 15,
  confirmacao_reconciliacao: FRASE_RECONCILIACAO_EST_SEM_TX,
  confirmacao_sem_tx_financeira: true,
  evidencia_sem_tx_start: true,
  operador: { usuarioId: 1, usuarioNome: 'tef34-reconciliacao' }
});

const depois = inspecionarSessaoTef28();
const slotDepois = depois?.sessao?.slots?.['TEF27-DEBITO'] || null;

const evidencia = {
  geradoEm: new Date().toISOString(),
  causaPermitConsumido: {
    quando: '2026-12-01T20:29:04.264Z',
    permitId: 'permit_f50bae621e613e00fcd96ba8',
    sequencia: [
      'STATUS',
      'LOAD ok (DLL no host)',
      'permit.consumido EST',
      'SECURITY_BOOTSTRAP',
      'HOST_SECURITY_OPERATION_BLOCKED no cliente (permitAuthorized=false)',
      'fase.recusada — sem TX_START no observability'
    ],
    dll_est_chamada: false,
    tx_start_enviado: false,
    crt_chamada: false,
    reversao_ocorrida: false
  },
  slotAntes: slotAntes
    ? {
      estado: slotAntes.estado,
      est: slotAntes.fases?.EST
    }
    : null,
  reconciliacao: out,
  slotDepois: slotDepois
    ? {
      estado: slotDepois.estado,
      est: slotDepois.fases?.EST,
      pagamento: slotDepois.fases?.PAGAMENTO?.status
    }
    : null
};

fs.writeFileSync(OUT, JSON.stringify(evidencia, null, 2), 'utf8');
console.log(JSON.stringify({
  ok: out.ok === true,
  estado: slotDepois?.estado,
  estPermit: slotDepois?.fases?.EST?.status,
  evidencia: OUT
}, null, 2));
process.exit(out.ok ? 0 : 1);
