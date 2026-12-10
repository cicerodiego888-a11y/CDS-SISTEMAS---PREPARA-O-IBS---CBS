'use strict';

/**
 * TEF-CREDITO-UI-01 — testes isolados do modal/cálculo de parcelas crédito.
 * Sem DLL, NativeHost, Client ou TX real.
 */
const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..', '..');
const MODULO = path.join(root, 'frontend/pdv/js/pdvCreditoParcelas.js');
const PDV = fs.readFileSync(path.join(root, 'frontend/pdv/js/pdv.js'), 'utf8');
const HTML = fs.readFileSync(path.join(root, 'frontend/pdv/index.html'), 'utf8');

function carregarModulo() {
  const sandbox = { module: { exports: {} }, exports: {}, console };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(fs.readFileSync(MODULO, 'utf8'), sandbox, { filename: 'pdvCreditoParcelas.js' });
  return sandbox.module.exports || sandbox.PdvCreditoParcelas;
}

describe('TEF-CREDITO-UI-01 — cálculo e regras', () => {
  const api = carregarModulo();

  it('padrão 1x = à vista e resumo limpo', () => {
    const e = api.montarEstadoParcelas(300, 1);
    assert.equal(e.ok, true);
    assert.equal(e.quantidade, 1);
    assert.equal(e.modalidade, 'avista');
    assert.equal(e.totalCentavos, 30000);
    assert.equal(JSON.stringify([...e.valoresCentavos]), JSON.stringify([30000]));
    assert.equal(e.resumo, '1x de R$ 300,00');
  });

  it('2x, 3x, 6x e 12x atualizam resumo e somam o total', () => {
    for (const n of [2, 3, 6, 12]) {
      const e = api.montarEstadoParcelas(300, n);
      assert.equal(e.ok, true, `${n}x ok`);
      assert.equal(e.modalidade, 'parcelado_estabelecimento');
      assert.equal(e.valoresCentavos.length, n);
      assert.equal([...e.valoresCentavos].reduce((a, b) => a + b, 0), 30000);
      assert.match(e.resumo, new RegExp(`^${n}x`));
    }
    const tres = api.montarEstadoParcelas(300, 3);
    assert.equal(tres.resumo, '3x de R$ 100,00');
  });

  it('divisão não exata preserva o total em centavos', () => {
    const e = api.montarEstadoParcelas(10, 3);
    assert.equal(e.ok, true);
    assert.equal(e.totalCentavos, 1000);
    assert.equal([...e.valoresCentavos].reduce((a, b) => a + b, 0), 1000);
    assert.equal(JSON.stringify([...e.valoresCentavos]), JSON.stringify([333, 333, 334]));
    assert.match(e.resumo, /3x/);
    assert.equal(e.totalReais, 10);
  });

  it('quantidade inválida não confirma', () => {
    assert.equal(api.validarQuantidadeParcelas(0), null);
    assert.equal(api.validarQuantidadeParcelas(13), null);
    assert.equal(api.validarQuantidadeParcelas(''), null);
    assert.equal(api.montarEstadoParcelas(50, 0).ok, false);
    assert.equal(api.montarEstadoParcelas(50, 13).ok, false);
  });

  it('total original não é alterado pelo parcelamento', () => {
    const total = 259.9;
    const e = api.montarEstadoParcelas(total, 4);
    assert.equal(e.totalCentavos, api.toCentavos(total));
    assert.equal(e.valoresCentavos.reduce((a, b) => a + b, 0), e.totalCentavos);
    assert.equal(e.totalReais, api.fromCentavos(e.totalCentavos));
  });
});

describe('TEF-CREDITO-UI-01 — integração estática PDV', () => {
  it('script do módulo carrega antes do pdv.js', () => {
    const iMod = HTML.indexOf('/pdv/js/pdvCreditoParcelas.js');
    const iPdv = HTML.indexOf('/pdv/js/pdv.js');
    assert.ok(iMod > 0 && iPdv > iMod);
  });

  it('crédito abre modal de parcelas e usa parcelas selecionadas no TEF', () => {
    assert.match(PDV, /abrirModalParcelasCredito/);
    assert.match(PDV, /parcelasCreditoSelecionadasPDV/);
    assert.match(PDV, /obterParcelasParaTefPdv/);
    assert.match(PDV, /forma === 'cartao_credito'/);
    assert.match(PDV, /obterParcelasParaTefPdv\(tipoTef\)/);
    assert.match(PDV, /obterParcelasParaTefPdv\(formaFiscal\)/);
  });

  it('cancelamento restaura tela de pagamento e 1x padrão', () => {
    assert.match(PDV, /onCancel\(\)\s*\{[\s\S]*parcelasCreditoSelecionadasPDV\s*=\s*1/);
    assert.match(PDV, /abrirTelaPagamentoBalcao\(\)/);
  });

  it('confirmação 1x preserva crédito à vista no fluxo existente', () => {
    assert.match(PDV, /padrao:\s*1/);
    assert.match(PDV, /mostrarModalDecisaoFiscal\(\)/);
    assert.doesNotMatch(
      PDV,
      /processarPagamentoTEF\(\s*tipoTef,\s*fluxoAB\.valorA,\s*1\s*,/
    );
  });
});

describe('TEF-CREDITO-UI-01 — modal simulado (DOM mínimo)', () => {
  it('abre em 1x, troca para 3x e confirma quantidade', () => {
    const api = carregarModulo();
    const elementos = new Map();
    const handlers = {};

    function el(id, extras = {}) {
      const o = {
        id,
        value: extras.value || '',
        text: '',
        disabled: false,
        classes: new Set(),
        ...extras
      };
      elementos.set(id, o);
      return o;
    }

    const sandbox = {
      console,
      document: {
        getElementById(id) {
          return elementos.get(id) || el(id);
        }
      },
      bootstrap: {
        Modal: class {
          constructor() { this._shown = false; }
          show() { this._shown = true; }
          hide() {
            this._shown = false;
            if (handlers['hidden.bs.modal.tefCreditoUi']) {
              handlers['hidden.bs.modal.tefCreditoUi']();
            }
          }
        }
      },
      jQuery(sel) {
        const api$ = {
          length: 1,
          remove() { return api$; },
          append(html) {
            // registra ids usados pelo modal
            el('modalParcelasCreditoPDV');
            el('selectParcelasCreditoPDV', { value: '1', tag: 'select' });
            el('parcelasCreditoTotal');
            el('parcelasCreditoResumo');
            el('btnConfirmarParcelasCredito');
            el('btnCancelarParcelasCredito');
            el('btnFecharParcelasCredito');
            el('modal-container');
            return api$;
          },
          on(ev, fn) {
            handlers[`${sel}|${ev}`] = fn;
            if (String(ev).includes('hidden.bs.modal')) {
              handlers['hidden.bs.modal.tefCreditoUi'] = fn;
            }
            return api$;
          },
          off() { return api$; },
          one(ev, fn) {
            handlers[String(ev)] = fn;
            if (String(ev).includes('hidden.bs.modal')) {
              handlers['hidden.bs.modal.tefCreditoUi'] = fn;
            }
            return api$;
          },
          text(v) {
            const id = String(sel).replace('#', '');
            if (elementos.has(id) && v !== undefined) elementos.get(id).text = String(v);
            return api$;
          },
          prop(name, v) {
            const id = String(sel).replace('#', '');
            if (name === 'disabled' && elementos.has(id)) elementos.get(id).disabled = v;
            return api$;
          },
          val(v) {
            const id = String(sel).replace('#', '');
            const target = elementos.get(id) || el(id);
            if (v === undefined) return target.value;
            target.value = String(v);
            return api$;
          }
        };
        if (sel === '#modal-container') {
          api$.append = function append(html) {
            el('modalParcelasCreditoPDV');
            el('selectParcelasCreditoPDV', { value: '1' });
            el('parcelasCreditoTotal');
            el('parcelasCreditoResumo');
            el('btnConfirmarParcelasCredito');
            el('btnCancelarParcelasCredito');
            el('btnFecharParcelasCredito');
            return api$;
          };
        }
        return api$;
      }
    };
    // IIFE usa `root` = globalThis do sandbox; jQuery deve estar em root.jQuery/root.$
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    sandbox.module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(MODULO, 'utf8'), sandbox, { filename: 'pdvCreditoParcelas.js' });
    const CreditoUi = sandbox.PdvCreditoParcelas;

    let confirmado = null;
    let cancelado = false;
    CreditoUi.abrirModalParcelasCredito({
      total: 300,
      padrao: 1,
      onConfirm(n) { confirmado = n; },
      onCancel() { cancelado = true; }
    });

    assert.equal(elementos.get('selectParcelasCreditoPDV').value, '1');
    assert.match(elementos.get('parcelasCreditoResumo').text, /1x de R\$ 300,00/);

    elementos.get('selectParcelasCreditoPDV').value = '3';
    handlers['#selectParcelasCreditoPDV|change.tefCreditoUi']();
    assert.match(elementos.get('parcelasCreditoResumo').text, /3x de R\$ 100,00/);

    handlers['#btnConfirmarParcelasCredito|click.tefCreditoUi']();
    assert.equal(confirmado, 3);
    assert.equal(cancelado, false);
  });

  it('cancelar dispara onCancel sem confirmar', () => {
    const elementos = new Map();
    const handlers = {};
    function el(id, value) {
      const o = { id, value: value || '', text: '', disabled: false };
      elementos.set(id, o);
      return o;
    }
    const sandbox = {
      console,
      document: {
        getElementById(id) { return elementos.get(id) || el(id); }
      },
      bootstrap: {
        Modal: class {
          show() {}
          hide() {
            const fn = handlers['hidden.bs.modal.tefCreditoUi'];
            if (fn) fn();
          }
        }
      },
      jQuery(sel) {
        const api$ = {
          length: 1,
          remove() { return api$; },
          append() {
            el('modalParcelasCreditoPDV');
            el('selectParcelasCreditoPDV', '1');
            el('parcelasCreditoTotal');
            el('parcelasCreditoResumo');
            el('btnConfirmarParcelasCredito');
            el('btnCancelarParcelasCredito');
            return api$;
          },
          on(ev, fn) { handlers[`${sel}|${ev}`] = fn; return api$; },
          off() { return api$; },
          one(ev, fn) {
            handlers[String(ev)] = fn;
            return api$;
          },
          text(v) {
            const id = String(sel).replace('#', '');
            if (elementos.has(id) && v !== undefined) elementos.get(id).text = String(v);
            return api$;
          },
          prop(name, v) {
            const id = String(sel).replace('#', '');
            if (elementos.has(id) && name === 'disabled') elementos.get(id).disabled = v;
            return api$;
          },
          val(v) {
            const id = String(sel).replace('#', '');
            if (!elementos.has(id)) el(id);
            if (v === undefined) return elementos.get(id).value;
            elementos.get(id).value = String(v);
            return api$;
          }
        };
        return api$;
      }
    };
    sandbox.$ = sandbox.jQuery;
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    sandbox.module = { exports: {} };

    vm.runInNewContext(fs.readFileSync(MODULO, 'utf8'), sandbox, { filename: 'pdvCreditoParcelas.js' });
    let confirmado = null;
    let cancelado = false;
    sandbox.PdvCreditoParcelas.abrirModalParcelasCredito({
      total: 50,
      padrao: 1,
      onConfirm(n) { confirmado = n; },
      onCancel() { cancelado = true; }
    });
    handlers['#btnCancelarParcelasCredito|click.tefCreditoUi']();
    assert.equal(confirmado, null);
    assert.equal(cancelado, true);
  });
});
