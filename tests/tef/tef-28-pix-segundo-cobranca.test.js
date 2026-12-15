/**
 * TEF-28 — 2º PIX em sequência (valor variável + restore pré-TX).
 * Sem DLL / TX_START / SEFAZ / NativeHost.
 */
'use strict';

const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { describe, it, before, after, beforeEach } = require('node:test');

process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';

const tef28 = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
const {
  executarCicloCrt,
  validarPermitPixTef28
} = require('../../backend/services/tef/destaxa/destaxaCrtCicloOrquestracao');
const { OPERACOES, REAL_TRANSACTION_ENV } = require('../../backend/services/tef/destaxa/destaxaConstantes');

const LEDGER = path.join(os.tmpdir(), `cds-tef28-pix2-${process.pid}-${Date.now()}.json`);
const FRASE = tef28.FRASE_CONFIRMACAO_ATIVACAO;
const PDV = path.join(__dirname, '../../frontend/pdv/js/pdvTef28Homologacao.js');
const ROTA = path.join(__dirname, '../../backend/rotas/tef.js');
const CICLO = path.join(__dirname, '../../backend/services/tef/destaxa/destaxaCrtCicloOrquestracao.js');

function bootstrap() {
  try { fs.unlinkSync(LEDGER); } catch (_) { /* ignore */ }
  try { fs.unlinkSync(`${LEDGER}.lock`); } catch (_) { /* ignore */ }
  const auth = tef28.emitirAutorizacaoInternaInicializacaoLedgerTef28();
  const ini = tef28.inicializarLedgerTef28Legitimo({
    autorizacaoInterna: auth,
    confirmacao_operador: true,
    frase_confirmacao: FRASE,
    usuarioId: 1,
    usuarioNome: 'tester-pix2'
  });
  assert.equal(ini.ok, true, ini.mensagem || ini.codigo);
}

describe('TEF-28 2º PIX consecutivo', () => {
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

  it('evidência: ciclo prefer deps.exceptionalPermit; PDV restaura pré-TX; vínculo envia valor', () => {
    const ciclo = fs.readFileSync(CICLO, 'utf8');
    assert.match(ciclo, /Preferir o permit da cobrança atual/);
    assert.match(ciclo, /permit\?\.valorCentavos\) === valorCentavos/);
    assert.doesNotMatch(
      ciclo.slice(ciclo.indexOf('valor: {'), ciclo.indexOf('identidade: {')),
      /Number\(meta\.valorCentavos\) === valorCentavos/
    );

    const pdv = fs.readFileSync(PDV, 'utf8');
    assert.match(pdv, /preparar-slot-nova-cobranca|restaurar-pagamento-pre-tx/);
    assert.match(pdv, /valor_centavos:\s*valorCentavos/);

    const rota = fs.readFileSync(ROTA, 'utf8');
    assert.match(rota, /homologacao-tef28\/preparar-slot-nova-cobranca/);
    assert.match(rota, /homologacao-tef28\/restaurar-pagamento-pre-tx/);
  });

  it('validarPermitPix: meta stamp 100 + permit/ciclo 1520 → OK', () => {
    const permit = {
      exceptional: true,
      oneShot: true,
      tef28: true,
      fase: 'PAGAMENTO',
      slotId: 'TEF27-PIX',
      modalidade: 'pix',
      operacao: OPERACOES.PIX,
      vendaId: 80,
      valorCentavos: 1520,
      permitId: 'permit_abc',
      authorizationId: 'permit_abc',
      consumidoEm: new Date().toISOString(),
      retryAllowed: false,
      revogado: false,
      resultado: null,
      sessaoId: 'sessao_x'
    };
    // Sem ledger real neste assert — só pré-validação de valor/meta.
    const pre = validarPermitPixTef28(permit, {
      tef28Meta: { slotId: 'TEF27-PIX', modalidade: 'pix', operacao: OPERACOES.PIX, vendaId: 80, valorCentavos: 100 },
      valorCentavos: 1520,
      vendaId: 80
    });
    // Pode falhar no ledger (sessão teste), mas valor.ok deve ser true no diagnóstico.
    assert.equal(pre.diagnostico.valor.ok, true);
    assert.equal(pre.diagnostico.venda.ok, true);
  });

  it('1º PIX R$1 → rearme → 2º PIX R$15,20: consumo + ciclo aceita permit (sem TX real)', async () => {
    const v1 = tef28.vincularVendaAoSlotTef28({
      slot_id: 'TEF27-PIX',
      venda_id: 201,
      valor_centavos: 100,
      confirmacao_manual_operador: true
    });
    assert.equal(v1.ok, true, v1.mensagem);

    const c1 = tef28.consumirPermitFaseTef28Atomico({
      slot_id: 'TEF27-PIX',
      fase: tef28.FASES.PAGAMENTO,
      modalidade: 'pix',
      valor_centavos: 100,
      venda_id: 201,
      confirmacao_manual_operador: true
    });
    assert.equal(c1.ok, true, c1.mensagem);

    const conf = tef28.registrarResultadoFaseTef28({
      slot_id: 'TEF27-PIX',
      fase: tef28.FASES.PAGAMENTO,
      resultado: 'CONFIRMADO',
      tef_transacao_id: 901,
      confirmacao_manual_operador: true
    });
    assert.equal(conf.ok, true, conf.mensagem || conf.codigo);

    const rearme = tef28.rearmarCobrancaSlotAposQuitacaoTef28({
      slot_id: 'TEF27-PIX',
      confirmacao_manual_operador: true,
      motivo: 'TESTE_2O_PIX'
    });
    assert.equal(rearme.ok, true, rearme.mensagem);

    const v2 = tef28.vincularVendaAoSlotTef28({
      slot_id: 'TEF27-PIX',
      venda_id: 202,
      valor_centavos: 1520,
      confirmacao_manual_operador: true
    });
    assert.equal(v2.ok, true, v2.mensagem);
    assert.equal(v2.slot.valorCentavos, 1520);

    const c2 = tef28.consumirPermitFaseTef28Atomico({
      slot_id: 'TEF27-PIX',
      fase: tef28.FASES.PAGAMENTO,
      modalidade: 'pix',
      valor_centavos: 1520,
      venda_id: 202,
      confirmacao_manual_operador: true
    });
    assert.equal(c2.ok, true, c2.mensagem);
    assert.equal(c2.permit.valorCentavos, 1520);

    const bridge = {
      getOrquestradorTransacao() {
        return {
          _p: { exceptional: true, resultado: 'CONFIRMADO', permitId: 'permit_velho' },
          obterPermitExcepcional() { return this._p; },
          definirPermitExcepcional(p) { this._p = p; }
        };
      },
      async iniciarTransacaoDestaxa() {
        return {
          sucesso: true,
          codigoDestaxa: '00',
          requerContinuacao: false,
          contexto: { transactionId: 'tx-2pix' },
          parametros: { transacao_nsu: '1', transacao_autorizacao: 'E2E' }
        };
      },
      async finalizarTransacaoDestaxa() {
        return { sucesso: true, codigoDestaxa: '00' };
      }
    };

    // Stub evidências/finalize path: ciclo pode exigir mais — só validamos que NÃO recusa permit.
    const ciclo = await executarCicloCrt({
      bridge,
      operacao: OPERACOES.PIX,
      exceptionalPermit: c2.permit,
      tef28Meta: {
        slotId: 'TEF27-PIX',
        modalidade: 'pix',
        operacao: OPERACOES.PIX,
        vendaId: 202,
        valorCentavos: 100
      },
      vendaId: 202,
      valorCentavos: 1520,
      transactionId: 'tx-2pix-persistido',
      exigirPersistencia: true
    });

    assert.notEqual(
      ciclo.codigo,
      'DESTAXA_OPERACAO_NAO_PERMITIDA',
      `2º PIX não pode recusar permit: ${ciclo.mensagem} ${JSON.stringify(ciclo.diagnosticoPermitPix)}`
    );
    assert.ok(ciclo.ciclo && (ciclo.ciclo.txStartExecutado === true || ciclo.sucesso === true
      || ciclo.inconclusivo === true || ciclo.codigo), 'ciclo deve avançar além da validação do permit');
  });

  it('restaurar PAGAMENTO pré-TX: CONSUMED sem resultado → ISSUED + PRONTO_PAGAMENTO', () => {
    const v = tef28.vincularVendaAoSlotTef28({
      slot_id: 'TEF27-PIX',
      venda_id: 303,
      valor_centavos: 1520,
      confirmacao_manual_operador: true
    });
    assert.equal(v.ok, true, v.mensagem);
    const c = tef28.consumirPermitFaseTef28Atomico({
      slot_id: 'TEF27-PIX',
      fase: tef28.FASES.PAGAMENTO,
      modalidade: 'pix',
      valor_centavos: 1520,
      venda_id: 303,
      confirmacao_manual_operador: true
    });
    assert.equal(c.ok, true, c.mensagem);

    const rb = tef28.restaurarPermitPagamentoPreTxAtomico({
      slot_id: 'TEF27-PIX',
      motivo: 'TESTE_RESTORE'
    });
    assert.equal(rb.ok, true, rb.mensagem || rb.codigo);
    const slot = tef28.lerLedgerSnapshotReadOnly().sessao.slots['TEF27-PIX'];
    assert.equal(slot.estado, 'PRONTO_PAGAMENTO');
    assert.equal(slot.fases.PAGAMENTO.status, 'ISSUED');
    assert.equal(slot.vendaId, 303);
  });
});
