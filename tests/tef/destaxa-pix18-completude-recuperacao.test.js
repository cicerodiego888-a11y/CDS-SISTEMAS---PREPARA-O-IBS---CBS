'use strict';

/**
 * DESTAXA-PIX-18 — completude da consulta PIX (fixtures; sem DLL / sem escrita DB oficial).
 */
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pix18-ciclo-'));
process.env.CDS_TEF_PIX_CICLO_DIR = tmp;

const consulta = require('../../backend/services/tef/destaxa/destaxaPixRecuperacaoConsulta');
const bootstrap = require('../../backend/services/tef/destaxa/destaxaPixCicloBootstrap');
const ciclo = require('../../backend/services/tef/destaxa/destaxaPixCicloAutomacao');

/** Simula DB com >200 PIX: 1 pendente antiga + 250 resolvidas novas + tipos variados. */
function criarUniversoPix() {
  const rows = [];
  rows.push({
    id: 1,
    status: 'pendente',
    tipo: 'pix_tef',
    nsu: null,
    venda_id: 9001
  });
  rows.push({
    id: 2,
    status: 'inconclusivo',
    tipo: 'PIX',
    nsu: null
  });
  rows.push({
    id: 3,
    status: 'timeout',
    tipo: 'pix',
    nsu: null
  });
  for (let i = 4; i <= 253; i += 1) {
    rows.push({
      id: i,
      status: 'aprovado',
      tipo: i % 2 === 0 ? 'pix_tef' : 'pagamento_pix',
      nsu: `NSU-${i}`
    });
  }
  rows.push({
    id: 254,
    status: 'aprovado',
    tipo: 'Pix',
    nsu: 'NSU-254'
  });
  rows.push({
    id: 255,
    status: 'aprovado',
    tipo: 'pix_tef',
    nsu: null
  });
  rows.push({
    id: 256,
    status: 'negado',
    tipo: 'pix-tef',
    nsu: null
  });
  return rows;
}

function fnPaginaSobreUniverso(universo) {
  return ({ afterId, pageSize, escopo }) => {
    const abertos = new Set(consulta.STATUS_PIX_ABERTOS_INCONCLUSIVOS);
    const resolvidos = new Set(consulta.STATUS_PIX_RESOLVIDOS);
    let filtrados = universo.filter((r) => consulta.ehTipoPix(r.tipo) && Number(r.id) > Number(afterId || 0));
    if (escopo === 'abertas') {
      filtrados = filtrados.filter((r) => abertos.has(String(r.status || '').toLowerCase()));
    } else if (escopo === 'resolvidas') {
      filtrados = filtrados.filter((r) => resolvidos.has(String(r.status || '').toLowerCase()));
    }
    filtrados.sort((a, b) => a.id - b.id);
    return filtrados.slice(0, pageSize);
  };
}

describe('DESTAXA-PIX-18 — completude da recuperação PIX', () => {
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

  it('1) PIX pendente antiga sobrevive a >200 resolvidas mais novas', async () => {
    const universo = criarUniversoPix();
    const r = await consulta.coletarTodasPaginasPix({
      fnPagina: fnPaginaSobreUniverso(universo),
      pageSize: 50
    });
    assert.ok(r.linhas.some((x) => x.id === 1 && x.status === 'pendente'));
    assert.ok(r.meta.limitAntigo200Removido);
    assert.ok(r.linhas.length > 200);
  });

  it('2) PIX UNKNOWN/inconclusivo/timeout antigo incluído', async () => {
    const universo = criarUniversoPix();
    const r = await consulta.coletarTodasPaginasPix({
      fnPagina: fnPaginaSobreUniverso(universo),
      pageSize: 40,
      escopos: ['abertas']
    });
    assert.ok(r.linhas.some((x) => x.id === 2 && x.status === 'inconclusivo'));
    assert.ok(r.linhas.some((x) => x.id === 3 && x.status === 'timeout'));
  });

  it('3) PIX aprovado com NSU presente', async () => {
    const universo = criarUniversoPix();
    const r = await consulta.coletarTodasPaginasPix({
      fnPagina: fnPaginaSobreUniverso(universo),
      pageSize: 100
    });
    const a = r.linhas.find((x) => x.id === 254);
    assert.equal(a.nsu, 'NSU-254');
    assert.equal(a.status, 'aprovado');
  });

  it('4) PIX sem NSU (aprovado e pendente) preservados', async () => {
    const universo = criarUniversoPix();
    const r = await consulta.coletarTodasPaginasPix({
      fnPagina: fnPaginaSobreUniverso(universo),
      pageSize: 80
    });
    assert.ok(r.linhas.some((x) => x.id === 1 && x.nsu == null));
    assert.ok(r.linhas.some((x) => x.id === 255 && x.nsu == null && x.status === 'aprovado'));
  });

  it('5) tipos PIX com diferentes representações', () => {
    for (const t of ['pix', 'pix_tef', 'PIX', 'Pix', 'pagamento_pix', 'pix-tef']) {
      assert.equal(consulta.ehTipoPix(t), true, t);
    }
    assert.equal(consulta.ehTipoPix('cartao_debito'), false);
    const contrato = consulta.contratoConsultaPixRecuperacao();
    assert.ok(contrato.tipoRepresentacoesConhecidas.includes('pix_tef'));
    assert.match(contrato.predTipo, /LIKE '%pix%'/);
    assert.equal(contrato.somenteSelect, true);
  });

  it('6) paginação sem duplicidade', async () => {
    const universo = criarUniversoPix();
    const r = await consulta.coletarTodasPaginasPix({
      fnPagina: fnPaginaSobreUniverso(universo),
      pageSize: 30
    });
    const ids = r.linhas.map((x) => x.id);
    assert.equal(new Set(ids).size, ids.length);
    for (let i = 1; i < ids.length; i += 1) {
      assert.ok(ids[i] > ids[i - 1]);
    }
    assert.ok(r.meta.totalPaginas >= 2);
  });

  it('7) recuperação repetida idempotente via bootstrap', async () => {
    const universo = criarUniversoPix();
    const deps = {
      listarPix: async () => {
        const c = await consulta.coletarTodasPaginasPix({
          fnPagina: fnPaginaSobreUniverso(universo),
          pageSize: 60
        });
        const linhas = c.linhas;
        linhas._metaConsultaPix = c.meta;
        return linhas;
      },
      lerLedger: () => ({ sessao: { slots: {}, permits: [] } })
    };
    const a = await bootstrap.bootstrapRecuperacaoCicloPix(deps);
    const b = await bootstrap.bootstrapRecuperacaoCicloPix(deps);
    assert.equal(a.select.escrita, false);
    assert.equal(a.seguranca.comandosFinanceiros, 0);
    assert.equal(b.seguranca.txStart, false);
    assert.equal(ciclo.lerEstadoCiclo().operacoes['1'].estado, ciclo.ESTADOS_CICLO.RECONCILIACAO_PENDENTE);
    assert.equal(ciclo.lerEstadoCiclo().operacoes['254'].estado, ciclo.ESTADOS_CICLO.APROVADO);
    assert.equal(ciclo.lerEstadoCiclo().operacoes['254'].nsu, 'NSU-254');
  });

  it('8) preservação de registros históricos no merge', () => {
    const pages = [
      [{ id: 1, status: 'pendente' }, { id: 2, status: 'aprovado' }],
      [{ id: 2, status: 'aprovado' }, { id: 3, status: 'inconclusivo' }],
      [{ id: 1, status: 'pendente' }]
    ];
    const m = consulta.mesclarPaginasSemDuplicidade(pages);
    assert.deepEqual(m.map((x) => x.id), [1, 2, 3]);
  });

  it('9) SQL página usa id ASC e cursor — sem ORDER BY id DESC LIMIT 200 único', () => {
    const { sql, params } = consulta.montarSqlPaginaPix({
      escopo: 'abertas',
      afterId: 10,
      pageSize: 50
    });
    assert.match(sql, /id > \?/);
    assert.match(sql, /ORDER BY id ASC/i);
    assert.match(sql, /LIMIT 50/);
    assert.doesNotMatch(sql, /ORDER BY id DESC/i);
    assert.deepEqual(params, [10]);
    assert.match(sql, /pendente/);
    assert.match(sql, /inconclusivo/);
  });

  it('10) LIMIT 200 legado removido do repository de recuperação', () => {
    const src = fs.readFileSync(
      path.join(__dirname, '../../backend/services/tef/tefRepository.js'),
      'utf8'
    );
    const bloco = src.slice(
      src.indexOf('DESTAXA-PIX-18 — SELECT completo paginado'),
      src.indexOf('function listarIdsTransacoesComTentativaReconciliacao')
    );
    assert.match(bloco, /DESTAXA-PIX-18/);
    assert.match(bloco, /coletarTodasPaginasPix/);
    assert.doesNotMatch(bloco, /ORDER BY id DESC\s*LIMIT 200/);
  });

  it('11) zero escrita — contrato e bootstrap', async () => {
    const c = consulta.contratoConsultaPixRecuperacao();
    assert.ok(c.proibido.includes('UPDATE'));
    const r = await bootstrap.bootstrapRecuperacaoCicloPix({
      listarPix: async () => [],
      lerLedger: () => ({ _ledgerAusente: true })
    });
    assert.equal(r.select.somenteLeitura, true);
    assert.equal(r.select.escrita, false);
    assert.equal(r.ledger.mutado, false);
    assert.equal(r.seguranca.escritaBancoOficial, false);
    assert.equal(r.seguranca.finalize9, false);
    assert.equal(r.seguranca.consumoPermit, false);
  });

  it('12) simula falha do LIMIT 200 DESC — pendente id=1 sumiria', async () => {
    const universo = criarUniversoPix();
    const legado = [...universo].sort((a, b) => b.id - a.id).slice(0, 200);
    assert.equal(legado.some((x) => x.id === 1), false, 'legado omitiria pendente antiga');
    const completo = await consulta.coletarTodasPaginasPix({
      fnPagina: fnPaginaSobreUniverso(universo),
      pageSize: 200
    });
    assert.equal(completo.linhas.some((x) => x.id === 1), true);
  });
});
