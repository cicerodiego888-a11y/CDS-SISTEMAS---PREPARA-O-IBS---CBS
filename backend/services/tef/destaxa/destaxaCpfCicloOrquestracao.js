'use strict';

/**
 * DESTAXA-CPF-02 — Ciclo CPF Novo Fluxo (RTF/DOCX §6).
 *
 * Sequência oficial:
 *   iniciaTransacaoDestaxa(CPF, coleta_pinpad_formato=1)
 *   → enquanto 99: continuaTransacaoDestaxa(entrada vazia)
 *   → 00 + informacao=<11 dígitos>
 *   → finalizaTransacaoDestaxa(0)
 *
 * Sem CPFC+. Sem NSU financeiro. Sem pagamento.
 * Cancelamento/timeout: NÃO inventa finaliza — isola e registra comportamento observado.
 */

const {
  OPERACOES,
  FINALIZACAO_CONFIRMAR,
  CODIGO_CLIENT_OK,
  CODIGO_ACAO_SOLICITADA,
  OPERACOES_COLETA_PERMITIDAS,
  transacaoRealHabilitada
} = require('./destaxaConstantes');
const { homologacaoDiaHabilitada } = require('./destaxaHomologacaoDia');
const {
  parseParametrosDestaxa,
  buildTransactionInput,
  buildContinuaInput
} = require('./destaxaProtocolo');
const {
  CONTRATO_CPF_DESTAXA,
  ESTADOS_CPF,
  montarEntradaCpfNovoFluxo,
  validarCpfInformacaoDll,
  classificarCodigoCpf
} = require('./destaxaCpfContrato');

const MAX_CONTINUES_PADRAO = 32;

const CICLO_CPF_ERROS = Object.freeze({
  EXECUCAO_DESABILITADA: 'DESTAXA_CPF_EXECUCAO_DESABILITADA',
  DRIVER_AUSENTE: 'DESTAXA_CPF_DRIVER_AUSENTE',
  OPERACAO_NAO_PERMITIDA: 'DESTAXA_CPF_OPERACAO_NAO_PERMITIDA',
  LIMITE_CONTINUE: 'DESTAXA_CPF_LIMITE_CONTINUE',
  CANCELADO: 'DESTAXA_CPF_CANCELADO',
  TIMEOUT: 'DESTAXA_CPF_TIMEOUT',
  COMUNICACAO: 'DESTAXA_CPF_COMUNICACAO',
  VAZIO: 'DESTAXA_CPF_VAZIO',
  INVALIDO: 'DESTAXA_CPF_INVALIDO',
  FINALIZA_FALHOU: 'DESTAXA_CPF_FINALIZA_FALHOU',
  RECUSADO: 'DESTAXA_CPF_RECUSADO',
  INCONCLUSIVO: 'DESTAXA_CPF_INCONCLUSIVO'
});

function codigoDe(res) {
  // DestaxaNativeBridge/orquestrador devolve o código DLL em codigoDestaxa no caminho OK;
  // codigo costuma ser só erro de envelope. CRT já usa esta ordem.
  return String(
    res?.codigoDestaxa || res?.codigo || res?.resultado || res?.resultCode || ''
  ).trim().toUpperCase();
}

function saidaDe(res) {
  return res?.saida != null ? String(res.saida) : (res?.output != null ? String(res.output) : '');
}

function driverPareceNativo(driver) {
  const tipoDriver = String(driver?.tipo || driver?.kind || '').toLowerCase();
  return tipoDriver === 'native'
    || tipoDriver === 'destaxa_real'
    || tipoDriver === 'dll'
    || tipoDriver === 'host'
    || tipoDriver.includes('nativehost')
    || driver?.nativeHost === true
    || driver?.usaDll === true
    || typeof driver?.getOrquestradorTransacao === 'function';
}

function baseResultado(parcial) {
  return {
    sucesso: false,
    cpf: null,
    financialState: 'UNCHANGED',
    geraNsuFinanceiro: false,
    geraPagamento: false,
    operacao: OPERACOES.CPF,
    fluxo: CONTRATO_CPF_DESTAXA.fluxo,
    usaCpfcPlus: false,
    finalizaChamado: false,
    comportamentoObservado: null,
    passos: [],
    ...parcial
  };
}

/**
 * @param {object} [pedido]
 * @param {object} [opcoes]
 * @param {object} [opcoes.driver] — mock ou wrapper do bridge
 * @param {boolean} [opcoes.permitirSimulacao] — testes isolados
 * @param {boolean} [opcoes.permitirExecucaoReal] — DLL real autorizada (gate/homolog)
 */
async function executarCicloCpf(pedido = {}, opcoes = {}) {
  const passos = [];
  const permitirSimulacao = opcoes.permitirSimulacao === true;
  const driver = opcoes.driver || null;
  const maxContinues = Number(opcoes.maxContinues) > 0 ? Number(opcoes.maxContinues) : MAX_CONTINUES_PADRAO;

  if (!OPERACOES_COLETA_PERMITIDAS.includes(OPERACOES.CPF)) {
    return baseResultado({
      estado: ESTADOS_CPF.NAO_SOLICITADO,
      codigo: CICLO_CPF_ERROS.OPERACAO_NAO_PERMITIDA,
      mensagem: 'CPF fora da allowlist de coleta PinPad.',
      passos
    });
  }

  const liberadoViaGate = transacaoRealHabilitada() === true || homologacaoDiaHabilitada() === true;
  const liberadoViaOpcao = opcoes.permitirExecucaoReal === true;
  const execucaoRealOk = liberadoViaGate || liberadoViaOpcao;

  if (!permitirSimulacao && !execucaoRealOk) {
    return baseResultado({
      estado: ESTADOS_CPF.NAO_SOLICITADO,
      codigo: CICLO_CPF_ERROS.EXECUCAO_DESABILITADA,
      mensagem: 'Coleta CPF PinPad bloqueada: gate/homologação OFF e simulação não autorizada.',
      execucaoRealRecusada: true,
      passos
    });
  }

  if (!driver || typeof driver.iniciaTransacaoDestaxa !== 'function') {
    return baseResultado({
      estado: ESTADOS_CPF.NAO_SOLICITADO,
      codigo: CICLO_CPF_ERROS.DRIVER_AUSENTE,
      mensagem: 'Driver CPF ausente — ciclo mockável; DLL real não acionada.',
      passos
    });
  }

  if (!permitirSimulacao && !execucaoRealOk && driverPareceNativo(driver)) {
    return baseResultado({
      estado: ESTADOS_CPF.NAO_SOLICITADO,
      codigo: CICLO_CPF_ERROS.EXECUCAO_DESABILITADA,
      mensagem: 'Driver nativo/DLL recusado para CPF sem autorização operacional.',
      dll_chamada: false,
      passos
    });
  }

  if (!permitirSimulacao && execucaoRealOk === false) {
    return baseResultado({
      estado: ESTADOS_CPF.NAO_SOLICITADO,
      codigo: CICLO_CPF_ERROS.EXECUCAO_DESABILITADA,
      mensagem: 'Execução CPF real não autorizada.',
      passos
    });
  }

  // Bloqueio explícito CPFC+ (legado) — nunca enviar.
  if (pedido && (pedido.mensagem === 'CPFC+' || pedido.cpfcPlus === true || pedido.usarCpfcPlus === true)) {
    return baseResultado({
      estado: ESTADOS_CPF.NAO_SOLICITADO,
      codigo: CICLO_CPF_ERROS.OPERACAO_NAO_PERMITIDA,
      mensagem: 'CPFC+ legado proibido — use somente Novo Fluxo coleta_pinpad_formato=1.',
      passos
    });
  }

  const camposEntrada = montarEntradaCpfNovoFluxo();
  const entradaInicial = buildTransactionInput(camposEntrada);

  let res = await Promise.resolve(driver.iniciaTransacaoDestaxa({
    operacao: OPERACOES.CPF,
    entrada: entradaInicial.texto || '',
    campos: camposEntrada
  }));
  passos.push({
    api: 'iniciaTransacaoDestaxa',
    operacao: OPERACOES.CPF,
    entrada: entradaInicial.texto || '',
    codigo: codigoDe(res),
    saida: saidaDe(res)
  });

  let continues = 0;
  while (codigoDe(res) === CODIGO_ACAO_SOLICITADA) {
    if (continues >= maxContinues) {
      return baseResultado({
        estado: ESTADOS_CPF.DESCONHECIDO,
        codigo: CICLO_CPF_ERROS.LIMITE_CONTINUE,
        mensagem: 'Limite de continuaTransacaoDestaxa excedido na coleta CPF.',
        passos,
        comportamentoObservado: { motivo: 'limite_continue', finalizaChamado: false }
      });
    }

    const continuaInput = buildContinuaInput('');
    continues += 1;
    res = await Promise.resolve(driver.continuaTransacaoDestaxa({
      entrada: continuaInput.texto || '',
      passo: continues
    }));
    passos.push({
      api: 'continuaTransacaoDestaxa',
      entrada: continuaInput.texto || '',
      codigo: codigoDe(res),
      saida: saidaDe(res)
    });
  }

  const codigoFinal = codigoDe(res);
  const classif = classificarCodigoCpf(codigoFinal);

  // Cancelamento / timeout / comunicação: NÃO inventar finaliza.
  if (classif.classe === 'CANCELADO') {
    return baseResultado({
      estado: ESTADOS_CPF.CANCELADO,
      codigo: CICLO_CPF_ERROS.CANCELADO,
      mensagem: `Coleta CPF cancelada — código Destaxa ${codigoFinal}.`,
      passos,
      comportamentoObservado: {
        codigoDestaxa: codigoFinal,
        classe: classif.classe,
        finalizaChamado: false,
        pendenteConfirmacaoDestaxa: true
      }
    });
  }

  if (classif.classe === 'TIMEOUT' || res?.timeout === true) {
    return baseResultado({
      estado: ESTADOS_CPF.TIMEOUT,
      codigo: CICLO_CPF_ERROS.TIMEOUT,
      mensagem: `Timeout na coleta CPF — código Destaxa ${codigoFinal || '08'}.`,
      passos,
      comportamentoObservado: {
        codigoDestaxa: codigoFinal || '08',
        classe: 'TIMEOUT',
        finalizaChamado: false,
        pendenteConfirmacaoDestaxa: true
      }
    });
  }

  if (classif.classe === 'COMUNICACAO') {
    return baseResultado({
      estado: ESTADOS_CPF.ERRO_COMUNICACAO,
      codigo: CICLO_CPF_ERROS.COMUNICACAO,
      mensagem: `Falha de comunicação na coleta CPF — código Destaxa ${codigoFinal}.`,
      passos,
      comportamentoObservado: {
        codigoDestaxa: codigoFinal,
        classe: classif.classe,
        finalizaChamado: false,
        pendenteConfirmacaoDestaxa: true
      }
    });
  }

  if (codigoFinal !== CODIGO_CLIENT_OK) {
    return baseResultado({
      estado: ESTADOS_CPF.DESCONHECIDO,
      codigo: CICLO_CPF_ERROS.RECUSADO,
      mensagem: `Coleta CPF não concluída — código Destaxa ${codigoFinal}.`,
      passos,
      comportamentoObservado: {
        codigoDestaxa: codigoFinal,
        classe: classif.classe,
        finalizaChamado: false
      }
    });
  }

  const params = parseParametrosDestaxa(saidaDe(res));
  const informacaoBruta = params.informacao != null ? params.informacao : '';
  const validacao = validarCpfInformacaoDll(informacaoBruta);

  if (typeof driver.finalizaTransacaoDestaxa !== 'function') {
    return baseResultado({
      estado: ESTADOS_CPF.DESCONHECIDO,
      codigo: CICLO_CPF_ERROS.FINALIZA_FALHOU,
      mensagem: 'Retorno 00 sem finalizaTransacaoDestaxa — coleta CPF não encerrada.',
      passos,
      informacaoBruta,
      validacao
    });
  }

  // Novo Fluxo: após 00, sempre finaliza(0) para encerrar a coleta.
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
    return baseResultado({
      estado: ESTADOS_CPF.DESCONHECIDO,
      codigo: CICLO_CPF_ERROS.FINALIZA_FALHOU,
      mensagem: `finalizaTransacaoDestaxa retornou ${codigoDe(fin)} — coleta CPF não encerrada.`,
      finalizaChamado: true,
      passos,
      informacaoBruta,
      validacao
    });
  }

  if (!validacao.ok) {
    const estado = validacao.codigo === 'CPF_VAZIO' ? ESTADOS_CPF.VAZIO : ESTADOS_CPF.INVALIDO;
    const codigoErro = validacao.codigo === 'CPF_VAZIO' ? CICLO_CPF_ERROS.VAZIO : CICLO_CPF_ERROS.INVALIDO;
    return baseResultado({
      estado,
      codigo: codigoErro,
      mensagem: validacao.mensagem,
      finalizaChamado: true,
      passos,
      informacaoBruta,
      validacao
    });
  }

  return baseResultado({
    sucesso: true,
    cpf: validacao.digitos,
    estado: ESTADOS_CPF.COLETADO,
    codigo: 'DESTAXA_CPF_COLETADO',
    mensagem: 'CPF coletado no PinPad (Novo Fluxo) e fluxo encerrado com finaliza(0).',
    finalizaChamado: true,
    passos,
    informacaoBruta,
    validacao,
    mock: permitirSimulacao === true,
    nsu: null,
    pagamentoCriado: false
  });
}

module.exports = {
  CICLO_CPF_ERROS,
  MAX_CONTINUES_PADRAO,
  executarCicloCpf
};
