'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const ROOT = path.join(__dirname, '../..');
const PDV_PATH = path.join(ROOT, 'frontend/pdv/js/pdv.js');
const PDV_SOURCE = fs.readFileSync(PDV_PATH, 'utf8');
const SEQ = require(path.join(ROOT, 'frontend/pdv/js/pdvPagamentoSequencial.js'));
const ORQ = require(path.join(ROOT, 'frontend/pdv/js/pdvPagamentoSequencialEletronico.js'));
require(path.join(ROOT, 'frontend/pdv/js/pdvRecebimentoSequencialUi.js'));
const UI = globalThis.PdvRecebimentoSequencialUi;

function criarContextoPix(tefConsulta, opcoes) {
  const controle = {
    html: '',
    modalAberto: false,
    cartaoPix: { outerHTML: '' },
    logs: [],
    erros: [],
    notificacoes: []
  };
  const modalElement = {
    listeners: {},
    addEventListener(evento, callback) {
      this.listeners[evento] = callback;
    }
  };
  const document = {
    activeElement: null,
    getElementById() {
      return modalElement;
    },
    querySelector(selector) {
      return selector.includes('[data-seq-forma="pix_tef"]') ? controle.cartaoPix : null;
    }
  };
  const $ = (elemento) => ({
    html(valor) {
      controle.html = valor;
      return this;
    },
    one(evento, callback) {
      modalElement.listeners[evento] = callback;
      return this;
    },
    off() {
      return this;
    },
    on() {
      return this;
    },
    hasClass() {
      return false;
    },
    modal() {
      return this;
    },
    length: 0
  });
  const console = {
    info(...args) {
      controle.logs.push(args);
    },
    error(...args) {
      controle.erros.push(args);
    }
  };
  const context = {
    window: {
      PdvPagamentoSequencial: SEQ,
      PdvPagamentoSequencialEletronico: opcoes && opcoes.semOrq ? null : ORQ,
      PdvRecebimentoSequencialUi: UI,
      alert(mensagem) {
        controle.notificacoes.push(mensagem);
      }
    },
    document,
    $,
    console,
    bootstrap: {
      Modal: class {
        show() {
          controle.modalAberto = true;
          if (modalElement.listeners['shown.bs.modal']) {
            modalElement.listeners['shown.bs.modal']();
          }
        }
      }
    },
    obterTotalVendaPDV: () => 100,
    obterTefHabilitadoConfig: () => tefConsulta,
    showNotification(mensagem) {
      controle.notificacoes.push(mensagem);
    },
    escolherFormaPagamentoSequencialPdv() {},
    limparSessaoPagamentoSequencialPdv() {},
    confirmarValorPagamentoSequencialPdv() {},
    recuperarInconclusivoSequencialPdv() {}
  };
  const helpersStart = PDV_SOURCE.indexOf('function criarDisponibilidadePixBloqueadaPdv(');
  const helpersEnd = PDV_SOURCE.indexOf('\nasync function obterPagamentoSequencialPdvAtivo', helpersStart);
  const openStart = PDV_SOURCE.indexOf('async function abrirTelaPagamentoSequencialPdv(');
  const openEnd = PDV_SOURCE.indexOf('\nfunction fecharModalPagamentoPdvSeAberto', openStart);
  assert.notEqual(helpersStart, -1);
  assert.notEqual(helpersEnd, -1);
  assert.notEqual(openStart, -1);
  assert.notEqual(openEnd, -1);
  vm.runInNewContext(`
    let pdvSessaoPagamentoSequencial = null;
    let pdvSeqPixDisponibilidadeCache = null;
    let pdvSeqPixConsultaId = 0;
    ${PDV_SOURCE.slice(helpersStart, helpersEnd)}
    ${PDV_SOURCE.slice(openStart, openEnd)}
  `, context);
  controle.abrir = vm.runInNewContext('abrirTelaPagamentoSequencialPdv()', context);
  return controle;
}

test('SEQ-02 hotfix — a UI abre enquanto a configuração PIX continua pendente', async () => {
  let resolverTef;
  const consulta = new Promise((resolve) => {
    resolverTef = resolve;
  });
  const runner = criarContextoPix(consulta);
  await runner.abrir;
  const eventos = runner.logs.map((entry) => entry[0]);
  const ordem = [
    'SEQ_UI_OPEN_START',
    'SEQ_UI_SESSION_READY',
    'SEQ_UI_HTML_RENDERED',
    'SEQ_UI_MODAL_SHOWN',
    'SEQ_UI_PIX_CONFIG_PENDING'
  ].map((evento) => eventos.indexOf(evento));
  assert.ok(ordem.every((indice) => indice >= 0));
  assert.deepEqual(ordem, [...ordem].sort((a, b) => a - b));
  assert.equal(runner.modalAberto, true);
  assert.match(runner.html, /data-seq-forma="dinheiro"/);
  assert.match(runner.html, /data-seq-forma="cartao_debito"/);
  assert.match(runner.html, /data-seq-forma="cartao_credito"/);
  assert.match(runner.html, /data-seq-bloqueado="1"/);
  assert.match(runner.html, /Verificando a configuração TEF/);

  resolverTef(true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.doesNotMatch(runner.cartaoPix.outerHTML, /data-seq-bloqueado="1"/);
  assert.ok(runner.logs.some((entry) => entry[0] === 'SEQ_UI_PIX_CONFIG_RESOLVED'
    && entry[1].ok === true));
});

test('SEQ-02 hotfix — falha TEF mantém a tela aberta e substitui somente o PIX por bloqueado', async () => {
  const controle = criarContextoPix(Promise.reject(new Error('TEF indisponível')));
  await controle.abrir;
  assert.equal(controle.modalAberto, true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(controle.erros.some((entry) => entry[0] === 'SEQ_UI_PIX_CONFIG_ERROR'));
  assert.match(controle.cartaoPix.outerHTML, /data-seq-bloqueado="1"/);
  assert.match(controle.cartaoPix.outerHTML, /Não foi possível confirmar a configuração TEF/);
  assert.match(controle.html, /data-seq-forma="dinheiro"/);
  assert.match(controle.html, /data-seq-forma="cartao_debito"/);
  assert.match(controle.html, /data-seq-forma="cartao_credito"/);
  assert.ok(controle.logs.some((entry) => entry[0] === 'SEQ_UI_PIX_CONFIG_RESOLVED'
    && entry[1].ok === false));
});

test('SEQ-02 hotfix — módulo essencial ausente informa o operador sem abrir legado', async () => {
  const controle = criarContextoPix(Promise.resolve(true), { semOrq: true });
  await controle.abrir;
  assert.equal(controle.modalAberto, false);
  assert.equal(controle.html, '');
  assert.match(controle.notificacoes[0], /PdvPagamentoSequencialEletronico/);
  assert.ok(controle.erros.some((entry) => entry[0] === 'SEQ_UI_OPEN_ERROR'));
});
