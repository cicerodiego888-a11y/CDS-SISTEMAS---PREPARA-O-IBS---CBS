'use strict';

/**
 * DESTAXA-REPRINT-10 — NSU na pré-visualização + conferência semântica das vias.
 * Banco isolado. Sem DLL / cobrança / alteração de histórico.
 */

process.env.CDS_TEST_ISOLAR_BANCO = '1';
process.env.TEF_ENCRYPTION_KEY = process.env.TEF_ENCRYPTION_KEY || 'ab'.repeat(32);

const assert = require('node:assert/strict');
const test = require('node:test');
const path = require('path');
const fs = require('fs');
const vm = require('vm');
const sqlite3 = require('sqlite3').verbose();

const root = path.resolve(__dirname, '../..');
const cryptoService = require(path.join(root, 'backend/services/crypto/cryptoService'));
const DestaxaRealAdapter = require(path.join(root, 'backend/services/tef/adapters/DestaxaRealAdapter'));
const {
  montarIdentificacaoReimpressao,
  aplicarClassificacaoSemanticaVias,
  extrairViasDaLinha
} = require(path.join(root, 'backend/services/tef/destaxa/destaxaReimpressaoLocal'));

const VIA_ESTAB = 'PIX - Via Estabelecimento\r\nVALOR:  R$ 12.00\r\nDOC: 027308\r\nCV: TACB0139';
const VIA_CLIENTE = 'PIX - Via Cliente\r\nVALOR:  R$ 12.00\r\nDOC: 027308\r\nCV: TACB0139';
const CUPOM = 'USEREDE\r\nCOMPR:1 VALOR: 1.00\r\nCARTAO: ****4745';

function openDb() {
  return new sqlite3.Database(':memory:');
}
function run(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function (err) {
      if (err) reject(err);
      else resolve(this);
    });
  });
}

function carregarMontarHtml() {
  const src = fs.readFileSync(path.join(root, 'frontend/erp/js/configuracao_tef.js'), 'utf8');
  const escapeFn = src.match(/function _escapeTefHtml\([\s\S]*?\n\}/);
  const fmtData = src.match(/function _formatarDataPreviewTEF\([\s\S]*?\n\}/);
  const fmtValor = src.match(/function _formatarValorPreviewTEF\([\s\S]*?\n\}/);
  const montarFn = src.match(/function montarHtmlPreviewComprovanteTEF\([\s\S]*?\n\}/);
  assert.ok(escapeFn && fmtData && fmtValor && montarFn);
  const sandbox = {};
  vm.runInNewContext(
    `${escapeFn[0]}\n${fmtData[0]}\n${fmtValor[0]}\n${montarFn[0]}\nthis.fn = montarHtmlPreviewComprovanteTEF;`,
    sandbox
  );
  return sandbox.fn;
}

async function adapterComDb(db) {
  const adapter = new DestaxaRealAdapter({ modo: 'real' });
  adapter._dbGetInjetado = (sql, params) => new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row || null)));
  });
  return adapter;
}

test('NSU real recuperado — DOC/CV não viram NSU', async () => {
  const db = openDb();
  await run(db, `
    CREATE TABLE tef_transacoes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      empresa_id INTEGER, venda_id INTEGER, nsu TEXT, valor REAL,
      status TEXT, provedor TEXT,
      comprovante_cliente TEXT, comprovante_estabelecimento TEXT
    )`);
  const id = (await run(
    db,
    `INSERT INTO tef_transacoes
      (empresa_id, venda_id, nsu, valor, status, provedor, comprovante_cliente, comprovante_estabelecimento)
     VALUES (1,1,'27308',12,'aprovado','destaxa',?,?)`,
    [cryptoService.criptografar(VIA_ESTAB), cryptoService.criptografar(VIA_CLIENTE)]
  )).lastID;

  const adapter = await adapterComDb(db);
  const r = await adapter.reimprimirComprovante(id, 'todos', { autorizadoInstalacao: true });
  assert.equal(r.sucesso, true);
  assert.equal(r.nsu, '27308');
  assert.equal(r.nsuDisponivel, true);
  assert.equal(r.valor, 12);
  assert.equal(r.docComplementar, '027308');
  assert.equal(r.cvComplementar, 'TACB0139');
  assert.notEqual(r.nsu, r.docComplementar);
  assert.equal(r.dllChamada, false);
  db.close();
});

test('NSU ausente — aviso sem inventar / sem usar DOC', () => {
  const id = montarIdentificacaoReimpressao(
    { nsu: null, valor: 12, criado_em: '2026-12-17 12:11:05' },
    { cliente: VIA_CLIENTE, loja: VIA_ESTAB }
  );
  assert.equal(id.nsu, null);
  assert.equal(id.nsuDisponivel, false);
  assert.equal(id.nsuMotivo, 'TEF_NSU_AUSENTE_NA_TRANSACAO');
  assert.equal(id.docComplementar, '027308');
  assert.equal(id.valor, 12);
});

test('PIX invertido no banco (pré-R09) — leitura corrige Portador/Lojista sem UPDATE', async () => {
  const db = openDb();
  await run(db, `
    CREATE TABLE tef_transacoes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      empresa_id INTEGER, venda_id INTEGER, nsu TEXT, valor REAL,
      status TEXT, provedor TEXT,
      comprovante_cliente TEXT, comprovante_estabelecimento TEXT
    )`);
  // Gravado invertido (como antes da REPRINT-09)
  const id = (await run(
    db,
    `INSERT INTO tef_transacoes
      (empresa_id, venda_id, nsu, valor, status, provedor, comprovante_cliente, comprovante_estabelecimento)
     VALUES (1,1,'27308',12,'aprovado','destaxa',?,?)`,
    [cryptoService.criptografar(VIA_ESTAB), cryptoService.criptografar(VIA_CLIENTE)]
  )).lastID;

  const adapter = await adapterComDb(db);
  const portador = await adapter.reimprimirComprovante(id, 'cliente', { autorizadoInstalacao: true });
  assert.equal(portador.sucesso, true);
  assert.match(portador.comprovanteCliente, /Via Cliente/);
  assert.doesNotMatch(portador.comprovanteCliente, /Via Estabelecimento/);

  const lojista = await adapter.reimprimirComprovante(id, 'loja', { autorizadoInstalacao: true });
  assert.match(lojista.comprovanteLoja, /Via Estabelecimento/);

  const todos = await adapter.reimprimirComprovante(id, 'todos', { autorizadoInstalacao: true });
  assert.match(todos.comprovanteCliente, /Via Cliente/);
  assert.match(todos.comprovanteLoja, /Via Estabelecimento/);
  assert.equal(todos.viasClassificacao.conclusivo, true);
  assert.equal(todos.dllChamada, false);

  // Histórico intacto nas colunas
  const row = await new Promise((resolve, reject) => {
    db.get('SELECT comprovante_cliente, comprovante_estabelecimento FROM tef_transacoes WHERE id=?', [id],
      (err, r) => (err ? reject(err) : resolve(r)));
  });
  assert.equal(cryptoService.descriptografar(row.comprovante_cliente), VIA_ESTAB);
  assert.equal(cryptoService.descriptografar(row.comprovante_estabelecimento), VIA_CLIENTE);
  db.close();
});

test('PIX ordem já correta na captura — permanece correta', () => {
  const vias = extrairViasDaLinha({
    comprovante_cliente: VIA_CLIENTE,
    comprovante_estabelecimento: VIA_ESTAB
  }, cryptoService);
  const { vias: out, viasClassificacao } = aplicarClassificacaoSemanticaVias(vias);
  assert.equal(out.cliente, VIA_CLIENTE);
  assert.equal(out.loja, VIA_ESTAB);
  assert.equal(viasClassificacao.conclusivo, true);
});

test('Cartão sem rótulos — fallback preserva ordem das colunas', () => {
  const vias = extrairViasDaLinha({
    comprovante_cliente: CUPOM,
    comprovante_estabelecimento: `${CUPOM}\nLOJA`
  }, cryptoService);
  const { vias: out, viasClassificacao } = aplicarClassificacaoSemanticaVias(vias);
  assert.equal(out.cliente, CUPOM);
  assert.equal(out.loja, `${CUPOM}\nLOJA`);
  assert.equal(viasClassificacao.conclusivo, false);
});

test('Preview HTML — DATA | NSU | VALOR; DOC complementar; sem DLL', () => {
  const montar = carregarMontarHtml();
  const html = montar({
    tipo: 'todos',
    transacaoId: 99,
    nsu: '27308',
    nsuDisponivel: true,
    valor: 12,
    data: '2026-12-17 12:11:05',
    docComplementar: '027308',
    cvComplementar: 'TACB0139',
    comprovanteCliente: VIA_CLIENTE,
    comprovanteLoja: VIA_ESTAB
  });
  assert.match(html, /DATA:/);
  assert.match(html, /NSU: 27308/);
  assert.match(html, /VALOR: R\$ 12,00/);
  assert.match(html, /DOC: 027308/);
  assert.match(html, /Portador — 1ª via/);
  assert.match(html, /Lojista — 2ª via/);
  assert.match(html, /Via Cliente/);
  assert.match(html, /Via Estabelecimento/);
  assert.doesNotMatch(html, /escpos|Can not find printer/i);

  const semNsu = montar({
    tipo: 'cliente',
    nsuDisponivel: false,
    nsuMotivo: 'TEF_NSU_AUSENTE_NA_TRANSACAO',
    valor: 12,
    data: '2026-12-17',
    comprovanteCliente: VIA_CLIENTE
  });
  assert.match(semNsu, /identificação indisponível/);
  assert.doesNotMatch(semNsu, /NSU: 027308/);
});

test('rota + segurança — contrato estático REPRINT-03/10', () => {
  const tef = fs.readFileSync(path.join(root, 'backend/rotas/tef.js'), 'utf8');
  const trecho = tef.slice(tef.indexOf("router.post('/transacao/:id/reimprimir'"));
  assert.match(trecho, /nsuDisponivel/);
  assert.match(trecho, /docComplementar/);
  assert.match(trecho, /opcoesSegurancaReimpressao/);
  assert.doesNotMatch(trecho.slice(0, 1200), /UPDATE tef_transacoes/);
});
