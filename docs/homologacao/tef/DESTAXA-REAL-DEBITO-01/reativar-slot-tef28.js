'use strict';

/**
 * DESTAXA-REAL-DEBITO-01 — libera slot TEF27-DEBITO acoplado à venda #6.
 * Fluxo oficial TEF-58: encerrar sessão ATIVA → ativar nova (sem DLL/venda).
 */
const fs = require('fs');
const path = require('path');

process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';

const tef28 = require('../../../../backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
const {
  reativarSessaoHomologacaoTef58
} = require('../../../../backend/services/tef/destaxa/destaxaHomologacaoTef58Reativacao');
const { inspecionarGateFinanceiro } = require('../../../../backend/services/tef/destaxa/destaxaConstantes');

const OUT = path.join(__dirname, 'EVIDENCIA-REATIVACAO-SLOT.json');

function resumirDebito(sessao) {
  const slot = sessao && sessao.slots ? sessao.slots['TEF27-DEBITO'] : null;
  if (!slot) return null;
  const pag = slot.fases && slot.fases.PAGAMENTO ? slot.fases.PAGAMENTO : null;
  return {
    estado: slot.estado,
    vendaId: slot.vendaId,
    tefTransacaoId: slot.tefTransacaoId,
    permitId: pag && pag.permitId,
    permitStatus: pag && pag.status
  };
}

const antes = tef28.inspecionarSessaoTef28();
const evidencia = {
  registradoEm: new Date().toISOString(),
  sprint: 'DESTAXA-REAL-DEBITO-01',
  motivo: 'Slot TEF27-DEBITO acoplado à venda #6 — reativação para nova tentativa',
  gateGlobal: inspecionarGateFinanceiro(),
  dll_chamada: false,
  vendaExecutada: false,
  antes: {
    sessaoId: antes.sessao && antes.sessao.id,
    status: antes.sessao && antes.sessao.status,
    debito: resumirDebito(antes.sessao)
  }
};

const out = reativarSessaoHomologacaoTef58({
  confirmacao_operador: true,
  frase_confirmacao: tef28.FRASE_CONFIRMACAO_ATIVACAO,
  encerrar_sessao_anterior: true,
  motivo_encerramento: 'DESTAXA_REAL_DEBITO_01_SLOT_ACOPLADO_VENDA_6',
  usuarioId: 1,
  usuarioNome: 'destaxa-real-debito-01'
});

const depois = tef28.inspecionarSessaoTef28();
evidencia.reativacao = {
  ok: out.ok === true,
  codigo: out.codigo || null,
  mensagem: out.mensagem || null,
  sessaoId: out.sessao && out.sessao.id,
  encerramentoOk: out.encerramento ? out.encerramento.ok === true : null
};
evidencia.depois = {
  sessaoId: depois.sessao && depois.sessao.id,
  status: depois.sessao && depois.sessao.status,
  ativa: depois.sessao && depois.sessao.ativa,
  debito: resumirDebito(depois.sessao)
};
evidencia.ok = out.ok === true
  && evidencia.depois.debito
  && evidencia.depois.debito.estado === 'AGUARDANDO_VINCULO'
  && evidencia.depois.debito.vendaId == null
  && evidencia.depois.debito.permitStatus === 'ISSUED';

fs.writeFileSync(OUT, JSON.stringify(evidencia, null, 2), 'utf8');
console.log(JSON.stringify(evidencia, null, 2));
process.exit(evidencia.ok ? 0 : 2);
