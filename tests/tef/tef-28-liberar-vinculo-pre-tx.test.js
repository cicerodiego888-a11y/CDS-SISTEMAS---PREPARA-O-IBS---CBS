'use strict';

/**
 * TEF-28 — liberação automática de vínculo pré-TX abandonado.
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

const LEDGER = path.join(os.tmpdir(), `cds-tef28-pretx-${process.pid}-${Date.now()}.json`);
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
    usuarioNome: 'tester-pretx'
  });
  assert.strictEqual(ini.ok, true, ini.mensagem || ini.codigo);
  return ini;
}

describe('TEF-28 liberar vínculo pré-TX abandonado', () => {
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

  it('evidência estática: rota + PDV auto-liberação', () => {
    const helper = fs.readFileSync(PDV_HELPER, 'utf8');
    const rota = fs.readFileSync(ROTA, 'utf8');
    assert.match(rota, /homologacao-tef28\/liberar-vinculo-pre-tx/);
    assert.match(helper, /liberar-vinculo-pre-tx/);
    assert.match(helper, /PDV_AUTO_LIBERACAO_VINCULO_PRE_TX/);
    assert.match(helper, /liberarVinculoPreTxAbandonadoTef28/);
  });

  it('PRONTO_PAGAMENTO+ISSUED sem TEF: libera e volta AGUARDANDO_VINCULO', () => {
    const vinculo = tef28.vincularVendaAoSlotTef28({
      slot_id: 'TEF27-DEBITO',
      venda_id: 46,
      confirmacao_manual_operador: true
    });
    assert.strictEqual(vinculo.ok, true, vinculo.mensagem || vinculo.codigo);
    assert.strictEqual(vinculo.slot.estado, 'PRONTO_PAGAMENTO');
    assert.strictEqual(
      tef28.slotElegivelLiberacaoVinculoPreTx(
        tef28.lerLedgerSnapshotReadOnly().sessao.slots['TEF27-DEBITO']
      ),
      true
    );

    const out = tef28.liberarVinculoPreTxAbandonadoTef28({
      slot_id: 'TEF27-DEBITO',
      venda_id: 46,
      confirmacao_manual_operador: true,
      motivo: 'TESTE_PRE_TX'
    });
    assert.strictEqual(out.ok, true, out.mensagem || out.codigo);
    assert.strictEqual(out.slot.estado, 'AGUARDANDO_VINCULO');
    assert.strictEqual(out.slot.vendaId, null);
    assert.strictEqual(out.slot.fases.PAGAMENTO.status, 'ISSUED');
    assert.strictEqual(out.vendaArquivada, 46);

    const religar = tef28.vincularVendaAoSlotTef28({
      slot_id: 'TEF27-DEBITO',
      venda_id: 47,
      confirmacao_manual_operador: true
    });
    assert.strictEqual(religar.ok, true, religar.mensagem || religar.codigo);
    assert.strictEqual(religar.slot.vendaId, 47);
  });

  it('não libera se já tem tefTransacaoId no ledger', () => {
    tef28.vincularVendaAoSlotTef28({
      slot_id: 'TEF27-DEBITO',
      venda_id: 46,
      confirmacao_manual_operador: true
    });
    const snap = tef28.lerLedgerSnapshotReadOnly();
    snap.sessao.slots['TEF27-DEBITO'].tefTransacaoId = 24;
    fs.writeFileSync(tef28.obterCaminhoLedger(), JSON.stringify(snap, null, 2), 'utf8');

    const out = tef28.liberarVinculoPreTxAbandonadoTef28({
      slot_id: 'TEF27-DEBITO',
      venda_id: 46,
      confirmacao_manual_operador: true
    });
    assert.strictEqual(out.ok, false);
    assert.strictEqual(out.codigo, 'TEF28_LIBERACAO_PRE_TX_NAO_ELEGIVEL');
  });
});
