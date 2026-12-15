'use strict';

/**
 * TEF24-EST-IMPLEMENTAÇÃO — Ciclo EST Destaxa (mockável, sem execução real por padrão).
 *
 * Sequência oficial (Biblioteca de Integração Destaxa, exemplos cancelamento):
 *   iniciaTransacaoDestaxa(EST) → (99 → continua)* → 00 (dados/comprovantes)
 *   → finalizaTransacaoDestaxa(0) → 00 = EST confirmado.
 *
 * Regras críticas:
 * - "CANCELAMENTO OK" / mensagens de sucesso com 99 NÃO concluem.
 * - Timeout ≠ aprovado/recusado; bloqueia repetição automática.
 * - A0/A1 impedem início; EST anterior não resolvido impede novo EST.
 * - Driver real exige flag operacional/comercial, permit TEF-28 ou simulação explícita.
 */

const {
  OPERACOES,
  FINALIZACAO_CONFIRMAR,
  CODIGO_CLIENT_OK,
  CODIGO_ACAO_SOLICITADA
} = require('./destaxaConstantes');
const {
  parseAcaoSolicitada,
  parseParametrosDestaxa,
  buildContinuaInput,
  buildTransactionInput,
  extrairEvidenciasRetorno00
} = require('./destaxaProtocolo');
const {
  CONTRATO_EST_DESTAXA,
  ESTADOS_PERSISTENTES_EST,
  validarEstPedido,
  avaliarPrazoMesmoDia,
  montarVinculoEstornoConfirmado,
  mapearCodigoEstParaEstadoPersistente
} = require('./destaxaEstContrato');
const {
  estornoRealLiberadoNoCds
} = require('./destaxaCancelamentoPolitica');

const MAX_CONTINUES_PADRAO = 32;

const CICLO_EST_ERROS = Object.freeze({
  EXECUCAO_DESABILITADA: 'DESTAXA_EST_EXECUCAO_DESABILITADA',
  DRIVER_AUSENTE: 'DESTAXA_EST_DRIVER_AUSENTE',
  PRAZO_FORA_DO_DIA: 'DESTAXA_EST_PRAZO_FORA_DO_DIA',
  PAYLOAD_INVALIDO: 'DESTAXA_EST_PAYLOAD_INVALIDO',
  A0_A1_BLOQUEADO: 'DESTAXA_EST_A0_A1_BLOQUEADO',
  EST_ANTERIOR_NAO_RESOLVIDO: 'DESTAXA_EST_ANTERIOR_NAO_RESOLVIDO',
  LIMITE_CONTINUE: 'DESTAXA_EST_LIMITE_CONTINUE',
  TIMEOUT_DESCONHECIDO: 'DESTAXA_EST_TIMEOUT_DESCONHECIDO',
  RECUSADO: 'DESTAXA_EST_RECUSADO',
  FINALIZA_FALHOU: 'DESTAXA_EST_FINALIZA_FALHOU',
  INCONCLUSIVO: 'DESTAXA_EST_INCONCLUSIVO'
});

function codigoDe(res) {
  return String(res?.codigo || res?.resultado || res?.resultCode || '').trim().toUpperCase();
}

function saidaDe(res) {
  return res?.saida != null ? String(res.saida) : (res?.output != null ? String(res.output) : '');
}

function mensagemIntermediariaNaoConclui(saida) {
  const m = String(parseParametrosDestaxa(saida).mensagem || saida || '').toUpperCase();
  return /CANCELAMENTO\s*OK|CANCELAMENTO.*(CONCLUID|DEVOLVID)/i.test(m);
}

function montarEntradaInicial(dto) {
  const campos = {};
  if (dto.transacao_data) campos.transacao_data = dto.transacao_data;
  if (dto.transacao_nsu) campos.transacao_nsu = dto.transacao_nsu;
  if (dto.transacao_valor) campos.transacao_valor = dto.transacao_valor;
  return buildTransactionInput(campos);
}

function resolverRespostaContinua(acao, respostasInterativas, passoIdx) {
  if (typeof respostasInterativas === 'function') {
    return respostasInterativas(acao, passoIdx);
  }
  if (Array.isArray(respostasInterativas)) {
    return respostasInterativas[passoIdx] != null ? respostasInterativas[passoIdx] : '';
  }
  if (respostasInterativas && typeof respostasInterativas === 'object') {
    if (acao?.chave && respostasInterativas[acao.chave] != null) {
      return respostasInterativas[acao.chave];
    }
    if (acao?.tipo === 'OPCAO' || (acao?.opcoes && acao.opcoes.length)) {
      return respostasInterativas.confirmacao || respostasInterativas.opcao || respostasInterativas.informacao || 'Sim';
    }
    if (acao?.tipo === 'COLETA') {
      return respostasInterativas.informacao || respostasInterativas.valor || '';
    }
  }
  // OPCAO Sem|Nao (ex.: confirmação de cancelamento PIX/EST) — sem payload, confirma.
  if (acao?.tipo === 'OPCAO' || (acao?.opcoes && acao.opcoes.length)) {
    return 'Sim';
  }
  // DISPLAY / mensagem intermediária → continua com entrada vazia
  return '';
}

/**
 * Executa ciclo EST exclusivamente via driver injetado (mock).
 * Recusa DLL/real enquanto estornoComercialHabilitadoNoCds === false,
 * exceto quando opcoes.permitirSimulacao === true (testes).
 */
async function executarCicloEst(pedido = {}, opcoes = {}) {
  const passos = [];
  const permitirSimulacao = opcoes.permitirSimulacao === true;
  const driver = opcoes.driver || null;
  const agora = opcoes.agora || new Date();
  const fasePermit = String(opcoes.permitTef28?.fase || '').toUpperCase();
  const permitTef28 = opcoes.permitTef28 && opcoes.permitTef28.tef28 === true
    && (fasePermit === 'EST' || fasePermit === 'DEVOLUCAO_PIX')
    && opcoes.permitTef28.oneShot === true
    ? opcoes.permitTef28
    : null;
  const liberadoViaTef28 = Boolean(permitTef28);
  const liberadoViaOperacional = estornoRealLiberadoNoCds() === true;

  if (!liberadoViaOperacional
    && !permitirSimulacao
    && !liberadoViaTef28) {
    return {
      sucesso: false,
      cancelConfirmed: false,
      estado: ESTADOS_PERSISTENTES_EST.NAO_SOLICITADO,
      financialState: 'UNCHANGED',
      codigo: CICLO_EST_ERROS.EXECUCAO_DESABILITADA,
      mensagem: CONTRATO_EST_DESTAXA.motivoBloqueio,
      retryFinanceiroProibido: true,
      passos,
      execucaoRealRecusada: true
    };
  }

  if (opcoes.codigoPreInit === 'A0' || opcoes.codigoPreInit === 'A1'
    || opcoes.bloqueioA0A1 === true) {
    return {
      sucesso: false,
      cancelConfirmed: false,
      estado: ESTADOS_PERSISTENTES_EST.DESCONHECIDO,
      financialState: 'UNCHANGED',
      codigo: CICLO_EST_ERROS.A0_A1_BLOQUEADO,
      mensagem: 'A0/A1: existem transações não confirmadas — investigar/reconciliar antes de novo EST.',
      retryFinanceiroProibido: true,
      passos
    };
  }

  if (opcoes.estornoAnteriorNaoResolvido === true) {
    return {
      sucesso: false,
      cancelConfirmed: false,
      estado: ESTADOS_PERSISTENTES_EST.DESCONHECIDO,
      financialState: 'UNCHANGED',
      codigo: CICLO_EST_ERROS.EST_ANTERIOR_NAO_RESOLVIDO,
      mensagem: 'Há EST anterior em estado desconhecido/solicitado — novo EST bloqueado até reconciliação.',
      retryFinanceiroProibido: true,
      passos
    };
  }

  if (!driver || typeof driver.iniciaTransacaoDestaxa !== 'function') {
    return {
      sucesso: false,
      cancelConfirmed: false,
      estado: ESTADOS_PERSISTENTES_EST.NAO_SOLICITADO,
      financialState: 'UNCHANGED',
      codigo: CICLO_EST_ERROS.DRIVER_AUSENTE,
      mensagem: 'Driver EST ausente — ciclo apenas mockável; DLL real não acionada.',
      retryFinanceiroProibido: true,
      passos
    };
  }

  // TEF-26: sem flag operacional/comercial e sem permit TEF-28, recusar driver nativo.
  if (!liberadoViaOperacional && !liberadoViaTef28) {
    const tipoDriver = String(driver.tipo || driver.kind || '').toLowerCase();
    const pareceNativo = tipoDriver === 'native'
      || tipoDriver === 'destaxa_real'
      || tipoDriver === 'dll'
      || tipoDriver === 'host'
      || tipoDriver.includes('nativehost')
      || tipoDriver.includes('destaxa_tef28_est')
      || driver.nativeHost === true
      || driver.usaDll === true
      || typeof driver.getOrquestradorTransacao === 'function';
    if (pareceNativo) {
      return {
        sucesso: false,
        cancelConfirmed: false,
        estado: ESTADOS_PERSISTENTES_EST.NAO_SOLICITADO,
        financialState: 'UNCHANGED',
        codigo: CICLO_EST_ERROS.EXECUCAO_DESABILITADA,
        mensagem: 'Driver nativo/DLL recusado: estorno operacional/comercial desabilitado.',
        retryFinanceiroProibido: true,
        dll_chamada: false,
        passos
      };
    }
  }

  const validacao = validarEstPedido(pedido, {
    nsuEsperado: opcoes.nsuEsperado,
    autorizacaoEsperada: opcoes.autorizacaoEsperada,
    valorEsperado: opcoes.valorEsperado,
    exigirCamposCompletos: opcoes.exigirCamposCompletos !== false && !opcoes.fluxoColetaInterativa,
    agora
  });

  if (opcoes.fluxoColetaInterativa !== true && !validacao.valido) {
    const foraPrazo = validacao.erros.some((e) => e.codigo === 'PRAZO_FORA_DO_MESMO_DIA');
    return {
      sucesso: false,
      cancelConfirmed: false,
      estado: ESTADOS_PERSISTENTES_EST.NAO_SOLICITADO,
      financialState: 'UNCHANGED',
      codigo: foraPrazo ? CICLO_EST_ERROS.PRAZO_FORA_DO_DIA : CICLO_EST_ERROS.PAYLOAD_INVALIDO,
      mensagem: foraPrazo
        ? 'EST bloqueado: data da transação original fora do mesmo dia (regra Destaxa/CDS).'
        : `Payload EST inválido: ${validacao.erros.map((e) => e.codigo).join(', ')}`,
      retryFinanceiroProibido: foraPrazo,
      validacao,
      passos
    };
  }

  if (opcoes.fluxoColetaInterativa === true && pedido.transacao_data) {
    const prazo = avaliarPrazoMesmoDia(pedido.transacao_data, agora);
    if (prazo.ok === false && prazo.codigo === 'PRAZO_FORA_DO_MESMO_DIA') {
      return {
        sucesso: false,
        cancelConfirmed: false,
        estado: ESTADOS_PERSISTENTES_EST.NAO_SOLICITADO,
        financialState: 'UNCHANGED',
        codigo: CICLO_EST_ERROS.PRAZO_FORA_DO_DIA,
        mensagem: 'EST bloqueado: data da transação original fora do mesmo dia (regra Destaxa/CDS).',
        retryFinanceiroProibido: true,
        prazo,
        passos
      };
    }
  }

  const dto = validacao.dto;
  const entradaInicial = montarEntradaInicial(dto);
  const maxContinues = Number(opcoes.maxContinues) > 0 ? Number(opcoes.maxContinues) : MAX_CONTINUES_PADRAO;

  let res = await Promise.resolve(driver.iniciaTransacaoDestaxa({
    operacao: OPERACOES.EST,
    entrada: entradaInicial.texto || '',
    pedido: dto
  }));
  passos.push({ api: 'iniciaTransacaoDestaxa', codigo: codigoDe(res), saida: saidaDe(res) });

  let continues = 0;
  const acoes = [];
  while (codigoDe(res) === CODIGO_ACAO_SOLICITADA) {
    if (continues >= maxContinues) {
      return {
        sucesso: false,
        cancelConfirmed: false,
        estado: ESTADOS_PERSISTENTES_EST.DESCONHECIDO,
        financialState: 'UNCHANGED',
        codigo: CICLO_EST_ERROS.LIMITE_CONTINUE,
        mensagem: 'Limite de continuaTransacaoDestaxa excedido — estado desconhecido; retry automático proibido.',
        retryFinanceiroProibido: true,
        passos,
        acoes
      };
    }

    const saida = saidaDe(res);
    const acao = parseAcaoSolicitada(saida);
    acoes.push({
      ...acao,
      mensagemIntermediariaNaoConclui: mensagemIntermediariaNaoConclui(saida),
      cancelConfirmed: false
    });

    // CANCELAMENTO OK com 99: NÃO conclui — apenas continua
    const resposta = resolverRespostaContinua(acao, opcoes.respostasInterativas, continues);
    const continuaInput = buildContinuaInput(resposta);
    continues += 1;

    res = await Promise.resolve(driver.continuaTransacaoDestaxa({
      entrada: continuaInput.texto || '',
      acao,
      passo: continues
    }));
    passos.push({
      api: 'continuaTransacaoDestaxa',
      codigo: codigoDe(res),
      saida: saidaDe(res),
      entrada: continuaInput.texto || '',
      mensagemIntermediariaNaoConclui: mensagemIntermediariaNaoConclui(saidaDe(res))
    });
  }

  const codigoFinalCiclo = codigoDe(res);

  if (codigoFinalCiclo === '08' || codigoFinalCiclo === 'F1' || res?.timeout === true) {
    const mapeado = mapearCodigoEstParaEstadoPersistente(codigoFinalCiclo, { timeout: true });
    return {
      sucesso: false,
      cancelConfirmed: false,
      estado: mapeado.estado,
      financialState: 'UNCHANGED',
      codigo: CICLO_EST_ERROS.TIMEOUT_DESCONHECIDO,
      mensagem: 'Timeout/resultado desconhecido no EST — não aprovado nem recusado; retry automático proibido.',
      retryFinanceiroProibido: true,
      passos,
      acoes
    };
  }

  if (codigoFinalCiclo === 'A0' || codigoFinalCiclo === 'A1') {
    return {
      sucesso: false,
      cancelConfirmed: false,
      estado: ESTADOS_PERSISTENTES_EST.DESCONHECIDO,
      financialState: 'UNCHANGED',
      codigo: CICLO_EST_ERROS.A0_A1_BLOQUEADO,
      mensagem: `Retorno ${codigoFinalCiclo}: reconciliação obrigatória antes de nova operação financeira.`,
      retryFinanceiroProibido: true,
      passos,
      acoes
    };
  }

  if (codigoFinalCiclo !== CODIGO_CLIENT_OK) {
    const mapeado = mapearCodigoEstParaEstadoPersistente(codigoFinalCiclo, { recusado: true });
    return {
      sucesso: false,
      cancelConfirmed: false,
      estado: mapeado.estado,
      financialState: 'UNCHANGED',
      codigo: CICLO_EST_ERROS.RECUSADO,
      mensagem: `EST não concluído — código Destaxa ${codigoFinalCiclo}.`,
      retryFinanceiroProibido: false,
      passos,
      acoes
    };
  }

  // 00: persistir dados/comprovantes do cancelamento (em memória do resultado — sem DB oficial)
  const evidencias = typeof extrairEvidenciasRetorno00 === 'function'
    ? extrairEvidenciasRetorno00(saidaDe(res))
    : parseParametrosDestaxa(saidaDe(res));
  const dadosCancelamento = {
    ...evidencias,
    saidaBruta: saidaDe(res),
    recebidosAposCodigo00: true
  };

  if (typeof driver.finalizaTransacaoDestaxa !== 'function') {
    return {
      sucesso: false,
      cancelConfirmed: false,
      estado: ESTADOS_PERSISTENTES_EST.SOLICITADO,
      financialState: 'UNCHANGED',
      codigo: CICLO_EST_ERROS.FINALIZA_FALHOU,
      mensagem: 'Retorno 00 sem finalizaTransacaoDestaxa — EST não confirmado.',
      retryFinanceiroProibido: true,
      dadosCancelamento,
      passos,
      acoes
    };
  }

  const fin = await Promise.resolve(driver.finalizaTransacaoDestaxa({
    confirmacao: FINALIZACAO_CONFIRMAR
  }));
  passos.push({
    api: 'finalizaTransacaoDestaxa',
    confirmacao: FINALIZACAO_CONFIRMAR,
    codigo: codigoDe(fin),
    saida: saidaDe(fin)
  });

  if (codigoDe(fin) !== CODIGO_CLIENT_OK) {
    return {
      sucesso: false,
      cancelConfirmed: false,
      estado: ESTADOS_PERSISTENTES_EST.SOLICITADO,
      financialState: 'UNCHANGED',
      codigo: CICLO_EST_ERROS.FINALIZA_FALHOU,
      mensagem: `finalizaTransacaoDestaxa retornou ${codigoDe(fin)} — EST não confirmado.`,
      retryFinanceiroProibido: true,
      dadosCancelamento,
      passos,
      acoes
    };
  }

  const vinculo = montarVinculoEstornoConfirmado({
    tefOriginal: opcoes.tefOriginal || null,
    vendaId: dto.venda_id || opcoes.vendaId || null,
    pedido: dto,
    resultado: {
      estado: ESTADOS_PERSISTENTES_EST.CONFIRMADO,
      nsu_estorno: dadosCancelamento.transacao_nsu || dadosCancelamento.nsu || null
    }
  });

  return {
    sucesso: true,
    cancelConfirmed: true,
    estado: ESTADOS_PERSISTENTES_EST.CONFIRMADO,
    financialState: 'CANCELLED',
    codigo: 'DESTAXA_EST_CONFIRMADO',
    mensagem: 'Estorno confirmado após 00 + finalizaTransacaoDestaxa(0)=00.',
    retryFinanceiroProibido: true,
    dadosCancelamento,
    vinculo,
    passos,
    acoes,
    mock: permitirSimulacao === true
  };
}

module.exports = {
  CICLO_EST_ERROS,
  MAX_CONTINUES_PADRAO,
  executarCicloEst,
  mensagemIntermediariaNaoConclui,
  montarEntradaInicial
};
