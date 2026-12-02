'use strict';

/**
 * TEF-13 — classificação/timeout cloud e TABELA EXPIRADA (mocks only).
 * Sem CRT/TX real, sem NativeHost, sem PinPad.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..', '..');
const {
  classificarCodigoTransacao,
  evidenciarAbortoTimeoutDestaxa,
  parseParametrosDestaxa
} = require(path.join(ROOT, 'backend/services/tef/destaxa/destaxaProtocolo'));
const {
  CLASSIFICACAO_CODIGO,
  inspecionarGateFinanceiro,
  transacaoRealHabilitada
} = require(path.join(ROOT, 'backend/services/tef/destaxa/destaxaConstantes'));
const {
  classificarResultadoFinanceiro,
  FINANCIAL_STATES
} = require(path.join(ROOT, 'backend/services/tef/tefFinancialSafetyPolicy'));
const {
  executarCicloCrt
} = require(path.join(ROOT, 'backend/services/tef/destaxa/destaxaCrtCicloOrquestracao'));

const SAIDA_78 = 'transacao_resposta=78;mensagem=Tempo de resposta foi excedido. Isso pode ser momentaneo. Tente novamente;';

test('gate permanece OFF nesta sprint', () => {
  const gate = inspecionarGateFinanceiro();
  assert.equal(gate.habilitado, false);
  assert.equal(transacaoRealHabilitada(), false);
});

test('09+78 → TIMEOUT/UNKNOWN (não recusa)', () => {
  assert.equal(evidenciarAbortoTimeoutDestaxa(SAIDA_78, '09'), true);
  const c = classificarCodigoTransacao('09', { saida: SAIDA_78 });
  assert.equal(c.classificacao, CLASSIFICACAO_CODIGO.TIMEOUT);
  assert.equal(c.financialState, FINANCIAL_STATES.UNKNOWN);
  const fin = classificarResultadoFinanceiro({
    codigoDestaxa: '09',
    parametros: parseParametrosDestaxa(SAIDA_78)
  });
  assert.equal(fin.financialState, FINANCIAL_STATES.UNKNOWN);
  assert.equal(fin.retryAllowed, false);
});

test('09 puro permanece DENIED', () => {
  const c = classificarCodigoTransacao('09');
  assert.equal(c.classificacao, CLASSIFICACAO_CODIGO.DENIED);
});

test('08 → TIMEOUT/UNKNOWN', () => {
  const c = classificarCodigoTransacao('08');
  assert.equal(c.classificacao, CLASSIFICACAO_CODIGO.TIMEOUT);
  assert.equal(c.financialState, FINANCIAL_STATES.UNKNOWN);
});

test('99 ACTION_REQUIRED não é timeout nem recusa', () => {
  const c = classificarCodigoTransacao('99');
  assert.equal(c.classificacao, CLASSIFICACAO_CODIGO.ACTION_REQUIRED);
  assert.notEqual(c.financialState, FINANCIAL_STATES.CONFIRMED_DENIED);
});

test('simulação desconexão cloud 15s → ciclo UNKNOWN sem finaliza(9)', async () => {
  const chamadas = { finalize: [] };
  const bridge = {
    async iniciarTransacaoDestaxa() {
      return {
        sucesso: false,
        codigoDestaxa: '99',
        classificacao: CLASSIFICACAO_CODIGO.ACTION_REQUIRED,
        requerContinuacao: true,
        financialState: 'PENDING',
        saida: 'mensagem=Aguarde a passagem/inserção/aproximação do cartão no PIN-Pad.;chave=transacao_cartao_numero;',
        acao: {
          tipo: 'COLETA',
          mensagem: 'Aguarde a passagem/inserção/aproximação do cartão no PIN-Pad.',
          chave: 'transacao_cartao_numero'
        },
        contexto: { transactionId: '12' }
      };
    },
    async continuarTransacaoDestaxa() {
      // Simula retorno após ~15s de espera cloud sem resposta de aplicação
      return {
        sucesso: false,
        codigoDestaxa: '09',
        classificacao: CLASSIFICACAO_CODIGO.TIMEOUT,
        financialState: FINANCIAL_STATES.UNKNOWN,
        estado: 'TIMEOUT',
        saida: SAIDA_78,
        parametros: parseParametrosDestaxa(SAIDA_78),
        contexto: { transactionId: '12' }
      };
    },
    async finalizarTransacaoDestaxa(conf) {
      chamadas.finalize.push(conf);
      return { sucesso: true, codigoDestaxa: '00' };
    },
    getOrquestradorTransacao() {
      return { _driver: { nome: 'mock' } };
    }
  };

  const persistirRespostaAntesContinue = async ({ resposta, solicitadaEm }) => ({
    ok: true,
    duravel: true,
    confirmada: true,
    transactionId: '12',
    solicitadaEm,
    estadoDespacho: 'INICIADO',
    despachoId: 'despacho-tef13',
    fingerprint: 'fp-tef13-aaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    resposta,
    identidade: {
      transactionId: '12',
      operation_id: 'op-tef13',
      idempotency_key: 'idem-tef13',
      fingerprint: 'fp-tef13-aaaaaaaaaaaaaaaaaaaaaaaaaaaa'
    }
  });

  const ciclo = await executarCicloCrt({
    bridge,
    operacao: 'CRT',
    camposEntrada: { transacao_valor: '1.00' },
    transactionId: '12',
    persistirRespostaAntesContinue
  });

  assert.equal(ciclo.inconclusivo, true);
  assert.equal(ciclo.financialState, FINANCIAL_STATES.UNKNOWN);
  assert.deepEqual(chamadas.finalize, []);
});

test('artefato TABELA EXPIRADA documentado (TLI 020) sem inventar comando de update', () => {
  const diag = path.join(ROOT, 'docs/homologacao/tef/SPRINT-TEF-13/diag-timeout-tabela.json');
  assert.ok(fs.existsSync(diag), 'diag-timeout-tabela.json deve existir após diagnóstico');
  const j = JSON.parse(fs.readFileSync(diag, 'utf8'));
  assert.ok(j.tabelaExpirada);
  assert.match(j.tabelaExpirada.origem, /TLI/);
  assert.match(j.tabelaExpirada.procedimentoOficialLocal, /Destaxa\/ACB/);
  assert.equal(j.classificacaoTimeout.hipotese, 'C');
  assert.ok(j.connectDisconnectPairs.some((p) => p.duracaoMs >= 14000 && p.duracaoMs <= 16000));
});

test('PDV: timeout 09+78 não libera nova cobrança como cancelamento', () => {
  const Idem = require(path.join(ROOT, 'frontend/shared/js/tefIdempotencia.js'));
  const c = Idem.classificarResposta({
    status: 'negado',
    mensagem: 'Tempo de resposta foi excedido. Isso pode ser momentaneo. Tente novamente',
    financialState: 'UNKNOWN',
    codigo: '09',
    retryAllowed: false
  });
  assert.equal(c.inconclusivo, true);
  assert.equal(c.negado, false);
});
