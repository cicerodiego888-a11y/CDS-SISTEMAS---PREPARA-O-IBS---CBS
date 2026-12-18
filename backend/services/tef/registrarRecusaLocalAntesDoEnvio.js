'use strict';

const { FINANCIAL_STATES } = require('./tefFinancialSafetyPolicy');
const { STATUS } = require('./tefContrato');

const CODIGO = 'HOST_RECONCILIATION_PENDING';
const ORIGEM = '_respostaLocal';
const MENSAGEM_PADRAO = 'Tentativa recusada localmente antes do envio. Nenhuma operação financeira foi enviada ao provedor.';
const filas = new Map();

function texto(valor) {
  return String(valor == null ? '' : valor).trim();
}

function semCaptura(origem) {
  return !texto(origem && origem.nsu) && !texto(origem && origem.autorizacao);
}

function empresaCompativel(linha, contexto) {
  const empresaLinha = texto(linha && linha.empresa_id);
  const empresaContexto = texto(contexto && contexto.empresaId);
  if (empresaLinha && empresaContexto && empresaLinha !== empresaContexto) return false;
  return true;
}

/**
 * Prova de que a resposta saiu de _respostaLocal antes de qualquer TX_START.
 * Ausência de NSU, sozinha, não basta.
 */
function provaRecusaLocalAntesDoEnvio(evidencia = {}) {
  if (evidencia.local !== true || texto(evidencia.origem) !== ORIGEM) {
    return { ok: false, motivo: 'RESPOSTA_NAO_LOCAL' };
  }
  if (texto(evidencia.codigo).toUpperCase() !== CODIGO) {
    return { ok: false, motivo: 'CODIGO_DIVERGENTE' };
  }
  if (evidencia.txStartEnviado !== false || evidencia.inicioNativo !== false || evidencia.envioExterno !== false) {
    return { ok: false, motivo: 'ENVIO_NAO_DESMENTIDO' };
  }
  if (!semCaptura(evidencia)) {
    return { ok: false, motivo: 'CAPTURA_NA_RESPOSTA' };
  }
  if (!texto(evidencia.transacaoId) || !texto(evidencia.vendaId) || !texto(evidencia.hostSessionId)) {
    return { ok: false, motivo: 'IDENTIDADE_INCOMPLETA' };
  }
  return { ok: true, motivo: null };
}

function linhaConflita(linha) {
  const status = texto(linha.status).toLowerCase();
  if (status === STATUS.APROVADO) return 'APROVADA_PROTEGIDA';
  if (!semCaptura(linha)) return 'CAPTURA_PRESENTE';
  if (linha.txStartEnviado === true || linha.inicioNativo === true || linha.envioExterno === true) {
    return 'ENVIO_EXTERNO_REGISTRADO';
  }
  const financeiro = texto(linha.financialState || linha.estado_financeiro).toUpperCase();
  if (financeiro === 'UNKNOWN' && linha.enviadoExternamente === true) return 'UNKNOWN_ENVIADO';
  if (['CONFIRMED_SUCCESS', 'CONFIRMED_DENIED', 'CANCELLED', 'UNCONFIRMED', 'TIMEOUT'].includes(financeiro)) {
    return 'EVIDENCIA_FINANCEIRA_CONFLITANTE';
  }
  if (status !== STATUS.PENDENTE && status !== STATUS.NAO_REALIZADA) return 'ESTADO_CONFLITANTE';
  return null;
}

function identidadeConfere(linha, evidencia, contexto) {
  if (texto(linha.id) !== texto(evidencia.transacaoId)) return false;
  if (texto(contexto.transacaoId) && texto(contexto.transacaoId) !== texto(linha.id)) return false;
  if (!texto(linha.venda_id) || texto(linha.venda_id) !== texto(contexto.vendaId)) return false;
  if (texto(evidencia.vendaId) !== texto(contexto.vendaId)) return false;
  if (!empresaCompativel(linha, contexto)) return false;
  if (texto(evidencia.empresaId) !== texto(contexto.empresaId)) return false;
  const sessao = texto(contexto.hostSessionId);
  if (!sessao || sessao !== texto(evidencia.hostSessionId)) return false;
  if (texto(linha.host_session_id) && texto(linha.host_session_id) !== sessao) return false;
  return true;
}

function confirmada(linha, evidencia, contexto) {
  return Boolean(linha)
    && texto(linha.id) === texto(evidencia.transacaoId)
    && texto(linha.venda_id) === texto(contexto.vendaId)
    && empresaCompativel(linha, contexto)
    && texto(linha.status).toLowerCase() === STATUS.NAO_REALIZADA
    && semCaptura(linha);
}

function serializar(id, trabalho) {
  const chave = texto(id);
  const anterior = filas.get(chave) || Promise.resolve();
  const atual = anterior.then(trabalho, trabalho);
  filas.set(chave, atual.then(() => {}, () => {}));
  return atual;
}

async function registrarRecusaLocalAntesDoEnvio(opcoes = {}) {
  const evidencia = opcoes.evidencia || {};
  const contexto = opcoes.contexto || {};
  const transacaoId = texto(opcoes.transacaoId || evidencia.transacaoId);
  const prova = provaRecusaLocalAntesDoEnvio({ ...evidencia, transacaoId });
  if (!prova.ok) {
    return { registrado: false, alterada: false, motivo: prova.motivo, transacaoId };
  }
  if (typeof opcoes.leitor !== 'function' || typeof opcoes.gravador !== 'function') {
    return { registrado: false, alterada: false, motivo: 'PERSISTENCIA_INDISPONIVEL', transacaoId };
  }

  return serializar(transacaoId, async () => {
    let linha;
    try {
      linha = await opcoes.leitor(transacaoId);
    } catch (_) {
      return { registrado: false, alterada: false, motivo: 'LEITURA_FALHOU', transacaoId };
    }
    if (!linha) return { registrado: false, alterada: false, motivo: 'TRANSACAO_AUSENTE', transacaoId };
    if (!identidadeConfere(linha, evidencia, contexto)) {
      return { registrado: false, alterada: false, motivo: 'CONTEXTO_DIVERGENTE', transacaoId };
    }
    const conflito = linhaConflita(linha);
    if (conflito) return { registrado: false, alterada: false, motivo: conflito, transacaoId };

    const mensagemPreservada = texto(linha.mensagem_resposta) || texto(evidencia.mensagem) || MENSAGEM_PADRAO;
    if (texto(linha.status).toLowerCase() === STATUS.NAO_REALIZADA) {
      let releitura;
      try {
        releitura = await opcoes.leitor(transacaoId);
      } catch (_) {
        return { registrado: false, alterada: false, motivo: 'RELEITURA_FALHOU', transacaoId };
      }
      if (!confirmada(releitura, evidencia, contexto)) {
        return { registrado: false, alterada: false, motivo: 'RELEITURA_DIVERGENTE', transacaoId };
      }
      return {
        registrado: true,
        alterada: false,
        idempotente: true,
        motivo: null,
        transacaoId,
        financialState: FINANCIAL_STATES.INEXISTENT
      };
    }

    try {
      const gravado = await opcoes.gravador({
        id: transacaoId,
        vendaId: linha.venda_id,
        empresaId: linha.empresa_id != null ? linha.empresa_id : null,
        status: STATUS.NAO_REALIZADA,
        financialState: FINANCIAL_STATES.INEXISTENT,
        mensagem: mensagemPreservada,
        mensagemAtual: linha.mensagem_resposta || null
      });
      if (!gravado || gravado.changes !== 1) {
        const depoisFalha = await opcoes.leitor(transacaoId);
        if (confirmada(depoisFalha, evidencia, contexto)) {
          return {
            registrado: true,
            alterada: false,
            idempotente: true,
            motivo: null,
            transacaoId,
            financialState: FINANCIAL_STATES.INEXISTENT
          };
        }
        return { registrado: false, alterada: false, motivo: 'PERSISTENCIA_FALHOU', transacaoId };
      }
    } catch (_) {
      return { registrado: false, alterada: false, motivo: 'PERSISTENCIA_FALHOU', transacaoId };
    }

    let depois;
    try {
      depois = await opcoes.leitor(transacaoId);
    } catch (_) {
      return { registrado: false, alterada: true, motivo: 'RELEITURA_FALHOU', transacaoId };
    }
    if (!confirmada(depois, evidencia, contexto)) {
      return { registrado: false, alterada: true, motivo: 'RELEITURA_DIVERGENTE', transacaoId };
    }
    if (texto(linha.mensagem_resposta) && texto(depois.mensagem_resposta) !== texto(linha.mensagem_resposta)) {
      return { registrado: false, alterada: true, motivo: 'HISTORICO_ALTERADO', transacaoId };
    }
    return {
      registrado: true,
      alterada: true,
      idempotente: false,
      motivo: null,
      transacaoId,
      financialState: FINANCIAL_STATES.INEXISTENT
    };
  });
}

function montarResultadoCicloRecusaLocal({ resultado, transactionId, passos, vendaId, empresaId }) {
  const evidencia = {
    local: true,
    origem: ORIGEM,
    codigo: CODIGO,
    txStartEnviado: false,
    inicioNativo: false,
    envioExterno: false,
    nsu: null,
    autorizacao: null,
    transacaoId: transactionId != null ? String(transactionId) : null,
    vendaId: vendaId != null ? vendaId : null,
    empresaId: empresaId != null ? empresaId : null,
    hostSessionId: resultado && resultado.hostSessionId ? resultado.hostSessionId : null,
    mensagem: resultado && resultado.mensagem ? resultado.mensagem : MENSAGEM_PADRAO
  };
  return {
    sucesso: false,
    conclusivo: true,
    inconclusivo: false,
    retryAllowed: false,
    negado: false,
    recusaLocalAntesDoEnvio: true,
    status: STATUS.NAO_REALIZADA,
    codigo: CODIGO,
    codigoDestaxa: CODIGO,
    financialState: FINANCIAL_STATES.INEXISTENT,
    mensagem: evidencia.mensagem,
    nsu: null,
    autorizacao: null,
    transactionId: evidencia.transacaoId,
    local: true,
    evidenciaRecusaLocal: evidencia,
    resultadoUltimo: resultado,
    ciclo: { passos: passos || [], txStartExecutado: false, continues: 0, finalizado: false },
    reconciliacaoObrigatoria: false
  };
}

module.exports = {
  provaRecusaLocalAntesDoEnvio,
  registrarRecusaLocalAntesDoEnvio,
  montarResultadoCicloRecusaLocal,
  MENSAGEM_PADRAO
};
