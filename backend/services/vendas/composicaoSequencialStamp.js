'use strict';

/**
 * SEQ-02-S2-COR-03 — Stamp server-side de composição sequencial multi-TEF.
 * Sem migration: metadados em vendas.idempotency_response_json.
 * Não confiar só em booleano genérico do client — exige contrato de entrada.
 */

const CONTRATO_RECEBIMENTO_SEQUENCIAL = 'SEQ_02_PAGAMENTO_SEQUENCIAL_PDV';
const CODIGO_BLOQUEIO_FINALIZACAO = 'SEQ_AGUARDA_CONFIRMACAO_MULTI_TEF';

function parseJsonResposta(raw) {
  if (!raw) return null;
  if (typeof raw === 'object' && !Array.isArray(raw)) return { ...raw };
  try {
    const obj = JSON.parse(String(raw));
    return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : null;
  } catch (_) {
    return null;
  }
}

/**
 * Contrato de entrada explícito (não basta composicao_sequencial: true sozinho).
 */
function ehContratoPersistenciaSequencial(body = {}) {
  const contrato = String(
    body.contrato_recebimento
    || body.contratoRecebimento
    || body.modo_contrato_recebimento
    || ''
  ).trim().toUpperCase();
  if (contrato !== CONTRATO_RECEBIMENTO_SEQUENCIAL) return false;
  // Reforço: exige flag de aguardar TEF no mesmo payload.
  const aguardar = body.aguardar_autorizacao_tef === true
    || body.aguardar_autorizacao_tef === 1
    || String(body.aguardar_autorizacao_tef || '').toLowerCase() === 'true';
  return aguardar === true;
}

function lerStampComposicaoSequencial(rawOuObj) {
  const obj = typeof rawOuObj === 'object' && rawOuObj && !Array.isArray(rawOuObj)
    ? rawOuObj
    : parseJsonResposta(rawOuObj);
  if (!obj) {
    return {
      composicao_sequencial: false,
      protecao_ativa: false,
      protecao_encerrada: false,
      contrato_recebimento: null
    };
  }
  const stamped = obj.composicao_sequencial === true;
  const encerrada = obj.protecao_encerrada === true;
  return {
    composicao_sequencial: stamped,
    protecao_ativa: stamped && !encerrada,
    protecao_encerrada: encerrada,
    protecao_encerrada_motivo: obj.protecao_encerrada_motivo || null,
    protecao_encerrada_em: obj.protecao_encerrada_em || null,
    contrato_recebimento: obj.contrato_recebimento || null,
    stamp_em: obj.composicao_sequencial_stamp_em || null
  };
}

function aplicarStampComposicaoSequencial(resposta = {}, opcoes = {}) {
  const base = resposta && typeof resposta === 'object' ? { ...resposta } : {};
  const agora = opcoes.agora || new Date().toISOString();
  base.composicao_sequencial = true;
  base.contrato_recebimento = CONTRATO_RECEBIMENTO_SEQUENCIAL;
  if (!base.composicao_sequencial_stamp_em) {
    base.composicao_sequencial_stamp_em = agora;
  }
  // Nunca reabrir proteção se já encerrada (cancelamento).
  if (base.protecao_encerrada === true) {
    return base;
  }
  delete base.protecao_encerrada;
  delete base.protecao_encerrada_motivo;
  delete base.protecao_encerrada_em;
  return base;
}

/**
 * Preserva stamp (e encerramento) ao reescrever idempotency_response_json.
 * Impede remoção acidental por atualização genérica.
 */
function mesclarPreservandoStamp(novoObj, jsonAnteriorRaw) {
  const novo = novoObj && typeof novoObj === 'object' ? { ...novoObj } : {};
  const ant = lerStampComposicaoSequencial(jsonAnteriorRaw);
  if (!ant.composicao_sequencial) {
    // Não inventar stamp a partir de booleano solto no "novo".
    if (novo.composicao_sequencial === true && !ehContratoPersistenciaSequencial(novo)) {
      delete novo.composicao_sequencial;
      delete novo.contrato_recebimento;
      delete novo.composicao_sequencial_stamp_em;
    }
    return novo;
  }
  novo.composicao_sequencial = true;
  novo.contrato_recebimento = ant.contrato_recebimento || CONTRATO_RECEBIMENTO_SEQUENCIAL;
  novo.composicao_sequencial_stamp_em = ant.stamp_em || novo.composicao_sequencial_stamp_em || null;
  if (ant.protecao_encerrada) {
    novo.protecao_encerrada = true;
    novo.protecao_encerrada_motivo = ant.protecao_encerrada_motivo;
    novo.protecao_encerrada_em = ant.protecao_encerrada_em;
  }
  return novo;
}

function encerrarProtecaoComposicaoSequencial(jsonAnteriorRaw, motivo) {
  const base = parseJsonResposta(jsonAnteriorRaw) || {};
  if (base.composicao_sequencial !== true) {
    return { ...base };
  }
  return {
    ...base,
    composicao_sequencial: true,
    contrato_recebimento: base.contrato_recebimento || CONTRATO_RECEBIMENTO_SEQUENCIAL,
    protecao_encerrada: true,
    protecao_encerrada_motivo: String(motivo || 'cancelamento_aguardando_tef'),
    protecao_encerrada_em: new Date().toISOString()
  };
}

function deveBloquearFinalizacaoUnitaria(jsonAnteriorRaw) {
  const stamp = lerStampComposicaoSequencial(jsonAnteriorRaw);
  if (!stamp.protecao_ativa) {
    return { bloqueado: false, stamp };
  }
  return {
    bloqueado: true,
    stamp,
    codigo: CODIGO_BLOQUEIO_FINALIZACAO,
    mensagem: 'Composição sequencial multi-TEF aguarda confirmação dedicada (S3). Finalização unitária bloqueada.'
  };
}

/**
 * Consistência informativa — NÃO define identidade sequencial.
 */
function resumirConsistenciaTef(aprovados = [], valorFiscal = 0) {
  const lista = Array.isArray(aprovados) ? aprovados : [];
  const quantidade = lista.length;
  const somaCentavos = lista.reduce((acc, t) => {
    const c = Math.round(Number(t && t.valor != null ? t.valor : 0) * 100);
    return acc + (Number.isFinite(c) ? c : 0);
  }, 0);
  const soma = somaCentavos / 100;
  const fiscalCentavos = Math.round(Number(valorFiscal || 0) * 100);
  return {
    quantidade_aprovados: quantidade,
    soma_aprovados: soma,
    soma_coincide_valor_fiscal: fiscalCentavos > 0 && somaCentavos === fiscalCentavos,
    eh_multi_tef_aprovado: quantidade >= 2
  };
}

module.exports = {
  CONTRATO_RECEBIMENTO_SEQUENCIAL,
  CODIGO_BLOQUEIO_FINALIZACAO,
  parseJsonResposta,
  ehContratoPersistenciaSequencial,
  lerStampComposicaoSequencial,
  aplicarStampComposicaoSequencial,
  mesclarPreservandoStamp,
  encerrarProtecaoComposicaoSequencial,
  deveBloquearFinalizacaoUnitaria,
  resumirConsistenciaTef
};
