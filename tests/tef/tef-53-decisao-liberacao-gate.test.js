'use strict';

/**
 * TEF-53 — Decisão Sim/Não de liberação restrita (gate global OFF).
 * Sem DLL / TX_START / alteração de registros oficiais.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { describe, it, before, after, beforeEach } = require('node:test');

process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';

const tef28 = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
const {
  REAL_TRANSACTION_ENV,
  transacaoRealHabilitada
} = require('../../backend/services/tef/destaxa/destaxaConstantes');
const {
  CODIGOS,
  avaliarDecisaoLiberacaoGateHomologacaoTef53
} = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef53Decisao');

const LEDGER = path.join(os.tmpdir(), `cds-tef53-${process.pid}-${Date.now()}.json`);
const FRASE = tef28.FRASE_CONFIRMACAO_ATIVACAO;
const PDV_HELPER = path.join(
  __dirname,
  '../../frontend/pdv/js/pdvTef28Homologacao.js'
);
const ROTA = path.join(__dirname, '../../backend/rotas/tef.js');

function ativar() {
  const out = tef28.ativarSessaoTef28({
    confirmacao_operador: true,
    frase_confirmacao: FRASE
  });
  assert.strictEqual(out.ok, true, out.mensagem || out.codigo);
  return out;
}

function snapComSlot(mutador) {
  const snap = tef28.inspecionarSessaoTef28();
  const clone = JSON.parse(JSON.stringify(snap));
  if (typeof mutador === 'function') mutador(clone);
  return clone;
}

describe('TEF-53 decisão liberação gate', () => {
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
    try { fs.unlinkSync(LEDGER); } catch (_) { /* ignore */ }
    process.env[REAL_TRANSACTION_ENV] = '0';
    ativar();
  });

  it('evidência estática: PDV tem Sim/Não e rota decidir-liberacao-gate existe', () => {
    const helper = fs.readFileSync(PDV_HELPER, 'utf8');
    const rota = fs.readFileSync(ROTA, 'utf8');
    assert.match(helper, /Liberar gate financeiro para esta operação de homologação\?/);
    assert.match(helper, /TEF53_LIBERACAO_NEGADA/);
    assert.match(helper, /TEF53_SLOT_INCONCLUSIVO_RECONCILIAR/);
    assert.match(helper, /decidir-liberacao-gate/);
    assert.match(rota, /homologacao-tef28\/decidir-liberacao-gate/);
    assert.strictEqual(transacaoRealHabilitada(), false);
  });

  it('Não: encerra sem autorizar fluxo financeiro', () => {
    const out = avaliarDecisaoLiberacaoGateHomologacaoTef53({
      liberar_gate_homologacao: false,
      confirmacao_manual_operador: true,
      modalidade: 'cartao_credito',
      valor_centavos: 100,
      venda_id: 9801,
      slot_id: 'TEF27-CREDITO'
    });
    assert.strictEqual(out.ok, false);
    assert.strictEqual(out.autorizarFluxoRestrito, false);
    assert.strictEqual(out.codigo, CODIGOS.LIBERACAO_NEGADA);
    assert.strictEqual(out.fluxoEncerradoAntesFinanceiro, true);
    assert.strictEqual(out.dll_chamada, false);
    assert.strictEqual(out.transactionAttempted, false);
  });

  it('Sim + confirmação + permit ISSUED: autoriza somente fluxo restrito (gate OFF)', () => {
    const out = avaliarDecisaoLiberacaoGateHomologacaoTef53({
      liberar_gate_homologacao: true,
      confirmacao_manual_operador: true,
      modalidade: 'cartao_debito',
      valor_centavos: 100,
      venda_id: 9802,
      slot_id: 'TEF27-DEBITO'
    });
    assert.strictEqual(out.ok, true, out.mensagem || out.codigo);
    assert.strictEqual(out.autorizarFluxoRestrito, true);
    assert.strictEqual(out.gates.destaxaRealTransactionEnabled, false);
    assert.strictEqual(out.slot.permitStatus, 'ISSUED');
    assert.strictEqual(out.flagsPagamento.confirmacao_manual_operador, true);
    assert.strictEqual(out.flagsPagamento.slot_id, 'TEF27-DEBITO');
    assert.strictEqual(out.dll_chamada, false);
    assert.strictEqual(transacaoRealHabilitada(), false);
  });

  it('Sim sem confirmação explícita: bloqueia', () => {
    const out = avaliarDecisaoLiberacaoGateHomologacaoTef53({
      liberar_gate_homologacao: true,
      confirmacao_manual_operador: false,
      modalidade: 'pix',
      valor_centavos: 100,
      venda_id: 9803,
      slot_id: 'TEF27-PIX'
    });
    assert.strictEqual(out.ok, false);
    assert.strictEqual(out.codigo, CODIGOS.CONFIRMACAO_OBRIGATORIA);
  });

  it('permit inválido / slot divergente: bloqueia no backend', () => {
    const out = avaliarDecisaoLiberacaoGateHomologacaoTef53({
      liberar_gate_homologacao: true,
      confirmacao_manual_operador: true,
      modalidade: 'cartao_credito',
      valor_centavos: 100,
      venda_id: 9804,
      slot_id: 'TEF27-DEBITO'
    });
    assert.strictEqual(out.ok, false);
    assert.strictEqual(out.codigo, CODIGOS.MODALIDADE_DIVERGENTE);
  });

  it('sessão expirada/inativa: bloqueia', () => {
    const snap = snapComSlot((s) => {
      s.sessao.ativa = false;
      s.sessao.status = 'EXPIRADA';
    });
    const out = avaliarDecisaoLiberacaoGateHomologacaoTef53({
      liberar_gate_homologacao: true,
      confirmacao_manual_operador: true,
      modalidade: 'cartao_credito',
      valor_centavos: 100,
      venda_id: 9805,
      slot_id: 'TEF27-CREDITO',
      snap
    });
    assert.strictEqual(out.ok, false);
    assert.strictEqual(out.codigo, CODIGOS.SESSAO_INATIVA);
  });

  it('PAGAMENTO_EM_CURSO + CONSUMED (crédito): não libera nem reutiliza — exige reconciliação', () => {
    const snap = snapComSlot((s) => {
      const slot = s.sessao.slots['TEF27-CREDITO'];
      slot.estado = tef28.ESTADOS_SLOT.PAGAMENTO_EM_CURSO;
      slot.vendaId = 97;
      slot.fases.PAGAMENTO.status = tef28.ESTADOS_PERMIT.CONSUMED;
    });
    const out = avaliarDecisaoLiberacaoGateHomologacaoTef53({
      liberar_gate_homologacao: true,
      confirmacao_manual_operador: true,
      modalidade: 'cartao_credito',
      valor_centavos: 100,
      venda_id: 9806,
      slot_id: 'TEF27-CREDITO',
      snap
    });
    assert.strictEqual(out.ok, false);
    assert.strictEqual(out.codigo, CODIGOS.SLOT_INCONCLUSIVO);
    assert.strictEqual(out.requerReconciliacao, true);
    assert.strictEqual(out.autorizarFluxoRestrito, false);
    assert.match(String(out.mensagem), /reconcili/i);
    assert.strictEqual(out.slot.estado, 'PAGAMENTO_EM_CURSO');
    assert.strictEqual(out.slot.permitStatus, 'CONSUMED');
  });

  it('transação inconclusiva pendente: bloqueia nova tentativa', () => {
    const out = avaliarDecisaoLiberacaoGateHomologacaoTef53({
      liberar_gate_homologacao: true,
      confirmacao_manual_operador: true,
      modalidade: 'cartao_credito',
      valor_centavos: 100,
      venda_id: 9807,
      slot_id: 'TEF27-CREDITO',
      pendenciasInconclusivas: [
        {
          id: 17,
          venda_id: 97,
          tipo: 'cartao_credito',
          status: 'pendente',
          financialState: 'UNKNOWN',
          inconclusivo: true
        }
      ]
    });
    assert.strictEqual(out.ok, false);
    assert.strictEqual(out.codigo, CODIGOS.TRANSACAO_INCONCLUSIVA);
    assert.strictEqual(out.requerReconciliacao, true);
  });

  it('gate global ON: recusa (não habilita bypass)', () => {
    process.env[REAL_TRANSACTION_ENV] = '1';
    try {
      const out = avaliarDecisaoLiberacaoGateHomologacaoTef53({
        liberar_gate_homologacao: true,
        confirmacao_manual_operador: true,
        modalidade: 'cartao_debito',
        valor_centavos: 100,
        venda_id: 9808,
        slot_id: 'TEF27-DEBITO'
      });
      assert.strictEqual(out.ok, false);
      assert.strictEqual(out.codigo, CODIGOS.GATE_GLOBAL_ON);
    } finally {
      process.env[REAL_TRANSACTION_ENV] = '0';
    }
  });
});
