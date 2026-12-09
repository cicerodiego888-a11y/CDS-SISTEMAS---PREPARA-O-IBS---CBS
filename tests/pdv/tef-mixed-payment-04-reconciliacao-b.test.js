'use strict';

/**
 * TEF-MIXED-PAYMENT-04 — reconciliação automática parcelas não TEF no B.
 * Offline: sem NativeHost, cobrança, SEFAZ, permits.
 */

const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { describe, it } = require('node:test');

const Rec = require('../../frontend/pdv/js/pdvReconciliacaoRecebimentoB.js');
const PDV = fs.readFileSync(path.join(__dirname, '../../frontend/pdv/js/pdv.js'), 'utf8');
const HTML = fs.readFileSync(path.join(__dirname, '../../frontend/pdv/index.html'), 'utf8');

describe('TEF-MIXED-04 — extração de intenções não TEF', () => {
  it('misto: TEF R$1 + dinheiro R$1,99 → só dinheiro no B', () => {
    const parcelas = Rec.extrairParcelasNaoTefCheckout([
      { forma_pagamento: 'cartao_debito', valor: 1, tef_transacao_id: 3102 },
      { forma_pagamento: 'dinheiro', valor: 1.99 }
    ]);
    assert.equal(parcelas.length, 1);
    assert.equal(parcelas[0].forma_pagamento, 'dinheiro');
    assert.equal(parcelas[0].valor, 1.99);
  });

  it('misto: TEF R$1 + cartão não TEF R$1,99', () => {
    const parcelas = Rec.extrairParcelasNaoTefCheckout([
      { forma_pagamento: 'cartao_debito', valor: 1, tef_transacao_id: 99 },
      { forma_pagamento: 'cartao', valor: 1.99 }
    ]);
    assert.equal(parcelas.length, 1);
    assert.equal(parcelas[0].forma_pagamento, 'cartao');
    assert.equal(parcelas[0].valor, 1.99);
  });

  it('ignora tipo fiscal / TEF embutido; não trata intenção TEF sem id como B se marcada fiscal', () => {
    const parcelas = Rec.extrairParcelasNaoTefCheckout([
      { forma_pagamento: 'dinheiro', valor: 1.99, tipo_recebimento: 'fiscal' },
      { forma_pagamento: 'dinheiro', valor: 0.5, tef: { transacao_id: 1 } },
      { forma_pagamento: 'dinheiro', valor: 1.49 }
    ]);
    assert.equal(parcelas.length, 1);
    assert.equal(parcelas[0].valor, 1.49);
  });
});

describe('TEF-MIXED-04 — reconciliação com saldo', () => {
  it('cobertura integral dinheiro = saldo → auto B sem resto', () => {
    const r = Rec.reconciliarParcelasNaoTefParaSaldo(
      [{ forma_pagamento: 'dinheiro', valor: 1.99 }],
      1.99
    );
    assert.equal(r.cobreIntegralmente, true);
    assert.equal(r.saldoRestante, 0);
    assert.equal(r.pagamentosParaPersistir.length, 1);
    assert.equal(r.excedente, 0);
  });

  it('duas modalidades 1,00 + 0,99 = 1,99', () => {
    const r = Rec.reconciliarParcelasNaoTefParaSaldo(
      [
        { forma_pagamento: 'dinheiro', valor: 1 },
        { forma_pagamento: 'pix', valor: 0.99 }
      ],
      1.99
    );
    assert.equal(r.cobreIntegralmente, true);
    assert.equal(r.pagamentosParaPersistir.length, 2);
    assert.equal(r.saldoRestante, 0);
  });

  it('parcelas inferiores ao saldo → resto para o operador', () => {
    const r = Rec.reconciliarParcelasNaoTefParaSaldo(
      [{ forma_pagamento: 'dinheiro', valor: 1 }],
      1.99
    );
    assert.equal(r.cobreIntegralmente, false);
    assert.equal(r.saldoRestante, 0.99);
    assert.equal(r.pagamentosParaPersistir[0].valor, 1);
  });

  it('parcelas superiores ao saldo → clipa; excedente não entra no lote', () => {
    const r = Rec.reconciliarParcelasNaoTefParaSaldo(
      [{ forma_pagamento: 'dinheiro', valor: 5 }],
      1.99
    );
    assert.equal(r.cobreIntegralmente, true);
    assert.equal(r.pagamentosParaPersistir[0].valor, 1.99);
    assert.equal(r.excedente, 3.01);
    assert.equal(r.saldoRestante, 0);
  });

  it('saldo zero (já persistido) → lote vazio, sem duplicar', () => {
    const r = Rec.reconciliarParcelasNaoTefParaSaldo(
      [{ forma_pagamento: 'dinheiro', valor: 1.99 }],
      0
    );
    assert.equal(r.pagamentosParaPersistir.length, 0);
    assert.equal(r.saldoRestante, 0);
    assert.equal(r.cobreIntegralmente, true);
  });
});

describe('TEF-MIXED-04 — lote POST e anti-duplicidade', () => {
  it('montar lote intenções + complemento = saldo', () => {
    const montado = Rec.montarLoteRecebimentoB(
      [{ forma_pagamento: 'dinheiro', valor: 1 }],
      { forma_pagamento: 'pix', valor: 0.99 },
      1.99
    );
    assert.equal(montado.ok, true);
    assert.equal(montado.lote.length, 2);
    assert.equal(montado.soma, 1.99);
  });

  it('lote divergente do saldo → bloqueia', () => {
    const montado = Rec.montarLoteRecebimentoB(
      [{ forma_pagamento: 'dinheiro', valor: 1 }],
      { forma_pagamento: 'pix', valor: 0.5 },
      1.99
    );
    assert.equal(montado.ok, false);
    assert.equal(montado.codigo, 'LOTE_B_DIVERGENTE_SALDO');
  });

  it('normaliza cartao_debito sem TEF → cartao para API NF', () => {
    assert.equal(Rec.normalizarFormaNaoFiscalPersistencia('cartao_debito'), 'cartao');
    assert.equal(Rec.normalizarFormaNaoFiscalPersistencia('cartao_credito'), 'cartao');
  });
});

describe('TEF-MIXED-04 — PDV wiring', () => {
  it('index carrega o módulo antes do pdv.js', () => {
    assert.match(HTML, /pdvReconciliacaoRecebimentoB\.js/);
    const iRec = HTML.indexOf('pdvReconciliacaoRecebimentoB.js');
    const iPdv = HTML.indexOf('/pdv/js/pdv.js');
    assert.ok(iRec > 0 && iPdv > iRec);
  });

  it('iniciarFluxoPosVendaComNaoFiscal reconcilia e sempre abre modal B (sem POST silencioso)', () => {
    const trecho = PDV.slice(
      PDV.indexOf('function iniciarFluxoPosVendaComNaoFiscal'),
      PDV.indexOf('async function renderizarQrPixTefNoElemento')
    );
    assert.match(PDV, /PdvReconciliacaoRecebimentoB/);
    assert.match(PDV, /extrairParcelasNaoTefCheckout/);
    assert.match(PDV, /reconciliarParcelasNaoTefParaSaldo/);
    assert.match(PDV, /pagamentosCheckout/);
    assert.match(PDV, /Array\.isArray\(pagamentoOuLista\)/);
    assert.match(trecho, /abrirModalPagamentoNaoFiscal/);
    assert.match(trecho, /Cobrança não fiscal \(Recebimento B\)/);
    assert.match(PDV, /Confirmar cobrança B/);
    assert.match(PDV, /Cobrança não fiscal — Recebimento B/);
    assert.match(PDV, /normalizarFormaNaoFiscalUi/);
    assert.match(PDV, /Forma de recebimento \(padrão = TEF\)/);
    assert.match(trecho, /formaTefA/);
    // Não pode mais gravar B sem o operador ver a tela (bug venda #43).
    assert.doesNotMatch(trecho, /Registrando Recebimento B\.\.\./);
    assert.doesNotMatch(trecho, /permit|slot_id|TEF27|gate financeiro/i);
  });

  it('continuarAposRecebimentoATefPdv encaminha pagamentosCheckout', () => {
    const trecho = PDV.slice(
      PDV.indexOf('function continuarAposRecebimentoATefPdv'),
      PDV.indexOf('function iniciarFluxoPosVendaComNaoFiscal')
    );
    assert.match(trecho, /pagamentosCheckout/);
  });

  it('após A com B pendente encerra modal TEF antes do Recebimento B', () => {
    const trecho = PDV.slice(
      PDV.indexOf('function continuarAposRecebimentoATefPdv'),
      PDV.indexOf('function iniciarFluxoPosVendaComNaoFiscal')
    );
    assert.match(trecho, /ModalTef\.encerrar|ModalTef\.fechar\(true\)/);
    assert.match(trecho, /precisaRecebimentoB/);
    assert.match(trecho, /Recebimento A \(TEF\) encerrado\. Iniciando Recebimento B/);
    assert.match(trecho, /setTimeout\(\(\) => \{\s*iniciarFluxoPosVendaComNaoFiscal/);
    assert.match(PDV, /function retomarRecebimentoBPdv/);
  });
});
