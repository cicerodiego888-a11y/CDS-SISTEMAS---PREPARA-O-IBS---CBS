'use strict';

/**
 * TEF-27 — Plano de liberação financeira restrita para homologação real.
 *
 * NÃO ativa DESTAXA_REAL_TRANSACTION_ENABLED.
 * NÃO liga estornoComercialHabilitadoNoCds.
 * liberacaoOperacionalAtiva permanece false até autorização final do operador
 * (sprint futura de ativação controlada).
 *
 * Escopo autorizado (quando ativado):
 *  1) Débito CRT (valor positivo variável) + EST real (venda nova)
 *  2) Crédito CRT (valor positivo variável) + EST real (venda nova)
 *  3) PIX (valor positivo variável) + devolução PIX oficial (sem EST Destaxa cartão)
 *
 * VALOR_HOMOLOGACAO_CENTAVOS permanece referência histórica do plano (stamp inicial);
 * TEF-HML-VALOR-01/02: não é teto máximo de cobrança.
 */

const {
  REAL_TRANSACTION_ENV,
  VALOR_HOMOLOGACAO_CENTAVOS,
  ehValorHomologacaoCentavosValido,
  mensagemValorHomologacaoInvalido,
  OPERACOES,
  transacaoRealHabilitada,
  inspecionarGateFinanceiro
} = require('./destaxaConstantes');
const {
  CONTRATO_CANCELAMENTO_DESTAXA
} = require('./destaxaCancelamentoPolitica');

const SPRINT = 'TEF-27';

/** Hard-off: nenhuma operação financeira real TEF27 até revisão do operador. */
const LIBERACAO_OPERACIONAL_ATIVA = false;

/**
 * IDs históricos de homologação que NÃO devem ser reutilizados.
 * IMPORTANTE: não bloquear TEF só pelo número — o autoincrement do SQLite
 * recicla 14/15/17/19 em transações novas (ex.: venda 30 / TEF #14 aprovada).
 * Bloqueio de TEF exige o PAR histórico (tef + venda).
 */
const PARES_PROIBIDOS = Object.freeze([
  Object.freeze({ tefTransacaoId: 14, vendaId: 86 }),
  Object.freeze({ tefTransacaoId: 15, vendaId: 87 }),
  Object.freeze({ tefTransacaoId: 17, vendaId: 97 }),
  Object.freeze({ tefTransacaoId: 19, vendaId: 105 })
]);

const IDS_PROIBIDOS = Object.freeze({
  // Catálogo histórico (documentação / testes). Checagem operacional NÃO usa esta
  // lista inteira: o autoincrement do SQLite reaproveita IDs (ex.: venda 97 nova ≠
  // par histórico TEF 17+97). Operacional = VENDAS_ABANDONO_VIGENTE + pares.
  tefTransacaoIds: Object.freeze([14, 15, 17, 19]),
  vendaIds: Object.freeze([86, 87, 97, 99, 105]),
  pares: PARES_PROIBIDOS
});

/**
 * Abandonos ainda vigentes no banco oficial que não devem receber nova cobrança.
 * 97/105 saíram desta lista operacional: o ID foi reutilizado por vendas novas;
 * o par histórico continua bloqueado via ehTefProibida / PARES_PROIBIDOS.
 */
const VENDAS_ABANDONO_VIGENTE = Object.freeze([86, 87, 99]);

function ehVendaProibida(vendaId) {
  const v = Number(vendaId);
  return Number.isSafeInteger(v) && v > 0 && VENDAS_ABANDONO_VIGENTE.includes(v);
}

/**
 * @param {number|string|null} tefId
 * @param {number|string|null} [vendaId] — obrigatório para bloquear; sem venda não bloqueia por id TEF sozinho
 */
function ehTefProibida(tefId, vendaId = null) {
  const t = Number(tefId);
  if (!Number.isSafeInteger(t) || t <= 0) return false;
  const v = vendaId != null ? Number(vendaId) : null;
  if (!Number.isSafeInteger(v) || v <= 0) {
    // Sem contexto de venda: IDs numéricos de TEF NÃO são proibidos isoladamente.
    return false;
  }
  if (ehVendaProibida(v)) return true;
  return PARES_PROIBIDOS.some((p) => p.tefTransacaoId === t && p.vendaId === v);
}

const SLOTS = Object.freeze([
  Object.freeze({
    id: 'TEF27-DEBITO',
    modalidade: 'cartao_debito',
    operacaoPagamento: OPERACOES.CRT,
    operacaoEstorno: OPERACOES.EST,
    valorCentavos: VALOR_HOMOLOGACAO_CENTAVOS,
    produtoReferencia: 'lixa d’água nº 120',
    exigeNfceManual: true,
    exigeConfirmacaoManualAntesDeCadaOperacao: true,
    proibeReutilizarTefOuVendaAnterior: true
  }),
  Object.freeze({
    id: 'TEF27-CREDITO',
    modalidade: 'cartao_credito',
    operacaoPagamento: OPERACOES.CRT,
    operacaoEstorno: OPERACOES.EST,
    valorCentavos: VALOR_HOMOLOGACAO_CENTAVOS,
    produtoReferencia: 'lixa d’água nº 120',
    exigeNfceManual: true,
    exigeConfirmacaoManualAntesDeCadaOperacao: true,
    proibeReutilizarTefOuVendaAnterior: true
  }),
  Object.freeze({
    id: 'TEF27-PIX',
    modalidade: 'pix',
    operacaoPagamento: OPERACOES.PIX,
    operacaoEstorno: null,
    devolucaoPixSeparadaDeEstCartao: true,
    valorCentavos: VALOR_HOMOLOGACAO_CENTAVOS,
    produtoReferencia: 'lixa d’água nº 120',
    exigeNfceManual: true,
    exigeConfirmacaoManualAntesDeCadaOperacao: true,
    proibeReutilizarTefOuVendaAnterior: true,
    proibeChamarEstDestaxa: true
  })
]);

const PLANO = Object.freeze({
  sprint: SPRINT,
  liberacaoOperacionalAtiva: LIBERACAO_OPERACIONAL_ATIVA,
  habilitarDestaxaRealTransactionEnabled: false,
  habilitarEstornoComercialGlobal: false,
  totalAutorizadoCentavos: VALOR_HOMOLOGACAO_CENTAVOS * SLOTS.length,
  valorPorTesteCentavos: VALOR_HOMOLOGACAO_CENTAVOS,
  quantidadeTestes: SLOTS.length,
  slots: SLOTS,
  idsProibidos: IDS_PROIBIDOS,
  regras: Object.freeze({
    confirmacaoManualObrigatoria: true,
    naoContornarPorPayloadCliente: true,
    estSomenteAposTefAprovadaVinculada: true,
    estConfirmadoSomenteCom00EFinaliza0: true,
    cancelamentoOk99NaoConfirma: true,
    timeoutExigeReconciliacao: true,
    naoCancelarFiscalAutomaticamente: true,
    nfceManualPeloOperador: true,
    pixDevolucaoSemEstCartao: true,
    naoUsarTef14NemVenda86: true
  }),
  mecanismoProposto: Object.freeze({
    baseExistente: 'destaxaAutorizacaoExcepcional.js (one-shot CRT débito R$1)',
    extensao: [
      'Emitir até 3 permits one-shot tipados (DEBITO/CREDITO/PIX) em ledger local',
      'Cada permit: valor positivo em centavos (variável), modalidade fixa, venda_id nova, anti-reuso',
      'CRT/PIX: consumir permit antes da TX; EST: segundo consumo vinculado à TEF aprovada do mesmo slot',
      'PIX devolução: canal provedor PIX (não OPERACOES.EST Destaxa)',
      'Recusar se DESTAXA_REAL_TRANSACTION_ENABLED=1 global (preferir one-shot com gate OFF) OU exigir gate OFF + permit'
    ],
    ativacao: 'Somente após autorização final do operador em sprint dedicada — TEF27 deixa liberacaoOperacionalAtiva=false'
  })
});

function inspecionarEstadoGatesTef27() {
  const gateEnv = inspecionarGateFinanceiro();
  return {
    sprint: SPRINT,
    liberacaoOperacionalAtiva: LIBERACAO_OPERACIONAL_ATIVA,
    destaxaRealTransactionEnabled: gateEnv.habilitado === true,
    destaxaRealTransactionRaw: gateEnv.raw,
    estornoComercialHabilitadoNoCds: CONTRATO_CANCELAMENTO_DESTAXA.estornoComercialHabilitadoNoCds === true,
    operacoesReaisGlobaisPermitidas: Object.freeze(['CRT']), // estado atual constantes
    plano: PLANO,
    prontoParaAtivacaoOperacional: false,
    mensagem: LIBERACAO_OPERACIONAL_ATIVA
      ? 'Liberação TEF27 ativa (inesperado nesta sprint).'
      : 'Liberação operacional TEF27 DESATIVADA — aguardando autorização final do operador.'
  };
}

/**
 * Avalia um pedido proposto contra o plano TEF27 sem executar nada.
 */
function avaliarPedidoHomologacaoTef27(pedido = {}) {
  const estado = inspecionarEstadoGatesTef27();
  const erros = [];

  if (!LIBERACAO_OPERACIONAL_ATIVA) {
    erros.push({
      codigo: 'TEF27_LIBERACAO_OPERACIONAL_DESATIVADA',
      mensagem: 'Liberação operacional TEF27 desativada até autorização final do operador.'
    });
  }

  if (valorTruthy(pedido.forcar_real) || valorTruthy(pedido.DESTAXA_REAL_TRANSACTION_ENABLED)
    || valorTruthy(pedido.estornoComercialHabilitadoNoCds)
    || valorTruthy(pedido.contornar_gate)) {
    erros.push({
      codigo: 'TEF27_CONTORNO_CLIENTE_RECUSADO',
      mensagem: 'Parâmetros do cliente não podem contornar a autorização TEF27.'
    });
  }

  const slotId = String(pedido.slot_id || '').trim().toUpperCase();
  const slot = SLOTS.find((s) => s.id === slotId) || null;
  if (!slot) {
    erros.push({
      codigo: 'TEF27_SLOT_INVALIDO',
      mensagem: `slot_id deve ser um de: ${SLOTS.map((s) => s.id).join(', ')}`
    });
  }

  const valorCentavos = pedido.valor_centavos != null
    ? Number(pedido.valor_centavos)
    : (pedido.valor != null ? Math.round(Number(pedido.valor) * 100) : null);
  // TEF-HML-VALOR-01 — sem teto fixo R$1,00; exige centavos inteiros positivos.
  if (!ehValorHomologacaoCentavosValido(valorCentavos)) {
    erros.push({
      codigo: 'TEF27_VALOR_FORA_DO_ESCOPO',
      mensagem: mensagemValorHomologacaoInvalido(valorCentavos)
    });
  }

  const vendaId = pedido.venda_id != null ? Number(pedido.venda_id) : null;
  const tefId = pedido.tef_transacao_id != null ? Number(pedido.tef_transacao_id) : null;
  if (vendaId != null && ehVendaProibida(vendaId)) {
    erros.push({
      codigo: 'TEF27_VENDA_PROIBIDA',
      mensagem: 'Reutilização de venda histórica proibida (TEF-27).'
    });
  }
  if (tefId != null && ehTefProibida(tefId, vendaId)) {
    erros.push({
      codigo: 'TEF27_TEF_PROIBIDA',
      mensagem: 'Reutilização do par TEF/venda histórico é proibida (TEF-27).'
    });
  }

  if (slot && pedido.modalidade && normalizarModalidade(pedido.modalidade) !== slot.modalidade) {
    erros.push({
      codigo: 'TEF27_MODALIDADE_DIVERGENTE',
      mensagem: `Modalidade do pedido diverge do slot ${slot.id}.`
    });
  }

  if (slot && pedido.fase === 'EST' && slot.proibeChamarEstDestaxa) {
    erros.push({
      codigo: 'TEF27_PIX_SEM_EST_CARTAO',
      mensagem: 'Slot PIX não usa EST Destaxa de cartão; usar devolução PIX oficial.'
    });
  }

  if (pedido.fase === 'EST' && pedido.confirmacao_manual_operador !== true) {
    erros.push({
      codigo: 'TEF27_CONFIRMACAO_MANUAL_OBRIGATORIA',
      mensagem: 'Confirmação manual do operador é obrigatória antes de EST real.'
    });
  }

  if (pedido.fase === 'PAGAMENTO' && pedido.confirmacao_manual_operador !== true) {
    erros.push({
      codigo: 'TEF27_CONFIRMACAO_MANUAL_OBRIGATORIA',
      mensagem: 'Confirmação manual do operador é obrigatória antes do pagamento real.'
    });
  }

  // Mesmo com plano válido, TEF27 não autoriza execução nesta sprint.
  const permitidoExecutar = false;

  return Object.freeze({
    ok: erros.length === 0 && LIBERACAO_OPERACIONAL_ATIVA === true,
    permitidoExecutar,
    liberacaoOperacionalAtiva: LIBERACAO_OPERACIONAL_ATIVA,
    erros,
    slot,
    estadoGates: estado,
    dll_chamada: false,
    sefaz_acionada: false,
    mensagem: permitidoExecutar
      ? 'Pedido TEF27 autorizado (não esperado nesta sprint).'
      : 'Pedido TEF27 avaliado sem execução — liberação operacional desativada ou regras violadas.'
  });
}

function valorTruthy(v) {
  return v === true || v === 1 || v === '1' || v === 'true' || v === 'TRUE';
}

function normalizarModalidade(v) {
  const s = String(v || '').trim().toLowerCase();
  if (s === 'debito' || s === 'cartao_debito') return 'cartao_debito';
  if (s === 'credito' || s === 'cartao_credito') return 'cartao_credito';
  if (s === 'pix' || s === 'pix_tef') return 'pix';
  return s;
}

/**
 * Confirma que esta sprint não liga gates globais.
 */
function assertGatesNaoLigadosPorTef27() {
  return {
    confirmadoLiberacaoOperacionalDesligada: LIBERACAO_OPERACIONAL_ATIVA === false,
    destaxaRealNaoLigadoPorEsteModulo: true,
    estornoComercialContinuaFalse: CONTRATO_CANCELAMENTO_DESTAXA.estornoComercialHabilitadoNoCds === false,
    transacaoRealHabilitadaAgora: transacaoRealHabilitada(),
    envKey: REAL_TRANSACTION_ENV
  };
}

module.exports = {
  SPRINT,
  LIBERACAO_OPERACIONAL_ATIVA,
  IDS_PROIBIDOS,
  PARES_PROIBIDOS,
  VENDAS_ABANDONO_VIGENTE,
  ehVendaProibida,
  ehTefProibida,
  SLOTS,
  PLANO,
  inspecionarEstadoGatesTef27,
  avaliarPedidoHomologacaoTef27,
  assertGatesNaoLigadosPorTef27
};
