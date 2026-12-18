'use strict';

const { STATUS } = require('./tefContrato');

/**
 * Grava somente a tentativa indicada, de pendente para não realizada.
 * Não apaga a mensagem já registrada e não altera outras linhas.
 */
function gravarRecusaLocalAntesDoEnvio(pedido) {
  const repository = require('./tefRepository');
  return repository.atualizarTransacaoComLog(pedido.id, {
    status: STATUS.NAO_REALIZADA,
    venda_id: pedido.vendaId,
    mensagem_resposta: pedido.mensagem
  }, {
    statusEsperado: STATUS.PENDENTE
  }, [{
    tipo: 'RECUSA_LOCAL_ANTES_DO_ENVIO',
    mensagem: pedido.mensagem,
    payload: {
      transacaoId: String(pedido.id),
      txStartEnviado: false,
      inicioNativo: false,
      envioExterno: false,
      local: true,
      codigo: 'HOST_RECONCILIATION_PENDING'
    }
  }]);
}

module.exports = {
  gravarRecusaLocalAntesDoEnvio
};
