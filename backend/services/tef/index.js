const tefManager = require('./TefManager');
const tefContrato = require('./tefContrato');

/**
 * Fachada única TEF — delega sempre ao TefManager.
 * Elimina duplicação de fluxo entre rotas e vendas.
 */
async function iniciarPagamento(dados) {
  const resultado = await tefManager.autorizar(dados);

  if (resultado.requerContinuacao === true) {
    // TEF-DESTAXA-51.05 — preservar solicitadaEm/idempotency para POST /tef/continuar
    return {
      ...tefContrato.paraRespostaApi(resultado, resultado.transacao_id || resultado.transacaoId),
      requerContinuacao: true,
      acao: resultado.acao || null,
      solicitadaEm: resultado.solicitadaEm || null,
      cicloCrt: resultado.cicloCrt || null,
      vinculoVendaPdv: resultado.vinculoVendaPdv || null,
      idempotency_key: resultado.idempotency_key || null,
      inconclusivo: resultado.inconclusivo === true,
      reconciliacaoObrigatoria: resultado.reconciliacaoObrigatoria === true,
      retryAllowed: false
    };
  }

  if (resultado.transacao_id || resultado.transacaoId) {
    return tefContrato.paraRespostaApi(resultado, resultado.transacao_id || resultado.transacaoId);
  }

  if (resultado.transacao_existente && resultado.transacao_id) {
    return tefContrato.paraRespostaApi({
      sucesso: resultado.status === tefContrato.STATUS.APROVADO,
      status: resultado.status || tefContrato.STATUS.PENDENTE,
      codigo: resultado.codigo,
      mensagem: resultado.mensagem
    }, resultado.transacao_id);
  }

  return resultado;
}

/** MRT-22 — continuidade CRT (COLETA/OPCAO), sem TX_START. */
async function continuarPagamento(dados) {
  return tefManager.continuarAutorizacao(dados);
}

async function cancelarPagamento(transacaoId, motivo = 'Cancelamento da venda') {
  return tefManager.cancelar(Number(transacaoId), motivo);
}

/** DESTAXA-PIX-15 — abort PIX em andamento (FINALIZE(9)), distinto de cancelarPagamento/EST. */
async function abortarPixEmAndamento(dados) {
  return tefManager.abortarPixCorrente(dados || {});
}

async function consultarPagamento(transacaoId) {
  return tefManager.consultar(Number(transacaoId));
}

async function reimprimirPagamento(transacaoId, tipo = 'cliente', opcoes = {}) {
  return tefManager.reimprimir(Number(transacaoId), tipo, opcoes || {});
}

/** DESTAXA-CPF-02 — coleta CPF PinPad (não financeira). */
async function coletarCpfPinpad(opcoes = {}) {
  return tefManager.coletarCpfPinpad(opcoes || {});
}

/**
 * DESTAXA-REPRINT-02/03 — localiza TX por Data + NSU + Valor no banco da instalação.
 */
async function localizarParaReimpressao(criterios = {}, deps = {}) {
  const {
    localizarTransacoesPorDataNsuValor
  } = require('./destaxa/destaxaReimpressaoConsulta');
  const dbMod = deps.db || require('../../database');
  const all = deps.all || ((sql, params) => new Promise((resolve, reject) => {
    dbMod.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])));
  }));
  // empresa_id do cliente é ignorado de propósito (instalação única).
  return localizarTransacoesPorDataNsuValor({
    data: criterios.data,
    nsu: criterios.nsu,
    valor: criterios.valor
  }, { all });
}

module.exports = {
  iniciarPagamento,
  continuarPagamento,
  cancelarPagamento,
  abortarPixEmAndamento,
  consultarPagamento,
  reimprimirPagamento,
  localizarParaReimpressao,
  coletarCpfPinpad
};
