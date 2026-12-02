'use strict';

/**
 * TEF-14 UX — modal não permanece "processando" no bloqueio pré-CRT.
 * Sem CRT/TX real, sem NativeHost, gate OFF. DOM mínimo (sem jsdom).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..', '..');
const {
  criarSessao,
  aplicarEvento,
  MENSAGENS
} = require(path.join(ROOT, 'frontend/pdv/js/pdvTefProgressoVisual.js'));
const {
  inspecionarGateFinanceiro,
  transacaoRealHabilitada
} = require(path.join(ROOT, 'backend/services/tef/destaxa/destaxaConstantes'));
const Tent = require(path.join(ROOT, 'frontend/shared/js/tefTentativaEstado.js'));

function criarDomMinimo() {
  class ClassList {
    constructor(el) {
      this.el = el;
      this._set = new Set(String(el.className || '').split(/\s+/).filter(Boolean));
    }

    _sync() {
      this.el.className = [...this._set].join(' ');
    }

    add(...names) {
      names.forEach((n) => this._set.add(n));
      this._sync();
    }

    remove(...names) {
      names.forEach((n) => this._set.delete(n));
      this._sync();
    }

    contains(name) {
      return this._set.has(name);
    }
  }

  class Element {
    constructor(tag) {
      this.tagName = String(tag || 'div').toUpperCase();
      this.id = '';
      this.className = '';
      this.style = {};
      this.attributes = {};
      this.children = [];
      this.parentNode = null;
      this._innerHTML = '';
      this._textContent = '';
      this._listeners = {};
      this.classList = new ClassList(this);
      this.tabIndex = 0;
    }

    setAttribute(k, v) {
      this.attributes[k] = String(v);
    }

    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      return child;
    }

    addEventListener(tipo, fn) {
      if (!this._listeners[tipo]) this._listeners[tipo] = [];
      this._listeners[tipo].push(fn);
    }

    querySelector(sel) {
      return this.querySelectorAll(sel)[0] || null;
    }

    querySelectorAll(sel) {
      const out = [];
      const walk = (node) => {
        if (matchSel(node, sel)) out.push(node);
        for (const c of node.children || []) walk(c);
        for (const c of node._parsedChildren || []) walk(c);
      };
      walk(this);
      return out;
    }

    get innerHTML() {
      return this._innerHTML;
    }

    set innerHTML(html) {
      this._innerHTML = String(html || '');
      // Flat parse (mesmo padrão UX-02): querySelector por class no DOM mínimo.
      this._parsedChildren = parseHtmlFragment(this._innerHTML);
      this.children = this._parsedChildren.slice();
    }

    get textContent() {
      return this._textContent;
    }

    set textContent(v) {
      this._textContent = String(v == null ? '' : v);
    }
  }

  function matchSel(node, sel) {
    const last = String(sel || '').trim().split(/\s+/).pop();
    if (!last) return false;
    if (last.startsWith('.')) {
      return String(node.className || '').split(/\s+/).includes(last.slice(1).split(/[:[]/)[0]);
    }
    if (last.includes('.')) {
      const [tag, cls] = last.split('.');
      return (!tag || node.tagName === tag.toUpperCase())
        && String(node.className || '').split(/\s+/).includes(cls);
    }
    return node.tagName === last.toUpperCase();
  }

  function parseHtmlFragment(html) {
    const nodes = [];
    const re = /<([a-z0-9]+)\b([^>]*)>/gi;
    let m;
    while ((m = re.exec(html))) {
      const el = new Element(m[1]);
      const attrs = m[2] || '';
      const classMatch = attrs.match(/class=["']([^"']+)["']/i);
      if (classMatch) {
        el.className = classMatch[1];
        el.classList = new ClassList(el);
      }
      const idMatch = attrs.match(/id=["']([^"']+)["']/i);
      if (idMatch) el.id = idMatch[1];
      nodes.push(el);
    }
    return nodes;
  }

  const body = new Element('body');
  const document = {
    body,
    createElement: (tag) => new Element(tag),
    getElementById(id) {
      const walk = (n) => {
        if (n.id === id) return n;
        for (const c of n.children || []) {
          const found = walk(c);
          if (found) return found;
        }
        for (const c of n._parsedChildren || []) {
          const found = walk(c);
          if (found) return found;
        }
        return null;
      };
      return walk(body);
    }
  };

  const store = {};
  const localStorage = {
    getItem: (k) => (store[k] != null ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); }
  };

  return { document, localStorage, Element };
}

function carregarModal() {
  const dom = criarDomMinimo();
  global.document = dom.document;
  global.localStorage = dom.localStorage;
  global.window = global;
  global.bootstrap = null;
  global.EventSource = undefined;
  global.API_URL = '';

  const visualPath = require.resolve('../../frontend/pdv/js/pdvTefProgressoVisual.js');
  const modalPath = require.resolve('../../frontend/pdv/js/pdvTefProcessamentoModal.js');
  delete require.cache[visualPath];
  delete require.cache[modalPath];

  // eslint-disable-next-line import/no-dynamic-require, global-require
  const Visual = require(visualPath);
  global.PdvTefProgressoVisual = Visual;
  // eslint-disable-next-line import/no-dynamic-require, global-require
  require(modalPath);

  assert.ok(global.PdvTefProcessamentoModal, 'modal não carregou');
  return { Modal: global.PdvTefProcessamentoModal, document: global.document };
}

function barraVisivel(el) {
  const wrap = el.querySelector('.tef-proc-barra');
  return Boolean(wrap && !wrap.classList.contains('d-none'));
}

function barraAnimada(el) {
  const barra = el.querySelector('.progress-bar');
  return Boolean(barra && barra.classList.contains('progress-bar-animated'));
}

test('gate permanece OFF', () => {
  assert.equal(inspecionarGateFinanceiro().habilitado, false);
  assert.equal(transacaoRealHabilitada(), false);
});

test('1) DESTAXA_AMBIENTE_TABELA_EMV_EXPIRADA → terminal sem processar', () => {
  const { Modal, document } = carregarModal();
  Modal.iniciar({ valor: 1, modalidade: 'debito', apiUrl: '', token: '' });
  assert.equal(Modal._streamAtivo(), false);

  const snap = Modal.notificar({
    tipo: 'AUTORIZACAO_NAO_INICIADA',
    codigo: 'DESTAXA_AMBIENTE_TABELA_EMV_EXPIRADA',
    fonte: 'local'
  });
  const el = document.getElementById('pdv-tef-processamento-modal');

  assert.equal(snap.autorizacaoNaoIniciada, true);
  assert.equal(snap.indeterminado, false);
  assert.equal(snap.verificando, false);
  assert.equal(snap.resultadoFinanceiro, null);
  assert.equal(snap.mensagem, MENSAGENS.AUTORIZACAO_NAO_INICIADA);
  assert.equal(snap.encerrarStream, true);
  assert.notEqual(snap.mensagem, MENSAGENS.VERIFICANDO);
  assert.equal(barraVisivel(el), false);
  assert.equal(barraAnimada(el), false);
  assert.match(el.querySelector('.modal-title').textContent, /não iniciado/i);
  assert.equal(el.querySelector('.tef-proc-footer').classList.contains('d-none'), false);
});

test('2) autorizacaoIniciada:false (via AUTORIZACAO_NAO_INICIADA) encerra visual', () => {
  const { Modal, document } = carregarModal();
  Modal.iniciar({ valor: 1, modalidade: 'debito' });
  const snap = Modal.notificar({
    tipo: 'AUTORIZACAO_NAO_INICIADA',
    codigo: 'TEF_CONTEXTO_FISCAL_AUSENTE',
    fonte: 'local'
  });
  assert.equal(snap.autorizacaoNaoIniciada, true);
  assert.equal(snap.permitirNovaTentativa, true);
  assert.equal(barraVisivel(document.getElementById('pdv-tef-processamento-modal')), false);
});

test('3) transactionAttempted:false / DESTAXA_AMBIENTE no visual = pré-CRT', () => {
  const sessao = criarSessao({ valor: 1 });
  aplicarEvento(sessao, { tipo: 'ENVIANDO', fonte: 'local' });
  const snap = aplicarEvento(sessao, {
    tipo: 'BLOQUEIO_PRE_AUTORIZACAO',
    codigo: 'DESTAXA_AMBIENTE_CLOUD_TIMEOUT_RECENTE',
    fonte: 'local',
    transactionAttempted: false
  });
  assert.equal(snap.autorizacaoNaoIniciada, true);
  assert.equal(snap.verificando, false);
  assert.equal(snap.resultadoFinanceiro, null);
});

test('4) bloqueio pré-CRT sem SSE permanece terminal', () => {
  const { Modal, document } = carregarModal();
  Modal.iniciar({ valor: 1, modalidade: 'debito' });
  assert.equal(Modal._streamAtivo(), false);
  const snap = Modal.notificar({
    tipo: 'AUTORIZACAO_NAO_INICIADA',
    codigo: 'DESTAXA_AMBIENTE_TABELA_EMV_EXPIRADA',
    fonte: 'local'
  });
  assert.equal(snap.autorizacaoNaoIniciada, true);
  assert.equal(Modal._streamAtivo(), false);
  assert.equal(barraAnimada(document.getElementById('pdv-tef-processamento-modal')), false);
});

test('5) pdv.js trata HTTP pré-CRT sem toast duplicado e fecha modal', () => {
  const src = fs.readFileSync(path.join(ROOT, 'frontend/pdv/js/pdv.js'), 'utf8');
  assert.match(src, /DESTAXA_AMBIENTE_/);
  assert.match(src, /autorizacaoIniciada === false/);
  assert.match(src, /notificarAutorizacaoTefNaoIniciada/);
  assert.match(src, /Toast já exibido em processarPagamentoTEF/);
  assert.match(src, /ModalTef\.fechar\(true\)/);
});

test('6) modal não permanece em processamento após pré-CRT', () => {
  const { Modal, document } = carregarModal();
  Modal.iniciar({ valor: 1, modalidade: 'debito' });
  Modal.notificar({
    tipo: 'AUTORIZACAO_NAO_INICIADA',
    codigo: 'DESTAXA_AMBIENTE_TABELA_EMV_EXPIRADA',
    fonte: 'local'
  });
  const el = document.getElementById('pdv-tef-processamento-modal');
  assert.ok(!/Processando pagamento TEF$/i.test(el.querySelector('.modal-title').textContent.trim()));
  assert.equal(barraVisivel(el), false);
  assert.equal(Modal.snapshot().indeterminado, false);
});

test('7) venda/itens preservados no contrato visual (sem vínculo TEF)', () => {
  const sessao = criarSessao({ valor: 47.9, modalidade: 'debito' });
  aplicarEvento(sessao, { tipo: 'ENVIANDO', fonte: 'local' });
  const snap = aplicarEvento(sessao, {
    tipo: 'AUTORIZACAO_NAO_INICIADA',
    codigo: 'DESTAXA_AMBIENTE_TABELA_EMV_EXPIRADA',
    fonte: 'local'
  });
  assert.equal(snap.valor, 47.9);
  assert.equal(snap.vendaId, null);
  assert.equal(snap.tefVinculada, false);
  assert.equal(snap.concluido, false);
  assert.equal(snap.transacaoId, null);
});

test('8) zero tentativa financeira no snapshot pré-CRT', () => {
  const snap = aplicarEvento(criarSessao({ valor: 1 }), {
    tipo: 'AUTORIZACAO_NAO_INICIADA',
    codigo: 'DESTAXA_AMBIENTE_TABELA_EMV_EXPIRADA',
    fonte: 'local'
  });
  assert.equal(snap.transacaoId, null);
  assert.equal(snap.resultadoFinanceiro, null);
  assert.equal(snap.autorizacaoNaoIniciada, true);
});

test('9) bloqueio pré-CRT no adapter permanece antes de LOAD/INIT', () => {
  const adapter = fs.readFileSync(
    path.join(ROOT, 'backend/services/tef/adapters/DestaxaRealAdapter.js'),
    'utf8'
  );
  assert.match(adapter, /pre_crt_ambiente/);
  assert.match(adapter, /avaliarPreValidacaoAmbiente/);
  assert.match(adapter, /antes de LOAD\/INIT\/NativeHost/);
});

test('10) UNKNOWN continua bloqueando nova cobrança e não é pré-CRT', () => {
  const sessao = criarSessao({ valor: 1 });
  aplicarEvento(sessao, { tipo: 'ENVIANDO', fonte: 'local' });
  aplicarEvento(sessao, { tipo: 'VINCULO_IDENTIDADE', transacaoId: '99', fonte: 'local' });
  const snap = aplicarEvento(sessao, {
    tipo: 'TIMEOUT',
    financialState: 'UNKNOWN',
    inconclusivo: true,
    transacaoId: '99',
    fonte: 'local'
  });
  assert.equal(snap.autorizacaoNaoIniciada, false);
  assert.equal(snap.verificando, true);
  assert.equal(snap.resultadoFinanceiro, 'UNKNOWN');
  assert.equal(snap.mensagem, MENSAGENS.VERIFICANDO);
  assert.equal(snap.permitirNovaTentativa, false);

  const c = Tent.classificarTentativa({
    financialState: 'UNKNOWN',
    inconclusivo: true,
    codigo: '09'
  });
  assert.equal(c.estado, 'UNKNOWN');
  assert.equal(c.podeNovaCobranca, false);

  const { Modal, document } = carregarModal();
  Modal.iniciar({ valor: 1, modalidade: 'debito' });
  Modal.notificar({ tipo: 'VINCULO_IDENTIDADE', transacaoId: '99', fonte: 'local' });
  Modal.notificar({
    tipo: 'TIMEOUT',
    financialState: 'UNKNOWN',
    inconclusivo: true,
    transacaoId: '99',
    fonte: 'local'
  });
  assert.equal(Modal.snapshot().autorizacaoNaoIniciada, false);
  assert.match(
    document.getElementById('pdv-tef-processamento-modal').querySelector('.tef-proc-mensagem').textContent,
    /desconhecido|verifique/i
  );
});

test('11) bloqueio pré-autorização mostra o motivo e limpa etapas anteriores', () => {
  const sessao = criarSessao({ valor: 1, modalidade: 'debito' });
  aplicarEvento(sessao, { tipo: 'ENVIANDO', fonte: 'local' });
  aplicarEvento(sessao, { tipo: 'CONECTADO', fonte: 'sse' });

  const mensagem = 'Slot TEF27-DEBITO já vinculado à venda #107. Use essa venda ou reative a sessão.';
  const snap = aplicarEvento(sessao, {
    tipo: 'AUTORIZACAO_NAO_INICIADA',
    codigo: 'TEF28_VENDA_DIVERGENTE',
    mensagem,
    fonte: 'local'
  });

  assert.equal(snap.autorizacaoNaoIniciada, true);
  assert.equal(snap.mensagem, mensagem);
  assert.equal(snap.etapa, null);
  assert.ok(snap.etapas.every((etapa) =>
    !etapa.ativa && !etapa.concluida && !etapa.aguardando));

  const { Modal, document } = carregarModal();
  Modal.iniciar({ valor: 1, modalidade: 'debito' });
  Modal.notificar({ tipo: 'ENVIANDO', fonte: 'local' });
  Modal.notificar({ tipo: 'CONECTADO', fonte: 'sse' });
  Modal.notificar({
    tipo: 'AUTORIZACAO_NAO_INICIADA',
    codigo: 'TEF28_VENDA_DIVERGENTE',
    mensagem,
    fonte: 'local'
  });
  const modal = document.getElementById('pdv-tef-processamento-modal');
  assert.equal(modal.querySelector('.tef-proc-mensagem').textContent, mensagem);
  assert.doesNotMatch(modal.querySelector('.tef-proc-etapas').innerHTML, /text-success|text-primary/);

  const pdvSource = fs.readFileSync(path.join(ROOT, 'frontend/pdv/js/pdv.js'), 'utf8');
  assert.match(pdvSource, /mensagem:\s*prep28\.mensagem/);
});
