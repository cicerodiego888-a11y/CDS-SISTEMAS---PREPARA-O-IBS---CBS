'use strict';

/**
 * TEF-72 — testa a rota com o driver SQLite do projeto e ledger isolado.
 * Execute no runtime Electron: ELECTRON_RUN_AS_NODE=1 electron tests/tef/tef-72-runtime-route.test.js
 */

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRequire } = require('node:module');
const vm = require('node:vm');
const express = require('express');
const request = require('supertest');
const sqlite3 = require('sqlite3').verbose();
const uiSource = fs.readFileSync(
  path.join(__dirname, '../../frontend/shared/js/vendasHistoricoUi.js'),
  'utf8'
);
const tef28 = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
const { FRASE_RECONCILIACAO } = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef65Reconciliacao');

const routePath = path.join(__dirname, '../../backend/rotas/tef.js');
const routeSource = fs.readFileSync(routePath, 'utf8');
const requireFromRoute = createRequire(routePath);
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tef72-route-'));
const ledgerPath = path.join(tempDir, 'tef28-ledger.json');
const db = new sqlite3.Database(':memory:');

function dbExec(sql) {
  return new Promise((resolve, reject) => {
    db.exec(sql, (error) => (error ? reject(error) : resolve()));
  });
}

function prepararBancoSimulado() {
  return dbExec(`
    CREATE TABLE tef_transacoes (
      id INTEGER, venda_id INTEGER, tipo TEXT, valor REAL, status TEXT, provedor TEXT,
      nsu TEXT, autorizacao TEXT, comprovante_cliente TEXT, comprovante_estabelecimento TEXT
    );
    CREATE TABLE vendas (
      id INTEGER, status TEXT, status_pagamento TEXT, cancelada INTEGER,
      tef_transacao_id INTEGER, total REAL, valor_fiscal REAL
    );
    CREATE TABLE venda_pagamentos (
      id INTEGER, venda_id INTEGER, forma_pagamento TEXT, valor REAL,
      tef_transacao_id INTEGER, tef_nsu TEXT, tef_autorizacao TEXT,
      tef_comprovante_cliente TEXT, tef_comprovante_estabelecimento TEXT
    );
    CREATE TABLE venda_recebimentos (
      id INTEGER, venda_id INTEGER, forma_pagamento TEXT, valor REAL,
      tef_transacao_id INTEGER, nsu TEXT, autorizacao TEXT, status TEXT
    );
    CREATE TABLE tef_logs (id INTEGER, transacao_id INTEGER, tipo TEXT);

    INSERT INTO tef_transacoes VALUES
      (18, 102, 'cartao_credito', 1, 'aprovado', 'destaxa', '2928', '211139',
       'comprovante-cliente-mock', 'comprovante-estabelecimento-mock');
    INSERT INTO vendas VALUES
      (102, 'concluida', 'quitada', 0, 18, 1, 1);
    INSERT INTO venda_pagamentos VALUES
      (1, 102, 'cartao_credito', 1, 18, '2928', '211139',
       'comprovante-cliente-mock', 'comprovante-estabelecimento-mock');
    INSERT INTO venda_recebimentos VALUES
      (1, 102, 'cartao_credito', 1, 18, '2928', '211139', 'aprovado');
    INSERT INTO tef_logs VALUES
      (1, 18, 'INICIO'), (2, 18, 'CICLO_CRT'), (3, 18, 'CICLO_CRT_CONTINUE');
  `);
}

function criarRouterComDbOficial(dbOficial) {
  const mocks = new Map([
    ['express', express],
    ['./tefConfiguracao', express.Router()],
    ['./tefConciliacao', express.Router()],
    ['../database', dbOficial],
    ['../services/tef', {}],
    ['../services/tef/sdkDetector', {}],
    ['../services/tef/tefConciliacaoService', {}],
    ['../services/tef/tefDiagnosticoService', {}],
    ['../services/tef/tefEvents', {}],
    ['../services/tef/tefContrato', {}],
    ['../middleware/auth', { verificarToken: (_req, _res, next) => next() }],
    ['../middleware/exigirPermissaoOuSenhaAdmin', {
      exigirPermissaoOuSenhaAdmin: () => (req, _res, next) => {
        req.user = { id: 7, username: 'tef72-test' };
        next();
      }
    }],
    ['../services/tef/tefConfigService', {}],
    ['../services/tef/tefFluxoPagamento', {}],
    ['../services/configuracaoService', {}],
    ['../services/auditoria', { gravarAuditoria: async () => {} }],
    ['../services/fechamento-fiscal/NfceSituacaoFiscalService', {
      classificarSituacaoFiscalDaVenda: () => null
    }]
  ]);
  const modulo = { exports: {} };

  vm.runInNewContext(routeSource, {
    module: modulo,
    exports: modulo.exports,
    process,
    console,
    require: (id) => (mocks.has(id) ? mocks.get(id) : requireFromRoute(id))
  }, { filename: routePath });

  return modulo.exports;
}

function executarPedido(app, vendaId = 102, transacaoId = 18) {
  return request(app)
    .post('/api/tef/homologacao-tef28/reconciliar-credito-tef65')
    .send({
      venda_id: vendaId,
      transacao_id: transacaoId,
      confirmacao_explicita_operador: true,
      confirmacao_reconciliacao: FRASE_RECONCILIACAO
    });
}

function prepararLedgerTemporario() {
  tef28.configurarCaminhoLedgerParaTeste(ledgerPath);
  const ativacao = tef28.ativarSessaoTef28({
    confirmacao_operador: true,
    frase_confirmacao: tef28.FRASE_CONFIRMACAO_ATIVACAO,
    usuarioNome: 'tef72-test'
  });
  assert.equal(ativacao.ok, true, ativacao.mensagem || ativacao.codigo);

  const raw = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
  const slot = raw.sessao.slots['TEF27-CREDITO'];
  slot.vendaId = 102;
  slot.estado = tef28.ESTADOS_SLOT.PAGAMENTO_EM_CURSO;
  slot.fases.PAGAMENTO.status = tef28.ESTADOS_PERMIT.CONSUMED;
  slot.fases.PAGAMENTO.resultado = null;
  fs.writeFileSync(ledgerPath, JSON.stringify(raw, null, 2), 'utf8');
}

function verificarAberturaModalSemPost() {
  let fetchCalls = 0;
  let clickHandler = null;
  const modalId = 'modalReconciliacaoTef65Historico';
  const button = {
    disabled: false,
    addEventListener: (_event, handler) => {
      clickHandler = handler;
    }
  };
  const elements = {
    [modalId]: { remove() {} },
    btnConfirmarReconciliacaoTef65Historico: button,
    msgReconciliacaoTef65Historico: { textContent: '', innerHTML: '' },
    txtFraseReconciliacaoTef65Historico: { value: '' },
    chkConfirmarReconciliacaoTef65Historico: { checked: false }
  };
  const host = {
    insertAdjacentHTML: () => {
      elements[modalId] = { remove() {} };
    }
  };
  const bootstrap = {
    Modal: { getOrCreateInstance: () => ({ show() {} }) }
  };
  const context = vm.createContext({
    window: { bootstrap },
    bootstrap,
    console,
    document: {
      body: host,
      getElementById: (id) => (
        id === 'modal-container' ? host
          : id === 'pdv-modal-container' ? null
            : elements[id] || null
      )
    },
    fetch: () => {
      fetchCalls += 1;
      return Promise.resolve();
    }
  });
  vm.runInContext(uiSource, context, { filename: 'frontend/shared/js/vendasHistoricoUi.js' });
  context.abrirReconciliacaoTef65Historico();
  assert.equal(fetchCalls, 0, 'abrir modal não envia a reconciliação');
  assert.equal(typeof clickHandler, 'function', 'envio fica associado somente ao botão de confirmação');
}

async function main() {
  console.log('\n=== TEF-72 — runtime da rota TEF-65 ===\n');
  console.log(`Node ${process.versions.node}; Electron ${process.versions.electron || 'fora do Electron'}`);

  if (process.env.TEF72_EXIGIR_ELECTRON === '1') {
    assert.ok(process.versions.electron, 'este teste deve rodar no runtime Electron do aplicativo');
  }
  assert.doesNotMatch(
    routeSource.slice(
      routeSource.indexOf("router.post('/homologacao-tef28/reconciliar-credito-tef65'"),
      routeSource.indexOf('/**\n * TEF-57', routeSource.indexOf("router.post('/homologacao-tef28/reconciliar-credito-tef65'"))
    ),
    /node:sqlite/
  );
  assert.throws(() => require('node:sqlite'), /No such built-in module: node:sqlite/);

  process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';
  await prepararBancoSimulado();
  prepararLedgerTemporario();
  verificarAberturaModalSemPost();

  const router = criarRouterComDbOficial(db);
  const routeLayer = router.stack.find((layer) => (
    layer.route && layer.route.path === '/homologacao-tef28/reconciliar-credito-tef65'
  ));
  assert.ok(routeLayer, 'rota TEF-65 registrada');
  assert.equal(routeLayer.route.stack.length, 2, 'middleware de autorização segue anexado à rota');

  const app = express();
  app.use(express.json());
  app.use('/api/tef', router);

  const statementsDeTransacao = [];
  const executarSqlOriginal = db.run;
  db.run = function (sql, params, callback) {
    const comando = String(sql).trim().toUpperCase();
    if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(comando)) {
      statementsDeTransacao.push(comando);
    }
    return executarSqlOriginal.call(db, sql, params, callback);
  };

  const primeira = await executarPedido(app);
  assert.equal(primeira.status, 200, JSON.stringify(primeira.body));
  assert.equal(primeira.body.sucesso, true);
  assert.equal(primeira.body.transactionAttempted, false);
  assert.deepEqual(statementsDeTransacao, ['BEGIN', 'COMMIT']);

  const ledgerDepois = fs.readFileSync(ledgerPath, 'utf8');
  const repetida = await executarPedido(app);
  assert.equal(repetida.status, 200, JSON.stringify(repetida.body));
  assert.equal(repetida.body.idempotente, true);

  const vendaDivergente = await executarPedido(app, 103, 18);
  assert.equal(vendaDivergente.status, 400);
  assert.equal(vendaDivergente.body.codigo, 'TEF65_OPERACAO_NAO_AUTORIZADA');
  const tefDivergente = await executarPedido(app, 102, 19);
  assert.equal(tefDivergente.status, 400);
  assert.equal(tefDivergente.body.codigo, 'TEF65_OPERACAO_NAO_AUTORIZADA');
  assert.equal(fs.readFileSync(ledgerPath, 'utf8'), ledgerDepois);

  console.log('  OK  rota executa no driver sqlite3 sem node:sqlite');
  console.log('  OK  ledger temporário reconcilia e repetição é idempotente');
  console.log('  OK  venda/TEF divergente são recusadas sem mutar o ledger');
}

main()
  .catch((error) => {
    console.error(error && error.stack ? error.stack : error);
    process.exitCode = 1;
  })
  .finally(() => {
    tef28.limparCaminhoLedgerDeTeste();
    for (const file of [ledgerPath, `${ledgerPath}.lock`]) {
      if (fs.existsSync(file)) fs.unlinkSync(file);
    }
    if (fs.existsSync(tempDir)) fs.rmdirSync(tempDir);
    db.close();
  });
