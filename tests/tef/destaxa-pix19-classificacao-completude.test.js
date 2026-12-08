'use strict';

/**
 * DESTAXA-PIX-19 — classificação financeira + limite de paginação (fixtures; sem DB oficial).
 */
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pix19-ciclo-'));
process.env.CDS_TEF_PIX_CICLO_DIR = tmp;

const consulta = require('../../backend/services/tef/destaxa/destaxaPixRecuperacaoConsulta');
const ciclo = require('../../backend/services/tef/destaxa/destaxaPixCicloAutomacao');
const bootstrap = require('../../backend/services/tef/destaxa/destaxaPixCicloBootstrap');

describe('DESTAXA-PIX-19 — classificação e completude PIX', () => {
  before(() => {
    process.env.CDS_TEF_PIX_CICLO_DIR = tmp;
  });

  beforeEach(() => {
    try {
      const p = ciclo.caminhoEstadoCiclo();
      if (fs.existsSync(p)) fs.unlinkSync(p);
    } catch (_) { /* ignore */ }
  });

  after(() => {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  });

  it('1) cataloga todos os estados financeiros do Bloco A', () => {
    const estados = [
      'pendente', 'pending', 'processando', 'iniciada', 'em_curso',
      'aguardando_pagamento', 'timeout', 'inconclusivo', 'unknown',
      'erro', 'error', 'aprovado', 'negado', 'cancelado', 'nao_realizada'
    ];
    for (const s of estados) {
      const c = consulta.CLASSIFICACAO_ESTADOS_PIX[s];
      assert.ok(c, s);
      assert.ok(c.significado);
      assert.ok(c.evidenciaTerminal);
      assert.equal(typeof c.exigeReconciliacao, 'boolean');
      assert.equal(typeof c.podeNovaCobranca, 'boolean');
    }
    assert.equal(consulta.CLASSIFICACAO_ESTADOS_PIX.nao_realizada.naoPresumirAusenciaPagamento, true);
  });

  it('2) nao_realizada com evidência conclusiva de inexistência', () => {
    const c = consulta.classificarEstadoFinanceiroPix({
      status: 'nao_realizada',
      financialState: 'INEXISTENT',
      evidenciaInexistenciaConclusiva: true
    });
    assert.equal(c.terminal, true);
    assert.equal(c.podeNovaCobranca, true);
    assert.equal(c.inexistenciaConclusiva, true);
    assert.equal(c.cicloEstado, 'NEGADO');
    assert.equal(ciclo.derivarEstadoDeOficial({
      statusTef: 'nao_realizada',
      evidenciaInexistenciaConclusiva: true,
      financialState: 'INEXISTENT'
    }), ciclo.ESTADOS_CICLO.NEGADO);
  });

  it('3) nao_realizada sem evidência financeira — não presume ausência / não libera cobrança', () => {
    const c = consulta.classificarEstadoFinanceiroPix({ status: 'nao_realizada' });
    assert.equal(c.terminal, false);
    assert.equal(c.podeNovaCobranca, false);
    assert.equal(c.exigeReconciliacao, true);
    assert.equal(c.evidenciaFinanceira, false);
    assert.match(c.mensagem, /não liberar nova cobrança/i);
    assert.equal(
      ciclo.derivarEstadoDeOficial({ statusTef: 'nao_realizada' }),
      ciclo.ESTADOS_CICLO.RECONCILIACAO_PENDENTE
    );
  });

  it('3b) nao_realizada com NSU — conflito, bloqueio', () => {
    const c = consulta.classificarEstadoFinanceiroPix({
      status: 'nao_realizada',
      nsu: 'NSU-X'
    });
    assert.equal(c.conflito, 'NAO_REALIZADA_COM_NSU_OU_AUTORIZACAO');
    assert.equal(c.podeNovaCobranca, false);
    assert.equal(c.cicloEstado, 'RECONCILIACAO_PENDENTE');
  });

  it('4) UNKNOWN antigo permanece inconclusivo', () => {
    const c = consulta.classificarEstadoFinanceiroPix({ status: 'unknown' });
    assert.equal(c.cicloEstado, 'UNKNOWN');
    assert.equal(c.podeNovaCobranca, false);
    assert.equal(c.terminal, false);
    assert.equal(
      ciclo.derivarEstadoDeOficial({ statusTef: 'unknown' }),
      ciclo.ESTADOS_CICLO.UNKNOWN
    );
  });

  it('5) timeout antigo ≠ cancelamento / ≠ resolvido', () => {
    const c = consulta.classificarEstadoFinanceiroPix({ status: 'timeout' });
    assert.equal(c.cicloEstado, 'TIMEOUT');
    assert.equal(c.podeNovaCobranca, false);
    assert.notEqual(c.cicloEstado, 'CANCELADO_CONFIRMADO');
    assert.equal(
      ciclo.derivarEstadoDeOficial({ statusTef: 'timeout' }),
      ciclo.ESTADOS_CICLO.TIMEOUT
    );
  });

  it('6) limite de páginas atingido sinaliza consulta incompleta', async () => {
    const universo = [];
    for (let i = 1; i <= 25; i += 1) {
      universo.push({ id: i, status: 'pendente', tipo: 'pix_tef', nsu: null });
    }
    const fnPagina = ({ afterId, pageSize, escopo }) => {
      if (escopo === 'resolvidas') return [];
      return universo
        .filter((r) => r.id > afterId)
        .sort((a, b) => a.id - b.id)
        .slice(0, pageSize);
    };
    const r = await consulta.coletarTodasPaginasPix({
      fnPagina,
      pageSize: 5,
      maxPaginas: 2,
      escopos: ['abertas', 'resolvidas']
    });
    assert.equal(r.meta.consultaIncompleta, true);
    assert.equal(r.meta.recuperacaoConcluida, false);
    assert.equal(r.meta.totalPaginas >= 2, true);
    assert.ok(r.meta.ultimoCursorProcessado > 0);
    assert.ok(r.meta.escopos.some((e) => e.maxPaginasAtingido === true));
    // não pegou todos os 25
    assert.ok(r.linhas.length < 25);
  });

  it('7) recuperação incompleta no bootstrap — não concluída + bloqueio', async () => {
    const r = await bootstrap.bootstrapRecuperacaoCicloPix({
      listarPix: async () => {
        const linhas = [{ id: 1, status: 'pendente', tipo: 'pix' }];
        linhas._metaConsultaPix = {
          consultaIncompleta: true,
          recuperacaoConcluida: false,
          totalPaginas: 3,
          ultimoCursorProcessado: 500,
          pageSize: 200
        };
        return linhas;
      },
      lerLedger: () => ({ _ledgerAusente: true })
    });
    assert.equal(r.select.consultaIncompleta, true);
    assert.equal(r.select.recuperacaoConcluida, false);
    assert.equal(r.recovery.recuperacaoConcluida, false);
    assert.equal(r.seguranca.bloquearNovaCobranca, true);
    assert.equal(r.seguranca.consultaIncompletaBloqueiaNovaCobranca, true);
    assert.equal(r.rebuild.codigo, 'CONSULTA_PIX_INCOMPLETA');
    assert.equal(r.rebuild.escreveuBancoOficial, false);
    assert.equal(r.select.ultimoCursorProcessado, 500);
    assert.equal(r.select.totalPaginas, 3);
  });

  it('8) repetição idempotente com classificação nao_realizada sensível', async () => {
    const deps = {
      listarPix: async () => [{ id: 40, status: 'nao_realizada', tipo: 'pix_tef', nsu: null }],
      lerLedger: () => ({ sessao: { slots: {}, permits: [] } })
    };
    const a = await bootstrap.bootstrapRecuperacaoCicloPix(deps);
    const b = await bootstrap.bootstrapRecuperacaoCicloPix(deps);
    assert.equal(a.seguranca.comandosFinanceiros, 0);
    assert.equal(b.seguranca.comandosFinanceiros, 0);
    assert.equal(
      ciclo.lerEstadoCiclo().operacoes['40'].estado,
      ciclo.ESTADOS_CICLO.RECONCILIACAO_PENDENTE
    );
  });

  it('9) paginação completa ainda marca recuperacaoConcluida', async () => {
    const r = await consulta.coletarTodasPaginasPix({
      fnPagina: ({ afterId, pageSize, escopo }) => {
        if (escopo === 'resolvidas') return [];
        const all = [
          { id: 1, status: 'timeout', tipo: 'pix' },
          { id: 2, status: 'unknown', tipo: 'pix_tef' }
        ];
        return all.filter((x) => x.id > afterId).slice(0, pageSize);
      },
      pageSize: 10,
      maxPaginas: 2
    });
    assert.equal(r.meta.consultaIncompleta, false);
    assert.equal(r.meta.recuperacaoConcluida, true);
  });

  it('10) contrato PIX-19 documenta nao_realizada e incompleta', () => {
    const c = consulta.contratoConsultaPixRecuperacao();
    assert.match(c.notaNaoRealizada, /não presume/i);
    assert.equal(c.paginacao.incompletaNaoERecuperacaoConcluida, true);
    assert.ok(c.classificacaoEstados.nao_realizada);
  });
});
