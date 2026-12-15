'use strict';

/**
 * TEF-54 — Encerramento administrativo crédito TEF-17 inconclusivo.
 * Sem DLL / TX_START / EST / SEFAZ / gate ON.
 *
 * node tests/tef/tef-54-encerramento-credito-inconclusivo.test.js
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const tef28 = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
const tef54 = require('../../backend/services/tef/tefReconciliacaoAdministrativaTef54');
const {
  executarEncerramentoAdministrativoTef54
} = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef54Encerramento');
const { FINANCIAL_STATES } = require('../../backend/services/tef/tefFinancialSafetyPolicy');
const tefContrato = require('../../backend/services/tef/tefContrato');

let ok = 0;
let falhas = 0;

function test(nome, fn) {
  return Promise.resolve()
    .then(() => fn())
    .then(() => {
      ok += 1;
      console.log(`  OK  ${nome}`);
    })
    .catch((err) => {
      falhas += 1;
      console.error(`  FAIL  ${nome}`);
      console.error(`        ${err && err.stack ? err.stack : err}`);
    });
}

function linhaBase(overrides = {}) {
  return {
    id: 17,
    venda_id: 97,
    status: 'pendente',
    provedor: 'destaxa',
    tipo: 'cartao_credito',
    valor: 1,
    nsu: null,
    autorizacao: null,
    idempotency_key: tef54.OPERACAO_AUTORIZADA_TEF54.idempotency_key,
    codigo_transacao: '17',
    criado_em: '2026-12-02 11:57:24',
    atualizado_em: '2026-12-02 11:58:00',
    ...overrides
  };
}

function pedidoBase(overrides = {}) {
  return {
    transacaoId: 17,
    operador: 'Operador Homologação CDS',
    observacao:
      'TEF-54: encerrar crédito TEF-17 — Destaxa 78 timeout AC / cancelada pela Aplicação Comercial; sem senha/NSU/autorização.',
    confirmacao_encerramento: tef54.FRASE_ENCERRAMENTO,
    confirmacao_explicita_operador: true,
    evidencia_destaxa_78: true,
    evidencia_sem_autorizacao_financeira: true,
    referencia_log_destaxa:
      'V$PagueClient: Timeout aguardando resposta da aplicação comercial; Transação cancelada pela Aplicação Comercial; resposta 78.',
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
      codigo_resposta TEXT,
      mensagem_resposta TEXT,
      idempotency_key TEXT,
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
      status_pagamento TEXT,
      tef_transacao_id INTEGER,
      total REAL
    );
    CREATE TABLE venda_pagamentos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      venda_id INTEGER,
      valor REAL
    );
  `);
  db.prepare(`
    INSERT INTO tef_transacoes (
      id, venda_id, tipo, valor, status, provedor, nsu, autorizacao,
      codigo_transacao, idempotency_key, criado_em, atualizado_em
    ) VALUES (17, 97, 'cartao_credito', 1, 'pendente', 'destaxa', NULL, NULL,
      '17', ?, '2026-12-02 11:57:24', '2026-12-02 11:58:00')
  `).run(tef54.OPERACAO_AUTORIZADA_TEF54.idempotency_key);
  db.prepare(`
    INSERT INTO vendas (id, status, status_pagamento, tef_transacao_id, total)
    VALUES (97, 'aguardando_pagamento', 'aguardando_pagamento', NULL, 1)
  `).run();
  db.prepare(`
    INSERT INTO tef_logs (transacao_id, tipo, mensagem, payload, hash_integridade, criado_em)
    VALUES (17, 'INICIO', 'original', '{}', 'abc', '2026-12-02 11:57:24')
  `).run();
  return db;
}

function prepararLedgerCreditoEmCurso() {
  process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';
  const ativ = tef28.ativarSessaoTef28({
    confirmacao_operador: true,
    frase_confirmacao: tef28.FRASE_CONFIRMACAO_ATIVACAO,
    usuarioId: 1,
    usuarioNome: 'teste-tef54'
  });
  assert.strictEqual(ativ.ok, true, ativ.mensagem || ativ.codigo);
  const ledgerPath = tef28.obterCaminhoLedger();
  const raw = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
  const slot = raw.sessao.slots['TEF27-CREDITO'];
  slot.vendaId = 97;
  slot.tefTransacaoId = null;
  slot.estado = tef28.ESTADOS_SLOT.PAGAMENTO_EM_CURSO;
  slot.fases.PAGAMENTO.status = tef28.ESTADOS_PERMIT.CONSUMED;
  slot.fases.PAGAMENTO.consumidoEm = '2026-12-02T11:57:24.392Z';
  slot.fases.PAGAMENTO.resultado = null;
  fs.writeFileSync(ledgerPath, JSON.stringify(raw, null, 2), 'utf8');
  return { ledgerPath, permitIdAntigo: slot.fases.PAGAMENTO.permitId };
}

async function main() {
  console.log('\n=== TEF-54 — Encerramento crédito inconclusivo ===\n');

  const ledgerTmp = path.join(os.tmpdir(), `tef54-${process.pid}.json`);
  tef28.configurarCaminhoLedgerParaTeste(ledgerTmp);
  process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';

  await test('contrato: INEXISTENT → nao_realizada e ≠ CANCELLED', () => {
    assert.strictEqual(tef54.FINANCIAL_STATE_ALVO, FINANCIAL_STATES.INEXISTENT);
    assert.strictEqual(tef54.STATUS_ADMINISTRATIVO, tefContrato.STATUS.NAO_REALIZADA);
    assert.notStrictEqual(tef54.STATUS_ADMINISTRATIVO, tefContrato.STATUS.CANCELADO);
  });

  await test('recusa sem frase / sem evidência 78 / sem confirmação', () => {
    assert.throws(
      () => tef54.validarPedidoEncerramentoTef54(pedidoBase({ confirmacao_encerramento: 'x' }), linhaBase()),
      (e) => e.code === 'TEF54_FRASE_ENCERRAMENTO_OBRIGATORIA'
    );
    assert.throws(
      () => tef54.validarPedidoEncerramentoTef54(pedidoBase({ evidencia_destaxa_78: false }), linhaBase()),
      (e) => e.code === 'TEF54_EVIDENCIA_78_OBRIGATORIA'
    );
    assert.throws(
      () => tef54.validarPedidoEncerramentoTef54(
        pedidoBase({ confirmacao_explicita_operador: false }),
        linhaBase()
      ),
      (e) => e.code === 'TEF54_CONFIRMACAO_OPERADOR_AUSENTE'
    );
  });

  await test('recusa id/modalidade/NSU divergentes', () => {
    assert.throws(
      () => tef54.validarPedidoEncerramentoTef54(pedidoBase({ transacaoId: 16 }), linhaBase({ id: 16 })),
      (e) => e.code === 'TEF54_ID_NAO_AUTORIZADO'
    );
    assert.throws(
      () => tef54.validarPedidoEncerramentoTef54(pedidoBase(), linhaBase({ nsu: '999' })),
      (e) => e.code === 'TEF54_NSU_PRESENTE'
    );
    assert.throws(
      () => tef54.validarPedidoEncerramentoTef54(pedidoBase(), linhaBase({ tipo: 'cartao_debito' })),
      (e) => e.code === 'TEF54_MODALIDADE_DIVERGENTE'
    );
  });

  await test('persistência SQLite: pendente → nao_realizada + log novo; log original preservado', () => {
    const db = criarDbMemoria();
    const out = tef54.encerrarAdministrativamenteTef17Inexistente({
      linha: linhaBase(),
      pedido: pedidoBase(),
      persistir: (args) => tef54.persistirTef54SqliteSync(db, args)
    });
    assert.strictEqual(out.ok, true);
    assert.strictEqual(out.alterado, true);
    assert.strictEqual(out.statusPosterior, 'nao_realizada');
    assert.strictEqual(out.financialState, 'INEXISTENT');
    assert.strictEqual(out.dll_chamada, false);

    const tef = db.prepare('SELECT * FROM tef_transacoes WHERE id = 17').get();
    assert.strictEqual(tef.status, 'nao_realizada');
    assert.strictEqual(tef.nsu, null);
    assert.strictEqual(tef.autorizacao, null);
    assert.strictEqual(tef.venda_id, 97);
    assert.strictEqual(tef.codigo_resposta, '78');

    const logs = db.prepare('SELECT tipo FROM tef_logs WHERE transacao_id = 17 ORDER BY id').all();
    assert.ok(logs.some((l) => l.tipo === 'INICIO'), 'log original preservado');
    assert.ok(logs.some((l) => l.tipo === tef54.TIPO_LOG), 'log TEF-54 inserido');

    const venda = db.prepare('SELECT * FROM vendas WHERE id = 97').get();
    assert.strictEqual(venda.tef_transacao_id, null);
    assert.strictEqual(venda.status_pagamento, 'aguardando_pagamento');
    db.close();
  });

  await test('idempotência: segunda chamada não altera', () => {
    const db = criarDbMemoria();
    tef54.encerrarAdministrativamenteTef17Inexistente({
      linha: linhaBase(),
      pedido: pedidoBase(),
      persistir: (args) => tef54.persistirTef54SqliteSync(db, args)
    });
    const linhaPos = db.prepare('SELECT * FROM tef_transacoes WHERE id = 17').get();
    const out2 = tef54.encerrarAdministrativamenteTef17Inexistente({
      linha: linhaPos,
      pedido: pedidoBase(),
      persistir: () => { throw new Error('não deve persistir'); }
    });
    assert.strictEqual(out2.idempotente, true);
    assert.strictEqual(out2.alterado, false);
    db.close();
  });

  await test('ledger: encerra PAGAMENTO_EM_CURSO e reemite permit crédito novo', () => {
    if (fs.existsSync(ledgerTmp)) fs.unlinkSync(ledgerTmp);
    const { permitIdAntigo } = prepararLedgerCreditoEmCurso();
    const out = tef28.encerrarCreditoInconclusivoTef54({
      confirmacao_encerramento: tef28.FRASE_ENCERRAMENTO_CREDITO_TEF54,
      confirmacao_explicita_operador: true,
      evidencia_destaxa_78: true,
      evidencia_sem_autorizacao_financeira: true,
      referencia_log_destaxa: 'Destaxa 78 — teste',
      reemitir_permit_credito: true
    });
    assert.strictEqual(out.ok, true, out.mensagem || out.codigo);
    assert.strictEqual(out.estado, tef28.ESTADOS_SLOT.AGUARDANDO_VINCULO);
    assert.ok(out.permitNovo);
    assert.notStrictEqual(out.permitNovo.permitId, permitIdAntigo);
    assert.strictEqual(out.permitNovo.status, tef28.ESTADOS_PERMIT.ISSUED);
    assert.strictEqual(out.permitAnterior.permitId, permitIdAntigo);
    assert.strictEqual(out.dll_chamada_financeira, false);

    const snap = tef28.inspecionarSessaoTef28();
    const credito = snap.sessao.slots['TEF27-CREDITO'];
    assert.strictEqual(credito.estado, tef28.ESTADOS_SLOT.AGUARDANDO_VINCULO);
    assert.strictEqual(credito.vendaId, null);
    assert.strictEqual(credito.fases.PAGAMENTO.status, 'ISSUED');
    assert.notStrictEqual(credito.fases.PAGAMENTO.permitId, permitIdAntigo);
    assert.ok(credito.encerramentoAnteriorTef54);
    assert.strictEqual(credito.encerramentoAnteriorTef54.tefTransacaoId, 17);
    // Débito/PIX não alterados para RECUSADO
    assert.ok(snap.sessao.slots['TEF27-DEBITO']);
    assert.ok(snap.sessao.slots['TEF27-PIX']);
  });

  await test('orquestração completa + gate OFF + ids proibidos incluem 17/97', () => {
    if (fs.existsSync(ledgerTmp)) fs.unlinkSync(ledgerTmp);
    prepararLedgerCreditoEmCurso();
    const db = criarDbMemoria();
    const out = executarEncerramentoAdministrativoTef54(pedidoBase(), {
      linhaTef17: linhaBase(),
      venda97: { id: 97, status: 'aguardando_pagamento', status_pagamento: 'aguardando_pagamento', tef_transacao_id: null },
      persistirTef: (args) => tef54.persistirTef54SqliteSync(db, args)
    });
    assert.strictEqual(out.ok, true, out.mensagem || out.codigo);
    assert.strictEqual(out.gateGlobalLigado, false);
    assert.strictEqual(out.transactionAttempted, false);
    assert.strictEqual(out.tef.statusPosterior, 'nao_realizada');
    assert.strictEqual(out.ledger.ok, true);
    assert.ok(tef28.IDS_PROIBIDOS.tefTransacaoIds.includes(17));
    // 97 permanece no catálogo histórico / par TEF 17; não no abandono operacional.
    assert.ok(tef28.IDS_PROIBIDOS.vendaIds.includes(97));
    assert.ok(tef28.IDS_PROIBIDOS.pares.some((p) => p.tefTransacaoId === 17 && p.vendaId === 97));
    assert.equal(tef28.ehVendaProibida(97), false);
    db.close();
  });

  await test('orquestração recusa gate global ON', () => {
    process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '1';
    const out = executarEncerramentoAdministrativoTef54(pedidoBase(), {
      linhaTef17: linhaBase(),
      persistirTef: () => { throw new Error('não persistir'); }
    });
    assert.strictEqual(out.ok, false);
    assert.strictEqual(out.codigo, 'TEF54_GATE_GLOBAL_ON_RECUSADO');
    process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';
  });

  await test('nao_realizada não bloqueia nova tentativa (exclusividade)', () => {
    const sim = tef54.simularExclusividadeAposStatus(['nao_realizada', 'aprovado']);
    assert.strictEqual(sim.bloqueada, false);
    const sim2 = tef54.simularExclusividadeAposStatus(['pendente']);
    assert.strictEqual(sim2.bloqueada, true);
  });

  tef28.limparCaminhoLedgerDeTeste();
  try { if (fs.existsSync(ledgerTmp)) fs.unlinkSync(ledgerTmp); } catch (_) { /* ignore */ }

  console.log(`\nResultado TEF-54: ${ok} ok, ${falhas} falha(s)\n`);
  process.exit(falhas > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
