'use strict';

/**
 * TEF-58 — Reativação oficial da sessão TEF-28 após TEF-57.
 * Encerra sessão anterior (se ATIVA) e ativa nova com permits ISSUED.
 * Não executa pagamento, TX_START, EST, SEFAZ nem cria venda.
 */

const {
  REAL_TRANSACTION_ENV,
  transacaoRealHabilitada
} = require('./destaxaConstantes');
const tef28 = require('./destaxaHomologacaoTef28Ativacao');

const SPRINT = 'TEF-58';
// 97 removido: ID reciclado por venda sequencial nova; par histórico 17+97 segue em PARES.
const VENDAS_PROIBIDAS_CREDITO = Object.freeze([86, 87, 99]);

function base(extra = {}) {
  return {
    sprint: SPRINT,
    dll_chamada: false,
    dll_chamada_financeira: false,
    crt_chamada: false,
    est_executado: false,
    sefaz_acionada: false,
    transactionAttempted: false,
    vendaCriada: false,
    gateGlobalLigado: transacaoRealHabilitada(),
    ...extra
  };
}

function resumirSlot(slot) {
  if (!slot) return null;
  const pag = slot.fases && slot.fases.PAGAMENTO ? slot.fases.PAGAMENTO : null;
  return {
    slotId: slot.slotId,
    estado: slot.estado,
    vendaId: slot.vendaId != null ? slot.vendaId : null,
    permitId: pag ? pag.permitId : null,
    permitStatus: pag ? pag.status : null
  };
}

/**
 * Valida pré-condições TEF-57 / anti-reuso (somente leitura do snap).
 */
function validarPrecondicoesTef58(snap) {
  if (!snap || !snap.sessao) {
    return { ok: false, codigo: 'TEF58_SESSAO_AUSENTE', mensagem: 'Sem sessão TEF-28 para inspecionar.' };
  }
  if (transacaoRealHabilitada()) {
    return {
      ok: false,
      codigo: 'TEF58_GATE_GLOBAL_ON_RECUSADO',
      mensagem: `${REAL_TRANSACTION_ENV}=1 — TEF-58 exige gate OFF.`
    };
  }
  for (const id of VENDAS_PROIBIDAS_CREDITO) {
    if (typeof tef28.ehVendaProibida !== 'function' || !tef28.ehVendaProibida(id)) {
      return {
        ok: false,
        codigo: 'TEF58_IDS_PROIBIDOS_INCOMPLETOS',
        mensagem: `venda ${id} deveria permanecer em abandono vigente (ehVendaProibida).`
      };
    }
  }
  return { ok: true };
}

/**
 * Reativa sessão TEF-28 pelo fluxo oficial (encerrar se ATIVA → ativar).
 *
 * @param {object} pedido
 * @param {boolean} pedido.confirmacao_operador
 * @param {string} pedido.frase_confirmacao
 * @param {boolean} [pedido.encerrar_sessao_anterior=true]
 */
function reativarSessaoHomologacaoTef58(pedido = {}, deps = {}) {
  if (tef28.detectarContornoCliente(pedido)) {
    return base({
      ok: false,
      codigo: 'TEF58_CONTORNO_CLIENTE_RECUSADO',
      mensagem: 'Contorno do cliente recusado.'
    });
  }
  if (transacaoRealHabilitada()) {
    return base({
      ok: false,
      codigo: 'TEF58_GATE_GLOBAL_ON_RECUSADO',
      gateGlobalLigado: true,
      mensagem: `${REAL_TRANSACTION_ENV}=1 — TEF-58 exige gate global OFF.`
    });
  }
  if (pedido.confirmacao_operador !== true) {
    return base({
      ok: false,
      codigo: 'TEF58_CONFIRMACAO_OPERADOR_OBRIGATORIA',
      mensagem: 'confirmacao_operador=true obrigatória.'
    });
  }
  const frase = String(pedido.frase_confirmacao || '').trim();
  if (frase !== tef28.FRASE_CONFIRMACAO_ATIVACAO) {
    return base({
      ok: false,
      codigo: 'TEF58_FRASE_INVALIDA',
      mensagem: `Informe a frase exata: ${tef28.FRASE_CONFIRMACAO_ATIVACAO}`
    });
  }

  const inspecionar = typeof deps.inspecionar === 'function'
    ? deps.inspecionar
    : tef28.inspecionarSessaoTef28;
  const encerrar = typeof deps.encerrar === 'function'
    ? deps.encerrar
    : tef28.encerrarSessaoTef28;
  const ativar = typeof deps.ativar === 'function'
    ? deps.ativar
    : tef28.ativarSessaoTef28;

  const snapAntes = inspecionar();
  const pre = validarPrecondicoesTef58(snapAntes);
  if (!pre.ok) {
    return base({ ok: false, ...pre, antes: { sessao: snapAntes.sessao && {
      id: snapAntes.sessao.id,
      status: snapAntes.sessao.status
    } } });
  }

  const creditoAntes = snapAntes.sessao.slots
    ? resumirSlot(snapAntes.sessao.slots['TEF27-CREDITO'])
    : null;

  let encerramento = null;
  const deveEncerrar = pedido.encerrar_sessao_anterior !== false
    && snapAntes.sessao
    && snapAntes.sessao.status === tef28.ESTADOS_SESSAO.ATIVA;

  if (deveEncerrar) {
    encerramento = encerrar({
      motivo: pedido.motivo_encerramento || 'TEF58_REATIVACAO_CREDITO',
      usuarioId: pedido.usuarioId != null ? Number(pedido.usuarioId) : null,
      usuarioNome: String(pedido.usuarioNome || pedido.operador || 'homologacao-tef58').slice(0, 80)
    });
    if (!encerramento || encerramento.ok !== true) {
      return base({
        ok: false,
        codigo: (encerramento && encerramento.codigo) || 'TEF58_ENCERRAMENTO_FALHOU',
        mensagem: (encerramento && encerramento.mensagem) || 'Falha ao encerrar sessão anterior.',
        encerramento
      });
    }
  }

  const ativacao = ativar({
    confirmacao_operador: true,
    frase_confirmacao: tef28.FRASE_CONFIRMACAO_ATIVACAO,
    usuarioId: pedido.usuarioId != null ? Number(pedido.usuarioId) : null,
    usuarioNome: String(pedido.usuarioNome || pedido.operador || 'homologacao-tef58').slice(0, 80)
  });

  if (!ativacao || ativacao.ok !== true) {
    return base({
      ok: false,
      codigo: (ativacao && ativacao.codigo) || 'TEF58_ATIVACAO_FALHOU',
      mensagem: (ativacao && ativacao.mensagem) || 'Falha ao ativar sessão TEF-28.',
      encerramento,
      ativacao
    });
  }

  const snapDepois = inspecionar();
  const credito = snapDepois.sessao.slots['TEF27-CREDITO'];
  const creditoResumo = resumirSlot(credito);

  if (!creditoResumo
    || creditoResumo.estado !== tef28.ESTADOS_SLOT.AGUARDANDO_VINCULO
    || creditoResumo.vendaId != null
    || creditoResumo.permitStatus !== tef28.ESTADOS_PERMIT.ISSUED) {
    return base({
      ok: false,
      codigo: 'TEF58_CREDITO_NAO_PRONTO',
      mensagem: 'Sessão ativada, mas slot crédito não está AGUARDANDO_VINCULO com permit ISSUED.',
      credito: creditoResumo,
      encerramento,
      ativacao
    });
  }

  // Anti-reuso: permit novo ≠ revogado TEF-57
  const permitRevogado = creditoAntes && creditoAntes.permitId
    ? creditoAntes.permitId
    : 'permit_f5bb9a3e8d0f10382968e608';
  if (creditoResumo.permitId === permitRevogado) {
    return base({
      ok: false,
      codigo: 'TEF58_PERMIT_REUTILIZADO',
      mensagem: 'Novo permit de crédito não pode ser o permit revogado.',
      credito: creditoResumo
    });
  }

  return base({
    ok: true,
    codigo: null,
    mensagem:
      'TEF-58: sessão TEF-28 reativada; slot crédito livre com permit ISSUED novo. '
      + 'Crie venda NOVA de crédito com valor positivo válido (≠ 86/87/99) e vincule no PDV via TEF-53.',
    encerramento: encerramento && {
      ok: encerramento.ok,
      sessaoAnteriorId: snapAntes.sessao.id,
      motivo: pedido.motivo_encerramento || 'TEF58_REATIVACAO_CREDITO'
    },
    sessao: {
      id: snapDepois.sessao.id,
      status: snapDepois.sessao.status,
      ativa: snapDepois.sessao.ativa === true
    },
    creditoAntes,
    credito: creditoResumo,
    debito: resumirSlot(snapDepois.sessao.slots['TEF27-DEBITO']),
    pix: resumirSlot(snapDepois.sessao.slots['TEF27-PIX']),
    antiReuso: {
      vendasProibidas: [...VENDAS_PROIBIDAS_CREDITO],
      permitRevogadoNaoReutilizado: true,
      permitRevogadoAnterior: permitRevogado,
      permitNovo: creditoResumo.permitId
    },
    instrucaoPdv: {
      modalidade: 'cartao_credito',
      valorCentavos: 100,
      slotId: 'TEF27-CREDITO',
      passos: [
        'Criar venda NOVA no PDV (cartão crédito, valor positivo válido) — não usar 86, 87 ou 99.',
        'Na cobrança TEF, autorizar TEF-53 (Sim + confirmação).',
        'O fluxo vinculará automaticamente a venda nova ao slot TEF27-CREDITO (AGUARDANDO_VINCULO → PRONTO_PAGAMENTO).',
        'Somente então o operador inicia o pagamento no pinpad (fora do escopo TEF-58).'
      ]
    },
    gates: tef28.assertGatesGlobaisOff()
  });
}

module.exports = {
  SPRINT,
  VENDAS_PROIBIDAS_CREDITO,
  validarPrecondicoesTef58,
  reativarSessaoHomologacaoTef58
};
