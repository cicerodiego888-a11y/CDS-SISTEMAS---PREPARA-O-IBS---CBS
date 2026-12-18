'use strict';

const { isDeepStrictEqual } = require('util');

/**
 * MRT-21 — Orquestração segura do ciclo CRT Destaxa (mesmo Native Host / bridge).
 *
 * Sequência: TX_START → (99 → TX_CONTINUE)* → TX_FINALIZE quando conclusivo 00.
 * Não faz retry de TX_START. Não trata 99 como aprovação. Timeout ≠ cancelamento.
 *
 * Usado pelo DestaxaRealAdapter.autorizarPagamento (fluxo TefManager), isolado do
 * harness MRT-20 e sem alterar o contrato genérico do TefManager além do retorno.
 */

const {
  OPERACOES,
  TIPOS_ACAO,
  CLASSIFICACAO_CODIGO,
  FINALIZACAO_CONFIRMAR,
  FINALIZACAO_CANCELAR,
  ERROS,
  transacaoRealHabilitada
} = require('./destaxaConstantes');
const { homologacaoDiaHabilitada } = require('./destaxaHomologacaoDia');
const { ERROS_HOST } = require('./destaxaNativeHostProtocolo');
const {
  extrairEvidenciasRetorno00,
  classificarRetornoA1,
  evidenciarAbortoTimeoutDestaxa,
  parseParametrosDestaxa
} = require('./destaxaProtocolo');

const MAX_CONTINUES_PADRAO = 32;
/** QR PIX fica na maquineta até o timeout do Client (~3 min). 32 passos encerra antes. */
const MAX_CONTINUES_QR_PIX = 120;

const CICLO_ERROS = Object.freeze({
  TX_START_REPETIDO: 'DESTAXA_CICLO_TX_START_REPETIDO',
  CONTINUIDADE_SEM_RESPOSTA: 'DESTAXA_CICLO_CONTINUIDADE_SEM_RESPOSTA',
  LIMITE_CONTINUE: 'DESTAXA_CICLO_LIMITE_CONTINUE',
  HOST_ENCERRADO: 'DESTAXA_CICLO_HOST_ENCERRADO',
  HOST_BUSY: 'DESTAXA_CICLO_HOST_BUSY',
  INCONCLUSIVO: 'DESTAXA_CICLO_INCONCLUSIVO',
  INIT_OU_GATE: 'DESTAXA_CICLO_BLOQUEADO_PRE_TX',
  /** TEF-DESTAXA-51.25 — FINALIZE(0) bloqueado sem evidências 00 persistidas/confirmadas */
  EVIDENCIAS_NAO_PERSISTIDAS: 'DESTAXA_CICLO_EVIDENCIAS_NAO_PERSISTIDAS',
  A1_BLOQUEADO: 'DESTAXA_CICLO_A1_BLOQUEADO',
  /** Teste 18 — F1/comunicação no TX_START sem captura (PinPad/Client inacessível) */
  FALHA_PINPAD: ERROS.DESTAXA_PINPAD_COMUNICACAO_FALHOU
});

function bridgeUsaDriverNativo(bridge) {
  try {
    const orq = typeof bridge?.getOrquestradorTransacao === 'function'
      ? bridge.getOrquestradorTransacao()
      : null;
    return orq?._driver?.nome === 'native';
  } catch (_) {
    return false;
  }
}

/** Gate env ON ou permit excepcional one-shot já instalado no orquestrador. */
function bridgePossuiGateOuExcepcional(bridge) {
  if (transacaoRealHabilitada() || homologacaoDiaHabilitada()) return true;
  try {
    const orq = typeof bridge?.getOrquestradorTransacao === 'function'
      ? bridge.getOrquestradorTransacao()
      : null;
    const permit = typeof orq?.obterPermitExcepcional === 'function'
      ? orq.obterPermitExcepcional()
      : null;
    if (permit && permit.exceptional === true && permit.oneShot === true) return true;
  } catch (_) { /* ignore */ }
  return false;
}

function bloquearCicloPorGate(passos, transactionId, soContinuidade = false) {
  return {
    sucesso: false,
    conclusivo: true,
    retryAllowed: false,
    codigo: CICLO_ERROS.INIT_OU_GATE,
    mensagem: 'Ciclo CRT bloqueado: gate financeiro OFF — TX_START/CONTINUE/FINALIZE nativos recusados',
    financialState: 'UNKNOWN',
    transactionId: transactionId || null,
    ciclo: {
      passos,
      txStartExecutado: false,
      continues: 0,
      finalizado: false,
      soContinuidade: soContinuidade === true
    },
    reconciliacaoObrigatoria: false
  };
}

function validarPermitPixTef28(permit, deps) {
  const meta = deps.tef28Meta || {};
  const valorCentavos = Number(deps.valorCentavos);
  const vendaId = Number(deps.vendaId);
  const modalidade = String(permit?.modalidade || '').trim().toLowerCase();
  const modalidadeMeta = String(meta.modalidade || '').trim().toLowerCase();
  const permitId = String(permit?.permitId || '').trim();
  const authorizationId = String(permit?.authorizationId || '').trim();
  const fase = String(permit?.fase || '').trim().toUpperCase();
  const operacao = String(permit?.operacao || '').trim().toUpperCase();
  const operacaoMeta = String(meta.operacao || '').trim().toUpperCase();
  const consumidoEm = permit?.consumidoEm || null;
  const diagnostico = {
    exceptional: { ok: permit?.exceptional === true },
    oneShot: { ok: permit?.oneShot === true },
    tef28: { ok: permit?.tef28 === true },
    fase: { ok: fase === 'PAGAMENTO', recebido: fase || null, esperado: 'PAGAMENTO' },
    slot: {
      ok: permit?.slotId === 'TEF27-PIX' && permit?.slotId === meta.slotId,
      recebido: permit?.slotId || null,
      meta: meta.slotId || null,
      esperado: 'TEF27-PIX'
    },
    modalidade: {
      ok: ['pix', 'pix_tef'].includes(modalidade)
        && ['pix', 'pix_tef'].includes(modalidadeMeta),
      permit: modalidade || null,
      meta: modalidadeMeta || null
    },
    operacao: {
      ok: operacao === OPERACOES.PIX && operacaoMeta === OPERACOES.PIX,
      permit: operacao || null,
      meta: operacaoMeta || null,
      esperado: OPERACOES.PIX
    },
    venda: {
      ok: Number.isSafeInteger(vendaId) && vendaId > 0
        && Number(permit?.vendaId) === vendaId
        && Number(meta.vendaId) === vendaId,
      permit: permit?.vendaId ?? null,
      meta: meta.vendaId ?? null,
      ciclo: Number.isSafeInteger(vendaId) ? vendaId : null
    },
    // TEF-HML-VALOR-01 / 2º PIX: o stamp do slot/meta pode ficar em 100 (rearme);
    // o valor efetivo está no permit já sincronizado no consumo. Só exige permit≡ciclo.
    valor: {
      ok: Number.isFinite(valorCentavos)
        && Number(permit?.valorCentavos) === valorCentavos,
      permitCentavos: permit?.valorCentavos ?? null,
      metaCentavos: meta.valorCentavos ?? null,
      cicloCentavos: Number.isFinite(valorCentavos) ? valorCentavos : null
    },
    identidade: {
      ok: Boolean(permitId) && authorizationId === permitId,
      permitId: permitId || null,
      authorizationId: authorizationId || null
    },
    consumo: {
      ok: Number.isFinite(Date.parse(consumidoEm))
        && permit?.retryAllowed === false
        && permit?.revogado !== true
        && permit?.resultado == null,
      consumidoEm,
      retryAllowed: permit?.retryAllowed ?? null,
      revogado: permit?.revogado === true,
      resultadoPresente: permit?.resultado != null
    },
    capability: { ok: null, codigo: null },
    ledger: { ok: null, codigo: 'NAO_VALIDADO' }
  };
  const prevalidacaoOk = diagnostico.exceptional.ok
    && diagnostico.oneShot.ok
    && diagnostico.tef28.ok
    && diagnostico.fase.ok
    && diagnostico.slot.ok
    && diagnostico.modalidade.ok
    && diagnostico.operacao.ok
    && diagnostico.venda.ok
    && diagnostico.valor.ok
    && diagnostico.identidade.ok
    && diagnostico.consumo.ok;
  if (!prevalidacaoOk) {
    return {
      ok: false,
      codigo: ERROS.DESTAXA_OPERACAO_NAO_PERMITIDA,
      diagnostico
    };
  }

  const { validarPermitExcepcional } = require('./destaxaAutorizacaoExcepcional');
  const check = validarPermitExcepcional(permit, {
    valorCentavos,
    tipoPdv: 'pix',
    operacao: OPERACOES.PIX
  });
  diagnostico.capability = {
    ok: check.ok === true && check.tef28 === true,
    codigo: check.codigo || null
  };
  if (!check.ok || check.tef28 !== true) {
    return {
      ok: false,
      codigo: check.codigo || ERROS.DESTAXA_OPERACAO_NAO_PERMITIDA,
      diagnostico
    };
  }

  const tef28 = require('./destaxaHomologacaoTef28Ativacao');
  const ledgerCheck = tef28.validarPermitPagamentoConsumidoTef28({
    permitId,
    sessaoId: permit.sessaoId,
    consumidoEm,
    slotId: permit.slotId,
    vendaId,
    valorCentavos,
    modalidade,
    operacao: OPERACOES.PIX
  });
  diagnostico.ledger = {
    ok: ledgerCheck.ok === true,
    codigo: ledgerCheck.codigo || null
  };
  return {
    ...ledgerCheck,
    diagnostico
  };
}

function codigoDe(resultado) {
  return String(resultado?.codigoDestaxa || resultado?.codigo || '').trim().toUpperCase();
}

function ehHostMorto(resultado) {
  const c = codigoDe(resultado);
  return c === ERROS_HOST.HOST_OFFLINE
    || c === ERROS_HOST.HOST_CRASHED
    || c === ERROS_HOST.HOST_UNAVAILABLE
    || c === CICLO_ERROS.HOST_ENCERRADO
    || resultado?.hostError === ERROS_HOST.HOST_OFFLINE;
}

function ehHostBusy(resultado) {
  const c = codigoDe(resultado);
  return c === ERROS_HOST.HOST_BUSY || c === CICLO_ERROS.HOST_BUSY;
}

function _parametrosDeResultado(resultado) {
  if (resultado?.parametros && typeof resultado.parametros === 'object') {
    return resultado.parametros;
  }
  return parseParametrosDestaxa(resultado?.saida || '');
}

function ehOperacaoPix(operacao) {
  return String(operacao || '').toUpperCase().includes('PIX');
}

function semCaptura(resultado) {
  return !String(resultado?.nsu || '').trim() && !String(resultado?.autorizacao || '').trim();
}

/** Teste 16: timeout do Client na leitura do QR, sem NSU. Cartão não entra. */
function ehTimeoutLeituraQrPix(resultado, operacao) {
  if (!ehOperacaoPix(operacao) || !semCaptura(resultado)) return false;
  const bruto = codigoDe(resultado);
  const num = /^\d+$/.test(bruto) ? (bruto.replace(/^0+/, '') || '0') : bruto;
  if (num === '99') return false;
  if (num === '8' || num === '9') return true;
  const classe = String(resultado?.classificacao || '').toUpperCase();
  const estado = String(resultado?.estado || resultado?.financialState || '').toUpperCase();
  if (classe === 'TIMEOUT' || estado === 'TIMEOUT') return true;
  return evidenciarAbortoTimeoutDestaxa(_parametrosDeResultado(resultado), bruto);
}

function fecharTimeoutQrPix(resultado, transactionId, ciclo) {
  return {
    sucesso: false,
    conclusivo: true,
    inconclusivo: false,
    retryAllowed: false,
    negado: true,
    timeoutQrPix: true,
    status: 'nao_realizada',
    codigo: codigoDe(resultado) || '09',
    codigoDestaxa: codigoDe(resultado) || '09',
    classificacao: 'TIMEOUT',
    // INEXISTENT: não realizada comprovada (sem NSU). Não deixar TIMEOUT na trava do host.
    financialState: 'INEXISTENT',
    mensagem: 'Tempo esgotado na leitura do QR Code. Transação finalizada sem cobrança.',
    operacao: 'PIX',
    tipo: 'pix_tef',
    transactionId,
    resultadoUltimo: resultado,
    ciclo,
    reconciliacaoObrigatoria: false,
    finalizeExecutado: false
  };
}

/**
 * Teste 17 — cancelamento voluntário da leitura do QR (FINALIZE 9 no mesmo ciclo).
 * Distinto do timeout (Teste 16): aqui a aplicação envia o cancelamento do fluxo.
 */
function fecharSeAbortQrJaConfirmado(atual, transactionId, cicloBase = {}) {
  try {
    const sinalPos = require('./destaxaPixAbortSinal');
    const abortResolvido = typeof sinalPos.obterResultadoAbortPix === 'function'
      ? sinalPos.obterResultadoAbortPix(transactionId)
      : null;
    if (abortResolvido && abortResolvido.cancelConfirmed === true) {
      return fecharCancelamentoQrPix(atual, transactionId, {
        ...cicloBase,
        finalizado: true,
        abortSolicitado: true
      }, {
        cancelConfirmed: true,
        dll_chamada: abortResolvido.dll_chamada === true,
        finalizeExecutado: true,
        financialState: 'CONFIRMED_CANCELLED',
        codigo: abortResolvido.codigo || '09',
        mensagem: abortResolvido.mensagem
          || 'Leitura do QR Code cancelada pelo operador. Nenhuma cobrança realizada.'
      });
    }
  } catch (_) { /* best-effort */ }
  if (atual && atual.canceladoPorFinalize9 === true) {
    return fecharCancelamentoQrPix(atual, transactionId, {
      ...cicloBase,
      finalizado: true,
      abortSolicitado: true
    }, {
      cancelConfirmed: true,
      dll_chamada: true,
      finalizeExecutado: true,
      financialState: 'CONFIRMED_CANCELLED',
      codigo: codigoDe(atual) || '09',
      mensagem: 'Leitura do QR Code cancelada pelo operador. Nenhuma cobrança realizada.'
    });
  }
  return null;
}

function fecharCancelamentoQrPix(resultado, transactionId, ciclo, extras = {}) {
  // Preferir código do abort (ex.: PIX_ABORT_*) ao último 99 do CONTINUE.
  const codigo = extras.codigo || codigoDe(resultado) || '09';
  const cancelConfirmed = extras.cancelConfirmed === true
    || String(resultado?.status || '').toLowerCase() === 'cancelado'
    || extras.financialState === 'CONFIRMED_CANCELLED';
  return {
    sucesso: false,
    conclusivo: cancelConfirmed === true,
    inconclusivo: cancelConfirmed !== true,
    retryAllowed: false,
    cancelado: cancelConfirmed === true,
    cancelConfirmed: cancelConfirmed === true,
    abortQrPix: true,
    timeoutQrPix: false,
    status: cancelConfirmed ? 'cancelado' : 'pendente',
    codigo,
    codigoDestaxa: codigoDe(resultado) || codigo,
    classificacao: cancelConfirmed ? 'CANCELADO' : 'UNKNOWN',
    financialState: cancelConfirmed ? 'CONFIRMED_CANCELLED' : (extras.financialState || 'UNKNOWN'),
    mensagem: extras.mensagem
      || (cancelConfirmed
        ? 'Leitura do QR Code cancelada pelo operador. Nenhuma cobrança realizada.'
        : 'Cancelamento da leitura do QR solicitado — reconciliação obrigatória'),
    operacao: 'PIX',
    tipo: 'pix_tef',
    transactionId,
    resultadoUltimo: resultado,
    ciclo,
    reconciliacaoObrigatoria: cancelConfirmed !== true,
    finalizeExecutado: extras.finalizeExecutado === true,
    confirmacaoEnviada: FINALIZACAO_CANCELAR,
    dll_chamada: extras.dll_chamada === true
  };
}

async function tentarAbortQrPixNoCiclo(ctx) {
  const {
    bridge,
    transactionId,
    passos,
    emitir,
    txStartExecutado,
    soContinuidade,
    continues,
    atual,
    operacao
  } = ctx;
  if (!ehOperacaoPix(operacao) || !transactionId) {
    return null;
  }
  let sinal;
  try {
    sinal = require('./destaxaPixAbortSinal');
  } catch (_) {
    return null;
  }
  const pedido = sinal.consumirAbortPixPendente(transactionId);
  if (!pedido) {
    return null;
  }

  const realAbort = (() => {
    const v = String(process.env.DESTAXA_PIX_ABORT_REAL_ENABLED || '').trim().toLowerCase();
    return v === '1' || v === 'true' || v === 'on';
  })();

  if (!realAbort) {
    const simulado = {
      dll_chamada: false,
      inconclusivo: true,
      financialState: 'UNKNOWN',
      codigo: 'PIX_ABORT_REAL_DESABILITADO',
      status: 'pendente',
      mensagem: 'FINALIZE(9) no ciclo QR; execução real desabilitada até DESTAXA_PIX_ABORT_REAL_ENABLED=1',
      confirmacaoEnviada: FINALIZACAO_CANCELAR
    };
    sinal.resolverAbortPixNoCiclo(transactionId, simulado);
    return fecharCancelamentoQrPix(atual, transactionId, {
      passos,
      txStartExecutado: txStartExecutado === true,
      continues,
      finalizado: false,
      soContinuidade: soContinuidade === true,
      abortSolicitado: true
    }, {
      cancelConfirmed: false,
      dll_chamada: false,
      finalizeExecutado: false,
      financialState: 'UNKNOWN',
      codigo: 'PIX_ABORT_REAL_DESABILITADO',
      mensagem: simulado.mensagem
    });
  }

  emitir('TX_FINALIZE', {
    confirmacao: FINALIZACAO_CANCELAR,
    motivo: 'teste_17_cancelar_leitura_qr',
    abortQrPix: true
  });
  try {
    const finalizado = await bridge.finalizarTransacaoDestaxa(FINALIZACAO_CANCELAR, {
      transactionId
    });
    emitir('TX_FINALIZE_RESULT', {
      confirmacao: FINALIZACAO_CANCELAR,
      codigoDestaxa: codigoDe(finalizado),
      abortQrPix: true
    });
    const cancelConfirmed = String(finalizado?.status || '').toLowerCase() === 'cancelado'
      || String(codigoDe(finalizado)) === '09'
      || String(codigoDe(finalizado)) === '9'
      || String(codigoDe(finalizado)) === '00'
      || finalizado?.financialState === 'CONFIRMED_CANCELLED'
      || finalizado?.cancelConfirmed === true;
    const payloadAbort = {
      ...finalizado,
      dll_chamada: true,
      confirmacaoEnviada: FINALIZACAO_CANCELAR,
      cancelConfirmed,
      financialState: cancelConfirmed
        ? 'CONFIRMED_CANCELLED'
        : (finalizado?.financialState || 'UNKNOWN')
    };
    sinal.resolverAbortPixNoCiclo(transactionId, payloadAbort);
    return fecharCancelamentoQrPix(finalizado || atual, transactionId, {
      passos,
      txStartExecutado: txStartExecutado === true,
      continues,
      finalizado: true,
      soContinuidade: soContinuidade === true,
      abortSolicitado: true
    }, {
      cancelConfirmed,
      dll_chamada: true,
      finalizeExecutado: true,
      financialState: payloadAbort.financialState,
      codigo: codigoDe(finalizado) || '09',
      mensagem: cancelConfirmed
        ? 'Leitura do QR Code cancelada pelo operador. Nenhuma cobrança realizada.'
        : (finalizado?.mensagem || 'Cancelamento QR inconclusivo')
    });
  } catch (err) {
    const falha = {
      dll_chamada: false,
      inconclusivo: true,
      financialState: 'UNKNOWN',
      codigo: 'PIX_ABORT_FALHA_COMUNICACAO',
      mensagem: err && err.message ? err.message : 'Falha ao FINALIZE(9) no ciclo QR'
    };
    sinal.resolverAbortPixNoCiclo(transactionId, falha);
    return fecharCancelamentoQrPix(atual, transactionId, {
      passos,
      txStartExecutado: txStartExecutado === true,
      continues,
      finalizado: false,
      soContinuidade: soContinuidade === true,
      abortSolicitado: true
    }, {
      cancelConfirmed: false,
      dll_chamada: false,
      finalizeExecutado: false,
      financialState: 'UNKNOWN',
      codigo: falha.codigo,
      mensagem: falha.mensagem
    });
  }
}

function ehInconclusivo(resultado) {
  const c = codigoDe(resultado);
  if (c === '08') return true;
  if (resultado?.financialState === 'UNKNOWN') return true;
  if (resultado?.classificacao === CLASSIFICACAO_CODIGO.TIMEOUT) return true;
  if (resultado?.classificacao === CLASSIFICACAO_CODIGO.UNKNOWN) return true;
  if (resultado?.classificacao === CLASSIFICACAO_CODIGO.UNCONFIRMED) return true;
  if (resultado?.estado === 'TIMEOUT' || resultado?.estado === 'UNKNOWN') return true;
  // 09 + resposta 78 / mensagem de tempo: aborto do Client por timeout — UNKNOWN, não recusa.
  if (evidenciarAbortoTimeoutDestaxa(_parametrosDeResultado(resultado), c)) return true;
  return false;
}

/** Códigos Destaxa de falha de comunicação no Client (docs/09) — sem captura financeira. */
function ehFalhaComunicacaoClient(resultado) {
  const c = codigoDe(resultado);
  return ['F0', 'F1', 'F2', 'FF', 'FE'].includes(c);
}

function fecharFalhaComunicacaoPinpad(resultado, transactionId, cicloMeta = {}) {
  return {
    sucesso: false,
    conclusivo: true,
    inconclusivo: false,
    retryAllowed: false,
    codigo: CICLO_ERROS.FALHA_PINPAD,
    codigoDestaxa: codigoDe(resultado) || 'F1',
    mensagem: 'Falha de conexão com o PinPad. Transação não realizada — nenhuma cobrança foi enviada.',
    financialState: 'INEXISTENT',
    estado: 'ERROR',
    transactionId: resultado?.contexto?.transactionId || transactionId,
    resultadoUltimo: resultado,
    ciclo: {
      passos: cicloMeta.passos || [],
      txStartExecutado: cicloMeta.txStartExecutado !== false,
      continues: cicloMeta.continues || 0,
      finalizado: true
    },
    reconciliacaoObrigatoria: false,
    falhaComunicacaoPinpad: true
  };
}

function ehAcaoRequerida(resultado) {
  return resultado?.requerContinuacao === true
    || codigoDe(resultado) === '99'
    || resultado?.classificacao === CLASSIFICACAO_CODIGO.ACTION_REQUIRED;
}

function ehSucessoConclusivo(resultado) {
  return resultado?.sucesso === true
    || codigoDe(resultado) === '00'
    || resultado?.classificacao === CLASSIFICACAO_CODIGO.SUCCESS;
}

function ehNegado(resultado) {
  const c = codigoDe(resultado);
  if (evidenciarAbortoTimeoutDestaxa(_parametrosDeResultado(resultado), c)) {
    return false;
  }
  return ['03', '04', '09'].includes(c)
    || resultado?.classificacao === CLASSIFICACAO_CODIGO.DENIED;
}

function ehA1(resultado) {
  return codigoDe(resultado) === 'A1';
}

function fecharBloqueioA1({
  resultado,
  transactionId,
  passos,
  continues,
  txStartExecutado,
  soContinuidade,
  origemApi
}) {
  const meta = classificarRetornoA1(origemApi || 'iniciaTransacaoDestaxa', {
    transactionId: resultado?.contexto?.transactionId || transactionId || null
  });
  return {
    sucesso: false,
    conclusivo: false,
    inconclusivo: true,
    retryAllowed: false,
    bloqueadoA1: true,
    codigo: CICLO_ERROS.A1_BLOQUEADO,
    codigoDestaxa: 'A1',
    mensagem: meta.mensagem,
    financialState: 'BLOCKED',
    estado: 'BLOCKED',
    a1: meta,
    resultadoUltimo: resultado,
    resultadoInicio: null,
    evidencias: null,
    finalizeExecutado: false,
    transactionId: meta.transactionId,
    ciclo: {
      passos,
      txStartExecutado: txStartExecutado === true,
      continues,
      finalizado: false,
      soContinuidade: soContinuidade === true
    },
    reconciliacaoObrigatoria: true
  };
}

async function _confirmarPersistenciaEvidencias00({
  persistirEvidencias,
  exigirEvidencias,
  transactionId,
  resultado00,
  evidencias,
  operacao,
  emitir
}) {
  emitir('RECEBER_00', {
    codigoDestaxa: '00',
    nsu: evidencias?.nsu || null,
    temAutorizacao: Boolean(evidencias?.autorizacao),
    temComprovante1via: Boolean(evidencias?.comprovanteCliente),
    temComprovante2via: Boolean(evidencias?.comprovanteLoja)
  });
  emitir('EXTRAIR_EVIDENCIAS', {
    completa: evidencias?.completa === true,
    parcial: evidencias?.parcial === true
  });

  if (exigirEvidencias !== true && typeof persistirEvidencias !== 'function') {
    return {
      ok: true,
      skipped: true,
      evidencias,
      confirmada: false
    };
  }

  if (typeof persistirEvidencias !== 'function') {
    return {
      ok: false,
      codigo: CICLO_ERROS.EVIDENCIAS_NAO_PERSISTIDAS,
      mensagem: 'FINALIZE(0) bloqueado: callback de persistência de evidências 00 ausente',
      evidencias
    };
  }

  if (evidencias?.completa !== true) {
    return {
      ok: false,
      codigo: CICLO_ERROS.EVIDENCIAS_NAO_PERSISTIDAS,
      mensagem: 'FINALIZE(0) bloqueado: evidências do retorno 00 incompletas (NSU ausente)',
      evidencias,
      parcial: true
    };
  }
  const validacaoPix = validarEvidenciasPixParaFinalize(evidencias, operacao);
  if (!validacaoPix.ok) {
    return {
      ok: false,
      codigo: validacaoPix.codigo,
      mensagem: validacaoPix.mensagem,
      evidencias,
      parcial: true
    };
  }

  emitir('PERSISTIR_EVIDENCIAS', { transactionId });
  let resultado;
  try {
    resultado = await persistirEvidencias({
      transactionId,
      resultado00,
      evidencias
    });
  } catch (error) {
    return {
      ok: false,
      codigo: error.codigo || error.code || CICLO_ERROS.EVIDENCIAS_NAO_PERSISTIDAS,
      mensagem: `FINALIZE(0) bloqueado: falha ao persistir evidências 00: ${error.message}`,
      evidencias
    };
  }

  const txId = transactionId == null ? '' : String(transactionId).trim();
  const confirmada = resultado?.ok === true
    && resultado?.confirmada === true
    && resultado?.duravel === true
    && String(resultado.transactionId || '') === txId
    && resultado?.evidencias?.nsu
    && String(resultado.evidencias.nsu) === String(evidencias.nsu);
  const confirmacaoPixValida = String(operacao || '').toUpperCase() !== OPERACOES.PIX
    || (
      resultado?.evidencias?.autorizacao
      && String(resultado.evidencias.autorizacao) === String(evidencias.autorizacao)
      && String(resultado?.evidencias?.transacao_autorizacao || '') === String(evidencias.transacao_autorizacao || '')
    );
  const confirmadaFinal = confirmada && confirmacaoPixValida;

  emitir('CONFIRMAR_PERSISTENCIA', {
    confirmada: confirmadaFinal,
    codigo: resultado?.codigo || null
  });

  if (!confirmadaFinal) {
    return {
      ok: false,
      codigo: resultado?.codigo || CICLO_ERROS.EVIDENCIAS_NAO_PERSISTIDAS,
      mensagem: resultado?.mensagem
        || 'FINALIZE(0) bloqueado: persistência das evidências 00 não confirmada',
      evidencias,
      persistencia: resultado || null
    };
  }

  return {
    ok: true,
    confirmada: true,
    evidencias: resultado.evidencias || evidencias,
    persistencia: resultado
  };
}

function validarEvidenciasPixParaFinalize(evidencias, operacao) {
  if (String(operacao || '').toUpperCase() !== OPERACOES.PIX) {
    return { ok: true, nsu: evidencias?.nsu || null, txid: evidencias?.autorizacao || null };
  }
  const nsu = evidencias?.nsu || evidencias?.transacao_nsu || null;
  const txid = evidencias?.autorizacao || evidencias?.transacao_autorizacao || null;
  if (!String(nsu || '').trim() || !String(txid || '').trim()) {
    return {
      ok: false,
      codigo: CICLO_ERROS.EVIDENCIAS_NAO_PERSISTIDAS,
      mensagem: 'FINALIZE(0) bloqueado: PIX exige NSU e TXID/autorização persistidos'
    };
  }
  return { ok: true, nsu: String(nsu).trim(), txid: String(txid).trim() };
}

/**
 * TEF-17 — confirmação pré-CONTINUE exige igualdade estrita com a resposta
 * persistida. O contrato DISPLAY normaliza para `{ displayAck: true }`; emitir
 * `{ informacao: '' }` nesse tipo faz o deep-equal falhar após gravar/reservar
 * (bloqueio "reserva durável, identidade e resposta não foram confirmadas")
 * mesmo com PinPad já tendo lido o cartão.
 */
function respostasContinuidadeEquivalentes(a, b) {
  if (isDeepStrictEqual(a, b)) return true;
  const vazia = (r) => r && typeof r === 'object'
    && (
      r.displayAck === true
      || r.entradaVazia === true
      || (Object.prototype.hasOwnProperty.call(r, 'informacao') && String(r.informacao) === '')
    )
    && Object.keys(r).every((k) => ['displayAck', 'entradaVazia', 'informacao'].includes(k));
  return vazia(a) && vazia(b);
}

/**
 * Resolve resposta para continuaTransacaoDestaxa sem inventar coleta/opção.
 * DISPLAY → `{ displayAck: true }` (entrada vazia na DLL; alinhado ao contrato).
 * COLETA PinPad (cartão/senha no terminal) → informacao vazia (MRT-50.74 / 51.05) — não inventa PAN.
 * COLETA/OPCAO tipadas → fila explícita do chamador / PDV.
 */
function resolverRespostaContinuidade(acao, filaRespostas) {
  const {
    ehColetaDelegadaAoPinPad,
    registrarEventoContinuidade,
    ESTADOS_CONTINUIDADE
  } = require('./destaxaContinuidadeEstados');
  const tipo = acao?.tipo || null;
  // Mensagem PinPad (insira cartão/senha) tipada como DISPLAY / sem tipo:
  // manter ciclo com ack de DISPLAY (displayAck), não informacao vazia —
  // validarRespostaOperador(DISPLAY) sempre persiste `{ displayAck: true }`.
  if ((tipo === TIPOS_ACAO.DISPLAY || tipo == null) && ehColetaDelegadaAoPinPad(acao)) {
    registrarEventoContinuidade('pinpad_ack_vazio', {
      estado: ESTADOS_CONTINUIDADE.CONTINUANDO,
      tipoAcao: tipo || TIPOS_ACAO.DISPLAY,
      chave: acao?.chave || null,
      origem: 'pinpad_ack_vazio'
    });
    return { ok: true, resposta: { displayAck: true }, origem: 'pinpad_ack_vazio' };
  }
  if (tipo === TIPOS_ACAO.DISPLAY || tipo == null) {
    return { ok: true, resposta: { displayAck: true }, origem: 'display_ack' };
  }
  if (tipo === TIPOS_ACAO.COLETA && ehColetaDelegadaAoPinPad(acao)) {
    registrarEventoContinuidade('pinpad_ack_vazio', {
      estado: ESTADOS_CONTINUIDADE.CONTINUANDO,
      tipoAcao: tipo,
      chave: acao?.chave || null,
      origem: 'pinpad_ack_vazio'
    });
    return { ok: true, resposta: { informacao: '' }, origem: 'pinpad_ack_vazio' };
  }
  // PIX-TEF-01 — QR (RTF §3 tipo TXT/PNG): exige PDV exibir; ack = displayAck/entrada vazia.
  try {
    const { ehExibicaoQrPix } = require('./destaxaProtocolo');
    if (tipo === TIPOS_ACAO.COLETA && ehExibicaoQrPix(acao)) {
      if (Array.isArray(filaRespostas) && filaRespostas.length > 0) {
        const proxima = filaRespostas.shift();
        if (proxima && (proxima.displayAck === true || proxima.entradaVazia === true
          || (proxima.informacao != null && String(proxima.informacao) === ''))) {
          return { ok: true, resposta: { displayAck: true }, origem: 'pix_qr_ack' };
        }
        if (proxima != null) {
          return {
            ok: true,
            resposta: typeof proxima === 'object' ? proxima : { informacao: String(proxima) },
            origem: 'fila'
          };
        }
      }
      registrarEventoContinuidade('pix_qr_aguardando_pdv', {
        estado: ESTADOS_CONTINUIDADE.AGUARDANDO_RESPOSTA_OPERADOR,
        tipoAcao: tipo,
        codigo: CICLO_ERROS.CONTINUIDADE_SEM_RESPOSTA
      });
      return {
        ok: false,
        codigo: CICLO_ERROS.CONTINUIDADE_SEM_RESPOSTA,
        mensagem: 'Ação COLETA PIX QR exige exibição no PDV e ack (displayAck) — 99 não é aprovação'
      };
    }
  } catch (_) { /* best-effort */ }
  if (tipo === TIPOS_ACAO.COLETA || tipo === TIPOS_ACAO.OPCAO) {
    if (!Array.isArray(filaRespostas) || filaRespostas.length === 0) {
      registrarEventoContinuidade('sem_resposta_fila', {
        estado: ESTADOS_CONTINUIDADE.AGUARDANDO_RESPOSTA_OPERADOR,
        tipoAcao: tipo,
        chave: acao?.chave || null,
        codigo: CICLO_ERROS.CONTINUIDADE_SEM_RESPOSTA
      });
      return {
        ok: false,
        codigo: CICLO_ERROS.CONTINUIDADE_SEM_RESPOSTA,
        mensagem: `Ação ${tipo} exige resposta explícita na fila respostasContinuidade — 99 não é aprovação`
      };
    }
    const proxima = filaRespostas.shift();
    if (proxima == null) {
      return {
        ok: false,
        codigo: CICLO_ERROS.CONTINUIDADE_SEM_RESPOSTA,
        mensagem: `Fila vazia para ação ${tipo}`
      };
    }
    if (typeof proxima === 'string' || typeof proxima === 'number') {
      return { ok: true, resposta: { informacao: String(proxima) }, origem: 'fila' };
    }
    return { ok: true, resposta: proxima, origem: 'fila' };
  }
  return {
    ok: false,
    codigo: CICLO_ERROS.CONTINUIDADE_SEM_RESPOSTA,
    mensagem: `Tipo de ação 99 não suportado para auto-continuidade: ${tipo}`
  };
}

/**
 * @param {object} deps
 * @param {object} deps.bridge - DestaxaHostBridge / NativeBridge (mesma instância do ciclo)
 * @param {string} [deps.operacao]
 * @param {object} deps.camposEntrada
 * @param {string|null} [deps.transactionId]
 * @param {array} [deps.respostasContinuidade]
 * @param {number} [deps.maxContinues]
 * @param {function} [deps.onPasso]
 */
async function executarCicloCrt(deps = {}) {
  const bridge = deps.bridge;
  const operacao = String(deps.operacao || OPERACOES.CRT).toUpperCase();
  const camposEntrada = deps.camposEntrada || {};
  const transactionId = deps.transactionId != null ? String(deps.transactionId) : null;
  const fila = Array.isArray(deps.respostasContinuidade)
    ? [...deps.respostasContinuidade]
    : [];
  const maxContinues = Number.isInteger(deps.maxContinues) && deps.maxContinues > 0
    ? deps.maxContinues
    : MAX_CONTINUES_PADRAO;
  const onPasso = typeof deps.onPasso === 'function' ? deps.onPasso : null;

  const passos = [];
  let txStartExecutado = false;
  let continues = 0;

  const emitir = (passo, detalhe) => {
    const entrada = { passo, em: new Date().toISOString(), ...detalhe };
    passos.push(entrada);
    if (onPasso) onPasso(entrada);
    return entrada;
  };

  const fecharInconclusivo = (resultado, motivo) => ({
    sucesso: false,
    conclusivo: false,
    inconclusivo: true,
    retryAllowed: false,
    codigo: CICLO_ERROS.INCONCLUSIVO,
    codigoDestaxa: codigoDe(resultado) || null,
    mensagem: motivo || 'Resultado inconclusivo — reconciliação obrigatória; sem nova cobrança automática',
    financialState: resultado?.financialState || 'UNKNOWN',
    estado: resultado?.estado || null,
    transactionId: resultado?.contexto?.transactionId || transactionId,
    resultadoUltimo: resultado,
    ciclo: { passos, txStartExecutado, continues, finalizado: false },
    reconciliacaoObrigatoria: true
  });

  // Preferir o permit da cobrança atual (deps). O orquestrador pode ainda ter o
  // permit CONSUMED/CONFIRMADO do PIX anterior — não pode sobrescrever o novo.
  let permitCiclo = deps.exceptionalPermit || null;
  try {
    const orq = typeof bridge?.getOrquestradorTransacao === 'function'
      ? bridge.getOrquestradorTransacao()
      : null;
    if (permitCiclo && typeof orq?.definirPermitExcepcional === 'function') {
      orq.definirPermitExcepcional(permitCiclo);
    } else if (!permitCiclo && typeof orq?.obterPermitExcepcional === 'function') {
      permitCiclo = orq.obterPermitExcepcional() || null;
    }
  } catch (_) { /* ignore */ }
  const pixPermitCheck = operacao === OPERACOES.PIX
    ? validarPermitPixTef28(permitCiclo, deps)
    : null;
  const pixViaTef28 = pixPermitCheck?.ok === true;
  const pixViaHomologacaoDia = operacao === OPERACOES.PIX
    && permitCiclo
    && permitCiclo.homologacaoDia === true
    && (homologacaoDiaHabilitada() || permitCiclo.homologacaoDia === true);
  if (operacao !== OPERACOES.CRT && !pixViaTef28 && !pixViaHomologacaoDia) {
    return {
      sucesso: false,
      conclusivo: true,
      retryAllowed: false,
      codigo: pixPermitCheck?.codigo || ERROS.DESTAXA_OPERACAO_NAO_PERMITIDA,
      mensagem: `Ciclo CRT recusou operação ${operacao}: permit TEF-28 PIX ausente, inválido ou desvinculado`,
      diagnosticoPermitPix: pixPermitCheck?.diagnostico || null,
      ciclo: { passos, txStartExecutado: false, continues: 0, finalizado: false }
    };
  }

  // MRT-27 — ciclo de produção exige identidade persistida quando solicitado
  if (deps.exigirPersistencia === true && (transactionId == null || String(transactionId).trim() === '')) {
    emitir('TX_START_BLOQUEADO', { motivo: 'TEF_PERSISTENCIA_OBRIGATORIA' });
    return {
      sucesso: false,
      conclusivo: true,
      retryAllowed: false,
      codigo: ERROS.TEF_PERSISTENCIA_OBRIGATORIA || 'TEF_PERSISTENCIA_OBRIGATORIA',
      mensagem: 'Ciclo CRT bloqueado: sem transactionId persistido (TefManager)',
      financialState: 'UNKNOWN',
      transactionId: null,
      ciclo: { passos, txStartExecutado: false, continues: 0, finalizado: false },
      reconciliacaoObrigatoria: false
    };
  }

  // MRT-50.67 / 51.02 — gate env ou permit excepcional antes de TX_START nativo
  if (bridgeUsaDriverNativo(bridge) && !bridgePossuiGateOuExcepcional(bridge)) {
    emitir('TX_START_BLOQUEADO', { motivo: ERROS.DESTAXA_REAL_TRANSACTION_DISABLED });
    return bloquearCicloPorGate(passos, transactionId, false);
  }

  txStartExecutado = true;
  emitir('TX_START', { operacao, transactionId });
  // 51.05 — cede event loop do Electron main antes da IPC TX_START (evita NOT_RESPONDING)
  await new Promise((r) => setImmediate(r));
  let atual = await bridge.iniciarTransacaoDestaxa(operacao, camposEntrada, {
    transactionId,
    vendaId: deps.vendaId != null ? deps.vendaId : camposEntrada.venda_id,
    empresaId: deps.empresaId != null ? deps.empresaId : camposEntrada.empresa_id
  });
  emitir('TX_START_RESULT', {
    codigoDestaxa: codigoDe(atual),
    requerContinuacao: ehAcaoRequerida(atual),
    sucesso: atual?.sucesso === true
  });

  const { provaRecusaLocalAntesDoEnvio, montarResultadoCicloRecusaLocal } = require('../registrarRecusaLocalAntesDoEnvio');
  const provaLocal = provaRecusaLocalAntesDoEnvio({
    local: atual?.local === true,
    origem: atual?.origemResposta,
    codigo: codigoDe(atual),
    txStartEnviado: atual?.txStartEnviado,
    inicioNativo: atual?.inicioNativo,
    envioExterno: atual?.envioExterno,
    nsu: atual?.nsu,
    autorizacao: atual?.autorizacao,
    transacaoId: transactionId,
    vendaId: deps.vendaId != null ? deps.vendaId : camposEntrada.venda_id,
    empresaId: deps.empresaId != null ? deps.empresaId : camposEntrada.empresa_id,
    hostSessionId: atual?.hostSessionId
  });
  if (provaLocal.ok) {
    return montarResultadoCicloRecusaLocal({
      resultado: atual,
      transactionId,
      passos,
      vendaId: deps.vendaId != null ? deps.vendaId : camposEntrada.venda_id,
      empresaId: deps.empresaId != null ? deps.empresaId : camposEntrada.empresa_id
    });
  }

  if (ehHostBusy(atual)) {
    return {
      sucesso: false,
      conclusivo: false,
      retryAllowed: false,
      codigo: CICLO_ERROS.HOST_BUSY,
      mensagem: 'Host ocupado — TX_START não concluído; sem retry automático',
      resultadoUltimo: atual,
      ciclo: { passos, txStartExecutado: false, continues: 0, finalizado: false }
    };
  }
  // Busy: marcar que não houve start efetivo para o chamador (flag local já true —
  // reportamos txStartExecutado:false no ciclo pois provedor não aceitou)
  if (ehHostMorto(atual)) {
    return {
      sucesso: false,
      conclusivo: false,
      retryAllowed: false,
      codigo: CICLO_ERROS.HOST_ENCERRADO,
      mensagem: 'Native Host encerrado durante TX_START',
      resultadoUltimo: atual,
      ciclo: { passos, txStartExecutado: true, continues: 0, finalizado: false },
      reconciliacaoObrigatoria: true
    };
  }
  if (ehA1(atual)) {
    emitir('A1_BLOQUEADO', { origemApi: 'iniciaTransacaoDestaxa' });
    return fecharBloqueioA1({
      resultado: atual,
      transactionId,
      passos,
      continues,
      txStartExecutado: true,
      soContinuidade: false,
      origemApi: 'iniciaTransacaoDestaxa'
    });
  }

  // Teste 18 — F1/comunicação no TX_START (sem CONTINUE): PinPad/Client inacessível.
  // Não tratar como UNKNOWN/pendente: sem NSU e sem continuidade, cobrança não existiu.
  if (ehFalhaComunicacaoClient(atual) && !ehAcaoRequerida(atual)) {
    emitir('FALHA_PINPAD_TX_START', {
      codigoDestaxa: codigoDe(atual),
      transactionId
    });
    return fecharFalhaComunicacaoPinpad(atual, transactionId, {
      passos,
      txStartExecutado: true,
      continues
    });
  }

  if (ehInconclusivo(atual)) {
    if (ehTimeoutLeituraQrPix(atual, operacao)) {
      return fecharTimeoutQrPix(atual, transactionId, {
        passos,
        txStartExecutado: true,
        continues,
        finalizado: true,
        soContinuidade: false
      });
    }
    return fecharInconclusivo(atual, 'Timeout/inconclusivo em TX_START');
  }

  return prosseguirCicloAposResultado({
    bridge,
    atual,
    transactionId,
    fila,
    maxContinues,
    passos,
    continues,
    emitir,
    fecharInconclusivo,
    txStartExecutado: true,
    persistirRespostaAntesContinue: deps.persistirRespostaAntesContinue,
    persistirEvidenciasAntesFinalize: deps.persistirEvidenciasAntesFinalize,
    exigirEvidenciasAntesFinalize: deps.exigirEvidenciasAntesFinalize === true,
    operacao
  });
}

/**
 * Continuação explícita do PDV após COLETA/OPCAO — NUNCA chama TX_START.
 * `respostaOperador` é a resposta imediata; `respostasContinuidade` cobre passos seguintes.
 */
async function continuarCicloCrt(deps = {}) {
  const bridge = deps.bridge;
  const transactionId = deps.transactionId != null ? String(deps.transactionId) : null;
  const fila = Array.isArray(deps.respostasContinuidade)
    ? [...deps.respostasContinuidade]
    : [];
  const maxContinues = Number.isInteger(deps.maxContinues) && deps.maxContinues > 0
    ? deps.maxContinues
    : MAX_CONTINUES_PADRAO;
  const onPasso = typeof deps.onPasso === 'function' ? deps.onPasso : null;
  const persistirRespostaAntesContinue = deps.persistirRespostaAntesContinue;
  const passos = [];
  let continues = 0;

  const emitir = (passo, detalhe) => {
    const entrada = { passo, em: new Date().toISOString(), ...detalhe };
    passos.push(entrada);
    if (onPasso) onPasso(entrada);
    return entrada;
  };

  const fecharInconclusivo = (resultado, motivo) => ({
    sucesso: false,
    conclusivo: false,
    inconclusivo: true,
    retryAllowed: false,
    codigo: CICLO_ERROS.INCONCLUSIVO,
    codigoDestaxa: codigoDe(resultado) || null,
    mensagem: motivo || 'Resultado inconclusivo — reconciliação obrigatória; sem nova cobrança automática',
    financialState: resultado?.financialState || 'UNKNOWN',
    estado: resultado?.estado || null,
    transactionId: resultado?.contexto?.transactionId || transactionId,
    resultadoUltimo: resultado,
    ciclo: { passos, txStartExecutado: false, continues, finalizado: false, soContinuidade: true },
    reconciliacaoObrigatoria: true
  });

  // MRT-50.67 / 51.02 — CONTINUE nativo exige gate env OU permit excepcional
  if (bridgeUsaDriverNativo(bridge) && !bridgePossuiGateOuExcepcional(bridge)) {
    emitir('TX_CONTINUE_BLOQUEADO', { motivo: ERROS.DESTAXA_REAL_TRANSACTION_DISABLED });
    return bloquearCicloPorGate(passos, transactionId, true);
  }

  if (deps.respostaOperador == null && fila.length === 0) {
    return {
      sucesso: false,
      conclusivo: false,
      retryAllowed: false,
      codigo: CICLO_ERROS.CONTINUIDADE_SEM_RESPOSTA,
      mensagem: 'continuarCicloCrt exige respostaOperador ou respostasContinuidade',
      requerContinuacao: true,
      ciclo: { passos, txStartExecutado: false, continues: 0, finalizado: false, soContinuidade: true }
    };
  }

  const primeira = deps.respostaOperador != null
    ? (typeof deps.respostaOperador === 'string' || typeof deps.respostaOperador === 'number'
      ? { informacao: String(deps.respostaOperador) }
      : deps.respostaOperador)
    : null;

  let atual;
  if (primeira) {
    const persistencia = await _persistirAntesContinue({
      persistirResposta: persistirRespostaAntesContinue,
      transactionId,
      acao: deps.acaoAtual || null,
      resposta: primeira,
      solicitadaEm: deps.solicitadaEm
    });
    if (!persistencia.ok) {
      return _resultadoPersistenciaContinuidadeFalhou(
        transactionId,
        persistencia,
        passos,
        continues,
        false
      );
    }
    continues += 1;
    emitir('TX_CONTINUE', { n: continues, origemResposta: 'operador_pdv', soContinuidade: true });
    // Despacha exatamente a resposta reservada/confirmada (não o rascunho pré-contrato).
    atual = await bridge.continuarTransacaoDestaxa(persistencia.resposta, { transactionId });
    emitir('TX_CONTINUE_RESULT', {
      n: continues,
      codigoDestaxa: codigoDe(atual),
      requerContinuacao: ehAcaoRequerida(atual)
    });
  } else {
    // Fila-only: monta resposta sintética a partir do próximo item — exige acaoAtual
    const resolucao = resolverRespostaContinuidade(deps.acaoAtual || { tipo: TIPOS_ACAO.COLETA }, fila);
    if (!resolucao.ok) {
      return {
        sucesso: false,
        conclusivo: false,
        retryAllowed: false,
        codigo: resolucao.codigo,
        mensagem: resolucao.mensagem,
        requerContinuacao: true,
        acao: deps.acaoAtual || null,
        ciclo: { passos, txStartExecutado: false, continues: 0, finalizado: false, soContinuidade: true }
      };
    }
    const persistencia = await _persistirAntesContinue({
      persistirResposta: persistirRespostaAntesContinue,
      transactionId,
      acao: deps.acaoAtual || null,
      resposta: resolucao.resposta,
      solicitadaEm: deps.solicitadaEm
    });
    if (!persistencia.ok) {
      return _resultadoPersistenciaContinuidadeFalhou(
        transactionId,
        persistencia,
        passos,
        continues,
        false
      );
    }
    continues += 1;
    emitir('TX_CONTINUE', { n: continues, origemResposta: resolucao.origem, soContinuidade: true });
    atual = await bridge.continuarTransacaoDestaxa(persistencia.resposta, { transactionId });
    emitir('TX_CONTINUE_RESULT', {
      n: continues,
      codigoDestaxa: codigoDe(atual),
      requerContinuacao: ehAcaoRequerida(atual)
    });
  }

  {
    const fechadoAbort = fecharSeAbortQrJaConfirmado(atual, transactionId, {
      passos,
      txStartExecutado: false,
      continues,
      soContinuidade: true
    });
    if (fechadoAbort) return fechadoAbort;
  }

  if (ehHostBusy(atual)) {
    return {
      sucesso: false,
      conclusivo: false,
      retryAllowed: false,
      codigo: CICLO_ERROS.HOST_BUSY,
      mensagem: 'Host ocupado em TX_CONTINUE',
      resultadoUltimo: atual,
      ciclo: { passos, txStartExecutado: false, continues, finalizado: false, soContinuidade: true },
      reconciliacaoObrigatoria: true
    };
  }
  if (ehHostMorto(atual)) {
    return {
      sucesso: false,
      conclusivo: false,
      retryAllowed: false,
      codigo: CICLO_ERROS.HOST_ENCERRADO,
      mensagem: 'Native Host encerrado durante TX_CONTINUE',
      resultadoUltimo: atual,
      ciclo: { passos, txStartExecutado: false, continues, finalizado: false, soContinuidade: true },
      reconciliacaoObrigatoria: true
    };
  }
  if (ehA1(atual)) {
    emitir('A1_BLOQUEADO', { origemApi: 'continuaTransacaoDestaxa' });
    return fecharBloqueioA1({
      resultado: atual,
      transactionId,
      passos,
      continues,
      txStartExecutado: false,
      soContinuidade: true,
      origemApi: 'continuaTransacaoDestaxa'
    });
  }

  if (ehInconclusivo(atual)) {
    if (ehTimeoutLeituraQrPix(atual, deps.operacao)) {
      return fecharTimeoutQrPix(atual, transactionId, {
        passos,
        txStartExecutado: false,
        continues,
        finalizado: true,
        soContinuidade: true
      });
    }
    return fecharInconclusivo(atual, 'Timeout/inconclusivo em TX_CONTINUE');
  }

  return prosseguirCicloAposResultado({
    bridge,
    atual,
    transactionId,
    fila,
    maxContinues,
    passos,
    continues,
    emitir,
    fecharInconclusivo,
    txStartExecutado: false,
    soContinuidade: true,
    persistirRespostaAntesContinue,
    persistirEvidenciasAntesFinalize: deps.persistirEvidenciasAntesFinalize,
    exigirEvidenciasAntesFinalize: deps.exigirEvidenciasAntesFinalize === true,
    operacao: deps.operacao || null
  });
}

/** Orçamento para persistir auto-ack (DISPLAY/PinPad) antes do TX_CONTINUE.
 * Persistência lenta não pode consumir o timeout Destaxa de 120s da AC. */
const PERSIST_AUTOACK_BUDGET_MS = 1500;

function _ehOrigemAutoAckContinuidade(origem) {
  const o = String(origem || '').trim().toLowerCase();
  return o === 'display_ack'
    || o === 'pinpad_ack_vazio'
    || o === 'displayack'
    || o === 'pinpad_ack';
}

async function _persistirAntesContinue({
  persistirResposta,
  transactionId,
  acao,
  resposta,
  solicitadaEm
}) {
  const txId = transactionId == null ? '' : String(transactionId).trim();
  if (!txId || typeof solicitadaEm !== 'string' || !solicitadaEm.trim()) {
    return {
      ok: false,
      codigo: 'TEF_CONTINUIDADE_PERSISTENCIA_FALHOU',
      mensagem: 'TX_CONTINUE bloqueado: transactionId e timestamp original são obrigatórios'
    };
  }
  if (typeof persistirResposta !== 'function') {
    return {
      ok: false,
      codigo: 'TEF_CONTINUIDADE_PERSISTENCIA_FALHOU',
      mensagem: 'TX_CONTINUE bloqueado: persistência durável da resposta não foi configurada'
    };
  }
  try {
    const resultado = await persistirResposta({
      transactionId,
      acao,
      resposta,
      solicitadaEm
    });
    const identidade = resultado?.identidade;
    const identidadeCompleta = identidade
      && String(identidade.transactionId || '') === txId
      && ['operation_id', 'idempotency_key', 'fingerprint'].every((campo) =>
        typeof identidade[campo] === 'string' && identidade[campo].trim() !== '');
    const confirmacaoValida = resultado?.ok === true
      && resultado?.duravel === true
      && resultado?.confirmada === true
      && String(resultado.transactionId || '') === txId
      && resultado.solicitadaEm === solicitadaEm
      && resultado.estadoDespacho === 'INICIADO'
      && typeof resultado.despachoId === 'string'
      && resultado.despachoId.trim() !== ''
      && typeof resultado.fingerprint === 'string'
      && resultado.fingerprint.trim() !== ''
      && identidadeCompleta
      && respostasContinuidadeEquivalentes(resultado.resposta, resposta);
    if (confirmacaoValida) return resultado;
    return {
      ok: false,
      codigo: resultado?.codigo || 'TEF_CONTINUIDADE_PERSISTENCIA_FALHOU',
      mensagem: resultado?.mensagem
        || 'TX_CONTINUE bloqueado: reserva durável, identidade e resposta não foram confirmadas'
    };
  } catch (error) {
    return {
      ok: false,
      codigo: error.codigo || error.code || 'TEF_CONTINUIDADE_PERSISTENCIA_FALHOU',
      mensagem: `TX_CONTINUE bloqueado por falha de persistência: ${error.message}`
    };
  }
}

/**
 * Auto-ack (DISPLAY / PinPad vazio): se a persistência durável travar o event loop
 * ou o SQLite, envia TX_CONTINUE com a resposta resolvida sem esperar a reserva.
 * Persistência segue em background (best-effort). Coleta do operador NÃO usa soft path.
 */
async function _persistirAntesContinueComPolitica({
  persistirResposta,
  transactionId,
  acao,
  resposta,
  solicitadaEm,
  origem,
  emitir = null
}) {
  const autoAck = _ehOrigemAutoAckContinuidade(origem);
  if (!autoAck) {
    return _persistirAntesContinue({
      persistirResposta,
      transactionId,
      acao,
      resposta,
      solicitadaEm
    });
  }

  const trabalho = _persistirAntesContinue({
    persistirResposta,
    transactionId,
    acao,
    resposta,
    solicitadaEm
  });

  const corrida = await Promise.race([
    trabalho.then((r) => ({ kind: 'done', r })),
    new Promise((resolve) => {
      setTimeout(() => resolve({ kind: 'timeout' }), PERSIST_AUTOACK_BUDGET_MS);
    })
  ]);

  if (corrida.kind === 'done') return corrida.r;

  if (typeof emitir === 'function') {
    emitir('TX_CONTINUE_PERSIST_SOFT', {
      origem,
      budgetMs: PERSIST_AUTOACK_BUDGET_MS,
      motivo: 'persistencia_autoack_lenta_nao_atrasa_host'
    });
  }
  try {
    const {
      registrarEventoContinuidade,
      ESTADOS_CONTINUIDADE
    } = require('./destaxaContinuidadeEstados');
    registrarEventoContinuidade('persist_soft_autoack', {
      estado: ESTADOS_CONTINUIDADE.CONTINUANDO,
      transactionId,
      origem,
      codigo: 'TEF_CONTINUIDADE_PERSISTENCIA_SOFT'
    });
  } catch (_) { /* best-effort */ }

  // Não bloqueia o host; deixa a reserva terminar sem prender o TX_CONTINUE.
  void trabalho.then((r) => {
    if (r && r.ok !== true && typeof emitir === 'function') {
      emitir('TX_CONTINUE_PERSIST_SOFT_BG_FALHOU', {
        origem,
        codigo: r.codigo || null,
        mensagem: r.mensagem || null
      });
    }
  }).catch(() => {});

  return {
    ok: true,
    softPersist: true,
    timeoutPersistencia: true,
    resposta,
    transactionId,
    solicitadaEm
  };
}

function _resultadoPersistenciaContinuidadeFalhou(
  transactionId,
  persistencia,
  passos,
  continues,
  txStartExecutado
) {
  return {
    sucesso: false,
    conclusivo: false,
    inconclusivo: true,
    retryAllowed: false,
    codigo: persistencia.codigo || 'TEF_CONTINUIDADE_PERSISTENCIA_FALHOU',
    mensagem: persistencia.mensagem,
    financialState: 'UNKNOWN',
    transactionId,
    ciclo: {
      passos,
      txStartExecutado: txStartExecutado === true,
      continues,
      finalizado: false,
      soContinuidade: true
    },
    reconciliacaoObrigatoria: true
  };
}

async function prosseguirCicloAposResultado(ctx) {
  const {
    bridge,
    transactionId,
    fila,
    maxContinues,
    passos,
    emitir,
    fecharInconclusivo,
    txStartExecutado,
    soContinuidade,
    persistirRespostaAntesContinue,
    persistirEvidenciasAntesFinalize,
    exigirEvidenciasAntesFinalize,
    operacao
  } = ctx;
  let { atual, continues } = ctx;

  while (ehAcaoRequerida(atual)) {
    // Teste 17 — operador cancelou a leitura do QR: FINALIZE(9) no mesmo ciclo (sem HOST_BUSY).
    const abortQr = await tentarAbortQrPixNoCiclo({
      bridge: ctx.bridge,
      transactionId,
      passos,
      emitir,
      txStartExecutado,
      soContinuidade,
      continues,
      atual,
      operacao
    });
    if (abortQr) {
      return abortQr;
    }

    const solicitadaEm = new Date().toISOString();
    // 99 NÃO é aprovação
    if (continues >= (ehOperacaoPix(operacao) ? Math.max(maxContinues, MAX_CONTINUES_QR_PIX) : maxContinues)) {
      if (ehOperacaoPix(operacao) && semCaptura(atual)) {
        return fecharTimeoutQrPix(atual, transactionId, {
          passos,
          txStartExecutado: txStartExecutado === true,
          continues,
          finalizado: true,
          soContinuidade: soContinuidade === true
        });
      }
      return {
        sucesso: false,
        conclusivo: false,
        retryAllowed: false,
        codigo: CICLO_ERROS.LIMITE_CONTINUE,
        mensagem: `Limite de TX_CONTINUE (${maxContinues}) atingido — ciclo interrompido sem aprovação implícita`,
        resultadoUltimo: atual,
        ciclo: {
          passos,
          txStartExecutado: txStartExecutado === true,
          continues,
          finalizado: false,
          soContinuidade: soContinuidade === true
        },
        reconciliacaoObrigatoria: true
      };
    }

    const resolucao = resolverRespostaContinuidade(atual.acao, fila);
    if (!resolucao.ok) {
      return {
        sucesso: false,
        conclusivo: false,
        retryAllowed: false,
        codigo: resolucao.codigo,
        mensagem: resolucao.mensagem,
        requerContinuacao: true,
        acao: atual.acao || null,
        solicitadaEm,
        statusSugerido: 'pendente',
        resultadoUltimo: atual,
        ciclo: {
          passos,
          txStartExecutado: txStartExecutado === true,
          continues,
          finalizado: false,
          soContinuidade: soContinuidade === true
        }
      };
    }

    const persistencia = await _persistirAntesContinueComPolitica({
      persistirResposta: persistirRespostaAntesContinue,
      transactionId,
      acao: atual.acao || null,
      resposta: resolucao.resposta,
      solicitadaEm,
      origem: resolucao.origem,
      emitir
    });
    if (!persistencia.ok) {
      return _resultadoPersistenciaContinuidadeFalhou(
        transactionId,
        persistencia,
        passos,
        continues,
        txStartExecutado
      );
    }

    continues += 1;
    emitir('TX_CONTINUE', {
      n: continues,
      tipoAcao: atual.acao?.tipo || null,
      origemResposta: resolucao.origem,
      softPersist: persistencia.softPersist === true
    });
    try {
      const {
        registrarEventoContinuidade,
        ESTADOS_CONTINUIDADE
      } = require('./destaxaContinuidadeEstados');
      registrarEventoContinuidade('tx_continue', {
        estado: ESTADOS_CONTINUIDADE.CONTINUANDO,
        transactionId,
        tipoAcao: atual.acao?.tipo || null,
        origem: resolucao.origem,
        codigo: null
      });
    } catch (_) { /* best-effort */ }
    // Cede o event loop do Electron main antes da IPC nativa (51.05).
    await new Promise((r) => setImmediate(r));
    // TEF-17 — envia a resposta confirmada na reserva (ex.: displayAck), não o rascunho.
    atual = await bridge.continuarTransacaoDestaxa(persistencia.resposta, { transactionId });
    emitir('TX_CONTINUE_RESULT', {
      n: continues,
      codigoDestaxa: codigoDe(atual),
      requerContinuacao: ehAcaoRequerida(atual)
    });

    {
      const fechadoAbort = fecharSeAbortQrJaConfirmado(atual, transactionId, {
        passos,
        txStartExecutado: txStartExecutado === true,
        continues,
        soContinuidade: soContinuidade === true
      });
      if (fechadoAbort) return fechadoAbort;
    }

    if (ehHostBusy(atual)) {
      return {
        sucesso: false,
        conclusivo: false,
        retryAllowed: false,
        codigo: CICLO_ERROS.HOST_BUSY,
        mensagem: 'Host ocupado em TX_CONTINUE',
        resultadoUltimo: atual,
        ciclo: {
          passos,
          txStartExecutado: txStartExecutado === true,
          continues,
          finalizado: false,
          soContinuidade: soContinuidade === true
        },
        reconciliacaoObrigatoria: true
      };
    }
    if (ehHostMorto(atual)) {
      return {
        sucesso: false,
        conclusivo: false,
        retryAllowed: false,
        codigo: CICLO_ERROS.HOST_ENCERRADO,
        mensagem: 'Native Host encerrado durante TX_CONTINUE',
        resultadoUltimo: atual,
        ciclo: {
          passos,
          txStartExecutado: txStartExecutado === true,
          continues,
          finalizado: false,
          soContinuidade: soContinuidade === true
        },
        reconciliacaoObrigatoria: true
      };
    }
    if (ehA1(atual)) {
      emitir('A1_BLOQUEADO', { origemApi: 'continuaTransacaoDestaxa' });
      return fecharBloqueioA1({
        resultado: atual,
        transactionId,
        passos,
        continues,
        txStartExecutado,
        soContinuidade,
        origemApi: 'continuaTransacaoDestaxa'
      });
    }

    if (ehInconclusivo(atual)) {
      if (ehTimeoutLeituraQrPix(atual, operacao)) {
        return fecharTimeoutQrPix(atual, transactionId, {
          passos,
          txStartExecutado: txStartExecutado === true,
          continues,
          finalizado: true,
          soContinuidade: soContinuidade === true
        });
      }
      return fecharInconclusivo(atual, 'Timeout/inconclusivo em TX_CONTINUE');
    }
  }

  if (ehNegado(atual)) {
    emitir('NEGADO', { codigoDestaxa: codigoDe(atual) });
    return {
      sucesso: false,
      conclusivo: true,
      retryAllowed: false,
      negado: true,
      codigoDestaxa: codigoDe(atual),
      classificacao: CLASSIFICACAO_CODIGO.DENIED,
      financialState: atual.financialState || 'CONFIRMED_DENIED',
      mensagem: atual.mensagem || atual.descricao || 'Transação negada pelo provedor',
      resultadoUltimo: atual,
      resultadoInicio: null,
      evidencias: null,
      finalizeExecutado: false,
      ciclo: {
        passos,
        txStartExecutado: txStartExecutado === true,
        continues,
        finalizado: false,
        soContinuidade: soContinuidade === true
      }
    };
  }

  if (ehA1(atual)) {
    emitir('A1_BLOQUEADO', { origemApi: 'iniciaTransacaoDestaxa' });
    return fecharBloqueioA1({
      resultado: atual,
      transactionId,
      passos,
      continues,
      txStartExecutado,
      soContinuidade,
      origemApi: 'iniciaTransacaoDestaxa'
    });
  }

  if (!ehSucessoConclusivo(atual)) {
    return fecharInconclusivo(atual, `Código não conclusivo após ciclo: ${codigoDe(atual) || '(vazio)'}`);
  }

  // TEF-DESTAXA-51.25 — preservar evidências do 00 ANTES de FINALIZE(0)
  const resultadoInicio = atual;
  const evidencias = extrairEvidenciasRetorno00(resultadoInicio);
  const persistenciaEvidencias = await _confirmarPersistenciaEvidencias00({
    persistirEvidencias: persistirEvidenciasAntesFinalize,
    exigirEvidencias: exigirEvidenciasAntesFinalize === true,
    transactionId,
    resultado00: resultadoInicio,
    evidencias,
    operacao,
    emitir
  });

  if (persistenciaEvidencias.ok !== true || (
    exigirEvidenciasAntesFinalize === true && persistenciaEvidencias.confirmada !== true
  )) {
    if (persistenciaEvidencias.skipped === true && exigirEvidenciasAntesFinalize !== true) {
      // legado/testes sem hook — FINALIZE permitido sem evidências duráveis
    } else {
      return {
        sucesso: false,
        conclusivo: false,
        inconclusivo: true,
        retryAllowed: false,
        codigo: persistenciaEvidencias.codigo || CICLO_ERROS.EVIDENCIAS_NAO_PERSISTIDAS,
        codigoDestaxa: '00',
        mensagem: persistenciaEvidencias.mensagem
          || 'Evidências do retorno 00 não confirmadas — FINALIZE(0) não executado',
        financialState: 'UNKNOWN',
        resultadoInicio,
        resultadoUltimo: resultadoInicio,
        evidencias: persistenciaEvidencias.evidencias || evidencias,
        evidenciasPersistidas: false,
        finalizeExecutado: false,
        transactionId: resultadoInicio?.contexto?.transactionId || transactionId,
        ciclo: {
          passos,
          txStartExecutado: txStartExecutado === true,
          continues,
          finalizado: false,
          soContinuidade: soContinuidade === true
        },
        reconciliacaoObrigatoria: true
      };
    }
  }

  const evidenciasConfirmadas = persistenciaEvidencias.evidencias || evidencias;
  emitir('TX_FINALIZE', { confirmacao: FINALIZACAO_CONFIRMAR });
  const finalizado = await bridge.finalizarTransacaoDestaxa(FINALIZACAO_CONFIRMAR, { transactionId });
  emitir('TX_FINALIZE_RESULT', {
    codigoDestaxa: codigoDe(finalizado),
    sucesso: finalizado?.sucesso === true
  });
  emitir('PERSISTIR_RESULTADO_FINAL', {
    codigoDestaxa: codigoDe(finalizado),
    evidenciasPreservadas: true
  });

  if (ehHostMorto(finalizado) || ehInconclusivo(finalizado)) {
    return {
      ...fecharInconclusivo(finalizado, 'Inconclusivo/host em TX_FINALIZE — reconciliação obrigatória'),
      resultadoInicio,
      evidencias: evidenciasConfirmadas,
      evidenciasPersistidas: persistenciaEvidencias.confirmada === true,
      finalizeExecutado: true,
      confirmacao: FINALIZACAO_CONFIRMAR
    };
  }

  const okFinal = ehSucessoConclusivo(finalizado) || finalizado?.sucesso === true;
  if (!okFinal) {
    return {
      sucesso: false,
      conclusivo: false,
      inconclusivo: true,
      retryAllowed: false,
      codigo: CICLO_ERROS.INCONCLUSIVO,
      codigoDestaxa: codigoDe(finalizado) || '00',
      mensagem: finalizado?.mensagem || finalizado?.descricao
        || 'FINALIZE(0) sem sucesso — evidências 00 preservadas; reconciliação obrigatória',
      financialState: finalizado?.financialState || 'UNKNOWN',
      confirmacao: FINALIZACAO_CONFIRMAR,
      resultadoInicio,
      resultadoUltimo: finalizado,
      evidencias: evidenciasConfirmadas,
      evidenciasPersistidas: persistenciaEvidencias.confirmada === true,
      finalizeExecutado: true,
      transactionId: finalizado?.contexto?.transactionId
        || resultadoInicio?.contexto?.transactionId
        || transactionId,
      ciclo: {
        passos,
        txStartExecutado: txStartExecutado === true,
        continues,
        finalizado: true,
        soContinuidade: soContinuidade === true
      },
      reconciliacaoObrigatoria: true
    };
  }

  return {
    sucesso: true,
    conclusivo: true,
    retryAllowed: false,
    codigoDestaxa: codigoDe(finalizado) || codigoDe(resultadoInicio) || '00',
    classificacao: CLASSIFICACAO_CODIGO.SUCCESS,
    financialState: finalizado.financialState || 'CONFIRMED_SUCCESS',
    mensagem: finalizado.mensagem || finalizado.descricao || 'CRT finalizada',
    confirmacao: FINALIZACAO_CONFIRMAR,
    resultadoInicio,
    resultadoUltimo: finalizado,
    evidencias: evidenciasConfirmadas,
    evidenciasPersistidas: persistenciaEvidencias.confirmada === true
      || persistenciaEvidencias.skipped === true,
    finalizeExecutado: true,
    transactionId: finalizado?.contexto?.transactionId
      || resultadoInicio?.contexto?.transactionId
      || transactionId,
    ciclo: {
      passos,
      txStartExecutado: txStartExecutado === true,
      continues,
      finalizado: true,
      soContinuidade: soContinuidade === true
    }
  };
}

module.exports = {
  executarCicloCrt,
  continuarCicloCrt,
  resolverRespostaContinuidade,
  respostasContinuidadeEquivalentes,
  validarEvidenciasPixParaFinalize,
  validarPermitPixTef28,
  fecharCancelamentoQrPix,
  tentarAbortQrPixNoCiclo,
  CICLO_ERROS,
  MAX_CONTINUES_PADRAO,
  FINALIZACAO_CONFIRMAR,
  FINALIZACAO_CANCELAR,
  TIPOS_ACAO
};
