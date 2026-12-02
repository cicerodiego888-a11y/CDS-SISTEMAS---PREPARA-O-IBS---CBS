'use strict';

/**
 * TEF-54 — Orquestração do encerramento administrativo crédito TEF-17.
 * Sem pagamento, TX_START, EST, SEFAZ ou gate global.
 */

const {
  REAL_TRANSACTION_ENV,
  transacaoRealHabilitada
} = require('./destaxaConstantes');
const tef28 = require('./destaxaHomologacaoTef28Ativacao');
const tef54 = require('../tefReconciliacaoAdministrativaTef54');

function baseSeguranca(extra = {}) {
  return {
    sprint: tef54.SPRINT,
    dll_chamada: false,
    dll_chamada_financeira: false,
    crt_chamada: false,
    est_executado: false,
    sefaz_acionada: false,
    transactionAttempted: false,
    gateGlobalLigado: transacaoRealHabilitada(),
    ...extra
  };
}

/**
 * Executa encerramento TEF-17 (DB) + slot crédito (ledger) + reemissão de permit.
 *
 * @param {object} pedido
 * @param {object} deps
 * @param {object} deps.linhaTef17 — snapshot tef_transacoes id=17
 * @param {function} deps.persistirTef — callback persistir SQLite/repo
 * @param {function} [deps.encerrarLedger] — override testes
 * @param {object} [deps.venda97] — snapshot venda (validação opcional)
 */
function executarEncerramentoAdministrativoTef54(pedido = {}, deps = {}) {
  if (tef28.detectarContornoCliente(pedido)) {
    return baseSeguranca({
      ok: false,
      codigo: 'TEF54_CONTORNO_CLIENTE_RECUSADO',
      mensagem: 'Contorno do cliente recusado.'
    });
  }

  if (transacaoRealHabilitada()) {
    return baseSeguranca({
      ok: false,
      codigo: 'TEF54_GATE_GLOBAL_ON_RECUSADO',
      gateGlobalLigado: true,
      mensagem: `${REAL_TRANSACTION_ENV}=1 — TEF-54 exige gate global OFF.`
    });
  }

  const linha = deps.linhaTef17;
  if (!linha) {
    return baseSeguranca({
      ok: false,
      codigo: 'TEF54_LINHA_AUSENTE',
      mensagem: 'Snapshot da TEF-17 é obrigatório.'
    });
  }

  if (deps.venda97) {
    const v = deps.venda97;
    if (Number(v.id) !== tef54.OPERACAO_AUTORIZADA_TEF54.vendaId) {
      return baseSeguranca({
        ok: false,
        codigo: 'TEF54_VENDA_DIVERGENTE',
        mensagem: 'Venda informada não é a 97.'
      });
    }
    if (v.tef_transacao_id != null && Number(v.tef_transacao_id) > 0) {
      return baseSeguranca({
        ok: false,
        codigo: 'TEF54_VENDA_JA_PAGA',
        mensagem: 'Venda 97 já vinculada a TEF paga — abortado.'
      });
    }
    const stPag = String(v.status_pagamento || '').toLowerCase();
    if (stPag === 'quitada' || stPag === 'pago' || stPag === 'pago_total') {
      return baseSeguranca({
        ok: false,
        codigo: 'TEF54_VENDA_JA_PAGA',
        mensagem: `Venda 97 status_pagamento=${stPag} — abortado.`
      });
    }
  }

  let resultadoTef;
  try {
    resultadoTef = tef54.encerrarAdministrativamenteTef17Inexistente({
      linha,
      pedido,
      persistir: deps.persistirTef
    });
  } catch (error) {
    return baseSeguranca({
      ok: false,
      codigo: error.code || 'TEF54_ENCERRAMENTO_TEF_FALHOU',
      mensagem: error.message,
      detalhes: error.detalhes || null
    });
  }

  const encerrarLedger = typeof deps.encerrarLedger === 'function'
    ? deps.encerrarLedger
    : tef28.encerrarCreditoInconclusivoTef54;

  const resultadoLedger = encerrarLedger({
    confirmacao_encerramento: pedido.confirmacao_encerramento || pedido.frase,
    confirmacao_explicita_operador: true,
    evidencia_destaxa_78: true,
    evidencia_sem_autorizacao_financeira: true,
    referencia_log_destaxa: pedido.referencia_log_destaxa || pedido.referenciaLogDestaxa,
    venda_id: tef54.OPERACAO_AUTORIZADA_TEF54.vendaId,
    tef_transacao_id: tef54.OPERACAO_AUTORIZADA_TEF54.id,
    reemitir_permit_credito: pedido.reemitir_permit_credito !== false,
    operador: {
      nome: pedido.operador || pedido.operadorNome || null
    }
  });

  if (!resultadoLedger || resultadoLedger.ok !== true) {
    return baseSeguranca({
      ok: false,
      codigo: (resultadoLedger && resultadoLedger.codigo) || 'TEF54_LEDGER_FALHOU',
      mensagem: (resultadoLedger && resultadoLedger.mensagem)
        || 'Falha ao encerrar slot crédito no ledger TEF-28.',
      tef: resultadoTef,
      ledger: resultadoLedger || null,
      // TEF já pode ter sido marcada nao_realizada — operador deve reconciliar ledger
      tefEncerrada: resultadoTef.ok === true,
      atencao: resultadoTef.alterado
        ? 'TEF-17 já marcada nao_realizada; ledger pendente de reexecução TEF-54.'
        : null
    });
  }

  return baseSeguranca({
    ok: true,
    codigo: null,
    mensagem:
      'TEF-54 concluído: TEF-17 nao_realizada/INEXISTENT; slot crédito encerrado; '
      + 'permit antigo não reutilizado; gate global OFF.',
    tef: resultadoTef,
    ledger: resultadoLedger,
    idsProibidosAtualizados: {
      tefTransacaoIds: tef28.IDS_PROIBIDOS.tefTransacaoIds,
      vendaIds: tef28.IDS_PROIBIDOS.vendaIds
    },
    venda97: {
      permaneceSemPagamento: true,
      tef_transacao_id: null,
      naoConcluida: true
    }
  });
}

module.exports = {
  executarEncerramentoAdministrativoTef54,
  FRASE_ENCERRAMENTO: tef54.FRASE_ENCERRAMENTO,
  OPERACAO_AUTORIZADA_TEF54: tef54.OPERACAO_AUTORIZADA_TEF54
};
