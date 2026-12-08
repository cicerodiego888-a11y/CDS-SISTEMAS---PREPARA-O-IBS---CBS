'use strict';

/**
 * DESTAXA-TESTES-04 — Reconciliação administrativa INEXISTENT exclusiva id=20.
 * node --test tests/tef/tef-destaxa-testes-04-reconciliacao-tef20.test.js
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');

const {
  OPERACAO_AUTORIZADA_TEF20,
  FRASE_RECONCILIACAO,
  STATUS_ADMINISTRATIVO,
  FINANCIAL_STATE_ALVO,
  TIPO_LOG,
  validarPedidoReconciliacaoTef20,
  reconciliarAdministrativamenteTef20Inexistente,
  persistirTef20SqliteSync
} = require('../../backend/services/tef/tefReconciliacaoAdministrativaTef20');

const { OPERACAO_AUTORIZADA_51_27 } = require('../../backend/services/tef/tefReconciliacaoAdministrativaInexistente');

function linhaBase(overrides = {}) {
  return {
    id: 20,
    venda_id: null,
    status: 'pendente',
    provedor: 'DESTAXA',
    tipo: 'pix_tef',
    valor: 1,
    nsu: null,
    autorizacao: null,
    idempotency_key: 'smoke1',
    codigo_transacao: 'smoke1',
    comprovante_cliente: '',
    comprovante_estabelecimento: '',
    criado_em: '2026-12-05 19:59:21',
    atualizado_em: '2026-12-05 19:59:21',
    ...overrides
  };
}

function pedidoBase(overrides = {}) {
  return {
    transacaoId: 20,
    operador: 'Product Owner — CDS',
    observacao:
      'Encerrar TEF 20 smoke1 como INEXISTENT conforme DESTAXA-TESTES-03; sem NSU/auth/vias.',
    confirmacaoExplicitaPo: true,
    confirmacao_reconciliacao: FRASE_RECONCILIACAO,
    referenciaRelatorioTestes03:
      'docs/homologacao/tef/DESTAXA-TESTES-03/RELATORIO-RECONCILIACAO-TEF20.md',
    ...overrides
  };
}

function criarDbMemoria() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE tef_transacoes (
      id INTEGER PRIMARY KEY,
      venda_id INTEGER,
      tipo TEXT NOT NULL,
      valor DECIMAL(10,2) NOT NULL,
      status TEXT DEFAULT 'pendente',
      provedor TEXT,
      nsu TEXT,
      autorizacao TEXT,
      codigo_transacao TEXT,
      mensagem_resposta TEXT,
      codigo_resposta TEXT,
      idempotency_key TEXT,
      comprovante_cliente TEXT,
      comprovante_estabelecimento TEXT,
      payload_retorno TEXT,
      criado_em TEXT,
      atualizado_em TEXT
    );
    CREATE TABLE tef_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      transacao_id INTEGER,
      tipo TEXT,
      mensagem TEXT,
      payload TEXT,
      hash_integridade TEXT,
      criado_em TEXT
    );
    CREATE TABLE vendas (
      id INTEGER PRIMARY KEY,
      status TEXT,
      total REAL
    );
    INSERT INTO vendas (id, status, total) VALUES (999, 'aberta', 1);
    INSERT INTO tef_transacoes (
      id, venda_id, tipo, valor, status, provedor, nsu, autorizacao,
      codigo_transacao, idempotency_key, comprovante_cliente, comprovante_estabelecimento,
      payload_retorno, criado_em, atualizado_em
    ) VALUES (
      20, NULL, 'pix_tef', 1, 'pendente', 'DESTAXA', NULL, NULL,
      'smoke1', 'smoke1', '', '', 'cipher:smoke',
      '2026-12-05 19:59:21', '2026-12-05 19:59:21'
    );
    INSERT INTO tef_transacoes (
      id, venda_id, tipo, valor, status, provedor, nsu, autorizacao,
      codigo_transacao, idempotency_key, criado_em, atualizado_em
    ) VALUES (
      19, 105, 'pix_tef', 1, 'erro', 'DESTAXA', NULL, NULL,
      'other', 'other', '2026-12-02 13:39:28', '2026-12-02 13:39:29'
    );
  `);
  return db;
}

test('TESTES-04: allowlist rejeita id diferente de 20 (não reutiliza 51.27)', () => {
  assert.notEqual(OPERACAO_AUTORIZADA_TEF20.id, OPERACAO_AUTORIZADA_51_27.id);
  assert.throws(
    () => validarPedidoReconciliacaoTef20(pedidoBase({ transacaoId: 1 }), linhaBase({ id: 1 })),
    (err) => err && err.code === 'TEF20_RECONC_ID_NAO_AUTORIZADO'
  );
});

test('TESTES-04: exige frase PO e referência TESTES-03', () => {
  assert.throws(
    () => validarPedidoReconciliacaoTef20(pedidoBase({ confirmacao_reconciliacao: 'errada' }), linhaBase()),
    (err) => err && err.code === 'TEF20_RECONC_FRASE_INVALIDA'
  );
  assert.throws(
    () => validarPedidoReconciliacaoTef20(pedidoBase({ referenciaRelatorioTestes03: 'outro.md' }), linhaBase()),
    (err) => err && err.code === 'TEF20_RECONC_REF_TESTES03_AUSENTE'
  );
});

test('TESTES-04: rejeita NSU/autorização/venda/comprovante', () => {
  assert.throws(
    () => reconciliarAdministrativamenteTef20Inexistente({
      linha: linhaBase({ nsu: '123' }),
      pedido: pedidoBase(),
      persistir: () => ({})
    }),
    (err) => err && err.code === 'TEF20_RECONC_NSU_PRESENTE'
  );
  assert.throws(
    () => reconciliarAdministrativamenteTef20Inexistente({
      linha: linhaBase({ comprovante_cliente: 'via' }),
      pedido: pedidoBase(),
      persistir: () => ({})
    }),
    (err) => err && err.code === 'TEF20_RECONC_COMPROVANTE_PRESENTE'
  );
});

test('TESTES-04: transição atômica pendente → nao_realizada + log; não toca id=19/venda', () => {
  const db = criarDbMemoria();
  const linha = db.prepare('SELECT * FROM tef_transacoes WHERE id = 20').get();
  const resultado = reconciliarAdministrativamenteTef20Inexistente({
    linha,
    pedido: pedidoBase(),
    persistir: (ctx) => persistirTef20SqliteSync(db, ctx)
  });

  assert.equal(resultado.ok, true);
  assert.equal(resultado.alterado, true);
  assert.equal(resultado.statusPosterior, STATUS_ADMINISTRATIVO);
  assert.equal(resultado.financialState, FINANCIAL_STATE_ALVO);
  assert.equal(resultado.dll_chamada, false);

  const depois = db.prepare('SELECT * FROM tef_transacoes WHERE id = 20').get();
  assert.equal(depois.status, 'nao_realizada');
  assert.equal(depois.nsu, null);
  assert.equal(depois.autorizacao, null);
  assert.equal(depois.venda_id, null);
  assert.equal(depois.payload_retorno, 'cipher:smoke');

  const outros = db.prepare('SELECT status FROM tef_transacoes WHERE id = 19').get();
  assert.equal(outros.status, 'erro');

  const venda = db.prepare('SELECT status FROM vendas WHERE id = 999').get();
  assert.equal(venda.status, 'aberta');

  const logs = db.prepare('SELECT * FROM tef_logs WHERE transacao_id = 20').all();
  assert.equal(logs.length, 1);
  assert.equal(logs[0].tipo, TIPO_LOG);
  const payload = JSON.parse(logs[0].payload);
  assert.equal(payload.cenario, 'INEXISTENT');
  assert.equal(payload.identidade.id, 20);
  assert.match(payload.referenciaRelatorioTestes03, /DESTAXA-TESTES-03/);

  const pendentes = db.prepare(`SELECT id FROM tef_transacoes WHERE status = 'pendente'`).all();
  assert.equal(pendentes.length, 0);

  db.close();
});

test('TESTES-04: idempotente se já nao_realizada', () => {
  const resultado = reconciliarAdministrativamenteTef20Inexistente({
    linha: linhaBase({ status: 'nao_realizada' }),
    pedido: pedidoBase(),
    persistir: () => {
      throw new Error('não deve persistir');
    }
  });
  assert.equal(resultado.ok, true);
  assert.equal(resultado.idempotente, true);
  assert.equal(resultado.alterado, false);
});
