'use strict';

/**
 * SEQ-02 — mesma venda em 2ª cobrança TEF-28 (mesmo slot após rearme / outro slot).
 * Sem DLL / TX real / SEFAZ.
 */

const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { describe, it, before, after, beforeEach } = require('node:test');

process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';

const tef28 = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
const { REAL_TRANSACTION_ENV } = require('../../backend/services/tef/destaxa/destaxaConstantes');

const LEDGER = path.join(os.tmpdir(), `cds-tef28-seq-${process.pid}-${Date.now()}.json`);
const FRASE = tef28.FRASE_CONFIRMACAO_ATIVACAO;
const PDV = fs.readFileSync(
  path.join(__dirname, '../../frontend/pdv/js/pdvTef28Homologacao.js'),
  'utf8'
);

function bootstrap() {
  try { fs.unlinkSync(LEDGER); } catch (_) { /* ignore */ }
  try { fs.unlinkSync(`${LEDGER}.lock`); } catch (_) { /* ignore */ }
  const auth = tef28.emitirAutorizacaoInternaInicializacaoLedgerTef28();
  const ini = tef28.inicializarLedgerTef28Legitimo({
    autorizacaoInterna: auth,
    confirmacao_operador: true,
    frase_confirmacao: FRASE,
    usuarioId: 1,
    usuarioNome: 'tester-seq'
  });
  assert.equal(ini.ok, true, ini.mensagem || ini.codigo);
}

function cobrarDebito(vendaId, valorCentavos, tefId) {
  const v = tef28.vincularVendaAoSlotTef28({
    slot_id: 'TEF27-DEBITO',
    venda_id: vendaId,
    valor_centavos: valorCentavos,
    confirmacao_manual_operador: true
  });
  assert.equal(v.ok, true, v.mensagem);
  const c = tef28.consumirPermitFaseTef28Atomico({
    slot_id: 'TEF27-DEBITO',
    fase: tef28.FASES.PAGAMENTO,
    modalidade: 'cartao_debito',
    valor_centavos: valorCentavos,
    venda_id: vendaId,
    confirmacao_manual_operador: true
  });
  assert.equal(c.ok, true, c.mensagem);
  const conf = tef28.registrarResultadoFaseTef28({
    slot_id: 'TEF27-DEBITO',
    fase: tef28.FASES.PAGAMENTO,
    resultado: 'CONFIRMADO',
    tef_transacao_id: tefId,
    confirmacao_manual_operador: true
  });
  assert.equal(conf.ok, true, conf.mensagem || conf.codigo);
}

describe('TEF-28 SEQ — mesma venda 2ª cobrança', () => {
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
    bootstrap();
  });

  it('contrato PDV: libera conflitos e não expõe TEF27 cru ao operador', () => {
    assert.match(PDV, /liberarConflitosMesmaVendaTef28/);
    assert.match(PDV, /mensagemOperadorBloqueioTef28/);
    assert.match(PDV, /slotElegivelLiberacaoPreTxLocal|liberarVinculoPreTxAbandonadoTef28/);
    assert.match(PDV, /Já existe um pagamento eletrônico nesta venda/);
    assert.doesNotMatch(
      PDV.slice(PDV.indexOf('function mensagemOperadorBloqueioTef28'), PDV.indexOf('function slotElegivelLiberacaoPreTxLocal')),
      /já vinculada a \$\{/
    );
  });

  it('débito → rearme → 2º débito na MESMA venda', () => {
    cobrarDebito(9801, 500, 5101);
    const rearme = tef28.rearmarCobrancaSlotAposQuitacaoTef28({
      slot_id: 'TEF27-DEBITO',
      confirmacao_manual_operador: true,
      motivo: 'TESTE_SEQ_2O_DEBITO'
    });
    assert.equal(rearme.ok, true, rearme.mensagem);
    const v2 = tef28.vincularVendaAoSlotTef28({
      slot_id: 'TEF27-DEBITO',
      venda_id: 9801,
      valor_centavos: 500,
      confirmacao_manual_operador: true
    });
    assert.equal(v2.ok, true, v2.mensagem || v2.codigo);
    assert.equal(Number(v2.slot.vendaId), 9801);
  });

  it('débito quitado → PIX na MESMA venda sem TEF28_VENDA_JA_VINCULADA', () => {
    cobrarDebito(9802, 500, 5102);
    const snap = tef28.inspecionarSessaoTef28();
    const deb = snap.sessao.slots['TEF27-DEBITO'];
    assert.equal(deb.estado, tef28.ESTADOS_SLOT.PRONTO_REVERSAO);
    assert.equal(Number(deb.vendaId), 9802);

    const pix = tef28.vincularVendaAoSlotTef28({
      slot_id: 'TEF27-PIX',
      venda_id: 9802,
      valor_centavos: 500,
      confirmacao_manual_operador: true
    });
    assert.equal(pix.ok, true, pix.mensagem || pix.codigo);
    assert.notEqual(pix.codigo, 'TEF28_VENDA_JA_VINCULADA');
    assert.equal(Number(pix.slot.vendaId), 9802);
  });

  it('débito só pré-TX (ISSUED) → crédito na MESMA venda libera e vincula', () => {
    const v1 = tef28.vincularVendaAoSlotTef28({
      slot_id: 'TEF27-DEBITO',
      venda_id: 9803,
      valor_centavos: 500,
      confirmacao_manual_operador: true
    });
    assert.equal(v1.ok, true, v1.mensagem);
    // Sem consumir: permanece PRONTO_PAGAMENTO + ISSUED (pré-TX).
    const credito = tef28.vincularVendaAoSlotTef28({
      slot_id: 'TEF27-CREDITO',
      venda_id: 9803,
      valor_centavos: 500,
      confirmacao_manual_operador: true
    });
    assert.equal(credito.ok, true, credito.mensagem || credito.codigo);
    assert.equal(Number(credito.slot.vendaId), 9803);
    const snap = tef28.inspecionarSessaoTef28();
    assert.equal(snap.sessao.slots['TEF27-DEBITO'].vendaId, null);
    assert.equal(snap.sessao.slots['TEF27-DEBITO'].estado, tef28.ESTADOS_SLOT.AGUARDANDO_VINCULO);
  });

  it('CONSUMED pré-TX (sem TEF) em OUTRO slot: libera e vincula PIX', () => {
    const v1 = tef28.vincularVendaAoSlotTef28({
      slot_id: 'TEF27-DEBITO',
      venda_id: 9804,
      valor_centavos: 500,
      confirmacao_manual_operador: true
    });
    assert.equal(v1.ok, true, v1.mensagem);
    const c1 = tef28.consumirPermitFaseTef28Atomico({
      slot_id: 'TEF27-DEBITO',
      fase: tef28.FASES.PAGAMENTO,
      modalidade: 'cartao_debito',
      valor_centavos: 500,
      venda_id: 9804,
      confirmacao_manual_operador: true
    });
    assert.equal(c1.ok, true, c1.mensagem);
    const pix = tef28.vincularVendaAoSlotTef28({
      slot_id: 'TEF27-PIX',
      venda_id: 9804,
      valor_centavos: 500,
      confirmacao_manual_operador: true
    });
    assert.equal(pix.ok, true, pix.mensagem || pix.codigo);
    assert.equal(Number(pix.slot.vendaId), 9804);
    const snap = tef28.inspecionarSessaoTef28();
    assert.equal(snap.sessao.slots['TEF27-DEBITO'].vendaId, null);
    assert.equal(snap.sessao.slots['TEF27-DEBITO'].estado, tef28.ESTADOS_SLOT.AGUARDANDO_VINCULO);
  });

  it('ainda bloqueia se OUTRO slot tem TEF real em curso (tefTransacaoId)', () => {
    const v1 = tef28.vincularVendaAoSlotTef28({
      slot_id: 'TEF27-DEBITO',
      venda_id: 9805,
      valor_centavos: 500,
      confirmacao_manual_operador: true
    });
    assert.equal(v1.ok, true, v1.mensagem);
    const c1 = tef28.consumirPermitFaseTef28Atomico({
      slot_id: 'TEF27-DEBITO',
      fase: tef28.FASES.PAGAMENTO,
      modalidade: 'cartao_debito',
      valor_centavos: 500,
      venda_id: 9805,
      confirmacao_manual_operador: true
    });
    assert.equal(c1.ok, true, c1.mensagem);
    const ledgerPath = tef28.obterCaminhoLedger();
    const raw = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
    raw.sessao.slots['TEF27-DEBITO'].tefTransacaoId = 7777;
    fs.writeFileSync(ledgerPath, JSON.stringify(raw, null, 2), 'utf8');
    const bloqueio = tef28.vincularVendaAoSlotTef28({
      slot_id: 'TEF27-PIX',
      venda_id: 9805,
      valor_centavos: 500,
      confirmacao_manual_operador: true
    });
    assert.equal(bloqueio.ok, false);
    assert.equal(bloqueio.codigo, 'TEF28_VENDA_JA_VINCULADA');
  });

  it('crédito preso PAGAMENTO_EM_CURSO: prepararSlot libera para venda nova', () => {
    const v1 = tef28.vincularVendaAoSlotTef28({
      slot_id: 'TEF27-CREDITO',
      venda_id: 9806,
      valor_centavos: 500,
      confirmacao_manual_operador: true
    });
    assert.equal(v1.ok, true, v1.mensagem);
    const c1 = tef28.consumirPermitFaseTef28Atomico({
      slot_id: 'TEF27-CREDITO',
      fase: tef28.FASES.PAGAMENTO,
      modalidade: 'cartao_credito',
      valor_centavos: 500,
      venda_id: 9806,
      confirmacao_manual_operador: true
    });
    assert.equal(c1.ok, true, c1.mensagem);
    const prep = tef28.prepararSlotParaNovaCobrancaTef28({
      slot_id: 'TEF27-CREDITO',
      venda_id: 9807,
      confirmacao_manual_operador: true,
      motivo: 'TESTE_CREDITO_PRESO'
    });
    assert.equal(prep.ok, true, prep.mensagem || prep.codigo);
    assert.equal(prep.precisaVincular, true);
    assert.ok(['RESTAURA_E_LIBERA', 'LIBERA_PRE_TX', 'REARME', 'AGUARDANDO_VINCULO'].includes(prep.acao));
    const v2 = tef28.vincularVendaAoSlotTef28({
      slot_id: 'TEF27-CREDITO',
      venda_id: 9807,
      valor_centavos: 2500,
      confirmacao_manual_operador: true
    });
    assert.equal(v2.ok, true, v2.mensagem || v2.codigo);
    assert.equal(Number(v2.slot.vendaId), 9807);
  });

  it('PIX preso PAGAMENTO_EM_CURSO: prepararSlot libera para venda nova', () => {
    const v1 = tef28.vincularVendaAoSlotTef28({
      slot_id: 'TEF27-PIX',
      venda_id: 9808,
      valor_centavos: 100,
      confirmacao_manual_operador: true
    });
    assert.equal(v1.ok, true, v1.mensagem);
    const c1 = tef28.consumirPermitFaseTef28Atomico({
      slot_id: 'TEF27-PIX',
      fase: tef28.FASES.PAGAMENTO,
      modalidade: 'pix',
      valor_centavos: 100,
      venda_id: 9808,
      confirmacao_manual_operador: true
    });
    assert.equal(c1.ok, true, c1.mensagem);
    const prep = tef28.prepararSlotParaNovaCobrancaTef28({
      slot_id: 'TEF27-PIX',
      venda_id: 9809,
      confirmacao_manual_operador: true,
      motivo: 'TESTE_PIX_PRESO'
    });
    assert.equal(prep.ok, true, prep.mensagem || prep.codigo);
    assert.equal(prep.precisaVincular, true);
    const v2 = tef28.vincularVendaAoSlotTef28({
      slot_id: 'TEF27-PIX',
      venda_id: 9809,
      valor_centavos: 2500,
      confirmacao_manual_operador: true
    });
    assert.equal(v2.ok, true, v2.mensagem || v2.codigo);
    assert.equal(Number(v2.slot.vendaId), 9809);
  });

  it('contrato PDV chama preparar-slot-nova-cobranca', () => {
    assert.match(PDV, /preparar-slot-nova-cobranca/);
    assert.match(PDV, /prepararSlotNovaCobrancaTef28/);
  });
});
