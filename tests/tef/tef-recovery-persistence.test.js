'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { test, describe } = require('node:test');

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tef-recovery-persistence-'));
process.env.CDS_TEST_ISOLAR_BANCO = '1';
process.env.DB_DIR = tempRoot;
process.env.DB_PATH = path.join(tempRoot, 'mercadao.db');
process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';
process.env.TEF_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');

const tef28 = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
const {
  criarTerminalAllocator,
  RELEASE_REASONS
} = require('../../backend/services/tef/terminalAllocator');
const {
  criarTerminalRecoveryService
} = require('../../backend/services/tef/terminalRecovery');
let repository = null;
let dbOficial = null;

function abrirPersistenciaOficial() {
  if (repository) return;
  dbOficial = require('../../database');
  const repositoryPath = require.resolve('../../backend/services/tef/tefRepository');
  delete require.cache[repositoryPath];
  repository = require(repositoryPath);
}

function aguardarPersistenciaOficial() {
  abrirPersistenciaOficial();
  return new Promise((resolve, reject) => {
    if (typeof dbOficial.whenReady === 'function') {
      dbOficial.whenReady((error) => error ? reject(error) : resolve());
    } else {
      resolve();
    }
  });
}

async function reiniciarPersistenciaOficial() {
  const repositoryPath = require.resolve('../../backend/services/tef/tefRepository');
  delete require.cache[repositoryPath];
  repository = require(repositoryPath);
  await aguardarPersistenciaOficial();
}

async function criarTransacaoRepositorio(dados) {
  await aguardarPersistenciaOficial();
  return new Promise((resolve, reject) => {
    repository.criarTransacaoExclusiva(dados, (error, id) => {
      if (error) reject(error);
      else resolve(id);
    });
  });
}

async function atualizarTransacaoRepositorio(id, dados, condicoes = {}) {
  await aguardarPersistenciaOficial();
  return new Promise((resolve, reject) => {
    repository.atualizarTransacao(id, dados, (error, result) => {
      if (error) reject(error);
      else resolve(result);
    }, condicoes);
  });
}

async function listarPendentesRepositorio() {
  await aguardarPersistenciaOficial();
  return new Promise((resolve, reject) => {
    repository.listarTransacoesPendentes((error, rows) => {
      if (error) reject(error);
      else resolve(rows || []);
    });
  });
}

async function obterTransacaoRepositorio(id) {
  await aguardarPersistenciaOficial();
  return new Promise((resolve, reject) => {
    repository.obterTransacaoPorId(id, (error, row) => {
      if (error) reject(error);
      else resolve(row || null);
    });
  });
}

describe('TEF Recovery Persistence — serviços oficiais', () => {
  test('A — slot oficial persiste no ledger e é recuperado por instância nova', () => {
    const ledgerPath = path.join(tempRoot, 'tef28-ledger.json');
    tef28.configurarCaminhoLedgerParaTeste(ledgerPath);

    const ativacao = tef28.ativarSessaoTef28({
      confirmacao_operador: true,
      frase_confirmacao: tef28.FRASE_CONFIRMACAO_ATIVACAO,
      usuarioNome: 'teste-recuperacao-persistente'
    });
    assert.strictEqual(ativacao.ok, true);

    const vinculo = tef28.vincularVendaAoSlotTef28({
      slot_id: 'TEF27-PIX',
      venda_id: 9101,
      confirmacao_manual_operador: true
    });
    assert.strictEqual(vinculo.ok, true);

    const antes = tef28.obterSlotTef28ReadOnly({
      slot_id: 'TEF27-PIX',
      runtimeAcessivel: true
    });
    assert.strictEqual(antes.status, 'OBSERVED');
    assert.strictEqual(antes.slot.vendaId, 9101);
    assert.strictEqual(antes.slot.estado, tef28.ESTADOS_SLOT.PRONTO_PAGAMENTO);

    tef28.limparCaminhoLedgerDeTeste();
    tef28.configurarCaminhoLedgerParaTeste(ledgerPath);
    const depois = tef28.obterSlotTef28ReadOnly({
      slot_id: 'TEF27-PIX',
      runtimeAcessivel: true
    });
    assert.strictEqual(depois.status, 'OBSERVED');
    assert.strictEqual(depois.slot.vendaId, 9101);
    assert.strictEqual(depois.slot.estado, tef28.ESTADOS_SLOT.PRONTO_PAGAMENTO);
  });

  test('B — lease inconclusivo oficial é preservado após instância nova e reconciliação', async () => {
    const txId = await criarTransacaoRepositorio({
      venda_id: 9102,
      tipo: 'pix_tef',
      valor: 1,
      parcelas: 1,
      status: 'pendente',
      provedor: 'DESTAXA',
      idempotency_key: 'tef-recovery-persistence-lease-b',
      codigo_transacao: 'tef-recovery-persistence-lease-b',
      payload_retorno: {
        persistencia: {
          terminalTefId: 'COM4',
          leaseId: 'lease-persistente-b'
        },
        financialState: 'UNKNOWN',
        rota: { leaseId: 'lease-persistente-b' }
      }
    });
    assert.strictEqual(Number.isSafeInteger(txId), true);

    const allocatorAntes = criarTerminalAllocator();
    const criado = allocatorAntes.adquirir({
      terminalTefId: 'COM4',
      pdvId: 'PDV9102',
      provedor: 'destaxa',
      ocupacaoTimeoutMs: 500,
      operacao: 'PIX',
      meta: {
        transacaoId: String(txId),
        protecaoFinanceira: true
      }
    });
    assert.strictEqual(criado.ok, true);
    assert.strictEqual(allocatorAntes.marcarInconclusivo(criado.lease.leaseId).ok, true);

    await reiniciarPersistenciaOficial();
    const allocatorDepois = criarTerminalAllocator();
    const pendentes = await listarPendentesRepositorio();
    const recovery = criarTerminalRecoveryService({
      getAllocator: () => allocatorDepois,
      listarPendencias: () => pendentes
    });
    const resultado = recovery.recuperarAposReinicio({
      pendenciasCompletas: pendentes
    });
    assert.strictEqual(resultado.ok, true);
    assert.strictEqual(resultado.holdsAtivos > 0, true);

    const hold = allocatorDepois.statusRuntime('runtime:destaxa:global');
    assert.strictEqual(hold.ocupado, true);
    assert.strictEqual(hold.lease.resultadoFinanceiroInconclusivo, true);
    assert.strictEqual(
      allocatorDepois.liberar(hold.lease.leaseId, RELEASE_REASONS.SUCESSO_CONFIRMADO).ok,
      false
    );
  });

  test('C — permit consumido oficial permanece consumido após novas instâncias', () => {
    tef28.configurarCaminhoLedgerParaTeste(path.join(tempRoot, 'tef28-ledger.json'));
    tef28.ativarSessaoTef28({
      confirmacao_operador: true,
      frase_confirmacao: tef28.FRASE_CONFIRMACAO_ATIVACAO,
      usuarioNome: 'teste-permit-persistente'
    });
    tef28.vincularVendaAoSlotTef28({
      slot_id: 'TEF27-PIX',
      venda_id: 9101,
      confirmacao_manual_operador: true
    });
    const sessao = tef28.inspecionarSessaoTef28();
    assert.strictEqual(sessao.sessao.status, 'ATIVA');

    const consumo = tef28.consumirPermitFaseTef28Atomico({
      slot_id: 'TEF27-PIX',
      fase: 'PAGAMENTO',
      modalidade: 'pix',
      valor_centavos: 100,
      venda_id: 9101,
      confirmacao_manual_operador: true
    });
    assert.strictEqual(consumo.ok, true);
    assert.strictEqual(consumo.slot.fases.PAGAMENTO.status, 'CONSUMED');

    tef28.limparCaminhoLedgerDeTeste();
    tef28.configurarCaminhoLedgerParaTeste(path.join(tempRoot, 'tef28-ledger.json'));
    const reaberto = tef28.obterSlotTef28ReadOnly({
      slot_id: 'TEF27-PIX',
      runtimeAcessivel: true
    });
    assert.strictEqual(reaberto.status, 'OBSERVED');
    assert.strictEqual(reaberto.slot.fases.PAGAMENTO.status, 'CONSUMED');

    const segundaTentativa = tef28.consumirPermitFaseTef28Atomico({
      slot_id: 'TEF27-PIX',
      fase: 'PAGAMENTO',
      modalidade: 'pix',
      valor_centavos: 100,
      venda_id: 9101,
      confirmacao_manual_operador: true
    });
    assert.strictEqual(segundaTentativa.ok, false);
    assert.ok(['TEF28_PERMIT_JA_CONSUMIDO', 'TEF28_PERMIT_INDISPONIVEL'].includes(segundaTentativa.codigo)
      || segundaTentativa.codigo);
  });

  test('D — UNKNOWN oficial bloqueia nova cobrança após reinício', async () => {
    const txId = await criarTransacaoRepositorio({
      venda_id: 9103,
      tipo: 'pix_tef',
      valor: 1,
      parcelas: 1,
      status: 'pendente',
      provedor: 'DESTAXA',
      idempotency_key: 'tef-recovery-persistence-unknown-d',
      codigo_transacao: 'tef-recovery-persistence-unknown-d',
      payload_retorno: {
        financialState: 'UNKNOWN',
        persistencia: { terminalTefId: 'COM4' }
      }
    });

    const pendentesAntes = await listarPendentesRepositorio();
    const transacao = pendentesAntes.find((row) => Number(row.id) === Number(txId));
    assert.strictEqual(transacao.status, 'pendente');
    assert.strictEqual(transacao.payload_retorno.financialState, 'UNKNOWN');

    await reiniciarPersistenciaOficial();
    const allocatorDepois = criarTerminalAllocator();
    const recovery = criarTerminalRecoveryService({
      getAllocator: () => allocatorDepois,
      listarPendencias: () => pendentesAntes
    });
    const resultado = recovery.recuperarAposReinicio({
      pendenciasCompletas: pendentesAntes
    });
    assert.strictEqual(resultado.holdsAtivos > 0, true);

    const nova = allocatorDepois.adquirir({
      terminalTefId: 'COM4',
      pdvId: 'PDV9103',
      provedor: 'destaxa',
      operacao: 'PIX'
    });
    assert.strictEqual(nova.ok, false);
  });

  test('E — cancelamento oficial mantém estado em inconclusivo e persiste conclusão', async () => {
    const txId = await criarTransacaoRepositorio({
      venda_id: 9104,
      tipo: 'pix_tef',
      valor: 1,
      parcelas: 1,
      status: 'aprovado',
      provedor: 'DESTAXA',
      idempotency_key: 'tef-recovery-persistence-cancel-e',
      codigo_transacao: 'tef-recovery-persistence-cancel-e',
      nsu: 'NSU9104',
      autorizacao: 'TXID9104',
      payload_retorno: {
        financialState: 'CONFIRMED_SUCCESS',
        evidencias: { nsu: 'NSU9104', autorizacao: 'TXID9104' }
      }
    });
    assert.strictEqual(Number.isSafeInteger(txId), true);

    const inconclusivo = await atualizarTransacaoRepositorio(txId, {
      status: 'pendente',
      payload_retorno: {
        financialState: 'UNKNOWN',
        cancelamento: { resultado: 'INCONCLUSIVO' }
      }
    }, {
      statusEsperado: 'aprovado'
    });
    assert.strictEqual(inconclusivo.changes === 1, true);

    await reiniciarPersistenciaOficial();
    const antesReinicio = await obterTransacaoRepositorio(txId);
    assert.strictEqual(antesReinicio.status, 'pendente');
    assert.strictEqual(antesReinicio.payload_retorno.financialState, 'UNKNOWN');

    const depoisReinicio = await obterTransacaoRepositorio(txId);
    assert.strictEqual(depoisReinicio.status, 'pendente');
    assert.strictEqual(depoisReinicio.payload_retorno.financialState, 'UNKNOWN');

    await atualizarTransacaoRepositorio(txId, {
      status: 'cancelado',
      payload_retorno: {
        financialState: 'CANCELLED',
        cancelamento: { resultado: 'CONFIRMADO', codigo: '00' }
      }
    }, {
      statusEsperado: 'pendente'
    });
    const final = await obterTransacaoRepositorio(txId);
    assert.strictEqual(final.status, 'cancelado');
    assert.strictEqual(final.payload_retorno.financialState, 'CANCELLED');
  });
});
