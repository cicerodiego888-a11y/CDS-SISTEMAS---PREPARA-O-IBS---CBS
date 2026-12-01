/**
 * TEF-UX-02 — E2E isolado com EventSource real + servidor SSE de teste.
 * Não usa NativeHost, DLL, PinPad, COM, CRT nem pagamento real.
 *
 * Executar:
 *   node --experimental-eventsource tests/tef/pdv-tef-ux02-e2e-eventsource.test.js
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
if (typeof EventSource === 'undefined') {
  console.error('EventSource indisponível. Execute com: node --experimental-eventsource ...');
  process.exit(1);
}

const ROOT = path.resolve(__dirname, '../..');
const EVIDENCIA_DIR = path.join(__dirname, 'evidencias');
const EVIDENCIA_HTML = path.join(EVIDENCIA_DIR, 'tef-ux02-modal-e2e.html');

function criarDomMinimo() {
  class ClassList {
    constructor(el) {
      this.el = el;
      this._set = new Set((el.className || '').split(/\s+/).filter(Boolean));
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
    getAttribute(k) {
      return this.attributes[k] != null ? this.attributes[k] : null;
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
        if (node._parsedChildren) {
          for (const c of node._parsedChildren) walk(c);
        }
      };
      walk(this);
      return out;
    }
    get innerHTML() {
      return this._innerHTML;
    }
    set innerHTML(html) {
      this._innerHTML = String(html || '');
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
    if (!node || !sel) return false;
    const parts = String(sel).trim().split(/\s+/);
    const last = parts[parts.length - 1];
    if (last.startsWith('.')) {
      const name = last.slice(1).split(/[:[]/)[0];
      return (node.className || '').split(/\s+/).includes(name);
    }
    if (last.includes('.')) {
      const [tag, cls] = last.split('.');
      const tagOk = !tag || node.tagName === tag.toUpperCase();
      const clsOk = (node.className || '').split(/\s+/).includes(cls);
      return tagOk && clsOk;
    }
    return node.tagName === last.toUpperCase();
  }

  function parseHtmlFragment(html) {
    // Extrai elementos por class= para querySelector do modal (DOM mínimo de teste).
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
    },
    createElement(tag) {
      return new Element(tag);
    }
  };

  const store = {};
  const localStorage = {
    getItem: (k) => (store[k] != null ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); }
  };

  return { document, localStorage, Element };
}

function criarServidorSse() {
  const clients = new Set();
  let conexoesAbertas = 0;
  let conexoesFechadas = 0;

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (!url.pathname.endsWith('/tef/eventos')) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    conexoesAbertas += 1;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'Access-Control-Allow-Origin': '*'
    });
    res.write(':ok\n\n');
    const client = { res, vivo: true };
    clients.add(client);
    req.on('close', () => {
      client.vivo = false;
      clients.delete(client);
      conexoesFechadas += 1;
    });
  });

  function emit(eventName, payload) {
    const data = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const c of clients) {
      if (c.vivo) c.res.write(data);
    }
  }

  function fecharTodos() {
    for (const c of [...clients]) {
      try { c.res.end(); } catch (_) {}
      clients.delete(c);
    }
  }

  return {
    server,
    emit,
    fecharTodos,
    clientesAtivos: () => clients.size,
    stats: () => ({ conexoesAbertas, conexoesFechadas, ativos: clients.size })
  };
}

function carregarScripts(globalObj) {
  globalObj.window = globalObj;
  globalObj.globalThis = globalObj;
  // eslint-disable-next-line global-require, import/no-dynamic-require
  const Visual = require(path.join(ROOT, 'frontend/pdv/js/pdvTefProgressoVisual.js'));
  globalObj.PdvTefProgressoVisual = Visual;
  // eslint-disable-next-line global-require, import/no-dynamic-require
  require(path.join(ROOT, 'frontend/pdv/js/pdvTefProcessamentoModal.js'));
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function salvarEvidencia(modalEl, snap, meta) {
  fs.mkdirSync(EVIDENCIA_DIR, { recursive: true });
  const etapasHtml = (snap.etapas || []).map((e) => {
    const marca = e.concluida ? '●' : (e.ativa ? '◌' : '○');
    return `<li>${marca} ${e.nome}</li>`;
  }).join('\n');
  const html = `<!DOCTYPE html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8"/>
  <title>TEF-UX-02 Evidência E2E</title>
  <style>
    body { font-family: Segoe UI, sans-serif; background: #1a1d23; color: #f5f5f5; padding: 24px; }
    .card { max-width: 480px; background: #fff; color: #222; border-radius: 8px; padding: 20px; box-shadow: 0 8px 24px rgba(0,0,0,.35); }
    h1 { font-size: 1.1rem; margin: 0 0 12px; background: #212529; color: #fff; padding: 12px 16px; margin: -20px -20px 16px; border-radius: 8px 8px 0 0; }
    .msg { font-weight: 600; margin: 12px 0; }
    .bar { height: 8px; background: linear-gradient(90deg,#0d6efd,#6610f2); border-radius: 4px; animation: pulse 1.2s infinite; }
    @keyframes pulse { 0%,100%{opacity:.55} 50%{opacity:1} }
    .meta { margin-top: 24px; font-size: 12px; color: #bbb; }
    code { color: #9cdcfe; }
  </style>
</head>
<body>
  <div class="card">
    <h1>Processando pagamento TEF</h1>
    <div><strong>Valor</strong><div>${snap.valor != null ? snap.valor : ''}</div></div>
    <div><strong>Modalidade</strong><div>${snap.modalidade || ''}</div></div>
    <div><strong>Terminal</strong><div>${snap.terminal || ''}</div></div>
    <div class="msg">${snap.mensagem || ''}</div>
    <div class="bar"></div>
    <ol>${etapasHtml}</ol>
  </div>
  <div class="meta">
    <div>transacaoId: <code>${snap.transacaoId || ''}</code></div>
    <div>etapa: <code>${snap.etapa || ''}</code></div>
    <div>concluido: <code>${snap.concluido}</code></div>
    <div>EventSource: <code>real (Node experimental)</code></div>
    <div>gate financeiro: <code>OFF — nenhuma TX real</code></div>
    <div>gerado em: <code>${meta.geradoEm}</code></div>
  </div>
</body>
</html>`;
  fs.writeFileSync(EVIDENCIA_HTML, html, 'utf8');
  return EVIDENCIA_HTML;
}

async function main() {
  let passou = 0;
  let falhou = 0;
  const log = (nome, ok, detalhe) => {
    if (ok) {
      passou += 1;
      console.log(`  OK  ${nome}`);
    } else {
      falhou += 1;
      console.error(`  FALHOU  ${nome}${detalhe ? ` — ${detalhe}` : ''}`);
    }
  };

  const dom = criarDomMinimo();
  global.document = dom.document;
  global.localStorage = dom.localStorage;
  global.window = global;
  global.bootstrap = null;
  global.API_URL = '';

  // Limpa cache dos módulos para carregar no global mockado
  const visualPath = require.resolve('../../frontend/pdv/js/pdvTefProgressoVisual.js');
  const modalPath = require.resolve('../../frontend/pdv/js/pdvTefProcessamentoModal.js');
  delete require.cache[visualPath];
  delete require.cache[modalPath];
  carregarScripts(global);

  const Modal = global.PdvTefProcessamentoModal;
  assert.ok(Modal, 'modal não carregou');

  const sse = criarServidorSse();
  await new Promise((resolve, reject) => {
    sse.server.listen(0, '127.0.0.1', (err) => (err ? reject(err) : resolve()));
  });
  const { port } = sse.server.address();
  const apiUrl = `http://127.0.0.1:${port}/api`;
  const TX = 'sim-ux02-1';

  console.log(`\nSSE de teste em ${apiUrl}/tef/eventos`);
  console.log(`EventSource = ${typeof EventSource}`);

  // --- Ciclo completo ---
  Modal.iniciar({
    valor: 12.34,
    modalidade: 'debito',
    terminal: 'Terminal E2E Simulado',
    apiUrl,
    token: 'teste-isolado'
  });

  await sleep(120);
  log('modal aberto + stream SSE', Modal._streamAtivo() === true && sse.clientesAtivos() === 1);

  // Infra sem identidade não avança financeiro
  sse.emit('conectado', { estado: 'CONECTADO' });
  await sleep(80);
  let snap = Modal.snapshot();
  log(
    'CONECTADO sem id não altera identidade',
    snap.transacaoId == null
      && (snap.etapa === 'ENVIANDO' || snap.etapa === 'AGUARDANDO_COMUNICACAO')
  );

  // Evento financeiro sem identidade — ignorado
  const ignoradosAntes = snap.eventosIgnorados;
  sse.emit('estado', { estado: 'APROVADO', financialState: 'CONFIRMED_SUCCESS' });
  await sleep(80);
  snap = Modal.snapshot();
  log('SSE sem identidade ignorado (financeiro)', snap.resultadoFinanceiro == null && snap.eventosIgnorados > ignoradosAntes);

  // Vínculo local + eventos corretos
  Modal.notificar({ tipo: 'VINCULO_IDENTIDADE', transacaoId: TX, fonte: 'local' });
  snap = Modal.snapshot();
  log('vínculo de identidade', snap.transacaoId === TX);

  sse.emit('estado', { estado: 'PROCESSANDO', transacaoId: TX });
  await sleep(80);
  snap = Modal.snapshot();
  log('PROCESSANDO correlacionado', snap.etapa === 'PROCESSANDO');

  // Evento de outra transação
  const etapaAntes = snap.etapa;
  sse.emit('estado', { estado: 'APROVADO', financialState: 'CONFIRMED_SUCCESS', transacaoId: 'outra' });
  await sleep(80);
  snap = Modal.snapshot();
  log('outra identidade ignorada', snap.etapa === etapaAntes && snap.resultadoFinanceiro == null);

  // Resultado correto
  sse.emit('estado', {
    estado: 'APROVADO',
    financialState: 'CONFIRMED_SUCCESS',
    transacaoId: TX
  });
  await sleep(80);
  snap = Modal.snapshot();
  log('resultado aprovado (simulado)', snap.resultadoFinanceiro === 'CONFIRMED_SUCCESS');
  // Aprovado ainda não é terminal comercial: stream permanece até conclusão/verificação/negação.
  log('stream permanece após aprovado (aguarda venda)', Modal._streamAtivo() === true);

  // Persistência simulada
  Modal.notificar({ tipo: 'PERSISTINDO_VENDA', fonte: 'local' });
  Modal.notificar({ tipo: 'TEF_VINCULADO', vendaId: 9001, tefVinculada: true, fonte: 'local' });
  snap = Modal.notificar({
    tipo: 'VENDA_CONCLUIDA',
    vendaId: 9001,
    tefVinculada: true,
    fonte: 'local'
  });
  log('conclusão visual após persistência+vínculo', snap.concluido === true);
  log('stream encerra em estado terminal (concluído)', Modal._streamAtivo() === false && snap.encerrarStream === true);

  const evidencia = salvarEvidencia(null, snap, { geradoEm: new Date().toISOString() });
  log('evidência HTML gerada', fs.existsSync(evidencia));
  console.log(`  → ${evidencia}`);

  // Limpeza listeners / referências
  Modal.encerrar();
  log('encerrar limpa sessão', Modal.snapshot() == null && Modal._streamAtivo() === false);

  // --- Timeout / UNKNOWN ---
  Modal.iniciar({
    valor: 1,
    modalidade: 'credito',
    terminal: 'E2E Timeout',
    apiUrl,
    token: 'teste-isolado'
  });
  await sleep(100);
  Modal.notificar({ tipo: 'VINCULO_IDENTIDADE', transacaoId: 'sim-timeout', fonte: 'local' });
  sse.emit('erro', {
    estado: 'ERRO_COMUNICACAO',
    codigo: 'TIMEOUT',
    financialState: 'UNKNOWN',
    transacaoId: 'sim-timeout'
  });
  await sleep(80);
  snap = Modal.snapshot();
  log('timeout permanece em verificação', snap.verificando === true && snap.resultadoFinanceiro === 'UNKNOWN');
  log('timeout encerra stream', Modal._streamAtivo() === false);
  Modal.encerrar();

  // --- Reconexão: identidade e etapa preservadas ---
  Modal.iniciar({
    valor: 5,
    modalidade: 'debito',
    terminal: 'E2E Reconnect',
    apiUrl,
    token: 'teste-isolado'
  });
  await sleep(100);
  Modal.notificar({ tipo: 'VINCULO_IDENTIDADE', transacaoId: 'sim-reconn', fonte: 'local' });
  Modal.notificar({ tipo: 'PROCESSANDO', transacaoId: 'sim-reconn', fonte: 'sse' });
  const geracaoAntes = Modal._streamGeracao();
  // Força fechar stream e reabrir (simula reconexão do modal)
  Modal._fecharStream();
  // Reabre stream sem reiniciar sessão: usa API interna via iniciar não — preserva via notificar CONECTADO
  // Reconexão no código atual só ocorre em iniciar(); aqui validamos que CONECTADO pós-etapa não regrede.
  snap = Modal.notificar({ tipo: 'CONECTADO', fonte: 'sse' });
  log('reconexão não regressa etapa', snap.etapa === 'PROCESSANDO' && snap.transacaoId === 'sim-reconn');
  log('fecharStream incrementa geração', Modal._streamGeracao() > geracaoAntes);

  // Reabrir stream real e confirmar uma conexão ativa
  // (usar iniciar novamente limparia — em vez disso exercitar EventSource direto)
  const es = new EventSource(`${apiUrl}/tef/eventos?access_token=reconn`);
  await sleep(100);
  log('EventSource real reconecta ao servidor', sse.clientesAtivos() >= 1);
  const idAntes = snap.transacaoId;
  sse.emit('estado', { estado: 'INSIRA_CARTAO', transacaoId: 'sim-reconn' });
  await sleep(80);
  // Modal stream está fechado; evento SSE não chega ao modal — identidade permanece
  snap = Modal.snapshot();
  log('sem stream ativo identidade permanece', snap.transacaoId === idAntes && snap.etapa === 'PROCESSANDO');
  es.close();
  await sleep(50);

  // Eventos sem identidade após vínculo (stream novo via iniciar parcial)
  Modal.encerrar();
  Modal.iniciar({
    valor: 3,
    modalidade: 'debito',
    terminal: 'E2E NoId',
    apiUrl,
    token: 't'
  });
  await sleep(100);
  Modal.notificar({ tipo: 'VINCULO_IDENTIDADE', transacaoId: 'sim-noid', fonte: 'local' });
  const ign0 = Modal.snapshot().eventosIgnorados;
  sse.emit('estado', { estado: 'PROCESSANDO' });
  await sleep(80);
  snap = Modal.snapshot();
  log('SSE sem id após vínculo ignorado', snap.etapa !== 'PROCESSANDO' && snap.eventosIgnorados > ign0);

  Modal.encerrar();
  sse.fecharTodos();
  await new Promise((resolve) => sse.server.close(resolve));

  const stats = sse.stats();
  log('ciclo de vida SSE registrou aberturas', stats.conexoesAbertas >= 1);
  console.log(`\nSSE stats: abertas=${stats.conexoesAbertas} fechadas=${stats.conexoesFechadas}`);
  console.log(`\n${passou} ok, ${falhou} falha(s)`);
  console.log('Gate financeiro: OFF — nenhuma TX_START/CONTINUE/FINALIZE/CRT/PIX real.');

  if (falhou > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
