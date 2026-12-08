'use strict';

/**
 * DESTAXA-PIX-15 — automação ciclo PIX (fixtures; sem DLL / sem banco oficial).
 */
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pix15-ciclo-'));
process.env.CDS_TEF_PIX_CICLO_DIR = tmp;

const ciclo = require('../../backend/services/tef/destaxa/destaxaPixCicloAutomacao');
const abort = require('../../backend/services/tef/destaxa/destaxaPixAbortService');

describe('DESTAXA-PIX-15 — ciclo automação / permits / reconciliação', () => {
  before(() => {
    process.env.CDS_TEF_PIX_CICLO_DIR = tmp;
    abort.limparEstadoAbortTeste();
  });

  after(() => {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) { /* ignore */ }
  });

  it('1) pagamento aprovado na reconciliação preserva NSU e bloqueia nova cobrança', () => {
    const r = ciclo.reconciliarEstadoPix({ nsu: '27199', aprovado: true });
    assert.equal(r.estado, ciclo.ESTADOS_CICLO.APROVADO);
    assert.equal(r.repetirTxStart, false);
    assert.equal(r.podeNovaCobranca, false);
    assert.equal(r.mensagemOperador, 'Pagamento confirmado!');
  });

  it('2) pagamento negado', () => {
    const r = ciclo.reconciliarEstadoPix({ negado: true });
    assert.equal(r.estado, ciclo.ESTADOS_CICLO.NEGADO);
    assert.equal(r.podeNovaCobranca, true);
  });

  it('3) cancelamento confirmado', () => {
    const r = ciclo.reconciliarEstadoPix({ cancelConfirmed: true });
    assert.equal(r.estado, ciclo.ESTADOS_CICLO.CANCELADO_CONFIRMADO);
    assert.equal(r.podeNovaCobranca, true);
  });

  it('4) cancelamento duplicado (abort idempotente)', async () => {
    abort.limparEstadoAbortTeste();
    const exec = async () => ({
      cancelConfirmed: true,
      status: 'cancelado',
      financialState: 'CONFIRMED_CANCELLED',
      dll_chamada: true
    });
    await abort.abortarPixEmAndamento({ transacaoId: 501 }, {
      transacao: { tipo: 'pix_tef', status: 'pendente' },
      executarFinalize9: exec
    });
    const b = await abort.abortarPixEmAndamento({ transacaoId: 501 }, {
      transacao: { tipo: 'pix_tef', status: 'pendente' },
      executarFinalize9: async () => { throw new Error('dup'); }
    });
    assert.equal(b.idempotente, true);
  });

  it('5) corrida aprovação vs cancelamento', () => {
    const c = abort.classificarResultadoAbortPix({
      aprovado: true,
      nsu: '99',
      financialState: 'CONFIRMED_SUCCESS'
    });
    assert.equal(c.estado, abort.ESTADOS_ABORT.PAGAMENTO_APROVADO);
    assert.equal(c.cancelConfirmed, false);
  });

  it('6) timeout ≠ cancelamento', () => {
    const r = ciclo.reconciliarEstadoPix({ timeout: true });
    assert.equal(r.estado, ciclo.ESTADOS_CICLO.TIMEOUT);
    assert.equal(r.timeoutNaoECancelamento, true);
    assert.equal(r.repetirTxStart, false);
  });

  it('7) UNKNOWN bloqueia e não repete TX_START', () => {
    const r = ciclo.reconciliarEstadoPix({ inconclusivo: true, estadoAtual: 'UNKNOWN' });
    assert.equal(r.estado, ciclo.ESTADOS_CICLO.RECONCILIACAO_PENDENTE);
    assert.equal(r.repetirTxStart, false);
    assert.equal(ciclo.bloquearNovaCobranca(r.estado), true);
  });

  it('8) reinicialização recupera pendentes sem comando financeiro', () => {
    ciclo.registrarTransicaoCiclo({
      transacaoId: 'r1',
      de: ciclo.ESTADOS_CICLO.PENDENTE,
      para: ciclo.ESTADOS_CICLO.UNKNOWN,
      motivo: 'teste'
    });
    const rec = ciclo.recuperarOperacoesPendentesPosRestart();
    assert.equal(rec.comandosFinanceiros, 0);
    assert.ok(rec.pendentes.some((p) => p.transacaoId === 'r1' && p.repetirTxStart === false));
  });

  it('9) falha NativeHost → consulta idempotente', () => {
    const r = ciclo.reconciliarEstadoPix({ falhaComunicacao: true });
    assert.equal(r.acaoSegura, 'CONSULTA_IDEMPOTENTE_APENAS');
    assert.equal(r.repetirTxStart, false);
  });

  it('10) permit ISSUED aguarda momento correto', () => {
    const p = ciclo.avaliarPoliticaPermit({
      statusPermit: 'ISSUED',
      slotEstado: 'PRONTO_PAGAMENTO'
    });
    assert.equal(p.podeConsumir, true);
    assert.equal(p.podeEmitirNovo, false);
  });

  it('11) permit CONSUMED nunca reutilizado', () => {
    const p = ciclo.avaliarPoliticaPermit({
      statusPermit: 'CONSUMED',
      operacaoAnteriorResolvida: false
    });
    assert.equal(p.podeConsumir, false);
    assert.equal(p.podeEmitirNovo, false);
    assert.equal(p.acao, 'NAO_REUTILIZAR');
  });

  it('12) permit expirado/bloqueado só emite após resolução', () => {
    const a = ciclo.avaliarPoliticaPermit({ statusPermit: 'EXPIRADO', operacaoAnteriorResolvida: false });
    const b = ciclo.avaliarPoliticaPermit({ statusPermit: 'BLOQUEADO', operacaoAnteriorResolvida: true });
    assert.equal(a.podeEmitirNovo, false);
    assert.equal(b.podeEmitirNovo, true);
  });

  it('13) recuperação de slot pendente via transição RECONCILIACAO', () => {
    const t = ciclo.registrarTransicaoCiclo({
      transacaoId: 'slot-1',
      de: ciclo.ESTADOS_CICLO.TIMEOUT,
      para: ciclo.ESTADOS_CICLO.RECONCILIACAO_PENDENTE,
      motivo: 'recovery'
    });
    assert.equal(t.ok, true);
    assert.equal(ciclo.podeNovaCobranca(t.estado), false);
  });

  it('14) repetição de chamadas idempotente no ciclo', () => {
    const a = ciclo.registrarTransicaoCiclo({
      transacaoId: 'idemp',
      de: ciclo.ESTADOS_CICLO.PENDENTE,
      para: ciclo.ESTADOS_CICLO.PREPARANDO,
      motivo: 'prep'
    });
    const b = ciclo.registrarTransicaoCiclo({
      transacaoId: 'idemp',
      de: ciclo.ESTADOS_CICLO.PREPARANDO,
      para: ciclo.ESTADOS_CICLO.PREPARANDO,
      motivo: 'prep'
    });
    assert.equal(a.ok, true);
    assert.equal(b.idempotente, true);
  });

  it('15) nova cobrança só após encerramento confirmado', () => {
    assert.equal(ciclo.podeNovaCobranca(ciclo.ESTADOS_CICLO.CANCELADO_CONFIRMADO), true);
    assert.equal(ciclo.podeNovaCobranca(ciclo.ESTADOS_CICLO.ENCERRADO), true);
    assert.equal(ciclo.podeNovaCobranca(ciclo.ESTADOS_CICLO.UNKNOWN), false);
  });

  it('16) bloqueio UNKNOWN', () => {
    assert.equal(ciclo.bloquearNovaCobranca(ciclo.ESTADOS_CICLO.UNKNOWN), true);
    assert.equal(ciclo.bloquearNovaCobranca(ciclo.ESTADOS_CICLO.RECONCILIACAO_PENDENTE), true);
  });

  it('17) regressão débito/crédito — abort só PIX', () => {
    assert.equal(abort.ehTipoPix('cartao_debito'), false);
    assert.equal(abort.ehTipoPix('cartao_credito'), false);
    assert.equal(abort.ehTipoPix('pix_tef'), true);
  });

  it('18) sanitização de mensagens técnicas do operador', () => {
    const s = ciclo.sanitizarMensagemOperador(
      'Operação anterior em TEF27-PIX precisa ser reconciliada (estado=AGUARDANDO_VINCULO, permit=CONSUMED)'
    );
    assert.equal(s, ciclo.MENSAGENS_OPERADOR.VERIFICANDO);
    assert.doesNotMatch(s, /TEF27|CONSUMED|permit=/i);
  });

  it('política não apaga histórico / não altera financeiro retroativo', () => {
    assert.equal(ciclo.PERMIT_POLITICA.nuncaApagarHistorico, true);
    assert.equal(ciclo.PERMIT_POLITICA.nuncaAlterarEstadoFinanceiroRetroativo, true);
    assert.equal(ciclo.PERMIT_POLITICA.nuncaReutilizarConsumido, true);
  });

  it('mensagens PDV homologação sem jargão de slot/permit', () => {
    const src = fs.readFileSync(
      path.join(__dirname, '../../frontend/pdv/js/pdvTef28Homologacao.js'),
      'utf8'
    );
    assert.match(src, /Verificando pagamento anterior/);
    assert.match(src, /Preparando pagamento PIX/);
    assert.doesNotMatch(src, /mensagemSlotInconclusivo[\s\S]{0,200}TEF27-PIX precisa ser reconciliada/);
  });
});
