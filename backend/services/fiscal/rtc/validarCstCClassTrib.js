'use strict';

/**
 * RTC-03B — validador puro de CST IBS/CBS e cClassTrib.
 *
 * Usa exclusivamente o catálogo oficial incorporado em RTC-03A.
 * Não classifica produto e não inventa códigos/associações.
 * Escopo limitado a CST IBS/CBS e cClassTrib desse catálogo.
 */

const fs = require('fs');
const path = require('path');

const VERSAO_MODULO = 'RTC-03B';
const CAMINHO_CATALOGO_PADRAO = path.join(
  __dirname,
  'catalogo',
  'extracao-cst-cclasstrib-v1.71.json'
);

const RE_CST = /^\d{3}$/;
const RE_CCLASSTRIB = /^\d{6}$/;

class ErroValidacaoRtc extends Error {
  constructor(codigo, mensagem, detalhes = undefined) {
    super(mensagem);
    this.name = 'ErroValidacaoRtc';
    this.codigo = codigo;
    if (detalhes !== undefined) this.detalhes = detalhes;
  }
}

function falhar(codigo, mensagem, detalhes) {
  throw new ErroValidacaoRtc(codigo, mensagem, detalhes);
}

function exigirObjeto(valor, campo) {
  if (valor == null || typeof valor !== 'object' || Array.isArray(valor)) {
    falhar('ENTRADA_INVALIDA', `${campo} deve ser um objeto explícito.`);
  }
}

function normalizarCodigo(valor, campo, pattern, dica) {
  if (typeof valor !== 'string') {
    falhar('ENTRADA_INVALIDA', `${campo} deve ser string. ${dica}`);
  }
  const codigo = valor.trim();
  if (!pattern.test(codigo)) {
    falhar('ENTRADA_INVALIDA', `${campo} malformado. ${dica}`);
  }
  return codigo;
}

function indexarCatalogo(bruto) {
  if (bruto == null || typeof bruto !== 'object' || Array.isArray(bruto)) {
    falhar('CATALOGO_INVALIDO', 'Catálogo RTC deve ser um objeto JSON com CST e cClassTrib.');
  }
  if (!Array.isArray(bruto.cst) || !Array.isArray(bruto.cClassTrib)) {
    falhar(
      'CATALOGO_INVALIDO',
      'Catálogo RTC inválido: arrays cst e cClassTrib são obrigatórios.'
    );
  }
  if (bruto.cst.length === 0 || bruto.cClassTrib.length === 0) {
    falhar('CATALOGO_INVALIDO', 'Catálogo RTC inválido: CST ou cClassTrib vazios.');
  }

  const cstPorCodigo = new Map();
  for (const item of bruto.cst) {
    if (!item || typeof item !== 'object' || typeof item.cstIbsCbs !== 'string') {
      falhar('CATALOGO_INVALIDO', 'Catálogo RTC inválido: item CST sem cstIbsCbs.');
    }
    if (!RE_CST.test(item.cstIbsCbs)) {
      falhar('CATALOGO_INVALIDO', `Catálogo RTC inválido: CST fora do formato: ${item.cstIbsCbs}.`);
    }
    if (cstPorCodigo.has(item.cstIbsCbs)) {
      falhar('CATALOGO_INVALIDO', `Catálogo RTC inválido: CST duplicado: ${item.cstIbsCbs}.`);
    }
    cstPorCodigo.set(item.cstIbsCbs, item);
  }

  const cClassPorCodigo = new Map();
  const pares = new Set();
  for (const item of bruto.cClassTrib) {
    if (
      !item ||
      typeof item !== 'object' ||
      typeof item.cstIbsCbs !== 'string' ||
      typeof item.cClassTrib !== 'string'
    ) {
      falhar(
        'CATALOGO_INVALIDO',
        'Catálogo RTC inválido: item cClassTrib sem cstIbsCbs/cClassTrib.'
      );
    }
    if (!RE_CST.test(item.cstIbsCbs) || !RE_CCLASSTRIB.test(item.cClassTrib)) {
      falhar(
        'CATALOGO_INVALIDO',
        `Catálogo RTC inválido: par fora do formato: ${item.cstIbsCbs}/${item.cClassTrib}.`
      );
    }
    if (!cstPorCodigo.has(item.cstIbsCbs)) {
      falhar(
        'CATALOGO_INVALIDO',
        `Catálogo RTC inválido: cClassTrib ${item.cClassTrib} referencia CST ausente ${item.cstIbsCbs}.`
      );
    }
    if (cClassPorCodigo.has(item.cClassTrib)) {
      falhar('CATALOGO_INVALIDO', `Catálogo RTC inválido: cClassTrib duplicado: ${item.cClassTrib}.`);
    }
    cClassPorCodigo.set(item.cClassTrib, item);
    pares.add(`${item.cstIbsCbs}|${item.cClassTrib}`);
  }

  return {
    informeTecnico: typeof bruto.informeTecnico === 'string' ? bruto.informeTecnico : null,
    versao: typeof bruto.versao === 'string' ? bruto.versao : null,
    fonteArquivoOriginal:
      typeof bruto.fonteArquivoOriginal === 'string' ? bruto.fonteArquivoOriginal : null,
    cstPorCodigo,
    cClassPorCodigo,
    pares
  };
}

function lerArquivoCatalogo(caminho) {
  if (!fs.existsSync(caminho)) {
    falhar('CATALOGO_AUSENTE', `Catálogo oficial RTC ausente em: ${caminho}`);
  }
  let texto;
  try {
    texto = fs.readFileSync(caminho, 'utf8');
  } catch (erro) {
    falhar('CATALOGO_AUSENTE', `Falha ao ler catálogo oficial RTC em: ${caminho}`);
  }
  try {
    return JSON.parse(texto);
  } catch {
    falhar('CATALOGO_INVALIDO', `Catálogo oficial RTC não é JSON válido: ${caminho}`);
  }
}

/**
 * Carrega e indexa o catálogo de forma determinística.
 * Aceita caminho explícito ou objeto já carregado (somente para teste/diagnóstico).
 */
function carregarCatalogo(opcoes = {}) {
  exigirObjeto(opcoes, 'opcoes');
  if (Object.prototype.hasOwnProperty.call(opcoes, 'catalogo')) {
    return indexarCatalogo(opcoes.catalogo);
  }
  const caminho =
    typeof opcoes.caminhoCatalogo === 'string' && opcoes.caminhoCatalogo.trim()
      ? opcoes.caminhoCatalogo
      : CAMINHO_CATALOGO_PADRAO;
  return indexarCatalogo(lerArquivoCatalogo(caminho));
}

/**
 * Valida existência e associação de CST IBS/CBS + cClassTrib no catálogo oficial.
 * Não infere classificação de produto.
 */
function validarCstCClassTrib(entrada, opcoes = {}) {
  exigirObjeto(entrada, 'entrada');
  exigirObjeto(opcoes, 'opcoes');

  const catalogo = carregarCatalogo(opcoes);

  const cstIbsCbs = normalizarCodigo(
    entrada.cstIbsCbs,
    'cstIbsCbs',
    RE_CST,
    'Informe exatamente 3 dígitos (ex.: "000").'
  );
  const cClassTrib = normalizarCodigo(
    entrada.cClassTrib,
    'cClassTrib',
    RE_CCLASSTRIB,
    'Informe exatamente 6 dígitos (ex.: "000001").'
  );

  const cstItem = catalogo.cstPorCodigo.get(cstIbsCbs);
  if (!cstItem) {
    falhar('CST_INEXISTENTE', `CST IBS/CBS inexistente no catálogo oficial: ${cstIbsCbs}.`, {
      cstIbsCbs
    });
  }

  const classItem = catalogo.cClassPorCodigo.get(cClassTrib);
  if (!classItem) {
    falhar(
      'CCLASSTRIB_INEXISTENTE',
      `cClassTrib inexistente no catálogo oficial: ${cClassTrib}.`,
      { cClassTrib }
    );
  }

  if (!catalogo.pares.has(`${cstIbsCbs}|${cClassTrib}`)) {
    falhar(
      'PAR_INCOMPATIVEL',
      `cClassTrib ${cClassTrib} não está associado ao CST ${cstIbsCbs} no catálogo oficial.`,
      {
        cstIbsCbs,
        cClassTrib,
        cstDoCatalogo: classItem.cstIbsCbs
      }
    );
  }

  return {
    ok: true,
    versaoModulo: VERSAO_MODULO,
    cstIbsCbs,
    cClassTrib,
    descricaoCst: typeof cstItem.descricao === 'string' ? cstItem.descricao : null,
    nomeCClassTrib: typeof classItem.nome === 'string' ? classItem.nome : null,
    descricaoCClassTrib: typeof classItem.descricao === 'string' ? classItem.descricao : null,
    catalogo: {
      informeTecnico: catalogo.informeTecnico,
      versao: catalogo.versao,
      fonteArquivoOriginal: catalogo.fonteArquivoOriginal
    }
  };
}

module.exports = {
  VERSAO_MODULO,
  CAMINHO_CATALOGO_PADRAO,
  ErroValidacaoRtc,
  carregarCatalogo,
  validarCstCClassTrib
};
