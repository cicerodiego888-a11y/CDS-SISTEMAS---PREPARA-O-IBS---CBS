'use strict';

/**
 * REC-02 — reconciliação lógica de uma tentativa já existente.
 * Não grava banco, não cobra, não chama DLL/NativeHost e não confirma a venda.
 *
 * Contrato Destaxa 1.83 no CDS (destaxaPixCicloAutomacao.CONTRATO_CONSULTA_RECONCILIACAO):
 * a DLL exporta inicia/continua/finaliza, e não exporta consulta do resultado anterior.
 * Sem essa consulta, o que não estiver comprovado no registro permanece inconclusivo
 * ou aguardando consulta — nunca vira aprovação nem recusa.
 */

const { evidenciarAbortoTimeoutDestaxa } = require('../tef/destaxa/destaxaProtocolo');
const { exigeBloqueioFinanceiro } = require('../tef/terminalRecovery/TerminalRecoveryService');

const RESULTADOS = Object.freeze({
  APROVADO_CONFIRMADO: 'APROVADO_CONFIRMADO',
  RECUSADO_CONFIRMADO: 'RECUSADO_CONFIRMADO',
  NAO_REALIZADO_CONFIRMADO: 'NAO_REALIZADO_CONFIRMADO',
  INCONCLUSIVO: 'INCONCLUSIVO',
  AGUARDANDO_CONSULTA: 'AGUARDANDO_CONSULTA'
});

const SUCESSO = new Set(['CONFIRMED_SUCCESS', 'SUCESSO_CONFIRMADO', 'APPROVED', 'APROVADO']);
const RECUSA = new Set(['CONFIRMED_DENIED', 'DENIED', 'NEGADO', 'RECUSADO']);
const NAO_REALIZADO = new Set(['INEXISTENT', 'NAO_REALIZADA', 'NÃO_REALIZADA']);

const travas = new Set();

function texto(valor) {
  return String(valor == null ? '' : valor).trim();
}

function chaveOperacao(vendaId, transacaoId) {
  return `${Number(vendaId) || 0}:${Number(transacaoId) || 0}`;
}

function reterTravaReconciliacao(vendaId, transacaoId) {
  const chave = chaveOperacao(vendaId, transacaoId);
  if (travas.has(chave)) return { ok: false, chave, conflito: 'RECONCILIACAO_EM_CURSO' };
  travas.add(chave);
  return {
    ok: true,
    chave,
    liberar() {
      travas.delete(chave);
    }
  };
}

function estadoFinanceiro(registro, consulta) {
  return texto(
    (consulta && consulta.financialState)
    || registro.financialState
    || registro.estado_financeiro
    || registro.estado_financeiro_registrado
  ).toUpperCase();
}

function decidirResultado(registro, consulta) {
  const status = texto(registro.status || registro.status_registrado).toLowerCase();
  const financeiro = estadoFinanceiro(registro, consulta);
  const nsu = texto(registro.nsu || (consulta && consulta.nsu));
  const autorizacao = texto(registro.autorizacao || (consulta && consulta.autorizacao));
  const timeout = evidenciarAbortoTimeoutDestaxa(
    registro.parametros || (consulta && consulta.parametros) || {},
    registro.codigoDestaxa || registro.codigo || (consulta && consulta.codigo)
  );

  if (SUCESSO.has(financeiro) && (nsu || autorizacao || status === 'aprovado')) {
    return RESULTADOS.APROVADO_CONFIRMADO;
  }
  // status=aprovado é a prova que permanece quando o payload está cifrado.
  // NSU com status pendente não promove o pagamento.
  if (status === 'aprovado' && financeiro !== 'UNKNOWN' && !RECUSA.has(financeiro)) {
    return RESULTADOS.APROVADO_CONFIRMADO;
  }
  if (timeout && !NAO_REALIZADO.has(financeiro) && status !== 'nao_realizada') {
    return RESULTADOS.INCONCLUSIVO;
  }
  if (RECUSA.has(financeiro) || (status === 'negado' && !timeout && financeiro !== 'UNKNOWN')) {
    return RESULTADOS.RECUSADO_CONFIRMADO;
  }
  if (NAO_REALIZADO.has(financeiro) || status === 'nao_realizada') {
    return RESULTADOS.NAO_REALIZADO_CONFIRMADO;
  }
  if ((nsu || autorizacao) && !SUCESSO.has(financeiro)) {
    return RESULTADOS.AGUARDANDO_CONSULTA;
  }
  if (!financeiro && !status) return RESULTADOS.AGUARDANDO_CONSULTA;
  return RESULTADOS.INCONCLUSIVO;
}

function reconciliarTentativa(entrada = {}) {
  if (entrada.consultaReal === true || entrada.executarDll === true || entrada.chamarNativeHost === true) {
    const erro = new Error('Reconciliação REC-02 não executa consulta real, DLL ou NativeHost.');
    erro.codigo = 'OPERACAO_REAL_BLOQUEADA';
    throw erro;
  }

  const registro = entrada.transacao || {};
  const vendaId = Number(entrada.venda_id || registro.venda_id || 0);
  const transacaoId = Number(registro.id || registro.transacao_id || 0);
  const chave = chaveOperacao(vendaId, transacaoId);
  const tentativas = Array.isArray(entrada.tentativas)
    ? entrada.tentativas.map((item) => ({ ...item }))
    : [{ ...registro }];

  if (travas.has(chave)) {
    return {
      chave,
      resultado: RESULTADOS.AGUARDANDO_CONSULTA,
      conflito: 'RECONCILIACAO_EM_CURSO',
      nova_cobranca: false,
      permite_nova_tentativa: false,
      confirmacao_comercial: false,
      venda_alterada: false,
      transacao_nova: null,
      tentativas_preservadas: tentativas,
      bloqueia_pinpad: true
    };
  }

  const consulta = entrada.consultaSimulada && entrada.consultaSimulada.simulada === true
    ? entrada.consultaSimulada
    : null;
  let resultado = decidirResultado(registro, consulta);
  const bloqueia = exigeBloqueioFinanceiro({
    ...registro,
    financialState: estadoFinanceiro(registro, consulta) || registro.financialState,
    venda_id: registro.venda_id != null ? registro.venda_id : vendaId
  });

  if (bloqueia && resultado === RESULTADOS.NAO_REALIZADO_CONFIRMADO) {
    resultado = RESULTADOS.INCONCLUSIVO;
  }
  if (bloqueia && resultado === RESULTADOS.RECUSADO_CONFIRMADO && texto(registro.status).toLowerCase() === 'pendente') {
    resultado = RESULTADOS.INCONCLUSIVO;
  }

  const naoRealizado = resultado === RESULTADOS.NAO_REALIZADO_CONFIRMADO;
  return {
    chave,
    resultado,
    conflito: null,
    nova_cobranca: false,
    permite_nova_tentativa: naoRealizado && !bloqueia,
    confirmacao_comercial: false,
    venda_alterada: false,
    transacao_nova: null,
    transacao_original_id: transacaoId || null,
    nsu: texto(registro.nsu) || null,
    tentativas_preservadas: tentativas,
    bloqueia_pinpad: bloqueia || resultado === RESULTADOS.INCONCLUSIVO || resultado === RESULTADOS.AGUARDANDO_CONSULTA,
    fonte: consulta ? 'resposta_simulada' : 'registro_persistido',
    consulta_dll: false
  };
}

function semCapturaFinanceira(registro = {}) {
  return !texto(registro.nsu) && !texto(registro.autorizacao);
}

/**
 * Nova tentativa na mesma venda só quando a anterior está comprovadamente
 * não realizada. HTTP 422, código 09, UNKNOWN, pendente e timeout
 * inconclusivo não liberam por si sós.
 * Código 09 oficial (Destaxa 1.83): "Transação cancelada pelo Client."
 */
function avaliarLiberacaoNovaTentativa(resultado = {}) {
  const status = texto(resultado.status).toLowerCase();
  const financeiro = texto(resultado.financialState || resultado.estado_financeiro).toUpperCase();
  const semCaptura = semCapturaFinanceira(resultado);
  const decisao = decidirResultado({
    status,
    financialState: financeiro,
    nsu: resultado.nsu,
    autorizacao: resultado.autorizacao,
    codigo: resultado.codigoDestaxa || resultado.codigo,
    parametros: resultado.parametros || null
  }, null);
  const bloqueado = resultado.inconclusivo === true
    || status === 'pendente'
    || status === 'processando'
    || financeiro === 'UNKNOWN'
    || financeiro === 'PENDING'
    || !semCaptura;
  const permite = decisao === RESULTADOS.NAO_REALIZADO_CONFIRMADO
    && status === 'nao_realizada'
    && semCaptura
    && !bloqueado;
  return {
    resultado_financeiro: decisao,
    permite_nova_tentativa: permite,
    sem_captura: semCaptura,
    venda_cancelada: false,
    dispara_automatico: false
  };
}

function vendaComercialPermiteNovaTentativa(status) {
  return texto(status).toLowerCase() === 'aguardando_pagamento';
}

/**
 * Plano da próxima tentativa. Não cobra, não gera QR e não reutiliza a identidade anterior.
 */
function planejarNovaTentativa(anterior = {}, opcoes = {}) {
  const liberacao = avaliarLiberacaoNovaTentativa(anterior);
  const vendaId = Number(anterior.venda_id || opcoes.venda_id || 0);
  const anteriorId = Number(anterior.id || anterior.transacao_id || 0);
  const statusVenda = opcoes.status_venda != null ? opcoes.status_venda : 'aguardando_pagamento';
  const vendaOk = vendaComercialPermiteNovaTentativa(statusVenda);
  const confirmado = opcoes.confirmado_operador === true;
  const permite = liberacao.permite_nova_tentativa === true && vendaOk && confirmado;
  return {
    permite,
    motivo: !vendaOk
      ? 'VENDA_COMERCIAL_ENCERRADA'
      : (!liberacao.permite_nova_tentativa ? liberacao.resultado_financeiro : (confirmado ? null : 'AGUARDA_CONFIRMACAO')),
    venda_id: vendaId || null,
    transacao_anterior_id: anteriorId || null,
    transacao_anterior_preservada: anteriorId > 0,
    nova_identidade: permite === true,
    reutiliza_qr: false,
    reutiliza_idempotencia: false,
    dispara_automatico: false,
    produtos_preservados: true,
    venda_cancelada: false,
    pix_copia_cola: null,
    nsu: null,
    autorizacao: null
  };
}

module.exports = {
  RESULTADOS,
  chaveOperacao,
  reterTravaReconciliacao,
  decidirResultado,
  reconciliarTentativa,
  avaliarLiberacaoNovaTentativa,
  vendaComercialPermiteNovaTentativa,
  planejarNovaTentativa
};
