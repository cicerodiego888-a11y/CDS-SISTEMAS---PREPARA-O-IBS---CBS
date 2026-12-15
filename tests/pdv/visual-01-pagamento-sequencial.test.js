'use strict';

const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { test } = require('node:test');

const ROOT = path.join(__dirname, '../..');
const Demo = require(path.join(ROOT, 'frontend/pdv/js/pdvRecebimentoSequencialDemo.js'));
require(path.join(ROOT, 'frontend/pdv/js/pdvRecebimentoSequencialUi.js'));
const Ui = globalThis.PdvRecebimentoSequencialUi;

test('VISUAL-01 — estado inicial fictício R$ 150 / R$ 50 / R$ 100', () => {
  const estado = Demo.criarEstado({ totalVenda: 150 });
  const v = estado.visao();
  assert.equal(v.demonstracao, true);
  assert.equal(v.totalVenda, 150);
  assert.equal(v.valorRecebido, 50);
  assert.equal(v.valorEmAberto, 100);
  assert.equal(v.percentualRecebido, 33.33);
  assert.equal(v.operacoes.length, 1);
});

test('VISUAL-01 — adicionar dinheiro atualiza recebido e saldo', () => {
  const estado = Demo.criarEstado({ totalVenda: 150 });
  const r = estado.adicionar('dinheiro', 10);
  assert.equal(r.ok, true);
  assert.equal(r.valorRecebido, 60);
  assert.equal(r.valorEmAberto, 90);
});

test('VISUAL-01 — remover pagamento atualiza os valores', () => {
  const estado = Demo.criarEstado({ totalVenda: 150 });
  const r = estado.remover('demo-inicial-dinheiro');
  assert.equal(r.ok, true);
  assert.equal(r.valorRecebido, 0);
  assert.equal(r.valorEmAberto, 150);
});

test('VISUAL-01 — confirmar e recusar operações eletrônicas demonstrativas', () => {
  const estado = Demo.criarEstado({ totalVenda: 150 });
  const pix = estado.adicionar('pix_tef', 10);
  assert.equal(pix.operacao.estado, 'pendente');
  const confirmado = estado.confirmar(pix.operacao.id);
  assert.equal(confirmado.ok, true);
  assert.equal(confirmado.operacao.estado, 'confirmado');
  assert.equal(confirmado.valorRecebido, 60);

  const debito = estado.adicionar('cartao_debito', 10);
  const recusado = estado.recusar(debito.operacao.id);
  assert.equal(recusado.ok, true);
  assert.equal(recusado.operacao.estado, 'recusado');
  assert.equal(recusado.valorRecebido, 60);
});

test('VISUAL-01 — reiniciar restaura R$ 50 fictícios', () => {
  const estado = Demo.criarEstado({ totalVenda: 150 });
  estado.adicionar('dinheiro', 20);
  estado.adicionar('pix_tef', 10);
  const v = estado.reiniciar();
  assert.equal(v.valorRecebido, 50);
  assert.equal(v.valorEmAberto, 100);
});

test('VISUAL-01 — integração não chama serviços financeiros nem ativa execução', () => {
  const pdv = fs.readFileSync(path.join(ROOT, 'frontend/pdv/js/pdv.js'), 'utf8');
  const demo = fs.readFileSync(path.join(ROOT, 'frontend/pdv/js/pdvRecebimentoSequencialDemo.js'), 'utf8');
  const index = fs.readFileSync(path.join(ROOT, 'frontend/pdv/index.html'), 'utf8');
  assert.match(pdv, /VISUALIZAR NOVO RECEBIMENTO/);
  assert.match(index, /pdvRecebimentoSequencialDemo\.js/);
  assert.doesNotMatch(demo, /processarPagamentoTEF|NativeHost|loadDLL|fetch\(|XMLHttpRequest|axios/);
  assert.doesNotMatch(pdv, /abrirVisualizacaoRecebimentoSequencialPdv[\s\S]{0,300}processarPagamentoTEF/);
});

test('VISUAL-01 — preview usa módulo e CSS reais do PDV', () => {
  const preview = fs.readFileSync(
    path.join(ROOT, 'docs/auditorias/TEF-PAGAMENTO-SEQUENCIAL-02/SEQ-02-S1-PREVIEW.html'),
    'utf8'
  );
  assert.match(preview, /pdvRecebimentoSequencialDemo\.js/);
  assert.match(preview, /\/frontend\/css\/pdv\.css/);
  assert.match(preview, /R\$ 150/);
  assert.match(preview, /R\$ 50/);
  assert.match(preview, /R\$ 100/);
});

test('COR-01 — botão visual não permanece dentro da tela sequencial', () => {
  const ui = fs.readFileSync(
    path.join(ROOT, 'frontend/pdv/js/pdvRecebimentoSequencialUi.js'),
    'utf8'
  );
  assert.doesNotMatch(ui, /VISUALIZAR NOVO RECEBIMENTO/);
  assert.doesNotMatch(ui, /abrirVisualizacaoRecebimentoSequencialPdv/);
});

test('COR-01 — layout aprovado usa proporção 38/62 e não contém Misto', () => {
  const css = fs.readFileSync(path.join(ROOT, 'frontend/css/pdv.css'), 'utf8');
  const demo = fs.readFileSync(
    path.join(ROOT, 'frontend/pdv/js/pdvRecebimentoSequencialDemo.js'),
    'utf8'
  );
  assert.match(css, /grid-template-columns:\s*38%\s+62%/);
  assert.doesNotMatch(demo, /Pagamento Misto|1 a 6|VISUALIZAR NOVO RECEBIMENTO/);
});

test('COR-01 — PDV real carrega versão cache-bust da tela visual', () => {
  const index = fs.readFileSync(path.join(ROOT, 'frontend/pdv/index.html'), 'utf8');
  const pdv = fs.readFileSync(path.join(ROOT, 'frontend/pdv/js/pdv.js'), 'utf8');
  assert.match(index, /pdvRecebimentoSequencialDemo\.js\?v=visual-cor01/);
  assert.match(index, /pdvRecebimentoSequencialUi\.js\?v=seq-autofech-tef-01/);
  assert.match(index, /pdv\.js\?v=seq-autofech-tef-01/);
  assert.match(index, /pdv\.css\?v=seq-autofech-tef-01/);
  assert.match(index, /pdvTefProcessamentoModal\.js\?v=autofech-concluido-01/);
  assert.match(pdv, /function abrirVisualizacaoRecebimentoSequencialPdv/);
  assert.match(pdv, /instalarGuardFechamentoRecebimentoPdv/);
  assert.match(pdv, /pdv-seq-valor-overlay|fecharPainelValorPagamentoSequencialPdv/);
  assert.match(pdv, /hintSugereRetomada/);
});

test('COR-02 — tela de produção usa o layout aprovado e preserva callbacks atuais', () => {
  const visao = {
    totalVenda: 150,
    totalConfirmado: 50,
    valorEmAberto: 100,
    percentualRecebido: 33.33,
    operacoesConfirmadas: [{
      forma_pagamento: 'dinheiro',
      rotulo: 'Dinheiro',
      valor: 50,
      situacao: 'Confirmado'
    }]
  };
  const html = Ui.montarHtmlModalRecebimento(visao, {
    pix: { pixTef: { disponivel: true, rotulo: 'PIX TEF (Destaxa)' } }
  });
  const modalValor = Ui.montarHtmlModalValor(visao, 'cartao_debito');
  const css = fs.readFileSync(path.join(ROOT, 'frontend/css/pdv.css'), 'utf8');

  assert.match(css, /\.pdv-seq-layout\s*\{[^}]*grid-template-columns:\s*38%\s+62%/);
  assert.match(html, /id="pdvSeqTotalVenda">R\$ 150,00/);
  assert.match(html, /id="pdvSeqEmAberto">R\$ 100,00/);
  assert.match(html, /Pagamentos realizados \(1\)/);
  assert.match(html, /data-seq-forma="dinheiro"[^>]*escolherForma\('dinheiro'\)/);
  assert.match(html, /data-seq-forma="pix_tef"[^>]*escolherForma\('pix_tef'\)/);
  assert.match(html, /data-seq-forma="cartao_debito"[^>]*escolherForma\('cartao_debito'\)/);
  assert.match(html, /data-seq-forma="cartao_credito"[^>]*escolherForma\('cartao_credito'\)/);
  assert.match(html, /data-seq-forma="prazo"[^>]*escolherForma\('prazo'\)/);
  assert.match(html, /PdvRecebimentoSequencialUi\.cancelarTela\(\)/);
  assert.match(modalValor, /PdvRecebimentoSequencialUi\.confirmarValor\(\)/);
  assert.match(modalValor, /PdvRecebimentoSequencialUi\.cancelarValor\(\)/);
  assert.match(modalValor, /pdv-seq-valor-overlay/);
  assert.doesNotMatch(modalValor, /class="modal fade"/);
  assert.doesNotMatch(html, /Pagamento Misto|VISUALIZAR NOVO RECEBIMENTO/);
});

test('COR-02 — flag ON continua montando UI sequencial e OFF mantém o fallback legado', () => {
  const pdv = fs.readFileSync(path.join(ROOT, 'frontend/pdv/js/pdv.js'), 'utf8');
  assert.match(pdv, /if \(seqOn\)\s*\{\s*return abrirTelaPagamentoSequencialPdv\(\);/);
  assert.match(pdv, /return abrirTelaPagamentoBalcaoLegado\(\);/);
  assert.match(pdv, /Ui\.montarHtmlModalRecebimento\(visao, \{\s*pix: pdvSeqPixDisponibilidadeCache/);
  assert.match(pdv, /SEQ_UI_PIX_CONFIG_PENDING/);
});

test('DIAGNOSTICO — limpar ou cancelar venda nova remove o vínculo residual da venda anterior', () => {
  const pdv = fs.readFileSync(path.join(ROOT, 'frontend/pdv/js/pdv.js'), 'utf8');
  assert.match(pdv, /function resetarContextoNovaVendaPdv\(\)[\s\S]*limparChaveIdempotenciaVenda\(\)/);
  assert.match(pdv, /function resetarContextoNovaVendaPdv\(\)[\s\S]*window\.__pdvVendaAguardandoTefId = null/);
  assert.match(pdv, /function limparCarrinho\(\)[\s\S]*resetarContextoNovaVendaPdv\(\)/);
  assert.match(pdv, /function cancelarVendaAtual\(\)[\s\S]*resetarContextoNovaVendaPdv\(\)/);
});

test('TEF-28 — frontend não duplica números históricos e delega a validação ao backend', () => {
  const hom = fs.readFileSync(
    path.join(ROOT, 'frontend/pdv/js/pdvTef28Homologacao.js'),
    'utf8'
  );
  assert.doesNotMatch(hom, /venda === 86|venda === 87|Venda #86|Venda #87/);
  assert.match(hom, /obterStatusTef28/);
  assert.match(hom, /\/tef\/homologacao-tef28\/vincular-venda/);
});
