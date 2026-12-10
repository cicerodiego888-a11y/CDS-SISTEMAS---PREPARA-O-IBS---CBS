'use strict';

/**
 * TEF-HML-DEBITO-01 — rearme manual do slot TEF27-DEBITO após quitação
 * (fallback se o PDV não disparar PDV_REARME_AUTO_POS_QUITACAO).
 * Não chama DLL / CRT / EST.
 */
process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';

const fs = require('fs');
const path = require('path');
const tef28 = require('../../../../backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');

const OUT = path.join(__dirname, 'EVIDENCIA-REARME-DEBITO.json');

const antes = tef28.inspecionarSessaoTef28();
const out = tef28.rearmarCobrancaSlotAposQuitacaoTef28({
  slot_id: 'TEF27-DEBITO',
  confirmacao_manual_operador: true,
  motivo: 'TEF_HML_DEBITO_01_REARME_MANUAL'
});
const depois = tef28.inspecionarSessaoTef28();

const evidencia = {
  registradoEm: new Date().toISOString(),
  sprint: 'TEF-HML-DEBITO-01',
  dll_chamada: false,
  vendaExecutada: false,
  antes: antes.sessao && antes.sessao.slots
    ? antes.sessao.slots['TEF27-DEBITO']
    : null,
  rearme: {
    ok: out.ok === true,
    codigo: out.codigo || null,
    mensagem: out.mensagem || null
  },
  depois: depois.sessao && depois.sessao.slots
    ? {
        estado: depois.sessao.slots['TEF27-DEBITO']?.estado,
        vendaId: depois.sessao.slots['TEF27-DEBITO']?.vendaId,
        permitStatus: depois.sessao.slots['TEF27-DEBITO']?.fases?.PAGAMENTO?.status
      }
    : null
};
evidencia.ok = out.ok === true
  && evidencia.depois
  && evidencia.depois.estado === 'AGUARDANDO_VINCULO'
  && evidencia.depois.permitStatus === 'ISSUED';

fs.writeFileSync(OUT, JSON.stringify(evidencia, null, 2), 'utf8');
console.log(JSON.stringify(evidencia, null, 2));
process.exit(evidencia.ok ? 0 : 2);
