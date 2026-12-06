/**
 * RTC-05C — integração RTC no XML da NFC-e (mod 65).
 *
 * Executar:
 *   node --test tests/fiscal/rtc/xml-builder-nfce-rtc.test.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const { buildNfceXml } = require('../../../backend/services/fiscal/xmlBuilder');
const { buildNfeXml } = require('../../../backend/services/fiscal/xmlBuilderNfeVenda');
const { calcularTributosRtc } = require('../../../backend/services/fiscal/rtc/calcularTributosRtc');
const {
  RTC_XML_NFCE_HABILITADO_PADRAO,
  resolverRtcXmlNfceHabilitado
} = require('../../../backend/services/fiscal/rtc/rtcXmlNfce');
const {
  RTC_XML_NFE_VENDA_HABILITADO_PADRAO,
  resolverRtcXmlNfeVendaHabilitado
} = require('../../../backend/services/fiscal/rtc/rtcXmlNfeVenda');

function configNfce() {
  return {
    codigoUf: '23',
    cnpj: '65957340000150',
    ie: '073252638',
    crt: 1,
    ambiente: 2,
    serie: 1,
    nomeEmpresa: 'EMPRESA TESTE',
    endereco: 'RUA A, 1',
    bairro: 'CENTRO',
    municipioCodigo: '2307304',
    codigo_municipio: '2307304',
    municipio_nome: 'JUAZEIRO DO NORTE',
    uf_sigla: 'CE',
    cep: '63000000',
    telefone: '8835110000'
  };
}

function vendaNfce(vNF = 100) {
  return {
    total: vNF,
    desconto: 0,
    valor_fiscal: vNF,
    forma_pagamento: 'dinheiro',
    pagamentos: [{ forma_pagamento: 'dinheiro', valor: vNF }]
  };
}

function itemNfce(parcial = {}) {
  return {
    produto_id: 1,
    produto_nome: 'Produto A',
    quantidade: 2,
    preco_unitario: 50,
    subtotal: 100,
    quantidade_fiscal: 2,
    quantidade_nao_fiscal: 0,
    valor_fiscal: 100,
    valor_nao_fiscal: 0,
    ncm: '10063021',
    produto_ncm: '10063021',
    cfop: '5102',
    csosn: '102',
    unidade: 'KG',
    ...parcial
  };
}

function resultadoRtcPadrao(parcial = {}, isParcial) {
  return calcularTributosRtc({
    cstIbsCbs: '000',
    cClassTrib: '000001',
    baseCalculo: 100,
    aliquotaIbsUf: 0.1,
    aliquotaIbsMun: 0.05,
    aliquotaCbs: 0.9,
    parametrosVersao: 'rtc-05c-teste',
    modalidade: 'ad_valorem',
    is: isParcial === undefined ? { aplicavel: false } : isParcial,
    ...parcial
  });
}

function extrairBloco(xml, tag) {
  const re = new RegExp(`<${tag}>[\\s\\S]*?<\\/${tag}>`);
  const m = String(xml).match(re);
  return m ? m[0] : null;
}

describe('RTC-05C — flag de ativação XML NFC-e', () => {
  it('permanece desligada por padrão e é independente da NF-e', () => {
    assert.equal(RTC_XML_NFCE_HABILITADO_PADRAO, false);
    assert.equal(resolverRtcXmlNfceHabilitado(), false);
    assert.equal(resolverRtcXmlNfceHabilitado({}), false);
    assert.equal(resolverRtcXmlNfceHabilitado({ habilitado: true }), true);

    assert.equal(RTC_XML_NFE_VENDA_HABILITADO_PADRAO, false);
    assert.equal(resolverRtcXmlNfeVendaHabilitado({ habilitado: true }), true);
    assert.equal(resolverRtcXmlNfceHabilitado({ habilitado: false }), false);
  });
});

describe('RTC-05C — buildNfceXml com RTC', () => {
  it('flag desligada: XML sem grupos RTC e ICMSTot/vNF intactos', () => {
    const args = {
      config: configNfce(),
      venda: vendaNfce(100),
      itens: [itemNfce()],
      numero: 1,
      cNF: '12345678'
    };
    const semRtc = buildNfceXml(args);
    const comFlagOff = buildNfceXml({
      ...args,
      rtc: { habilitado: false, itens: [resultadoRtcPadrao()] }
    });

    assert.doesNotMatch(semRtc.xmlSemAssinatura, /<IBSCBS>|<IS>|<IBSCBSTot>|<ISTot>|<vNFTot>/);
    assert.doesNotMatch(comFlagOff.xmlSemAssinatura, /<IBSCBS>|<IS>|<IBSCBSTot>|<ISTot>|<vNFTot>/);
    assert.equal(
      extrairBloco(semRtc.xmlSemAssinatura, 'ICMSTot'),
      extrairBloco(comFlagOff.xmlSemAssinatura, 'ICMSTot')
    );
    assert.equal(semRtc.valores.vNF, 100);
    assert.equal(comFlagOff.valores.vNF, 100);
    assert.match(semRtc.xmlSemAssinatura, /<mod>65<\/mod>/);
    assert.match(semRtc.xmlSemAssinatura, /<vNF>100\.00<\/vNF>/);
  });

  it('flag ligada com dados RTC: emite IBSCBS no item e totais separados', () => {
    const rtcItem = resultadoRtcPadrao();
    const built = buildNfceXml({
      config: configNfce(),
      venda: vendaNfce(100),
      itens: [itemNfce()],
      numero: 2,
      cNF: '12345679',
      rtc: { habilitado: true, itens: [rtcItem] }
    });
    const xml = built.xmlSemAssinatura;

    assert.match(xml, /<\/COFINSNT>\s*<\/COFINS>\s*<IBSCBS>/);
    assert.match(xml, /<IBSCBS>[\s\S]*<CST>000<\/CST>[\s\S]*<cClassTrib>000001<\/cClassTrib>/);
    assert.match(xml, /<gIBSUF>[\s\S]*<pIBSUF>0\.1000<\/pIBSUF>[\s\S]*<vIBSUF>0\.10<\/vIBSUF>/);
    assert.match(xml, /<gCBS>[\s\S]*<vCBS>0\.90<\/vCBS>/);
    assert.match(xml, /<\/ICMSTot>\s*<IBSCBSTot>/);
    assert.match(xml, /<vBCIBSCBS>100\.00<\/vBCIBSCBS>/);
    assert.match(xml, /<vNFTot>101\.05<\/vNFTot>/);

    const icmsTot = extrairBloco(xml, 'ICMSTot');
    assert.match(icmsTot, /<vNF>100\.00<\/vNF>/);
    assert.doesNotMatch(icmsTot, /vIBS|vCBS|IBSCBS/);
    assert.equal(built.valores.vNF, 100);
  });

  it('flag ligada com IS aplicável: ordem IS → IBSCBS e ISTot separado', () => {
    const rtcItem = resultadoRtcPadrao({}, {
      aplicavel: true,
      modalidade: 'ad_valorem',
      cstIs: '000',
      cClassTribIs: '000001',
      baseCalculo: 80,
      aliquota: 2
    });
    const built = buildNfceXml({
      config: configNfce(),
      venda: vendaNfce(100),
      itens: [itemNfce()],
      numero: 3,
      cNF: '12345680',
      rtc: { habilitado: true, itens: [rtcItem] }
    });
    const xml = built.xmlSemAssinatura;
    assert.match(xml, /<\/COFINS>\s*<IS>[\s\S]*<\/IS>\s*<IBSCBS>/);
    assert.match(xml, /<\/ICMSTot>\s*<ISTot>[\s\S]*<vIS>1\.60<\/vIS>[\s\S]*<\/ISTot>\s*<IBSCBSTot>/);
    assert.match(xml, /<vNFTot>102\.65<\/vNFTot>/);
    assert.equal(built.valores.vNF, 100);
  });

  it('flag ligada sem dados RTC: não emite grupos e não quebra', () => {
    const built = buildNfceXml({
      config: configNfce(),
      venda: vendaNfce(100),
      itens: [itemNfce()],
      numero: 4,
      cNF: '12345681',
      rtc: { habilitado: true, itens: [] }
    });
    assert.doesNotMatch(built.xmlSemAssinatura, /<IBSCBS>|<IS>|<IBSCBSTot>|<ISTot>|<vNFTot>/);
    assert.match(built.xmlSemAssinatura, /<vNF>100\.00<\/vNF>/);
    assert.equal(built.valores.vNF, 100);
  });

  it('não recalcula no builder e não altera ICMS/PIS/COFINS legados', () => {
    const fonte = fs.readFileSync(
      path.join(__dirname, '../../../backend/services/fiscal/xmlBuilder.js'),
      'utf8'
    );
    const fonteRtc = fs.readFileSync(
      path.join(__dirname, '../../../backend/services/fiscal/rtc/rtcXmlNfce.js'),
      'utf8'
    );
    assert.doesNotMatch(fonte, /require\(['"]\.\/rtc\/calcularTributosRtc['"]\)|calcularTributosRtc\s*\(/);
    assert.doesNotMatch(fonteRtc, /require\(['"].*calcularTributosRtc['"]\)/);
    assert.match(fonte, /require\('\.\/rtc\/rtcXmlNfce'\)/);

    const built = buildNfceXml({
      config: configNfce(),
      venda: vendaNfce(100),
      itens: [itemNfce()],
      numero: 5,
      cNF: '12345682',
      rtc: { habilitado: true, itens: [resultadoRtcPadrao()] }
    });
    assert.match(built.xmlSemAssinatura, /<PISNT>\s*<CST>07<\/CST>/);
    assert.match(built.xmlSemAssinatura, /<COFINSNT>\s*<CST>07<\/CST>/);
  });

  it('integração RTC da NF-e de venda permanece intacta', () => {
    const fonteNfe = fs.readFileSync(
      path.join(__dirname, '../../../backend/services/fiscal/xmlBuilderNfeVenda.js'),
      'utf8'
    );
    const fonteFlagNfe = fs.readFileSync(
      path.join(__dirname, '../../../backend/services/fiscal/rtc/rtcXmlNfeVenda.js'),
      'utf8'
    );
    assert.match(fonteNfe, /require\('\.\/rtc\/rtcXmlNfeVenda'\)/);
    assert.doesNotMatch(fonteNfe, /rtcXmlNfce/);
    assert.equal(RTC_XML_NFE_VENDA_HABILITADO_PADRAO, false);
    assert.match(fonteFlagNfe, /RTC_XML_NFE_VENDA_HABILITADO_PADRAO/);

    const built = buildNfeXml({
      config: {
        codigoUf: '23',
        cnpj: '65957340000150',
        ie: '073252638',
        crt: 1,
        ambiente: 2,
        serie: 1,
        nomeEmpresa: 'EMPRESA TESTE',
        logradouro: 'RUA A',
        numero: '1',
        bairro: 'CENTRO',
        codigo_municipio: '2307304',
        municipio_nome: 'JUAZEIRO DO NORTE',
        uf_sigla: 'CE',
        cep: '63000000'
      },
      venda: {
        total: 100,
        desconto: 0,
        cliente_nome: 'CLIENTE',
        cliente_cpf: '12345678909',
        pagamentos: [{ forma_pagamento: 'dinheiro', valor: 100 }]
      },
      itens: [itemNfce({ produto_ncm: '10063021' })],
      numero: 50,
      rtc: { habilitado: true, itens: [resultadoRtcPadrao()] }
    });
    assert.match(built.xmlSemAssinatura, /<mod>55<\/mod>/);
    assert.match(built.xmlSemAssinatura, /<IBSCBS>/);
    assert.match(built.xmlSemAssinatura, /<vNF>100\.00<\/vNF>/);
    assert.match(built.xmlSemAssinatura, /<vNFTot>101\.05<\/vNFTot>/);
    assert.equal(built.valores.vNF, 100);
  });
});
