'use strict';

/**
 * TEF-24 / TEF24-EST-IMPLEMENTAÇÃO — Contrato EST Destaxa.
 *
 * Fontes oficiais locais:
 * - Biblioteca de Integração Destaxa.docx (APIs pp.10–19; exemplos cancelamento pp.24–25)
 * - Pacote Destaxa 1.83 (docs/06–10, exemplos C/C#/Java)
 * - Documento DESTAXA.rtf §§4–5
 * - Regra operacional Destaxa/CDS: prazo de estorno no mesmo dia da transação original
 *
 * NÃO habilita estorno comercial. NÃO chama DLL.
 */

const { OPERACOES, ERROS, CODIGO_CLIENT_OK, CODIGO_ACAO_SOLICITADA } = require('./destaxaConstantes');

const VERSAO_PACOTE_LOCAL = '1.83';
const FONTE_BIBLIOTECA = 'Biblioteca de Integração Destaxa.docx';

const STATUS_HOMOLOGACAO = Object.freeze({
  NAO_HOMOLOGADO: 'NAO_HOMOLOGADO',
  CONTRATO_TECNICO_IMPLEMENTADO_MOCK: 'CONTRATO_TECNICO_IMPLEMENTADO_MOCK',
  AGUARDANDO_HOMOLOGACAO_COMERCIAL: 'AGUARDANDO_HOMOLOGACAO_COMERCIAL'
});

/**
 * Entrada EST — Biblioteca / exemplos oficiais.
 * Fluxo rápido: data + NSU + valor em iniciaTransacaoDestaxa.
 * Fluxo menu: coleta via 99 (chave=transacao_data|transacao_nsu|transacao_valor).
 */
const CAMPOS_ENTRADA_EST_OFICIAIS = Object.freeze({
  transacao_data: Object.freeze({
    obrigatorioParaFluxoRapido: true,
    podeSerColetadoVia99: true,
    formatosAceitosCds: Object.freeze(['yyyy-MM-dd', 'dd/MM/yy', 'dd/MM/yyyy']),
    formatoColetaMenuDocumentado: 'dd/MM/yy',
    formatoFluxoRapidoExemploBiblioteca: 'yyyy-MM-dd',
    fontes: Object.freeze([
      `${FONTE_BIBLIOTECA} exemplo 4 (2026-03-10)`,
      `${FONTE_BIBLIOTECA} exemplo 5 coleta mascara=dd/MM/yy`,
      'examples clang/dotnet/java PaymentReversal'
    ])
  }),
  transacao_nsu: Object.freeze({
    obrigatorioParaFluxoRapido: true,
    podeSerColetadoVia99: true,
    descricao: 'NSU original (menu: “Numero do Documento”)'
  }),
  transacao_valor: Object.freeze({
    obrigatorioParaFluxoRapido: true,
    podeSerColetadoVia99: true,
    formato: 'reais com ponto e 2 casas (máscara .##)',
    parcialDocumentado: false
  })
});

/** Alias retrocompatível com TEF-24 anterior. */
const CAMPOS_ENTRADA_EST_PROVISORIOS = CAMPOS_ENTRADA_EST_OFICIAIS;

const CAMPOS_CDS_NAO_DLL = Object.freeze({
  autorizacao: Object.freeze({
    entradaDllNosExemplosEst: false,
    usoCds: 'trilha/auditoria e vínculo com tef_transacoes'
  }),
  tef_transacao_id: Object.freeze({ usoCds: 'vínculo persistente CDS' }),
  venda_id: Object.freeze({ usoCds: 'vínculo comercial CDS' }),
  terminal: Object.freeze({
    entradaDllNosExemplosEst: false,
    usoCds: 'contexto iniciaClientDestaxa'
  })
});

const MATRIZ_CODIGOS_RESULTADO = Object.freeze({
  '00': Object.freeze({
    semanticaCds: 'DADOS_DISPONIVEIS_AGUARDANDO_FINALIZA',
    descricaoOficial: ERROS['00']?.descricao || 'Sucesso',
    exigeFinaliza0: true,
    cancelConfirmedSomenteAposFinaliza0: true
  }),
  '99': Object.freeze({
    semanticaCds: 'CONTINUACAO_INTERATIVA',
    descricaoOficial: ERROS['99']?.descricao,
    continuaObrigatorio: true,
    mensagemCancelamentoOkNaoConclui: true
  }),
  '03': Object.freeze({ semanticaCds: 'ESTORNO_RECUSADO_OU_ABORTADO', descricaoOficial: ERROS['03']?.descricao }),
  '04': Object.freeze({ semanticaCds: 'ESTORNO_RECUSADO_OU_ABORTADO', descricaoOficial: ERROS['04']?.descricao }),
  '05': Object.freeze({ semanticaCds: 'DADOS_INSUFICIENTES_OU_INVALIDOS', descricaoOficial: ERROS['05']?.descricao }),
  '08': Object.freeze({
    semanticaCds: 'TIMEOUT_RESULTADO_DESCONHECIDO',
    descricaoOficial: ERROS['08']?.descricao,
    retryFinanceiroProibido: true
  }),
  '09': Object.freeze({ semanticaCds: 'ESTORNO_RECUSADO_OU_ABORTADO', descricaoOficial: ERROS['09']?.descricao }),
  A0: Object.freeze({
    semanticaCds: 'TRANSACOES_NAO_CONFIRMADAS_INVESTIGAR',
    descricaoOficial: ERROS.A0?.descricao,
    bloqueiaNovaOperacaoFinanceira: true
  }),
  A1: Object.freeze({
    semanticaCds: 'TRANSACOES_PENDENTES_CONFIRMAR_OU_CANCELAR',
    descricaoOficial: ERROS.A1?.descricao,
    bloqueiaNovaOperacaoFinanceira: true
  }),
  FF: Object.freeze({ semanticaCds: 'PARAMETROS_INVALIDOS', descricaoOficial: ERROS.FF?.descricao }),
  F1: Object.freeze({ semanticaCds: 'TIMEOUT_RESULTADO_DESCONHECIDO', descricaoOficial: ERROS.F1?.descricao }),
  FE: Object.freeze({ semanticaCds: 'RESULTADO_DESCONHECIDO', descricaoOficial: ERROS.FE?.descricao })
});

const ESTADOS_PERSISTENTES_EST = Object.freeze({
  NAO_SOLICITADO: 'NAO_SOLICITADO',
  SOLICITADO: 'ESTORNO_SOLICITADO',
  CONFIRMADO: 'ESTORNO_CONFIRMADO',
  RECUSADO: 'ESTORNO_RECUSADO',
  DESCONHECIDO: 'ESTORNO_DESCONHECIDO_OU_TIMEOUT',
  JA_REALIZADO: 'ESTORNO_JA_REALIZADO',
  NAO_LOCALIZADA: 'TRANSACAO_ORIGINAL_NAO_LOCALIZADA'
});

const FLUXO_OFICIAL = Object.freeze({
  sincronoComColeta: true,
  consultaRecuperacaoPosteriorDedicada: false,
  prazoMesmoDiaObrigatorio: true,
  sequenciaFluxoRapido: Object.freeze([
    'iniciaTransacaoDestaxa(EST, data+nsu+valor)',
    '99 confirmação Sim/Nao (opcao)',
    '99 mensagens intermediárias (CANCELAMENTO OK NÃO conclui)',
    '00 dados cancelamento + comprovantes',
    'finalizaTransacaoDestaxa(0) → 00 = confirmado'
  ]),
  sequenciaMenuColeta99: Object.freeze([
    'iniciaTransacaoDestaxa(EST)',
    '99 coleta transacao_data (dd/MM/yy)',
    '99 coleta transacao_nsu',
    '99 coleta transacao_valor',
    '99 cartão / confirmação / mensagens',
    '99 CANCELAMENTO OK (ainda não conclui)',
    '00 + finaliza(0)'
  ]),
  distintoDeFinaliza9: true
});

const CRITERIOS_HABILITACAO_FUTURA = Object.freeze([
  Object.freeze({
    id: 'H-EST-01',
    descricao: 'Formatos de transacao_data aceitos e parseáveis (fluxo rápido yyyy-MM-dd; coleta dd/MM/yy)',
    bloqueioAtual: null,
    satisfeitoContratoTecnico: true,
    pendenciaHomologacaoComercial: 'Validar em PinPad/Client real o formato preferido do estabelecimento'
  }),
  Object.freeze({
    id: 'H-EST-02',
    descricao: 'data/NSU/valor como entrada de iniciaTransacaoDestaxa e/ou coleta 99',
    bloqueioAtual: null,
    satisfeitoContratoTecnico: true,
    pendenciaHomologacaoComercial: null
  }),
  Object.freeze({
    id: 'H-EST-03',
    descricao: 'Matriz: 99 continua; 00+finaliza0 confirma; timeout/A0/A1 não confirmam',
    bloqueioAtual: null,
    satisfeitoContratoTecnico: true,
    pendenciaHomologacaoComercial: null
  }),
  Object.freeze({
    id: 'H-EST-04',
    descricao: 'Exemplos oficiais fluxo rápido e menu (Biblioteca pp.24–25)',
    bloqueioAtual: null,
    satisfeitoContratoTecnico: true,
    pendenciaHomologacaoComercial: 'Evidência física de homologação ainda pendente'
  }),
  Object.freeze({
    id: 'H-EST-05',
    descricao: 'Autorização permanece trilha CDS (não entra na entrada DLL EST dos exemplos)',
    bloqueioAtual: null,
    satisfeitoContratoTecnico: true,
    pendenciaHomologacaoComercial: null
  }),
  Object.freeze({
    id: 'H-EST-06',
    descricao: 'Gate estornoComercialHabilitadoNoCds=true somente após homologação comercial/PO',
    bloqueioAtual: 'estornoComercialHabilitadoNoCds=false',
    satisfeitoContratoTecnico: false,
    pendenciaHomologacaoComercial: 'Execução real e flag comercial ainda bloqueadas'
  }),
  Object.freeze({
    id: 'H-EST-07',
    descricao: 'Prazo: EST apenas no mesmo dia da transação original',
    bloqueioAtual: null,
    satisfeitoContratoTecnico: true,
    pendenciaHomologacaoComercial: 'Confirmar exceção/fora do dia com Destaxa se negócio exigir'
  })
]);

const CONTRATO_EST_DESTAXA = Object.freeze({
  sprint: 'TEF24-EST-IMPLEMENTAÇÃO',
  versaoPacoteLocal: VERSAO_PACOTE_LOCAL,
  statusHomologacao: STATUS_HOMOLOGACAO.CONTRATO_TECNICO_IMPLEMENTADO_MOCK,
  operacao: OPERACOES.EST,
  operacaoSinonimosExemplos: Object.freeze(['TRANSACTION_PAYMENT_REVERSAL', 'PaymentReversal']),
  fontesOficiais: Object.freeze([
    FONTE_BIBLIOTECA,
    'Pacote Destaxa 1.83 docs/06–10',
    'Documento DESTAXA.rtf §§4–5',
    'Exemplos PaymentReversal C/C#/Java'
  ]),
  camposEntradaOficiais: CAMPOS_ENTRADA_EST_OFICIAIS,
  camposEntradaProvisorios: CAMPOS_ENTRADA_EST_OFICIAIS,
  camposCdsNaoDll: CAMPOS_CDS_NAO_DLL,
  matrizCodigos: MATRIZ_CODIGOS_RESULTADO,
  fluxo: FLUXO_OFICIAL,
  criteriosHabilitacao: CRITERIOS_HABILITACAO_FUTURA,
  execucaoHabilitadaNoCds: false,
  motivoBloqueio:
    'Implementação técnica EST mockada pronta; execução real bloqueada '
    + '(estornoComercialHabilitadoNoCds=false) até homologação comercial com Destaxa/PO.'
});

function texto(v) {
  return v == null ? '' : String(v).trim();
}

function normalizarValorMonetario(v) {
  if (v == null || v === '') return null;
  const n = Number(String(v).replace(',', '.'));
  if (!Number.isFinite(n) || n <= 0) return null;
  return n.toFixed(2);
}

function parseDataEst(valor) {
  const s = texto(valor);
  if (!s) return null;
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) {
    return { y: Number(m[1]), mo: Number(m[2]), d: Number(m[3]), raw: s, formato: 'yyyy-MM-dd' };
  }
  m = s.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (m) {
    return { y: Number(m[3]), mo: Number(m[2]), d: Number(m[1]), raw: s, formato: 'dd/MM/yyyy' };
  }
  m = s.match(/^(\d{2})\/(\d{2})\/(\d{2})$/);
  if (m) {
    const yy = Number(m[3]);
    const y = yy >= 70 ? 1900 + yy : 2000 + yy;
    return { y, mo: Number(m[2]), d: Number(m[1]), raw: s, formato: 'dd/MM/yy' };
  }
  return null;
}

function ymdLocal(date) {
  const d = date instanceof Date ? date : new Date(date);
  return {
    y: d.getFullYear(),
    mo: d.getMonth() + 1,
    day: d.getDate()
  };
}

/**
 * Regra: EST somente no mesmo dia civil da transação original (fuso local).
 */
function avaliarPrazoMesmoDia(transacaoData, agora = new Date()) {
  const parsed = parseDataEst(transacaoData);
  if (!parsed) {
    return { ok: false, codigo: 'DATA_INVALIDA', parsed: null };
  }
  const hoje = ymdLocal(agora);
  const mesmoDia = parsed.y === hoje.y && parsed.mo === hoje.mo && parsed.d === hoje.day;
  return {
    ok: mesmoDia,
    codigo: mesmoDia ? 'PRAZO_MESMO_DIA_OK' : 'PRAZO_FORA_DO_MESMO_DIA',
    parsed,
    referencia: hoje
  };
}

function criarEstPedidoDto(input = {}) {
  return Object.freeze({
    operacao: OPERACOES.EST,
    transacao_data: texto(input.transacao_data || input.data) || null,
    transacao_nsu: texto(input.transacao_nsu || input.nsu) || null,
    transacao_valor: normalizarValorMonetario(input.transacao_valor ?? input.valor),
    autorizacao: texto(input.autorizacao || input.transacao_autorizacao) || null,
    tef_transacao_id: input.tef_transacao_id != null ? Number(input.tef_transacao_id) : null,
    venda_id: input.venda_id != null ? Number(input.venda_id) : null,
    terminal: texto(input.terminal) || null,
    idempotency_key: texto(input.idempotency_key) || null
  });
}

function validarEstPedido(input = {}, opcoes = {}) {
  const dto = criarEstPedidoDto(input);
  const erros = [];
  const avisos = [];
  const exigirCampos = opcoes.exigirCamposCompletos !== false;

  if (exigirCampos) {
    if (!dto.transacao_nsu) erros.push({ campo: 'transacao_nsu', codigo: 'OBRIGATORIO_AUSENTE' });
    if (!dto.transacao_data) erros.push({ campo: 'transacao_data', codigo: 'OBRIGATORIO_AUSENTE' });
    if (!dto.transacao_valor) erros.push({ campo: 'transacao_valor', codigo: 'OBRIGATORIO_AUSENTE_OU_INVALIDO' });
  }

  if (dto.transacao_data) {
    const parsed = parseDataEst(dto.transacao_data);
    if (!parsed) {
      erros.push({
        campo: 'transacao_data',
        codigo: 'FORMATO_NAO_RECONHECIDO',
        detalhe: CAMPOS_ENTRADA_EST_OFICIAIS.transacao_data.formatosAceitosCds
      });
    } else {
      const prazo = avaliarPrazoMesmoDia(dto.transacao_data, opcoes.agora || new Date());
      if (!prazo.ok) {
        erros.push({
          campo: 'transacao_data',
          codigo: 'PRAZO_FORA_DO_MESMO_DIA',
          detalhe: prazo
        });
      }
    }
  }

  if (opcoes.nsuEsperado != null && dto.transacao_nsu
    && String(dto.transacao_nsu) !== String(opcoes.nsuEsperado)) {
    erros.push({ campo: 'transacao_nsu', codigo: 'NSU_INCOMPATIVEL_COM_TEF_ORIGINAL' });
  }

  if (opcoes.autorizacaoEsperada != null && dto.autorizacao
    && String(dto.autorizacao) !== String(opcoes.autorizacaoEsperada)) {
    erros.push({ campo: 'autorizacao', codigo: 'AUTORIZACAO_INCOMPATIVEL_COM_TEF_ORIGINAL' });
  }

  if (opcoes.valorEsperado != null && dto.transacao_valor) {
    const esperado = normalizarValorMonetario(opcoes.valorEsperado);
    if (esperado && dto.transacao_valor !== esperado) {
      erros.push({
        campo: 'transacao_valor',
        codigo: 'VALOR_DIVERGENTE_DA_TEF_ORIGINAL',
        detalhe: { informado: dto.transacao_valor, esperado }
      });
    }
  }

  return Object.freeze({
    valido: erros.length === 0,
    erros,
    avisos,
    dto,
    payloadDllProvisorio: {
      operacao: OPERACOES.EST,
      entrada: {
        transacao_data: dto.transacao_data,
        transacao_nsu: dto.transacao_nsu,
        transacao_valor: dto.transacao_valor
      }
    },
    execucaoPermitida: false,
    motivoBloqueioExecucao: CONTRATO_EST_DESTAXA.motivoBloqueio,
    contrato: {
      statusHomologacao: CONTRATO_EST_DESTAXA.statusHomologacao,
      execucaoHabilitadaNoCds: false,
      operacao: OPERACOES.EST,
      prazoMesmoDiaObrigatorio: true
    }
  });
}

function mapearCodigoEstParaEstadoPersistente(codigoDestaxa, extras = {}) {
  const codigo = String(codigoDestaxa || '').trim().toUpperCase();
  if (extras.jaRealizado === true) {
    return {
      estado: ESTADOS_PERSISTENTES_EST.JA_REALIZADO,
      cancelConfirmed: true,
      financialState: 'CANCELLED',
      retryFinanceiroProibido: true
    };
  }
  if (extras.naoLocalizada === true) {
    return {
      estado: ESTADOS_PERSISTENTES_EST.NAO_LOCALIZADA,
      cancelConfirmed: false,
      financialState: 'UNCHANGED',
      retryFinanceiroProibido: false
    };
  }
  if ((codigo === 'A0' || codigo === 'A1') || extras.a0a1 === true) {
    return {
      estado: ESTADOS_PERSISTENTES_EST.DESCONHECIDO,
      cancelConfirmed: false,
      financialState: 'UNCHANGED',
      retryFinanceiroProibido: true,
      bloqueiaNovaOperacaoFinanceira: true
    };
  }
  if (codigo === CODIGO_CLIENT_OK && extras.finalizaConfirmado === true) {
    return {
      estado: ESTADOS_PERSISTENTES_EST.CONFIRMADO,
      cancelConfirmed: true,
      financialState: 'CANCELLED',
      retryFinanceiroProibido: true
    };
  }
  if (codigo === CODIGO_CLIENT_OK && extras.finalizaConfirmado !== true) {
    return {
      estado: ESTADOS_PERSISTENTES_EST.SOLICITADO,
      cancelConfirmed: false,
      financialState: 'UNCHANGED',
      retryFinanceiroProibido: true,
      observacao: '00 sem finaliza(0) não confirma estorno no CDS'
    };
  }
  if (codigo === CODIGO_ACAO_SOLICITADA) {
    return {
      estado: ESTADOS_PERSISTENTES_EST.SOLICITADO,
      cancelConfirmed: false,
      financialState: 'UNCHANGED',
      retryFinanceiroProibido: true,
      observacao: extras.cancelamentoOkCom99
        ? 'CANCELAMENTO OK com 99 não conclui'
        : null
    };
  }
  if (codigo === '08' || codigo === 'F1' || codigo === 'FE' || extras.timeout === true) {
    return {
      estado: ESTADOS_PERSISTENTES_EST.DESCONHECIDO,
      cancelConfirmed: false,
      financialState: 'UNCHANGED',
      retryFinanceiroProibido: true
    };
  }
  if (['03', '04', '05', '09', 'FF'].includes(codigo) || extras.recusado === true) {
    return {
      estado: ESTADOS_PERSISTENTES_EST.RECUSADO,
      cancelConfirmed: false,
      financialState: 'UNCHANGED',
      retryFinanceiroProibido: false
    };
  }
  return {
    estado: ESTADOS_PERSISTENTES_EST.DESCONHECIDO,
    cancelConfirmed: false,
    financialState: 'UNCHANGED',
    retryFinanceiroProibido: true
  };
}

function montarVinculoEstornoConfirmado({ tefOriginal, vendaId, pedido, resultado }) {
  return Object.freeze({
    tef_transacao_id_original: tefOriginal?.id != null ? Number(tefOriginal.id) : null,
    venda_id: vendaId != null ? Number(vendaId) : (tefOriginal?.venda_id != null ? Number(tefOriginal.venda_id) : null),
    nsu_original: tefOriginal?.nsu || pedido?.transacao_nsu || null,
    autorizacao_original: tefOriginal?.autorizacao || pedido?.autorizacao || null,
    valor_original: tefOriginal?.valor != null ? Number(tefOriginal.valor) : null,
    nsu_estorno: resultado?.nsu_estorno || resultado?.transacao_nsu || null,
    estado: resultado?.estado || ESTADOS_PERSISTENTES_EST.CONFIRMADO,
    financialState: 'CANCELLED',
    preservaComprovantesOriginais: true,
    naoAlterarStatusSemConfirmacao: true
  });
}

function criteriosPendentes() {
  return CRITERIOS_HABILITACAO_FUTURA
    .filter((c) => c.satisfeitoContratoTecnico !== true || c.pendenciaHomologacaoComercial)
    .map((c) => ({ ...c }));
}

function criteriosStatus() {
  return CRITERIOS_HABILITACAO_FUTURA.map((c) => ({ ...c }));
}

module.exports = {
  VERSAO_PACOTE_LOCAL,
  FONTE_BIBLIOTECA,
  STATUS_HOMOLOGACAO,
  CAMPOS_ENTRADA_EST_OFICIAIS,
  CAMPOS_ENTRADA_EST_PROVISORIOS,
  CAMPOS_CDS_NAO_DLL,
  MATRIZ_CODIGOS_RESULTADO,
  ESTADOS_PERSISTENTES_EST,
  FLUXO_OFICIAL,
  FLUXO_OBSERVADO: FLUXO_OFICIAL,
  REGRAS_NAO_CONFIRMADAS: Object.freeze({
    valorParcialPermitido: null,
    idempotenciaOficial: null,
    observacao: 'Parcial e idempotência oficial Destaxa não documentados; CDS bloqueia parcial e trata JA_REALIZADO no mock.'
  }),
  CRITERIOS_HABILITACAO_FUTURA,
  CONTRATO_EST_DESTAXA,
  parseDataEst,
  avaliarPrazoMesmoDia,
  criarEstPedidoDto,
  validarEstPedido,
  mapearCodigoEstParaEstadoPersistente,
  montarVinculoEstornoConfirmado,
  criteriosPendentes,
  criteriosStatus
};
