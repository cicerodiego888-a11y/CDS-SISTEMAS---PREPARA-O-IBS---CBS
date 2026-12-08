'use strict';

/**
 * RTC-02 — persistência isolada dos valores RTC por item e por documento.
 *
 * Não recalcula tributos. Não emite XML. Não altera PDV, SEFAZ, pagamentos nem builders.
 * Monetário em centavos inteiros (INTEGER). Alíquotas/redução em escala 4 (INTEGER).
 * natureza = CALCULADO (não é recolhimento).
 *
 * Idempotência:
 * - mesma idempotency_key → devolve o registro existente sem sobrescrever;
 * - mesmo documento com outra chave → rejeita (não sobrescreve fiscal existente).
 */

const { VERSAO_MODULO, MODALIDADE_SUPORTADA } = require('./calcularTributosRtc');
const { aplicarSchemaRtc, TABELAS_RTC } = require('./schema/rtcPersistenciaSchema');

const NATUREZA_CALCULADO = 'CALCULADO';
const DOCUMENTOS_TIPO = Object.freeze({
  VENDA: 'VENDA',
  NFCE: 'NFCE',
  NFE: 'NFE',
  OUTRO: 'OUTRO'
});

class ErroPersistenciaRtc extends Error {
  constructor(codigo, mensagem) {
    super(mensagem);
    this.name = 'ErroPersistenciaRtc';
    this.codigo = codigo;
  }
}

function falhar(codigo, mensagem) {
  throw new ErroPersistenciaRtc(codigo, mensagem);
}

function exigirObjeto(valor, campo) {
  if (valor == null || typeof valor !== 'object' || Array.isArray(valor)) {
    falhar('ENTRADA_INVALIDA', `${campo} deve ser um objeto explícito.`);
  }
}

function exigirTexto(valor, campo, pattern, dica) {
  if (typeof valor !== 'string' || !pattern.test(valor)) {
    falhar('PARAMETRO_INVALIDO', `${campo} inválido. ${dica}`);
  }
  return valor;
}

function exigirInteiroPositivo(valor, campo) {
  if (!Number.isInteger(valor) || valor <= 0) {
    falhar('PARAMETRO_INVALIDO', `${campo} deve ser um inteiro positivo.`);
  }
  return valor;
}

/**
 * Converte reais (Number) em centavos INTEGER seguros.
 * Mesma regra do contrato RTC-01: só tolera ruído binário (≤1e-8 na escala);
 * excesso real de casas é rejeitado — nunca arredondado em silêncio.
 * Compatível com a saída pública do módulo de cálculo RTC-01.
 */
function paraCentavos(valor, campo) {
  if (typeof valor !== 'number' || !Number.isFinite(valor)) {
    falhar('PARAMETRO_INVALIDO', `${campo} deve ser número finito em reais.`);
  }
  if (Object.is(valor, -0)) {
    return 0;
  }
  if (valor < 0) {
    falhar('PARAMETRO_INVALIDO', `${campo} não pode ser negativo.`);
  }
  const emCentavos = valor * 100;
  const centavos = Math.round(emCentavos);
  if (!Number.isSafeInteger(centavos)) {
    falhar('PARAMETRO_INVALIDO', `${campo} excede a faixa segura de centavos.`);
  }
  // 1e-8 cobre ruído binário (ex.: 0.1+0.2) e rejeita meia unidade (ex.: 1.005 → 0.5).
  if (Math.abs(emCentavos - centavos) > 1e-8) {
    falhar(
      'PARAMETRO_INVALIDO',
      `${campo} deve ter no máximo 2 casas decimais; arredondamento silencioso não é permitido.`
    );
  }
  return centavos;
}

// Códigos estendidos do SQLite (node:sqlite expõe em erro.errcode).
const SQLITE_CONSTRAINT_PRIMARYKEY = 1555;
const SQLITE_CONSTRAINT_UNIQUE = 2067;

/**
 * Classifica apenas conflitos de unicidade / chave primária.
 * Não trata CHECK, NOT NULL, FOREIGN KEY nem SQLITE_CONSTRAINT genérico.
 */
function ehErroUnicidadeSqlite(erro) {
  if (!erro) return false;
  const msg = String(erro.message || erro || '');
  const errcode = Number(erro.errcode);
  const codigo = String(erro.code || '');

  if (errcode === SQLITE_CONSTRAINT_UNIQUE || errcode === SQLITE_CONSTRAINT_PRIMARYKEY) {
    return true;
  }
  if (
    codigo === 'SQLITE_CONSTRAINT_UNIQUE'
    || codigo === 'SQLITE_CONSTRAINT_PRIMARYKEY'
  ) {
    return true;
  }
  // Mensagem comprovadamente de UNIQUE (inclui PK reportada como UNIQUE pelo SQLite).
  if (/UNIQUE constraint failed/i.test(msg)) {
    return true;
  }
  return false;
}

/**
 * Após conflito de unicidade (ou leitura prévia): reutiliza só se a chave
 * corresponder ao mesmo documento; caso contrário rejeita.
 */
function reutilizarSeCompativel(db, idempotencyKey, documentoTipo, documentoRefId) {
  const porChave = obterPorIdempotency(db, idempotencyKey);
  if (porChave) {
    if (
      String(porChave.documento_tipo) !== String(documentoTipo)
      || Number(porChave.documento_ref_id) !== Number(documentoRefId)
    ) {
      falhar(
        'IDEMPOTENCY_CONFLITO_DOCUMENTO',
        'idempotencyKey já está vinculada a outro documento. Reutilização rejeitada.'
      );
    }
    return mapearDocumentoPublico(porChave, listarItensLinhas(db, porChave.id));
  }

  const porDoc = obterPorDocumento(db, documentoTipo, documentoRefId);
  if (porDoc) {
    if (String(porDoc.idempotency_key) === String(idempotencyKey)) {
      return mapearDocumentoPublico(porDoc, listarItensLinhas(db, porDoc.id));
    }
    falhar(
      'DOCUMENTO_JA_PERSISTIDO',
      'Já existe persistência RTC para este documento. Sobrescrita não é permitida nesta sprint.'
    );
  }
  return null;
}

/**
 * Converte alíquota/redução (Number, 0–100) em INTEGER na escala 4.
 * Rejeita quinta casa decimal real (ex.: 0.12345) sem arredondar.
 * Aceita ruído binário compatível com a saída RTC-01 (ex.: 12.3456, 0.1*0.1).
 */
function paraEscala4(valor, campo, { obrigatorio = true, permitirNull = false } = {}) {
  if (valor == null || valor === '') {
    if (permitirNull || !obrigatorio) return null;
    falhar('PARAMETRO_AUSENTE', `${campo} é obrigatório.`);
  }
  if (typeof valor !== 'number' || !Number.isFinite(valor)) {
    falhar('PARAMETRO_INVALIDO', `${campo} deve ser número finito.`);
  }
  if (Object.is(valor, -0)) {
    return 0;
  }
  if (valor < 0 || valor > 100) {
    falhar('PARAMETRO_INVALIDO', `${campo} fora do intervalo 0 a 100.`);
  }
  const emEscala = valor * 10000;
  const escala = Math.round(emEscala);
  if (!Number.isSafeInteger(escala)) {
    falhar('PARAMETRO_INVALIDO', `${campo} inválido na escala 4.`);
  }
  // 1e-8 cobre ruído binário (ex.: 12.3456×10000) e rejeita meia unidade (0.5).
  if (Math.abs(emEscala - escala) > 1e-8) {
    falhar(
      'PARAMETRO_INVALIDO',
      `${campo} deve ter no máximo 4 casas decimais; arredondamento silencioso não é permitido.`
    );
  }
  return escala;
}

/** Reconstrói reais a partir de centavos INTEGER/BigInt sem divisão float intermediária. */
function deCentavos(centavos) {
  if (centavos == null) return null;
  let c;
  try {
    c = typeof centavos === 'bigint' ? centavos : BigInt(centavos);
  } catch (_) {
    falhar('PARAMETRO_INVALIDO', 'centavos inválidos na reconstrução pública.');
  }
  const negativo = c < 0n;
  const abs = negativo ? -c : c;
  const reais = abs / 100n;
  const frac = abs % 100n;
  return Number(`${negativo ? '-' : ''}${reais.toString()}.${frac.toString().padStart(2, '0')}`);
}

/** Reconstrói alíquota/redução a partir da escala 4 INTEGER/BigInt (borda pública). */
function deEscala4(escala) {
  if (escala == null) return null;
  let n;
  try {
    n = typeof escala === 'bigint' ? escala : BigInt(escala);
  } catch (_) {
    falhar('PARAMETRO_INVALIDO', 'escala 4 inválida na reconstrução pública.');
  }
  const negativo = n < 0n;
  const abs = negativo ? -n : n;
  const inteiro = abs / 10000n;
  const frac = abs % 10000n;
  return Number(`${negativo ? '-' : ''}${inteiro.toString()}.${frac.toString().padStart(4, '0')}`);
}

function prepararItem(item, indice) {
  exigirObjeto(item, `itens[${indice}]`);
  const cstIbsCbs = exigirTexto(item.cstIbsCbs, `itens[${indice}].cstIbsCbs`, /^\d{3}$/, 'Use 3 dígitos.');
  const cClassTrib = exigirTexto(item.cClassTrib, `itens[${indice}].cClassTrib`, /^\d{6}$/, 'Use 6 dígitos.');
  const parametrosVersao = exigirTexto(
    item.parametrosVersao,
    `itens[${indice}].parametrosVersao`,
    /^[A-Za-z0-9._:-]{1,80}$/,
    'Identificador de 1 a 80 caracteres.'
  );
  const versaoModulo = exigirTexto(
    item.versaoModulo || VERSAO_MODULO,
    `itens[${indice}].versaoModulo`,
    /^RTC-\d+$/,
    'Informe a versão do módulo RTC.'
  );

  const ibsUf = paraCentavos(item.ibsUf, `itens[${indice}].ibsUf`);
  const ibsMunicipio = paraCentavos(item.ibsMunicipio, `itens[${indice}].ibsMunicipio`);
  const ibsTotal = paraCentavos(item.ibsTotal, `itens[${indice}].ibsTotal`);
  const cbs = paraCentavos(item.cbs, `itens[${indice}].cbs`);
  if (ibsUf + ibsMunicipio !== ibsTotal) {
    falhar(
      'INTEGRIDADE_ITEM',
      `itens[${indice}]: ibsTotal deve ser a soma de ibsUf e ibsMunicipio.`
    );
  }

  exigirObjeto(item.is, `itens[${indice}].is`);
  const isAplicavel = item.is.aplicavel === true;
  let isCampos = {
    is_aplicavel: 0,
    is_cst: null,
    is_c_class_trib: null,
    is_base_informada_centavos: null,
    is_reducao_base_escala4: null,
    is_base_utilizada_centavos: null,
    is_aliquota_escala4: null,
    is_valor_centavos: null
  };
  let isValorCentavos = 0;
  if (isAplicavel) {
    isValorCentavos = paraCentavos(item.is.valor, `itens[${indice}].is.valor`);
    isCampos = {
      is_aplicavel: 1,
      is_cst: exigirTexto(item.is.cstIs, `itens[${indice}].is.cstIs`, /^\d{3}$/, 'Use 3 dígitos.'),
      is_c_class_trib: exigirTexto(
        item.is.cClassTribIs,
        `itens[${indice}].is.cClassTribIs`,
        /^\d{6}$/,
        'Use 6 dígitos.'
      ),
      is_base_informada_centavos: paraCentavos(
        item.is.baseCalculoInformada,
        `itens[${indice}].is.baseCalculoInformada`
      ),
      is_reducao_base_escala4: paraEscala4(
        item.is.reducaoBasePercentual,
        `itens[${indice}].is.reducaoBasePercentual`,
        { obrigatorio: false, permitirNull: true }
      ),
      is_base_utilizada_centavos: paraCentavos(
        item.is.baseCalculoUtilizada,
        `itens[${indice}].is.baseCalculoUtilizada`
      ),
      is_aliquota_escala4: paraEscala4(item.is.aliquota, `itens[${indice}].is.aliquota`),
      is_valor_centavos: isValorCentavos
    };
  } else if (item.is.valor != null) {
    falhar('PARAMETRO_INVALIDO', `itens[${indice}].is: não aplicável não pode ter valor.`);
  }

  return {
    item_ref_id: item.itemRefId == null ? null : exigirInteiroPositivo(item.itemRefId, `itens[${indice}].itemRefId`),
    item_ordem: Number.isInteger(item.itemOrdem) ? item.itemOrdem : indice,
    cst_ibs_cbs: cstIbsCbs,
    c_class_trib: cClassTrib,
    base_calculo_informada_centavos: paraCentavos(
      item.baseCalculoInformada,
      `itens[${indice}].baseCalculoInformada`
    ),
    reducao_base_escala4: paraEscala4(
      item.reducaoBasePercentual,
      `itens[${indice}].reducaoBasePercentual`,
      { obrigatorio: false, permitirNull: true }
    ),
    base_calculo_utilizada_centavos: paraCentavos(
      item.baseCalculoUtilizada,
      `itens[${indice}].baseCalculoUtilizada`
    ),
    aliquota_ibs_uf_escala4: paraEscala4(item.aliquotaIbsUf, `itens[${indice}].aliquotaIbsUf`),
    aliquota_ibs_mun_escala4: paraEscala4(item.aliquotaIbsMun, `itens[${indice}].aliquotaIbsMun`),
    aliquota_cbs_escala4: paraEscala4(item.aliquotaCbs, `itens[${indice}].aliquotaCbs`),
    ibs_uf_centavos: ibsUf,
    ibs_municipio_centavos: ibsMunicipio,
    ibs_total_centavos: ibsTotal,
    cbs_centavos: cbs,
    ...isCampos,
    isValorCentavos,
    parametros_versao: parametrosVersao,
    versao_modulo: versaoModulo,
    natureza: NATUREZA_CALCULADO
  };
}

function mapearItemPublico(linha) {
  const isAplicavel = Number(linha.is_aplicavel) === 1;
  return {
    id: linha.id,
    rtcDocumentoId: linha.rtc_documento_id,
    itemRefId: linha.item_ref_id,
    itemOrdem: linha.item_ordem,
    cstIbsCbs: linha.cst_ibs_cbs,
    cClassTrib: linha.c_class_trib,
    baseCalculoInformada: deCentavos(linha.base_calculo_informada_centavos),
    reducaoBasePercentual: deEscala4(linha.reducao_base_escala4),
    baseCalculoUtilizada: deCentavos(linha.base_calculo_utilizada_centavos),
    aliquotaIbsUf: deEscala4(linha.aliquota_ibs_uf_escala4),
    aliquotaIbsMun: deEscala4(linha.aliquota_ibs_mun_escala4),
    aliquotaCbs: deEscala4(linha.aliquota_cbs_escala4),
    ibsUf: deCentavos(linha.ibs_uf_centavos),
    ibsMunicipio: deCentavos(linha.ibs_municipio_centavos),
    ibsTotal: deCentavos(linha.ibs_total_centavos),
    cbs: deCentavos(linha.cbs_centavos),
    is: isAplicavel
      ? {
        aplicavel: true,
        cstIs: linha.is_cst,
        cClassTribIs: linha.is_c_class_trib,
        baseCalculoInformada: deCentavos(linha.is_base_informada_centavos),
        reducaoBasePercentual: deEscala4(linha.is_reducao_base_escala4),
        baseCalculoUtilizada: deCentavos(linha.is_base_utilizada_centavos),
        aliquota: deEscala4(linha.is_aliquota_escala4),
        valor: deCentavos(linha.is_valor_centavos)
      }
      : { aplicavel: false, valor: null },
    parametrosVersao: linha.parametros_versao,
    versaoModulo: linha.versao_modulo,
    natureza: linha.natureza
  };
}

function mapearDocumentoPublico(linha, itens = []) {
  const isAplicavel = Number(linha.is_aplicavel) === 1;
  return {
    id: linha.id,
    documentoTipo: linha.documento_tipo,
    documentoRefId: linha.documento_ref_id,
    vendaId: linha.venda_id,
    idempotencyKey: linha.idempotency_key,
    parametrosVersao: linha.parametros_versao,
    versaoModulo: linha.versao_modulo,
    modalidade: linha.modalidade,
    natureza: linha.natureza,
    totais: {
      baseCalculo: deCentavos(linha.base_calculo_total_centavos),
      ibsUf: deCentavos(linha.ibs_uf_total_centavos),
      ibsMunicipio: deCentavos(linha.ibs_municipio_total_centavos),
      ibsTotal: deCentavos(linha.ibs_total_centavos),
      cbs: deCentavos(linha.cbs_total_centavos),
      isAplicavel,
      is: isAplicavel ? deCentavos(linha.is_total_centavos) : null,
      totalRtc: deCentavos(linha.total_rtc_centavos)
    },
    itens: itens.map(mapearItemPublico),
    criadoEm: linha.criado_em,
    atualizadoEm: linha.atualizado_em
  };
}

function obterPorIdempotency(db, chave) {
  return db.prepare(
    `SELECT * FROM rtc_documentos WHERE idempotency_key = ? LIMIT 1`
  ).get(chave) || null;
}

function obterPorDocumento(db, documentoTipo, documentoRefId) {
  return db.prepare(
    `SELECT * FROM rtc_documentos WHERE documento_tipo = ? AND documento_ref_id = ? LIMIT 1`
  ).get(documentoTipo, documentoRefId) || null;
}

function listarItensLinhas(db, rtcDocumentoId) {
  return db.prepare(
    `SELECT * FROM rtc_itens WHERE rtc_documento_id = ? ORDER BY item_ordem ASC, id ASC`
  ).all(rtcDocumentoId);
}

function consultarDocumentoRtc(db, criterio = {}) {
  if (!db) falhar('ENTRADA_INVALIDA', 'Banco é obrigatório.');
  let linha = null;
  if (criterio.id != null) {
    linha = db.prepare(`SELECT * FROM rtc_documentos WHERE id = ? LIMIT 1`).get(criterio.id) || null;
  } else if (criterio.idempotencyKey) {
    linha = obterPorIdempotency(db, criterio.idempotencyKey);
  } else if (criterio.documentoTipo && criterio.documentoRefId != null) {
    linha = obterPorDocumento(db, criterio.documentoTipo, criterio.documentoRefId);
  } else {
    falhar('PARAMETRO_AUSENTE', 'Informe id, idempotencyKey ou documentoTipo+documentoRefId.');
  }
  if (!linha) return null;
  return mapearDocumentoPublico(linha, listarItensLinhas(db, linha.id));
}

/**
 * Grava documento RTC + itens. Não sobrescreve registros existentes.
 * @returns {{ criado: boolean, reutilizado: boolean, documento: object }}
 */
function gravarDocumentoRtc(db, entrada) {
  if (!db) falhar('ENTRADA_INVALIDA', 'Banco é obrigatório.');
  exigirObjeto(entrada, 'entrada');

  const idempotencyKey = exigirTexto(
    entrada.idempotencyKey,
    'idempotencyKey',
    /^[A-Za-z0-9._:-]{8,120}$/,
    'Use 8 a 120 caracteres seguros.'
  );
  const documentoTipo = exigirTexto(
    entrada.documentoTipo,
    'documentoTipo',
    /^(VENDA|NFCE|NFE|OUTRO)$/,
    'Use VENDA, NFCE, NFE ou OUTRO.'
  );
  const documentoRefId = exigirInteiroPositivo(entrada.documentoRefId, 'documentoRefId');

  const reusoPrevio = reutilizarSeCompativel(db, idempotencyKey, documentoTipo, documentoRefId);
  if (reusoPrevio) {
    return {
      criado: false,
      reutilizado: true,
      documento: reusoPrevio
    };
  }

  const parametrosVersao = exigirTexto(
    entrada.parametrosVersao,
    'parametrosVersao',
    /^[A-Za-z0-9._:-]{1,80}$/,
    'Identificador de 1 a 80 caracteres.'
  );
  const versaoModulo = exigirTexto(
    entrada.versaoModulo || VERSAO_MODULO,
    'versaoModulo',
    /^RTC-\d+$/,
    'Informe a versão do módulo RTC.'
  );
  const modalidade = entrada.modalidade || MODALIDADE_SUPORTADA;
  if (modalidade !== MODALIDADE_SUPORTADA) {
    falhar('MODALIDADE_NAO_SUPORTADA', `modalidade deve ser ${MODALIDADE_SUPORTADA}.`);
  }

  exigirObjeto(entrada.totais, 'totais');
  if (!Array.isArray(entrada.itens) || entrada.itens.length === 0) {
    falhar('PARAMETRO_AUSENTE', 'itens deve ser uma lista não vazia.');
  }

  const totais = {
    base_calculo_total_centavos: paraCentavos(entrada.totais.baseCalculo, 'totais.baseCalculo'),
    ibs_uf_total_centavos: paraCentavos(entrada.totais.ibsUf, 'totais.ibsUf'),
    ibs_municipio_total_centavos: paraCentavos(entrada.totais.ibsMunicipio, 'totais.ibsMunicipio'),
    ibs_total_centavos: paraCentavos(entrada.totais.ibsTotal, 'totais.ibsTotal'),
    cbs_total_centavos: paraCentavos(entrada.totais.cbs, 'totais.cbs'),
    is_aplicavel: entrada.totais.isAplicavel === true ? 1 : 0,
    is_total_centavos: null,
    total_rtc_centavos: paraCentavos(entrada.totais.totalRtc, 'totais.totalRtc')
  };

  if (totais.ibs_uf_total_centavos + totais.ibs_municipio_total_centavos !== totais.ibs_total_centavos) {
    falhar('INTEGRIDADE_DOCUMENTO', 'totais.ibsTotal deve ser a soma de ibsUf e ibsMunicipio.');
  }

  if (totais.is_aplicavel) {
    totais.is_total_centavos = paraCentavos(entrada.totais.is, 'totais.is');
  } else if (entrada.totais.is != null) {
    falhar('PARAMETRO_INVALIDO', 'totais.is deve ser null quando IS não é aplicável.');
  }

  const isEsperado = totais.is_aplicavel ? totais.is_total_centavos : 0;
  if (totais.ibs_total_centavos + totais.cbs_total_centavos + isEsperado !== totais.total_rtc_centavos) {
    falhar(
      'INTEGRIDADE_DOCUMENTO',
      'totais.totalRtc deve ser a soma de ibsTotal + cbs + is (quando aplicável).'
    );
  }

  const itensPrep = entrada.itens.map((item, indice) => prepararItem(item, indice));

  const soma = itensPrep.reduce(
    (acc, item) => {
      acc.base += item.base_calculo_utilizada_centavos;
      acc.ibsUf += item.ibs_uf_centavos;
      acc.ibsMun += item.ibs_municipio_centavos;
      acc.ibs += item.ibs_total_centavos;
      acc.cbs += item.cbs_centavos;
      acc.is += item.is_aplicavel ? item.isValorCentavos : 0;
      return acc;
    },
    { base: 0, ibsUf: 0, ibsMun: 0, ibs: 0, cbs: 0, is: 0 }
  );

  if (soma.base !== totais.base_calculo_total_centavos
    || soma.ibsUf !== totais.ibs_uf_total_centavos
    || soma.ibsMun !== totais.ibs_municipio_total_centavos
    || soma.ibs !== totais.ibs_total_centavos
    || soma.cbs !== totais.cbs_total_centavos
    || soma.is !== isEsperado) {
    falhar(
      'INTEGRIDADE_ITENS_DOCUMENTO',
      'Soma dos itens (base utilizada, IBS, CBS e IS) não confere com os totais do documento. Persistência rejeitada.'
    );
  }

  const vendaId = entrada.vendaId == null ? null : exigirInteiroPositivo(entrada.vendaId, 'vendaId');

  const inserirDoc = db.prepare(`
    INSERT INTO rtc_documentos (
      documento_tipo, documento_ref_id, venda_id, idempotency_key,
      parametros_versao, versao_modulo, modalidade,
      base_calculo_total_centavos, ibs_uf_total_centavos, ibs_municipio_total_centavos,
      ibs_total_centavos, cbs_total_centavos, is_aplicavel, is_total_centavos,
      total_rtc_centavos, natureza
    ) VALUES (
      @documento_tipo, @documento_ref_id, @venda_id, @idempotency_key,
      @parametros_versao, @versao_modulo, @modalidade,
      @base_calculo_total_centavos, @ibs_uf_total_centavos, @ibs_municipio_total_centavos,
      @ibs_total_centavos, @cbs_total_centavos, @is_aplicavel, @is_total_centavos,
      @total_rtc_centavos, @natureza
    )
  `);

  const inserirItem = db.prepare(`
    INSERT INTO rtc_itens (
      rtc_documento_id, item_ref_id, item_ordem, cst_ibs_cbs, c_class_trib,
      base_calculo_informada_centavos, reducao_base_escala4, base_calculo_utilizada_centavos,
      aliquota_ibs_uf_escala4, aliquota_ibs_mun_escala4, aliquota_cbs_escala4,
      ibs_uf_centavos, ibs_municipio_centavos, ibs_total_centavos, cbs_centavos,
      is_aplicavel, is_cst, is_c_class_trib, is_base_informada_centavos, is_reducao_base_escala4,
      is_base_utilizada_centavos, is_aliquota_escala4, is_valor_centavos,
      parametros_versao, versao_modulo, natureza
    ) VALUES (
      @rtc_documento_id, @item_ref_id, @item_ordem, @cst_ibs_cbs, @c_class_trib,
      @base_calculo_informada_centavos, @reducao_base_escala4, @base_calculo_utilizada_centavos,
      @aliquota_ibs_uf_escala4, @aliquota_ibs_mun_escala4, @aliquota_cbs_escala4,
      @ibs_uf_centavos, @ibs_municipio_centavos, @ibs_total_centavos, @cbs_centavos,
      @is_aplicavel, @is_cst, @is_c_class_trib, @is_base_informada_centavos, @is_reducao_base_escala4,
      @is_base_utilizada_centavos, @is_aliquota_escala4, @is_valor_centavos,
      @parametros_versao, @versao_modulo, @natureza
    )
  `);

  // DatabaseSync deste runtime não expõe db.transaction(); usar BEGIN IMMEDIATE.
  // Em corrida: UNIQUE → rollback → reutilizar somente se for o mesmo documento.
  db.exec('BEGIN IMMEDIATE');
  let id;
  try {
    const reusoNaTx = reutilizarSeCompativel(db, idempotencyKey, documentoTipo, documentoRefId);
    if (reusoNaTx) {
      db.exec('COMMIT');
      return {
        criado: false,
        reutilizado: true,
        documento: reusoNaTx
      };
    }

    const info = inserirDoc.run({
      documento_tipo: documentoTipo,
      documento_ref_id: documentoRefId,
      venda_id: vendaId,
      idempotency_key: idempotencyKey,
      parametros_versao: parametrosVersao,
      versao_modulo: versaoModulo,
      modalidade,
      ...totais,
      natureza: NATUREZA_CALCULADO
    });
    id = Number(info.lastInsertRowid);
    for (const item of itensPrep) {
      const { isValorCentavos, ...resto } = item;
      inserirItem.run({
        rtc_documento_id: id,
        ...resto
      });
    }
    db.exec('COMMIT');
  } catch (erro) {
    try { db.exec('ROLLBACK'); } catch (_) { /* ignore */ }
    if (ehErroUnicidadeSqlite(erro)) {
      const reuso = reutilizarSeCompativel(db, idempotencyKey, documentoTipo, documentoRefId);
      if (reuso) {
        return {
          criado: false,
          reutilizado: true,
          documento: reuso
        };
      }
      falhar(
        'CONFLITO_PERSISTENCIA',
        'Conflito de unicidade sem registro compatível para reutilização.'
      );
    }
    throw erro;
  }

  return {
    criado: true,
    reutilizado: false,
    documento: consultarDocumentoRtc(db, { id })
  };
}

module.exports = {
  NATUREZA_CALCULADO,
  DOCUMENTOS_TIPO,
  TABELAS_RTC,
  ErroPersistenciaRtc,
  aplicarSchemaRtc,
  gravarDocumentoRtc,
  consultarDocumentoRtc,
  // helpers exportados para testes / auditoria
  _paraCentavos: paraCentavos,
  _deCentavos: deCentavos,
  _paraEscala4: paraEscala4,
  _deEscala4: deEscala4,
  _ehErroUnicidadeSqlite: ehErroUnicidadeSqlite,
  _reutilizarSeCompativel: reutilizarSeCompativel
};
