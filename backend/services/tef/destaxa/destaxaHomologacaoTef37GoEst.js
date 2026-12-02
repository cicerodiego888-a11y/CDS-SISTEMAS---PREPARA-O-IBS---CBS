'use strict';

/**
 * TEF-37 — GO explícito one-shot para EST real da homologação TEF-28.
 *
 * - NÃO lê permitirExecucaoEstReal / driver / modo do payload do cliente.
 * - NÃO liga DESTAXA_REAL_TRANSACTION_ENABLED nem estorno comercial.
 * - NÃO executa EST/CRT/DLL por si só.
 * - GO tipado: slot TEF27-DEBITO / venda 87 / TEF 15 / R$1,00 / NSU 2906 / auth 211139.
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
  const ledgerPath = tef28.obterCaminhoLedger();
  const lockPath = `${ledgerPath}.lock`;
  let fd = null;
  fs.mkdirSync(path.dirname(ledgerPath), { recursive: true });
  for (let i = 0; i < 40; i += 1) {
    try {
      fd = fs.openSync(lockPath, 'wx');
      fs.writeSync(fd, `${process.pid}:${new Date().toISOString()}`);
      break;
    } catch (error) {
      if (error && (error.code === 'EEXIST' || error.code === 'EPERM')) {
        sleepSync(25);
        continue;
      }
      throw error;
    }
  }
  if (fd == null) {
    const erro = new Error('Não foi possível obter lock do ledger TEF-28 (GO TEF-37)');
    erro.codigo = 'TEF37_LEDGER_LOCK';
    throw erro;
  }
  try {
    return fn(ledgerPath);
  } finally {
    try { fs.closeSync(fd); } catch (_) { /* ok */ }
    try { fs.unlinkSync(lockPath); } catch (_) { /* ok */ }
  }
}

function lerLedger(ledgerPath) {
  if (!fs.existsSync(ledgerPath)) return { versao: 1, sessao: null, eventos: [], goEstReal: null };
  return JSON.parse(fs.readFileSync(ledgerPath, 'utf8') || '{}');
}

function gravarLedger(ledgerPath, ledger) {
  ledger.atualizadoEm = new Date().toISOString();
  const tmp = `${ledgerPath}.${process.pid}.${Date.now()}.tmp`;
  fs.mkdirSync(path.dirname(ledgerPath), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(ledger, null, 2), 'utf8');
  fs.renameSync(tmp, ledgerPath);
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
  const frase = String(pedido.confirmacao_go || pedido.frase || '').trim();
  if (frase !== FRASE_GO_EST_REAL) {
    return {
      ok: false,
      codigo: 'TEF37_FRASE_GO_OBRIGATORIA',
      mensagem: `Informe a frase exata: ${FRASE_GO_EST_REAL}`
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
  if (!alvoCompativel({
    slotId: pedido.slot_id || pedido.slotId,
    vendaId: pedido.venda_id != null ? pedido.venda_id : pedido.vendaId,
    tefTransacaoId: pedido.tef_transacao_id != null ? pedido.tef_transacao_id : pedido.tefTransacaoId,
    nsu: pedido.nsu,
    autorizacao: pedido.autorizacao,
    valorCentavos: pedido.valor_centavos != null ? pedido.valor_centavos : ALVO_EST_TEF37.valorCentavos
  })) {
    return {
      ok: false,
      codigo: 'TEF37_ALVO_DIVERGENTE',
      mensagem: 'GO TEF-37 só para TEF27-DEBITO / venda 87 / TEF 15 / NSU 2906 / auth 211139 / R$1,00.'
    };
  }

  const snap = tef28.inspecionarSessaoTef28();
  const sessao = snap?.sessao || null;
  if (!sessao || sessao.status !== tef28.ESTADOS_SESSAO.ATIVA) {
    return { ok: false, codigo: 'TEF28_SESSAO_INATIVA', mensagem: 'Sessão TEF-28 inativa.' };
  }
  const slot = sessao.slots?.[ALVO_EST_TEF37.slotId];
  if (!slot || slot.estado !== tef28.ESTADOS_SLOT.PRONTO_REVERSAO) {
    return {
      ok: false,
      codigo: 'TEF37_SLOT_NAO_PRONTO',
      mensagem: 'Slot TEF27-DEBITO deve estar PRONTO_REVERSAO.'
    };
  }
  if (Number(slot.vendaId) !== ALVO_EST_TEF37.vendaId
    || Number(slot.tefTransacaoId) !== ALVO_EST_TEF37.tefTransacaoId) {
    return {
      ok: false,
      codigo: 'TEF37_VINCULO_DIVERGENTE',
      mensagem: 'Slot não está vinculado a venda 87 / TEF 15.'
    };
  }
  const faseEst = slot.fases?.EST;
  if (!faseEst || faseEst.status !== tef28.ESTADOS_PERMIT.ISSUED) {
    return {
      ok: false,
      codigo: 'TEF37_PERMIT_EST_INDISPONIVEL',
      mensagem: 'Permit EST deve estar ISSUED para emitir GO.'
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
        fingerprint: fingerprintAlvo(),
        alvo: { ...ALVO_EST_TEF37 },
        emitidoEm: new Date().toISOString(),
        emitidoPor: pedido.operador || null,
        consumidoEm: null,
        fraseConfirmacao: FRASE_GO_EST_REAL,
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
        vendaId: ALVO_EST_TEF37.vendaId,
        tefTransacaoId: ALVO_EST_TEF37.tefTransacaoId
      });
      gravarLedger(ledgerPath, ledger);

      try {
        const destaxaLogger = require('./destaxaLogger');
        destaxaLogger.registrarPersistente('tef28.tef37.go_est_real.emitido', {
          sprint: SPRINT,
          goId,
          vendaId: ALVO_EST_TEF37.vendaId,
          tefTransacaoId: ALVO_EST_TEF37.tefTransacaoId,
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
        alvo: { ...ALVO_EST_TEF37 },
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
  try {
    return lerLedger(tef28.obterCaminhoLedger()).goEstReal || null;
  } catch (_) {
    return null;
  }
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
  confirmacao_manual_operador = false,
  permitirExecucaoEstRealHarness = false
} = {}) {
  const base = {
    autorizado: false,
    fonte: null,
    go: null,
    alvo: { ...ALVO_EST_TEF37 },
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

  if (!alvoCompativel({ slotId, vendaId, tefTransacaoId, nsu, autorizacao })) {
    return {
      ...base,
      motivo: 'Alvo diverge do fingerprint TEF-37 (venda87/TEF15/NSU2906).'
    };
  }

  const go = lerGoEstRealDoLedger();
  if (!go || go.status !== ESTADOS_GO.ISSUED) {
    return {
      ...base,
      go,
      motivo: go && go.status === ESTADOS_GO.CONSUMED
        ? 'GO EST real já consumido — sem reuso automático.'
        : 'GO EST real ausente (TEF35: segurança ok, execução financeira aguarda emissão do GO).'
    };
  }
  if (go.fingerprint !== fingerprintAlvo()) {
    return {
      ...base,
      go,
      motivo: 'GO EST real com fingerprint divergente do alvo TEF-37.'
    };
  }

  return {
    ...base,
    autorizado: true,
    fonte: 'ledger_go_issued',
    go,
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

function inspecionarGoEstRealTef37() {
  const go = lerGoEstRealDoLedger();
  return {
    sprint: SPRINT,
    estado: go?.status || ESTADOS_GO.AUSENTE,
    go: go || null,
    alvo: { ...ALVO_EST_TEF37 },
    fraseEsperada: FRASE_GO_EST_REAL,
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
  emitirGoEstRealTef37,
  avaliarGoEstRealTef37,
  consumirGoEstRealTef37,
  restaurarGoEstRealPreTxTef37,
  inspecionarGoEstRealTef37,
  lerGoEstRealDoLedger
};
