'use strict';

/**
 * CG-FISCAL-01 — Cadastro / status / substituição / validação de CSC NFC-e.
 * Homologação e produção são independentes. Tokens nunca retornam em claro na API.
 */

const { setConfiguracao, getConfiguracoesRaw } = require('./configService');
const {
  chaveDisponivel,
  criptografarTokenCsc,
  eCiphertextCsc,
  resolverTokenEmClaro
} = require('./cscCrypto');

const AMBIENTES = Object.freeze({
  producao: Object.freeze({
    nome: 'producao',
    chaveId: 'fiscal_id_csc',
    chaveToken: 'fiscal_token_csc',
    chaveMeta: 'fiscal_csc_meta_producao'
  }),
  homologacao: Object.freeze({
    nome: 'homologacao',
    chaveId: 'fiscal_id_csc_homologacao',
    chaveToken: 'fiscal_token_csc_homologacao',
    chaveMeta: 'fiscal_csc_meta_homologacao'
  })
});

const STATUS = Object.freeze({
  NAO_CADASTRADO: 'nao_cadastrado',
  CADASTRADO: 'cadastrado',
  PENDENTE_VALIDACAO: 'pendente_validacao',
  VALIDADO: 'validado',
  ERRO: 'erro'
});

function criarErro(code, message, status = 400) {
  const error = new Error(message);
  error.code = code;
  error.status = status;
  return error;
}

function normalizarAmbiente(ambiente) {
  const key = String(ambiente || '').trim().toLowerCase();
  if (key === 'producao' || key === 'produção' || key === '1') return AMBIENTES.producao;
  if (key === 'homologacao' || key === 'homologação' || key === '2') return AMBIENTES.homologacao;
  throw criarErro('FISCAL_CSC_AMBIENTE_INVALIDO', 'Ambiente CSC deve ser producao ou homologacao.');
}

function normalizarIdCsc(idCsc) {
  const id = String(idCsc == null ? '' : idCsc).trim();
  if (!id) throw criarErro('FISCAL_CSC_ID_VAZIO', 'ID CSC é obrigatório.');
  if (!/^\d{1,6}$/.test(id)) {
    throw criarErro('FISCAL_CSC_ID_INVALIDO', 'ID CSC deve conter apenas dígitos (1 a 6 caracteres).');
  }
  return id;
}

function normalizarToken(token) {
  const t = String(token == null ? '' : token).trim();
  if (!t) throw criarErro('FISCAL_CSC_TOKEN_VAZIO', 'Token CSC é obrigatório.');
  if (t.length < 8 || t.length > 128) {
    throw criarErro('FISCAL_CSC_TOKEN_INVALIDO', 'Token CSC com tamanho inválido.');
  }
  return t;
}

function parseMeta(raw) {
  if (!raw) {
    return {
      status: STATUS.NAO_CADASTRADO,
      atualizadoEm: null,
      atualizadoPor: null,
      validadoEm: null,
      mensagemErro: null
    };
  }
  try {
    const obj = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return {
      status: obj.status || STATUS.NAO_CADASTRADO,
      atualizadoEm: obj.atualizadoEm || null,
      atualizadoPor: obj.atualizadoPor || null,
      validadoEm: obj.validadoEm || null,
      mensagemErro: obj.mensagemErro || null
    };
  } catch (_) {
    return {
      status: STATUS.ERRO,
      atualizadoEm: null,
      atualizadoPor: null,
      validadoEm: null,
      mensagemErro: 'Metadados CSC corrompidos'
    };
  }
}

async function lerMapaCsc() {
  const getRaw = typeof getConfiguracoesRaw === 'function'
    ? getConfiguracoesRaw
    : async (chaves) => {
      const db = require('../../database');
      return new Promise((resolve, reject) => {
        const placeholders = chaves.map(() => '?').join(',');
        db.all(
          `SELECT chave, valor FROM configuracoes WHERE chave IN (${placeholders})`,
          chaves,
          (err, rows) => {
            if (err) return reject(err);
            const map = {};
            (rows || []).forEach((row) => { map[row.chave] = row.valor; });
            resolve(map);
          }
        );
      });
    };

  return getRaw([
    AMBIENTES.producao.chaveId,
    AMBIENTES.producao.chaveToken,
    AMBIENTES.producao.chaveMeta,
    AMBIENTES.homologacao.chaveId,
    AMBIENTES.homologacao.chaveToken,
    AMBIENTES.homologacao.chaveMeta
  ]);
}

function mascararId(id) {
  if (!id) return null;
  const s = String(id);
  if (s.length <= 2) return '**';
  return `${'*'.repeat(Math.max(0, s.length - 2))}${s.slice(-2)}`;
}

function resumirAmbiente(def, mapa) {
  const id = (mapa[def.chaveId] || '').trim();
  const tokenRaw = mapa[def.chaveToken] || '';
  const meta = parseMeta(mapa[def.chaveMeta]);
  const tokenPresente = Boolean(tokenRaw && String(tokenRaw).trim());
  const tokenCriptografado = eCiphertextCsc(tokenRaw);
  let status = meta.status;
  if (!id && !tokenPresente) status = STATUS.NAO_CADASTRADO;
  else if (tokenPresente && (status === STATUS.NAO_CADASTRADO || !status)) {
    status = tokenCriptografado ? STATUS.CADASTRADO : STATUS.PENDENTE_VALIDACAO;
  }

  return {
    ambiente: def.nome,
    status,
    cadastrado: Boolean(id && tokenPresente),
    idCscInformado: Boolean(id),
    idCscMascarado: id ? mascararId(id) : null,
    tokenPresente,
    tokenCriptografado,
    atualizadoEm: meta.atualizadoEm,
    atualizadoPor: meta.atualizadoPor,
    validadoEm: meta.validadoEm,
    mensagemErro: status === STATUS.ERRO ? meta.mensagemErro : null
    // NUNCA incluir token
  };
}

async function obterStatusCsc() {
  const mapa = await lerMapaCsc();
  const crypto = chaveDisponivel();
  return {
    criptografia: {
      disponivel: crypto.ok === true,
      codigo: crypto.ok ? null : crypto.code,
      // sem detalhes de chave
    },
    producao: resumirAmbiente(AMBIENTES.producao, mapa),
    homologacao: resumirAmbiente(AMBIENTES.homologacao, mapa)
  };
}

async function salvarMeta(def, meta) {
  await setConfiguracao(
    def.chaveMeta,
    JSON.stringify(meta),
    'json',
    `Metadados CSC ${def.nome}`
  );
}

/**
 * Cadastra ou substitui CSC de um ambiente.
 * @param {{ ambiente, idCsc, token, operador, substituir? }}
 */
async function cadastrarOuSubstituirCsc({
  ambiente,
  idCsc,
  token,
  operador = null,
  substituir = false
} = {}) {
  const def = normalizarAmbiente(ambiente);
  const id = normalizarIdCsc(idCsc);
  const tokenClaro = normalizarToken(token);

  const crypto = chaveDisponivel();
  if (!crypto.ok) {
    throw criarErro(
      crypto.code || 'FISCAL_CSC_CRYPTO_KEY_UNAVAILABLE',
      crypto.message || 'Chave criptográfica indisponível.',
      503
    );
  }

  const mapa = await lerMapaCsc();
  const jaExiste = Boolean((mapa[def.chaveId] || '').trim() && (mapa[def.chaveToken] || '').trim());
  if (jaExiste && !substituir) {
    throw criarErro(
      'FISCAL_CSC_JA_CADASTRADO',
      `CSC de ${def.nome} já cadastrado. Use substituição.`,
      409
    );
  }
  if (!jaExiste && substituir) {
    throw criarErro(
      'FISCAL_CSC_NAO_CADASTRADO',
      `CSC de ${def.nome} ainda não cadastrado. Use cadastro.`,
      404
    );
  }

  // Isolamento: nunca copiar token do outro ambiente
  const outro = def.nome === 'producao' ? AMBIENTES.homologacao : AMBIENTES.producao;
  const tokenOutro = mapa[outro.chaveToken] || '';
  if (tokenOutro && eCiphertextCsc(tokenOutro)) {
    try {
      const claroOutro = resolverTokenEmClaro(tokenOutro);
      if (claroOutro && claroOutro === tokenClaro) {
        throw criarErro(
          'FISCAL_CSC_TOKEN_CRUZADO',
          'Token idêntico ao do outro ambiente não é permitido. Homologação e produção devem ser independentes.'
        );
      }
    } catch (error) {
      if (error.code === 'FISCAL_CSC_TOKEN_CRUZADO') throw error;
      // se não descriptografa o outro, segue
    }
  } else if (tokenOutro && String(tokenOutro).trim() === tokenClaro) {
    throw criarErro(
      'FISCAL_CSC_TOKEN_CRUZADO',
      'Token idêntico ao do outro ambiente não é permitido. Homologação e produção devem ser independentes.'
    );
  }

  const ciphertext = criptografarTokenCsc(tokenClaro);
  const agora = new Date().toISOString();
  const responsavel = operador
    ? String(operador).slice(0, 120)
    : null;

  await setConfiguracao(def.chaveId, id, 'string', `ID CSC ${def.nome}`);
  await setConfiguracao(def.chaveToken, ciphertext, 'secret', `Token CSC ${def.nome} (AES-GCM)`);
  await salvarMeta(def, {
    status: STATUS.PENDENTE_VALIDACAO,
    atualizadoEm: agora,
    atualizadoPor: responsavel,
    validadoEm: null,
    mensagemErro: null,
    operacao: substituir ? 'substituicao' : 'cadastro'
  });

  return {
    ok: true,
    ambiente: def.nome,
    operacao: substituir ? 'substituicao' : 'cadastro',
    status: STATUS.PENDENTE_VALIDACAO,
    atualizadoEm: agora,
    atualizadoPor: responsavel
  };
}

/**
 * Validação efetiva local: descriptografa, confere id/token, marca VALIDADO.
 * Não transmite à SEFAZ.
 */
async function validarCsc({ ambiente, operador = null } = {}) {
  const def = normalizarAmbiente(ambiente);
  const crypto = chaveDisponivel();
  if (!crypto.ok) {
    throw criarErro(crypto.code, crypto.message, 503);
  }

  const mapa = await lerMapaCsc();
  const id = (mapa[def.chaveId] || '').trim();
  const tokenRaw = mapa[def.chaveToken] || '';
  if (!id || !tokenRaw) {
    await salvarMeta(def, {
      ...parseMeta(mapa[def.chaveMeta]),
      status: STATUS.ERRO,
      mensagemErro: 'CSC não cadastrado',
      atualizadoEm: new Date().toISOString(),
      atualizadoPor: operador || null
    });
    throw criarErro('FISCAL_CSC_NAO_CADASTRADO', `CSC de ${def.nome} não cadastrado.`, 404);
  }

  try {
    normalizarIdCsc(id);
    const claro = resolverTokenEmClaro(tokenRaw);
    normalizarToken(claro);

    // Re-criptografa se legado plaintext
    if (!eCiphertextCsc(tokenRaw)) {
      const cipher = criptografarTokenCsc(claro);
      await setConfiguracao(def.chaveToken, cipher, 'secret', `Token CSC ${def.nome} (AES-GCM)`);
    }

    const agora = new Date().toISOString();
    await salvarMeta(def, {
      status: STATUS.VALIDADO,
      atualizadoEm: parseMeta(mapa[def.chaveMeta]).atualizadoEm || agora,
      atualizadoPor: parseMeta(mapa[def.chaveMeta]).atualizadoPor || operador || null,
      validadoEm: agora,
      mensagemErro: null,
      validadoPor: operador || null
    });

    return {
      ok: true,
      ambiente: def.nome,
      status: STATUS.VALIDADO,
      validadoEm: agora
    };
  } catch (error) {
    await salvarMeta(def, {
      ...parseMeta(mapa[def.chaveMeta]),
      status: STATUS.ERRO,
      mensagemErro: error.message || 'Falha na validação',
      atualizadoEm: new Date().toISOString(),
      atualizadoPor: operador || null
    });
    throw error;
  }
}

/**
 * Obtém pares em claro para emissão interna (servidor). Nunca expor via HTTP.
 */
async function obterParesCscParaEmissao() {
  const mapa = await lerMapaCsc();
  const prodId = (mapa[AMBIENTES.producao.chaveId] || '').trim();
  const homId = (mapa[AMBIENTES.homologacao.chaveId] || '').trim();
  let prodToken = '';
  let homToken = '';
  try {
    prodToken = resolverTokenEmClaro(mapa[AMBIENTES.producao.chaveToken] || '');
  } catch (_) {
    prodToken = '';
  }
  try {
    homToken = resolverTokenEmClaro(mapa[AMBIENTES.homologacao.chaveToken] || '');
  } catch (_) {
    homToken = '';
  }
  return {
    idCSCProducao: prodId,
    tokenCSCProducao: prodToken,
    idCSCHomologacao: homId,
    tokenCSCHomologacao: homToken
  };
}

module.exports = {
  AMBIENTES,
  STATUS,
  obterStatusCsc,
  cadastrarOuSubstituirCsc,
  validarCsc,
  obterParesCscParaEmissao,
  normalizarAmbiente,
  mascararId
};
