'use strict';

/**
 * DESTAXA-TESTES-13 / 13C — Contrato de payload TEF ilegível + auditoria persistente.
 * Marcador de integridade ≠ payload financeiro confiável.
 * Dedup em memória ≠ confirmação de persistência (13C).
 */

const crypto = require('crypto');

const ESTADO_INTEGRIDADE = Object.freeze({
  LEGIVEL: 'LEGIVEL',
  INDECIFRAVEL: 'INDECIFRAVEL',
  AUSENTE: 'AUSENTE'
});

const CODIGO_PAYLOAD_INDECIFRAVEL = 'TEF_PAYLOAD_INDECIFRAVEL';
const TIPO_LOG_AUDITORIA = 'TEF_PAYLOAD_INDECIFRAVEL';

/** Resultado operacional da tentativa de auditoria (13C). */
const RESULTADO_AUDITORIA = Object.freeze({
  PERSISTIDA: 'AUDITORIA_PERSISTIDA',
  JA_EXISTENTE: 'AUDITORIA_JA_EXISTENTE',
  PENDENTE: 'AUDITORIA_PENDENTE',
  FALHOU: 'AUDITORIA_FALHOU'
});

/**
 * Dedup confirmada em processo: só entradas com persistência/consult existente confirmada.
 * key → { correlacaoId, em, confirmada: true }
 */
const _dedupAuditoria = new Map();
/**
 * Concorrência: key → { correlacaoId, em, promise }
 * Não implica persistência.
 */
const _inflightAuditoria = new Map();
/**
 * Consulta persistente:
 * - undefined → auto (tef_logs via repository, se disponível)
 * - null/false → desligada (emit direto; útil em testes unitários)
 * - function → custom → { disponivel, existe, correlacaoId? }
 */
let _consultaPersistente = undefined;

let _emissorAuditoria = null;

function definirEmissorAuditoriaPayloadIndecifravel(emissor) {
  _emissorAuditoria = typeof emissor === 'function' ? emissor : null;
}

/**
 * Injeta consulta a tef_logs (ou mock) para dedup após reinício — sem migration.
 * assinatura: async (transacaoId, codigoFalha, origemConsulta) =>
 *   ({ disponivel: true|false, existe: boolean, correlacaoId? })
 * Passar null/false desliga a consulta automática.
 */
function definirConsultaPersistenteAuditoriaPayloadIndecifravel(consulta) {
  if (consulta === null || consulta === false) {
    _consultaPersistente = null;
    return;
  }
  if (consulta === undefined) {
    _consultaPersistente = undefined;
    return;
  }
  _consultaPersistente = typeof consulta === 'function' ? consulta : null;
}

function resolverConsultaPersistente() {
  if (_consultaPersistente === null) return null;
  if (typeof _consultaPersistente === 'function') return _consultaPersistente;
  return obterConsultaPersistentePadrao();
}

function limparDedupAuditoriaPayloadIndecifravel() {
  _dedupAuditoria.clear();
  _inflightAuditoria.clear();
}

function hidratarDedupAuditoriaPayloadIndecifravel(entradas = []) {
  for (const item of entradas || []) {
    const key = chaveDedup(item.transacaoId, item.codigoFalha, item.origemConsulta);
    if (!_dedupAuditoria.has(key)) {
      _dedupAuditoria.set(key, {
        correlacaoId: item.correlacaoId || `hydrated-${key}`,
        em: item.em || new Date().toISOString(),
        confirmada: true
      });
    }
  }
}

function ehPayloadIndecifravel(linhaOuPayload) {
  if (!linhaOuPayload || typeof linhaOuPayload !== 'object') return false;
  if (linhaOuPayload.payloadIndecifravel === true) return true;
  if (linhaOuPayload.integridadePayload === ESTADO_INTEGRIDADE.INDECIFRAVEL) return true;
  if (linhaOuPayload._payloadError) {
    if (Object.prototype.hasOwnProperty.call(linhaOuPayload, 'payload_retorno')
      || Object.prototype.hasOwnProperty.call(linhaOuPayload, 'id')
      || Object.prototype.hasOwnProperty.call(linhaOuPayload, 'status')) {
      return true;
    }
  }
  const payload = linhaOuPayload.payload_retorno;
  if (payload && typeof payload === 'object' && payload.payloadIndecifravel === true) {
    return true;
  }
  return false;
}

function criarErroPayloadIndecifravel(operacao, transacaoId) {
  const error = new Error(
    `Operação TEF recusada: payload indecifrável (integridade). operação=${operacao || 'desconhecida'} id=${transacaoId != null ? String(transacaoId) : '?'}`
  );
  error.code = CODIGO_PAYLOAD_INDECIFRAVEL;
  error.retryAllowed = false;
  error.financialState = 'UNKNOWN';
  error.payloadIndecifravel = true;
  return error;
}

/**
 * Exige payload financeiro legível. Não autoriza FINALIZE/captura/estorno/reconciliação.
 */
function exigirPayloadFinanceiroLegivel(linha, operacao = 'TEF') {
  if (ehPayloadIndecifravel(linha)) {
    throw criarErroPayloadIndecifravel(operacao, linha && linha.id);
  }
  return linha;
}

/**
 * Extrai payload financeiro apenas se legível. Ilegível → null (nunca o marcador).
 */
function extrairPayloadFinanceiroOuNulo(linha) {
  if (!linha || ehPayloadIndecifravel(linha)) return null;
  const payload = linha.payload_retorno;
  if (payload == null) return null;
  if (typeof payload !== 'object' || Array.isArray(payload)) return null;
  if (payload.payloadIndecifravel === true) return null;
  if (payload.integridadePayload === ESTADO_INTEGRIDADE.INDECIFRAVEL) return null;
  return payload;
}

/**
 * Marcador explícito de leitura indecifravel — NÃO é payload financeiro.
 */
function criarMarcadorLeituraIndecifravel(codigoFalha = CODIGO_PAYLOAD_INDECIFRAVEL) {
  return Object.freeze({
    payloadIndecifravel: true,
    integridadePayload: ESTADO_INTEGRIDADE.INDECIFRAVEL,
    _payloadError: String(codigoFalha || CODIGO_PAYLOAD_INDECIFRAVEL),
    _tefPayloadIntegridade: true
  });
}

function ehMarcadorLeituraIndecifravel(valor) {
  return Boolean(
    valor
    && typeof valor === 'object'
    && !Array.isArray(valor)
    && (valor.payloadIndecifravel === true
      || valor.integridadePayload === ESTADO_INTEGRIDADE.INDECIFRAVEL
      || valor._tefPayloadIntegridade === true)
  );
}

function chaveDedup(transacaoId, codigo, origem) {
  return `${transacaoId == null ? '' : String(transacaoId)}|${String(codigo || '')}|${String(origem || '')}`;
}

function obterEmissor() {
  if (typeof _emissorAuditoria === 'function') return _emissorAuditoria;
  try {
    const repo = require('./tefRepository');
    if (typeof repo.registrarLog === 'function') return repo.registrarLog.bind(repo);
  } catch (_) { /* ignore */ }
  return null;
}

function _mensagemAuditoria() {
  return 'Falha de descriptografia de payload TEF — integridade INDECIFRAVEL (sem alteração de status financeiro)';
}

/**
 * Emite log e só resolve ok após callback do repositório (ou sucesso sync de mock sem cb).
 */
function _emitirAuditoriaAsync(transacaoId, payloadAuditoria) {
  return new Promise((resolve) => {
    const emissor = obterEmissor();
    if (!emissor) {
      resolve({
        ok: false,
        codigoOperacional: 'EMISSOR_INDISPONIVEL'
      });
      return;
    }

    let settled = false;
    const finish = (error, logId) => {
      if (settled) return;
      settled = true;
      if (error) {
        resolve({
          ok: false,
          codigoOperacional: 'GRAVACAO_FALHOU',
          detalhe: String(error && (error.message || error) || 'GRAVACAO_FALHOU')
        });
        return;
      }
      resolve({ ok: true, logId: logId != null ? logId : null });
    };

    try {
      emissor(
        transacaoId,
        TIPO_LOG_AUDITORIA,
        _mensagemAuditoria(),
        payloadAuditoria,
        finish
      );
      // Mock legado sem parâmetro callback: sucesso sync sem afirmar via "registrado" antecipado.
      if (emissor.length < 5) {
        queueMicrotask(() => finish(null, null));
      }
    } catch (error) {
      finish(error);
    }
  });
}

function _respostaFinal({
  resultado,
  correlacaoId,
  camada,
  motivo = null,
  codigoOperacional = null,
  payloadAuditoria = null
}) {
  const persistenciaConfirmada = resultado === RESULTADO_AUDITORIA.PERSISTIDA
    || resultado === RESULTADO_AUDITORIA.JA_EXISTENTE;
  return {
    resultado,
    correlacaoId,
    tipo: TIPO_LOG_AUDITORIA,
    camada,
    motivo,
    codigoOperacional,
    persistenciaConfirmada,
    // Compat: só true quando persistência/existência confirmada — nunca antecipado.
    registrado: resultado === RESULTADO_AUDITORIA.PERSISTIDA,
    deduplicado: resultado === RESULTADO_AUDITORIA.JA_EXISTENTE
      || (resultado === RESULTADO_AUDITORIA.PENDENTE && camada === 'inflight'),
    payloadAuditoria
  };
}

function _respostaPendente({ correlacaoId, camada, promise, payloadAuditoria = null }) {
  const base = _respostaFinal({
    resultado: RESULTADO_AUDITORIA.PENDENTE,
    correlacaoId,
    camada,
    payloadAuditoria
  });
  return Object.assign(base, {
    promise: Promise.resolve(promise).then((final) => final)
  });
}

async function _executarPersistenciaAuditoria({
  key,
  transacaoId,
  codigo,
  origem,
  correlacaoId,
  em,
  payloadAuditoria
}) {
  const liberarInflight = () => {
    const atual = _inflightAuditoria.get(key);
    if (atual && atual.correlacaoId === correlacaoId) {
      _inflightAuditoria.delete(key);
    }
  };

  try {
    const consulta = resolverConsultaPersistente();
    if (typeof consulta === 'function' && transacaoId != null) {
      let hit;
      try {
        hit = await consulta(transacaoId, codigo, origem);
      } catch (error) {
        liberarInflight();
        return _respostaFinal({
          resultado: RESULTADO_AUDITORIA.FALHOU,
          correlacaoId,
          camada: 'consulta',
          motivo: 'CONSULTA_EXCECAO',
          codigoOperacional: 'CONSULTA_INDISPONIVEL',
          payloadAuditoria: {
            correlacaoId,
            codigoFalha: codigo,
            origemConsulta: origem,
            integridadePayload: ESTADO_INTEGRIDADE.INDECIFRAVEL,
            registradoEm: em,
            resultadoOperacional: RESULTADO_AUDITORIA.FALHOU,
            motivo: 'CONSULTA_EXCECAO'
            // sem ciphertext/chave/plaintext
          }
        });
      }

      if (!hit || hit.disponivel === false) {
        liberarInflight();
        return _respostaFinal({
          resultado: RESULTADO_AUDITORIA.FALHOU,
          correlacaoId,
          camada: 'consulta',
          motivo: 'CONSULTA_INDISPONIVEL',
          codigoOperacional: 'CONSULTA_INDISPONIVEL',
          payloadAuditoria: {
            correlacaoId,
            codigoFalha: codigo,
            origemConsulta: origem,
            integridadePayload: ESTADO_INTEGRIDADE.INDECIFRAVEL,
            registradoEm: em,
            resultadoOperacional: RESULTADO_AUDITORIA.FALHOU,
            motivo: 'CONSULTA_INDISPONIVEL'
          }
        });
      }

      if (hit.existe === true) {
        const correlacaoPersistida = hit.correlacaoId || correlacaoId;
        _dedupAuditoria.set(key, {
          correlacaoId: correlacaoPersistida,
          em,
          confirmada: true
        });
        liberarInflight();
        return _respostaFinal({
          resultado: RESULTADO_AUDITORIA.JA_EXISTENTE,
          correlacaoId: correlacaoPersistida,
          camada: 'persistente'
        });
      }
      // disponivel && !existe → seguir para gravação
    }

    const gravacao = await _emitirAuditoriaAsync(transacaoId, payloadAuditoria);
    if (!gravacao.ok) {
      liberarInflight();
      // Sem marcador confirmado — permite nova tentativa.
      return _respostaFinal({
        resultado: RESULTADO_AUDITORIA.FALHOU,
        correlacaoId,
        camada: 'gravacao',
        motivo: gravacao.codigoOperacional || 'GRAVACAO_FALHOU',
        codigoOperacional: gravacao.codigoOperacional || 'GRAVACAO_FALHOU',
        payloadAuditoria: {
          correlacaoId,
          codigoFalha: codigo,
          origemConsulta: origem,
          integridadePayload: ESTADO_INTEGRIDADE.INDECIFRAVEL,
          registradoEm: em,
          resultadoOperacional: RESULTADO_AUDITORIA.FALHOU,
          motivo: gravacao.codigoOperacional || 'GRAVACAO_FALHOU'
        }
      });
    }

    _dedupAuditoria.set(key, {
      correlacaoId,
      em,
      confirmada: true
    });
    liberarInflight();
    return _respostaFinal({
      resultado: RESULTADO_AUDITORIA.PERSISTIDA,
      correlacaoId,
      camada: 'gravacao',
      payloadAuditoria
    });
  } catch (error) {
    liberarInflight();
    return _respostaFinal({
      resultado: RESULTADO_AUDITORIA.FALHOU,
      correlacaoId,
      camada: 'pipeline',
      motivo: 'PIPELINE_EXCECAO',
      codigoOperacional: 'AUDITORIA_PIPELINE_FALHOU'
    });
  }
}

/**
 * Auditoria estruturada sem plaintext/chave/ciphertext.
 * Retorno síncrono: no máximo AUDITORIA_PENDENTE ou AUDITORIA_JA_EXISTENTE (memória confirmada).
 * Confirmação de persistência apenas via `promise` / resultado final.
 * Não altera status financeiro. Sem migration/schema novo.
 */
function registrarFalhaDescriptografia({
  transacaoId = null,
  codigoFalha = 'TEF_CRYPTO_ERROR',
  origemConsulta = 'desconhecida',
  idempotencyKey = null
} = {}) {
  const codigo = String(codigoFalha || 'TEF_CRYPTO_ERROR');
  const origem = String(origemConsulta || 'desconhecida');
  const key = chaveDedup(transacaoId, codigo, origem);

  const confirmada = _dedupAuditoria.get(key);
  if (confirmada && confirmada.confirmada === true) {
    const final = _respostaFinal({
      resultado: RESULTADO_AUDITORIA.JA_EXISTENTE,
      correlacaoId: confirmada.correlacaoId,
      camada: 'memoria'
    });
    return Object.assign(final, { promise: Promise.resolve(final) });
  }

  const emVoo = _inflightAuditoria.get(key);
  if (emVoo && emVoo.promise) {
    return _respostaPendente({
      correlacaoId: emVoo.correlacaoId,
      camada: 'inflight',
      promise: emVoo.promise
    });
  }

  const correlacaoId = crypto.randomBytes(8).toString('hex');
  const em = new Date().toISOString();
  const payloadAuditoria = {
    correlacaoId,
    codigoFalha: codigo,
    origemConsulta: origem,
    integridadePayload: ESTADO_INTEGRIDADE.INDECIFRAVEL,
    registradoEm: em,
    idempotency_key: idempotencyKey != null ? String(idempotencyKey) : null
    // sem ciphertext, sem chave, sem plaintext financeiro
  };

  const promise = _executarPersistenciaAuditoria({
    key,
    transacaoId,
    codigo,
    origem,
    correlacaoId,
    em,
    payloadAuditoria
  });

  _inflightAuditoria.set(key, { correlacaoId, em, promise });

  return _respostaPendente({
    correlacaoId,
    camada: 'nova',
    promise,
    payloadAuditoria
  });
}

function obterConsultaPersistentePadrao() {
  try {
    const repo = require('./tefRepository');
    if (typeof repo.consultarAuditoriaPayloadIndecifravel !== 'function') return null;
    return (transacaoId, codigoFalha, origemConsulta) => new Promise((resolve) => {
      repo.consultarAuditoriaPayloadIndecifravel(
        transacaoId,
        codigoFalha,
        origemConsulta,
        (error, hit) => {
          if (error) {
            return resolve({
              disponivel: false,
              existe: false,
              codigoOperacional: 'CONSULTA_INDISPONIVEL',
              detalhe: String(error && (error.message || error) || 'CONSULTA_INDISPONIVEL')
            });
          }
          if (hit && hit.disponivel === false) {
            return resolve({
              disponivel: false,
              existe: false,
              codigoOperacional: hit.codigoOperacional || 'CONSULTA_INDISPONIVEL'
            });
          }
          resolve({
            disponivel: true,
            existe: Boolean(hit && hit.existe === true),
            correlacaoId: hit && hit.correlacaoId != null ? hit.correlacaoId : null,
            logId: hit && hit.logId != null ? hit.logId : null,
            criado_em: hit && hit.criado_em != null ? hit.criado_em : null
          });
        }
      );
    });
  } catch (_) {
    return null;
  }
}

/**
 * Monta linha de leitura com contrato TESTES-13.
 * payload_retorno permanece null — não é estado financeiro confiável.
 * Auditoria: resultado síncrono PENDENTE/JA_EXISTENTE; confirmação via promise.
 */
function montarLinhaPayloadIndecifravel(row, error, origemConsulta) {
  const codigo = (error && (error.code || error.message)) || 'TEF_CRYPTO_ERROR';
  const auditoria = registrarFalhaDescriptografia({
    transacaoId: row && row.id != null ? row.id : null,
    codigoFalha: codigo,
    origemConsulta,
    idempotencyKey: row && row.idempotency_key != null ? row.idempotency_key : null
  });

  const criptografado = Object.prototype.hasOwnProperty.call(row || {}, 'payload_retorno_criptografado')
    ? row.payload_retorno_criptografado
    : (row && row.payload_retorno != null ? row.payload_retorno : null);

  return {
    ...row,
    payload_retorno: null,
    payload_retorno_criptografado: criptografado,
    payloadIndecifravel: true,
    integridadePayload: ESTADO_INTEGRIDADE.INDECIFRAVEL,
    _payloadError: codigo,
    _auditoriaPayloadIndecifravel: {
      correlacaoId: auditoria.correlacaoId,
      resultado: auditoria.resultado,
      persistenciaConfirmada: auditoria.persistenciaConfirmada === true,
      deduplicado: auditoria.deduplicado === true,
      // promise disponível para observadores; não afeta guards financeiros
      promise: auditoria.promise
    }
  };
}

module.exports = {
  ESTADO_INTEGRIDADE,
  CODIGO_PAYLOAD_INDECIFRAVEL,
  TIPO_LOG_AUDITORIA,
  RESULTADO_AUDITORIA,
  ehPayloadIndecifravel,
  criarErroPayloadIndecifravel,
  exigirPayloadFinanceiroLegivel,
  extrairPayloadFinanceiroOuNulo,
  criarMarcadorLeituraIndecifravel,
  ehMarcadorLeituraIndecifravel,
  registrarFalhaDescriptografia,
  montarLinhaPayloadIndecifravel,
  definirEmissorAuditoriaPayloadIndecifravel,
  definirConsultaPersistenteAuditoriaPayloadIndecifravel,
  limparDedupAuditoriaPayloadIndecifravel,
  hidratarDedupAuditoriaPayloadIndecifravel
};
