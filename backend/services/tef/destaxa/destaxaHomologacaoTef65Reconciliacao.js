'use strict';

/**
 * TEF-65 — reconcilia a aprovação já persistida da TEF 18 com o ledger TEF-28.
 * A transação, a venda, pagamentos e recebimentos são somente evidências de leitura.
 */

const { REAL_TRANSACTION_ENV, transacaoRealHabilitada } = require('./destaxaConstantes');
const tef28 = require('./destaxaHomologacaoTef28Ativacao');

const SPRINT = 'TEF-65';
const VENDA_ALVO = 102;
const TEF_ALVO = 18;
const SLOT_ALVO = 'TEF27-CREDITO';
const VALOR_CENTAVOS = 100;
const FRASE_RECONCILIACAO =
  'CONFIRMO RECONCILIACAO TEF65 TEF18 VENDA102 CREDITO';
const LOGS_EXIGIDOS = Object.freeze(['INICIO', 'CICLO_CRT', 'CICLO_CRT_CONTINUE']);

function resultadoBase(extra = {}) {
  return {
    sprint: SPRINT,
    dll_chamada: false,
    dll_chamada_financeira: false,
    tx_start_chamado: false,
    tx_continue_chamado: false,
    finalize_chamado: false,
    est_executado: false,
    sefaz_acionada: false,
    transactionAttempted: false,
    novoPermitEmitido: false,
    lease: {
      estado: 'PENDENTE_VERIFICACAO_NO_PROCESSO_PROPRIETARIO',
      alterada: false
    },
    gateGlobalLigado: transacaoRealHabilitada(),
    ...extra
  };
}

function texto(valor) {
  return valor == null ? '' : String(valor).trim();
}

function centavos(valor) {
  const numero = Number(valor);
  return Number.isFinite(numero) ? Math.round(numero * 100) : NaN;
}

function erro(codigo, mensagem) {
  return { ok: false, codigo, mensagem };
}

function validarEvidencias(evidencias = {}) {
  const tef = evidencias.tef;
  const venda = evidencias.venda;
  const transacoesVenda = evidencias.transacoesVenda;
  const pagamentos = evidencias.pagamentos;
  const recebimentos = evidencias.recebimentos;
  const logs = evidencias.logs;

  if (!tef || !venda || !Array.isArray(transacoesVenda) || !Array.isArray(pagamentos)
    || !Array.isArray(recebimentos) || !Array.isArray(logs)) {
    return erro('TEF65_EVIDENCIA_INCOMPLETA', 'Snapshot oficial de venda, TEF, pagamento e recebimento é obrigatório.');
  }
  if (transacoesVenda.length !== 1
    || Number(transacoesVenda[0].id) !== TEF_ALVO
    || Number(transacoesVenda[0].venda_id) !== VENDA_ALVO) {
    return erro('TEF65_TEF_DUPLICADA_OU_DIVERGENTE', 'Venda 102 deve ter somente a TEF 18 vinculada.');
  }
  if (Number(tef.id) !== TEF_ALVO || Number(tef.venda_id) !== VENDA_ALVO
    || texto(tef.status).toLowerCase() !== 'aprovado'
    || texto(tef.tipo).toLowerCase() !== 'cartao_credito'
    || texto(tef.provedor).toLowerCase() !== 'destaxa'
    || centavos(tef.valor) !== VALOR_CENTAVOS) {
    return erro('TEF65_TEF_DIVERGENTE', 'TEF 18 não contém aprovação Destaxa de crédito por R$ 1,00 vinculada à venda 102.');
  }
  if (!texto(tef.comprovante_cliente) || !texto(tef.comprovante_estabelecimento)) {
    return erro('TEF65_COMPROVANTES_TEF_AUSENTES', 'Comprovantes originais ausentes na transação TEF 18.');
  }
  if (Number(venda.id) !== VENDA_ALVO
    || Number(venda.tef_transacao_id) !== TEF_ALVO
    || texto(venda.status).toLowerCase() !== 'concluida'
    || texto(venda.status_pagamento).toLowerCase() !== 'quitada'
    || (venda.cancelada !== 0 && venda.cancelada !== false)
    || centavos(venda.total) !== VALOR_CENTAVOS
    || centavos(venda.valor_fiscal) !== VALOR_CENTAVOS) {
    return erro('TEF65_VENDA_DIVERGENTE', 'Venda 102 não está concluída, quitada e vinculada exclusivamente à TEF 18.');
  }
  if (pagamentos.length !== 1 || recebimentos.length !== 1) {
    return erro('TEF65_PAGAMENTO_OU_RECEBIMENTO_DIVERGENTE', 'É necessário exatamente um pagamento e um recebimento persistidos para esta operação.');
  }

  const pagamento = pagamentos[0];
  const recebimento = recebimentos[0];
  const nsu = texto(tef.nsu);
  const autorizacao = texto(tef.autorizacao);
  if (!nsu || !autorizacao
    || Number(pagamento.venda_id) !== VENDA_ALVO
    || texto(pagamento.forma_pagamento).toLowerCase() !== 'cartao_credito'
    || Number(pagamento.tef_transacao_id) !== TEF_ALVO
    || centavos(pagamento.valor) !== VALOR_CENTAVOS
    || texto(pagamento.tef_nsu) !== nsu
    || texto(pagamento.tef_autorizacao) !== autorizacao
    || !texto(pagamento.tef_comprovante_cliente)
    || !texto(pagamento.tef_comprovante_estabelecimento)) {
    return erro('TEF65_PAGAMENTO_SEM_EVIDENCIA', 'Pagamento não corresponde à TEF 18 ou não preserva NSU, autorização e comprovantes.');
  }
  if (Number(recebimento.venda_id) !== VENDA_ALVO
    || texto(recebimento.forma_pagamento).toLowerCase() !== 'cartao_credito'
    || Number(recebimento.tef_transacao_id) !== TEF_ALVO
    || texto(recebimento.status).toLowerCase() !== 'aprovado'
    || centavos(recebimento.valor) !== VALOR_CENTAVOS
    || texto(recebimento.nsu) !== nsu
    || texto(recebimento.autorizacao) !== autorizacao) {
    return erro('TEF65_RECEBIMENTO_SEM_EVIDENCIA', 'Recebimento aprovado não corresponde à TEF 18.');
  }

  const tiposLog = new Set(logs.map((log) => texto(log && log.tipo).toUpperCase()));
  const logsRelevantes = LOGS_EXIGIDOS.filter((tipo) => tiposLog.has(tipo));
  if (logsRelevantes.length !== LOGS_EXIGIDOS.length) {
    return erro('TEF65_LOGS_INSUFICIENTES', 'Logs persistidos não confirmam início e continuidade do ciclo CRT.');
  }

  return {
    ok: true,
    resumo: {
      statusTef: 'aprovado',
      statusVenda: 'concluida',
      statusPagamentoVenda: 'quitada',
      pagamentos: pagamentos.length,
      recebimentos: recebimentos.length,
      logsRelevantes
    }
  };
}

function executarReconciliacaoAdministrativaTef65(pedido = {}, deps = {}) {
  if (transacaoRealHabilitada()) {
    return resultadoBase({
      ok: false,
      codigo: 'TEF65_GATE_GLOBAL_ON_RECUSADO',
      gateGlobalLigado: true,
      mensagem: `${REAL_TRANSACTION_ENV}=1 — reconciliação exige gate global OFF.`
    });
  }
  if (Number(pedido.venda_id) !== VENDA_ALVO
    || Number(pedido.tef_transacao_id ?? pedido.transacao_id) !== TEF_ALVO) {
    return resultadoBase({
      ok: false,
      codigo: 'TEF65_OPERACAO_NAO_AUTORIZADA',
      mensagem: 'TEF-65 cobre exclusivamente venda 102 / transação TEF 18.'
    });
  }
  if (pedido.confirmacao_explicita_operador !== true
    || texto(pedido.confirmacao_reconciliacao || pedido.frase) !== FRASE_RECONCILIACAO) {
    return resultadoBase({
      ok: false,
      codigo: 'TEF65_CONFIRMACAO_OBRIGATORIA',
      mensagem: `Confirmação explícita e frase exata são obrigatórias: ${FRASE_RECONCILIACAO}`
    });
  }

  const operador = pedido.operador && typeof pedido.operador === 'object'
    ? pedido.operador
    : {};
  const operadorNome = texto(operador.usuarioNome || operador.nome);
  if (!operadorNome) {
    return resultadoBase({
      ok: false,
      codigo: 'TEF65_OPERADOR_AUSENTE',
      mensagem: 'Operador autenticado é obrigatório para auditoria.'
    });
  }

  const validacao = validarEvidencias(deps.evidencias);
  if (!validacao.ok) {
    return resultadoBase(validacao);
  }

  const reconciliar = deps.reconciliarLedger || tef28.reconciliarCreditoAprovadoTef65;
  const ledger = reconciliar({
    venda_id: VENDA_ALVO,
    tef_transacao_id: TEF_ALVO,
    operador: {
      usuarioId: operador.usuarioId || null,
      usuarioNome: operadorNome
    },
    evidencia: validacao.resumo
  });
  if (!ledger || ledger.ok !== true) {
    return resultadoBase({
      ok: false,
      codigo: (ledger && ledger.codigo) || 'TEF65_LEDGER_RECUSADO',
      mensagem: (ledger && ledger.mensagem) || 'Ledger recusou a reconciliação.',
      ledger: ledger || null
    });
  }

  return resultadoBase({
    ok: true,
    codigo: null,
    mensagem: ledger.idempotente
      ? 'TEF-65 já reconciliada; nenhuma alteração repetida.'
      : 'TEF-65 reconciliada a partir da aprovação persistida; sem nova operação financeira.',
    ...ledger,
    lease: {
      estado: 'PENDENTE_VERIFICACAO_NO_PROCESSO_PROPRIETARIO',
      alterada: false
    }
  });
}

module.exports = {
  SPRINT,
  VENDA_ALVO,
  TEF_ALVO,
  SLOT_ALVO,
  VALOR_CENTAVOS,
  FRASE_RECONCILIACAO,
  LOGS_EXIGIDOS,
  validarEvidencias,
  executarReconciliacaoAdministrativaTef65
};
