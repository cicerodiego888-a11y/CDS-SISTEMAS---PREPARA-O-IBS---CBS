'use strict';

const { STATUS } = require('./tefContrato');

/**
 * Encerra linha pendente que já gravou HOST_RECONCILIATION_PENDING sem NSU.
 * Isso libera a exclusividade de nova tentativa na mesma venda.
 * Não altera aprovadas nem linhas com captura.
 */
async function encerrarPendenciaHostReconciliationLocal(vendaId, opcoes = {}) {
  const idVenda = Number(vendaId);
  if (!Number.isInteger(idVenda) || idVenda <= 0) {
    return { encerrada: false, motivo: 'VENDA_AUSENTE', ids: [] };
  }
  const repository = opcoes.repository || require('./tefRepository');
  const db = opcoes.db || require('../../database');

  const linhas = await new Promise((resolve, reject) => {
    db.all(
      `SELECT id, status, nsu, autorizacao, mensagem_resposta, venda_id
       FROM tef_transacoes
       WHERE venda_id = ?
         AND status = ?
         AND (nsu IS NULL OR TRIM(nsu) = '')
         AND (autorizacao IS NULL OR TRIM(autorizacao) = '')
         AND (
           mensagem_resposta LIKE '%HOST_RECONCILIATION_PENDING%'
           OR mensagem_resposta LIKE '%Host ocupado em TX_CONTINUE%'
           OR mensagem_resposta LIKE '%Timeout/inconclusivo em TX_CONTINUE%'
           OR mensagem_resposta LIKE '%Timeout/inconclusivo em TX_START%'
         )`,
      [idVenda, STATUS.PENDENTE],
      (err, rows) => (err ? reject(err) : resolve(rows || []))
    );
  });

  if (!linhas.length) {
    return { encerrada: false, motivo: 'SEM_PENDENCIA_LOCAL', ids: [] };
  }

  const ids = [];
  for (const linha of linhas) {
    try {
      const msg = String(linha.mensagem_resposta || '');
      const hostBusyContinue = /host ocupado em tx_continue/i.test(msg);
      const timeoutContinue = /timeout\/inconclusivo em tx_continue/i.test(msg);
      const timeoutStart = /timeout\/inconclusivo em tx_start/i.test(msg);
      const timeoutSemCaptura = timeoutContinue || timeoutStart;
      await repository.atualizarTransacaoComLog(linha.id, {
        status: STATUS.NAO_REALIZADA,
        venda_id: idVenda,
        mensagem_resposta: linha.mensagem_resposta
          || 'Tentativa recusada localmente antes do envio. Nenhuma operação financeira foi enviada ao provedor.'
      }, {
        statusEsperado: STATUS.PENDENTE
      }, [{
        tipo: hostBusyContinue
          ? 'HOST_BUSY_CONTINUE_SEM_CAPTURA'
          : (timeoutSemCaptura ? 'TIMEOUT_SEM_CAPTURA' : 'RECUSA_LOCAL_ANTES_DO_ENVIO'),
        mensagem: hostBusyContinue
          ? 'Encerramento de pendência Host ocupado em TX_CONTINUE sem NSU/autorização'
          : (timeoutStart
            ? 'Encerramento de pendência Timeout/inconclusivo em TX_START sem NSU/autorização'
            : (timeoutContinue
              ? 'Encerramento de pendência Timeout/inconclusivo em TX_CONTINUE sem NSU/autorização'
              : 'Encerramento de pendência HOST_RECONCILIATION_PENDING sem NSU/autorização')),
        payload: {
          transacaoId: String(linha.id),
          vendaId: idVenda,
          txStartEnviado: hostBusyContinue || timeoutSemCaptura,
          local: !(hostBusyContinue || timeoutSemCaptura),
          codigo: hostBusyContinue
            ? 'HOST_BUSY'
            : (timeoutStart
              ? 'TIMEOUT_START'
              : (timeoutContinue ? 'TIMEOUT_CONTINUE' : 'HOST_RECONCILIATION_PENDING'))
        }
      }]);
      ids.push(String(linha.id));
    } catch (_) { /* mantém pendente se falhar */ }
  }

  return {
    encerrada: ids.length > 0,
    motivo: ids.length ? null : 'PERSISTENCIA_FALHOU',
    ids
  };
}

async function encerrarTravaHostAposNaoRealizada(opcoes = {}) {
  const cliente = opcoes.cliente;
  if (!cliente || typeof cliente.getEstado !== 'function') {
    return { encerrada: false, motivo: 'CLIENTE_AUSENTE' };
  }
  const {
    encerrarReconciliacaoNaoRealizadaPersistida
  } = require('./encerrarReconciliacaoNaoRealizadaPersistida');
  const { leitorTransacaoParaReconciliacao } = require('./leitorTransacaoReconciliacao');
  const estado = cliente.getEstado();
  return encerrarReconciliacaoNaoRealizadaPersistida({
    cliente,
    leitor: opcoes.leitor || leitorTransacaoParaReconciliacao,
    contexto: {
      // undefined/null → correspondeContexto usa a venda da linha latched
      vendaId: opcoes.vendaId != null ? opcoes.vendaId : null,
      empresaId: opcoes.empresaId != null ? opcoes.empresaId : null,
      hostSessionId: estado.hostSessionId || null
    }
  });
}

module.exports = {
  encerrarPendenciaHostReconciliationLocal,
  encerrarTravaHostAposNaoRealizada
};
