'use strict';

/**
 * DESTAXA-PIX-10 — conclui comercialmente a venda 20 após PIX aprovado
 * (TEF#9 NSU 27105) quando o modal "Continuar venda" ficou atrás do TEF.
 * Sem nova cobrança / TX_*.
 */
const { confirmarPagamentoTef } = require('../../../../backend/services/vendas/VendaAguardandoTefService');

const VENDA_ID = 20;
const TEF_ID = 9;

function mockRes() {
  const out = { statusCode: 200, body: null };
  return {
    out,
    status(code) {
      out.statusCode = code;
      return this;
    },
    json(payload) {
      out.body = payload;
      return this;
    }
  };
}

(async () => {
  const res = mockRes();
  await confirmarPagamentoTef(
    {
      params: { id: String(VENDA_ID) },
      body: {
        origem: 'PDV',
        tef_transacao_id: TEF_ID,
        emitir_fiscal: false,
        fluxo_venda: 'nao_fiscal'
      }
    },
    res,
    {
      // Não emitir NFC-e nesta recuperação — só quitação comercial.
      emitirFiscalSeSolicitado: async () => ({ success: false, skipped: true })
    }
  );
  console.log(JSON.stringify(res.out, null, 2));
  process.exit(res.out.body && res.out.body.sucesso === true ? 0 : 2);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
