'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const modulo = require('../../../backend/services/fiscal/rtc/calcularTributosRtc');

const { calcularTributosRtc, ErroContratoRtc, ErroValidacaoRtc } = modulo;

function entrada(parcial = {}, isParcial) {
  const is = isParcial === undefined
    ? { aplicavel: false }
    : isParcial;
  return {
    cstIbsCbs: '000',
    cClassTrib: '000001',
    baseCalculo: 100,
    aliquotaIbsUf: 0.1,
    aliquotaIbsMun: 0.05,
    aliquotaCbs: 0.9,
    parametrosVersao: 'parametros-teste-01',
    modalidade: 'ad_valorem',
    is,
    ...parcial
  };
}

function mensagem(fn) {
  try {
    fn();
  } catch (erro) {
    return erro;
  }
  return null;
}

describe('RTC-01 — calcularTributosRtc', () => {
  it('calcula IBS UF, IBS município, CBS e IS com alíquotas explícitas', () => {
    const saida = calcularTributosRtc(entrada({}, {
      aplicavel: true,
      modalidade: 'ad_valorem',
      cstIs: '000',
      cClassTribIs: '000001',
      baseCalculo: 80,
      aliquota: 2
    }));

    assert.equal(saida.versaoModulo, 'RTC-01');
    assert.equal(saida.parametrosVersao, 'parametros-teste-01');
    assert.equal(saida.cstIbsCbs, '000');
    assert.equal(saida.cClassTrib, '000001');
    assert.equal(saida.baseCalculoUtilizada, 100);
    assert.equal(saida.ibsUf, 0.1);
    assert.equal(saida.ibsMunicipio, 0.05);
    assert.equal(saida.ibsTotal, 0.15);
    assert.equal(saida.cbs, 0.9);
    assert.equal(saida.is.valor, 1.6);
    assert.equal(saida.totalRtc, 2.65);
    assert.equal(Object.hasOwn(saida, 'vNF'), false);
    assert.equal(Object.hasOwn(saida, 'valor_fiscal'), false);
  });

  it('aceita alíquota zero quando ela é informada', () => {
    const saida = calcularTributosRtc(entrada({
      aliquotaIbsUf: 0,
      aliquotaIbsMun: 0,
      aliquotaCbs: 0
    }));
    assert.equal(saida.ibsUf, 0);
    assert.equal(saida.ibsMunicipio, 0);
    assert.equal(saida.ibsTotal, 0);
    assert.equal(saida.cbs, 0);
    assert.equal(saida.is.valor, null);
    assert.equal(saida.totalRtc, 0);
  });

  it('rejeita alíquota obrigatória ausente', () => {
    const dados = entrada();
    delete dados.aliquotaCbs;
    const erro = mensagem(() => calcularTributosRtc(dados));
    assert.ok(erro instanceof ErroContratoRtc);
    assert.equal(erro.codigo, 'PARAMETRO_AUSENTE');
    assert.match(erro.message, /aliquotaCbs/);
  });

  it('rejeita CST IBS/CBS e cClassTrib ausentes', () => {
    const semCst = entrada();
    delete semCst.cstIbsCbs;
    const erroCst = mensagem(() => calcularTributosRtc(semCst));
    assert.equal(erroCst.codigo, 'PARAMETRO_AUSENTE');
    assert.match(erroCst.message, /cstIbsCbs/);

    const semClasse = entrada();
    delete semClasse.cClassTrib;
    const erroClasse = mensagem(() => calcularTributosRtc(semClasse));
    assert.equal(erroClasse.codigo, 'PARAMETRO_AUSENTE');
    assert.match(erroClasse.message, /cClassTrib/);
  });

  it('calcula base zero sem inventar imposto', () => {
    const saida = calcularTributosRtc(entrada({ baseCalculo: 0 }));
    assert.equal(saida.baseCalculoUtilizada, 0);
    assert.equal(saida.ibsTotal, 0);
    assert.equal(saida.cbs, 0);
    assert.equal(saida.totalRtc, 0);
  });

  it('aplica redução de base só quando o percentual vem na entrada', () => {
    const semReducao = calcularTributosRtc(entrada({ baseCalculo: 200, aliquotaCbs: 10, aliquotaIbsUf: 0, aliquotaIbsMun: 0 }));
    const comReducao = calcularTributosRtc(entrada({
      baseCalculo: 200,
      aliquotaCbs: 10,
      aliquotaIbsUf: 0,
      aliquotaIbsMun: 0,
      reducaoBasePercentual: 25
    }));
    assert.equal(semReducao.reducaoBasePercentual, null);
    assert.equal(semReducao.baseCalculoUtilizada, 200);
    assert.equal(semReducao.cbs, 20);
    assert.equal(comReducao.reducaoBasePercentual, 25);
    assert.equal(comReducao.baseCalculoUtilizada, 150);
    assert.equal(comReducao.cbs, 15);
  });

  it('arredonda cada componente em centavos, metade para cima', () => {
    const saida = calcularTributosRtc(entrada({
      baseCalculo: 10.05,
      aliquotaIbsUf: 10,
      aliquotaIbsMun: 0,
      aliquotaCbs: 0
    }));
    assert.equal(saida.ibsUf, 1.01);
    assert.equal(saida.ibsTotal, 1.01);
  });

  it('soma IBS UF e IBS município no IBS total', () => {
    const saida = calcularTributosRtc(entrada({
      baseCalculo: 33.33,
      aliquotaIbsUf: 7.5,
      aliquotaIbsMun: 2.5,
      aliquotaCbs: 0
    }));
    assert.equal(saida.ibsUf, 2.5);
    assert.equal(saida.ibsMunicipio, 0.83);
    assert.equal(saida.ibsTotal, Number((saida.ibsUf + saida.ibsMunicipio).toFixed(2)));
  });

  it('mantém a CBS independente das alíquotas de IBS', () => {
    const base = {
      baseCalculo: 50,
      aliquotaCbs: 1.5,
      aliquotaIbsMun: 0.2
    };
    const baixa = calcularTributosRtc(entrada({ ...base, aliquotaIbsUf: 0.1 }));
    const alta = calcularTributosRtc(entrada({ ...base, aliquotaIbsUf: 5 }));
    assert.equal(baixa.cbs, alta.cbs);
    assert.notEqual(baixa.ibsUf, alta.ibsUf);
    assert.equal(alta.cbs, 0.75);
  });

  it('mantém o IS independente de IBS e CBS', () => {
    const is = {
      aplicavel: true,
      modalidade: 'ad_valorem',
      cstIs: '010',
      cClassTribIs: '100001',
      baseCalculo: 40,
      aliquota: 5
    };
    const baixo = calcularTributosRtc(entrada({ aliquotaIbsUf: 0.1, aliquotaCbs: 0.2 }, is));
    const alto = calcularTributosRtc(entrada({ aliquotaIbsUf: 8, aliquotaCbs: 9 }, is));
    assert.equal(baixo.is.valor, 2);
    assert.equal(alto.is.valor, baixo.is.valor);
    assert.notEqual(baixo.ibsUf, alto.ibsUf);
    assert.notEqual(baixo.cbs, alto.cbs);
    assert.equal(alto.totalRtc, Number((alto.ibsTotal + alto.cbs + alto.is.valor).toFixed(2)));
  });

  it('rejeita entradas inválidas sem calcular', () => {
    const casos = [
      [entrada({ baseCalculo: -1 }), 'PARAMETRO_INVALIDO'],
      [entrada({ modalidade: 'especifica' }), 'MODALIDADE_NAO_SUPORTADA'],
      [entrada({ ncm: '10063021' }), 'PARAMETRO_NAO_SUPORTADO'],
      [entrada({ csosn: '102' }), 'PARAMETRO_NAO_SUPORTADO'],
      [entrada({ cst: '00' }), 'PARAMETRO_NAO_SUPORTADO'],
      [entrada({ aliquotaIbsUf: 100.0001 }), 'PARAMETRO_INVALIDO'],
      [entrada({ cstIbsCbs: '10' }), 'PARAMETRO_INVALIDO'],
      [entrada({ cClassTrib: '12345' }), 'PARAMETRO_INVALIDO'],
      [entrada({ is: { aplicavel: false, aliquota: 0 } }), 'PARAMETRO_INVALIDO'],
      [entrada({}, { aplicavel: true, modalidade: 'ad_valorem' }), 'PARAMETRO_AUSENTE']
    ];
    casos.forEach(([dados, codigo]) => {
      const erro = mensagem(() => calcularTributosRtc(dados));
      assert.ok(erro instanceof ErroContratoRtc);
      assert.equal(erro.codigo, codigo);
    });
  });

  it('rejeita alíquota específica por unidade em vez de calculá-la', () => {
    const erro = mensagem(() => calcularTributosRtc(entrada({}, {
      aplicavel: true,
      modalidade: 'ad_valorem',
      cstIs: '000',
      cClassTribIs: '000001',
      baseCalculo: 10,
      aliquota: 1,
      aliquotaEspecifica: 3
    })));
    assert.equal(erro.codigo, 'PARAMETRO_NAO_SUPORTADO');
  });

  it('repete a mesma saída para a mesma entrada', () => {
    const dados = entrada({
      baseCalculo: 19.9,
      aliquotaIbsUf: 1.2345,
      aliquotaIbsMun: 0.0001,
      aliquotaCbs: 3.5,
      reducaoBasePercentual: 12.5
    }, {
      aplicavel: true,
      modalidade: 'ad_valorem',
      cstIs: '000',
      cClassTribIs: '000001',
      baseCalculo: 19.9,
      aliquota: 1.5,
      reducaoBasePercentual: 0
    });
    assert.deepEqual(calcularTributosRtc(dados), calcularTributosRtc(dados));
  });

  it('não importa XML, banco nem builder fiscal', () => {
    const arquivo = path.join(__dirname, '../../../backend/services/fiscal/rtc/calcularTributosRtc.js');
    const fonte = fs.readFileSync(arquivo, 'utf8');
    assert.equal((fonte.match(/require\s*\(/g) || []).length, 1);
    assert.match(fonte, /require\(['"]\.\/validarCstCClassTrib['"]\)/);
    assert.doesNotMatch(fonte, /require\s*\(\s*['"][^'"]*(xmlBuilder|database|modeloTotais|nfeEmissor|emissor|produtos)/);
    assert.doesNotMatch(fonte, /classificarProduto|atribuirCClassTrib|inferirCst/i);
    const carregado = require.resolve('../../../backend/services/fiscal/rtc/calcularTributosRtc');
    const filhos = require.cache[carregado].children.map((item) => item.id);
    assert.equal(filhos.length, 1);
    assert.match(filhos[0].replace(/\\/g, '/'), /validarCstCClassTrib\.js$/);
  });

  it('base próxima do limite máximo com alíquota de 100% não perde precisão', () => {
    const base = 9999999999.98;
    const saida = calcularTributosRtc(entrada({
      baseCalculo: base,
      aliquotaIbsUf: 100,
      aliquotaIbsMun: 0,
      aliquotaCbs: 0
    }));
    assert.equal(saida.baseCalculoUtilizada, base);
    assert.equal(saida.ibsUf, base);
    assert.equal(saida.ibsTotal, base);
    assert.equal(saida.totalRtc, base);
  });

  it('base máxima aceita com alíquota explícita cobre a faixa do contrato', () => {
    const baseMax = 9999999999.99;
    const saida = calcularTributosRtc(entrada({
      baseCalculo: baseMax,
      aliquotaIbsUf: 12.3456,
      aliquotaIbsMun: 0,
      aliquotaCbs: 0
    }));
    // 9999999999.99 × 12.3456% = 1234559999.9987664 → 1234560000.00 (metade para cima na escala)
    assert.equal(saida.baseCalculoUtilizada, baseMax);
    assert.equal(saida.ibsUf, 1234560000);
    assert.equal(saida.totalRtc, 1234560000);
  });

  it('redução de base próxima do limite máximo sem perda de precisão', () => {
    const base = 9999999999.99;
    const saida = calcularTributosRtc(entrada({
      baseCalculo: base,
      reducaoBasePercentual: 0.0001,
      aliquotaIbsUf: 0,
      aliquotaIbsMun: 0,
      aliquotaCbs: 100
    }));
    // baseCentavos×999999/1000000 = 999998999999 → 9999989999.99
    assert.equal(saida.baseCalculoInformada, base);
    assert.equal(saida.reducaoBasePercentual, 0.0001);
    assert.equal(saida.baseCalculoUtilizada, 9999989999.99);
    assert.equal(saida.cbs, 9999989999.99);
    assert.equal(saida.totalRtc, 9999989999.99);
  });

  it('arredonda centavos no meio para cima e preserva casos exatos', () => {
    const meio = calcularTributosRtc(entrada({
      baseCalculo: 0.05,
      aliquotaIbsUf: 10,
      aliquotaIbsMun: 0,
      aliquotaCbs: 0
    }));
    // 0.05 × 10% = 0.005 → 0.01
    assert.equal(meio.ibsUf, 0.01);

    const exatamenteMeioCentavo = calcularTributosRtc(entrada({
      baseCalculo: 1,
      aliquotaIbsUf: 0.5,
      aliquotaIbsMun: 0,
      aliquotaCbs: 0
    }));
    // 1.00 × 0.5% = 0.005 → 0.01
    assert.equal(exatamenteMeioCentavo.ibsUf, 0.01);

    const abaixoDoMeio = calcularTributosRtc(entrada({
      baseCalculo: 1,
      aliquotaIbsUf: 0.4,
      aliquotaIbsMun: 0,
      aliquotaCbs: 0
    }));
    // 1.00 × 0.4% = 0.004 → 0.00
    assert.equal(abaixoDoMeio.ibsUf, 0);

    const reducaoMeio = calcularTributosRtc(entrada({
      baseCalculo: 0.03,
      reducaoBasePercentual: 50,
      aliquotaIbsUf: 0,
      aliquotaIbsMun: 0,
      aliquotaCbs: 0
    }));
    // 0.03 × 50% restante = 0.015 → 0.02
    assert.equal(reducaoMeio.baseCalculoUtilizada, 0.02);
  });

  it('resultado na faixa contratada usa BigInt nas operações intermediárias', () => {
    const arquivo = path.join(__dirname, '../../../backend/services/fiscal/rtc/calcularTributosRtc.js');
    const fonte = fs.readFileSync(arquivo, 'utf8');
    assert.match(fonte, /BigInt/);
    assert.match(fonte, /1000000n/);
    assert.doesNotMatch(fonte, /maximo:\s*9{1,8}\.99/);
    assert.doesNotMatch(fonte, /Number\.EPSILON/);
    assert.doesNotMatch(fonte, /\.toFixed\s*\(/);
    assert.doesNotMatch(fonte, /Math\.round\(\s*\(\s*valor\s*\+/);

    const saida = calcularTributosRtc(entrada({
      baseCalculo: 9999999999.99,
      aliquotaIbsUf: 100,
      aliquotaIbsMun: 0,
      aliquotaCbs: 0
    }));
    assert.equal(saida.baseCalculoUtilizada, 9999999999.99);
    assert.equal(saida.ibsUf, 9999999999.99);
    assert.equal(saida.totalRtc, 9999999999.99);

    const rejeitaAcima = mensagem(() => calcularTributosRtc(entrada({
      baseCalculo: 10000000000
    })));
    assert.equal(rejeitaAcima.codigo, 'PARAMETRO_INVALIDO');
  });

  it('aceita ruído binário de soma float e rejeita excesso real de casas', () => {
    const comRuido = calcularTributosRtc(entrada({
      baseCalculo: 0.1 + 0.2,
      aliquotaIbsUf: 100,
      aliquotaIbsMun: 0,
      aliquotaCbs: 0
    }));
    assert.equal(comRuido.baseCalculoUtilizada, 0.3);
    assert.equal(comRuido.ibsUf, 0.3);

    const aliquotaComRuido = calcularTributosRtc(entrada({
      baseCalculo: 100,
      aliquotaIbsUf: 0.1 * 0.1,
      aliquotaIbsMun: 0,
      aliquotaCbs: 0
    }));
    assert.equal(aliquotaComRuido.aliquotaIbsUf, 0.01);
    assert.equal(aliquotaComRuido.ibsUf, 0.01);

    const baseComTresCasas = mensagem(() => calcularTributosRtc(entrada({
      baseCalculo: 1.005,
      aliquotaIbsUf: 0,
      aliquotaIbsMun: 0,
      aliquotaCbs: 0
    })));
    assert.equal(baseComTresCasas.codigo, 'PARAMETRO_INVALIDO');
    assert.match(baseComTresCasas.message, /baseCalculo/);

    const aliquotaComCincoCasas = mensagem(() => calcularTributosRtc(entrada({
      aliquotaIbsUf: 12.34565,
      aliquotaIbsMun: 0,
      aliquotaCbs: 0
    })));
    assert.equal(aliquotaComCincoCasas.codigo, 'PARAMETRO_INVALIDO');
    assert.match(aliquotaComCincoCasas.message, /aliquotaIbsUf/);
  });

  it('limites de alíquota/redução e decimais de 4 casas preservam escala', () => {
    const aliquotaMax = calcularTributosRtc(entrada({
      baseCalculo: 0.01,
      aliquotaIbsUf: 99.9999,
      aliquotaIbsMun: 0.0001,
      aliquotaCbs: 0
    }));
    assert.equal(aliquotaMax.aliquotaIbsUf, 99.9999);
    assert.equal(aliquotaMax.aliquotaIbsMun, 0.0001);
    assert.equal(aliquotaMax.ibsUf, 0.01);
    assert.equal(aliquotaMax.ibsMunicipio, 0);
    assert.equal(aliquotaMax.ibsTotal, 0.01);

    const reducaoLimite = calcularTributosRtc(entrada({
      baseCalculo: 100,
      reducaoBasePercentual: 100,
      aliquotaIbsUf: 0,
      aliquotaIbsMun: 0,
      aliquotaCbs: 50
    }));
    assert.equal(reducaoLimite.baseCalculoUtilizada, 0);
    assert.equal(reducaoLimite.cbs, 0);

    const rejeitaAliquotaAcima = mensagem(() => calcularTributosRtc(entrada({
      aliquotaCbs: 100.0001
    })));
    assert.equal(rejeitaAliquotaAcima.codigo, 'PARAMETRO_INVALIDO');

    const rejeitaReducaoAcima = mensagem(() => calcularTributosRtc(entrada({
      reducaoBasePercentual: 100.0001
    })));
    assert.equal(rejeitaReducaoAcima.codigo, 'PARAMETRO_INVALIDO');
  });

  it('produto intermediário no limite não usa Number (prova de regressão float)', () => {
    // Em Number, baseCentavos×alíquotaEscala4 estoura MAX_SAFE_INTEGER e perde dígitos.
    const baseCentavos = 999999999999; // 9999999999.99
    const aliquotaEscala = 123456; // 12.3456%
    const produtoNumber = baseCentavos * aliquotaEscala;
    assert.equal(Number.isSafeInteger(produtoNumber), false);

    const saida = calcularTributosRtc(entrada({
      baseCalculo: 9999999999.99,
      aliquotaIbsUf: 12.3456,
      aliquotaIbsMun: 0,
      aliquotaCbs: 0
    }));
    assert.equal(saida.ibsUf, 1234560000);
    assert.equal(saida.totalRtc, 1234560000);

    // Prova explícita do meio-para-cima na escala inteira no limite.
    const meio = calcularTributosRtc(entrada({
      baseCalculo: 9999999999.99,
      aliquotaIbsUf: 0.0001,
      aliquotaIbsMun: 0,
      aliquotaCbs: 0
    }));
    // 9999999999.99 × 0.0001/100 = 9999.99999999 → 10000.00 (metade para cima)
    assert.equal(meio.ibsUf, 10000);
  });
});

describe('RTC-04 — integração do validador ao cálculo RTC', () => {
  it('par oficial válido continua calculando', () => {
    const saida = calcularTributosRtc(entrada({
      cstIbsCbs: '000',
      cClassTrib: '000001',
      baseCalculo: 100,
      aliquotaIbsUf: 0.1,
      aliquotaIbsMun: 0.05,
      aliquotaCbs: 0.9
    }));
    assert.equal(saida.cstIbsCbs, '000');
    assert.equal(saida.cClassTrib, '000001');
    assert.equal(saida.ibsTotal, 0.15);
    assert.equal(saida.cbs, 0.9);
    assert.equal(saida.totalRtc, 1.05);
  });

  it('CST inexistente bloqueia o cálculo', () => {
    const erro = mensagem(() =>
      calcularTributosRtc(entrada({ cstIbsCbs: '999', cClassTrib: '000001' }))
    );
    assert.ok(erro instanceof ErroValidacaoRtc);
    assert.equal(erro.codigo, 'CST_INEXISTENTE');
  });

  it('cClassTrib inexistente bloqueia o cálculo', () => {
    const erro = mensagem(() =>
      calcularTributosRtc(entrada({ cstIbsCbs: '000', cClassTrib: '000999' }))
    );
    assert.ok(erro instanceof ErroValidacaoRtc);
    assert.equal(erro.codigo, 'CCLASSTRIB_INEXISTENTE');
  });

  it('par incompatível bloqueia o cálculo', () => {
    const erro = mensagem(() =>
      calcularTributosRtc(entrada({ cstIbsCbs: '000', cClassTrib: '200001' }))
    );
    assert.ok(erro instanceof ErroValidacaoRtc);
    assert.equal(erro.codigo, 'PAR_INCOMPATIVEL');
  });

  it('erro de catálogo é propagado sem substituição', () => {
    const ausente = path.join(os.tmpdir(), `rtc-04-catalogo-ausente-${process.pid}-${Date.now()}.json`);
    const erro = mensagem(() =>
      calcularTributosRtc(entrada(), { caminhoCatalogo: ausente })
    );
    assert.ok(erro instanceof ErroValidacaoRtc);
    assert.equal(erro.codigo, 'CATALOGO_AUSENTE');
    assert.equal(erro instanceof ErroContratoRtc, false);
  });

  it('não classifica produto automaticamente', () => {
    const arquivo = path.join(__dirname, '../../../backend/services/fiscal/rtc/calcularTributosRtc.js');
    const fonte = fs.readFileSync(arquivo, 'utf8');
    assert.doesNotMatch(fonte, /classificarProduto|atribuirCClassTrib|inferirCst|gravarProduto/i);
    assert.match(fonte, /validarCstCClassTrib\(\s*\{\s*cstIbsCbs,\s*cClassTrib\s*\}/);
  });
});
