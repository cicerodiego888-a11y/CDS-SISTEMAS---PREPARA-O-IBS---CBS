'use strict';

/**
 * TEF-70/71 — ação TEF-65 no HTML final do Histórico de Vendas ERP.
 * node tests/tef/tef-70-erp-historico-tef65.test.js
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '../..');
const uiPath = path.join(root, 'frontend/shared/js/vendasHistoricoUi.js');
const vendasUiPath = path.join(root, 'frontend/erp/js/vendas.js');
const vendasRoutePath = path.join(root, 'backend/rotas/vendas.js');
const erpIndexPath = path.join(root, 'frontend/erp/index.html');
const erpAppPath = path.join(root, 'frontend/erp/js/app.js');
const serverPath = path.join(root, 'backend/server.js');

const uiSource = fs.readFileSync(uiPath, 'utf8');
const vendasUiSource = fs.readFileSync(vendasUiPath, 'utf8');
const vendasRouteSource = fs.readFileSync(vendasRoutePath, 'utf8');
const erpIndexSource = fs.readFileSync(erpIndexPath, 'utf8');
const erpAppSource = fs.readFileSync(erpAppPath, 'utf8');
const serverSource = fs.readFileSync(serverPath, 'utf8');

let pageHtml = '';
const context = vm.createContext({
  window: {},
  console,
  formatDate: () => '02/12/2026',
  formatCurrency: (value) => `R$ ${Number(value || 0).toFixed(2)}`,
  $: (selector) => ({
    html: (value) => {
      if (selector === '#page-content') pageHtml = value;
    }
  })
});
vm.runInContext(uiSource, context, { filename: uiPath });
vm.runInContext(vendasUiSource, context, { filename: vendasUiPath });

function test(name, fn) {
  try {
    fn();
    console.log(`  OK  ${name}`);
    return true;
  } catch (error) {
    console.error(`  FAIL  ${name}`);
    console.error(`        ${error && error.stack ? error.stack : error}`);
    return false;
  }
}

let passed = 0;
let failed = 0;
function run(name, fn) {
  if (test(name, fn)) passed += 1;
  else failed += 1;
}

function renderVendasApiRow(venda) {
  pageHtml = '';
  context.renderVendas([venda]);
  return pageHtml;
}

const venda102Tef18 = {
  id: 102,
  codigo: 'V102',
  data_venda: '2026-12-02',
  cliente_id: null,
  cliente_nome: 'Cliente teste',
  total: 1,
  valor_fiscal: 1,
  valor_nao_fiscal: 0,
  desconto: 0,
  forma_pagamento: 'cartao_credito',
  tef_transacao_id: 18,
  status: 'concluida',
  pedido_id: null,
  nfce_id: 10056,
  nfce_numero: '10056',
  nfce_status: 'rejeitada',
  nfce_situacao_fiscal: 'REJEITADA',
  nfe_id: null,
  total_itens: 1,
  pagamentos: []
};

console.log('\n=== TEF-71 — ação TEF-65 no Histórico de Vendas ERP ===\n');

run('GET /api/vendas fornece tef_transacao_id usado pelo renderer', () => {
  const inicio = vendasRouteSource.indexOf("router.get('/', (req, res) => {");
  const fim = vendasRouteSource.indexOf('// Buscar venda por ID', inicio);
  assert.ok(inicio >= 0 && fim > inicio, 'rota de listagem de vendas encontrada');

  const rotaListagem = vendasRouteSource.slice(inicio, fim);
  const inicioSelect = rotaListagem.indexOf('SELECT');
  const fimSelect = rotaListagem.indexOf('FROM vendas v', inicioSelect);
  const select = rotaListagem.slice(inicioSelect, fimSelect);
  assert.match(select, /v\.tef_transacao_id/);
  assert.match(rotaListagem, /res\.json\(comPagamentos\)/);
  assert.match(vendasRouteSource, /\.\.\.v,\s*pagamentos:/);
});

run('renderVendas real inclui a opção no HTML final para venda 102 / TEF 18', () => {
  const html = renderVendasApiRow(venda102Tef18);
  assert.match(html, /id="acoesVenda102"/);
  assert.match(html, /Reconciliação administrativa TEF-65 — venda 102 \/ TEF 18/);
});

run('HTML final não inclui a opção para venda 103 nem para TEF diferente', () => {
  const outraVenda = renderVendasApiRow({ ...venda102Tef18, id: 103 });
  const outraTef = renderVendasApiRow({ ...venda102Tef18, tef_transacao_id: 19 });
  assert.doesNotMatch(outraVenda, /Reconciliação administrativa TEF-65/);
  assert.doesNotMatch(outraTef, /Reconciliação administrativa TEF-65/);
});

run('ERP carrega o renderer compartilhado atualizado pelo caminho servido', () => {
  assert.match(erpIndexSource, /src="\/erp\/js\/app\.js"/);
  assert.match(erpAppSource, /vendas:\s*\[[\s\S]*?'\/shared\/js\/vendasHistoricoUi\.js'[\s\S]*?'\/erp\/js\/vendas\.js'/);
  assert.match(erpAppSource, /cdsBoot=\$\{encodeURIComponent\(boot\)\}/);
  assert.match(serverSource, /express\.static\(path\.join\(__dirname,\s*'\.\.\/frontend'\)\)/);
});

run('abrir o modal não chama a rota TEF-65 sem confirmação explícita', () => {
  const abreModal = uiSource.indexOf('function abrirReconciliacaoTef65Historico()');
  const listener = uiSource.indexOf("btn.addEventListener('click'", abreModal);
  const envio = uiSource.indexOf('fetch(endpoint', listener);
  assert.ok(abreModal >= 0);
  assert.ok(listener > abreModal);
  assert.ok(envio > listener);
  assert.match(uiSource, /confirmacao_explicita_operador: true/);
});

console.log(`\nResultado TEF-71: ${passed} ok, ${failed} falha(s)`);
process.exit(failed ? 1 : 0);
