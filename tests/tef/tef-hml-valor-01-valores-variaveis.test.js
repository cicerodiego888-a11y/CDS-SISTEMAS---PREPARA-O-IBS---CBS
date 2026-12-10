'use strict';

/**
 * TEF-HML-VALOR-01 — Valores variáveis na homologação Destaxa (sem teto R$1,00).
 * Isolado: sem NativeHost, DLL, TX real ou alteração de banco oficial.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { describe, it, before, after, beforeEach } = require('node:test');

process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';

const {
  VALOR_HOMOLOGACAO_CENTAVOS,
  ehValorHomologacaoCentavosValido,
  mensagemValorHomologacaoInvalido,
  REAL_TRANSACTION_ENV,
  transacaoRealHabilitada
} = require('../../backend/services/tef/destaxa/destaxaConstantes');
const { formatarValorDestaxa } = require('../../backend/services/tef/destaxa/destaxaProtocolo');
const {
  validarContextoHomologacaoDebito
} = require('../../backend/services/tef/destaxa/destaxaHomologacaoDebitoPolitica');
const {
  avaliarPedidoHomologacaoTef27,
  LIBERACAO_OPERACIONAL_ATIVA
} = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef27Permit');
const tef28 = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
const {
  avaliarDecisaoLiberacaoGateHomologacaoTef53
} = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef53Decisao');
const {
  DestaxaHomologacaoCrtHarness,
  HARNESS_ERROS
} = require('../../backend/services/tef/destaxa/destaxaHomologacaoCrtHarness');

let ledgerTmp = null;
const FRASE = tef28.FRASE_CONFIRMACAO_ATIVACAO;
const PDV_HELPER = path.join(__dirname, '../../frontend/pdv/js/pdvTef28Homologacao.js');

/** Pares (reais → centavos) exigidos pelo roteiro oficial Destaxa. */
const VALORES_ROTEIRO = Object.freeze([
  { reais: 1.0, centavos: 100 },
  { reais: 5.59, centavos: 559 },
  { reais: 12.37, centavos: 1237 },
  { reais: 25.9, centavos: 2590 },
  { reais: 100.0, centavos: 10000 }
]);

function resetLedger() {
  ledgerTmp = path.join(os.tmpdir(), `cds-tef-valor01-${process.pid}-${Date.now()}.json`);
  tef28.configurarCaminhoLedgerParaTeste(ledgerTmp);
  try { fs.unlinkSync(ledgerTmp); } catch (_) { /* ignore */ }
  try { fs.unlinkSync(`${ledgerTmp}.lock`); } catch (_) { /* ignore */ }
}

function ativar() {
  // inicializarLedgerTef28Legitimo já cria sessão ATIVA com os 3 slots;
  // não chamar ativarSessaoTef28 em seguida (TEF28_SESSAO_JA_ATIVA).
  const authInicializacao = tef28.emitirAutorizacaoInternaInicializacaoLedgerTef28();
  const inicializacao = tef28.inicializarLedgerTef28Legitimo({
    autorizacaoInterna: authInicializacao,
    confirmacao_operador: true,
    frase_confirmacao: FRASE,
    usuarioId: 1,
    usuarioNome: 'tester-valor01'
  });
  assert.strictEqual(inicializacao.ok, true, inicializacao.mensagem || inicializacao.codigo);
  assert.strictEqual(inicializacao.sessao && inicializacao.sessao.ativa, true);
  return inicializacao;
}

describe('TEF-HML-VALOR-01 valores variáveis homologação Destaxa', () => {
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

  it('constantes: aceita centavos positivos; rejeita zero/negativo/não-inteiro', () => {
    for (const v of VALORES_ROTEIRO) {
      assert.strictEqual(ehValorHomologacaoCentavosValido(v.centavos), true, String(v.centavos));
    }
    assert.strictEqual(ehValorHomologacaoCentavosValido(VALOR_HOMOLOGACAO_CENTAVOS), true);
    assert.strictEqual(ehValorHomologacaoCentavosValido(0), false);
    assert.strictEqual(ehValorHomologacaoCentavosValido(-1), false);
    assert.strictEqual(ehValorHomologacaoCentavosValido(1.5), false);
    assert.strictEqual(ehValorHomologacaoCentavosValido(NaN), false);
    assert.strictEqual(ehValorHomologacaoCentavosValido(null), false);
    assert.match(mensagemValorHomologacaoInvalido(0), /maior que zero/i);
  });

  it('protocolo: formatarValorDestaxa preserva duas casas sem substituir por 1.00', () => {
    assert.strictEqual(formatarValorDestaxa(100), '1.00');
    assert.strictEqual(formatarValorDestaxa(559), '5.59');
    assert.strictEqual(formatarValorDestaxa(1237), '12.37');
    assert.strictEqual(formatarValorDestaxa(2590), '25.90');
    assert.strictEqual(formatarValorDestaxa(10000), '100.00');
    assert.throws(() => formatarValorDestaxa(0));
    assert.throws(() => formatarValorDestaxa(-100));
  });

  it('política débito: aceita valores do roteiro; rejeita inválidos', () => {
    for (const v of VALORES_ROTEIRO) {
      const r = validarContextoHomologacaoDebito({
        ambiente: 'homologacao',
        tipoPdv: 'cartao_debito',
        valorCentavos: v.centavos,
        modoAdapter: 'real'
      });
      assert.strictEqual(r.ok, true, r.mensagem);
      assert.strictEqual(r.valorCentavos, v.centavos);
    }
    const z = validarContextoHomologacaoDebito({
      ambiente: 'homologacao',
      tipoPdv: 'cartao_debito',
      valorCentavos: 0,
      modoAdapter: 'real'
    });
    assert.strictEqual(z.ok, false);
    assert.strictEqual(z.codigo, 'DESTAXA_VALOR_NAO_PERMITIDO');
  });

  it('TEF-27: valores variáveis válidos; bloqueio operacional permanece OFF', () => {
    assert.strictEqual(LIBERACAO_OPERACIONAL_ATIVA, false);
    for (const v of VALORES_ROTEIRO) {
      const r = avaliarPedidoHomologacaoTef27({
        slot_id: 'TEF27-DEBITO',
        modalidade: 'cartao_debito',
        valor_centavos: v.centavos,
        fase: 'PAGAMENTO',
        confirmacao_manual_operador: true,
        venda_id: 20000 + v.centavos
      });
      assert.ok(!r.erros.some((e) => e.codigo === 'TEF27_VALOR_FORA_DO_ESCOPO'), String(v.centavos));
      assert.strictEqual(r.permitidoExecutar, false);
      assert.strictEqual(r.dll_chamada, false);
    }
    const inv = avaliarPedidoHomologacaoTef27({
      slot_id: 'TEF27-DEBITO',
      valor_centavos: -5,
      fase: 'PAGAMENTO',
      confirmacao_manual_operador: true
    });
    assert.ok(inv.erros.some((e) => e.codigo === 'TEF27_VALOR_FORA_DO_ESCOPO'));
  });

  it('TEF-28: consumir permit sincroniza valor efetivo (ex. 559) e capability', () => {
    ativar();
    const vendaId = 31001;
    assert.strictEqual(tef28.vincularVendaAoSlotTef28({
      slot_id: 'TEF27-DEBITO',
      venda_id: vendaId,
      confirmacao_manual_operador: true
    }).ok, true);

    const c = tef28.consumirPermitFaseTef28Atomico({
      slot_id: 'TEF27-DEBITO',
      fase: 'PAGAMENTO',
      modalidade: 'cartao_debito',
      valor_centavos: 559,
      venda_id: vendaId,
      confirmacao_manual_operador: true
    });
    assert.strictEqual(c.ok, true, c.mensagem || c.codigo);
    assert.strictEqual(c.permit.valorCentavos, 559);
    assert.strictEqual(c.dll_chamada, false);
    assert.strictEqual(c.slot.valorCentavos, 559);
  });

  it('TEF-28: encontra permit com stamp legado 100 para cobrança 1237', () => {
    ativar();
    const vendaId = 31002;
    tef28.vincularVendaAoSlotTef28({
      slot_id: 'TEF27-CREDITO',
      venda_id: vendaId,
      confirmacao_manual_operador: true
    });
    const achado = tef28.encontrarPermitPagamentoIssuidoTef28({
      modalidade: 'cartao_credito',
      valorCentavos: 1237,
      vendaId,
      slotId: 'TEF27-CREDITO',
      operacaoEsperada: 'CRT'
    });
    assert.strictEqual(achado.ok, true, achado.mensagem || achado.codigo);
  });

  it('TEF-53: autoriza decisão com valores do roteiro sem ligar gate global', () => {
    assert.strictEqual(transacaoRealHabilitada(), false);
    const slots = ['TEF27-DEBITO', 'TEF27-CREDITO', 'TEF27-PIX'];
    const modalidades = ['cartao_debito', 'cartao_credito', 'pix'];
    // Três valores em slots distintos (uma sessão); demais valores em sessões novas.
    const amostra = VALORES_ROTEIRO.slice(0, 3);
    ativar();
    amostra.forEach((v, i) => {
      const vendaId = 32000 + v.centavos;
      const slotId = slots[i];
      const modalidade = modalidades[i];
      assert.strictEqual(tef28.vincularVendaAoSlotTef28({
        slot_id: slotId,
        venda_id: vendaId,
        confirmacao_manual_operador: true
      }).ok, true);
      const out = avaliarDecisaoLiberacaoGateHomologacaoTef53({
        liberar_gate_homologacao: true,
        confirmacao_manual_operador: true,
        modalidade,
        tipo: modalidade,
        valor_centavos: v.centavos,
        valor: v.reais,
        venda_id: vendaId,
        slot_id: slotId
      });
      assert.strictEqual(out.ok, true, `${v.centavos}: ${out.mensagem || out.codigo}`);
      assert.strictEqual(out.valorCentavos, v.centavos);
      assert.strictEqual(transacaoRealHabilitada(), false);
    });

    for (const v of VALORES_ROTEIRO.slice(3)) {
      resetLedger();
      ativar();
      const vendaId = 32100 + v.centavos;
      assert.strictEqual(tef28.vincularVendaAoSlotTef28({
        slot_id: 'TEF27-DEBITO',
        venda_id: vendaId,
        confirmacao_manual_operador: true
      }).ok, true);
      const out = avaliarDecisaoLiberacaoGateHomologacaoTef53({
        liberar_gate_homologacao: true,
        confirmacao_manual_operador: true,
        modalidade: 'cartao_debito',
        tipo: 'cartao_debito',
        valor_centavos: v.centavos,
        valor: v.reais,
        venda_id: vendaId,
        slot_id: 'TEF27-DEBITO'
      });
      assert.strictEqual(out.ok, true, `${v.centavos}: ${out.mensagem || out.codigo}`);
      assert.strictEqual(out.valorCentavos, v.centavos);
      assert.strictEqual(transacaoRealHabilitada(), false);
    }
  });

  it('TEF-53 / TEF-28: rejeita zero e negativo independentemente do valor do slot', () => {
    ativar();
    tef28.vincularVendaAoSlotTef28({
      slot_id: 'TEF27-DEBITO',
      venda_id: 33001,
      confirmacao_manual_operador: true
    });
    const z = avaliarDecisaoLiberacaoGateHomologacaoTef53({
      liberar_gate_homologacao: true,
      confirmacao_manual_operador: true,
      modalidade: 'cartao_debito',
      valor_centavos: 0,
      venda_id: 33001,
      slot_id: 'TEF27-DEBITO'
    });
    assert.strictEqual(z.ok, false);
    assert.strictEqual(z.codigo, 'TEF53_VALOR_FORA_DO_ESCOPO');

    const n = tef28.consumirPermitFaseTef28Atomico({
      slot_id: 'TEF27-DEBITO',
      fase: 'PAGAMENTO',
      valor_centavos: -100,
      venda_id: 33001,
      confirmacao_manual_operador: true
    });
    assert.strictEqual(n.ok, false);
    assert.strictEqual(n.codigo, 'TEF28_VALOR_FORA_DO_ESCOPO');
  });

  it('bloqueio sem autorização: permit sem confirmação manual falha em qualquer valor', () => {
    ativar();
    tef28.vincularVendaAoSlotTef28({
      slot_id: 'TEF27-DEBITO',
      venda_id: 34001,
      confirmacao_manual_operador: true
    });
    for (const centavos of [100, 559, 10000]) {
      const c = tef28.consumirPermitFaseTef28Atomico({
        slot_id: 'TEF27-DEBITO',
        fase: 'PAGAMENTO',
        valor_centavos: centavos,
        venda_id: 34001
        // sem confirmacao_manual_operador
      });
      assert.strictEqual(c.ok, false);
      assert.strictEqual(c.codigo, 'TEF28_CONFIRMACAO_MANUAL_OBRIGATORIA');
      assert.strictEqual(c.dll_chamada == null || c.dll_chamada === false, true);
    }
    assert.strictEqual(transacaoRealHabilitada(), false);
  });

  it('CrtHarness: aceita 2590; rejeita zero; não dispara DLL', () => {
    const h = new DestaxaHomologacaoCrtHarness({
      modo: 'simulado',
      config: { ambiente: 'homologacao' },
      exigirGateOffNestaSprint: true
    });
    const ok = h.validarAmbiente({ valorCentavos: 2590, operacao: 'CRT' });
    assert.notStrictEqual(ok.codigo, HARNESS_ERROS.VALOR_INVALIDO);
    const z = h.validarAmbiente({ valorCentavos: 0, operacao: 'CRT' });
    assert.strictEqual(z.codigo, HARNESS_ERROS.VALOR_INVALIDO);
  });

  it('consistência PDV helper: não força teto !== 100; usa validação positiva', () => {
    const src = fs.readFileSync(PDV_HELPER, 'utf8');
    assert.doesNotMatch(src, /valorCentavos\s*!==\s*100/);
    assert.match(src, /TEF-HML-VALOR-01/);
    assert.match(src, /valorCentavos\s*<=\s*0/);
  });

  it('confirmação de isolamento: gate OFF e sem TX real nesta suíte', () => {
    assert.strictEqual(transacaoRealHabilitada(), false);
    assert.strictEqual(process.env.DESTAXA_REAL_TRANSACTION_ENABLED, '0');
  });
});
