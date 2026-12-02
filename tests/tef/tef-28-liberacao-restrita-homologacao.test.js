'use strict';

/**
 * Liberação restrita TEF-28 — PIX / débito / crédito.
 * Gate global OFF. Sem DLL financeira. Sem banco oficial.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { describe, it, before, after, beforeEach } = require('node:test');

const DestaxaRealAdapter = require('../../backend/services/tef/adapters/DestaxaRealAdapter');
const {
  OPERACOES,
  ERROS,
  REAL_TRANSACTION_ENV,
  VALOR_HOMOLOGACAO_CENTAVOS,
  EXPORTS_OBRIGATORIOS,
  ESTADOS,
  transacaoRealHabilitada
} = require('../../backend/services/tef/destaxa/destaxaConstantes');
const tef28 = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
const { IDS_PROIBIDOS } = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef27Permit');

const LEDGER_TESTE = path.join(
  os.tmpdir(),
  `cds-tef28-liberacao-${process.pid}-${Date.now()}.json`
);

function criarBridgeArmadilha() {
  const chamadas = [];
  const exportsDll = Object.fromEntries(EXPORTS_OBRIGATORIOS.map((n) => [n, true]));
  const proxy = new Proxy({}, {
    get(_t, prop) {
      if (prop === 'then') return undefined;
      if (prop === 'isLoaded') return async () => true;
      if (prop === 'load') return async () => ({ sucesso: true });
      if (prop === 'getDiagnostics') {
        return async () => ({
          dllLoaded: true,
          exportsValid: true,
          exports: exportsDll,
          dllPath: 'memoria://libdll-integracao-tef.dll',
          clientInitialized: true,
          estado: ESTADOS.CLIENT_INITIALIZED,
          clientResultCode: '00'
        });
      }
      if (prop === 'iniciarClient') {
        return async () => {
          chamadas.push({ metodo: 'iniciarClient', args: [] });
          throw new Error('INIT_CLIENT não deve ser necessário com clientInitialized');
        };
      }
      return (...args) => {
        chamadas.push({ metodo: String(prop), args });
        throw new Error(`bridge.${String(prop)} não deve ser chamado`);
      };
    }
  });
  return { proxy, chamadas };
}

function criarAdapter() {
  const armadilha = criarBridgeArmadilha();
  const adapter = new DestaxaRealAdapter(
    { provedor: 'destaxa', ambiente: 'homologacao' },
    {
      bridge: armadilha.proxy,
      sdkDetector: {
        detectarVsPagueClient: () => ({ detectado: true, executando: true, responding: true, pid: 1 }),
        detectarGertecPPC930: () => ({ detectado: true, porta: 'COM3', modelo: 'PPC930' })
      },
      configService: {
        obterConfiguracao: async () => ({
          tefProvedor: 'destaxa',
          portaCom: 'COM3',
          pinpadHabilitado: true,
          pinpadCodigo: 'PPC930'
        }),
        validarConfiguracao: () => ({ valida: true, pendencias: [] })
      }
    }
  );
  return { adapter, armadilha };
}

describe('TEF-28 liberação restrita homologação', () => {
  before(() => {
    process.env[REAL_TRANSACTION_ENV] = '0';
    tef28.configurarCaminhoLedgerParaTeste(LEDGER_TESTE);
  });

  after(() => {
    tef28.limparCaminhoLedgerDeTeste();
    try { fs.unlinkSync(LEDGER_TESTE); } catch (_) { /* ignore */ }
    try { fs.unlinkSync(`${LEDGER_TESTE}.lock`); } catch (_) { /* ignore */ }
  });

  beforeEach(() => {
    try { fs.unlinkSync(LEDGER_TESTE); } catch (_) { /* ignore */ }
    process.env[REAL_TRANSACTION_ENV] = '0';
  });

  it('gate global OFF e IDs proibidos incluem 86/87 e TEF 14/15', () => {
    assert.strictEqual(transacaoRealHabilitada(), false);
    assert.ok(IDS_PROIBIDOS.vendaIds.includes(86));
    assert.ok(IDS_PROIBIDOS.vendaIds.includes(87));
    assert.ok(IDS_PROIBIDOS.tefTransacaoIds.includes(14));
    assert.ok(IDS_PROIBIDOS.tefTransacaoIds.includes(15));
  });

  it('CRT sem permit TEF-28 é bloqueado pelo gate (sem TX_START)', async () => {
    const { adapter, armadilha } = criarAdapter();
    const prep = await adapter.prepararAutorizacao({ tipo: 'debito', valor: 1, venda_id: 9001 });
    assert.strictEqual(prep.pronto, false);
    assert.strictEqual(prep.resposta.codigo, ERROS.DESTAXA_REAL_TRANSACTION_DISABLED);
    assert.strictEqual(prep.resposta.transactionAttempted, false);
    assert.ok(!armadilha.chamadas.some((c) => /iniciarTransacao|habilitarTransacao/i.test(c.metodo)));
  });

});

describe('TEF-28 liberação restrita — permits tipados', () => {
  const frase = tef28.FRASE_CONFIRMACAO_ATIVACAO;

  before(() => {
    process.env[REAL_TRANSACTION_ENV] = '0';
    tef28.configurarCaminhoLedgerParaTeste(LEDGER_TESTE);
  });

  after(() => {
    tef28.limparCaminhoLedgerDeTeste();
    try { fs.unlinkSync(LEDGER_TESTE); } catch (_) { /* ignore */ }
  });

  beforeEach(() => {
    try { fs.unlinkSync(LEDGER_TESTE); } catch (_) { /* ignore */ }
    const ativ = tef28.ativarSessaoTef28({
      confirmacao_operador: true,
      frase_confirmacao: frase
    });
    assert.strictEqual(ativ.ok, true, ativ.mensagem || ativ.codigo);
  });

  function vincular(slotId, vendaId) {
    const out = tef28.vincularVendaAoSlotTef28({
      slot_id: slotId,
      venda_id: vendaId,
      confirmacao_manual_operador: true
    });
    assert.strictEqual(out.ok, true, out.mensagem || out.codigo);
  }

  it('débito exige permit débito (CRT) e confirmação; PIX/crédito não servem', async () => {
    vincular('TEF27-DEBITO', 9101);
    const { adapter, armadilha } = criarAdapter();

    const semConf = await adapter.prepararAutorizacao({
      tipo: 'debito',
      valor: 1,
      venda_id: 9101,
      slot_id: 'TEF27-DEBITO'
    });
    assert.strictEqual(semConf.pronto, false);
    assert.strictEqual(semConf.resposta.codigo, 'TEF28_CONFIRMACAO_MANUAL_OBRIGATORIA');

    const okDebito = await adapter.prepararAutorizacao({
      tipo: 'debito',
      valor: 1,
      venda_id: 9101,
      slot_id: 'TEF27-DEBITO',
      confirmacao_manual_operador: true
    });
    assert.strictEqual(okDebito.pronto, true);
    assert.strictEqual(okDebito.tef28.operacao, OPERACOES.CRT);
    assert.strictEqual(okDebito.contexto.operacao, OPERACOES.CRT);

    const pixNoDebito = await adapter.prepararAutorizacao({
      tipo: 'pix_tef',
      valor: 1,
      venda_id: 9101,
      confirmacao_manual_operador: true
    });
    assert.strictEqual(pixNoDebito.pronto, false);
    assert.match(String(pixNoDebito.resposta.mensagem || ''), /PIX/);

    assert.deepStrictEqual(armadilha.chamadas.filter((c) => /iniciarTransacao/i.test(c.metodo)), []);
  });

  it('crédito exige permit crédito; débito não autoriza crédito', async () => {
    vincular('TEF27-DEBITO', 9102);
    const { adapter } = criarAdapter();
    const prep = await adapter.prepararAutorizacao({
      tipo: 'credito',
      valor: 1,
      venda_id: 9102,
      confirmacao_manual_operador: true
    });
    assert.strictEqual(prep.pronto, false);
    assert.ok(
      prep.resposta.codigo === 'TEF28_PERMIT_AUSENTE'
      || prep.resposta.codigo === ERROS.DESTAXA_REAL_TRANSACTION_DISABLED
      || /permit|TEF28/i.test(String(prep.resposta.mensagem || ''))
    );

    vincular('TEF27-CREDITO', 9103);
    const okCred = await adapter.prepararAutorizacao({
      tipo: 'credito',
      valor: 1,
      venda_id: 9103,
      slot_id: 'TEF27-CREDITO',
      confirmacao_manual_operador: true
    });
    assert.strictEqual(okCred.pronto, true);
    assert.strictEqual(okCred.tef28.modalidade, 'cartao_credito');
    assert.strictEqual(okCred.tef28.operacao, OPERACOES.CRT);
  });

  it('PIX exige permit PIX; CRT não autoriza PIX', async () => {
    vincular('TEF27-DEBITO', 9104);
    const { adapter } = criarAdapter();
    const comCrt = await adapter.prepararAutorizacao({
      tipo: 'pix_tef',
      valor: 1,
      venda_id: 9104,
      confirmacao_manual_operador: true
    });
    assert.strictEqual(comCrt.pronto, false);

    vincular('TEF27-PIX', 9105);
    const okPix = await adapter.prepararAutorizacao({
      tipo: 'pix_tef',
      valor: 1,
      venda_id: 9105,
      slot_id: 'TEF27-PIX',
      confirmacao_manual_operador: true
    });
    assert.strictEqual(okPix.pronto, true);
    assert.strictEqual(okPix.tef28.operacao, OPERACOES.PIX);
    assert.strictEqual(okPix.contexto.operacao, OPERACOES.PIX);
  });

  it('valor diferente de R$1,00 e venda proibida bloqueiam antes de TX_START', async () => {
    const { adapter, armadilha } = criarAdapter();
    const valor = await adapter.prepararAutorizacao({
      tipo: 'debito',
      valor: 2,
      venda_id: 9200,
      confirmacao_manual_operador: true
    });
    assert.strictEqual(valor.pronto, false);
    assert.strictEqual(valor.resposta.transactionAttempted, false);

    const proibida = tef28.vincularVendaAoSlotTef28({
      slot_id: 'TEF27-DEBITO',
      venda_id: 87,
      confirmacao_manual_operador: true
    });
    assert.strictEqual(proibida.ok, false);
    assert.strictEqual(proibida.codigo, 'TEF28_VENDA_PROIBIDA');
    assert.deepStrictEqual(armadilha.chamadas, []);
  });

  it('permit consumido/expirado bloqueia reuso', async () => {
    vincular('TEF27-DEBITO', 9301);
    const consumo = tef28.consumirPermitFaseTef28Atomico({
      slot_id: 'TEF27-DEBITO',
      fase: 'PAGAMENTO',
      modalidade: 'cartao_debito',
      valor_centavos: VALOR_HOMOLOGACAO_CENTAVOS,
      venda_id: 9301,
      confirmacao_manual_operador: true
    });
    assert.strictEqual(consumo.ok, true);
    assert.strictEqual(consumo.permit.operacao, OPERACOES.CRT);
    assert.strictEqual(consumo.dll_chamada, false);

    const { adapter } = criarAdapter();
    const prep = await adapter.prepararAutorizacao({
      tipo: 'debito',
      valor: 1,
      venda_id: 9301,
      slot_id: 'TEF27-DEBITO',
      confirmacao_manual_operador: true
    });
    assert.strictEqual(prep.pronto, false);
    assert.strictEqual(prep.resposta.transactionAttempted, false);
  });

  it('resolverSlotPagamentoTef28PorModalidade isola modalidades', () => {
    const deb = tef28.resolverSlotPagamentoTef28PorModalidade('debito');
    const cred = tef28.resolverSlotPagamentoTef28PorModalidade('credito');
    const pix = tef28.resolverSlotPagamentoTef28PorModalidade('pix_tef');
    assert.strictEqual(deb.ok, true);
    assert.strictEqual(deb.slot.slotId, 'TEF27-DEBITO');
    assert.strictEqual(cred.slot.slotId, 'TEF27-CREDITO');
    assert.strictEqual(pix.slot.slotId, 'TEF27-PIX');
    assert.strictEqual(pix.slot.operacao, OPERACOES.PIX);
    assert.notStrictEqual(deb.slot.slotId, cred.slot.slotId);
  });

  it('autorizarPagamento sem confirmacao não chama DLL', async () => {
    vincular('TEF27-CREDITO', 9401);
    const { adapter, armadilha } = criarAdapter();
    const ret = await adapter.autorizarPagamento({
      tipo: 'credito',
      valor: 1,
      venda_id: 9401,
      slot_id: 'TEF27-CREDITO'
    });
    assert.strictEqual(ret.sucesso, false);
    assert.strictEqual(ret.transactionAttempted, false);
    assert.ok(!armadilha.chamadas.some((c) => /iniciarTransacao|habilitarTransacao/i.test(c.metodo)));
  });
});
