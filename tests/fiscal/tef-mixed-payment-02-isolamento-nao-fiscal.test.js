'use strict';

/**
 * TEF-MIXED-PAYMENT-02 — Isolamento absoluto de itens não fiscais (A–H).
 * Offline: sem SEFAZ, sem cobrança, sem alteração de banco oficial.
 */

const assert = require('node:assert/strict');
const { describe, it } = require('node:test');

const {
  itemEntraNaDocumentoFiscal,
  segregarItensParaDocumentoFiscal,
  assertConjuntoFiscalIsolado,
  assertPersistenciaItensAlinhadaAoCabecalho,
  aplicarDistribuicaoNosItensComerciais,
  resolverParcelasMotorItemPersistencia,
  somarValorFiscalItens
} = require('../../backend/services/fiscal/segregarItensFiscaisDocumento');
const { buildNfceXml } = require('../../backend/services/fiscal/xmlBuilder');

const CONFIG = {
  ambiente: 2,
  serie: 1,
  uf: 'CE',
  codigoUf: '23',
  crt: '1',
  cnpj: '68645756000121',
  ie: '073590150',
  nomeEmpresa: 'TESTE MIXED 02',
  municipioCodigo: '2307304',
  codigo_municipio: '2307304',
  municipioNome: 'Juazeiro do Norte',
  logradouro: 'Rua A',
  numeroEndereco: '1',
  numero: '1',
  bairro: 'Centro',
  cep: '63000000',
  idCSC: '00001',
  tokenCSC: 'AAAA',
  certificadoPath: null,
  certificadoSenha: null,
  urls: { consultaQr: 'https://example.local/qr', consultaChave: 'https://example.local/chave' },
  csosn_padrao: '102'
};

function itemBase(id, nome, extra = {}) {
  return {
    produto_id: id,
    produto_nome: nome,
    ncm: '19053200',
    produto_ncm: '19053200',
    cfop: '5102',
    csosn: '102',
    origem: 0,
    unidade: 'UN',
    quantidade: 1,
    preco_unitario: 1,
    ...extra
  };
}

/** Cenário de referência: fiscal R$1,00 + não fiscal R$1,99 */
function cenarioReferencia() {
  const fiscal = itemBase(230, 'PRODUTO FISCAL', {
    quantidade: 1,
    quantidade_fiscal: 1,
    quantidade_nao_fiscal: 0,
    preco_unitario: 1,
    subtotal: 1,
    valor_fiscal: 1,
    valor_nao_fiscal: 0
  });
  const naoFiscal = itemBase(159, 'PRODUTO NAO FISCAL', {
    quantidade: 1,
    quantidade_fiscal: 0,
    quantidade_nao_fiscal: 1,
    preco_unitario: 1.99,
    subtotal: 1.99,
    valor_fiscal: 0,
    valor_nao_fiscal: 1.99
  });
  return { fiscal, naoFiscal, venda: { total: 2.99, valor_fiscal: 1, valor_nao_fiscal: 1.99, desconto: 0 } };
}

function capturar(fn) {
  try {
    fn();
    return null;
  } catch (e) {
    return e;
  }
}

describe('TEF-MIXED-02 A — venda exclusivamente fiscal', () => {
  it('segrega e monta XML só com o item fiscal; vProd=vNF', () => {
    const item = itemBase(10, 'SO FISCAL', {
      quantidade_fiscal: 1,
      quantidade_nao_fiscal: 0,
      valor_fiscal: 5.5,
      valor_nao_fiscal: 0,
      preco_unitario: 5.5,
      subtotal: 5.5
    });
    const seg = segregarItensParaDocumentoFiscal([item]);
    assert.equal(seg.itensFiscais.length, 1);
    assert.equal(seg.itensNaoFiscal.length, 0);
    assert.equal(seg.totalFiscal, 5.5);

    const built = buildNfceXml({
      config: CONFIG,
      venda: {
        total: 5.5,
        valor_fiscal: 5.5,
        desconto: 0,
        pagamentos: [{ forma_pagamento: 'dinheiro', valor: 5.5 }]
      },
      itens: seg.itensFiscais,
      numero: 9001
    });
    assert.equal(built.valores.vProd, 5.5);
    assert.equal(built.valores.vNF, 5.5);
    assert.match(built.xmlSemAssinatura, /<vProd>5\.50<\/vProd>/);
    assert.match(built.xmlSemAssinatura, /<vNF>5\.50<\/vNF>/);
    assert.equal((built.xmlSemAssinatura.match(/<det nItem="/g) || []).length, 1);
  });
});

describe('TEF-MIXED-02 B — venda exclusivamente não fiscal', () => {
  it('não gera conjunto fiscal; assert com cabeçalho fiscal positivo bloqueia', () => {
    const item = itemBase(11, 'SO NF', {
      quantidade_fiscal: 0,
      quantidade_nao_fiscal: 1,
      valor_fiscal: 0,
      valor_nao_fiscal: 3.5,
      preco_unitario: 3.5,
      subtotal: 3.5
    });
    const seg = segregarItensParaDocumentoFiscal([item]);
    assert.equal(seg.itensFiscais.length, 0);
    assert.equal(seg.itensNaoFiscal.length, 1);
    assert.equal(itemEntraNaDocumentoFiscal(item), false);

    const err = capturar(() => assertConjuntoFiscalIsolado({
      itensFiscais: [item],
      itensOriginais: [item],
      venda: { valor_fiscal: 3.5 }
    }));
    assert.ok(err);
    assert.equal(err.codigo, 'ITEM_NAO_FISCAL_NO_CONJUNTO_FISCAL');
  });
});

describe('TEF-MIXED-02 C — mista 1 fiscal + 1 não fiscal (cenário referência)', () => {
  it('XML contém só o fiscal; vProd=vNF=1,00; produto 159 ausente', () => {
    const { fiscal, naoFiscal, venda } = cenarioReferencia();
    const seg = segregarItensParaDocumentoFiscal([fiscal, naoFiscal]);
    assert.equal(seg.itensFiscais.length, 1);
    assert.equal(seg.itensFiscais[0].produto_id, 230);
    assert.equal(seg.totalFiscal, 1);
    assert.equal(seg.itensNaoFiscal.length, 1);
    assert.equal(seg.itensNaoFiscal[0].produto_id, 159);

    assertConjuntoFiscalIsolado({
      itensFiscais: seg.itensFiscais,
      itensOriginais: [fiscal, naoFiscal],
      venda
    });

    const built = buildNfceXml({
      config: CONFIG,
      venda: {
        ...venda,
        pagamentos: [{ forma_pagamento: 'dinheiro', valor: 1 }]
      },
      itens: seg.itensFiscais,
      numero: 9002
    });
    assert.equal(built.valores.vProd, 1);
    assert.equal(built.valores.vNF, 1);
    assert.match(built.xmlSemAssinatura, /<vProd>1\.00<\/vProd>/);
    assert.match(built.xmlSemAssinatura, /<vNF>1\.00<\/vNF>/);
    assert.doesNotMatch(built.xmlSemAssinatura, /1\.99/);
    assert.doesNotMatch(built.xmlSemAssinatura, /<cProd>159<\/cProd>/);
    assert.equal((built.xmlSemAssinatura.match(/<det nItem="/g) || []).length, 1);
  });
});

describe('TEF-MIXED-02 D — mista vários de cada classificação', () => {
  it('mantém só parcelas fiscais e total fiscal', () => {
    const itens = [
      itemBase(1, 'F1', { quantidade_fiscal: 1, quantidade_nao_fiscal: 0, valor_fiscal: 2, valor_nao_fiscal: 0, subtotal: 2 }),
      itemBase(2, 'F2', { quantidade_fiscal: 2, quantidade_nao_fiscal: 0, valor_fiscal: 4, valor_nao_fiscal: 0, quantidade: 2, subtotal: 4 }),
      itemBase(3, 'NF1', { quantidade_fiscal: 0, quantidade_nao_fiscal: 1, valor_fiscal: 0, valor_nao_fiscal: 7, subtotal: 7, preco_unitario: 7 }),
      itemBase(4, 'NF2', { quantidade_fiscal: 0, quantidade_nao_fiscal: 3, valor_fiscal: 0, valor_nao_fiscal: 9, quantidade: 3, subtotal: 9, preco_unitario: 3 })
    ];
    const seg = segregarItensParaDocumentoFiscal(itens);
    assert.equal(seg.itensFiscais.length, 2);
    assert.equal(seg.itensNaoFiscal.length, 2);
    assert.equal(seg.totalFiscal, 6);
    assertConjuntoFiscalIsolado({
      itensFiscais: seg.itensFiscais,
      itensOriginais: itens,
      venda: { valor_fiscal: 6, total: 22 }
    });
  });
});

describe('TEF-MIXED-02 E — inserção direta de não fiscal no conjunto fiscal', () => {
  it('bloqueia fail-closed', () => {
    const { fiscal, naoFiscal, venda } = cenarioReferencia();
    const err = capturar(() => assertConjuntoFiscalIsolado({
      itensFiscais: [fiscal, naoFiscal],
      itensOriginais: [fiscal, naoFiscal],
      venda
    }));
    assert.ok(err);
    assert.equal(err.codigo, 'ITEM_NAO_FISCAL_NO_CONJUNTO_FISCAL');

    const errXml = capturar(() => buildNfceXml({
      config: CONFIG,
      venda: { ...venda, pagamentos: [{ forma_pagamento: 'dinheiro', valor: 1 }] },
      itens: [fiscal, naoFiscal],
      numero: 9003
    }));
    assert.ok(errXml);
    assert.equal(errXml.codigo, 'ITEM_NAO_FISCAL_NO_CONJUNTO_FISCAL');
  });
});

describe('TEF-MIXED-02 F — divergência classificação / gerador XML (caso NFC-e 1000007)', () => {
  it('itens gravados como 100% fiscais com cabeçalho misto bloqueiam emissão', () => {
    // Reprodução da causa raiz: header F=1 / NF=1.99, mas linhas com valor_fiscal=subtotal
    const p159 = itemBase(159, 'HOMOLOG SEM VALOR FISCAL', {
      quantidade: 1,
      quantidade_fiscal: 1,
      quantidade_nao_fiscal: 0,
      valor_fiscal: 1.99,
      valor_nao_fiscal: 0,
      subtotal: 1.99,
      preco_unitario: 1.99
    });
    const p230 = itemBase(230, 'PRODUTO FISCAL', {
      quantidade_fiscal: 1,
      quantidade_nao_fiscal: 0,
      valor_fiscal: 1,
      valor_nao_fiscal: 0,
      subtotal: 1
    });
    const venda = { total: 2.99, valor_fiscal: 1, valor_nao_fiscal: 1.99, desconto: 0 };
    const seg = segregarItensParaDocumentoFiscal([p159, p230]);
    assert.equal(seg.itensFiscais.length, 2);
    assert.equal(somarValorFiscalItens(seg.itensFiscais), 2.99);

    const err = capturar(() => assertConjuntoFiscalIsolado({
      itensFiscais: seg.itensFiscais,
      itensOriginais: [p159, p230],
      venda
    }));
    assert.ok(err);
    assert.equal(err.codigo, 'FISCAL_ITENS_DIVERGEM_CABECALHO');

    const errXml = capturar(() => buildNfceXml({
      config: CONFIG,
      venda: { ...venda, pagamentos: [{ forma_pagamento: 'dinheiro', valor: 1 }] },
      itens: seg.itensFiscais,
      numero: 9004
    }));
    assert.ok(errXml);
    assert.equal(errXml.codigo, 'FISCAL_ITENS_DIVERGEM_CABECALHO');
  });

  it('catálogo produto_item_fiscal=0 veta mesmo com parcela forjada', () => {
    const forjado = itemBase(159, 'CATALOGO NF', {
      produto_item_fiscal: 0,
      quantidade_fiscal: 1,
      valor_fiscal: 1.99,
      quantidade_nao_fiscal: 0,
      valor_nao_fiscal: 0
    });
    assert.equal(itemEntraNaDocumentoFiscal(forjado), false);
    const err = capturar(() => assertConjuntoFiscalIsolado({
      itensFiscais: [forjado],
      venda: { valor_fiscal: 1.99 }
    }));
    assert.ok(err);
    assert.equal(err.codigo, 'ITEM_NAO_FISCAL_NO_CONJUNTO_FISCAL');
  });
});

describe('TEF-MIXED-02 G/H — vProd, vNF e ausência de dados NF no XML', () => {
  it('confirma totais e nenhum dado do não fiscal em qualquer grupo', () => {
    const { fiscal, naoFiscal, venda } = cenarioReferencia();
    const seg = segregarItensParaDocumentoFiscal([fiscal, naoFiscal]);
    const built = buildNfceXml({
      config: CONFIG,
      venda: { ...venda, pagamentos: [{ forma_pagamento: 'pix', valor: 1 }] },
      itens: seg.itensFiscais,
      numero: 9005
    });
    const xml = built.xmlSemAssinatura;
    assert.equal(built.valores.vProd, 1);
    assert.equal(built.valores.vNF, 1);
    assert.match(xml, /<vProd>1\.00<\/vProd>/);
    assert.match(xml, /<vNF>1\.00<\/vNF>/);
    assert.doesNotMatch(xml, /1\.99/);
    assert.doesNotMatch(xml, /<cProd>159<\/cProd>/);
    assert.doesNotMatch(xml, /PRODUTO NAO FISCAL/);
    // Homologação SEFAZ força xProd do 1º item; garante um único <det>.
    assert.equal((xml.match(/<det nItem="/g) || []).length, 1);
    assert.match(xml, /<vUnCom>1\.0000000000<\/vUnCom>|<vUnCom>1\.00<\/vUnCom>/);
  });
});

describe('TEF-MIXED-02 — PDV merge + persistência TEF (origem da falha)', () => {
  it('aplicarDistribuicaoNosItensComerciais grava parcelas do Motor', () => {
    const comerciais = [
      { produto_id: 230, quantidade: 1, preco_unitario: 1, subtotal: 1 },
      { produto_id: 159, quantidade: 1, preco_unitario: 1.99, subtotal: 1.99 }
    ];
    const dist = [
      { produto_id: 230, quantidade_fiscal: 1, quantidade_nao_fiscal: 0, valor_fiscal: 1, valor_nao_fiscal: 0 },
      { produto_id: 159, quantidade_fiscal: 0, quantidade_nao_fiscal: 1, valor_fiscal: 0, valor_nao_fiscal: 1.99 }
    ];
    const merged = aplicarDistribuicaoNosItensComerciais(comerciais, dist);
    assert.equal(merged[0].valor_fiscal, 1);
    assert.equal(merged[1].valor_fiscal, 0);
    assert.equal(merged[1].valor_nao_fiscal, 1.99);
    assert.equal(merged[1].item_fiscal, 0);
  });

  it('sem campos do Motor não promove comercial a fiscal', () => {
    const p = resolverParcelasMotorItemPersistencia({
      produto_id: 159,
      quantidade: 1,
      preco_unitario: 1.99,
      subtotal: 1.99
    });
    assert.equal(p.motorAusente, true);
    assert.equal(p.valor_fiscal, 0);
    assert.equal(p.valor_nao_fiscal, 1.99);
  });

  it('persistência exige alinhamento soma itens × cabeçalho', () => {
    const err = capturar(() => assertPersistenciaItensAlinhadaAoCabecalho([
      { produto_id: 230, quantidade: 1, subtotal: 1, preco_unitario: 1 }
    ], 1));
    assert.ok(err);
    assert.equal(err.codigo, 'ITENS_SEM_PARCELA_MOTOR');

    assertPersistenciaItensAlinhadaAoCabecalho([
      {
        produto_id: 230,
        quantidade: 1,
        subtotal: 1,
        quantidade_fiscal: 1,
        quantidade_nao_fiscal: 0,
        valor_fiscal: 1,
        valor_nao_fiscal: 0
      },
      {
        produto_id: 159,
        quantidade: 1,
        subtotal: 1.99,
        quantidade_fiscal: 0,
        quantidade_nao_fiscal: 1,
        valor_fiscal: 0,
        valor_nao_fiscal: 1.99
      }
    ], 1);
  });
});
