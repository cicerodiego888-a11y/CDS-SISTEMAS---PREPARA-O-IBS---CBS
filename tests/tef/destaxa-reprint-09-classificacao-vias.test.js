'use strict';

/**
 * DESTAXA-REPRINT-09 — classificação semântica das vias Destaxa.
 * Fixtures isoladas. Sem DLL, cobrança, estorno ou alteração de histórico.
 */

process.env.CDS_TEST_ISOLAR_BANCO = '1';
process.env.TEF_ENCRYPTION_KEY = process.env.TEF_ENCRYPTION_KEY || 'ab'.repeat(32);

const assert = require('node:assert/strict');
const test = require('node:test');
const path = require('path');
const fs = require('fs');
const sqlite3 = require('sqlite3').verbose();

const root = path.resolve(__dirname, '../..');
const {
  extrairEvidenciasRetorno00,
  classificarViasComprovanteDestaxa,
  identificarRotuloViaComprovante
} = require(path.join(root, 'backend/services/tef/destaxa/destaxaProtocolo'));
const cryptoService = require(path.join(root, 'backend/services/crypto/cryptoService'));
const {
  extrairViasDaLinha,
  montarRespostaReimpressaoLocal
} = require(path.join(root, 'backend/services/tef/destaxa/destaxaReimpressaoLocal'));
const tefContrato = require(path.join(root, 'backend/services/tef/tefContrato'));

const VIA_ESTAB = [
  '/\\/\\/\\/\\ Destaxa /\\/\\/\\/\\',
  '',
  'PIX - Via Estabelecimento',
  '',
  'Destaxa',
  'COMPRA PIX A VISTA',
  'VALOR:  R$ 3.00',
  'DOC: 027321'
].join('\r\n');

const VIA_CLIENTE = [
  '/\\/\\/\\/\\ Destaxa /\\/\\/\\/\\',
  '',
  'PIX - Via Cliente',
  '',
  'Destaxa',
  'COMPRA PIX A VISTA',
  'VALOR:  R$ 3.00',
  'DOC: 027321'
].join('\r\n');

const CUPOM_CARTAO = [
  '/\\/\\/ Destaxa 18.760.540/0001-39\\/\\/\\/',
  '',
  '               USEREDE               ',
  'COMPR:022111391    VALOR:         1.00',
  'ESTAB:                 017667967881238',
  'CARTAO: ************4745',
  'AUTORIZACAO: 211139'
].join('\r\n');

function saidaPix(ordem = 'estab_primeiro') {
  const v1 = ordem === 'estab_primeiro' ? VIA_ESTAB : VIA_CLIENTE;
  const v2 = ordem === 'estab_primeiro' ? VIA_CLIENTE : VIA_ESTAB;
  return [
    'transacao_nsu=27321',
    'transacao_autorizacao=auth-pix',
    'transacao_produto=PIX',
    `transacao_comprovante_1via=${v1}`,
    `transacao_comprovante_2via=${v2}`
  ].join(';');
}

test('identificarRotuloViaComprovante — cliente, estabelecimento, conflito, ausente', () => {
  assert.equal(identificarRotuloViaComprovante(VIA_CLIENTE).rotulo, 'cliente');
  assert.equal(identificarRotuloViaComprovante(VIA_ESTAB).rotulo, 'estabelecimento');
  assert.equal(identificarRotuloViaComprovante(CUPOM_CARTAO).rotulo, null);
  assert.equal(identificarRotuloViaComprovante(CUPOM_CARTAO).motivo, 'sem_rotulo');
  const conflito = identificarRotuloViaComprovante('Via Cliente e Via Estabelecimento');
  assert.equal(conflito.rotulo, null);
  assert.equal(conflito.motivo, 'conflito_interno');
});

test('1) PIX 1ª Estabelecimento / 2ª Cliente → associação correta', () => {
  const evid = extrairEvidenciasRetorno00({ saida: saidaPix('estab_primeiro') });
  assert.equal(evid.comprovanteCliente, VIA_CLIENTE);
  assert.equal(evid.comprovanteLoja, VIA_ESTAB);
  assert.equal(evid.viasClassificacao.conclusivo, true);
  assert.equal(evid.viasClassificacao.estrategia, 'rotulo_semantico');
  // Campos Destaxa brutos preservam a ordem original
  assert.equal(evid.transacao_comprovante_1via, VIA_ESTAB);
  assert.equal(evid.transacao_comprovante_2via, VIA_CLIENTE);
});

test('2) PIX ordem invertida → associação correta (independe da ordem)', () => {
  const evid = extrairEvidenciasRetorno00({ saida: saidaPix('cliente_primeiro') });
  assert.equal(evid.comprovanteCliente, VIA_CLIENTE);
  assert.equal(evid.comprovanteLoja, VIA_ESTAB);
  assert.equal(evid.viasClassificacao.conclusivo, true);
  assert.equal(evid.transacao_comprovante_1via, VIA_CLIENTE);
  assert.equal(evid.transacao_comprovante_2via, VIA_ESTAB);
});

test('3) Cartão sem rótulos → comportamento atual (1via→cliente, 2via→loja)', () => {
  const via2 = `${CUPOM_CARTAO}\r\nCOPIA LOJA`;
  const saida = [
    'transacao_nsu=2338',
    'transacao_tipo_cartao=Debito',
    `transacao_comprovante_1via=${CUPOM_CARTAO}`,
    `transacao_comprovante_2via=${via2}`
  ].join(';');
  const evid = extrairEvidenciasRetorno00({ saida });
  assert.equal(evid.comprovanteCliente, CUPOM_CARTAO);
  assert.equal(evid.comprovanteLoja, via2);
  assert.equal(evid.viasClassificacao.conclusivo, false);
  assert.equal(evid.viasClassificacao.estrategia, 'fallback_ordem_destaxa');
  assert.equal(evid.viasClassificacao.motivo, 'rotulo_ausente');
});

test('4) Duas vias idênticas sem rótulo → fallback preservado', () => {
  const c = classificarViasComprovanteDestaxa(CUPOM_CARTAO, CUPOM_CARTAO);
  assert.equal(c.conclusivo, false);
  assert.equal(c.comprovanteCliente, CUPOM_CARTAO);
  assert.equal(c.comprovanteLoja, CUPOM_CARTAO);
  assert.equal(c.motivo, 'rotulo_ausente');
});

test('5) Rótulo ausente (só uma via rotulada) → fallback seguro', () => {
  const c = classificarViasComprovanteDestaxa(VIA_ESTAB, CUPOM_CARTAO);
  assert.equal(c.conclusivo, false);
  assert.equal(c.motivo, 'rotulo_ausente');
  assert.equal(c.comprovanteCliente, VIA_ESTAB);
  assert.equal(c.comprovanteLoja, CUPOM_CARTAO);
});

test('6) Rótulos duplicados → fallback seguro', () => {
  const c = classificarViasComprovanteDestaxa(VIA_CLIENTE, `OUTRA\r\nPIX - Via Cliente`);
  assert.equal(c.conclusivo, false);
  assert.equal(c.motivo, 'rotulos_duplicados');
  assert.equal(c.comprovanteCliente, VIA_CLIENTE);
});

test('7) Rótulos conflitantes (ambos no mesmo texto) → fallback seguro', () => {
  const bagunca = 'PIX - Via Cliente / Via Estabelecimento';
  const c = classificarViasComprovanteDestaxa(bagunca, VIA_CLIENTE);
  assert.equal(c.conclusivo, false);
  assert.equal(c.motivo, 'rotulo_conflitante');
  assert.equal(c.comprovanteCliente, bagunca);
  assert.equal(c.comprovanteLoja, VIA_CLIENTE);
});

test('8) Conteúdo original preservado integralmente', () => {
  const evid = extrairEvidenciasRetorno00({ saida: saidaPix('estab_primeiro') });
  assert.equal(evid.comprovanteCliente.includes('PIX - Via Cliente'), true);
  assert.equal(evid.comprovanteLoja.includes('PIX - Via Estabelecimento'), true);
  assert.equal(evid.comprovanteCliente, VIA_CLIENTE);
  assert.equal(evid.comprovanteLoja, VIA_ESTAB);
  assert.doesNotMatch(evid.comprovanteCliente, /\[inventado\]/i);
});

test('9) Criptografia e persistência sem regressão (associação semântica → colunas)', async () => {
  const evid = extrairEvidenciasRetorno00({ saida: saidaPix('estab_primeiro') });
  const db = new sqlite3.Database(':memory:');
  const run = (sql, params = []) => new Promise((resolve, reject) => {
    db.run(sql, params, function (err) {
      if (err) reject(err);
      else resolve(this);
    });
  });
  const get = (sql, params = []) => new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row || null)));
  });

  await run(`
    CREATE TABLE tef_transacoes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      comprovante_cliente TEXT,
      comprovante_estabelecimento TEXT
    )`);

  const cliEnc = cryptoService.criptografar(evid.comprovanteCliente);
  const lojEnc = cryptoService.criptografar(evid.comprovanteLoja);
  await run(
    'INSERT INTO tef_transacoes (comprovante_cliente, comprovante_estabelecimento) VALUES (?, ?)',
    [cliEnc, lojEnc]
  );
  const row = await get('SELECT * FROM tef_transacoes WHERE id = 1');
  assert.equal(cryptoService.descriptografar(row.comprovante_cliente), VIA_CLIENTE);
  assert.equal(cryptoService.descriptografar(row.comprovante_estabelecimento), VIA_ESTAB);
  db.close();
});

test('10) Reimpressão Portador/Lojista/Todas consomem campos internos corretos', () => {
  const evid = extrairEvidenciasRetorno00({ saida: saidaPix('estab_primeiro') });
  const linha = {
    comprovante_cliente: evid.comprovanteCliente,
    comprovante_estabelecimento: evid.comprovanteLoja
  };
  const vias = extrairViasDaLinha(linha, cryptoService);
  assert.equal(vias.ok, true);
  assert.equal(vias.cliente, VIA_CLIENTE);
  assert.equal(vias.loja, VIA_ESTAB);

  const portador = montarRespostaReimpressaoLocal({
    tipo: 'cliente',
    vias,
    criarRespostaReimpressao: tefContrato.criarRespostaReimpressao,
    transacaoId: 1
  });
  assert.equal(portador.sucesso, true);
  assert.equal(portador.comprovanteCliente, VIA_CLIENTE);
  assert.match(portador.comprovanteCliente, /Via Cliente/);

  const lojista = montarRespostaReimpressaoLocal({
    tipo: 'loja',
    vias,
    criarRespostaReimpressao: tefContrato.criarRespostaReimpressao,
    transacaoId: 1
  });
  assert.equal(lojista.sucesso, true);
  assert.equal(lojista.comprovanteLoja, VIA_ESTAB);
  assert.match(lojista.comprovanteLoja, /Via Estabelecimento/);

  const todos = montarRespostaReimpressaoLocal({
    tipo: 'todos',
    vias,
    criarRespostaReimpressao: tefContrato.criarRespostaReimpressao,
    transacaoId: 1
  });
  assert.equal(todos.sucesso, true);
  assert.equal(todos.comprovanteCliente, VIA_CLIENTE);
  assert.equal(todos.comprovanteLoja, VIA_ESTAB);
});

test('legado 51.25 — VIA CLIENTE / VIA LOJA sem Estabelecimento → fallback (sem regressão)', () => {
  const saida = [
    'transacao_nsu=998877',
    'transacao_autorizacao=AUTH55',
    'transacao_comprovante_1via=VIA CLIENTE 51.25',
    'transacao_comprovante_2via=VIA LOJA 51.25'
  ].join(';');
  const evid = extrairEvidenciasRetorno00({ saida });
  // "VIA LOJA" não é "Via Estabelecimento" → inconclusivo → ordem Destaxa
  assert.equal(evid.comprovanteCliente, 'VIA CLIENTE 51.25');
  assert.equal(evid.comprovanteLoja, 'VIA LOJA 51.25');
  assert.equal(evid.viasClassificacao.conclusivo, false);
});

test('contrato estático — UI REPRINT-06 e histórico não tocados nesta sprint', () => {
  const proto = fs.readFileSync(
    path.join(root, 'backend/services/tef/destaxa/destaxaProtocolo.js'),
    'utf8'
  );
  assert.match(proto, /classificarViasComprovanteDestaxa/);
  assert.match(proto, /rotulo_semantico/);
  assert.match(proto, /fallback_ordem_destaxa/);

  // Adapter de reimpressão não foi alterado para swap histórico
  const adapter = fs.readFileSync(
    path.join(root, 'backend/services/tef/adapters/DestaxaRealAdapter.js'),
    'utf8'
  );
  assert.doesNotMatch(
    adapter.slice(adapter.indexOf('async reimprimirComprovante')),
    /UPDATE tef_transacoes SET comprovante/
  );
});
