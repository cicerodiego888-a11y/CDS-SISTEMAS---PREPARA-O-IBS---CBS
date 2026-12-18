'use strict';

/**
 * DESTAXA-CPF-12 — CPF do consumidor: persistência sequencial → XML &lt;dest&gt; → DANFE.
 * Isolado: sem SEFAZ, sem retransmitir NFC-e, sem alterar banco oficial.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const logica = require('../../backend/services/pdv/pdvCpfConsumidorLogica');
const { validarCpf } = require('../../backend/services/cadastro/documentoCpfCnpj');
const { buildNfceXml } = require('../../backend/services/fiscal/xmlBuilder');
const { gerarDanfeHtml, montarDadosDanfe } = require('../../backend/services/fiscal/danfe');

const CPF_VALIDO = '52998224725';
const CPF_MASCARA = '529.***.***-25';
assert.ok(validarCpf(CPF_VALIDO), 'fixture CPF deve ter DV válido');

const ROOT = path.resolve(__dirname, '../..');
const PDV = fs.readFileSync(path.join(ROOT, 'frontend/pdv/js/pdv.js'), 'utf8');
const AGUARDANDO = fs.readFileSync(
  path.join(ROOT, 'backend/services/vendas/VendaAguardandoTefService.js'),
  'utf8'
);

const CONFIG = {
  cnpj: '65957340000150',
  razao_social: 'EMPRESA HML LTDA',
  nome_fantasia: 'LOJA HML',
  inscricao_estadual: '123456789',
  crt: '1',
  endereco: 'RUA TESTE',
  numero: '100',
  bairro: 'CENTRO',
  municipio: 'FORTALEZA',
  codigo_municipio: '2304400',
  uf: 'CE',
  cep: '60000000',
  telefone: '8533334444',
  ambiente: 2,
  serie_nfce: 1,
  csc_id: '1',
  csc_token: 'TOKENHML'
};

function itemFiscal(valor = 25) {
  return {
    produto_id: 1,
    produto_nome: 'ITEM HML',
    quantidade: 1,
    quantidade_fiscal: 1,
    quantidade_nao_fiscal: 0,
    valor_fiscal: valor,
    valor_nao_fiscal: 0,
    preco_unitario: valor,
    subtotal: valor,
    ncm: '22021000',
    cfop: '5102',
    csosn: '102',
    origem: '0',
    unidade: 'UN',
    item_fiscal: 1
  };
}

let ok = 0;
let falhas = 0;

function test(nome, fn) {
  return Promise.resolve()
    .then(() => fn())
    .then(() => {
      ok += 1;
      console.log(`  OK  ${nome}`);
    })
    .catch((err) => {
      falhas += 1;
      console.error(`  FAIL  ${nome}`);
      console.error(`        ${err && err.stack ? err.stack : err}`);
    });
}

async function main() {
  console.log('\n=== DESTAXA-CPF-12 — CPF consumidor XML/DANFE ===\n');

  await test('payload sequencial PDV inclui cpf_cnpj_nota', () => {
    const inicio = PDV.indexOf('async function montarPayloadVendaAguardandoTefSequencialPdv');
    const fim = PDV.indexOf('function prepararDelegacaoUnitariaSequencialPdv');
    assert.ok(inicio >= 0 && fim > inicio);
    const bloco = PDV.slice(inicio, fim);
    assert.match(bloco, /cpf_cnpj_nota:\s*cpfSequencial/);
    assert.match(bloco, /obterCpfConsumidorVendaPdv/);
  });

  await test('confirmação TEF PDV reenvia cpf_cnpj_nota', () => {
    const inicio = PDV.indexOf('async function confirmarVendaComTefPdv');
    const fim = PDV.indexOf('async function cancelarVendaAguardandoTefPdv');
    assert.ok(inicio >= 0 && fim > inicio);
    const bloco = PDV.slice(inicio, fim);
    assert.match(bloco, /cpf_cnpj_nota:\s*cpfConfirmacao/);
  });

  await test('backend sincroniza CPF antes da emissão (unitário e multi-TEF)', () => {
    assert.match(AGUARDANDO, /sincronizarCpfConsumidorAntesEmissao/);
    assert.match(AGUARDANDO, /normalizarCpfCnpjNotaPersistencia/);
    assert.ok(
      (AGUARDANDO.match(/sincronizarCpfConsumidorAntesEmissao\(/g) || []).length >= 3,
      'helper definido + 2 pontos de chamada'
    );
  });

  await test('decisão de sync: aplica só se venda sem CPF', () => {
    assert.deepStrictEqual(
      logica.decidirSincronizacaoCpfAntesEmissao({
        cpfAtualVenda: null,
        cpfBody: CPF_VALIDO
      }),
      { aplicar: true, valor: CPF_VALIDO, codigo: 'APLICAR' }
    );
    assert.strictEqual(
      logica.decidirSincronizacaoCpfAntesEmissao({
        cpfAtualVenda: CPF_VALIDO,
        cpfBody: CPF_VALIDO
      }).aplicar,
      false
    );
    assert.strictEqual(
      logica.decidirSincronizacaoCpfAntesEmissao({
        cpfAtualVenda: '39053344705',
        cpfBody: CPF_VALIDO
      }).codigo,
      'CONFLITO_PRESERVA_VENDA'
    );
  });

  await test('XML NFC-e com CPF monta <dest><CPF>', () => {
    const built = buildNfceXml({
      config: CONFIG,
      venda: {
        total: 25,
        valor_fiscal: 25,
        desconto: 0,
        pagamentos: [{ forma_pagamento: 'cartao_debito', valor: 25 }],
        cpf_cnpj_nota: CPF_VALIDO
      },
      itens: [itemFiscal(25)],
      numero: 12001
    });
    assert.match(built.xmlSemAssinatura, new RegExp(`<dest>[\\s\\S]*<CPF>${CPF_VALIDO}</CPF>`));
    assert.match(built.xmlSemAssinatura, /<indIEDest>9<\/indIEDest>/);
    console.log(`        XML (mascarado): <CPF>${CPF_MASCARA}</CPF> presente no <dest>`);
  });

  await test('XML NFC-e sem CPF não inventa <dest>', () => {
    const built = buildNfceXml({
      config: CONFIG,
      venda: {
        total: 25,
        valor_fiscal: 25,
        desconto: 0,
        pagamentos: [{ forma_pagamento: 'cartao_debito', valor: 25 }],
        cpf_cnpj_nota: null
      },
      itens: [itemFiscal(25)],
      numero: 12002
    });
    assert.doesNotMatch(built.xmlSemAssinatura, /<dest>/);
  });

  await test('extrair CPF do XML autorizado (somente leitura)', () => {
    const xml = `<NFe><infNFe><dest><CPF>${CPF_VALIDO}</CPF><indIEDest>9</indIEDest></dest></infNFe></NFe>`;
    assert.strictEqual(logica.extrairCpfCnpjDestinatarioXml(xml), CPF_VALIDO);
    assert.strictEqual(logica.extrairCpfCnpjDestinatarioXml('<NFe></NFe>'), '');
  });

  await test('DANFE exibe CPF a partir de venda.cpf_cnpj_nota', async () => {
    const html = await gerarDanfeHtml({
      venda: {
        total: 25,
        cpf_cnpj_nota: CPF_VALIDO,
        pagamentos: [{ forma_pagamento: 'cartao_debito', valor: 25 }]
      },
      itens: [{
        produto_nome: 'ITEM HML',
        quantidade_fiscal: 1,
        valor_fiscal: 25,
        preco_unitario: 25
      }],
      empresa: { nomeFantasia: 'Loja HML', cnpj: '65957340000150' },
      chave: '23260865957340000150650010000120011433162957',
      numero: 12001,
      serie: 1,
      nota: { tpAmb: 2 }
    });
    assert.match(html, /CPF\/CNPJ do Consumidor/);
    assert.match(html, /529\.982\.247-25/);
  });

  await test('DANFE fallback: CPF só no XML autorizado (venda sem coluna)', async () => {
    const xml = `<NFe><infNFe><dest><CPF>${CPF_VALIDO}</CPF><indIEDest>9</indIEDest></dest></infNFe></NFe>`;
    const dados = await montarDadosDanfe({
      venda: {
        total: 25,
        cpf_cnpj_nota: null,
        pagamentos: [{ forma_pagamento: 'dinheiro', valor: 25 }]
      },
      itens: [{
        produto_nome: 'ITEM',
        quantidade_fiscal: 1,
        valor_fiscal: 25,
        preco_unitario: 25
      }],
      empresa: { nomeFantasia: 'Loja', cnpj: '00000000000000' },
      chave: '23260865957340000150650010000120021433162957',
      numero: 12002,
      serie: 1,
      nota: { tpAmb: 2, xml_autorizado: xml }
    });
    assert.strictEqual(dados.consumidorDoc, CPF_VALIDO);
    assert.match(dados.consumidorDocFmt, /529\.982\.247-25/);
  });

  await test('DANFE sem CPF continua sem seção de consumidor', async () => {
    const html = await gerarDanfeHtml({
      venda: {
        total: 25,
        cpf_cnpj_nota: null,
        pagamentos: [{ forma_pagamento: 'dinheiro', valor: 25 }]
      },
      itens: [{
        produto_nome: 'ITEM',
        quantidade_fiscal: 1,
        valor_fiscal: 25,
        preco_unitario: 25
      }],
      empresa: { nomeFantasia: 'Loja', cnpj: '00000000000000' },
      chave: '23260865957340000150650010000120031433162957',
      numero: 12003,
      serie: 1
    });
    assert.doesNotMatch(html, /CPF\/CNPJ do Consumidor/);
  });

  await test('teclado e PinPad usam o mesmo campo fiscal (fonte)', () => {
    assert.match(PDV, /associarCpfConsumidorVendaPdv/);
    assert.match(PDV, /window\.__pdvCpfConsumidorVenda = digitos/);
    assert.match(PDV, /dados\.cpf_cnpj_nota = cpfUnico/);
  });

  console.log(`\nResultado: ${ok} ok, ${falhas} falha(s)\n`);
  if (falhas > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
