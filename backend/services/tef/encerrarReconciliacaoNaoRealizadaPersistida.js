'use strict';

const crypto = require('crypto');
const { FINANCIAL_STATES } = require('./tefFinancialSafetyPolicy');
const { assinarAutorizacaoReconciliacao } = require('./tefReconciliationEvidence');
const { OPERACOES_HOST } = require('./destaxa/destaxaNativeHostProtocolo');

const USUARIO = 'cds-reconciliacao-persistida';
const OBSERVACAO = 'Encerramento da reconciliação da tentativa já persistida como não realizada, sem NSU e sem autorização.';

function texto(valor) {
  return String(valor == null ? '' : valor).trim();
}

function semCaptura(linha) {
  return !texto(linha && linha.nsu) && !texto(linha && linha.autorizacao);
}

function estadoPermite(linha) {
  const status = texto(linha && linha.status).toLowerCase();
  const financeiro = texto(linha && (linha.financialState || linha.estado_financeiro)).toUpperCase();
  const msg = texto(linha && linha.mensagem_resposta);
  if (!semCaptura(linha)) return false;
  // Timeout QR documentado (Teste 16): mesmo se a linha ainda estiver pendente,
  // não há NSU — libera a trava do host para nova cobrança.
  if (/tempo esgotado na leitura do qr/i.test(msg)) {
    if (financeiro === 'UNKNOWN' || financeiro === 'PENDING') {
      // mensagem de timeout prevalece sobre UNKNOWN residual do CONTINUE
    }
    return true;
  }
  // nativeSeq defasado / HOST_BUSY após QR na pinpad: sem NSU — libera trava.
  if (/host ocupado em tx_continue/i.test(msg)) {
    return true;
  }
  // CONTINUE tardio após cancel QR: sem NSU — libera exclusividade/trava.
  if (/timeout\/inconclusivo em tx_continue/i.test(msg)) {
    return true;
  }
  // F1/TIMEOUT em TX_START sem captura (ex.: PinPad ausente): sem NSU — libera trava.
  if (/timeout\/inconclusivo em tx_start/i.test(msg)) {
    return true;
  }
  if (status !== 'nao_realizada' && status !== 'não_realizada') return false;
  // UNKNOWN/PENDING = desfecho ainda inconclusivo. TIMEOUT/INEXISTENT ok.
  if (financeiro === 'UNKNOWN' || financeiro === 'PENDING') return false;
  return true;
}

function mesmaIdentidade(a, b) {
  if (!a || !b) return false;
  return texto(a.id) === texto(b.id)
    && texto(a.status).toLowerCase() === texto(b.status).toLowerCase()
    && texto(a.nsu) === texto(b.nsu)
    && texto(a.autorizacao) === texto(b.autorizacao)
    && texto(a.venda_id) === texto(b.venda_id)
    && texto(a.empresa_id) === texto(b.empresa_id)
    && texto(a.idempotency_key) === texto(b.idempotency_key);
}

function correspondeContexto(linha, contexto, sessaoHost) {
  const vendaLinha = texto(linha.venda_id);
  const vendaContexto = texto(contexto.vendaId);
  // Sem venda na linha: não libera. Sem venda no contexto: usa a da linha
  // (pré-TX_START / outra venda — a trava é da transactionId latched).
  if (!vendaLinha) return false;
  if (vendaContexto && vendaLinha !== vendaContexto) return false;
  const empresaLinha = texto(linha.empresa_id);
  const empresaContexto = texto(contexto.empresaId);
  // Só diverge quando os dois lados têm empresa e são diferentes.
  if (empresaLinha && empresaContexto && empresaLinha !== empresaContexto) return false;
  const sessaoHostTxt = texto(sessaoHost);
  const sessaoCtx = texto(contexto.hostSessionId);
  // Se o host expõe sessão, ela manda; contexto vazio herda a do host.
  if (sessaoHostTxt && sessaoCtx && sessaoCtx !== sessaoHostTxt) return false;
  if (sessaoHostTxt && !sessaoCtx) {
    /* ok — claims usam sessaoHost */
  }
  if (!sessaoHostTxt && sessaoCtx) return false;
  const alvo = texto(contexto.transacaoId);
  if (alvo && alvo !== texto(linha.id)) return false;
  return true;
}

function claimsCommit(linha, hostSessionId) {
  const idempotency = texto(linha.idempotency_key)
    || `reconcile-nao-realizada-${texto(linha.id)}`;
  const operationId = texto(linha.codigo_transacao || linha.operation_id)
    || `op-reconcile-${texto(linha.id)}`;
  if (!texto(linha.id) || !texto(hostSessionId)) return null;
  const fingerprint = texto(linha.fingerprint)
    || crypto.createHash('sha256').update(idempotency).digest('hex');
  return {
    version: 1,
    authorizationId: crypto.randomBytes(16).toString('hex'),
    hostSessionId: texto(hostSessionId),
    transactionId: texto(linha.id),
    operation_id: operationId,
    idempotency_key: idempotency,
    fingerprint,
    financialState: FINANCIAL_STATES.INEXISTENT,
    recordStatus: 'nao_realizada',
    resultStatus: 'nao_realizada',
    usuario: USUARIO,
    observacao: OBSERVACAO,
    phase: 'commit',
    issuedAt: Date.now()
  };
}

function contextoHostBloqueiaNova(ctx) {
  if (!ctx) return false;
  const fin = texto(ctx.financialState
    || (ctx.dadosUltimaResposta && ctx.dadosUltimaResposta.financialState)).toUpperCase();
  if (fin === 'UNKNOWN' || fin === 'PENDING') return true;
  const estado = texto(ctx.estado).toUpperCase();
  return [
    'STARTING', 'WAITING_ACTION', 'DISPLAY', 'COLLECT', 'OPTION',
    'FINALIZING', 'TIMEOUT', 'UNKNOWN', 'PENDING', 'UNCONFIRMED', 'BLOCKED'
  ].includes(estado);
}

/**
 * Encerra somente a reconciliação em memória cuja transação já está
 * persistida como não realizada, sem NSU e sem autorização.
 * Propaga o commit ao NativeHost (contexto UNKNOWN) e libera o latch local.
 */
async function encerrarReconciliacaoNaoRealizadaPersistida(opcoes = {}) {
  const cliente = opcoes.cliente;
  const contexto = opcoes.contexto || {};
  const estado = cliente && typeof cliente.getEstado === 'function' ? cliente.getEstado() : null;
  const pendente = estado && estado.reconciliacaoPendente;
  if (!pendente || !texto(pendente.transactionId)) {
    return { encerrada: false, motivo: 'SEM_TRAVA', transacaoId: null };
  }
  const transacaoId = texto(pendente.transactionId);
  const leitor = opcoes.leitor;
  if (typeof leitor !== 'function') {
    return { encerrada: false, motivo: 'LEITURA_INDISPONIVEL', transacaoId };
  }

  let primeira;
  let segunda;
  try {
    primeira = await leitor(transacaoId);
    segunda = await leitor(transacaoId);
  } catch (_) {
    return { encerrada: false, motivo: 'LEITURA_FALHOU', transacaoId };
  }
  if (!primeira || !segunda || !mesmaIdentidade(primeira, segunda)) {
    return { encerrada: false, motivo: 'PERSISTENCIA_NAO_CONFIRMADA', transacaoId };
  }
  if (!estadoPermite(segunda)) {
    return { encerrada: false, motivo: 'RESULTADO_NAO_COMPROVADO', transacaoId };
  }
  if (texto(segunda.id) !== transacaoId) {
    return { encerrada: false, motivo: 'TRANSACAO_DIVERGENTE', transacaoId };
  }
  if (!correspondeContexto(segunda, contexto, estado.hostSessionId)) {
    return { encerrada: false, motivo: 'CONTEXTO_DIVERGENTE', transacaoId };
  }
  if (typeof cliente.confirmarReconciliacaoPersistida !== 'function') {
    return { encerrada: false, motivo: 'MECANISMO_AUSENTE', transacaoId };
  }

  const claims = claimsCommit(segunda, estado.hostSessionId);
  if (!claims) {
    return { encerrada: false, motivo: 'IDENTIDADE_INCOMPLETA', transacaoId };
  }
  let autorizacao;
  try {
    autorizacao = assinarAutorizacaoReconciliacao(claims);
  } catch (_) {
    return { encerrada: false, motivo: 'ASSINATURA_RECUSADA', transacaoId };
  }

  // Host primeiro: limpa UNKNOWN residual. Sem processo, segue no latch local.
  if (typeof cliente.propagarReconciliacaoCommitHost === 'function') {
    const host = await cliente.propagarReconciliacaoCommitHost(autorizacao);
    if (host && host.sucesso !== true && host.hostAusente !== true) {
      return {
        encerrada: false,
        motivo: 'HOST_COMMIT_RECUSADO',
        transacaoId,
        codigoHost: host.codigo || null
      };
    }
  }

  const confirmado = cliente.confirmarReconciliacaoPersistida(autorizacao);
  if (!confirmado || confirmado.sucesso !== true || texto(confirmado.transactionId) !== transacaoId) {
    return { encerrada: false, motivo: 'COMMIT_RECUSADO', transacaoId };
  }
  return {
    encerrada: true,
    motivo: null,
    transacaoId,
    financialState: confirmado.financialState || FINANCIAL_STATES.INEXISTENT
  };
}

/**
 * Quando o latch local já foi limpo, mas o NativeHost ainda mantém contexto
 * UNKNOWN/WAITING do QR expirado — limpa via RECONCILE commit + evidência no DB.
 */
async function limparContextoHostResiduoNaoRealizada(opcoes = {}) {
  const cliente = opcoes.cliente;
  const leitor = opcoes.leitor;
  if (!cliente || typeof cliente.getEstado !== 'function') {
    return { limpo: false, motivo: 'CLIENTE_AUSENTE' };
  }
  const estado = cliente.getEstado();
  if (estado && estado.reconciliacaoPendente && texto(estado.reconciliacaoPendente.transactionId)) {
    return { limpo: false, motivo: 'TRAVA_LOCAL_ATIVA' };
  }
  if (typeof cliente.enviar !== 'function'
    || typeof cliente.propagarReconciliacaoCommitHost !== 'function') {
    return { limpo: false, motivo: 'MECANISMO_AUSENTE' };
  }
  if (!texto(estado.hostSessionId)) {
    return { limpo: false, motivo: 'SESSAO_AUSENTE' };
  }
  if (typeof leitor !== 'function') {
    return { limpo: false, motivo: 'LEITURA_INDISPONIVEL' };
  }

  let statusResp;
  try {
    statusResp = await cliente.enviar(OPERACOES_HOST.STATUS, {});
  } catch (_) {
    return { limpo: false, motivo: 'STATUS_FALHOU' };
  }
  if (statusResp && statusResp.error) {
    return { limpo: false, motivo: 'STATUS_ERRO', codigo: statusResp.error.code };
  }
  const ctx = statusResp && statusResp.output && statusResp.output.contexto;
  if (!contextoHostBloqueiaNova(ctx)) {
    return { limpo: true, motivo: ctx ? 'CONTEXTO_OK' : 'SEM_CONTEXTO', transacaoId: null };
  }
  const transacaoId = texto(ctx.transactionId);
  if (!transacaoId) {
    return { limpo: false, motivo: 'CONTEXTO_SEM_ID' };
  }

  let primeira;
  let segunda;
  try {
    primeira = await leitor(transacaoId);
    segunda = await leitor(transacaoId);
  } catch (_) {
    return { limpo: false, motivo: 'LEITURA_FALHOU', transacaoId };
  }
  if (!primeira || !segunda || !mesmaIdentidade(primeira, segunda)) {
    return { limpo: false, motivo: 'PERSISTENCIA_NAO_CONFIRMADA', transacaoId };
  }
  if (!estadoPermite(segunda) || texto(segunda.id) !== transacaoId) {
    return { limpo: false, motivo: 'RESULTADO_NAO_COMPROVADO', transacaoId };
  }

  const claims = claimsCommit(segunda, estado.hostSessionId);
  if (!claims) {
    return { limpo: false, motivo: 'IDENTIDADE_INCOMPLETA', transacaoId };
  }
  let autorizacao;
  try {
    autorizacao = assinarAutorizacaoReconciliacao(claims);
  } catch (_) {
    return { limpo: false, motivo: 'ASSINATURA_RECUSADA', transacaoId };
  }

  const host = await cliente.propagarReconciliacaoCommitHost(autorizacao);
  if (host && host.sucesso === true) {
    return { limpo: true, motivo: null, transacaoId };
  }
  if (host && host.hostAusente === true) {
    return { limpo: true, motivo: 'HOST_AUSENTE', transacaoId };
  }
  return {
    limpo: false,
    motivo: 'HOST_COMMIT_RECUSADO',
    transacaoId,
    codigoHost: host && host.codigo ? host.codigo : null
  };
}

module.exports = {
  encerrarReconciliacaoNaoRealizadaPersistida,
  limparContextoHostResiduoNaoRealizada
};
