'use strict';

/**
 * DESTAXA-CPF-09 — Intent / identidade não financeira para coleta CPF no Native Host.
 * Não é tef_transacoes. Não autoriza CRT/PIX. Permit one-shot via bootstrap tipado por
 * prefixo de identidade `cpf-coleta:`.
 */

const crypto = require('crypto');

const INTENT_PURPOSE_CPF_COLETA = 'CPF_COLETA_ADMINISTRATIVA';
const PREFIXO_IDENTIDADE_CPF_COLETA = 'cpf-coleta:';
const OPERACOES_TX_CPF = Object.freeze(['TX_START', 'TX_CONTINUE', 'TX_FINALIZE']);
/** TTL do permit one-shot de coleta após issuedAt do bootstrap (ms). */
const CPF_COLETA_PERMIT_TTL_MS = 120000;

function mintIdentidadeCpfColeta() {
  return `${PREFIXO_IDENTIDADE_CPF_COLETA}${crypto.randomBytes(16).toString('hex')}`;
}

function ehIdentidadeCpfColeta(transactionId) {
  const id = String(transactionId || '');
  return id.startsWith(PREFIXO_IDENTIDADE_CPF_COLETA) && id.length > PREFIXO_IDENTIDADE_CPF_COLETA.length;
}

function intentCpfColetaValido(intent, transactionId) {
  if (!intent || intent.purpose !== INTENT_PURPOSE_CPF_COLETA) return false;
  if (!ehIdentidadeCpfColeta(transactionId)) return false;
  if (String(intent.transactionId || '') !== String(transactionId || '')) return false;
  if (!Array.isArray(intent.allowedOperations)) return false;
  return OPERACOES_TX_CPF.every((op) => intent.allowedOperations.includes(op));
}

function permitCpfExpirado({ issuedAt, now = Date.now(), ttlMs = CPF_COLETA_PERMIT_TTL_MS } = {}) {
  if (!Number.isFinite(issuedAt)) return true;
  return Number(now) - Number(issuedAt) > Number(ttlMs);
}

/**
 * Avalia se o bootstrap emitiria permit one-shot para coleta CPF (sem Host/DLL).
 * Pendências financeiras bloqueiam — não as remove.
 */
function avaliarAutorizacaoCpfColeta({
  intent = null,
  emExecucao = false,
  transactionId = null,
  operation = 'TX_START',
  pendenciasFinanceiras = []
} = {}) {
  const id = transactionId == null ? null : String(transactionId);
  const op = String(operation || '').trim().toUpperCase() || 'TX_START';
  const pendencias = (pendenciasFinanceiras || [])
    .map((p) => (p && p.id != null ? String(p.id) : String(p)))
    .filter(Boolean);
  const base = {
    autorizavel: false,
    intentValido: false,
    emExecucao: emExecucao === true,
    transactionId: id,
    operation: op,
    purpose: INTENT_PURPOSE_CPF_COLETA,
    financeiro: false,
    pendenciasFinanceiras: pendencias,
    motivo: null
  };

  if (!id || !ehIdentidadeCpfColeta(id)) {
    return { ...base, motivo: 'Identidade de coleta CPF ausente ou inválida.' };
  }
  if (!OPERACOES_TX_CPF.includes(op)) {
    return { ...base, motivo: `Operação ${op} fora do envelope CPF.` };
  }
  if (!emExecucao) {
    return { ...base, motivo: 'Envelope CPF não registrado em _emExecucao.' };
  }
  const intentOk = intentCpfColetaValido(intent, id);
  base.intentValido = intentOk;
  if (!intentOk) {
    return {
      ...base,
      motivo: 'nativeHostIntent CPF_COLETA_ADMINISTRATIVA ausente ou incompleto.'
    };
  }
  if (!intent.allowedOperations.includes(op)) {
    return { ...base, intentValido: true, motivo: `Intent CPF não inclui ${op}.` };
  }
  if (pendencias.length > 0) {
    return {
      ...base,
      intentValido: true,
      motivo: 'Host com identidades financeiras inconclusivas — TX_START/coleta CPF bloqueados.'
    };
  }

  return {
    ...base,
    autorizavel: true,
    intentValido: true,
    motivo: 'Envelope CPF autorizaria permit one-shot (coleta administrativa; sem tef_transacoes).'
  };
}

/**
 * Isolamento: permit/identidade CPF não autoriza opcode financeiro e vice-versa.
 */
function operacaoCompativelComIdentidadeCpf({ transactionId, operacaoDestaxa, purpose } = {}) {
  const op = String(operacaoDestaxa || '').trim().toUpperCase();
  const cpfId = ehIdentidadeCpfColeta(transactionId);
  const purposeCpf = purpose === INTENT_PURPOSE_CPF_COLETA
    || purpose == null && cpfId;

  if (cpfId || purpose === INTENT_PURPOSE_CPF_COLETA) {
    if (op && op !== 'CPF') {
      return {
        ok: false,
        codigo: 'HOST_SECURITY_OPERATION_BLOCKED',
        mensagem: 'Permit/identidade CPF não autoriza operação financeira.'
      };
    }
    return { ok: true };
  }

  if (op === 'CPF') {
    return {
      ok: false,
      codigo: 'HOST_SECURITY_OPERATION_BLOCKED',
      mensagem: 'Permit financeiro não autoriza coleta CPF.'
    };
  }

  if (purposeCpf && !cpfId) {
    return {
      ok: false,
      codigo: 'HOST_SECURITY_OPERATION_BLOCKED',
      mensagem: 'Purpose CPF sem identidade de coleta válida.'
    };
  }

  return { ok: true };
}

/**
 * DESTAXA-CPF-11 — capability tipada de armamento do driver para coleta.
 * Não é autoridade financeira; não substitui permit Host nem intent Main.
 */
function mintCapabilityIdCpfColeta() {
  return `cpf-cap:${crypto.randomBytes(16).toString('hex')}`;
}

function montarCapabilityCpfColeta({ transactionId, capabilityId } = {}) {
  const id = transactionId == null ? '' : String(transactionId);
  if (!ehIdentidadeCpfColeta(id)) return null;
  return Object.freeze({
    transactionId: id,
    capabilityId: capabilityId && String(capabilityId).trim()
      ? String(capabilityId).trim()
      : mintCapabilityIdCpfColeta(),
    purpose: INTENT_PURPOSE_CPF_COLETA,
    opcodePermitido: 'CPF',
    armedAt: Date.now()
  });
}

/**
 * Valida se a capability instalada no orquestrador autoriza uso nativo para a operação.
 * Exige conjuntamente identidade cpf-coleta:*, purpose, opcode CPF e match de transactionId.
 */
function capabilityCpfColetaAutoriza({ capability, transactionId, operacao } = {}) {
  const base = { ok: false, motivo: null };
  if (!capability || typeof capability !== 'object') {
    return { ...base, motivo: 'Capability CPF ausente.' };
  }
  const id = transactionId == null ? '' : String(transactionId);
  const op = String(operacao || '').trim().toUpperCase();
  if (!ehIdentidadeCpfColeta(id)) {
    return { ...base, motivo: 'Identidade de coleta CPF inválida.' };
  }
  if (String(capability.transactionId || '') !== id) {
    return { ...base, motivo: 'Capability CPF de outra identidade.' };
  }
  if (capability.purpose !== INTENT_PURPOSE_CPF_COLETA) {
    return { ...base, motivo: 'Purpose da capability não é coleta CPF.' };
  }
  if (String(capability.opcodePermitido || '').toUpperCase() !== 'CPF') {
    return { ...base, motivo: 'Capability CPF sem opcode CPF.' };
  }
  if (op !== 'CPF') {
    return { ...base, motivo: `Capability CPF não autoriza opcode ${op || '(vazio)'}.` };
  }
  if (!capability.capabilityId) {
    return { ...base, motivo: 'Capability CPF sem capabilityId.' };
  }
  return { ok: true, motivo: null };
}

module.exports = {
  INTENT_PURPOSE_CPF_COLETA,
  PREFIXO_IDENTIDADE_CPF_COLETA,
  OPERACOES_TX_CPF,
  CPF_COLETA_PERMIT_TTL_MS,
  mintIdentidadeCpfColeta,
  ehIdentidadeCpfColeta,
  intentCpfColetaValido,
  permitCpfExpirado,
  avaliarAutorizacaoCpfColeta,
  operacaoCompativelComIdentidadeCpf,
  mintCapabilityIdCpfColeta,
  montarCapabilityCpfColeta,
  capabilityCpfColetaAutoriza
};
