'use strict';

/**
 * TEF-37 — GO explícito one-shot para EST real da homologação TEF-28.
 *
 * - NÃO lê permitirExecucaoEstReal / driver / modo do payload do cliente.
 * - NÃO liga DESTAXA_REAL_TRANSACTION_ENABLED nem estorno comercial.
 * - NÃO executa EST/CRT/DLL por si só.
 * - Alvo legado (documentação/testes): TEF27-DEBITO / venda 87 / TEF 15.
 * - Produção: qualquer slot DÉBITO/CRÉDITO em PRONTO_REVERSAO + EST ISSUED.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const {
  VALOR_HOMOLOGACAO_CENTAVOS,
  OPERACOES,
  transacaoRealHabilitada
} = require('./destaxaConstantes');
const tef28 = require('./destaxaHomologacaoTef28Ativacao');

function sleepSync(ms) {
  const fim = Date.now() + Math.max(0, Number(ms) || 0);
  while (Date.now() < fim) { /* spin */ }
}

function comLockLedgerGo(fn) {
  return tef28.comLockLedgerTef28Central((ledger, ledgerPath) =>
    fn(ledgerPath, ledger));
}

function lerLedger(ledgerPath) {
  return tef28.lerLedgerTef28Central(ledgerPath);
}

function gravarLedger(ledgerPath, ledger) {
  tef28.gravarLedgerTef28Central(ledgerPath, ledger);
}

const SPRINT = 'TEF-37';
const FRASE_GO_EST_REAL =
  'CONFIRMO GO TEF37 EST REAL VENDA87 TEF15 NSU2906';

const ALVO_EST_TEF37 = Object.freeze({
  slotId: 'TEF27-DEBITO',
  vendaId: 87,
  tefTransacaoId: 15,
  valorCentavos: VALOR_HOMOLOGACAO_CENTAVOS,
  nsu: '2906',
  autorizacao: '211139',
  modalidade: 'cartao_debito',
  operacao: OPERACOES.EST
});

const ESTADOS_GO = Object.freeze({
  AUSENTE: 'AUSENTE',
  ISSUED: 'ISSUED',
  CONSUMED: 'CONSUMED',
  BLOQUEADO: 'BLOQUEADO'
});

function fingerprintAlvo(alvo = ALVO_EST_TEF37) {
  return [
    alvo.slotId,
    alvo.vendaId,
    alvo.tefTransacaoId,
    alvo.valorCentavos,
    String(alvo.nsu || ''),
    String(alvo.autorizacao || ''),
    alvo.modalidade,
    alvo.operacao
  ].join('|');
}

function alvoCompativel(parcial = {}) {
  const a = ALVO_EST_TEF37;
  if (parcial.slotId != null && String(parcial.slotId).toUpperCase() !== a.slotId) return false;
  if (parcial.vendaId != null && Number(parcial.vendaId) !== a.vendaId) return false;
  if (parcial.tefTransacaoId != null && Number(parcial.tefTransacaoId) !== a.tefTransacaoId) return false;
  if (parcial.valorCentavos != null && Number(parcial.valorCentavos) !== a.valorCentavos) return false;
  if (parcial.nsu != null && String(parcial.nsu) !== a.nsu) return false;
  if (parcial.autorizacao != null && String(parcial.autorizacao) !== a.autorizacao) return false;
  return true;
}

function modalidadeDoSlot(slotId) {
  const id = String(slotId || '').toUpperCase();
  if (id === 'TEF27-CREDITO') return 'cartao_credito';
  if (id === 'TEF27-DEBITO') return 'cartao_debito';
  return null;
}

/** Frase one-shot: legado TEF-37 ou dinâmica por venda/TEF. */
function fraseGoParaAlvo(alvo) {
  if (alvo && alvoCompativel({
    slotId: alvo.slotId,
    vendaId: alvo.vendaId,
    tefTransacaoId: alvo.tefTransacaoId,
    valorCentavos: alvo.valorCentavos,
    nsu: alvo.nsu,
    autorizacao: alvo.autorizacao
  })) {
    return FRASE_GO_EST_REAL;
  }
  const vendaId = Number(alvo && alvo.vendaId);
  const tefId = Number(alvo && alvo.tefTransacaoId);
  if (!Number.isSafeInteger(vendaId) || vendaId <= 0
    || !Number.isSafeInteger(tefId) || tefId <= 0) {
    return FRASE_GO_EST_REAL;
  }
  return `CONFIRMO GO EST REAL VENDA${vendaId} TEF${tefId}`;
}

/**
 * Resolve alvo EST no ledger TEF-28 (débito ou crédito) a partir do pedido + sessão.
 */
function resolverAlvoEstornavelNaSessao(pedido = {}) {
  const snap = tef28.inspecionarSessaoTef28();
  const sessao = snap && snap.sessao ? snap.sessao : null;
  if (!sessao || sessao.status !== tef28.ESTADOS_SESSAO.ATIVA) {
    return {
      ok: false,
      codigo: 'TEF28_SESSAO_INATIVA',
      mensagem: 'Sessão TEF-28 inativa.'
    };
  }

  const slotIdReq = String(pedido.slot_id || pedido.slotId || '').toUpperCase();
  const vendaId = Number(pedido.venda_id != null ? pedido.venda_id : pedido.vendaId);
  const tefId = Number(pedido.tef_transacao_id != null ? pedido.tef_transacao_id : pedido.tefTransacaoId);
  const candidatos = slotIdReq
    ? [slotIdReq]
    : ['TEF27-DEBITO', 'TEF27-CREDITO'];

  for (const slotId of candidatos) {
    if (slotId !== 'TEF27-DEBITO' && slotId !== 'TEF27-CREDITO') continue;
    const slot = sessao.slots && sessao.slots[slotId];
    if (!slot || slot.proibeChamarEstDestaxa === true) continue;
    if (slot.estado !== tef28.ESTADOS_SLOT.PRONTO_REVERSAO) continue;
    const faseEst = slot.fases && slot.fases.EST;
    if (!faseEst || faseEst.status !== tef28.ESTADOS_PERMIT.ISSUED) continue;
    if (Number.isSafeInteger(vendaId) && vendaId > 0 && Number(slot.vendaId) !== vendaId) continue;
    if (Number.isSafeInteger(tefId) && tefId > 0 && Number(slot.tefTransacaoId) !== tefId) continue;

    const valorPedido = pedido.valor_centavos != null
      ? Number(pedido.valor_centavos)
      : (pedido.valorCentavos != null ? Number(pedido.valorCentavos) : null);
    const valorSlot = slot.valorCentavos != null ? Number(slot.valorCentavos) : null;
    const valorCentavos = Number.isFinite(valorPedido) && valorPedido > 0
      ? Math.round(valorPedido)
      : (Number.isFinite(valorSlot) && valorSlot > 0
        ? Math.round(valorSlot)
        : VALOR_HOMOLOGACAO_CENTAVOS);

    const alvo = {
      slotId,
      vendaId: Number(slot.vendaId),
      tefTransacaoId: Number(slot.tefTransacaoId),
      valorCentavos,
      nsu: String(pedido.nsu != null ? pedido.nsu : (slot.nsu || '')),
      autorizacao: String(
        pedido.autorizacao != null ? pedido.autorizacao : (slot.autorizacao || '')
      ),
      modalidade: modalidadeDoSlot(slotId) || normalizarModalidadeSlot(slot.modalidade),
      operacao: OPERACOES.EST
    };
    return { ok: true, alvo, slot, sessao };
  }

  if (slotIdReq === 'TEF27-DEBITO' || slotIdReq === 'TEF27-CREDITO') {
    const slot = sessao.slots && sessao.slots[slotIdReq];
    if (slot
      && Number.isSafeInteger(vendaId) && vendaId > 0
      && Number(slot.vendaId) !== vendaId) {
      return {
        ok: false,
        codigo: 'TEF37_ALVO_DIVERGENTE',
        mensagem: `Slot ${slotIdReq} vinculado à venda ${slot.vendaId}, não à venda ${vendaId}.`
      };
    }
    if (slot
      && Number.isSafeInteger(tefId) && tefId > 0
      && Number(slot.tefTransacaoId) !== tefId) {
      return {
        ok: false,
        codigo: 'TEF37_ALVO_DIVERGENTE',
        mensagem: `Slot ${slotIdReq} vinculado à TEF ${slot.tefTransacaoId}, não à TEF ${tefId}.`
      };
    }
  }

  return {
    ok: false,
    codigo: 'TEF37_ALVO_NAO_ELEGIVEL',
    mensagem: 'Nenhum slot DÉBITO/CRÉDITO em PRONTO_REVERSAO com EST ISSUED para o alvo informado.'
  };
}

function normalizarModalidadeSlot(mod) {
  const m = String(mod || '').toLowerCase();
  if (m.includes('credito')) return 'cartao_credito';
  if (m.includes('debito') || m.includes('débito')) return 'cartao_debito';
  return m || 'cartao_debito';
}

function montarAlvoParaAvaliacao(pedido = {}) {
  const resolvido = resolverAlvoEstornavelNaSessao(pedido);
  if (resolvido.ok) return resolvido.alvo;
  const slotId = String(pedido.slotId || pedido.slot_id || ALVO_EST_TEF37.slotId).toUpperCase();
  return {
    slotId,
    vendaId: Number(pedido.vendaId != null ? pedido.vendaId : pedido.venda_id) || ALVO_EST_TEF37.vendaId,
    tefTransacaoId: Number(
      pedido.tefTransacaoId != null ? pedido.tefTransacaoId : pedido.tef_transacao_id
    ) || ALVO_EST_TEF37.tefTransacaoId,
    valorCentavos: Number(
      pedido.valorCentavos != null ? pedido.valorCentavos : pedido.valor_centavos
    ) || ALVO_EST_TEF37.valorCentavos,
    nsu: String(pedido.nsu != null ? pedido.nsu : ALVO_EST_TEF37.nsu),
    autorizacao: String(
      pedido.autorizacao != null ? pedido.autorizacao : ALVO_EST_TEF37.autorizacao
    ),
    modalidade: modalidadeDoSlot(slotId) || ALVO_EST_TEF37.modalidade,
    operacao: OPERACOES.EST
  };
}

/**
 * Emite GO one-shot no ledger TEF-28 (campo goEstReal).
 * Não executa EST. Recusa se gate global ON (preferir one-shot com gate OFF).
 */
function emitirGoEstRealTef37(pedido = {}) {
  if (tef28.detectarContornoCliente(pedido)) {
    return { ok: false, codigo: 'TEF28_CONTORNO_CLIENTE_RECUSADO', mensagem: 'Contorno recusado no GO TEF-37.' };
  }
  if (Object.prototype.hasOwnProperty.call(pedido, 'permitirExecucaoEstReal')
    || Object.prototype.hasOwnProperty.call(pedido, 'permitir_execucao_est_real')) {
    return {
      ok: false,
      codigo: 'TEF37_GO_VIA_PAYLOAD_RECUSADO',
      mensagem: 'permitirExecucaoEstReal no payload não emite GO — use frase + alvo tipado no servidor.'
    };
  }
  if (pedido.confirmacao_manual_operador !== true) {
    return {
      ok: false,
      codigo: 'TEF37_CONFIRMACAO_MANUAL_OBRIGATORIA',
      mensagem: 'confirmacao_manual_operador=true obrigatório para emitir GO EST real.'
    };
  }
  if (transacaoRealHabilitada()) {
    return {
      ok: false,
      codigo: 'TEF37_GATE_GLOBAL_ON',
      mensagem: 'GO TEF-37 exige DESTAXA_REAL_TRANSACTION_ENABLED OFF (one-shot, sem gate global).'
    };
  }

  const resolvido = resolverAlvoEstornavelNaSessao(pedido);
  if (!resolvido.ok) {
    return {
      ok: false,
      codigo: resolvido.codigo || 'TEF37_ALVO_NAO_ELEGIVEL',
      mensagem: resolvido.mensagem || 'Alvo EST não elegível na sessão TEF-28.',
      fraseEsperada: fraseGoParaAlvo(montarAlvoParaAvaliacao(pedido))
    };
  }
  const alvo = resolvido.alvo;
  const fraseEsperada = fraseGoParaAlvo(alvo);
  const frase = String(pedido.confirmacao_go || pedido.frase || '').trim();
  if (frase !== fraseEsperada) {
    return {
      ok: false,
      codigo: 'TEF37_FRASE_GO_OBRIGATORIA',
      mensagem: `Informe a frase exata: ${fraseEsperada}`,
      fraseEsperada,
      alvo: { ...alvo }
    };
  }

  try {
    return comLockLedgerGo((ledgerPath) => {
      const ledger = lerLedger(ledgerPath);
      const atual = ledger.goEstReal || null;
      if (atual && atual.status === ESTADOS_GO.ISSUED) {
        return {
          ok: false,
          codigo: 'TEF37_GO_JA_ISSUED',
          mensagem: 'Já existe GO EST real ISSUED — consuma ou bloqueie antes de reemitir.',
          goId: atual.goId || null,
          estado: ESTADOS_GO.ISSUED,
          go: { ...atual },
          alvo: atual.alvo || { ...alvo },
          fraseEsperada: fraseGoParaAlvo(atual.alvo || alvo),
          dll_chamada_financeira: false,
          est_executado: false,
          crt_chamada: false
        };
      }
      const goId = `go37_${crypto.randomBytes(12).toString('hex')}`;
      ledger.goEstReal = {
        goId,
        status: ESTADOS_GO.ISSUED,
        sprint: SPRINT,
        fingerprint: fingerprintAlvo(alvo),
        alvo: { ...alvo },
        emitidoEm: new Date().toISOString(),
        emitidoPor: pedido.operador || null,
        consumidoEm: null,
        fraseConfirmacao: fraseEsperada,
        dll_chamada_financeira: false,
        est_executado: false,
        crt_chamada: false
      };
      if (!Array.isArray(ledger.eventos)) ledger.eventos = [];
      ledger.eventos.push({
        em: ledger.goEstReal.emitidoEm,
        tipo: 'tef37.go_est_real.emitido',
        sprint: SPRINT,
        goId,
        vendaId: alvo.vendaId,
        tefTransacaoId: alvo.tefTransacaoId,
        slotId: alvo.slotId
      });
      gravarLedger(ledgerPath, ledger);

      try {
        const destaxaLogger = require('./destaxaLogger');
        destaxaLogger.registrarPersistente('tef28.tef37.go_est_real.emitido', {
          sprint: SPRINT,
          goId,
          vendaId: alvo.vendaId,
          tefTransacaoId: alvo.tefTransacaoId,
          slotId: alvo.slotId,
          dll_chamada_financeira: false,
          est_executado: false,
          crt_chamada: false
        });
      } catch (_) { /* best-effort */ }

      return {
        ok: true,
        codigo: 'TEF37_GO_ISSUED',
        mensagem: 'GO EST real emitido (one-shot). Não executa EST até iniciar com confirmação manual.',
        goId,
        alvo: { ...alvo },
        fraseEsperada,
        dll_chamada_financeira: false,
        est_executado: false,
        crt_chamada: false
      };
    });
  } catch (error) {
    return {
      ok: false,
      codigo: error.codigo || 'TEF37_GO_EMISSAO_FALHOU',
      mensagem: error.message || 'Falha ao emitir GO EST real.'
    };
  }
}

function lerGoEstRealDoLedger() {
  return lerLedger(tef28.obterCaminhoLedger()).goEstReal || null;
}

/**
 * Avalia se o servidor autoriza execução financeira EST (sem confiar no body).
 * ctx.permitirExecucaoEstReal=true só para harness de teste autenticado.
 */
function avaliarGoEstRealTef37({
  slotId = null,
  vendaId = null,
  tefTransacaoId = null,
  nsu = null,
  autorizacao = null,
  valorCentavos = null,
  valor_centavos = null,
  confirmacao_manual_operador = false,
  permitirExecucaoEstRealHarness = false
} = {}) {
  const alvo = montarAlvoParaAvaliacao({
    slotId,
    slot_id: slotId,
    vendaId,
    venda_id: vendaId,
    tefTransacaoId,
    tef_transacao_id: tefTransacaoId,
    nsu,
    autorizacao,
    valorCentavos: valorCentavos != null ? valorCentavos : valor_centavos
  });
  const base = {
    autorizado: false,
    fonte: null,
    go: null,
    alvo: { ...alvo },
    fraseEsperada: fraseGoParaAlvo(alvo),
    motivo: null,
    gate_global_on: transacaoRealHabilitada(),
    dll_chamada_financeira: false,
    est_executado: false,
    crt_chamada: false
  };

  if (transacaoRealHabilitada()) {
    return {
      ...base,
      motivo: 'Gate global DESTAXA_REAL_TRANSACTION_ENABLED=1 — GO TEF-37 recusado (use one-shot com gate OFF).'
    };
  }

  if (confirmacao_manual_operador !== true) {
    return {
      ...base,
      motivo: 'Confirmação manual do operador obrigatória para GO EST real.'
    };
  }

  // Harness de teste: ctx.permitirExecucaoEstReal + ambienteTesteHomologacao (nunca do body).
  if (permitirExecucaoEstRealHarness === true) {
    return {
      ...base,
      autorizado: true,
      fonte: 'harness_ctx',
      motivo: 'GO via ctx.permitirExecucaoEstReal (somente ambienteTesteHomologacao).'
    };
  }

  const elegivel = resolverAlvoEstornavelNaSessao({
    slot_id: slotId,
    venda_id: vendaId,
    tef_transacao_id: tefTransacaoId,
    nsu,
    autorizacao,
    valor_centavos: valorCentavos != null ? valorCentavos : valor_centavos
  });
  if (!elegivel.ok) {
    return {
      ...base,
      motivo: elegivel.mensagem || 'Alvo EST não elegível na sessão TEF-28.'
    };
  }
  const alvoElegivel = elegivel.alvo;

  const go = lerGoEstRealDoLedger();
  if (!go || go.status !== ESTADOS_GO.ISSUED) {
    return {
      ...base,
      alvo: { ...alvoElegivel },
      fraseEsperada: fraseGoParaAlvo(alvoElegivel),
      go,
      motivo: go && go.status === ESTADOS_GO.CONSUMED
        ? 'GO EST real já consumido — sem reuso automático.'
        : 'GO EST real ausente (TEF35: segurança ok, execução financeira aguarda emissão do GO).'
    };
  }
  if (go.fingerprint !== fingerprintAlvo(alvoElegivel)) {
    return {
      ...base,
      alvo: { ...alvoElegivel },
      fraseEsperada: fraseGoParaAlvo(alvoElegivel),
      go,
      motivo: 'GO EST real com fingerprint divergente do alvo solicitado.'
    };
  }

  return {
    ...base,
    autorizado: true,
    fonte: 'ledger_go_issued',
    go,
    alvo: { ...alvoElegivel },
    fraseEsperada: fraseGoParaAlvo(alvoElegivel),
    motivo: 'GO EST real ISSUED no ledger — execução financeira autorizada no servidor.'
  };
}

function consumirGoEstRealTef37({ goId = null } = {}) {
  try {
    return comLockLedgerGo((ledgerPath) => {
      const ledger = lerLedger(ledgerPath);
      const go = ledger.goEstReal;
      if (!go || go.status !== ESTADOS_GO.ISSUED) {
        const estado = go && go.status ? go.status : ESTADOS_GO.AUSENTE;
        return {
          ok: false,
          codigo: 'TEF37_GO_INDISPONIVEL',
          estado,
          motivo: estado === ESTADOS_GO.AUSENTE
            ? 'GO ausente no ledger no momento do consumo (verifique se outra gravação TEF-28 removeu goEstReal).'
            : `GO no ledger está ${estado}, não ISSUED — consumo recusado.`,
          mensagem: estado === ESTADOS_GO.AUSENTE
            ? 'GO ausente no ledger no momento do consumo (verifique se outra gravação TEF-28 removeu goEstReal).'
            : `GO no ledger está ${estado}, não ISSUED — consumo recusado.`,
          go: go || null
        };
      }
      if (goId != null && String(go.goId) !== String(goId)) {
        return { ok: false, codigo: 'TEF37_GO_ID_DIVERGENTE', mensagem: 'goId diverge.', go };
      }
      go.status = ESTADOS_GO.CONSUMED;
      go.consumidoEm = new Date().toISOString();
      if (!Array.isArray(ledger.eventos)) ledger.eventos = [];
      ledger.eventos.push({
        em: go.consumidoEm,
        tipo: 'tef37.go_est_real.consumido',
        sprint: SPRINT,
        goId: go.goId
      });
      ledger.goEstReal = go;
      gravarLedger(ledgerPath, ledger);
      return { ok: true, go: { ...go }, codigo: 'TEF37_GO_CONSUMIDO' };
    });
  } catch (error) {
    return { ok: false, codigo: error.codigo || 'TEF37_GO_CONSUMO_FALHOU', mensagem: error.message };
  }
}

function inspecionarGoEstRealTef37(pedido = {}) {
  const go = lerGoEstRealDoLedger();
  const alvoGo = go && go.alvo ? go.alvo : null;
  const alvoPedido = pedido && (pedido.venda_id != null || pedido.vendaId != null || pedido.slot_id || pedido.slotId)
    ? montarAlvoParaAvaliacao(pedido)
    : null;
  const alvo = alvoGo || alvoPedido || { ...ALVO_EST_TEF37 };
  return {
    sprint: SPRINT,
    estado: go?.status || ESTADOS_GO.AUSENTE,
    go: go || null,
    alvo: { ...alvo },
    fraseEsperada: fraseGoParaAlvo(alvo),
    gate_global_on: transacaoRealHabilitada(),
    dll_chamada_financeira: false,
    est_executado: false,
    crt_chamada: false
  };
}

/**
 * Restaura GO CONSUMED → ISSUED após falha pré-TX (sem DLL/EST/CRT).
 */
function restaurarGoEstRealPreTxTef37({ goId = null, motivo = 'falha_pre_tx_start' } = {}) {
  try {
    return comLockLedgerGo((ledgerPath) => {
      const ledger = lerLedger(ledgerPath);
      const go = ledger.goEstReal;
      if (!go || go.status !== ESTADOS_GO.CONSUMED) {
        return {
          ok: false,
          codigo: 'TEF37_GO_NAO_CONSUMIDO',
          estado: go?.status || ESTADOS_GO.AUSENTE,
          mensagem: 'GO não está CONSUMED — nada a restaurar pré-TX.',
          go: go || null
        };
      }
      if (goId != null && String(go.goId) !== String(goId)) {
        return {
          ok: false,
          codigo: 'TEF37_GO_ID_DIVERGENTE',
          estado: go.status,
          mensagem: 'goId diverge.',
          go
        };
      }
      if (go.est_executado === true || go.dll_chamada_financeira === true || go.crt_chamada === true) {
        return {
          ok: false,
          codigo: 'TEF37_GO_COM_EVIDENCIA_TX',
          estado: go.status,
          mensagem: 'GO indica evidência de TX — rollback pré-TX bloqueado.',
          go
        };
      }
      go.status = ESTADOS_GO.ISSUED;
      go.consumidoEm = null;
      go.restauradoPreTxEm = new Date().toISOString();
      go.restauradoPreTxMotivo = String(motivo || '').slice(0, 240);
      if (!Array.isArray(ledger.eventos)) ledger.eventos = [];
      ledger.eventos.push({
        em: go.restauradoPreTxEm,
        tipo: 'tef37.go_est_real.restaurado_pre_tx',
        sprint: SPRINT,
        goId: go.goId,
        motivo: go.restauradoPreTxMotivo
      });
      ledger.goEstReal = go;
      gravarLedger(ledgerPath, ledger);
      return {
        ok: true,
        codigo: 'TEF37_GO_RESTAURADO_PRE_TX',
        estado: ESTADOS_GO.ISSUED,
        go: { ...go },
        dll_chamada_financeira: false,
        est_executado: false,
        crt_chamada: false
      };
    });
  } catch (error) {
    return {
      ok: false,
      codigo: error.codigo || 'TEF37_GO_RESTAURACAO_FALHOU',
      mensagem: error.message
    };
  }
}

module.exports = {
  SPRINT,
  FRASE_GO_EST_REAL,
  ALVO_EST_TEF37,
  ESTADOS_GO,
  fingerprintAlvo,
  alvoCompativel,
  fraseGoParaAlvo,
  resolverAlvoEstornavelNaSessao,
  emitirGoEstRealTef37,
  avaliarGoEstRealTef37,
  consumirGoEstRealTef37,
  restaurarGoEstRealPreTxTef37,
  inspecionarGoEstRealTef37,
  lerGoEstRealDoLedger
};
