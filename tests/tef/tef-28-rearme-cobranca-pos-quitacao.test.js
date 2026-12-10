'use strict';

/**
 * TEF-28 — rearme de cobrança após quitação confirmada (débito/crédito/PIX).
 * Sem DLL / TX_START.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { describe, it, before, after, beforeEach } = require('node:test');

process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';

const tef28 = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
const { REAL_TRANSACTION_ENV } = require('../../backend/services/tef/destaxa/destaxaConstantes');

const LEDGER = path.join(os.tmpdir(), `cds-tef28-rearme-${process.pid}-${Date.now()}.json`);
const FRASE = tef28.FRASE_CONFIRMACAO_ATIVACAO;
const PDV_HELPER = path.join(__dirname, '../../frontend/pdv/js/pdvTef28Homologacao.js');
const ROTA = path.join(__dirname, '../../backend/rotas/tef.js');

function bootstrapSessao() {
  try { fs.unlinkSync(LEDGER); } catch (_) { /* ignore */ }
  try { fs.unlinkSync(`${LEDGER}.lock`); } catch (_) { /* ignore */ }
  const auth = tef28.emitirAutorizacaoInternaInicializacaoLedgerTef28();
  const ini = tef28.inicializarLedgerTef28Legitimo({
    autorizacaoInterna: auth,
    confirmacao_operador: true,
    frase_confirmacao: FRASE,
    usuarioId: 1,
    usuarioNome: 'tester-rearme'
  });
  assert.strictEqual(ini.ok, true, ini.mensagem || ini.codigo);
  assert.strictEqual(ini.sessao && ini.sessao.ativa, true);
  return ini;
}

function marcarQuitadoCartao(slotId, vendaId, tefId) {
  const snap = tef28.lerLedgerSnapshotReadOnly();
  const ledgerPath = tef28.obterCaminhoLedger();
  const slot = snap.sessao.slots[slotId];
  slot.estado = tef28.ESTADOS_SLOT.PRONTO_REVERSAO;
  slot.vendaId = vendaId;
  slot.tefTransacaoId = tefId;
  slot.fases.PAGAMENTO.status = tef28.ESTADOS_PERMIT.CONSUMED;
  slot.fases.PAGAMENTO.consumidoEm = new Date().toISOString();
  slot.fases.PAGAMENTO.resultado = 'CONFIRMADO';
  slot.fases.PAGAMENTO.resultadoEm = new Date().toISOString();
  fs.writeFileSync(ledgerPath, JSON.stringify(snap, null, 2), 'utf8');
}

describe('TEF-28 rearme cobrança pós-quitação', () => {
  before(() => {
    process.env[REAL_TRANSACTION_ENV] = '0';
    tef28.configurarCaminhoLedgerParaTeste(LEDGER);
  });

  after(() => {
    tef28.limparCaminhoLedgerDeTeste();
    try { fs.unlinkSync(LEDGER); } catch (_) { /* ignore */ }
    try { fs.unlinkSync(`${LEDGER}.lock`); } catch (_) { /* ignore */ }
  });

  beforeEach(() => {
    process.env[REAL_TRANSACTION_ENV] = '0';
    bootstrapSessao();
  });

  it('evidência estática: rota + PDV auto-rearme', () => {
    const helper = fs.readFileSync(PDV_HELPER, 'utf8');
    const rota = fs.readFileSync(ROTA, 'utf8');
    assert.match(rota, /homologacao-tef28\/rearmar-cobranca-slot/);
    assert.match(helper, /rearmar-cobranca-slot/);
    assert.match(helper, /slotElegivelRearmeLocal/);
    assert.match(helper, /PDV_REARME_AUTO_POS_QUITACAO/);
    assert.doesNotMatch(
      helper,
      /permitStatus === 'CONSUMED'[\s\S]{0,80}Verificando pagamento anterior/
    );
  });

  it('débito PRONTO_REVERSAO+CONFIRMADO: rearme gera permit ISSUED novo', () => {
    marcarQuitadoCartao('TEF27-DEBITO', 32, 15);
    assert.strictEqual(
      tef28.slotElegivelRearmeCobrancaAposQuitacao(
        tef28.lerLedgerSnapshotReadOnly().sessao.slots['TEF27-DEBITO']
      ),
      true
    );
    const permitAntes = tef28.lerLedgerSnapshotReadOnly()
      .sessao.slots['TEF27-DEBITO'].fases.PAGAMENTO.permitId;
    const out = tef28.rearmarCobrancaSlotAposQuitacaoTef28({
      slot_id: 'TEF27-DEBITO',
      confirmacao_manual_operador: true,
      motivo: 'TESTE_REARME_DEBITO'
    });
    assert.strictEqual(out.ok, true, out.mensagem || out.codigo);
    assert.strictEqual(out.slot.estado, 'AGUARDANDO_VINCULO');
    assert.strictEqual(out.slot.vendaId, null);
    assert.strictEqual(out.slot.fases.PAGAMENTO.status, 'ISSUED');
    assert.notStrictEqual(out.slot.fases.PAGAMENTO.permitId, permitAntes);
    assert.strictEqual(out.cobrancaArquivada.vendaId, 32);
    assert.strictEqual(out.cobrancaArquivada.tefTransacaoId, 15);
    assert.ok(Array.isArray(out.slot.historicoCobrancas));
    assert.strictEqual(out.slot.historicoCobrancas.length, 1);
  });

  it('PIX PRONTO_REVERSAO+CONFIRMADO (sem devolução): rearme gera permit ISSUED novo', () => {
    const snap = tef28.lerLedgerSnapshotReadOnly();
    const ledgerPath = tef28.obterCaminhoLedger();
    const slot = snap.sessao.slots['TEF27-PIX'];
    slot.estado = tef28.ESTADOS_SLOT.PRONTO_REVERSAO;
    slot.vendaId = 76;
    slot.tefTransacaoId = 43;
    slot.fases.PAGAMENTO.status = tef28.ESTADOS_PERMIT.CONSUMED;
    slot.fases.PAGAMENTO.consumidoEm = new Date().toISOString();
    slot.fases.PAGAMENTO.resultado = 'CONFIRMADO';
    slot.fases.PAGAMENTO.resultadoEm = new Date().toISOString();
    if (slot.fases.DEVOLUCAO_PIX) {
      slot.fases.DEVOLUCAO_PIX.status = tef28.ESTADOS_PERMIT.ISSUED;
      slot.fases.DEVOLUCAO_PIX.resultado = null;
    }
    fs.writeFileSync(ledgerPath, JSON.stringify(snap, null, 2), 'utf8');

    assert.strictEqual(
      tef28.slotElegivelRearmeCobrancaAposQuitacao(
        tef28.lerLedgerSnapshotReadOnly().sessao.slots['TEF27-PIX']
      ),
      true
    );
    const permitAntes = tef28.lerLedgerSnapshotReadOnly()
      .sessao.slots['TEF27-PIX'].fases.PAGAMENTO.permitId;
    const out = tef28.rearmarCobrancaSlotAposQuitacaoTef28({
      slot_id: 'TEF27-PIX',
      confirmacao_manual_operador: true,
      motivo: 'TESTE_REARME_PIX_POS_QUITACAO'
    });
    assert.strictEqual(out.ok, true, out.mensagem || out.codigo);
    assert.strictEqual(out.slot.estado, 'AGUARDANDO_VINCULO');
    assert.strictEqual(out.slot.vendaId, null);
    assert.strictEqual(out.slot.fases.PAGAMENTO.status, 'ISSUED');
    assert.notStrictEqual(out.slot.fases.PAGAMENTO.permitId, permitAntes);
    assert.strictEqual(out.cobrancaArquivada.vendaId, 76);
  });

  it('PIX em devolução (REVERSAO_EM_CURSO): não rearma', () => {
    // Mutação in-memory (não grava ledger) — evita LEDGER_INVALID_STRUCTURE no snapshot.
    const slot = {
      slotId: 'TEF27-PIX',
      modalidade: 'pix',
      estado: tef28.ESTADOS_SLOT.REVERSAO_EM_CURSO,
      vendaId: 76,
      fases: {
        PAGAMENTO: {
          status: tef28.ESTADOS_PERMIT.CONSUMED,
          resultado: 'CONFIRMADO'
        },
        DEVOLUCAO_PIX: {
          status: tef28.ESTADOS_PERMIT.CONSUMED,
          resultado: null
        }
      }
    };
    assert.strictEqual(tef28.slotElegivelRearmeCobrancaAposQuitacao(slot), false);
  });

  it('CONSUMED sem CONFIRMADO (inconclusivo): não rearma', () => {
    const snap = tef28.lerLedgerSnapshotReadOnly();
    const ledgerPath = tef28.obterCaminhoLedger();
    const slot = snap.sessao.slots['TEF27-CREDITO'];
    slot.estado = tef28.ESTADOS_SLOT.PAGAMENTO_EM_CURSO;
    slot.vendaId = 97;
    slot.fases.PAGAMENTO.status = tef28.ESTADOS_PERMIT.CONSUMED;
    slot.fases.PAGAMENTO.consumidoEm = new Date().toISOString();
    slot.fases.PAGAMENTO.resultado = null;
    fs.writeFileSync(ledgerPath, JSON.stringify(snap, null, 2), 'utf8');

    const out = tef28.rearmarCobrancaSlotAposQuitacaoTef28({
      slot_id: 'TEF27-CREDITO',
      confirmacao_manual_operador: true
    });
    assert.strictEqual(out.ok, false);
    assert.strictEqual(out.codigo, 'TEF28_REARME_NAO_ELEGIVEL');
  });
});
