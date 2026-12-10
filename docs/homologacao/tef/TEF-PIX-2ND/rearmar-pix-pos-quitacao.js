'use strict';

/**
 * TEF-PIX-2ND — rearme do slot TEF27-PIX após 1ª PIX quitada (venda 76 / TEF 43).
 * Sem DLL / TX / estorno.
 */
process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';

const fs = require('fs');
const path = require('path');
const tef28 = require('../../../../backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');

const OUT = path.join(__dirname, 'EVIDENCIA-REARME-PIX.json');

function resumirPix(sessao) {
  const slot = sessao && sessao.slots ? sessao.slots['TEF27-PIX'] : null;
  if (!slot) return null;
  const pag = slot.fases && slot.fases.PAGAMENTO ? slot.fases.PAGAMENTO : null;
  const dev = slot.fases && slot.fases.DEVOLUCAO_PIX ? slot.fases.DEVOLUCAO_PIX : null;
  return {
    estado: slot.estado,
    vendaId: slot.vendaId != null ? slot.vendaId : null,
    tefTransacaoId: slot.tefTransacaoId != null ? slot.tefTransacaoId : null,
    permitId: pag ? pag.permitId : null,
    permitStatus: pag ? pag.status : null,
    resultado: pag ? pag.resultado : null,
    devolucaoStatus: dev ? dev.status : null,
    elegivelRearme: tef28.slotElegivelRearmeCobrancaAposQuitacao(slot)
  };
}

const antes = tef28.inspecionarSessaoTef28();
const evidencia = {
  registradoEm: new Date().toISOString(),
  sprint: 'TEF-PIX-2ND',
  dll_chamada: false,
  vendaExecutada: false,
  antes: {
    sessaoId: antes.sessao && antes.sessao.id,
    status: antes.sessao && antes.sessao.status,
    pix: resumirPix(antes.sessao)
  }
};

const out = tef28.rearmarCobrancaSlotAposQuitacaoTef28({
  slot_id: 'TEF27-PIX',
  confirmacao_manual_operador: true,
  motivo: 'TEF_PIX_2ND_REARME_POS_QUITACAO_VENDA_76'
});

const depois = tef28.inspecionarSessaoTef28();
evidencia.rearme = {
  ok: out.ok === true,
  codigo: out.codigo || null,
  mensagem: out.mensagem || null
};
evidencia.depois = {
  sessaoId: depois.sessao && depois.sessao.id,
  status: depois.sessao && depois.sessao.status,
  pix: resumirPix(depois.sessao)
};
evidencia.ok = out.ok === true
  && evidencia.depois.pix
  && evidencia.depois.pix.estado === 'AGUARDANDO_VINCULO'
  && evidencia.depois.pix.vendaId == null
  && evidencia.depois.pix.permitStatus === 'ISSUED';

fs.writeFileSync(OUT, JSON.stringify(evidencia, null, 2), 'utf8');
console.log(JSON.stringify(evidencia, null, 2));
process.exit(evidencia.ok ? 0 : 2);
