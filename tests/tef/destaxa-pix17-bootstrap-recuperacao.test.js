'use strict';

/**
 * DESTAXA-PIX-17 — bootstrap recuperação ciclo PIX (fixtures; sem DLL / sem escrita DB oficial).
 */
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pix17-ciclo-'));
process.env.CDS_TEF_PIX_CICLO_DIR = tmp;

const ciclo = require('../../backend/services/tef/destaxa/destaxaPixCicloAutomacao');
const bootstrap = require('../../backend/services/tef/destaxa/destaxaPixCicloBootstrap');

function limpar() {
  const p = ciclo.caminhoEstadoCiclo();
  try { if (fs.existsSync(p)) fs.unlinkSync(p); } catch (_) { /* ignore */ }
  try {
    fs.readdirSync(tmp).forEach((f) => {
      if (/\.(bak|tmp|lock)$/.test(f) || f.startsWith('.pix17')) {
        try { fs.unlinkSync(path.join(tmp, f)); } catch (__) { /* ignore */ }
      }
    });
  } catch (_) { /* ignore */ }
}

describe('DESTAXA-PIX-17 — bootstrap recuperação ciclo PIX', () => {
  before(() => {
    process.env.CDS_TEF_PIX_CICLO_DIR = tmp;
  });

  beforeEach(() => {
    process.env.CDS_TEF_PIX_CICLO_DIR = tmp;
    limpar();
  });

  after(() => {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  });

  it('1) configuração caminho compartilhado proposta (ProgramData) sem mudar default', () => {
    const proposto = ciclo.proporCaminhoCompartilhadoCiclo();
    assert.match(proposto, /MercantilFiscal[\\/]+tef[\\/]+pix-ciclo/);
    const prev = process.env.CDS_TEF_PIX_CICLO_DIR;
    const flag = process.env.CDS_TEF_PIX_CICLO_USE_PROGRAMDATA;
    delete process.env.CDS_TEF_PIX_CICLO_DIR;
    delete process.env.CDS_TEF_PIX_CICLO_USE_PROGRAMDATA;
    const compat = ciclo.resolverDirCicloPix();
    process.env.CDS_TEF_PIX_CICLO_DIR = prev;
    if (flag != null) process.env.CDS_TEF_PIX_CICLO_USE_PROGRAMDATA = flag;
    else delete process.env.CDS_TEF_PIX_CICLO_USE_PROGRAMDATA;
    assert.equal(compat.modo, 'LOCALAPPDATA_COMPAT');
    assert.equal(compat.compartilhado, false);
  });

  it('2) CDS_TEF_PIX_CICLO_DIR e flag ProgramData resolvem path compartilhado', () => {
    assert.equal(ciclo.resolverDirCicloPix().modo, 'OVERRIDE_ENV');
    const prev = process.env.CDS_TEF_PIX_CICLO_DIR;
    delete process.env.CDS_TEF_PIX_CICLO_DIR;
    process.env.CDS_TEF_PIX_CICLO_USE_PROGRAMDATA = '1';
    const prog = ciclo.resolverDirCicloPix();
    delete process.env.CDS_TEF_PIX_CICLO_USE_PROGRAMDATA;
    process.env.CDS_TEF_PIX_CICLO_DIR = prev;
    assert.equal(prog.modo, 'PROGRAMDATA');
    assert.equal(prog.compartilhado, true);
  });

  it('3) dois usuários Windows — risco diagnosticado no modo compat', () => {
    const prev = process.env.CDS_TEF_PIX_CICLO_DIR;
    delete process.env.CDS_TEF_PIX_CICLO_DIR;
    delete process.env.CDS_TEF_PIX_CICLO_USE_PROGRAMDATA;
    const diag = ciclo.diagnosticarPersistenciaCiclo();
    process.env.CDS_TEF_PIX_CICLO_DIR = prev;
    assert.equal(diag.riscoMultiUserWindows, true);
    assert.ok(diag.caminhoCompartilhadoProposto);
  });

  it('4) dois processos — lock serializa bootstrap/gravação', () => {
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
    assert.equal(erro && erro.codigo, 'CICLO_CONCORRENCIA');
  });

  it('5) reinicialização durante PIX — bootstrap sem TX_START/FINALIZE(9)', async () => {
    ciclo.registrarTransicaoCiclo({
      transacaoId: '901',
      de: ciclo.ESTADOS_CICLO.PENDENTE,
      para: ciclo.ESTADOS_CICLO.UNKNOWN,
      motivo: 'mid-pix'
    });
    const r = await bootstrap.bootstrapRecuperacaoCicloPix({
      listarPix: async () => [{ id: 901, status: 'pendente', tipo: 'pix_tef', nsu: null }],
      lerLedger: () => ({
        sessao: {
          slots: { 'TEF27-PIX': { slotId: 'TEF27-PIX', estado: 'PAGAMENTO_EM_CURSO', tefTransacaoId: 901 } },
          permits: [{ id: 'p901', status: 'CONSUMED', slotId: 'TEF27-PIX', transacaoId: 901 }]
        }
      })
    });
    assert.equal(r.seguranca.comandosFinanceiros, 0);
    assert.equal(r.seguranca.txStart, false);
    assert.equal(r.seguranca.finalize9, false);
    assert.equal(r.seguranca.consumoPermit, false);
    assert.equal(r.select.somenteLeitura, true);
    assert.equal(r.ledger.mutado, false);
  });

  it('6) JSON ausente — rebuild a partir do SELECT', async () => {
    process.env.CDS_TEF_PIX_CICLO_DIR = tmp;
    limpar();
    assert.equal(fs.existsSync(ciclo.caminhoEstadoCiclo()), false);
    const r = await bootstrap.bootstrapRecuperacaoCicloPix({
      listarPix: async () => [
        { id: 10, status: 'aprovado', tipo: 'pix', nsu: 'N10' },
        { id: 11, status: 'pendente', tipo: 'pix_tef', nsu: null }
      ],
      lerLedger: () => ({ sessao: { slots: {}, permits: [] } })
    });
    assert.equal(r.cacheAntes.ausente, true);
    assert.equal(r.rebuild.ok, true);
    assert.equal(r.rebuild.escreveuBancoOficial, false);
    const store = ciclo.lerEstadoCiclo();
    assert.equal(store.operacoes['10'].estado, ciclo.ESTADOS_CICLO.APROVADO);
    assert.equal(store.operacoes['10'].nsu, 'N10');
    assert.equal(store.operacoes['11'].estado, ciclo.ESTADOS_CICLO.RECONCILIACAO_PENDENTE);
  });

  it('7) JSON corrompido — backup + bloqueio nova cobrança', async () => {
    fs.writeFileSync(ciclo.caminhoEstadoCiclo(), '@@@', 'utf8');
    const r = await bootstrap.bootstrapRecuperacaoCicloPix({
      listarPix: async () => [{ id: 3, status: 'pendente', tipo: 'pix_tef' }],
      lerLedger: () => ({ _ledgerAusente: true })
    });
    assert.equal(r.cacheAntes.corrompido, true);
    assert.equal(r.seguranca.cacheCorrompidoBloqueiaNovaCobranca, true);
    assert.equal(r.seguranca.bloquearNovaCobranca, true);
  });

  it('8) divergência DB × ledger × cache registrada', async () => {
    ciclo.registrarTransicaoCiclo({
      transacaoId: '50',
      de: ciclo.ESTADOS_CICLO.PENDENTE,
      para: ciclo.ESTADOS_CICLO.UNKNOWN,
      motivo: 'stale'
    });
    const r = await bootstrap.bootstrapRecuperacaoCicloPix({
      listarPix: async () => [{ id: 50, status: 'aprovado', tipo: 'pix', nsu: 'OK50' }],
      lerLedger: () => ({
        sessao: {
          slots: { 'TEF27-PIX': { slotId: 'TEF27-PIX', estado: 'CONCLUIDO' } },
          permits: [{ id: 'px', status: 'CONSUMED', transacaoId: 50, slotId: 'TEF27-PIX' }]
        }
      })
    });
    assert.ok(r.divergencias.total >= 1);
    assert.ok(r.divergencias.divergencias.some((d) => d.tipo === 'DB_APROVADO_CICLO_BLOQUEANDO'));
    // após rebuild, SoT financeira vence
    assert.equal(ciclo.lerEstadoCiclo().operacoes['50'].estado, ciclo.ESTADOS_CICLO.APROVADO);
  });

  it('9) concorrência leitura/gravação — atomic + lock preservados', async () => {
    const info = bootstrap.garantirDirCicloComPermissao();
    assert.equal(info.leituraEscritaOk, true);
    assert.equal(ciclo.diagnosticarPersistenciaCiclo().atomicWrite, true);
    assert.equal(ciclo.diagnosticarPersistenciaCiclo().fileLock, true);
  });

  it('10) recuperação repetida idempotente + zero comandos financeiros', async () => {
    const deps = {
      listarPix: async () => [{ id: 70, status: 'negado', tipo: 'pix_tef' }],
      lerLedger: () => ({ sessao: { slots: {}, permits: [] } })
    };
    const a = await bootstrap.bootstrapRecuperacaoCicloPix(deps);
    const b = await bootstrap.bootstrapRecuperacaoCicloPix(deps);
    assert.equal(a.seguranca.comandosFinanceiros, 0);
    assert.equal(b.seguranca.comandosFinanceiros, 0);
    assert.equal(ciclo.lerEstadoCiclo().operacoes['70'].estado, ciclo.ESTADOS_CICLO.NEGADO);
  });

  it('11) evidência SELECT somente leitura no repository', () => {
    const src = fs.readFileSync(
      path.join(__dirname, '../../backend/services/tef/tefRepository.js'),
      'utf8'
    );
    assert.match(src, /listarTransacoesPixParaRecuperacaoCiclo/);
    assert.match(src, /listarTransacoesPixPaginaParaRecuperacaoCiclo/);
    const bloco = src.slice(
      src.indexOf('function listarTransacoesPixPaginaParaRecuperacaoCiclo'),
      src.indexOf('function listarIdsTransacoesComTentativaReconciliacao')
    );
    assert.doesNotMatch(bloco, /\b(UPDATE|INSERT|DELETE)\s+(INTO|FROM|tef_)/i);
    const consultaSrc = fs.readFileSync(
      path.join(__dirname, '../../backend/services/tef/destaxa/destaxaPixRecuperacaoConsulta.js'),
      'utf8'
    );
    assert.match(consultaSrc, /SELECT id, status, nsu, autorizacao/);
    assert.match(consultaSrc, /LIKE '%pix%'/);
  });

  it('12) TefManager.garantirRecuperacao chama bootstrap PIX-17', () => {
    const src = fs.readFileSync(
      path.join(__dirname, '../../backend/services/tef/TefManager.js'),
      'utf8'
    );
    assert.match(src, /bootstrapRecuperacaoCicloPix/);
    assert.match(src, /DESTAXA-PIX-17/);
  });

  it('13) ledger CONSUMED prevalece — política local não reutiliza', async () => {
    const r = await bootstrap.bootstrapRecuperacaoCicloPix({
      listarPix: async () => [{ id: 80, status: 'pendente', tipo: 'pix' }],
      lerLedger: () => ({
        sessao: {
          slots: { 'TEF27-PIX': { slotId: 'TEF27-PIX', estado: 'AGUARDANDO_VINCULO' } },
          permits: [{ id: 'c1', status: 'CONSUMED', transacaoId: 80, slotId: 'TEF27-PIX' }]
        }
      })
    });
    const pol = ciclo.avaliarPoliticaPermit({
      statusPermit: 'CONSUMED',
      operacaoAnteriorResolvida: false
    });
    assert.equal(pol.podeConsumir, false);
    assert.equal(r.ledger.mutado, false);
    assert.equal(r.seguranca.consumoPermit, false);
    assert.equal(r.seguranca.revogacaoPermit, false);
  });

  it('14) DB pendente sem ciclo gera bloqueio/reconstrução', async () => {
    const r = await bootstrap.bootstrapRecuperacaoCicloPix({
      listarPix: async () => [{ id: 81, status: 'pendente', tipo: 'pix_tef' }],
      lerLedger: () => ({ sessao: { slots: {}, permits: [] } })
    });
    assert.ok(r.divergencias.divergencias.some((d) => d.tipo === 'TEF_PENDENTE_SEM_CICLO'));
    assert.equal(ciclo.lerEstadoCiclo().operacoes['81'].estado, ciclo.ESTADOS_CICLO.RECONCILIACAO_PENDENTE);
    assert.equal(ciclo.bloquearNovaCobranca(ciclo.ESTADOS_CICLO.RECONCILIACAO_PENDENTE), true);
  });
});
