'use strict';

/**
 * DESTAXA-REPRINT-06 — pré-visualização na tela (sem impressora / sem DLL).
 * Banco isolado. Não chama impressora nem Destaxa DLL.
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

const VIA1 = 'REPRINT06 PORTADOR ORIGINAL';
const VIA2 = 'REPRINT06 LOJISTA ORIGINAL';

function carregarMontarHtmlPreview() {
  const src = fs.readFileSync(
    path.join(root, 'frontend/erp/js/configuracao_tef.js'),
    'utf8'
  );
  const escapeFn = src.match(/function _escapeTefHtml\([\s\S]*?\n\}/);
  const fmtData = src.match(/function _formatarDataPreviewTEF\([\s\S]*?\n\}/);
  const fmtValor = src.match(/function _formatarValorPreviewTEF\([\s\S]*?\n\}/);
  const montarFn = src.match(/function montarHtmlPreviewComprovanteTEF\([\s\S]*?\n\}/);
  assert.ok(escapeFn, '_escapeTefHtml ausente');
  assert.ok(fmtData, '_formatarDataPreviewTEF ausente');
  assert.ok(fmtValor, '_formatarValorPreviewTEF ausente');
  assert.ok(montarFn, 'montarHtmlPreviewComprovanteTEF ausente');
  const sandbox = { escapeHtml: undefined };
  vm.runInNewContext(
    `${escapeFn[0]}\n${fmtData[0]}\n${fmtValor[0]}\n${montarFn[0]}\nthis.fn = montarHtmlPreviewComprovanteTEF;`,
    sandbox
  );
  return sandbox.fn;
}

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

test('UI — visualizar usa /tef/transacao; impressão física separada em /impressao/tef', () => {
  const ui = fs.readFileSync(path.join(root, 'frontend/erp/js/configuracao_tef.js'), 'utf8');
  assert.match(ui, /async function visualizarComprovanteTEF/);
  assert.match(ui, /\/tef\/transacao\/\$\{Number\(transacaoId\)\}\/reimprimir/);
  assert.match(ui, /async function imprimirComprovanteTEFFisico/);
  assert.match(ui, /\/impressao\/tef/);
  assert.match(ui, /montarHtmlPreviewComprovanteTEF/);
  assert.match(ui, /Imprimir física/);

  const inicioVis = ui.indexOf('async function visualizarComprovanteTEF');
  const fimVis = ui.indexOf('async function reimprimirComprovanteTEF', inicioVis);
  const corpoVis = ui.slice(inicioVis, fimVis > 0 ? fimVis : undefined);
  assert.doesNotMatch(corpoVis, /\/impressao\/tef/);
  assert.doesNotMatch(corpoVis, /escpos|USB\(|Can not find printer/i);

  const inicioImp = ui.indexOf('async function imprimirComprovanteTEFFisico');
  const corpoImp = ui.slice(inicioImp);
  assert.match(corpoImp, /\/impressao\/tef/);
});

test('CSS — estilos de pré-visualização presentes', () => {
  const css = fs.readFileSync(path.join(root, 'frontend/css/style.css'), 'utf8');
  assert.match(css, /\.tef-comprovante-preview/);
  assert.match(css, /\.tef-comprovante-via-texto/);
  assert.match(css, /\.tef-comprovante-separador/);
});

test('preview HTML — Portador, Lojista e Todas com vias originais separadas', () => {
  const montar = carregarMontarHtmlPreview();

  const portador = montar({
    tipo: 'cliente',
    transacaoId: 10,
    nsu: 'NSU06',
    comprovanteCliente: VIA1,
    comprovanteLoja: VIA2
  });
  assert.match(portador, /Portador — 1ª via/);
  assert.match(portador, new RegExp(VIA1));
  assert.doesNotMatch(portador, new RegExp(VIA2));
  assert.doesNotMatch(portador, /impressao|escpos/i);

  const lojista = montar({
    tipo: 'loja',
    transacaoId: 10,
    comprovanteCliente: VIA1,
    comprovanteLoja: VIA2
  });
  assert.match(lojista, /Lojista — 2ª via/);
  assert.match(lojista, new RegExp(VIA2));
  assert.doesNotMatch(lojista, new RegExp(VIA1));

  const todos = montar({
    tipo: 'todos',
    transacaoId: 10,
    comprovanteCliente: VIA1,
    comprovanteLoja: VIA2
  });
  assert.match(todos, /Portador — 1ª via/);
  assert.match(todos, /Lojista — 2ª via/);
  assert.match(todos, /tef-comprovante-separador/);
  assert.match(todos, new RegExp(VIA1));
  assert.match(todos, new RegExp(VIA2));
});

test('preview HTML — escapa HTML; não inventa conteúdo', () => {
  const montar = carregarMontarHtmlPreview();
  const html = montar({
    tipo: 'cliente',
    comprovanteCliente: '<script>alert(1)</script>\nLINHA OK'
  });
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /LINHA OK/);
  assert.doesNotMatch(html, /Can not find printer/i);
});

test('adapter — vias originais para preview; sem auth / inexistente / crypto inválido; dll=false', async () => {
  const db = openDb();
  await run(db, `
    CREATE TABLE tef_transacoes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      empresa_id INTEGER,
      venda_id INTEGER,
      nsu TEXT,
      valor REAL,
      status TEXT,
      provedor TEXT,
      comprovante_cliente TEXT,
      comprovante_estabelecimento TEXT
    )`);

  const c1 = cryptoService.criptografar(VIA1);
  const c2 = cryptoService.criptografar(VIA2);
  const ins = await run(
    db,
    `INSERT INTO tef_transacoes
      (empresa_id, venda_id, nsu, valor, status, provedor, comprovante_cliente, comprovante_estabelecimento)
     VALUES (1, 1, 'N06', 10.5, 'aprovado', 'destaxa', ?, ?)`,
    [c1, c2]
  );
  const id = ins.lastID;

  await run(
    db,
    `INSERT INTO tef_transacoes
      (empresa_id, venda_id, nsu, valor, status, provedor, comprovante_cliente, comprovante_estabelecimento)
     VALUES (1, 2, 'N06B', 1, 'aprovado', 'destaxa', ?, ?)`,
    ['deadbeefdeadbeefdeadbeefdeadbeef:abcdef', null]
  );

  const adapter = new DestaxaRealAdapter({ modo: 'real' });
  adapter._dbGetInjetado = (sql, params) => new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row || null)));
  });

  const semAuth = await adapter.reimprimirComprovante(id, 'cliente', {});
  assert.equal(semAuth.sucesso, false);

  const auth = { autorizadoInstalacao: true };
  const p = await adapter.reimprimirComprovante(id, 'cliente', auth);
  assert.equal(p.sucesso, true);
  assert.equal(p.dllChamada, false);
  assert.equal(p.comprovanteCliente || p.comprovante, VIA1);

  const l = await adapter.reimprimirComprovante(id, 'loja', auth);
  assert.equal(l.sucesso, true);
  assert.equal(l.dllChamada, false);
  assert.equal(l.comprovanteLoja || l.comprovante, VIA2);

  const t = await adapter.reimprimirComprovante(id, 'todos', auth);
  assert.equal(t.sucesso, true);
  assert.equal(t.dllChamada, false);
  assert.equal(t.comprovanteCliente, VIA1);
  assert.equal(t.comprovanteLoja, VIA2);

  const inex = await adapter.reimprimirComprovante(999001, 'cliente', auth);
  assert.equal(inex.sucesso, false);
  assert.equal(inex.codigo, 'TEF_TRANSACAO_NAO_ENCONTRADA');

  const cryptoBad = await adapter.reimprimirComprovante(id + 1, 'cliente', auth);
  assert.equal(cryptoBad.sucesso, false);
  assert.match(String(cryptoBad.codigo || cryptoBad.mensagem || ''), /CRYPTO|descriptograf/i);

  // sem vias
  await run(
    db,
    `INSERT INTO tef_transacoes
      (empresa_id, venda_id, nsu, valor, status, provedor, comprovante_cliente, comprovante_estabelecimento)
     VALUES (1, 3, 'N06C', 2, 'aprovado', 'destaxa', NULL, NULL)`
  );
  const ausente = await adapter.reimprimirComprovante(id + 2, 'cliente', auth);
  assert.equal(ausente.sucesso, false);

  db.close();
});

test('rota TEF reimprimir — contrato estático sem impressora; impressao/tef separado', () => {
  const tef = fs.readFileSync(path.join(root, 'backend/rotas/tef.js'), 'utf8');
  const trecho = tef.slice(tef.indexOf("router.post('/transacao/:id/reimprimir'"));
  assert.match(trecho, /opcoesSegurancaReimpressao/);
  assert.match(trecho, /verificarToken/);
  assert.doesNotMatch(trecho.slice(0, 800), /escpos|impressao\/tef/);

  const imp = fs.readFileSync(path.join(root, 'backend/rotas/impressao.js'), 'utf8');
  assert.match(imp, /router\.post\('\/tef'/);
  assert.match(imp, /escpos/);
});

test('evidência visual — grava fixture HTML da pré-visualização', () => {
  const montar = carregarMontarHtmlPreview();
  const corpo = montar({
    tipo: 'todos',
    transacaoId: 6,
    nsu: 'EVIDENCIA06',
    comprovanteCliente: VIA1,
    comprovanteLoja: VIA2
  });
  const css = `
    body { font-family: system-ui, sans-serif; background: #f1f3f5; padding: 24px; }
    .tef-comprovante-preview { max-width: 420px; margin: 0 auto; }
    .tef-comprovante-via { background: #fff; border: 1px dashed #adb5bd; border-radius: 6px; padding: 12px 14px; }
    .tef-comprovante-via-titulo { font-size: 0.8rem; font-weight: 700; text-transform: uppercase; margin-bottom: 8px; border-bottom: 1px solid #e9ecef; padding-bottom: 6px; }
    .tef-comprovante-via-texto { margin: 0; font-family: Consolas, monospace; font-size: 0.82rem; white-space: pre-wrap; }
    .tef-comprovante-separador { margin: 14px 0; border-top: 2px dashed #ced4da; }
  `;
  const html = `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><title>REPRINT-06 Preview</title><style>${css}</style></head><body><h1>DESTAXA-REPRINT-06 — Pré-visualização</h1>${corpo}</body></html>`;
  const out = path.join(root, 'tests/tef/fixtures/destaxa-reprint-06-preview.html');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, html, 'utf8');
  assert.ok(fs.existsSync(out));
  assert.match(fs.readFileSync(out, 'utf8'), new RegExp(VIA1));
});
