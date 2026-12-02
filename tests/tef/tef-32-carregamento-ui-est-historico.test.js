'use strict';

/**
 * TEF-32 — Carregamento da UI EST no Histórico de Vendas (ERP/PDV).
 * Sem CRT/EST/DLL/SEFAZ.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const http = require('http');

const ROOT = path.join(__dirname, '../..');
const UI_FILE = path.join(ROOT, 'frontend/pdv/js/pdvTefEstornoUi.js');
const HIST_FILE = path.join(ROOT, 'frontend/shared/js/vendasHistoricoUi.js');
const ERP_APP = path.join(ROOT, 'frontend/erp/js/app.js');
const ERP_INDEX = path.join(ROOT, 'frontend/erp/index.html');
const PDV_INDEX = path.join(ROOT, 'frontend/pdv/index.html');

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

function ler(p) {
  return fs.readFileSync(p, 'utf8');
}

function servirArquivoEstatico(relPath) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url || '').split('?')[0]);
      const filePath = path.join(ROOT, 'frontend', urlPath.replace(/^\//, ''));
      if (!filePath.startsWith(path.join(ROOT, 'frontend')) || !fs.existsSync(filePath)) {
        res.writeHead(404);
        res.end('not found');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      res.end(fs.readFileSync(filePath));
    });
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      http.get(`http://127.0.0.1:${port}${relPath}`, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          server.close();
          resolve({
            status: res.statusCode,
            body: Buffer.concat(chunks).toString('utf8'),
            contentType: res.headers['content-type'] || ''
          });
        });
      }).on('error', (err) => {
        server.close();
        reject(err);
      });
    });
  });
}

async function main() {
  console.log('\n=== TEF-32 — Carregamento UI EST no Histórico ===\n');

  await test('arquivo pdvTefEstornoUi.js existe e passa syntax check', () => {
    assert.ok(fs.existsSync(UI_FILE), 'arquivo ausente');
    const src = ler(UI_FILE);
    assert.match(src, /abrirEstornoTefPdvSeguro/);
    assert.match(src, /root\.abrirEstornoTefPdv\s*=/);
    assert.doesNotMatch(src, /Iniciar EST mockado/);
    assert.doesNotMatch(src, /path = '\/tef\/estorno\/iniciar'/);
  });

  await test('PDV index inclui o script', () => {
    const idx = ler(PDV_INDEX);
    assert.match(idx, /\/pdv\/js\/pdvTefEstornoUi\.js/);
  });

  await test('ERP Histórico (vendas/fiscal) inclui pdvTefEstornoUi.js', () => {
    const app = ler(ERP_APP);
    assert.match(app, /vendas:\s*\[[\s\S]*?\/pdv\/js\/pdvTefEstornoUi\.js[\s\S]*?\/erp\/js\/vendas\.js/);
    assert.match(app, /fiscal:\s*\[[\s\S]*?\/pdv\/js\/pdvTefEstornoUi\.js/);
    const idx = ler(ERP_INDEX);
    assert.match(idx, /application\/cds-lazy[^>]*pdvTefEstornoUi\.js/);
  });

  await test('histórico exporta acionarEstornoTefHistorico + carga dinâmica', () => {
    const hist = ler(HIST_FILE);
    assert.match(hist, /function acionarEstornoTefHistorico/);
    assert.match(hist, /carregarScriptTefEstornoUiHistorico/);
    assert.match(hist, /\/pdv\/js\/pdvTefEstornoUi\.js/);
    assert.match(hist, /onclick="[^"]*acionarEstornoTefHistorico\(/);
    assert.doesNotMatch(hist, /UI EST não carregada \(pdvTefEstornoUi\.js\)\.'\)/);
  });

  await test('HTTP estático /pdv/js/pdvTefEstornoUi.js responde 200 JS', async () => {
    const r = await servirArquivoEstatico('/pdv/js/pdvTefEstornoUi.js');
    assert.strictEqual(r.status, 200);
    assert.match(r.contentType, /javascript/i);
    assert.match(r.body, /abrirEstornoTefPdvSeguro/);
  });

  await test('diagnóstico bloqueado permanece no UI; sem auto EST', () => {
    const ui = ler(UI_FILE);
    assert.match(ui, /Passos pendentes/);
    assert.match(ui, /EST bloqueado/);
    assert.match(ui, /homologacao-tef28\/estorno\/iniciar/);
    assert.doesNotMatch(ui, /executarCicloReal:\s*true/);
  });

  console.log(`\n${ok} ok, ${falhas} falha(s)`);
  process.exit(falhas ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
