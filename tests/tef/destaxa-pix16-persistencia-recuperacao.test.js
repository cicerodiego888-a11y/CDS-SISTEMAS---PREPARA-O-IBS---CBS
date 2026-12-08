'use strict';

/**
 * DESTAXA-PIX-16 — persistência/recuperação do ciclo PIX (fixtures; sem DLL / sem DB oficial).
 */
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pix16-ciclo-'));
process.env.CDS_TEF_PIX_CICLO_DIR = tmp;

const ciclo = require('../../backend/services/tef/destaxa/destaxaPixCicloAutomacao');
const abort = require('../../backend/services/tef/destaxa/destaxaPixAbortService');

function limparStore() {
  const p = ciclo.caminhoEstadoCiclo();
  try { if (fs.existsSync(p)) fs.unlinkSync(p); } catch (_) { /* ignore */ }
  try {
    fs.readdirSync(tmp).forEach((f) => {
      if (f.endsWith('.bak') || f.endsWith('.tmp') || f.endsWith('.lock')) {
        try { fs.unlinkSync(path.join(tmp, f)); } catch (__) { /* ignore */ }
      }
    });
  } catch (_) { /* ignore */ }
}

describe('DESTAXA-PIX-16 — persistência e recuperação do ciclo PIX', () => {
  before(() => {
    process.env.CDS_TEF_PIX_CICLO_DIR = tmp;
    abort.limparEstadoAbortTeste();
  });

  beforeEach(() => {
    limparStore();
  });

  after(() => {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  });

  it('1) reinicialização durante PIX recupera sem TX_START', () => {
    ciclo.registrarTransicaoCiclo({
      transacaoId: 'r-pix',
      de: ciclo.ESTADOS_CICLO.PENDENTE,
      para: ciclo.ESTADOS_CICLO.UNKNOWN,
      motivo: 'restart-sim'
    });
    const rec = ciclo.recuperarOperacoesPendentesPosRestart();
    assert.equal(rec.comandosFinanceiros, 0);
    assert.ok(rec.pendentes.some((p) => p.transacaoId === 'r-pix' && p.repetirTxStart === false));
    assert.ok(rec.pendentes.every((p) => p.consultarApenas === true));
  });

  it('2) dois processos concorrentes — lock serializa gravação', () => {
    const p = ciclo.caminhoEstadoCiclo();
    const fd = ciclo.adquirirLockCiclo(p);
    let erro = null;
    try {
      ciclo.adquirirLockCiclo(p);
    } catch (e) {
      erro = e;
    } finally {
      ciclo.liberarLockCiclo(fd, p);
    }
    assert.ok(erro);
    assert.equal(erro.codigo, 'CICLO_CONCORRENCIA');
    // após liberar, gravação atômica funciona
    ciclo.registrarTransicaoCiclo({
      transacaoId: 'lock-ok',
      de: ciclo.ESTADOS_CICLO.PENDENTE,
      para: ciclo.ESTADOS_CICLO.PREPARANDO,
      motivo: 'pos-lock'
    });
    const store = ciclo.lerEstadoCiclo();
    assert.equal(store.operacoes['lock-ok'].estado, ciclo.ESTADOS_CICLO.PREPARANDO);
    assert.equal(fs.existsSync(`${p}.lock`), false);
  });

  it('3) usuários Windows diferentes — risco LOCALAPPDATA diagnosticado', () => {
    const prev = process.env.CDS_TEF_PIX_CICLO_DIR;
    delete process.env.CDS_TEF_PIX_CICLO_DIR;
    const diag = ciclo.diagnosticarPersistenciaCiclo();
    process.env.CDS_TEF_PIX_CICLO_DIR = prev;
    assert.equal(diag.fontes.cicloAutomacao.papel.includes('NÃO é SoT'), true);
    assert.equal(diag.atomicWrite, true);
    assert.equal(diag.fileLock, true);
    if (process.env.LOCALAPPDATA) {
      assert.equal(diag.riscoMultiUserWindows, true);
      assert.match(diag.recomendacaoPathCompartilhado, /ProgramData|CDS_TEF_PIX_CICLO_DIR/);
    }
  });

  it('4) arquivo local ausente — store vazio sem throw', () => {
    const store = ciclo.lerEstadoCiclo();
    assert.equal(store._meta.ausente, true);
    assert.deepEqual(store.operacoes, {});
  });

  it('5) arquivo corrompido — backup + store vazio + rebuild preserva auditoria', () => {
    const p = ciclo.caminhoEstadoCiclo();
    fs.writeFileSync(p, '{nao-json!!!', 'utf8');
    const lido = ciclo.lerEstadoCiclo();
    assert.equal(lido._meta.corrompido, true);
    assert.ok(lido._meta.backup);
    assert.equal(fs.existsSync(lido._meta.backup), true);

    const rebuild = ciclo.reconstruirCicloDeFontesOficiais({
      tefTransacoes: [{ id: 77, status: 'pendente', nsu: null }],
      preservarHistoricoLocal: true
    });
    assert.equal(rebuild.ok, true);
    assert.equal(rebuild.escreveuBancoOficial, false);
    assert.equal(rebuild.escreveuLedger, false);
    const store = ciclo.lerEstadoCiclo();
    assert.equal(store.operacoes['77'].estado, ciclo.ESTADOS_CICLO.RECONCILIACAO_PENDENTE);
    assert.ok(store.auditoria.some((a) => a.para === 'REBUILD_FROM_OFFICIAL'));
  });

  it('6) divergência JSON × ledger / DB', () => {
    ciclo.registrarTransicaoCiclo({
      transacaoId: '10',
      de: ciclo.ESTADOS_CICLO.PENDENTE,
      para: ciclo.ESTADOS_CICLO.UNKNOWN,
      motivo: 'stale'
    });
    ciclo.registrarTransicaoCiclo({
      transacaoId: '11',
      de: ciclo.ESTADOS_CICLO.PENDENTE,
      para: ciclo.ESTADOS_CICLO.PREPARANDO,
      motivo: 'prep'
    });
    const mapa = ciclo.mapearDivergencias({
      ciclo: ciclo.lerEstadoCiclo(),
      tefTransacoes: [
        { id: 10, status: 'aprovado', nsu: 'NSU-10' },
        { id: 99, status: 'pendente' }
      ],
      ledgerPermits: [
        { permitId: 'p1', transacaoId: '11', status: 'CONSUMED' }
      ],
      ledgerSlots: [
        { nome: 'TEF27-PIX', estado: 'AGUARDANDO_VINCULO' }
      ]
    });
    assert.equal(mapa.ok, false);
    const tipos = mapa.divergencias.map((d) => d.tipo);
    assert.ok(tipos.includes('DB_APROVADO_CICLO_BLOQUEANDO'));
    assert.ok(tipos.includes('TEF_PENDENTE_SEM_CICLO'));
    assert.ok(tipos.includes('PERMIT_CONSUMED_CICLO_PREPARANDO'));
    assert.ok(tipos.includes('SLOT_AGUARDANDO_VINCULO'));
    assert.equal(mapa.autoridade.financeira, 'tef_transacoes');
  });

  it('7) permit ISSUED — política local alinhada (sem mutação)', () => {
    const p = ciclo.avaliarPoliticaPermit({
      statusPermit: 'ISSUED',
      slotEstado: 'PRONTO_PAGAMENTO'
    });
    assert.equal(p.podeConsumir, true);
    assert.equal(p.podeEmitirNovo, false);
    assert.equal(ciclo.PERMIT_POLITICA.proibidoConsumoAntecipado, true);
  });

  it('8) permit CONSUMED nunca reutilizado', () => {
    const p = ciclo.avaliarPoliticaPermit({
      statusPermit: 'CONSUMED',
      operacaoAnteriorResolvida: false
    });
    assert.equal(p.acao, 'NAO_REUTILIZAR');
    assert.equal(p.podeConsumir, false);
    assert.equal(ciclo.PERMIT_POLITICA.nuncaReutilizarConsumido, true);
    assert.equal(ciclo.PERMIT_POLITICA.nuncaApagarHistorico, true);
  });

  it('9) estado UNKNOWN — bloqueio e não vira cancelado', () => {
    const r = ciclo.reconciliarEstadoPix({ inconclusivo: true, estadoAtual: 'UNKNOWN' });
    assert.equal(r.estado, ciclo.ESTADOS_CICLO.RECONCILIACAO_PENDENTE);
    assert.notEqual(r.estado, ciclo.ESTADOS_CICLO.CANCELADO_CONFIRMADO);
    assert.equal(r.repetirTxStart, false);
    assert.equal(ciclo.bloquearNovaCobranca(r.estado), true);
  });

  it('10) aprovação durante cancelamento — SoT financeira vence', () => {
    const c = abort.classificarResultadoAbortPix({
      aprovado: true,
      nsu: '888',
      financialState: 'CONFIRMED_SUCCESS'
    });
    assert.equal(c.cancelConfirmed, false);
    assert.equal(c.estado, abort.ESTADOS_ABORT.PAGAMENTO_APROVADO);

    const mapa = ciclo.mapearDivergencias({
      ciclo: {
        operacoes: {
          '55': { estado: ciclo.ESTADOS_CICLO.CANCELADO_CONFIRMADO, historico: [] }
        }
      },
      tefTransacoes: [{ id: 55, status: 'aprovado', nsu: '888' }]
    });
    assert.ok(mapa.divergencias.some((d) => d.tipo === 'CORRIDA_APROVACAO_VS_CANCEL_LOCAL'));
  });

  it('11) recuperação idempotente com evidência oficial (sem comando financeiro)', () => {
    ciclo.registrarTransicaoCiclo({
      transacaoId: '42',
      de: ciclo.ESTADOS_CICLO.PENDENTE,
      para: ciclo.ESTADOS_CICLO.UNKNOWN,
      motivo: 'x'
    });
    const a = ciclo.recuperarOperacoesPendentesPosRestart({
      tefTransacoes: [{ id: 42, status: 'aprovado', nsu: 'N42' }]
    });
    assert.equal(a.comandosFinanceiros, 0);
    const store = ciclo.lerEstadoCiclo();
    assert.equal(store.operacoes['42'].estado, ciclo.ESTADOS_CICLO.APROVADO);
    assert.equal(store.operacoes['42'].nsu, 'N42');
    // segunda passagem idempotente: permanece APROVADO, sem pendentes financeiros
    const b = ciclo.recuperarOperacoesPendentesPosRestart({
      tefTransacoes: [{ id: 42, status: 'aprovado', nsu: 'N42' }]
    });
    assert.equal(b.comandosFinanceiros, 0);
    assert.equal(ciclo.lerEstadoCiclo().operacoes['42'].estado, ciclo.ESTADOS_CICLO.APROVADO);
    assert.equal(ciclo.bloquearNovaCobranca(ciclo.ESTADOS_CICLO.APROVADO), true);
  });

  it('12) contrato de consulta — DLL sem query de resultado anterior', () => {
    const c = ciclo.contratoConsultaReconciliacao();
    assert.equal(c.consultaResultadoAnteriorNaDll, false);
    assert.equal(c.unknownNuncaViraCancelado, true);
    assert.ok(c.proibidoNaRecuperacao.includes('TX_START'));
    assert.ok(c.dll183ExportsFinanceiros.includes('finalizaTransacaoDestaxa'));
    assert.equal(ciclo.FONTES_VERDADE.cicloAutomacao.papel.includes('Cache'), true);
  });

  it('13) gravação atômica tmp+rename (sem .tmp residual após sucesso)', () => {
    ciclo.registrarTransicaoCiclo({
      transacaoId: 'atm',
      de: ciclo.ESTADOS_CICLO.PENDENTE,
      para: ciclo.ESTADOS_CICLO.PREPARANDO,
      motivo: 'atomic'
    });
    const leftovers = fs.readdirSync(tmp).filter((f) => f.endsWith('.tmp'));
    assert.equal(leftovers.length, 0);
    assert.equal(fs.existsSync(ciclo.caminhoEstadoCiclo()), true);
  });

  it('14) permit ISSUED expirado aparece no mapa (encerrar via ledger, não apagar)', () => {
    const mapa = ciclo.mapearDivergencias({
      ciclo: { operacoes: {} },
      ledgerPermits: [{ permitId: 'exp1', status: 'ISSUED', expirado: true }]
    });
    assert.ok(mapa.divergencias.some((d) => d.tipo === 'PERMIT_ISSUED_EXPIRADO'));
    assert.match(
      mapa.divergencias.find((d) => d.tipo === 'PERMIT_ISSUED_EXPIRADO').resolucao,
      /não apagar histórico/i
    );
  });
});
