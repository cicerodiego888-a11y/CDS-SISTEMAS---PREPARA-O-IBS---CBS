'use strict';

/**
 * TEF-MIXED-PAYMENT-03 — continuidade A→B, confirmação única, modalidade.
 * Offline: sem NativeHost, DLL, SEFAZ, cobrança real, permit/gate.
 */

const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { describe, it } = require('node:test');

const ROOT = path.join(__dirname, '../..');
const PDV = fs.readFileSync(path.join(ROOT, 'frontend/pdv/js/pdv.js'), 'utf8');
const HOMOLOG = fs.readFileSync(path.join(ROOT, 'frontend/pdv/js/pdvTef28Homologacao.js'), 'utf8');
const AGUARDANDO = fs.readFileSync(
  path.join(ROOT, 'backend/services/vendas/VendaAguardandoTefService.js'),
  'utf8'
);

describe('TEF-MIXED-03 A/B — confirmação única e modalidade', () => {
  it('I/J/K — títulos DÉBITO / CRÉDITO / PIX sem hardcode PIX em débito/crédito', () => {
    assert.match(HOMOLOG, /tituloPreparacaoModalidade/);
    assert.match(HOMOLOG, /Preparando pagamento DÉBITO/);
    assert.match(HOMOLOG, /Preparando pagamento CRÉDITO/);
    assert.match(HOMOLOG, /Preparando pagamento PIX/);
    const liberacao = HOMOLOG.slice(
      HOMOLOG.indexOf('function pedirLiberacaoGateHomologacao'),
      HOMOLOG.indexOf('function pedirConfirmacaoOperador')
    );
    assert.doesNotMatch(liberacao, /'Preparando pagamento PIX\.\.\.'/);
    assert.match(liberacao, /tituloPreparacaoModalidade\(modalidade\)/);
  });

  it('L — liberação automática sem diálogo; 2ª confirmação reutiliza a liberação', () => {
    assert.match(HOMOLOG, /_liberacaoGateConfirmada/);
    assert.match(HOMOLOG, /mesmaCobranca/);
    assert.match(HOMOLOG, /liberação automática \(sem confirm\)/);
    const apiSrc = HOMOLOG;
    // Ambas as funções existem (flags backend preservados)
    assert.match(apiSrc, /function pedirLiberacaoGateHomologacao/);
    assert.match(apiSrc, /function pedirConfirmacaoOperador/);
    assert.match(apiSrc, /confirmacao_manual_operador:\s*true/);
  });

  it('runtime: débito/crédito/PIX liberam sem window.confirm; confirmação reutiliza a liberação', async () => {
    const sandbox = {
      console: { info() {}, warn() {}, error() {} },
      confirms: [],
      window: null,
      localStorage: { getItem: () => '' },
      sessionStorage: { getItem: () => '' },
      API_URL: '/api',
      Object,
      String,
      Number,
      Date,
      Math,
      Array,
      Boolean,
      JSON,
      setTimeout,
      clearTimeout,
      parseInt,
      isNaN,
      Infinity,
      Promise,
      requestAnimationFrame: (cb) => setTimeout(cb, 0)
    };
    sandbox.window = {
      confirm(texto) {
        sandbox.confirms.push(String(texto));
        return true;
      },
      requestAnimationFrame: sandbox.requestAnimationFrame,
      showNotification() {}
    };
    sandbox.root = sandbox.window;
    const code = HOMOLOG.replace(
      /\}\)\(typeof window !== 'undefined' \? window : globalThis\);/,
      '})(root);'
    );
    vm.runInNewContext(code, { ...sandbox, root: sandbox.window, console: sandbox.console });
    const api = sandbox.window.PdvTef28Homologacao;
    assert.ok(api);

    const okLib = await api.pedirLiberacaoGateHomologacao({
      modalidade: 'cartao_debito',
      valor: 1,
      vendaId: 39,
      slotId: 'TEF27-DEBITO',
      slotEstado: 'PRONTO',
      permitStatus: 'DISPONIVEL'
    });
    assert.equal(okLib, true);
    assert.equal(sandbox.confirms.length, 0, 'PDV não deve pedir OK/Cancelar após forma+valor');

    const okConf = api.pedirConfirmacaoOperador({
      modalidade: 'cartao_debito',
      valor: 1,
      vendaId: 39,
      slotId: 'TEF27-DEBITO'
    });
    assert.equal(okConf, true);
    assert.equal(sandbox.confirms.length, 0, 'não deve abrir 2º confirm na mesma cobrança');

    const okCred = await api.pedirLiberacaoGateHomologacao({
      modalidade: 'cartao_credito',
      valor: 1,
      vendaId: 40,
      slotId: 'TEF27-CREDITO'
    });
    assert.equal(okCred, true);
    assert.equal(api.tituloPreparacaoModalidade('cartao_credito'), 'Preparando pagamento CRÉDITO...');

    api.pedirConfirmacaoOperador({
      modalidade: 'cartao_credito',
      valor: 1,
      vendaId: 40,
      slotId: 'TEF27-CREDITO'
    });
    assert.equal(sandbox.confirms.length, 0);

    const okPix = await api.pedirLiberacaoGateHomologacao({
      modalidade: 'pix',
      valor: 1,
      vendaId: 41,
      slotId: 'TEF27-PIX'
    });
    assert.equal(okPix, true);
    assert.equal(api.tituloPreparacaoModalidade('pix'), 'Preparando pagamento PIX...');
    assert.equal(sandbox.confirms.length, 0);
  });
});

describe('TEF-MIXED-03 C–H — continuidade A→B e estados', () => {
  it('PDV usa continuarAposRecebimentoATefPdv → iniciarFluxoPosVendaComNaoFiscal', () => {
    assert.match(PDV, /function continuarAposRecebimentoATefPdv/);
    assert.match(PDV, /continuarAposRecebimentoATefPdv\(/);
    assert.match(PDV, /iniciarFluxoPosVendaComNaoFiscal/);
    assert.match(PDV, /aguardando_nao_fiscal/);

    const fn = PDV.slice(PDV.indexOf('async function executarFinalizacaoVenda'));
    // Após confirmar TEF A, não finaliza direto sem checar B
    const trechoA = fn.slice(
      fn.indexOf('const conf = await confirmarVendaComTefPdv'),
      fn.indexOf('} catch (confErr)')
    );
    assert.match(trechoA, /continuarAposRecebimentoATefPdv/);
    assert.doesNotMatch(trechoA, /showNotification\('Venda finalizada com sucesso\.'/);
  });

  it('confirmar-tef: valor_nao_fiscal > 0 → aguardando_nao_fiscal (não quitada)', () => {
    const iFn = AGUARDANDO.indexOf('async function confirmarPagamentoTef');
    const bloco = AGUARDANDO.slice(iFn, AGUARDANDO.indexOf('async function liberarFormaPagamentoTef', iFn));
    assert.match(bloco, /statusPagamentoPosA/);
    assert.match(bloco, /aguardando_nao_fiscal/);
    assert.match(bloco, /valorNaoFiscalVenda > 0/);
    // Emissão fiscal só quando quitada
    assert.match(bloco, /if \(statusPagamentoPosA === 'quitada'\)/);
    assert.match(bloco, /aplicarEmissaoFiscalAposConfirmacaoTef/);
  });

  it('H — quitada exige B; saldo pendente preservado em aguardando_nao_fiscal', () => {
    assert.match(AGUARDANDO, /Recebimento A \(TEF\) confirmado; aguardando Recebimento B/);
    assert.match(AGUARDANDO, /'aguardando_nao_fiscal'/);
    assert.match(AGUARDANDO, /statusPagamentoPosA/);
    assert.match(PDV, /concluirPagamentoNaoFiscalVenda/);
    assert.match(PDV, /\/pagamento-nao-fiscal/);
  });

  it('F — idempotência: retoma aguardando_nao_fiscal sem nova cobrança TEF', () => {
    assert.match(AGUARDANDO, /ja_confirmada: true/);
    assert.match(AGUARDANDO, /aguardando_nao_fiscal/);
    assert.match(AGUARDANDO, /Number\(venda\.tef_transacao_id\) === tefTransacaoId/);
  });

  it('cenário referência 2,99 = 1,00 + 1,99 — decidirFluxo abre A e B', () => {
    const m = PDV.match(/function decidirFluxoRecebimentosAB\([\s\S]*?\n\}/);
    assert.ok(m);
    const decidir = vm.runInNewContext(`${m[0]}; decidirFluxoRecebimentosAB`);
    const f = decidir(1, 1.99, { fluxoVendaFiscal: true, totalComercial: 2.99 });
    assert.equal(f.abrirA, true);
    assert.equal(f.abrirB, true);
    assert.equal(f.valorA, 1);
    assert.equal(f.valorB, 1.99);
    assert.equal(JSON.stringify(f.ordem), JSON.stringify(['A', 'B']));
  });
});
