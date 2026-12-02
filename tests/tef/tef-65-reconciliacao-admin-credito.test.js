'use strict';

/**
 * TEF-65 — reconciliação administrativa aprovação persistida / ledger.
 * node tests/tef/tef-65-reconciliacao-admin-credito.test.js
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const tef28 = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
const {
  FRASE_RECONCILIACAO,
  executarReconciliacaoAdministrativaTef65
} = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef65Reconciliacao');

let passed = 0;
let failed = 0;
const ledgerPath = path.join(os.tmpdir(), `tef65-${process.pid}.json`);

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  OK  ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`  FAIL  ${name}`);
    console.error(`        ${error && error.stack ? error.stack : error}`);
  }
}

function removeLedger() {
  for (const file of [ledgerPath, `${ledgerPath}.lock`]) {
    if (fs.existsSync(file)) fs.unlinkSync(file);
  }
}

function prepararLedger() {
  removeLedger();
  tef28.configurarCaminhoLedgerParaTeste(ledgerPath);
  process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';
  const ativacao = tef28.ativarSessaoTef28({
    confirmacao_operador: true,
    frase_confirmacao: tef28.FRASE_CONFIRMACAO_ATIVACAO,
    usuarioNome: 'teste-tef65'
  });
  assert.strictEqual(ativacao.ok, true, ativacao.mensagem || ativacao.codigo);

  const raw = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
  const slot = raw.sessao.slots['TEF27-CREDITO'];
  slot.vendaId = 102;
  slot.tefTransacaoId = null;
  slot.estado = tef28.ESTADOS_SLOT.PAGAMENTO_EM_CURSO;
  slot.fases.PAGAMENTO.status = tef28.ESTADOS_PERMIT.CONSUMED;
  slot.fases.PAGAMENTO.consumidoEm = '2026-12-02T13:12:59.174Z';
  slot.fases.PAGAMENTO.resultado = null;
  fs.writeFileSync(ledgerPath, JSON.stringify(raw, null, 2), 'utf8');
}

function evidenciasValidas() {
  return {
    tef: {
      id: 18,
      venda_id: 102,
      tipo: 'cartao_credito',
      valor: 1,
      status: 'aprovado',
      provedor: 'destaxa',
      nsu: 'nsu-mock',
      autorizacao: 'auth-mock',
      comprovante_cliente: 'comprovante-cliente-mock',
      comprovante_estabelecimento: 'comprovante-estabelecimento-mock'
    },
    venda: {
      id: 102,
      tef_transacao_id: 18,
      status: 'concluida',
      status_pagamento: 'quitada',
      cancelada: 0,
      total: 1,
      valor_fiscal: 1
    },
    transacoesVenda: [{ id: 18, venda_id: 102 }],
    pagamentos: [{
      venda_id: 102,
      forma_pagamento: 'cartao_credito',
      valor: 1,
      tef_transacao_id: 18,
      tef_nsu: 'nsu-mock',
      tef_autorizacao: 'auth-mock',
      tef_comprovante_cliente: 'comprovante-cliente-mock',
      tef_comprovante_estabelecimento: 'comprovante-estabelecimento-mock'
    }],
    recebimentos: [{
      venda_id: 102,
      forma_pagamento: 'cartao_credito',
      valor: 1,
      tef_transacao_id: 18,
      nsu: 'nsu-mock',
      autorizacao: 'auth-mock',
      status: 'aprovado'
    }],
    logs: [
      { id: 267, tipo: 'INICIO' },
      { id: 270, tipo: 'CICLO_CRT' },
      { id: 276, tipo: 'CICLO_CRT_CONTINUE' }
    ]
  };
}

function pedido(evidencias, overrides = {}) {
  return {
    venda_id: 102,
    transacao_id: 18,
    confirmacao_explicita_operador: true,
    confirmacao_reconciliacao: FRASE_RECONCILIACAO,
    operador: { usuarioId: 7, usuarioNome: 'teste-tef65' },
    ...overrides
  };
}

function executar(evidencias, overrides = {}, deps = {}) {
  return executarReconciliacaoAdministrativaTef65(
    pedido(evidencias, overrides),
    { evidencias, ...deps }
  );
}

function main() {
  console.log('\n=== TEF-65 — reconciliação administrativa crédito ===\n');

  test('aprovação persistida reconcilia somente slot crédito sem reutilizar permit', () => {
    prepararLedger();
    const rawAntes = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
    const debitoAntes = JSON.stringify(rawAntes.sessao.slots['TEF27-DEBITO']);
    const pixAntes = JSON.stringify(rawAntes.sessao.slots['TEF27-PIX']);
    const permitAntes = rawAntes.sessao.slots['TEF27-CREDITO'].fases.PAGAMENTO.permitId;

    const out = executar(evidenciasValidas());
    assert.strictEqual(out.ok, true, out.mensagem || out.codigo);
    assert.strictEqual(out.gateGlobalLigado, false);
    assert.strictEqual(out.transactionAttempted, false);
    assert.strictEqual(out.novoPermitEmitido, false);
    assert.strictEqual(out.est_executado, false);
    assert.strictEqual(out.lease.alterada, false);
    assert.strictEqual(out.lease.estado, 'PENDENTE_VERIFICACAO_NO_PROCESSO_PROPRIETARIO');
    assert.strictEqual(out.slot.estado, tef28.ESTADOS_SLOT.PRONTO_REVERSAO);
    assert.strictEqual(out.slot.vendaId, 102);
    assert.strictEqual(out.slot.tefTransacaoId, 18);
    assert.strictEqual(out.slot.fases.PAGAMENTO.status, tef28.ESTADOS_PERMIT.CONSUMED);
    assert.strictEqual(out.slot.fases.PAGAMENTO.resultado, 'CONFIRMADO');
    assert.strictEqual(out.slot.fases.PAGAMENTO.permitId, permitAntes);

    const rawDepois = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
    assert.strictEqual(JSON.stringify(rawDepois.sessao.slots['TEF27-DEBITO']), debitoAntes);
    assert.strictEqual(JSON.stringify(rawDepois.sessao.slots['TEF27-PIX']), pixAntes);
    assert.ok(rawDepois.eventos.some((event) => (
      event.tipo === 'tef65.credito_confirmado_reconciliado'
      && event.vendaId === 102
      && event.tefTransacaoId === 18
      && event.operador.usuarioNome === 'teste-tef65'
    )));
  });

  test('repetição idempotente não duplica evento de reconciliação', () => {
    prepararLedger();
    const evidencias = evidenciasValidas();
    const primeira = executar(evidencias);
    assert.strictEqual(primeira.ok, true, primeira.mensagem || primeira.codigo);
    const segunda = executar(evidencias);
    assert.strictEqual(segunda.ok, true, segunda.mensagem || segunda.codigo);
    assert.strictEqual(segunda.idempotente, true);
    const raw = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
    assert.strictEqual(
      raw.eventos.filter((event) => event.tipo === 'tef65.credito_confirmado_reconciliado').length,
      1
    );
  });

  test('sem evidência suficiente bloqueia antes de chamar o escritor do ledger', () => {
    prepararLedger();
    const antes = fs.readFileSync(ledgerPath, 'utf8');
    const evidencias = evidenciasValidas();
    evidencias.recebimentos[0].autorizacao = 'divergente';
    let chamadas = 0;
    const out = executar(evidencias, {}, {
      reconciliarLedger: () => {
        chamadas += 1;
        return { ok: true };
      }
    });
    assert.strictEqual(out.ok, false);
    assert.strictEqual(out.codigo, 'TEF65_RECEBIMENTO_SEM_EVIDENCIA');
    assert.strictEqual(chamadas, 0);
    assert.strictEqual(fs.readFileSync(ledgerPath, 'utf8'), antes);
  });

  test('transação duplicada ou comprovante ausente bloqueia', () => {
    prepararLedger();
    const evidencias = evidenciasValidas();
    evidencias.transacoesVenda.push({ id: 20, venda_id: 102 });
    const duplicada = executar(evidencias);
    assert.strictEqual(duplicada.ok, false);
    assert.strictEqual(duplicada.codigo, 'TEF65_TEF_DUPLICADA_OU_DIVERGENTE');

    const semComprovante = evidenciasValidas();
    semComprovante.tef.comprovante_estabelecimento = null;
    const sem = executar(semComprovante);
    assert.strictEqual(sem.ok, false);
    assert.strictEqual(sem.codigo, 'TEF65_COMPROVANTES_TEF_AUSENTES');
    assert.strictEqual(
      JSON.parse(fs.readFileSync(ledgerPath, 'utf8')).sessao.slots['TEF27-CREDITO'].estado,
      tef28.ESTADOS_SLOT.PAGAMENTO_EM_CURSO
    );
  });

  test('resultado anterior divergente no ledger é preservado e bloqueia reconciliação', () => {
    prepararLedger();
    const raw = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
    raw.sessao.slots['TEF27-CREDITO'].fases.PAGAMENTO.resultado = 'RECUSADO';
    fs.writeFileSync(ledgerPath, JSON.stringify(raw, null, 2), 'utf8');
    const out = executar(evidenciasValidas());
    assert.strictEqual(out.ok, false);
    assert.strictEqual(out.codigo, 'TEF65_RESULTADO_PREVIO_DIVERGENTE');
    const depois = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
    assert.strictEqual(depois.sessao.slots['TEF27-CREDITO'].fases.PAGAMENTO.resultado, 'RECUSADO');
    assert.strictEqual(
      depois.eventos.some((event) => event.tipo === 'tef65.credito_confirmado_reconciliado'),
      false
    );
  });

  test('divergência de modalidade ou confirmação não altera o ledger', () => {
    prepararLedger();
    const antes = fs.readFileSync(ledgerPath, 'utf8');
    const evidencias = evidenciasValidas();
    evidencias.tef.tipo = 'cartao_debito';
    const semEvidencia = executar(evidencias);
    assert.strictEqual(semEvidencia.ok, false);
    assert.strictEqual(semEvidencia.codigo, 'TEF65_TEF_DIVERGENTE');

    const semConfirmacao = executar(evidenciasValidas(), {
      confirmacao_explicita_operador: false
    });
    assert.strictEqual(semConfirmacao.ok, false);
    assert.strictEqual(semConfirmacao.codigo, 'TEF65_CONFIRMACAO_OBRIGATORIA');
    assert.strictEqual(fs.readFileSync(ledgerPath, 'utf8'), antes);
  });

  test('venda ou TEF divergente é recusada sem alterar o ledger', () => {
    prepararLedger();
    const antes = fs.readFileSync(ledgerPath, 'utf8');

    const vendaDivergente = executar(evidenciasValidas(), { venda_id: 103 });
    assert.strictEqual(vendaDivergente.ok, false);
    assert.strictEqual(vendaDivergente.codigo, 'TEF65_OPERACAO_NAO_AUTORIZADA');

    const tefDivergente = executar(evidenciasValidas(), { transacao_id: 19 });
    assert.strictEqual(tefDivergente.ok, false);
    assert.strictEqual(tefDivergente.codigo, 'TEF65_OPERACAO_NAO_AUTORIZADA');
    assert.strictEqual(fs.readFileSync(ledgerPath, 'utf8'), antes);
  });

  tef28.limparCaminhoLedgerDeTeste();
  removeLedger();
  console.log(`\nResultado TEF-65: ${passed} ok, ${failed} falha(s)\n`);
  process.exit(failed > 0 ? 1 : 0);
}

main();
