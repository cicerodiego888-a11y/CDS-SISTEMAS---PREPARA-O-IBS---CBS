'use strict';

/**
 * TEF-HML-VALOR-02 — Resíduos de R$1,00, UX e consistência permit↔valor.
 * Isolado: gate OFF; sem NativeHost/DLL/TX real.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { describe, it, before, after, beforeEach } = require('node:test');

process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';

const {
  ehValorHomologacaoCentavosValido,
  REAL_TRANSACTION_ENV,
  transacaoRealHabilitada
} = require('../../backend/services/tef/destaxa/destaxaConstantes');
const { formatarValorDestaxa } = require('../../backend/services/tef/destaxa/destaxaProtocolo');
const tef28 = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
const {
  avaliarDecisaoLiberacaoGateHomologacaoTef53
} = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef53Decisao');

const PDV_HELPER = path.join(__dirname, '../../frontend/pdv/js/pdvTef28Homologacao.js');
const ADAPTER = path.join(__dirname, '../../backend/services/tef/adapters/DestaxaRealAdapter.js');
const PIX07 = path.join(__dirname, '../../backend/services/tef/destaxa/destaxaPix07RecuperacaoVenda.js');
const PIX_LOOP = path.join(__dirname, '../../backend/services/tef/destaxa/destaxaPixLoopHomologacao.js');
const TEF65 = path.join(__dirname, '../../backend/services/tef/destaxa/destaxaHomologacaoTef65Reconciliacao.js');
const TEF53 = path.join(__dirname, '../../backend/services/tef/destaxa/destaxaHomologacaoTef53Decisao.js');

let ledgerTmp = null;
const FRASE = tef28.FRASE_CONFIRMACAO_ATIVACAO;

function resetLedger() {
  ledgerTmp = path.join(os.tmpdir(), `cds-tef-valor02-${process.pid}-${Date.now()}.json`);
  tef28.configurarCaminhoLedgerParaTeste(ledgerTmp);
  try { fs.unlinkSync(ledgerTmp); } catch (_) { /* ignore */ }
  try { fs.unlinkSync(`${ledgerTmp}.lock`); } catch (_) { /* ignore */ }
}

function ativar() {
  const auth = tef28.emitirAutorizacaoInternaInicializacaoLedgerTef28();
  const init = tef28.inicializarLedgerTef28Legitimo({
    autorizacaoInterna: auth,
    confirmacao_operador: true,
    frase_confirmacao: FRASE,
    usuarioId: 1,
    usuarioNome: 'tester-valor02'
  });
  assert.strictEqual(init.ok, true, init.mensagem || init.codigo);
  return init;
}

describe('TEF-HML-VALOR-02 resíduos e consistência de valor', () => {
  before(() => {
    process.env[REAL_TRANSACTION_ENV] = '0';
  });

  after(() => {
    tef28.limparCaminhoLedgerDeTeste();
    if (ledgerTmp) {
      try { fs.unlinkSync(ledgerTmp); } catch (_) { /* ignore */ }
      try { fs.unlinkSync(`${ledgerTmp}.lock`); } catch (_) { /* ignore */ }
    }
  });

  beforeEach(() => {
    resetLedger();
    process.env[REAL_TRANSACTION_ENV] = '0';
  });

  it('UX PDV: mensagem inconclusiva sem teto R$1,00 e sem detalhes de permit/slot', () => {
    const src = fs.readFileSync(PDV_HELPER, 'utf8');
    assert.match(src, /TEF-HML-VALOR-02/);
    assert.doesNotMatch(src, /Reconcilie antes de nova cobrança R\$1,00/);
    assert.match(src, /pendente de reconciliação/);
    // Internals só no console.warn — string ao operador sem (estado/permitStatus)
    assert.doesNotMatch(
      src,
      /return `Pagamento homologação anterior em \$\{slotId\}/
    );
  });

  it('UX adapter/TEF-53: não orienta vincular somente R$1,00 no caminho normal', () => {
    const adapter = fs.readFileSync(ADAPTER, 'utf8');
    const tef53 = fs.readFileSync(TEF53, 'utf8');
    assert.doesNotMatch(adapter, /Vincule venda nova R\$1,00/);
    assert.doesNotMatch(tef53, /nova cobrança R\$1,00/);
  });

  it('recuperação PIX-07 / PIX-loop / TEF-65 preserva âncora R$1,00', () => {
    const pix07 = fs.readFileSync(PIX07, 'utf8');
    const loop = fs.readFileSync(PIX_LOOP, 'utf8');
    const tef65 = fs.readFileSync(TEF65, 'utf8');
    const pdv = fs.readFileSync(PDV_HELPER, 'utf8');
    assert.match(pix07, /Somente R\$ 1,00 \(100 centavos\) é aceito/);
    assert.match(loop, /VALOR_HOMOLOGACAO_CENTAVOS/);
    assert.match(tef65, /R\$ 1,00/);
    assert.match(pdv, /valorCentavos === 100/);
  });

  it('consistência: consumo 1237 sincroniza slot, fase ISSUED restante e capability', () => {
    ativar();
    const vendaId = 42001;
    assert.strictEqual(tef28.vincularVendaAoSlotTef28({
      slot_id: 'TEF27-DEBITO',
      venda_id: vendaId,
      confirmacao_manual_operador: true
    }).ok, true);

    const c = tef28.consumirPermitFaseTef28Atomico({
      slot_id: 'TEF27-DEBITO',
      fase: 'PAGAMENTO',
      modalidade: 'cartao_debito',
      valor_centavos: 1237,
      venda_id: vendaId,
      confirmacao_manual_operador: true
    });
    assert.strictEqual(c.ok, true, c.mensagem || c.codigo);
    assert.strictEqual(c.permit.valorCentavos, 1237);
    assert.strictEqual(c.slot.valorCentavos, 1237);
    assert.strictEqual(c.slot.fases.PAGAMENTO.valorCentavos, 1237);
    assert.strictEqual(c.slot.fases.EST.valorCentavos, 1237);
    assert.strictEqual(Object.isFrozen(c.permit), true);
    assert.strictEqual(c.dll_chamada, false);
    assert.strictEqual(formatarValorDestaxa(c.permit.valorCentavos), '12.37');
    assert.strictEqual(ehValorHomologacaoCentavosValido(1237), true);
  });

  it('consistência: TEF-53 devolve o mesmo valorCentavos do pedido (2590)', () => {
    ativar();
    const vendaId = 42002;
    tef28.vincularVendaAoSlotTef28({
      slot_id: 'TEF27-CREDITO',
      venda_id: vendaId,
      confirmacao_manual_operador: true
    });
    const out = avaliarDecisaoLiberacaoGateHomologacaoTef53({
      liberar_gate_homologacao: true,
      confirmacao_manual_operador: true,
      modalidade: 'cartao_credito',
      valor_centavos: 2590,
      valor: 25.9,
      venda_id: vendaId,
      slot_id: 'TEF27-CREDITO'
    });
    assert.strictEqual(out.ok, true, out.mensagem || out.codigo);
    assert.strictEqual(out.valorCentavos, 2590);
    assert.strictEqual(transacaoRealHabilitada(), false);
  });

  it('bloqueio sem autorização permanece independente do valor', () => {
    ativar();
    tef28.vincularVendaAoSlotTef28({
      slot_id: 'TEF27-DEBITO',
      venda_id: 42003,
      confirmacao_manual_operador: true
    });
    const c = tef28.consumirPermitFaseTef28Atomico({
      slot_id: 'TEF27-DEBITO',
      fase: 'PAGAMENTO',
      valor_centavos: 10000,
      venda_id: 42003
    });
    assert.strictEqual(c.ok, false);
    assert.strictEqual(c.codigo, 'TEF28_CONFIRMACAO_MANUAL_OBRIGATORIA');
  });

  it('isolamento: gate OFF nesta suíte', () => {
    assert.strictEqual(transacaoRealHabilitada(), false);
    assert.strictEqual(process.env.DESTAXA_REAL_TRANSACTION_ENABLED, '0');
  });
});
