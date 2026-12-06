'use strict';

/**
 * Leitura diagnóstica da TEF 6.
 * Só chama obterTransacaoPorId. Não atualiza, não reconcilia, não libera lease
 * e não fala com o host TEF.
 */

const ID_PERMITIDO = 6;

const CHAVES_POR_CAMPO = Object.freeze({
  nsu: ['nsu'],
  autorizacao: ['autorizacao'],
  bandeira: ['bandeira'],
  adquirente: ['adquirente'],
  codigo_transacao: ['codigo_transacao', 'codigoTransacao']
});

function criarErro(codigo, mensagem) {
  const error = new Error(mensagem);
  error.code = codigo;
  return error;
}

function textoOuNulo(valor) {
  if (valor == null || valor === '') return null;
  return String(valor);
}

function coletarValores(objeto, acumulado, profundidade) {
  if (!objeto || typeof objeto !== 'object' || profundidade > 6) return;
  if (Array.isArray(objeto)) {
    for (const item of objeto) coletarValores(item, acumulado, profundidade + 1);
    return;
  }
  for (const [chave, valor] of Object.entries(objeto)) {
    for (const campo of Object.keys(CHAVES_POR_CAMPO)) {
      if (CHAVES_POR_CAMPO[campo].includes(chave)) {
        const texto = textoOuNulo(valor);
        if (texto) acumulado[campo].add(texto);
      }
    }
    if (valor && typeof valor === 'object') {
      coletarValores(valor, acumulado, profundidade + 1);
    }
  }
}

function escolherCampo(coluna, encontrados) {
  const valorColuna = textoOuNulo(coluna);
  if (valorColuna) return { valor: valorColuna, conflito: false };
  if (encontrados.size === 1) return { valor: [...encontrados][0], conflito: false };
  if (encontrados.size > 1) return { valor: null, conflito: true };
  return { valor: null, conflito: false };
}

function extrairCincoCampos(linha) {
  const acumulado = {
    nsu: new Set(),
    autorizacao: new Set(),
    bandeira: new Set(),
    adquirente: new Set(),
    codigo_transacao: new Set()
  };
  coletarValores(linha && linha.payload_retorno, acumulado, 0);
  const escolhidos = {
    nsu: escolherCampo(linha && linha.nsu, acumulado.nsu),
    autorizacao: escolherCampo(linha && linha.autorizacao, acumulado.autorizacao),
    bandeira: escolherCampo(linha && linha.bandeira, acumulado.bandeira),
    adquirente: escolherCampo(linha && linha.adquirente, acumulado.adquirente),
    codigo_transacao: escolherCampo(linha && linha.codigo_transacao, acumulado.codigo_transacao)
  };
  const conflitos = Object.keys(escolhidos).filter((campo) => escolhidos[campo].conflito);
  return {
    nsu: escolhidos.nsu.valor,
    autorizacao: escolhidos.autorizacao.valor,
    bandeira: escolhidos.bandeira.valor,
    adquirente: escolhidos.adquirente.valor,
    codigo_transacao: escolhidos.codigo_transacao.valor,
    conflitos
  };
}

function repositorioPadrao() {
  return require('./tefRepository');
}

function lerLinha(repository, transacaoId) {
  return new Promise((resolve, reject) => {
    repository.obterTransacaoPorId(transacaoId, (error, linha) => {
      if (error) return reject(error);
      resolve(linha || null);
    });
  });
}

async function lerDiagnosticoTef6(opcoes = {}) {
  const transacaoId = Number(opcoes.transacaoId);
  if (transacaoId !== ID_PERMITIDO) {
    throw criarErro(
      'TEF6_DIAGNOSTICO_RESTRITO',
      'A leitura diagnóstica está restrita à TEF 6'
    );
  }
  const repository = opcoes.repository || repositorioPadrao();
  const linha = await lerLinha(repository, ID_PERMITIDO);
  if (!linha) {
    throw criarErro('TEF6_DIAGNOSTICO_AUSENTE', 'Transação TEF 6 não encontrada');
  }
  const campos = extrairCincoCampos(linha);
  return {
    sucesso: true,
    transacaoId: ID_PERMITIDO,
    nsu: campos.nsu,
    autorizacao: campos.autorizacao,
    bandeira: campos.bandeira,
    adquirente: campos.adquirente,
    codigo_transacao: campos.codigo_transacao,
    conflitos: campos.conflitos
  };
}

function operadorAutenticado(user) {
  if (!user) return null;
  return user.username || user.nome || (user.id != null ? String(user.id) : null);
}

async function responderDiagnosticoLeitura(req, res, opcoes = {}) {
  const usuario = operadorAutenticado(req.user);
  if (!usuario) {
    res.status(401).json({
      sucesso: false,
      codigo: 'TEF6_DIAGNOSTICO_OPERADOR_NAO_AUTENTICADO',
      erro: 'Leitura diagnóstica exige operador autenticado'
    });
    return;
  }
  try {
    const resultado = await lerDiagnosticoTef6({
      transacaoId: Number(req.params && req.params.id),
      repository: opcoes.repository
    });
    res.json(resultado);
  } catch (error) {
    const codigo = error.code || 'TEF6_DIAGNOSTICO_FALHOU';
    const status = codigo === 'TEF6_DIAGNOSTICO_RESTRITO' ? 403 : 400;
    res.status(status).json({
      sucesso: false,
      codigo,
      erro: error.message
    });
  }
}

module.exports = {
  ID_PERMITIDO,
  extrairCincoCampos,
  lerDiagnosticoTef6,
  responderDiagnosticoLeitura
};
