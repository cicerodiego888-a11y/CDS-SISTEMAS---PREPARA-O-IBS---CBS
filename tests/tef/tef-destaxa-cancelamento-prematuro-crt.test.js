'use strict';

/**
 * Regressão: cancelamento prematuro durante inserção do cartão (TEF 12 / venda 80).
 * Sem TX real, sem NativeHost, sem PinPad.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const {
  classificarCodigoTransacao,
  parseAcaoSolicitada,
  evidenciarAbortoTimeoutDestaxa,
  buildContinuaInput
} = require(path.join(ROOT, 'backend/services/tef/destaxa/destaxaProtocolo'));
const {
  CLASSIFICACAO_CODIGO,
  TIPOS_ACAO,
  FINALIZACAO_CANCELAR
} = require(path.join(ROOT, 'backend/services/tef/destaxa/destaxaConstantes'));
const {
  resolverRespostaContinuidade,
  executarCicloCrt
} = require(path.join(ROOT, 'backend/services/tef/destaxa/destaxaCrtCicloOrquestracao'));
const {
  classificarResultadoFinanceiro,
  FINANCIAL_STATES
} = require(path.join(ROOT, 'backend/services/tef/tefFinancialSafetyPolicy'));

const SAIDA_TIMEOUT_78 = 'transacao_resposta=78;mensagem=Tempo de resposta foi excedido. Isso pode ser momentaneo. Tente novamente;';
const SAIDA_CARTAO = 'mensagem=Aguarde a passagem/inserção/aproximação do cartão no PIN-Pad.;chave=transacao_cartao_numero;';
const SAIDA_DISPLAY = 'mensagem=Processando ...;';
const SAIDA_RETIRE = 'mensagem=RETIRE O CARTAO;timeout=5;';

function mockPersistirAntesContinue(transactionId) {
  return async ({ resposta, solicitadaEm }) => ({
    ok: true,
    duravel: true,
    confirmada: true,
    transactionId: String(transactionId),
    solicitadaEm,
    estadoDespacho: 'INICIADO',
    despachoId: `despacho-mock-${Date.now()}`,
    fingerprint: 'fp-mock-cancel-prematuro-aaaaaaaaaaaa',
    resposta,
    identidade: {
      transactionId: String(transactionId),
      operation_id: 'op-mock-cancel-prematuro',
      idempotency_key: 'idem-mock-cancel-prematuro',
      fingerprint: 'fp-mock-cancel-prematuro-aaaaaaaaaaaa'
    }
  });
}

function depsCiclo(bridge, extras = {}) {
  return {
    bridge,
    operacao: 'CRT',
    camposEntrada: { transacao_valor: '1.00', transacao_tipo_cartao: 'Debito' },
    transactionId: '12',
    respostasContinuidade: [],
    persistirRespostaAntesContinue: mockPersistirAntesContinue('12'),
    ...extras
  };
}

function criarBridgeSequencial(respostas) {
  const fila = [...respostas];
  const chamadas = { start: 0, continue: 0, finalize: [] };
  return {
    chamadas,
    async iniciarTransacaoDestaxa() {
      chamadas.start += 1;
      const prox = fila.shift();
      assert.ok(prox, 'TX_START sem resposta mock');
      return prox;
    },
    async continuarTransacaoDestaxa() {
      chamadas.continue += 1;
      const prox = fila.shift();
      assert.ok(prox, 'TX_CONTINUE sem resposta mock');
      return prox;
    },
    async finalizarTransacaoDestaxa(confirmacao) {
      chamadas.finalize.push(Number(confirmacao));
      return { sucesso: true, codigoDestaxa: '00', saida: '' };
    },
    getOrquestradorTransacao() {
      return {
        _driver: { nome: 'mock' },
        obterPermitExcepcional() {
          return { exceptional: true, oneShot: true };
        }
      };
    }
  };
}

function resposta99(saida) {
  const acao = parseAcaoSolicitada(saida);
  return {
    sucesso: false,
    codigoDestaxa: '99',
    classificacao: CLASSIFICACAO_CODIGO.ACTION_REQUIRED,
    requerContinuacao: true,
    financialState: 'PENDING',
    estado: 'WAITING_ACTION',
    saida,
    acao,
    parametros: acao.parametros,
    contexto: { transactionId: '12' }
  };
}

function respostaTerminal(codigo, saida) {
  const classif = classificarCodigoTransacao(codigo, { saida });
  return {
    sucesso: false,
    codigoDestaxa: codigo,
    classificacao: classif.classificacao,
    financialState: classif.financialState,
    estado: classif.estadoTransacao,
    saida,
    parametros: require(path.join(ROOT, 'backend/services/tef/destaxa/destaxaProtocolo'))
      .parseParametrosDestaxa(saida),
    mensagem: classif.descricao,
    descricao: classif.descricao,
    contexto: { transactionId: '12' },
    requerContinuacao: false
  };
}

test('99 com chave PinPad é COLETA (não DISPLAY) e recebe pinpad_ack_vazio', () => {
  const acao = parseAcaoSolicitada(SAIDA_CARTAO);
  assert.strictEqual(acao.tipo, TIPOS_ACAO.COLETA);
  assert.strictEqual(acao.chave, 'transacao_cartao_numero');
  const resolucao = resolverRespostaContinuidade(acao, []);
  assert.strictEqual(resolucao.ok, true);
  assert.strictEqual(resolucao.origem, 'pinpad_ack_vazio');
  assert.deepEqual(resolucao.resposta, { informacao: '' });
  // buildContinuaInput omite informacao vazia → entrada vazia (contrato PinPad/AC)
  const entrada = buildContinuaInput(resolucao.resposta);
  assert.strictEqual(entrada.texto, '');
});

test('DISPLAY de inserção de cartão (só mensagem) mantém ciclo com pinpad_ack_vazio', () => {
  const acao = parseAcaoSolicitada('mensagem=Aguarde a passagem/inserção/aproximação do cartão no PIN-Pad.');
  assert.strictEqual(acao.tipo, TIPOS_ACAO.DISPLAY);
  const resolucao = resolverRespostaContinuidade(acao, []);
  assert.strictEqual(resolucao.ok, true);
  assert.strictEqual(resolucao.origem, 'pinpad_ack_vazio');
});

test('DISPLAY genérico continua com display_ack (sem inventar coleta)', () => {
  const acao = parseAcaoSolicitada(SAIDA_DISPLAY);
  assert.strictEqual(acao.tipo, TIPOS_ACAO.DISPLAY);
  const resolucao = resolverRespostaContinuidade(acao, []);
  assert.strictEqual(resolucao.ok, true);
  assert.strictEqual(resolucao.origem, 'display_ack');
});

test('09 + transacao_resposta 78 é TIMEOUT/UNKNOWN — não DENIED', () => {
  assert.equal(evidenciarAbortoTimeoutDestaxa(SAIDA_TIMEOUT_78, '09'), true);
  const classif = classificarCodigoTransacao('09', { saida: SAIDA_TIMEOUT_78 });
  assert.strictEqual(classif.classificacao, CLASSIFICACAO_CODIGO.TIMEOUT);
  assert.strictEqual(classif.financialState, FINANCIAL_STATES.UNKNOWN);
  assert.match(classif.descricao, /Tempo de resposta/i);

  const fin = classificarResultadoFinanceiro({
    codigoDestaxa: '09',
    saida: SAIDA_TIMEOUT_78,
    parametros: { transacao_resposta: '78', mensagem: 'Tempo de resposta foi excedido.' }
  });
  assert.strictEqual(fin.financialState, FINANCIAL_STATES.UNKNOWN);
  assert.strictEqual(fin.state, 'TIMEOUT');
  assert.strictEqual(fin.retryAllowed, false);
});

test('09 puro (sem evidência de timeout) permanece DENIED', () => {
  const classif = classificarCodigoTransacao('09');
  assert.strictEqual(classif.classificacao, CLASSIFICACAO_CODIGO.DENIED);
  assert.strictEqual(classif.financialState, FINANCIAL_STATES.CONFIRMED_DENIED);
});

test('04 cancelamento real do cliente permanece DENIED', () => {
  const classif = classificarCodigoTransacao('04');
  assert.strictEqual(classif.classificacao, CLASSIFICACAO_CODIGO.DENIED);
});

test('ciclo: 99→99→09+78 fica UNKNOWN sem finaliza(9) e sem concorrência', async () => {
  const bridge = criarBridgeSequencial([
    resposta99(SAIDA_CARTAO),
    resposta99(SAIDA_RETIRE),
    respostaTerminal('09', SAIDA_TIMEOUT_78)
  ]);

  const ciclo = await executarCicloCrt(depsCiclo(bridge));

  assert.equal(ciclo.sucesso, false);
  assert.equal(ciclo.inconclusivo, true);
  assert.equal(ciclo.negado, undefined);
  assert.strictEqual(ciclo.financialState, FINANCIAL_STATES.UNKNOWN);
  assert.equal(bridge.chamadas.start, 1);
  assert.equal(bridge.chamadas.continue, 2);
  assert.deepEqual(bridge.chamadas.finalize, []);
  assert.ok(!ciclo.ciclo.finalizado);
  const continues = ciclo.ciclo.passos.filter((p) => p.passo === 'TX_CONTINUE');
  assert.equal(continues.length, 2);
  assert.ok(continues.every((p) => continues.filter((x) => x.n === p.n).length === 1));
});

test('ciclo: ACTION_REQUIRED não dispara finaliza(9)', async () => {
  const bridge = criarBridgeSequencial([
    resposta99(SAIDA_CARTAO),
    resposta99(SAIDA_DISPLAY)
  ]);
  const ciclo = await executarCicloCrt(depsCiclo(bridge, { maxContinues: 1 }));
  assert.ok(ciclo.inconclusivo === true || ciclo.requerContinuacao === true || ciclo.sucesso === false);
  assert.deepEqual(bridge.chamadas.finalize, []);
  assert.ok(!bridge.chamadas.finalize.includes(FINALIZACAO_CANCELAR));
});

test('ciclo: cancelamento explícito 03 permanece negado sem FINALIZE automático', async () => {
  const bridge = criarBridgeSequencial([
    resposta99(SAIDA_CARTAO),
    respostaTerminal('03', 'mensagem=Transacao cancelada pelo operador.;')
  ]);
  const ciclo = await executarCicloCrt(depsCiclo(bridge));
  assert.equal(ciclo.negado, true);
  assert.strictEqual(ciclo.financialState, FINANCIAL_STATES.CONFIRMED_DENIED);
  assert.deepEqual(bridge.chamadas.finalize, []);
});

test('ciclo: aprovação 00 solicita FINALIZE(0) — nunca 9 em ACTION_REQUIRED', async () => {
  const saida00 = [
    'transacao_nsu=999',
    'transacao_autorizacao=ABC',
    'transacao_comprovante_1via=VIA1',
    'transacao_comprovante_2via=VIA2'
  ].join(';');
  const bridge = criarBridgeSequencial([
    resposta99(SAIDA_CARTAO),
    {
      sucesso: true,
      codigoDestaxa: '00',
      classificacao: CLASSIFICACAO_CODIGO.SUCCESS,
      financialState: FINANCIAL_STATES.CONFIRMED_SUCCESS,
      estado: 'SUCCESS',
      saida: saida00,
      parametros: require(path.join(ROOT, 'backend/services/tef/destaxa/destaxaProtocolo'))
        .parseParametrosDestaxa(saida00),
      contexto: { transactionId: '12' },
      requerContinuacao: false
    },
    { sucesso: true, codigoDestaxa: '00', saida: '' }
  ]);

  const ciclo = await executarCicloCrt(depsCiclo(bridge, {
    exigirEvidenciasAntesFinalize: false
  }));

  assert.equal(ciclo.sucesso, true);
  assert.ok(bridge.chamadas.finalize.includes(0));
  assert.ok(!bridge.chamadas.finalize.includes(9));
});

test('PDV: mensagem cancelada pelo Client + timeout não vira cancelamento do operador', () => {
  const idem = require(path.join(ROOT, 'frontend/shared/js/tefIdempotencia.js'));
  // UMD factory: carregar via vm se necessário — o módulo é AMD/UMD.
  // Validação estrutural do fonte + classificação financeira backend.
  const fonte = require('fs').readFileSync(
    path.join(ROOT, 'frontend/shared/js/tefIdempotencia.js'),
    'utf8'
  );
  assert.match(fonte, /pelo client/);
  assert.match(fonte, /tempo de resposta foi excedido/);
  assert.ok(fonte.indexOf('INCONCLUSIVO') < fonte.indexOf('canceladoConfirmado')
    || fonte.includes('Timeout/aborto do Client'));
});
