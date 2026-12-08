'use strict';

/**
 * RTC-01 — fundação técnica do cálculo ad valorem de IBS UF, IBS município, CBS e IS.
 *
 * Este módulo não consulta banco, produto, XML nem SEFAZ.
 * Não escolhe alíquota e não declara conformidade fiscal.
 * RTC-04: confere CST IBS/CBS e cClassTrib no catálogo oficial (via RTC-03B) antes de calcular.
 * Não classifica produto nem inventa códigos. A mesma entrada válida produz a mesma saída.
 *
 * Arredondamento em centavos, metade para cima, em inteiros (BigInt).
 * Alíquota e redução aceitam no máximo 4 casas decimais.
 * Entrada Number só é convertida para escala inteira; produtos intermediários não usam float.
 *
 * Fórmulas (somente ad valorem, parâmetros explícitos):
 *   baseUtilizada = baseInformada, se reducaoBasePercentual estiver ausente
 *   baseUtilizada = arredondarCentavos(baseInformada × (1 − reducao/100)), se a redução vier na entrada
 *   componente = arredondarCentavos(baseUtilizada × aliquota/100)
 *   ibsTotal = ibsUf + ibsMunicipio
 *   totalRtc = ibsTotal + cbs + is, e o IS só entra quando aplicavel === true
 */

const { validarCstCClassTrib, ErroValidacaoRtc } = require('./validarCstCClassTrib');

const VERSAO_MODULO = 'RTC-01';
const MODALIDADE_SUPORTADA = 'ad_valorem';
const LIMITACAO =
  'Fundação técnica de cálculo ad valorem. Não aplica tabela legal, regra por cClassTrib, ' +
  'crédito, regime especial, alíquota por unidade, benefício, apuração, compensação nem recolhimento.';

const CHAVES_RAIZ = new Set([
  'cstIbsCbs',
  'cClassTrib',
  'baseCalculo',
  'aliquotaIbsUf',
  'aliquotaIbsMun',
  'aliquotaCbs',
  'reducaoBasePercentual',
  'parametrosVersao',
  'modalidade',
  'is'
]);

const CHAVES_IS = new Set([
  'aplicavel',
  'modalidade',
  'cstIs',
  'cClassTribIs',
  'baseCalculo',
  'aliquota',
  'reducaoBasePercentual'
]);

class ErroContratoRtc extends Error {
  constructor(codigo, mensagem) {
    super(mensagem);
    this.name = 'ErroContratoRtc';
    this.codigo = codigo;
  }
}

function falhar(codigo, mensagem) {
  throw new ErroContratoRtc(codigo, mensagem);
}

function chavesDesconhecidas(objeto, permitidas) {
  return Object.keys(objeto).filter((chave) => !permitidas.has(chave)).sort();
}

function exigirObjeto(valor, campo) {
  if (valor == null || typeof valor !== 'object' || Array.isArray(valor)) {
    falhar('ENTRADA_INVALIDA', `${campo} deve ser um objeto explícito.`);
  }
}

function exigirPresente(objeto, campo) {
  if (!Object.prototype.hasOwnProperty.call(objeto, campo) || objeto[campo] == null || objeto[campo] === '') {
    falhar('PARAMETRO_AUSENTE', `Parâmetro obrigatório ausente: ${campo}. Ausência não é isenção nem alíquota zero.`);
  }
}

function exigirTexto(valor, campo, pattern, descricao) {
  if (typeof valor !== 'string' || !pattern.test(valor)) {
    falhar('PARAMETRO_INVALIDO', `${campo} inválido. ${descricao}`);
  }
  return valor;
}

/**
 * Converte Number de entrada na escala inteira (BigInt).
 * Na faixa do contrato (base ≤ 1e10−0.01, alíquota/redução ≤ 100) o produto
 * abs×10^casas cabe em Number seguro; o arredondamento só tolera ruído binário.
 * Excesso de casas decimais é rejeitado — nunca arredondado em silêncio.
 * Evita epsilon de ponto flutuante e toFixed (half-even), que divergem do contrato.
 */
function paraEscala(valor, casas, campo) {
  const negativo = valor < 0 || Object.is(valor, -0);
  const abs = Math.abs(valor);
  const fator = 10 ** casas;
  const bruto = abs * fator;
  const arredondado = Math.round(bruto);
  if (!Number.isSafeInteger(arredondado)) {
    falhar('PARAMETRO_INVALIDO', `${campo} inválido na escala de ${casas} casas.`);
  }
  // 1e-8 cobre ruído binário (ex.: 12.3456×10000) e rejeita meia unidade (0.5).
  if (Math.abs(bruto - arredondado) > 1e-8) {
    falhar(
      'PARAMETRO_INVALIDO',
      `${campo} excede ${casas} casas decimais e não pode ser arredondado em silêncio.`
    );
  }
  const escalado = BigInt(arredondado);
  return negativo ? -escalado : escalado;
}

/** Number público reconstruído a partir da escala inteira (somente na borda de saída). */
function deEscala(escala, casas) {
  const c = typeof escala === 'bigint' ? escala : BigInt(escala);
  const negativo = c < 0n;
  const abs = negativo ? -c : c;
  const fator = 10n ** BigInt(casas);
  const inteiro = abs / fator;
  const frac = abs % fator;
  return Number(`${negativo ? '-' : ''}${inteiro.toString()}.${frac.toString().padStart(casas, '0')}`);
}

function exigirEscala(valor, campo, { minimo, maximo, casas }) {
  if (typeof valor !== 'number' || !Number.isFinite(valor)) {
    falhar('PARAMETRO_INVALIDO', `${campo} deve ser um número finito informado explicitamente.`);
  }
  if (valor < minimo || valor > maximo) {
    falhar('PARAMETRO_INVALIDO', `${campo} fora do intervalo permitido (${minimo} a ${maximo}).`);
  }
  return paraEscala(valor, casas, campo);
}

function exigirModalidade(valor, campo) {
  if (valor !== MODALIDADE_SUPORTADA) {
    falhar(
      'MODALIDADE_NAO_SUPORTADA',
      `${campo} deve ser "${MODALIDADE_SUPORTADA}". Outras formas (específica, monofásica, crédito, diferimento) não são calculadas nesta fundação.`
    );
  }
}

/** Divisão inteira com arredondamento metade para cima; numerador/denominador em BigInt. */
function dividirMeioParaCima(numerador, denominador) {
  const n = typeof numerador === 'bigint' ? numerador : BigInt(numerador);
  const d = typeof denominador === 'bigint' ? denominador : BigInt(denominador);
  if (d <= 0n) {
    falhar('PARAMETRO_INVALIDO', 'Denominador de arredondamento inválido.');
  }
  if (n < 0n) {
    // Contrato RTC-01 não admite bases/alíquotas negativas; guarda defensiva.
    const positivo = dividirMeioParaCima(-n, d);
    return -positivo;
  }
  const inteiro = n / d;
  const resto = n % d;
  if (resto * 2n >= d) return inteiro + 1n;
  return inteiro;
}

function reduzirBaseCentavos(baseCentavos, reducaoEscala4) {
  const complemento = 1000000n - reducaoEscala4;
  // Aritmética inteira segura: base × (1 − redução/100) sem overflow de Number.
  return dividirMeioParaCima(baseCentavos * complemento, 1000000n);
}

function percentualEmCentavos(baseCentavos, aliquotaEscala4) {
  // Aritmética inteira segura: base × alíquota/100 na escala de 4 casas.
  return dividirMeioParaCima(baseCentavos * aliquotaEscala4, 1000000n);
}

/** Converte centavos (BigInt) para o formato público em reais somente ao final. */
function deCentavos(centavos) {
  return deEscala(centavos, 2);
}

function resolverBase(baseCalculo, reducaoInformada, campoBase, campoReducao) {
  const baseCentavos = exigirEscala(baseCalculo, campoBase, {
    minimo: 0,
    maximo: 9999999999.99,
    casas: 2
  });
  if (!reducaoInformada.presente) {
    return {
      informada: deCentavos(baseCentavos),
      reducao: null,
      utilizadaCentavos: baseCentavos
    };
  }
  const reducaoEscala = exigirEscala(reducaoInformada.valor, campoReducao, {
    minimo: 0,
    maximo: 100,
    casas: 4
  });
  return {
    informada: deCentavos(baseCentavos),
    reducao: deEscala(reducaoEscala, 4),
    utilizadaCentavos: reduzirBaseCentavos(baseCentavos, reducaoEscala)
  };
}

function reducaoExplicita(objeto, campo) {
  if (!Object.prototype.hasOwnProperty.call(objeto, campo)) {
    return { presente: false, valor: undefined };
  }
  if (objeto[campo] == null || objeto[campo] === '') {
    falhar('PARAMETRO_AUSENTE', `${campo} foi enviado vazio. Informe o percentual ou omita o campo. Vazio não é zero.`);
  }
  return { presente: true, valor: objeto[campo] };
}

function resolverIs(bloco) {
  exigirObjeto(bloco, 'is');
  const desconhecidas = chavesDesconhecidas(bloco, CHAVES_IS);
  if (desconhecidas.length) {
    falhar(
      'PARAMETRO_NAO_SUPORTADO',
      `Parâmetros de IS não suportados nesta fundação: ${desconhecidas.join(', ')}.`
    );
  }
  exigirPresente(bloco, 'aplicavel');
  if (typeof bloco.aplicavel !== 'boolean') {
    falhar('PARAMETRO_INVALIDO', 'is.aplicavel deve ser true ou false. Não é inferido.');
  }
  if (bloco.aplicavel === false) {
    const extras = Object.keys(bloco).filter((chave) => chave !== 'aplicavel');
    if (extras.length) {
      falhar(
        'PARAMETRO_INVALIDO',
        `IS marcado como não aplicável, mas recebeu ${extras.sort().join(', ')}. Não misture isenção implícita com alíquota.`
      );
    }
    return { aplicavel: false, valor: null };
  }

  exigirPresente(bloco, 'modalidade');
  exigirModalidade(bloco.modalidade, 'is.modalidade');
  exigirPresente(bloco, 'cstIs');
  exigirPresente(bloco, 'cClassTribIs');
  exigirPresente(bloco, 'baseCalculo');
  exigirPresente(bloco, 'aliquota');

  const cstIs = exigirTexto(bloco.cstIs, 'is.cstIs', /^\d{3}$/, 'Use 3 dígitos. O módulo não consulta a tabela oficial.');
  const cClassTribIs = exigirTexto(
    bloco.cClassTribIs,
    'is.cClassTribIs',
    /^\d{6}$/,
    'Use 6 dígitos. O módulo não consulta a tabela oficial.'
  );
  const aliquotaEscala = exigirEscala(bloco.aliquota, 'is.aliquota', { minimo: 0, maximo: 100, casas: 4 });
  const base = resolverBase(
    bloco.baseCalculo,
    reducaoExplicita(bloco, 'reducaoBasePercentual'),
    'is.baseCalculo',
    'is.reducaoBasePercentual'
  );
  const valorCentavos = percentualEmCentavos(base.utilizadaCentavos, aliquotaEscala);

  return {
    aplicavel: true,
    modalidade: MODALIDADE_SUPORTADA,
    cstIs,
    cClassTribIs,
    aliquota: deEscala(aliquotaEscala, 4),
    baseCalculoInformada: base.informada,
    reducaoBasePercentual: base.reducao,
    baseCalculoUtilizada: deCentavos(base.utilizadaCentavos),
    valor: deCentavos(valorCentavos),
    valorCentavos
  };
}

function calcularTributosRtc(entrada, opcoes = {}) {
  exigirObjeto(entrada, 'entrada');
  if (opcoes == null || typeof opcoes !== 'object' || Array.isArray(opcoes)) {
    falhar('ENTRADA_INVALIDA', 'opcoes deve ser um objeto explícito.');
  }
  const desconhecidas = chavesDesconhecidas(entrada, CHAVES_RAIZ);
  if (desconhecidas.length) {
    falhar(
      'PARAMETRO_NAO_SUPORTADO',
      `Parâmetros não suportados ou legados não substituem CST IBS/CBS nem cClassTrib: ${desconhecidas.join(', ')}.`
    );
  }

  [
    'cstIbsCbs',
    'cClassTrib',
    'baseCalculo',
    'aliquotaIbsUf',
    'aliquotaIbsMun',
    'aliquotaCbs',
    'parametrosVersao',
    'modalidade',
    'is'
  ].forEach((campo) => exigirPresente(entrada, campo));

  exigirModalidade(entrada.modalidade, 'modalidade');
  const cstIbsCbs = exigirTexto(
    entrada.cstIbsCbs,
    'cstIbsCbs',
    /^\d{3}$/,
    'Use 3 dígitos no campo próprio. NCM, CSOSN e CST de ICMS/PIS/COFINS não são aceitos como atalho.'
  );
  const cClassTrib = exigirTexto(
    entrada.cClassTrib,
    'cClassTrib',
    /^\d{6}$/,
    'Use 6 dígitos. O código não é derivado de NCM nem de CSOSN.'
  );

  // RTC-04: validação de catálogo antes de qualquer cálculo de tributo.
  // ErroValidacaoRtc propaga sem conversão nem classificação automática.
  const opcoesCatalogo = Object.prototype.hasOwnProperty.call(opcoes, 'catalogo')
    || Object.prototype.hasOwnProperty.call(opcoes, 'caminhoCatalogo')
    ? opcoes
    : {};
  validarCstCClassTrib({ cstIbsCbs, cClassTrib }, opcoesCatalogo);

  const parametrosVersao = exigirTexto(
    entrada.parametrosVersao,
    'parametrosVersao',
    /^[A-Za-z0-9._:-]{1,80}$/,
    'Informe um identificador de 1 a 80 caracteres (letras, números, ponto, hífen, sublinhado ou dois-pontos).'
  );

  const aliquotaIbsUfEscala = exigirEscala(entrada.aliquotaIbsUf, 'aliquotaIbsUf', {
    minimo: 0,
    maximo: 100,
    casas: 4
  });
  const aliquotaIbsMunEscala = exigirEscala(entrada.aliquotaIbsMun, 'aliquotaIbsMun', {
    minimo: 0,
    maximo: 100,
    casas: 4
  });
  const aliquotaCbsEscala = exigirEscala(entrada.aliquotaCbs, 'aliquotaCbs', {
    minimo: 0,
    maximo: 100,
    casas: 4
  });
  const base = resolverBase(
    entrada.baseCalculo,
    reducaoExplicita(entrada, 'reducaoBasePercentual'),
    'baseCalculo',
    'reducaoBasePercentual'
  );

  const ibsUfCentavos = percentualEmCentavos(base.utilizadaCentavos, aliquotaIbsUfEscala);
  const ibsMunCentavos = percentualEmCentavos(base.utilizadaCentavos, aliquotaIbsMunEscala);
  const cbsCentavos = percentualEmCentavos(base.utilizadaCentavos, aliquotaCbsEscala);
  const is = resolverIs(entrada.is);
  const isCentavos = is.aplicavel ? is.valorCentavos : 0n;
  const ibsTotalCentavos = ibsUfCentavos + ibsMunCentavos;
  const totalCentavos = ibsTotalCentavos + cbsCentavos + isCentavos;

  const saidaIs = is.aplicavel
    ? {
      aplicavel: true,
      modalidade: is.modalidade,
      cstIs: is.cstIs,
      cClassTribIs: is.cClassTribIs,
      aliquota: is.aliquota,
      baseCalculoInformada: is.baseCalculoInformada,
      reducaoBasePercentual: is.reducaoBasePercentual,
      baseCalculoUtilizada: is.baseCalculoUtilizada,
      valor: is.valor
    }
    : { aplicavel: false, valor: null };

  return {
    versaoModulo: VERSAO_MODULO,
    fundamento: MODALIDADE_SUPORTADA,
    limitacao: LIMITACAO,
    parametrosVersao,
    cstIbsCbs,
    cClassTrib,
    modalidade: MODALIDADE_SUPORTADA,
    baseCalculoInformada: base.informada,
    reducaoBasePercentual: base.reducao,
    baseCalculoUtilizada: deCentavos(base.utilizadaCentavos),
    aliquotaIbsUf: deEscala(aliquotaIbsUfEscala, 4),
    aliquotaIbsMun: deEscala(aliquotaIbsMunEscala, 4),
    aliquotaCbs: deEscala(aliquotaCbsEscala, 4),
    ibsUf: deCentavos(ibsUfCentavos),
    ibsMunicipio: deCentavos(ibsMunCentavos),
    ibsTotal: deCentavos(ibsTotalCentavos),
    cbs: deCentavos(cbsCentavos),
    is: saidaIs,
    totalRtc: deCentavos(totalCentavos)
  };
}

module.exports = {
  VERSAO_MODULO,
  MODALIDADE_SUPORTADA,
  LIMITACAO,
  ErroContratoRtc,
  ErroValidacaoRtc,
  calcularTributosRtc
};
