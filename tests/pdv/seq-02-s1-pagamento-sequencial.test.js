'use strict';

/**
 * SEQ-02-S1 — testes isolados (sem NativeHost, DLL, TEF real, banco oficial).
 */

const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { describe, it, beforeEach } = require('node:test');

const ROOT = path.join(__dirname, '../..');
const SEQ_PATH = path.join(ROOT, 'frontend/pdv/js/pdvPagamentoSequencial.js');
const UI_PATH = path.join(ROOT, 'frontend/pdv/js/pdvRecebimentoSequencialUi.js');
const PDV_PATH = path.join(ROOT, 'frontend/pdv/js/pdv.js');
const CFG_PATH = path.join(ROOT, 'backend/services/configuracaoService.js');
const CENTRO_PATH = path.join(ROOT, 'frontend/erp/js/cds-centro-configuracoes.js');
const INDEX_PATH = path.join(ROOT, 'frontend/pdv/index.html');
const ROTAS_CFG = path.join(ROOT, 'backend/rotas/configuracoes.js');

const PdvPagamentoSequencial = require(SEQ_PATH);

describe('SEQ-02-S1 — PdvPagamentoSequencial', () => {
  let seq;

  beforeEach(() => {
    seq = PdvPagamentoSequencial.criar({ totalVenda: 100 });
    seq.iniciar();
  });

  it('1 — inicialização da composição', () => {
    const v = seq.visao();
    assert.equal(v.estado, 'AGUARDANDO_FORMA');
    assert.equal(v.operacoes.length, 0);
    assert.equal(v.podeFinalizar, false);
  });

  it('2 — total original da venda', () => {
    assert.equal(seq.visao().totalVenda, 100);
  });

  it('3 — saldo inicial = total', () => {
    assert.equal(seq.valorEmAberto(), 100);
    assert.equal(seq.totalConfirmado(), 0);
  });

  it('4 — adição de pagamento em dinheiro confirmado', () => {
    assert.equal(seq.escolherForma('dinheiro').ok, true);
    const r = seq.informarValor(40);
    assert.equal(r.ok, true);
    assert.equal(r.codigo, 'DINHEIRO_CONFIRMADO');
    assert.equal(r.operacao.estado, 'CONFIRMADO');
    assert.equal(seq.totalConfirmado(), 40);
  });

  it('5 — atualização do saldo', () => {
    seq.escolherForma('dinheiro');
    seq.informarValor(30);
    assert.equal(seq.valorEmAberto(), 70);
    assert.equal(seq.visao().percentualRecebido, 30);
  });

  it('6 — repetição da modalidade', () => {
    seq.escolherForma('dinheiro');
    seq.informarValor(20);
    seq.escolherForma('dinheiro');
    seq.informarValor(25);
    const conf = seq.visao().operacoesConfirmadas;
    assert.equal(conf.length, 2);
    assert.equal(conf[0].forma_pagamento, 'dinheiro');
    assert.equal(conf[1].forma_pagamento, 'dinheiro');
    assert.equal(seq.valorEmAberto(), 55);
  });

  it('7 — valor acima do saldo', () => {
    seq.escolherForma('dinheiro');
    const r = seq.informarValor(150);
    assert.equal(r.ok, false);
    assert.equal(r.codigo, 'VALOR_ACIMA_DO_SALDO');
    assert.equal(seq.valorEmAberto(), 100);
  });

  it('8 — valor zero ou negativo', () => {
    seq.escolherForma('dinheiro');
    assert.equal(seq.informarValor(0).codigo, 'VALOR_INVALIDO');
    assert.equal(seq.informarValor(-5).codigo, 'VALOR_INVALIDO');
    assert.equal(seq.valorEmAberto(), 100);
  });

  it('9 — cancelamento de tentativa', () => {
    seq.escolherForma('dinheiro');
    assert.equal(seq.visao().estado, 'INFORMANDO_VALOR');
    const r = seq.cancelarTentativa();
    assert.equal(r.ok, true);
    assert.equal(seq.visao().estado, 'AGUARDANDO_FORMA');
    assert.equal(seq.valorEmAberto(), 100);
  });

  it('10 — recusa sem redução do saldo', () => {
    seq.escolherForma('dinheiro');
    seq.informarValor(10);
    const abertoAntes = seq.valorEmAberto();
    seq.registrarRecusa({ forma: 'pix_tef', valor: 20 });
    assert.equal(seq.valorEmAberto(), abertoAntes);
    assert.equal(seq.totalConfirmado(), 10);
  });

  it('11 — estado inconclusivo', () => {
    seq.escolherForma('cartao_debito');
    seq.registrarInconclusivo({ forma: 'cartao_debito', valor: 15 });
    assert.equal(seq.valorEmAberto(), 100);
    assert.equal(seq.totalConfirmado(), 0);
    const inc = seq.visao().operacoes.filter((o) => o.estado === 'INCONCLUSIVO');
    assert.equal(inc.length, 1);
  });

  it('12 — bloqueio de finalização com saldo pendente', () => {
    seq.escolherForma('dinheiro');
    seq.informarValor(50);
    assert.equal(seq.podeFinalizar(), false);
  });

  it('13 — liberação quando saldo zerado e operações confirmadas', () => {
    seq.escolherForma('dinheiro');
    seq.informarValor(60);
    seq.escolherForma('dinheiro');
    seq.informarValor(40);
    assert.equal(seq.valorEmAberto(), 0);
    assert.equal(seq.podeFinalizar(), true);
    assert.equal(seq.visao().estado, 'QUITADO');
  });

  it('unitário (= total) delega sem registrar na composição', () => {
    seq.escolherForma('cartao_debito');
    const r = seq.informarValor(100);
    assert.equal(r.ok, true);
    assert.equal(r.delegarUnitario, true);
    assert.equal(r.codigo, 'DELEGAR_UNITARIO');
    assert.equal(seq.totalConfirmado(), 0);
  });

  it('eletrônico parcial solicita autorização (S2) sem confirmar saldo ainda', () => {
    seq.escolherForma('dinheiro');
    seq.informarValor(40);
    seq.escolherForma('pix_tef');
    const r = seq.informarValor(30);
    assert.equal(r.ok, true);
    assert.equal(r.codigo, 'AUTORIZAR_ELETRONICO');
    assert.equal(r.autorizarEletronico, true);
    // Ainda em PROCESSANDO — saldo só cai após registrarEletronicoAprovado.
    assert.equal(seq.valorEmAberto(), 60);
    assert.equal(seq.visao().operacoesConfirmadas.length, 1);
    seq.liberarProcessamentoSemRegistrar();
  });

  it('prazo delega ao fluxo unitário', () => {
    const r = seq.escolherForma('prazo');
    assert.equal(r.ok, true);
    assert.equal(r.delegarPrazo, true);
  });
});

describe('SEQ-02-S1 — feature flag e regressão estrutural', () => {
  it('14 — flag presente no configuracaoService (default off)', () => {
    const src = fs.readFileSync(CFG_PATH, 'utf8');
    assert.match(src, /pagamento_sequencial_pdv:\s*false/);
    assert.match(src, /isPagamentoSequencialPdvAtivado/);
  });

  it('15 — flag desligada: legado com Pagamento Misto preservado', () => {
    const pdv = fs.readFileSync(PDV_PATH, 'utf8');
    assert.match(pdv, /function abrirTelaPagamentoBalcaoLegado/);
    assert.match(pdv, /abrirPagamentoMisto/);
    assert.match(pdv, /Pagamento Misto/);
    assert.match(pdv, /obterPagamentoSequencialPdvAtivo/);
    assert.match(pdv, /abrirTelaPagamentoSequencialPdv/);
  });

  it('16 — regressão: processarPagamentoTEF / Destaxa / confirmar não reescritos nesta sprint', () => {
    const pdv = fs.readFileSync(PDV_PATH, 'utf8');
    assert.match(pdv, /async function processarPagamentoTEF/);
    assert.match(pdv, /async function confirmarVendaComTefPdv/);
    assert.match(pdv, /function decidirFluxoRecebimentosAB/);
    const adapter = fs.readFileSync(
      path.join(ROOT, 'backend/services/tef/adapters/DestaxaRealAdapter.js'),
      'utf8'
    );
    assert.match(adapter, /autorizarPagamento/);
  });

  it('17 — preservação fluxo A/B (função intacta)', () => {
    const pdv = fs.readFileSync(PDV_PATH, 'utf8');
    assert.match(pdv, /function decidirFluxoRecebimentosAB/);
    assert.match(pdv, /continuarAposRecebimentoATefPdv/);
  });

  it('18 — preservação pagamento a prazo', () => {
    const pdv = fs.readFileSync(PDV_PATH, 'utf8');
    assert.match(pdv, /selecionarPagamentoPDV\('prazo'\)/);
    assert.match(pdv, /delegarPrazo/);
    assert.match(pdv, /mostrarModalClientePrazo/);
  });

  it('UI e scripts registrados; botão Misto só no legado', () => {
    const index = fs.readFileSync(INDEX_PATH, 'utf8');
    assert.match(index, /pdvPagamentoSequencial\.js/);
    assert.match(index, /pdvRecebimentoSequencialUi\.js/);
    const ui = fs.readFileSync(UI_PATH, 'utf8');
    assert.match(ui, /Recebimento da Venda/);
    assert.match(ui, /Valor em aberto/);
    assert.doesNotMatch(ui, /Pagamento Misto/);
    assert.match(ui, /pdv-seq-atalho">1</);
    assert.match(ui, /pdv-seq-atalho">2</);
    assert.match(ui, /pdv-seq-atalho">3</);
    assert.match(ui, /pdv-seq-atalho">4</);
    assert.match(ui, /pdv-seq-atalho">5</);
    assert.match(ui, /PIX TEF \(Destaxa\)/);
    assert.match(ui, /PIX Mercado Pago/);
    assert.match(ui, /recuperarInconclusivo/);
    const centro = fs.readFileSync(CENTRO_PATH, 'utf8');
    assert.match(centro, /cfgPagamentoSequencialPdv/);
    const rotas = fs.readFileSync(ROTAS_CFG, 'utf8');
    assert.match(rotas, /pagamento_sequencial_pdv/);
  });

  it('export helper flag no module.exports', () => {
    const cfg = require(CFG_PATH);
    assert.equal(typeof cfg.isPagamentoSequencialPdvAtivado, 'function');
    assert.equal(cfg.DEFAULT.pagamento_sequencial_pdv, false);
  });

  it('dinheiro parcial exporta para contrato pagamentosMistos sem duplicar', () => {
    const seq = PdvPagamentoSequencial.criar({ totalVenda: 100 });
    seq.iniciar();
    seq.escolherForma('dinheiro');
    seq.informarValor(40);
    seq.escolherForma('dinheiro');
    seq.informarValor(60);
    const exportados = seq.exportarPagamentosConfirmados();
    assert.equal(exportados.length, 2);
    assert.equal(exportados[0].forma_pagamento, 'dinheiro');
    assert.equal(exportados[0].valor, 40);
    assert.equal(exportados[1].valor, 60);
    const soma = exportados.reduce((a, p) => a + p.valor, 0);
    assert.equal(soma, 100);
    // Formato compatível com finalizarComposicaoSequencialDinheiroPdv → pagamentosMistos
    const mistos = exportados.map((p) => ({
      forma_pagamento: p.forma_pagamento,
      valor: p.valor,
      parcelas: p.parcelas || 1
    }));
    assert.equal(mistos.length, 2);
    assert.deepEqual(mistos.map((m) => m.forma_pagamento), ['dinheiro', 'dinheiro']);
  });

  it('pdv.js limpa sessão ao abrir legado e força releitura da flag', () => {
    const pdv = fs.readFileSync(PDV_PATH, 'utf8');
    assert.match(pdv, /function limparSessaoPagamentoSequencialPdv/);
    assert.match(pdv, /forcarLeitura:\s*true/);
    assert.match(pdv, /limparSessaoPagamentoSequencialPdv\(\)/);
    assert.match(pdv, /finalizarComposicaoSequencialDinheiroPdv/);
    assert.match(pdv, /mostrarModalDecisaoFiscal\(\)/);
  });
});
