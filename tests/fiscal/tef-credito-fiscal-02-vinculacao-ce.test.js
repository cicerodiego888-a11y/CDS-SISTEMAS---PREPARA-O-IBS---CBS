/**
 * TEF-CREDITO-FISCAL-02 — vinculação CE (CNPJReceb / idTermPag) + XSD + assinatura isolada.
 * Sem SEFAZ, sem TX TEF, sem DLL, sem migration, sem gates.
 */
'use strict';

const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const forge = require('node-forge');
const fs = require('fs');
const path = require('path');

const {
  montarPagamentos,
  resolverCnpjRecebDetPag,
  resolverIdTermPagDetPag,
  resolverIndPagDetPag,
  buildNfceXml
} = require('../../backend/services/fiscal/xmlBuilder');
const { validarXmlFiscal } = require('../../backend/services/fiscal/validarXmlFiscal');
const { assinarNFe } = require('../../backend/services/fiscal/signer');
const { compactarXml } = require('../../backend/services/fiscal/utils');

const OUT_DIR = path.join(
  __dirname,
  '../../docs/homologacao/tef/TEF-CREDITO-FISCAL-02/evidencias'
);

const EMITENTE = '65957340000150';
const CREDENCIADORA = '12345678000190';

const cfg = {
  codigoUf: '23',
  cnpj: EMITENTE,
  ie: '073252638',
  crt: 1,
  ambiente: 2,
  serie: 1,
  nomeEmpresa: 'EMPRESA TESTE LTDA',
  logradouro: 'RUA A',
  numero: '100',
  bairro: 'CENTRO',
  codigo_municipio: '2307304',
  municipioCodigo: '2307304',
  municipio: 'JUAZEIRO DO NORTE',
  uf: 'CE',
  cep: '63000000',
  telefone: '8835110000',
  tpImp: 4,
  csosn_padrao: '102'
};

function extrairDetPags(xmlPag) {
  return String(xmlPag || '').match(/<detPag(?:\s[^>]*)?>[\s\S]*?<\/detPag>/g) || [];
}

function tefAprovado(extra = {}) {
  return {
    transacao_id: '91',
    status: 'aprovado',
    cnpj_credenciadora: CREDENCIADORA,
    bandeira: 'VISA',
    autorizacao: 'AUTH91',
    ...extra
  };
}

function itemFiscal(valor = 100) {
  return {
    produto_id: 1,
    produto_nome: 'PRODUTO TESTE',
    quantidade: 1,
    quantidade_fiscal: 1,
    quantidade_nao_fiscal: 0,
    preco_unitario: valor,
    valor_fiscal: valor,
    valor_nao_fiscal: 0,
    produto_ncm: '10063021',
    cfop: '5102',
    unidade: 'UN',
    origem: 0,
    csosn: '102'
  };
}

function gerarParChavesHomologacao() {
  const keys = forge.pki.rsa.generateKeyPair(2048);
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = '01';
  cert.validity.notBefore = new Date();
  cert.validity.notAfter = new Date();
  cert.validity.notAfter.setFullYear(cert.validity.notBefore.getFullYear() + 1);
  const attrs = [{ name: 'commonName', value: 'CDS HOMOLOG FISCAL-02' }];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.sign(keys.privateKey, forge.md.sha1.create());
  return {
    privateKeyPem: forge.pki.privateKeyToPem(keys.privateKey),
    certPem: forge.pki.certificateToPem(cert)
  };
}

before(() => {
  fs.mkdirSync(OUT_DIR, { recursive: true });
});

describe('TEF-CREDITO-FISCAL-02 resolvers vinculação CE', () => {
  it('CNPJReceb: nunca usa credenciadora; preferência override → emitente', () => {
    assert.equal(
      resolverCnpjRecebDetPag({}, { cnpj_credenciadora: CREDENCIADORA }, {}),
      null
    );
    assert.equal(
      resolverCnpjRecebDetPag({}, tefAprovado(), { cnpjEmitente: EMITENTE }),
      EMITENTE
    );
    assert.equal(
      resolverCnpjRecebDetPag(
        { cnpj_recebedor: '11222333000181' },
        tefAprovado(),
        { cnpjEmitente: EMITENTE }
      ),
      '11222333000181'
    );
  });

  it('idTermPag: só explícito — não inventa COM/pinpad/config', () => {
    assert.equal(resolverIdTermPagDetPag({ portaCom: 'COM5' }, { portaCom: 'COM5' }), null);
    assert.equal(resolverIdTermPagDetPag({}, { pinpadCodigo: 'GERTEC' }), null);
    assert.equal(
      resolverIdTermPagDetPag({ idTermPag: 'TERM-VSPAGUE-01' }, null),
      'TERM-VSPAGUE-01'
    );
    assert.equal(
      resolverIdTermPagDetPag({}, { id_terminal_pagamento: 'LOGICO-42' }),
      'LOGICO-42'
    );
  });
});

describe('TEF-CREDITO-FISCAL-02 montarPagamentos modalidades', () => {
  const ctx = { cnpjEmitente: EMITENTE };

  it('1) crédito à vista integrado: indPag=0 + CNPJReceb emitente; sem idTermPag inventado', () => {
    const xml = montarPagamentos([{
      forma_pagamento: 'cartao_credito',
      valor: 50,
      parcelas: 1,
      tef: tefAprovado()
    }], {}, 0, ctx);
    const det = extrairDetPags(xml)[0];
    assert.match(det, /<indPag>0<\/indPag>/);
    assert.match(det, /<tPag>03<\/tPag>/);
    assert.match(det, /<tpIntegra>1<\/tpIntegra>/);
    assert.match(det, /<CNPJ>12345678000190<\/CNPJ>/);
    assert.match(det, /<CNPJReceb>65957340000150<\/CNPJReceb>/);
    assert.doesNotMatch(det, /<idTermPag>/);
    assert.doesNotMatch(det, new RegExp(`<CNPJReceb>${CREDENCIADORA}</CNPJReceb>`));
  });

  it('2) crédito parcelado estabelecimento: indPag=1 + CNPJReceb; idTermPag se explícito', () => {
    const xml = montarPagamentos([{
      forma_pagamento: 'cartao_credito',
      valor: 120,
      parcelas: 3,
      tef: tefAprovado({ idTermPag: 'PDV-TERM-9' })
    }], {}, 0, ctx);
    const det = extrairDetPags(xml)[0];
    assert.equal(resolverIndPagDetPag({ forma_pagamento: 'cartao_credito', parcelas: 3 }), '1');
    assert.match(det, /<indPag>1<\/indPag>/);
    assert.match(det, /<CNPJReceb>65957340000150<\/CNPJReceb>/);
    assert.match(det, /<idTermPag>PDV-TERM-9<\/idTermPag>/);
    assert.match(det, /<cAut>AUTH91<\/cAut>\s*<CNPJReceb>/);
  });

  it('3) débito integrado: tPag=04 + vinculação', () => {
    const xml = montarPagamentos([{
      forma_pagamento: 'cartao_debito',
      valor: 40,
      tef: tefAprovado({ autorizacao: 'DEB01' })
    }], {}, 0, ctx);
    const det = extrairDetPags(xml)[0];
    assert.match(det, /<indPag>0<\/indPag>\s*<tPag>04<\/tPag>/);
    assert.match(det, /<CNPJReceb>65957340000150<\/CNPJReceb>/);
  });

  it('4) dinheiro: sem card / sem CNPJReceb / sem idTermPag', () => {
    const xml = montarPagamentos([{ forma_pagamento: 'dinheiro', valor: 10 }], {}, 0, ctx);
    const det = extrairDetPags(xml)[0];
    assert.match(det, /<tPag>01<\/tPag>/);
    assert.doesNotMatch(det, /<card>/);
    assert.doesNotMatch(det, /CNPJReceb|idTermPag/);
  });

  it('5) PIX integrado: tPag=17 + CNPJReceb; idTermPag ausente se não informado', () => {
    const xml = montarPagamentos([{
      forma_pagamento: 'pix',
      valor: 25,
      tef: {
        transacao_id: '92',
        status: 'aprovado',
        cnpj_credenciadora: CREDENCIADORA,
        autorizacao: 'E2E1234567890123456789012345678'
      }
    }], {}, 0, ctx);
    const det = extrairDetPags(xml)[0];
    assert.match(det, /<tPag>17<\/tPag>/);
    assert.match(det, /<tpIntegra>1<\/tpIntegra>/);
    assert.match(det, /<CNPJReceb>65957340000150<\/CNPJReceb>/);
    assert.doesNotMatch(det, /<idTermPag>/);
    assert.match(det, /<cAut>E2E1234567890123456789012345678<\/cAut>/);
  });

  it('6) misto dinheiro + crédito: só o eletrônico leva card/vinculação', () => {
    const xml = montarPagamentos([
      { forma_pagamento: 'dinheiro', valor: 30 },
      {
        forma_pagamento: 'cartao_credito',
        valor: 70,
        parcelas: 2,
        tef: tefAprovado()
      }
    ], {}, 0, ctx);
    const dets = extrairDetPags(xml);
    assert.equal(dets.length, 2);
    assert.doesNotMatch(dets[0], /card|CNPJReceb/);
    assert.match(dets[1], /<CNPJReceb>65957340000150<\/CNPJReceb>/);
    assert.doesNotMatch(dets[1], /<idTermPag>/);
  });

  it('7) campos ausentes: sem contexto e sem id → não inventa', () => {
    const xml = montarPagamentos([{
      forma_pagamento: 'cartao_credito',
      valor: 10,
      tef: tefAprovado()
    }]);
    const det = extrairDetPags(xml)[0];
    assert.doesNotMatch(det, /CNPJReceb|idTermPag/);
    assert.match(det, /<CNPJ>12345678000190<\/CNPJ>/);
    assert.match(det, /<tBand>01<\/tBand>/);
    assert.match(det, /<cAut>AUTH91<\/cAut>/);
  });
});

describe('TEF-CREDITO-FISCAL-02 XSD + assinatura isolada', () => {
  it('8/9) NFC-e completa: XSD pré/pós assinatura + integridade DigestValue (sem transmitir)', () => {
    const built = buildNfceXml({
      config: cfg,
      venda: {
        total: 100,
        desconto: 0,
        valor_fiscal: 100,
        forma_pagamento: 'cartao_credito',
        pagamentos: [{
          forma_pagamento: 'cartao_credito',
          valor: 100,
          parcelas: 3,
          tef: tefAprovado({ idTermPag: 'TERM-HML-01' })
        }],
        cpf_cnpj_nota: '12345678909'
      },
      itens: [itemFiscal(100)],
      numero: 8702
    });

    assert.match(built.xmlSemAssinatura, /<CNPJReceb>65957340000150<\/CNPJReceb>/);
    assert.match(built.xmlSemAssinatura, /<idTermPag>TERM-HML-01<\/idTermPag>/);
    assert.match(built.xmlSemAssinatura, /<indPag>1<\/indPag>/);

    fs.writeFileSync(
      path.join(OUT_DIR, '01-xml-nfce-sem-assinatura.xml'),
      built.xmlSemAssinatura,
      'utf8'
    );

    const pre = validarXmlFiscal({
      xml: built.xmlSemAssinatura,
      fase: 'pre_assinatura',
      modeloDoc: '65',
      validarXsd: true
    });
    assert.equal(pre.ok, true);
    assert.ok(
      pre.checks.schema
      && (pre.checks.schema.status === 'XSD_OK'
        || pre.checks.schema.status === 'XSD_OK_SEM_ASSINATURA'),
      `XSD pré-assinatura: ${JSON.stringify(pre.checks.schema)}`
    );
    fs.writeFileSync(
      path.join(OUT_DIR, '02-xsd-pre-assinatura.json'),
      JSON.stringify({ ok: pre.ok, checks: pre.checks }, null, 2),
      'utf8'
    );

    const keys = gerarParChavesHomologacao();
    const xmlCompacto = compactarXml(built.xmlSemAssinatura);
    const assinatura = assinarNFe(xmlCompacto, keys.privateKeyPem, keys.certPem);
    assert.ok(assinatura.xmlAssinado.includes('<Signature'));
    assert.ok(assinatura.digestValue);

    const xmlAssinado = assinatura.xmlAssinado.startsWith('<?xml')
      ? assinatura.xmlAssinado
      : `<?xml version="1.0" encoding="UTF-8"?>${assinatura.xmlAssinado}`;

    fs.writeFileSync(path.join(OUT_DIR, '03-xml-nfce-assinada-isolada.xml'), xmlAssinado, 'utf8');
    fs.writeFileSync(path.join(OUT_DIR, '04-digest-value.txt'), assinatura.digestValue, 'utf8');

    const pos = validarXmlFiscal({
      xml: xmlAssinado,
      fase: 'pos_assinatura',
      modeloDoc: '65',
      validarXsd: true
    });
    assert.equal(pos.ok, true);
    assert.ok(pos.checks.assinatura.digestValue);
    assert.ok(
      pos.checks.schema && pos.checks.schema.status === 'XSD_OK',
      `XSD pós-assinatura: ${JSON.stringify(pos.checks.schema)}`
    );

    fs.writeFileSync(
      path.join(OUT_DIR, '05-xsd-pos-assinatura.json'),
      JSON.stringify({
        ok: pos.ok,
        digestValue: pos.checks.assinatura.digestValue,
        schema: pos.checks.schema,
        transmitidoSefaz: false,
        certificado: 'RSA autofirmado isolado (não A1 produção)'
      }, null, 2),
      'utf8'
    );
  });
});
