/**
 * RTC-05B — integração RTC no XML da NF-e de venda (mod 55).
 *
 * Executar:
 *   node --test tests/fiscal/rtc/xml-builder-nfe-venda-rtc.test.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const { buildNfeXml } = require('../../../backend/services/fiscal/xmlBuilderNfeVenda');
const { calcularTributosRtc } = require('../../../backend/services/fiscal/rtc/calcularTributosRtc');
const {
  RTC_XML_NFE_VENDA_HABILITADO_PADRAO,
  resolverRtcXmlNfeVendaHabilitado
} = require('../../../backend/services/fiscal/rtc/rtcXmlNfeVenda');

function configBase() {
  return {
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
  };
}

function vendaBase(vNF = 100) {
  return {
    total: vNF,
    desconto: 0,
    cliente_nome: 'CLIENTE TESTE',
    cliente_cpf: '12345678909',
    forma_pagamento: 'dinheiro',
    pagamentos: [{ forma_pagamento: 'dinheiro', valor: vNF }]
  };
}

function itemBase(parcial = {}) {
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
    parametrosVersao: 'rtc-05b-teste',
    modalidade: 'ad_valorem',
    is: isParcial === undefined ? { aplicavel: false } : isParcial,
    ...parcial
  });
}

function extrairBloco(xml, tag) {
  const re = new RegExp(`<${tag}>[\\s\\S]*?<\\/${tag}>`);
  const m = xml.match(re);
  return m ? m[0] : null;
}

describe('RTC-05B — flag de ativação XML NF-e venda', () => {
  it('permanece desligada por padrão', () => {
    assert.equal(RTC_XML_NFE_VENDA_HABILITADO_PADRAO, false);
    assert.equal(resolverRtcXmlNfeVendaHabilitado(), false);
    assert.equal(resolverRtcXmlNfeVendaHabilitado({}), false);
    assert.equal(resolverRtcXmlNfeVendaHabilitado({ habilitado: false }), false);
    assert.equal(resolverRtcXmlNfeVendaHabilitado({ habilitado: true }), true);
  });
});

describe('RTC-05B — buildNfeXml com RTC', () => {
  it('flag desligada: XML sem grupos RTC e ICMSTot/vNF intactos', () => {
    const args = {
      config: configBase(),
      venda: vendaBase(100),
      itens: [itemBase()],
      numero: 1,
      dadosNfe: { natureza_operacao: 'VENDA DE MERCADORIA', cfop: '5102', frete: 0 }
    };

    const semRtc = buildNfeXml(args);
    const comFlagOff = buildNfeXml({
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
    assert.match(semRtc.xmlSemAssinatura, /<vNF>100\.00<\/vNF>/);
  });

  it('flag ligada com dados RTC: emite IBSCBS no item e totais separados', () => {
    const rtcItem = resultadoRtcPadrao();
    const built = buildNfeXml({
      config: configBase(),
      venda: vendaBase(100),
      itens: [itemBase()],
      numero: 2,
      dadosNfe: { natureza_operacao: 'VENDA DE MERCADORIA', cfop: '5102' },
      rtc: { habilitado: true, itens: [rtcItem] }
    });

    const xml = built.xmlSemAssinatura;
    assert.match(xml, /<\/COFINS><IBSCBS>/);
    assert.match(xml, /<IBSCBS>[\s\S]*<CST>000<\/CST>[\s\S]*<cClassTrib>000001<\/cClassTrib>[\s\S]*<\/IBSCBS>/);
    assert.match(xml, /<gIBSUF>[\s\S]*<pIBSUF>0\.1000<\/pIBSUF>[\s\S]*<vIBSUF>0\.10<\/vIBSUF>/);
    assert.match(xml, /<gIBSMun>[\s\S]*<pIBSMun>0\.0500<\/pIBSMun>[\s\S]*<vIBSMun>0\.05<\/vIBSMun>/);
    assert.match(xml, /<vIBS>0\.15<\/vIBS>/);
    assert.match(xml, /<gCBS>[\s\S]*<pCBS>0\.9000<\/pCBS>[\s\S]*<vCBS>0\.90<\/vCBS>/);

    assert.match(xml, /<\/ICMSTot>\s*<IBSCBSTot>/);
    assert.match(xml, /<IBSCBSTot>[\s\S]*<vBCIBSCBS>100\.00<\/vBCIBSCBS>/);
    assert.match(xml, /<vNFTot>101\.05<\/vNFTot>/);

    const icmsTot = extrairBloco(xml, 'ICMSTot');
    assert.match(icmsTot, /<vNF>100\.00<\/vNF>/);
    assert.doesNotMatch(icmsTot, /vIBS|vCBS|IBSCBS/);
    assert.equal(built.valores.vNF, 100);
  });

  it('flag ligada com IS aplicável: emite IS antes de IBSCBS e ISTot', () => {
    const rtcItem = resultadoRtcPadrao({}, {
      aplicavel: true,
      modalidade: 'ad_valorem',
      cstIs: '000',
      cClassTribIs: '000001',
      baseCalculo: 80,
      aliquota: 2
    });
    const built = buildNfeXml({
      config: configBase(),
      venda: vendaBase(100),
      itens: [itemBase()],
      numero: 3,
      rtc: { habilitado: true, itens: [rtcItem] }
    });
    const xml = built.xmlSemAssinatura;
    assert.match(xml, /<\/COFINS>\s*<IS>[\s\S]*<\/IS>\s*<IBSCBS>/);
    assert.match(xml, /<CSTIS>000<\/CSTIS>/);
    assert.match(xml, /<vIS>1\.60<\/vIS>/);
    assert.match(xml, /<\/ICMSTot>\s*<ISTot>[\s\S]*<vIS>1\.60<\/vIS>[\s\S]*<\/ISTot>\s*<IBSCBSTot>/);
    assert.match(xml, /<vNFTot>102\.65<\/vNFTot>/);
    assert.equal(built.valores.vNF, 100);
  });

  it('flag ligada sem dados RTC: não emite grupos e não quebra', () => {
    const built = buildNfeXml({
      config: configBase(),
      venda: vendaBase(100),
      itens: [itemBase()],
      numero: 4,
      rtc: { habilitado: true, itens: [] }
    });
    assert.doesNotMatch(built.xmlSemAssinatura, /<IBSCBS>|<IS>|<IBSCBSTot>|<ISTot>|<vNFTot>/);
    assert.match(built.xmlSemAssinatura, /<vNF>100\.00<\/vNF>/);
    assert.equal(built.valores.vNF, 100);
  });

  it('não altera ICMS, PIS, COFINS nem recalcula no builder', () => {
    const fonteBuilder = fs.readFileSync(
      path.join(__dirname, '../../../backend/services/fiscal/xmlBuilderNfeVenda.js'),
      'utf8'
    );
    const fonteRtc = fs.readFileSync(
      path.join(__dirname, '../../../backend/services/fiscal/rtc/rtcXmlNfeVenda.js'),
      'utf8'
    );
    assert.doesNotMatch(fonteBuilder, /require\(['"]\.\/rtc\/calcularTributosRtc['"]\)|calcularTributosRtc\s*\(/);
    assert.doesNotMatch(fonteRtc, /require\(['"].*calcularTributosRtc['"]\)/);
    assert.match(fonteBuilder, /require\('\.\/rtc\/rtcXmlNfeVenda'\)/);

    const built = buildNfeXml({
      config: configBase(),
      venda: vendaBase(100),
      itens: [itemBase()],
      numero: 5,
      rtc: { habilitado: true, itens: [resultadoRtcPadrao()] }
    });
    assert.match(built.xmlSemAssinatura, /<ICMSSN102>/);
    assert.match(built.xmlSemAssinatura, /<PISOutr><CST>49<\/CST>/);
    assert.match(built.xmlSemAssinatura, /<COFINSOutr><CST>49<\/CST>/);
  });

  it('não altera NFC-e nem módulos fora do escopo', () => {
    const nfce = fs.readFileSync(
      path.join(__dirname, '../../../backend/services/fiscal/xmlBuilder.js'),
      'utf8'
    );
    assert.doesNotMatch(nfce, /rtcXmlNfeVenda|montarXmlIbscbsItem|IBSCBSTot/);
  });
});
