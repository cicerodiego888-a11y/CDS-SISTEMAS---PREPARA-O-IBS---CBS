'use strict';

/**
 * DESTAXA-REPRINT-01 — leitura local das vias persistidas.
 * DESTAXA-REPRINT-09/10 — classificação semântica na leitura (sem regravar histórico).
 * Não chama DLL / NativeHost. Não altera comprovantes no banco.
 */

const TIPOS = Object.freeze(['cliente', 'loja', 'todos']);

const {
  classificarViasComprovanteDestaxa
} = require('./destaxaProtocolo');

function textoVia(valor) {
  if (valor == null) return null;
  const s = String(valor);
  return s.trim() === '' ? null : s;
}

/**
 * Descriptografa campo de comprovante quando no formato AES do cryptoService;
 * se estiver em texto claro (legado/teste), devolve como está.
 * Nunca registra o conteúdo.
 */
function descriptografarCampoComprovante(valorCriptografadoOuTexto, cryptoService) {
  const bruto = textoVia(valorCriptografadoOuTexto);
  if (!bruto) {
    return { ok: true, texto: null, ausente: true, criptografado: false };
  }

  const pareceCriptografado = /^[0-9a-fA-F]{32}:[0-9a-fA-F]+$/.test(bruto);
  if (!pareceCriptografado) {
    return { ok: true, texto: bruto, ausente: false, criptografado: false };
  }

  try {
    const texto = cryptoService.descriptografar(bruto);
    const limpo = textoVia(texto);
    return {
      ok: true,
      texto: limpo,
      ausente: limpo == null,
      criptografado: true
    };
  } catch (error) {
    return {
      ok: false,
      texto: null,
      ausente: false,
      criptografado: true,
      codigo: error.code || 'TEF_CRYPTO_DECRYPTION_FAILED',
      mensagem: 'Falha na descriptografia do comprovante TEF.'
    };
  }
}

function extrairViasDaLinha(linha, cryptoService) {
  const cli = descriptografarCampoComprovante(
    linha && (linha.comprovante_cliente ?? linha.tef_comprovante_cliente),
    cryptoService
  );
  if (!cli.ok) {
    return { ok: false, codigo: cli.codigo, mensagem: cli.mensagem, via: 'cliente' };
  }
  const loj = descriptografarCampoComprovante(
    linha && (linha.comprovante_estabelecimento ?? linha.tef_comprovante_estabelecimento),
    cryptoService
  );
  if (!loj.ok) {
    return { ok: false, codigo: loj.codigo, mensagem: loj.mensagem, via: 'loja' };
  }
  return {
    ok: true,
    cliente: cli.texto,
    loja: loj.texto,
    meta: {
      clienteCriptografado: cli.criptografado === true,
      lojaCriptografado: loj.criptografado === true,
      lenCliente: cli.texto ? cli.texto.length : 0,
      lenLoja: loj.texto ? loj.texto.length : 0
    }
  };
}

/**
 * DESTAXA-REPRINT-10 — NSU = tef_transacoes.nsu (Destaxa transacao_nsu).
 * Nunca usa DOC/CV do comprovante como NSU. Não inventa valor.
 */
function montarIdentificacaoReimpressao(linha = {}, textosVias = {}) {
  const nsuBruto = linha && linha.nsu != null ? String(linha.nsu).trim() : '';
  const nsuOk = nsuBruto !== '';
  const valorNum = linha && linha.valor != null && linha.valor !== ''
    ? Number(linha.valor)
    : null;
  const dataBruta = (linha && (linha.data_hora || linha.criado_em)) || null;

  // Complementares no texto do comprovante — nunca promovidos a NSU.
  const blob = [textosVias.cliente, textosVias.loja].filter(Boolean).join('\n');
  const docMatch = blob.match(/\bDOC:\s*([0-9A-Za-z.-]+)/i);
  const cvMatch = blob.match(/\bCV:\s*([0-9A-Za-z.-]+)/i);

  return {
    nsu: nsuOk ? nsuBruto : null,
    nsuDisponivel: nsuOk,
    nsuMotivo: nsuOk ? null : 'TEF_NSU_AUSENTE_NA_TRANSACAO',
    valor: Number.isFinite(valorNum) ? valorNum : null,
    data: dataBruta != null ? String(dataBruta) : null,
    docComplementar: docMatch ? docMatch[1] : null,
    cvComplementar: cvMatch ? cvMatch[1] : null
  };
}

/**
 * Reassocia vias na resposta (sem UPDATE) quando rótulos Via Cliente /
 * Via Estabelecimento forem inequívocos — corrige capturas pré-REPRINT-09 na leitura.
 */
function aplicarClassificacaoSemanticaVias(vias) {
  if (!vias || vias.ok !== true) {
    return {
      vias,
      viasClassificacao: { conclusivo: false, estrategia: 'indisponivel', motivo: 'vias_invalidas' }
    };
  }
  const classif = classificarViasComprovanteDestaxa(vias.cliente, vias.loja);
  if (classif.conclusivo !== true) {
    return {
      vias,
      viasClassificacao: {
        conclusivo: false,
        estrategia: classif.estrategia,
        motivo: classif.motivo || 'inconclusivo'
      }
    };
  }
  return {
    vias: {
      ...vias,
      cliente: classif.comprovanteCliente,
      loja: classif.comprovanteLoja,
      meta: {
        ...(vias.meta || {}),
        lenCliente: classif.comprovanteCliente ? classif.comprovanteCliente.length : 0,
        lenLoja: classif.comprovanteLoja ? classif.comprovanteLoja.length : 0,
        classificacaoSemanticaLeitura: true
      }
    },
    viasClassificacao: {
      conclusivo: true,
      estrategia: 'rotulo_semantico_leitura',
      motivo: null
    }
  };
}

function comIdentificacao(resposta, identificacao, viasClassificacao) {
  return {
    ...resposta,
    nsu: identificacao && identificacao.nsu != null ? identificacao.nsu : null,
    nsuDisponivel: identificacao ? identificacao.nsuDisponivel === true : false,
    nsuMotivo: identificacao ? identificacao.nsuMotivo : null,
    valor: identificacao && identificacao.valor != null ? identificacao.valor : null,
    data: identificacao && identificacao.data != null ? identificacao.data : null,
    docComplementar: identificacao ? identificacao.docComplementar : null,
    cvComplementar: identificacao ? identificacao.cvComplementar : null,
    viasClassificacao: viasClassificacao || null
  };
}

/**
 * Monta resposta no contrato TEF (criarRespostaReimpressao + campos extras).
 */
function montarRespostaReimpressaoLocal({
  tipo,
  vias,
  criarRespostaReimpressao,
  modo = 'real',
  transacaoId = null,
  identificacao = null,
  viasClassificacao = null
}) {
  const t = String(tipo || 'cliente').toLowerCase();
  const idBase = { identificacao, viasClassificacao };
  if (!TIPOS.includes(t)) {
    return comIdentificacao(criarRespostaReimpressao({
      sucesso: false,
      suportado: true,
      tipo: t,
      mensagem: 'Tipo de reimpressão inválido. Use cliente, loja ou todos.',
      modo
    }), idBase.identificacao, idBase.viasClassificacao);
  }

  if (!vias || vias.ok !== true) {
    return comIdentificacao({
      ...criarRespostaReimpressao({
        sucesso: false,
        suportado: true,
        tipo: t,
        mensagem: (vias && vias.mensagem) || 'Não foi possível recuperar os comprovantes.',
        modo
      }),
      codigo: (vias && vias.codigo) || 'TEF_REIMPRESSAO_LEITURA_FALHOU',
      dllChamada: false,
      origem: 'persistencia_local',
      transacaoId
    }, idBase.identificacao, idBase.viasClassificacao);
  }

  const temCliente = Boolean(vias.cliente);
  const temLoja = Boolean(vias.loja);

  const wrap = (obj) => comIdentificacao(obj, idBase.identificacao, idBase.viasClassificacao);

  if (t === 'cliente') {
    if (!temCliente) {
      return wrap({
        ...criarRespostaReimpressao({
          sucesso: false,
          suportado: true,
          tipo: t,
          mensagem: 'Primeira via (portador/cliente) não disponível para esta transação.',
          modo
        }),
        codigo: 'TEF_COMPROVANTE_1VIA_AUSENTE',
        comprovanteCliente: null,
        comprovanteLoja: null,
        vias: { cliente: false, loja: temLoja },
        dllChamada: false,
        origem: 'persistencia_local',
        transacaoId
      });
    }
    return wrap({
      ...criarRespostaReimpressao({
        sucesso: true,
        suportado: true,
        tipo: t,
        comprovante: vias.cliente,
        mensagem: 'Primeira via (portador) recuperada da persistência local.',
        modo
      }),
      comprovanteCliente: vias.cliente,
      comprovanteLoja: null,
      vias: { cliente: true, loja: temLoja },
      dllChamada: false,
      origem: 'persistencia_local',
      transacaoId
    });
  }

  if (t === 'loja') {
    if (!temLoja) {
      return wrap({
        ...criarRespostaReimpressao({
          sucesso: false,
          suportado: true,
          tipo: t,
          mensagem: 'Segunda via (lojista/estabelecimento) não disponível para esta transação.',
          modo
        }),
        codigo: 'TEF_COMPROVANTE_2VIA_AUSENTE',
        comprovanteCliente: null,
        comprovanteLoja: null,
        vias: { cliente: temCliente, loja: false },
        dllChamada: false,
        origem: 'persistencia_local',
        transacaoId
      });
    }
    return wrap({
      ...criarRespostaReimpressao({
        sucesso: true,
        suportado: true,
        tipo: t,
        comprovante: vias.loja,
        mensagem: 'Segunda via (lojista) recuperada da persistência local.',
        modo
      }),
      comprovanteCliente: null,
      comprovanteLoja: vias.loja,
      vias: { cliente: temCliente, loja: true },
      dllChamada: false,
      origem: 'persistencia_local',
      transacaoId
    });
  }

  // todos
  if (!temCliente && !temLoja) {
    return wrap({
      ...criarRespostaReimpressao({
        sucesso: false,
        suportado: true,
        tipo: t,
        mensagem: 'Nenhuma via de comprovante disponível para esta transação.',
        modo
      }),
      codigo: 'TEF_COMPROVANTES_AUSENTES',
      comprovanteCliente: null,
      comprovanteLoja: null,
      vias: { cliente: false, loja: false },
      dllChamada: false,
      origem: 'persistencia_local',
      transacaoId
    });
  }
  if (!temCliente) {
    return wrap({
      ...criarRespostaReimpressao({
        sucesso: false,
        suportado: true,
        tipo: t,
        mensagem: 'Reimpressão de todas as vias indisponível: falta a primeira via (portador).',
        modo
      }),
      codigo: 'TEF_COMPROVANTE_1VIA_AUSENTE',
      comprovanteCliente: null,
      comprovanteLoja: vias.loja,
      vias: { cliente: false, loja: true },
      dllChamada: false,
      origem: 'persistencia_local',
      transacaoId
    });
  }
  if (!temLoja) {
    return wrap({
      ...criarRespostaReimpressao({
        sucesso: false,
        suportado: true,
        tipo: t,
        mensagem: 'Reimpressão de todas as vias indisponível: falta a segunda via (lojista).',
        modo
      }),
      codigo: 'TEF_COMPROVANTE_2VIA_AUSENTE',
      comprovanteCliente: vias.cliente,
      comprovanteLoja: null,
      vias: { cliente: true, loja: false },
      dllChamada: false,
      origem: 'persistencia_local',
      transacaoId
    });
  }

  return wrap({
    ...criarRespostaReimpressao({
      sucesso: true,
      suportado: true,
      tipo: t,
      comprovante: `${vias.cliente}\n\n${vias.loja}`,
      mensagem: 'Primeira e segunda vias recuperadas da persistência local.',
      modo
    }),
    comprovanteCliente: vias.cliente,
    comprovanteLoja: vias.loja,
    vias: { cliente: true, loja: true },
    dllChamada: false,
    origem: 'persistencia_local',
    transacaoId
  });
}

module.exports = {
  TIPOS,
  descriptografarCampoComprovante,
  extrairViasDaLinha,
  montarIdentificacaoReimpressao,
  aplicarClassificacaoSemanticaVias,
  montarRespostaReimpressaoLocal
};
