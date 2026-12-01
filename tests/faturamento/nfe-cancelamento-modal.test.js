'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { describe, it } = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(
  path.join(__dirname, '../../frontend/erp/js/nfe-central.js'),
  'utf8'
);

function criarCentral(nota) {
  const elementos = new Map();
  const requisicoes = [];
  const notificacoes = [];
  const modais = [];
  const wrappers = [];

  class ElementoFake {
    constructor(id) {
      this.id = id;
      this.value = '';
      this.textContent = '';
      this.disabled = false;
      this.innerHTML = '';
      this.listeners = {};
      this.classList = { contains: () => false };
    }

    addEventListener(evento, callback) {
      this.listeners[evento] = callback;
    }

    focus() {}
  }

  class WrapperFake {
    set innerHTML(html) {
      this.html = html;
      for (const [, id] of html.matchAll(/id="([^"]+)"/g)) {
        elementos.set(id, new ElementoFake(id));
      }
    }

    remove() {
      for (const [, id] of (this.html || '').matchAll(/id="([^"]+)"/g)) {
        elementos.delete(id);
      }
    }
  }

  const document = {
    body: {
      appendChild(wrapper) {
        wrappers.push(wrapper);
      }
    },
    createElement() {
      return new WrapperFake();
    },
    getElementById(id) {
      return elementos.get(id) || null;
    }
  };
  const $ = function jqueryStub() {
    return { val: () => '' };
  };
  $.ajax = (opcoes) => requisicoes.push(opcoes);
  const bootstrap = {
    Modal: class {
      constructor(elemento) {
        this.elemento = elemento;
        this.escondido = false;
        modais.push(this);
      }

      show() {
        this.elemento.visivel = true;
      }

      hide() {
        this.escondido = true;
      }
    }
  };
  const contexto = vm.createContext({
    window: {},
    document,
    bootstrap,
    $,
    API_URL: '/api',
    showNotification: (mensagem, tipo) => notificacoes.push({ mensagem, tipo }),
    setTimeout: (callback) => callback()
  });

  vm.runInContext(source, contexto, { filename: 'nfe-central.js' });
  vm.runInContext(`nfeNotasCache = ${JSON.stringify([nota])};`, contexto);
  vm.runInContext('carregarNfeNotas = () => {}; carregarHistoricoNfe = () => {}; visualizarFichaNfe = () => {};', contexto);

  return { contexto, elementos, requisicoes, notificacoes, modais, wrappers };
}

function notaAutorizada(overrides = {}) {
  return {
    id: 41,
    tipo: 'VENDA',
    numero: '1042',
    status: 'autorizada',
    chave_acesso: '1'.repeat(44),
    protocolo: '135260000000001',
    cliente_nome: 'Destinatário de teste',
    valor: 125.5,
    ...overrides
  };
}

function abrirModal(central) {
  central.contexto.window.cancelarNfeNota(41);
  return central.elementos.get('nfeCancelamentoModal-41');
}

describe('cancelamento NF-e pela Central', () => {
  it('abre o modal com os dados fiscais e não usa diálogos nativos', () => {
    const central = criarCentral(notaAutorizada());
    const modal = abrirModal(central);

    assert.ok(modal);
    assert.equal(modal.visivel, true);
    assert.equal(central.requisicoes.length, 0);
    assert.match(central.wrappers[0].html, /1042/);
    assert.match(central.wrappers[0].html, /Destinatário de teste/);
    assert.match(central.wrappers[0].html, /R\$\s*125,50/);
    assert.match(central.wrappers[0].html, /Confirmar Cancelamento/);
    assert.match(source, /Justificativa do cancelamento \(mínimo 15 caracteres\)/);
    assert.doesNotMatch(source.match(/function cancelarNfeNota\(id\) \{[\s\S]*?\n\}/)[0], /\b(prompt|alert|confirm)\s*\(/);
  });

  it('bloqueia justificativa vazia ou menor que 15 caracteres', () => {
    const central = criarCentral(notaAutorizada());
    abrirModal(central);
    const textarea = central.elementos.get('nfeCancelamentoJustificativa-41');
    const botao = central.elementos.get('nfeCancelamentoConfirmar-41');

    botao.listeners.click();
    textarea.value = '12345678901234';
    botao.listeners.click();

    assert.equal(central.requisicoes.length, 0);
    assert.equal(central.notificacoes.length, 2);
    assert.match(central.notificacoes[1].mensagem, /15 caracteres/);
  });

  it('impede cancelar nota rejeitada ou sem chave/protocolo', () => {
    for (const overrides of [
      { status: 'rejeitada' },
      { status: 'denegada' },
      { chave_acesso: '' },
      { protocolo: '' }
    ]) {
      const central = criarCentral(notaAutorizada(overrides));
      central.contexto.window.cancelarNfeNota(41);
      assert.equal(central.elementos.has('nfeCancelamentoModal-41'), false);
      assert.equal(central.requisicoes.length, 0);
      assert.equal(central.notificacoes.length, 1);
    }
  });

  it('transmite uma única solicitação para NF-e autorizada e trata a confirmação', () => {
    const central = criarCentral(notaAutorizada());
    abrirModal(central);
    const textarea = central.elementos.get('nfeCancelamentoJustificativa-41');
    const botao = central.elementos.get('nfeCancelamentoConfirmar-41');
    textarea.value = 'Cancelamento solicitado pelo destinatário';

    botao.listeners.click();
    botao.listeners.click();

    assert.equal(central.requisicoes.length, 1);
    assert.equal(central.requisicoes[0].url, '/api/nfe/notas/41/cancelar');
    assert.equal(central.requisicoes[0].method, 'POST');
    assert.deepEqual(JSON.parse(central.requisicoes[0].data), {
      justificativa: 'Cancelamento solicitado pelo destinatário'
    });
    assert.equal(botao.disabled, true);

    central.requisicoes[0].success({ success: true, status: 'cancelada' });
    assert.equal(central.modais[0].escondido, true);
    assert.equal(central.notificacoes[central.notificacoes.length - 1].tipo, 'success');
  });

  it('rejeição da SEFAZ mantém a nota autorizada na interface', () => {
    const central = criarCentral(notaAutorizada());
    abrirModal(central);
    central.elementos.get('nfeCancelamentoJustificativa-41').value = 'Cancelamento solicitado pelo destinatário';
    central.elementos.get('nfeCancelamentoConfirmar-41').listeners.click();

    central.requisicoes[0].success({
      success: false,
      status: 'autorizada',
      cStat: '301',
      xMotivo: 'Uso Denegado'
    });

    assert.equal(central.modais[0].escondido, false);
    const ultimaNotificacao = central.notificacoes[central.notificacoes.length - 1];
    assert.match(ultimaNotificacao.mensagem, /permanece AUTORIZADA/);
    assert.match(ultimaNotificacao.mensagem, /Uso Denegado/);
  });
});
