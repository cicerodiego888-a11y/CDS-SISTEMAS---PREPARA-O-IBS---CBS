'use strict';

const STATUS_PENDENTE = 'pendente';
const STATUS_INEXISTENTE = 'nao_realizada';
const ORIGENS_EVIDENCIA = new Set(['ADQUIRENTE', 'DESTAXA', 'SUPORTE_DESTAXA']);
const ESTADOS_CONCLUSIVOS = new Set([
  'CONFIRMED_SUCCESS',
  'CONFIRMED_DENIED',
  'CANCELLED',
  'INEXISTENT',
  'APROVADO',
  'NEGADO',
  'CANCELADO',
  'NAO_REALIZADA'
]);
const ESTADOS_INCONCLUSIVOS = new Set([
  'UNKNOWN',
  'PENDING',
  'UNCONFIRMED',
  'BLOCKED',
  'ERROR',
  'TIMEOUT',
  'PROCESSING',
  'AGUARDANDO_RESULTADO_TARDIO',
  'RECONCILIACAO_PENDENTE'
]);
const CHAVES_ESTADO = new Set([
  'financialstate',
  'financial_state',
  'estadofinanceiro',
  'resultstatus',
  'status'
]);

function criarErro(codigo, mensagem) {
  const error = new Error(mensagem);
  error.code = codigo;
  return error;
}

function textoObrigatorio(valor, campo, minimo = 1) {
  const texto = String(valor || '').trim();
  if (texto.length < minimo) {
    throw criarErro(
      'TEF_INEXISTENT_DADOS_INVALIDOS',
      `${campo} é obrigatório e deve conter ao menos ${minimo} caracteres.`
    );
  }
  return texto;
}

function validarPedido(pedido = {}) {
  const transacaoId = Number(pedido.transacaoId);
  if (!Number.isSafeInteger(transacaoId) || transacaoId <= 0) {
    throw criarErro('TEF_INEXISTENT_IDENTIDADE_INVALIDA', 'ID da transação inválido.');
  }

  const identidade = pedido.identidade || {};
  const provedor = textoObrigatorio(identidade.provedor, 'Provedor').toLowerCase();
  const tipo = textoObrigatorio(identidade.tipo, 'Tipo da operação').toLowerCase();
  const valor = Number(identidade.valor);
  if (!Number.isFinite(valor) || valor <= 0) {
    throw criarErro('TEF_INEXISTENT_IDENTIDADE_INVALIDA', 'Valor da transação inválido.');
  }

  const idempotencyKey = String(identidade.idempotency_key || '').trim();
  const codigoTransacao = String(identidade.codigo_transacao || '').trim();
  if (!idempotencyKey && !codigoTransacao) {
    throw criarErro(
      'TEF_INEXISTENT_IDENTIDADE_INVALIDA',
      'Informe idempotency_key ou codigo_transacao para identificar a operação.'
    );
  }

  if (pedido.confirmacao_explicita !== true
      || pedido.confirmacao_explicita_inexistencia !== true) {
    throw criarErro(
      'TEF_INEXISTENT_CONFIRMACAO_AUSENTE',
      'A inexistência na adquirente exige confirmação explícita.'
    );
  }

  const evidencia = pedido.evidencia || {};
  const origem = String(evidencia.origem || '').trim().toUpperCase();
  if (!ORIGENS_EVIDENCIA.has(origem)
      || evidencia.inexistenciaConfirmada !== true) {
    throw criarErro(
      'TEF_INEXISTENT_EVIDENCIA_INVALIDA',
      'A declaração de evidência é inválida; a declaração do operador não comprova inexistência.'
    );
  }

  const operador = pedido.operador || {};
  const operadorId = textoObrigatorio(operador.id, 'Identidade do operador');
  const operadorNome = textoObrigatorio(operador.nome, 'Nome do operador');
  const justificativa = textoObrigatorio(pedido.justificativa, 'Justificativa', 10);

  return {
    transacaoId,
    identidade: {
      provedor,
      tipo,
      valor,
      idempotency_key: idempotencyKey || null,
      codigo_transacao: codigoTransacao || null
    },
    operador: { id: operadorId, nome: operadorNome },
    justificativa,
    evidencia: {
      origem,
      referencia: textoObrigatorio(evidencia.referencia, 'Referência da evidência', 4),
      resumo: textoObrigatorio(evidencia.resumo, 'Resumo da evidência', 10),
      inexistenciaConfirmada: true
    }
  };
}

function validarLinhaElegivel(linha, pedidoValidado) {
  if (!linha || Number(linha.id) !== pedidoValidado.transacaoId) {
    throw criarErro('TEF_INEXISTENT_TRANSACAO_DIVERGENTE', 'Transação não encontrada ou ID divergente.');
  }

  const identidade = pedidoValidado.identidade;
  if (String(linha.provedor || '').trim().toLowerCase() !== identidade.provedor
      || String(linha.tipo || '').trim().toLowerCase() !== identidade.tipo
      || Number(linha.valor) !== identidade.valor
      || (identidade.idempotency_key
        && String(linha.idempotency_key || '') !== identidade.idempotency_key)
      || (identidade.codigo_transacao
        && String(linha.codigo_transacao || '') !== identidade.codigo_transacao)) {
    throw criarErro(
      'TEF_INEXISTENT_IDENTIDADE_DIVERGENTE',
      'Os dados de identidade não correspondem exatamente à transação persistida.'
    );
  }

  const status = String(linha.status || '').trim().toLowerCase();
  if (status !== STATUS_PENDENTE) {
    throw criarErro(
      status === STATUS_INEXISTENTE
        ? 'TEF_INEXISTENT_JA_RECONCILIADA'
        : 'TEF_INEXISTENT_ESTADO_INVALIDO',
      `Estado "${status || 'ausente'}" não pode ser reconciliado como INEXISTENT.`
    );
  }

  if (linha.nsu != null && String(linha.nsu).trim()
      || linha.autorizacao != null && String(linha.autorizacao).trim()
      || linha.comprovante_cliente != null && String(linha.comprovante_cliente).trim()
      || linha.comprovante_estabelecimento != null && String(linha.comprovante_estabelecimento).trim()) {
    throw criarErro(
      'TEF_INEXISTENT_EVIDENCIA_FINANCEIRA_PRESENTE',
      'NSU, autorização ou comprovante presente impede classificar a transação como inexistente.'
    );
  }
  if (linha.venda_id != null && String(linha.venda_id).trim()) {
    throw criarErro(
      'TEF_INEXISTENT_VENDA_VINCULADA',
      'Transação vinculada a uma venda não pode ser encerrada por este fluxo administrativo.'
    );
  }
}

function normalizarEstado(valor) {
  return String(valor || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '_');
}

function coletarEstadosFinanceiros(valor, estados = []) {
  if (!valor || typeof valor !== 'object') return estados;

  for (const [chave, item] of Object.entries(valor)) {
    if (CHAVES_ESTADO.has(chave.toLowerCase()) && typeof item === 'string') {
      const estado = normalizarEstado(item);
      if (ESTADOS_CONCLUSIVOS.has(estado) || ESTADOS_INCONCLUSIVOS.has(estado)) {
        estados.push(estado);
      }
    }
    if (item && typeof item === 'object') coletarEstadosFinanceiros(item, estados);
  }
  return estados;
}

function analisarEstadoFinanceiroPersistido(linha, payload) {
  if (linha && (String(linha.codigo_resposta || '').trim()
      || String(linha.mensagem_resposta || '').trim())) {
    throw criarErro(
      'TEF_INEXISTENT_RESPOSTA_FINANCEIRA_PRESENTE',
      'Há resposta financeira persistida; este fluxo não pode inferir inexistência.'
    );
  }

  const estados = coletarEstadosFinanceiros(payload);
  const conclusivos = estados.filter((estado) => ESTADOS_CONCLUSIVOS.has(estado));
  if (conclusivos.length) {
    throw criarErro(
      'TEF_INEXISTENT_ESTADO_FINANCEIRO_CONTRADITORIO',
      `A resposta persistida contém estado financeiro conclusivo: ${conclusivos.join(', ')}.`
    );
  }

  return {
    financialState: 'UNKNOWN',
    estadosObservados: estados,
    exigeProvaExternaVerificavel: true
  };
}

function obterPayloadFinanceiro(linha, cryptoService) {
  const payload = linha?.payload_retorno;
  if (payload == null || payload === '') return null;
  if (typeof payload === 'object') return payload;
  if (typeof payload !== 'string') {
    throw criarErro(
      'TEF_INEXISTENT_PAYLOAD_INDISPONIVEL',
      'O payload financeiro persistido tem formato inválido; a reconciliação foi bloqueada.'
    );
  }

  try {
    const crypto = cryptoService || require('../crypto/cryptoService');
    return crypto.descriptografarObjeto(payload);
  } catch (cause) {
    const error = criarErro(
      'TEF_INEXISTENT_PAYLOAD_INDISPONIVEL',
      'Não foi possível verificar o payload financeiro persistido; a reconciliação foi bloqueada.'
    );
    error.cause = cause;
    throw error;
  }
}

function exigirFonteEvidenciaVerificavel() {
  throw criarErro(
    'TEF_INEXISTENT_FONTE_EVIDENCIA_INDISPONIVEL',
    'Reconciliação bloqueada: não há fonte oficial configurada para verificar a inexistência na adquirente.'
  );
}

function reconciliarNoBanco(_db, pedido = {}) {
  validarPedido(pedido);
  exigirFonteEvidenciaVerificavel();
}

module.exports = {
  STATUS_PENDENTE,
  STATUS_INEXISTENTE,
  validarPedido,
  validarLinhaElegivel,
  coletarEstadosFinanceiros,
  analisarEstadoFinanceiroPersistido,
  obterPayloadFinanceiro,
  exigirFonteEvidenciaVerificavel,
  reconciliarNoBanco
};
