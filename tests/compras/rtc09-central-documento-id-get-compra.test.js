/**
 * RTC-09 — GET /compras/:id devolve central_documento_id sem copiar RTC.
 *
 * Executar:
 *   node --test tests/compras/rtc09-central-documento-id-get-compra.test.js
 */
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { after, before, describe, it } = require('node:test');
const express = require('express');
const request = require('supertest');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cds-rtc09-get-compra-'));
process.env.DB_DIR = tempDir;
delete require.cache[require.resolve('../../backend/database')];
delete require.cache[require.resolve('../../backend/rotas/compras')];

const db = require('../../backend/database');
const comprasRouter = require('../../backend/rotas/compras');

const app = express();
app.use(express.json());
app.use('/api/compras', comprasRouter);

const COMPRAS_JS_ROUTE = path.join(__dirname, '../../backend/rotas/compras.js');
const routeSource = fs.readFileSync(COMPRAS_JS_ROUTE, 'utf8');

function run(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function onRun(error) {
      if (error) return reject(error);
      resolve({ lastID: this.lastID, changes: this.changes });
    });
  });
}

function get(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (error, row) => (error ? reject(error) : resolve(row || null)));
  });
}

before(async () => {
  await new Promise((resolve, reject) => {
    db.whenReady((error) => (error ? reject(error) : resolve()));
  });

  // Compra COM vínculo Central
  await run(
    `INSERT INTO compras (
       id, data_compra, fornecedor, numero_nf, serie_nf, status,
       valor_produtos, valor_total_nota, total, chave_acesso
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [90101, '2026-11-01', 'Fornecedor Com Vínculo', '90101', '1', 'concluida', 100, 100, 100,
      '35260112345678000199550010000090101000090101']
  );
  await run(
    `INSERT INTO compras_itens (
       compra_id, produto_id, quantidade, preco_unitario, subtotal, descricao_produto, unidade
     ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [90101, null, 1, 100, 100, 'Item com vínculo', 'UN']
  );
  await run(
    `INSERT INTO central_entradas_documentos (
       id, chave, numero, serie, fornecedor, valor_total, xml, origem, status, parse_json, compra_id
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      501,
      '35260112345678000199550010000090101000090101',
      '90101',
      '1',
      'Fornecedor Com Vínculo',
      100,
      '<NFe/>',
      'teste-rtc09',
      'GRAVADA',
      JSON.stringify({
        valor_total_nota: 100,
        rtc: { v_nf_tot: 102.65, marcador: 'NAO_DEVE_VAZAR' },
        itens: [{ nItem: 1, rtc: { is: { v_is: 1.6 } } }]
      }),
      90101
    ]
  );

  // Compra SEM vínculo
  await run(
    `INSERT INTO compras (
       id, data_compra, fornecedor, numero_nf, serie_nf, status,
       valor_produtos, valor_total_nota, total
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [90102, '2026-11-02', 'Fornecedor Sem Vínculo', '90102', '1', 'concluida', 50, 50, 50]
  );
  await run(
    `INSERT INTO compras_itens (
       compra_id, produto_id, quantidade, preco_unitario, subtotal, descricao_produto, unidade
     ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [90102, null, 1, 50, 50, 'Item sem vínculo', 'UN']
  );

  // Compra com vínculo pendente: documento existe mas compra_id NULL
  await run(
    `INSERT INTO compras (
       id, data_compra, fornecedor, numero_nf, serie_nf, status,
       valor_produtos, valor_total_nota, total
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [90103, '2026-11-03', 'Fornecedor Pendente', '90103', '1', 'concluida', 70, 70, 70]
  );
  await run(
    `INSERT INTO central_entradas_documentos (
       id, chave, numero, serie, fornecedor, valor_total, xml, origem, status, parse_json, compra_id
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      503,
      '35260112345678000199550010000090103000090103',
      '90103',
      '1',
      'Fornecedor Pendente',
      70,
      '<NFe/>',
      'teste-rtc09',
      'EM_IMPORTACAO',
      JSON.stringify({ rtc: { v_nf_tot: 99 } }),
      null
    ]
  );
});

after(async () => {
  await new Promise((resolve) => db.close(() => resolve()));
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe('RTC-09 — GET /compras/:id central_documento_id', () => {
  it('compra com documento Central vinculado devolve central_documento_id', async () => {
    const response = await request(app).get('/api/compras/90101');
    assert.equal(response.status, 200);
    assert.equal(response.body.id, 90101);
    assert.equal(response.body.central_documento_id, 501);
    assert.equal(response.body.fornecedor, 'Fornecedor Com Vínculo');
    assert.ok(Array.isArray(response.body.itens));
    assert.equal(response.body.itens.length, 1);
    assert.ok(Array.isArray(response.body.financeiro));

    // Não vaza parse_json / RTC neste endpoint
    assert.equal(Object.prototype.hasOwnProperty.call(response.body, 'parse_json'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(response.body, 'parseJson'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(response.body, 'rtc'), false);
    const corpo = JSON.stringify(response.body);
    assert.equal(corpo.includes('NAO_DEVE_VAZAR'), false);
    assert.equal(corpo.includes('v_nf_tot'), false);
  });

  it('compra sem vínculo devolve central_documento_id null', async () => {
    const response = await request(app).get('/api/compras/90102');
    assert.equal(response.status, 200);
    assert.equal(response.body.id, 90102);
    assert.equal(response.body.central_documento_id, null);
    assert.ok(Array.isArray(response.body.itens));
    assert.ok(Array.isArray(response.body.financeiro));
  });

  it('compra com vínculo pendente (documento sem compra_id) devolve null', async () => {
    const doc = await get(
      'SELECT id, compra_id FROM central_entradas_documentos WHERE id = ?',
      [503]
    );
    assert.equal(doc.id, 503);
    assert.equal(doc.compra_id, null);

    const response = await request(app).get('/api/compras/90103');
    assert.equal(response.status, 200);
    assert.equal(response.body.id, 90103);
    assert.equal(response.body.central_documento_id, null);
  });

  it('regressão: contrato básico do GET permanece (itens + financeiro + 404)', async () => {
    const ok = await request(app).get('/api/compras/90101');
    assert.equal(ok.status, 200);
    assert.equal(typeof ok.body.valor_total_nota, 'number');
    assert.equal(ok.body.itens[0].descricao_produto || ok.body.itens[0].produto_nome, 'Item com vínculo');
    assert.ok('financeiro' in ok.body);

    const missing = await request(app).get('/api/compras/999999');
    assert.equal(missing.status, 404);
  });

  it('rota consulta só d.id (não SELECT parse_json/rtc no GET /:id)', () => {
    const inicio = routeSource.indexOf("router.get('/:id'");
    const fim = routeSource.indexOf("router.post('/:compraId/itens/:itemId/regularizar-estoque'");
    assert.ok(inicio >= 0 && fim > inicio);
    const trecho = routeSource.slice(inicio, fim);
    assert.match(trecho, /central_documento_id/);
    assert.match(trecho, /central_entradas_documentos/);
    assert.match(trecho, /SELECT d\.id/);
    assert.doesNotMatch(trecho, /SELECT[\s\S]*d\.parse_json/);
    assert.doesNotMatch(trecho, /AS parse_json/);
    assert.doesNotMatch(trecho, /AS rtc\b/);
  });
});
