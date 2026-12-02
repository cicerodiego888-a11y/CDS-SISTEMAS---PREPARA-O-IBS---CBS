'use strict';

/**
 * SPRINT TEF-17 — TX_CONTINUE após leitura do cartão.
 * Reproduz o bloqueio por divergência DISPLAY pinpad_ack × displayAck persistido.
 * Sem DLL, NativeHost, PinPad, CRT real ou alteração de TEF 13 / venda 83.
 */

const assert = require('assert');
const crypto = require('crypto');

const {
  executarCicloCrt,
  resolverRespostaContinuidade,
  respostasContinuidadeEquivalentes,
  CICLO_ERROS,
  TIPOS_ACAO
} = require('../../backend/services/tef/destaxa/destaxaCrtCicloOrquestracao');
const {
  parseAcaoSolicitada,
  buildContinuaInput
} = require('../../backend/services/tef/destaxa/destaxaProtocolo');
const {
  validarContinuidadeCompleta,
  validarRespostaOperador
} = require('../../backend/services/tef/destaxa/destaxaContinuidadeContrato');

let passou = 0;
let falhou = 0;

async function test(nome, fn) {
  try {
    await fn();
    passou += 1;
    console.log(`  OK  ${nome}`);
  } catch (error) {
    falhou += 1;
    console.error(`  FALHOU  ${nome}`);
    console.error(`         ${error.stack || error.message}`);
  }
}

function identidade(txId) {
  return {
    transactionId: String(txId),
    operation_id: `op-${txId}`,
    idempotency_key: `idem-${txId}`,
    fingerprint: `fp-${txId}`
  };
}

/** Simula o adapter: valida contrato e devolve a resposta normalizada (DISPLAY → displayAck). */
function persistirComContrato(transactionId) {
  return async ({ resposta, solicitadaEm, acao }) => {
    const validacao = validarContinuidadeCompleta({
      acao,
      respostaBruta: resposta,
      transactionId,
      idempotencyKeyInformada: `idem-${transactionId}`,
      idempotencyKeyPersistida: `idem-${transactionId}`,
      solicitadaEm,
      ambienteOperador: { tty: true },
      registrarDuplicata: false
    });
    if (!validacao.ok) {
      return {
        ok: false,
        codigo: validacao.codigo || 'TEF_CONTINUIDADE_PERSISTENCIA_FALHOU',
        mensagem: validacao.mensagem || 'validação falhou'
      };
    }
    return {
      ok: true,
      duravel: true,
      confirmada: true,
      transactionId: String(transactionId),
      solicitadaEm,
      estadoDespacho: 'INICIADO',
      despachoId: crypto.randomBytes(8).toString('hex'),
      fingerprint: `fp-despacho-${transactionId}`,
      identidade: identidade(transactionId),
      resposta: validacao.resposta
    };
  };
}

function persistirFalha(codigo, mensagem) {
  return async () => ({ ok: false, codigo, mensagem });
}

function bridgeSequencia(passos) {
  let i = 0;
  const continues = [];
  return {
    continues,
    async iniciarTransacaoDestaxa() {
      return passos[i++] || { sucesso: false, codigoDestaxa: '09' };
    },
    async continuarTransacaoDestaxa(resposta) {
      continues.push(resposta);
      return passos[i++] || {
        sucesso: true,
        codigoDestaxa: '00',
        requerContinuacao: false,
        financialState: 'CONFIRMED_SUCCESS',
        classificacao: 'SUCCESS',
        saida: 'transacao_nsu=1;transacao_autorizacao=A'
      };
    },
    async finalizarTransacaoDestaxa() {
      return { sucesso: true, codigoDestaxa: '00', financialState: 'CONFIRMED_SUCCESS' };
    }
  };
}

const SAIDA_00 = {
  sucesso: true,
  codigoDestaxa: '00',
  requerContinuacao: false,
  financialState: 'CONFIRMED_SUCCESS',
  classificacao: 'SUCCESS',
  saida: 'transacao_nsu=17;transacao_autorizacao=TEF17;transacao_comprovante_1via=C;transacao_comprovante_2via=L'
};

async function main() {
  console.log('\nSPRINT TEF-17 — TX_CONTINUE após cartão\n');

  await test('1) retorno 99 após solicitação de cartão → COLETA pinpad_ack com informacao vazia', () => {
    const acao = parseAcaoSolicitada(
      'mensagem=Aguarde a passagem/inserção/aproximação do cartão no PIN-Pad.;chave=transacao_cartao_numero'
    );
    assert.strictEqual(acao.tipo, TIPOS_ACAO.COLETA);
    const resolucao = resolverRespostaContinuidade(acao, []);
    assert.strictEqual(resolucao.ok, true);
    assert.strictEqual(resolucao.origem, 'pinpad_ack_vazio');
    assert.deepStrictEqual(resolucao.resposta, { informacao: '' });
    assert.strictEqual(buildContinuaInput(resolucao.resposta).texto, '');
  });

  await test('2) cartão lido + 99 DISPLAY → displayAck (alinhado ao contrato; entrada vazia)', () => {
    const acao = parseAcaoSolicitada('mensagem=Insira/passe/aproxime o cartao no PIN-Pad');
    assert.strictEqual(acao.tipo, TIPOS_ACAO.DISPLAY);
    const resolucao = resolverRespostaContinuidade(acao, []);
    assert.strictEqual(resolucao.ok, true);
    assert.strictEqual(resolucao.origem, 'pinpad_ack_vazio');
    assert.deepStrictEqual(resolucao.resposta, { displayAck: true });
    const contrato = validarRespostaOperador(acao, resolucao.resposta);
    assert.strictEqual(contrato.ok, true);
    assert.deepStrictEqual(contrato.resposta, { displayAck: true });
    assert.ok(respostasContinuidadeEquivalentes(resolucao.resposta, contrato.resposta));
    assert.strictEqual(buildContinuaInput(resolucao.resposta).texto, '');
  });

  await test('3) regressão TEF-17: DISPLAY pinpad + persistência contratual NÃO bloqueia por deep-equal', async () => {
    const bridge = bridgeSequencia([
      {
        sucesso: false,
        codigoDestaxa: '99',
        requerContinuacao: true,
        financialState: 'PENDING',
        classificacao: 'ACTION_REQUIRED',
        acao: parseAcaoSolicitada('mensagem=Aguarde a passagem/inserção do cartão no PIN-Pad.'),
        saida: 'mensagem=Aguarde a passagem/inserção do cartão no PIN-Pad.'
      },
      SAIDA_00
    ]);
    const ciclo = await executarCicloCrt({
      bridge,
      operacao: 'CRT',
      camposEntrada: { transacao_valor: '1.00' },
      transactionId: 'tef17-display',
      maxContinues: 4,
      persistirRespostaAntesContinue: persistirComContrato('tef17-display'),
      persistirEvidenciasAntesFinalize: async () => ({ ok: true, confirmada: true, evidencias: {} }),
      exigirEvidenciasAntesFinalize: false
    });
    assert.notStrictEqual(
      ciclo.mensagem,
      'TX_CONTINUE bloqueado: reserva durável, identidade e resposta não foram confirmadas'
    );
    assert.notStrictEqual(ciclo.codigo, 'TEF_CONTINUIDADE_PERSISTENCIA_FALHOU');
    assert.ok(bridge.continues.length >= 1);
    assert.deepStrictEqual(bridge.continues[0], { displayAck: true });
  });

  await test('4) resposta ausente (COLETA tipada sem fila) bloqueia CONTINUE', () => {
    const acao = { tipo: TIPOS_ACAO.COLETA, chave: 'codigo_loja', mensagem: 'Informe o código' };
    const resolucao = resolverRespostaContinuidade(acao, []);
    assert.strictEqual(resolucao.ok, false);
    assert.strictEqual(resolucao.codigo, CICLO_ERROS.CONTINUIDADE_SEM_RESPOSTA);
  });

  await test('5) identidade ausente bloqueia CONTINUE', async () => {
    const bridge = bridgeSequencia([
      {
        sucesso: false,
        codigoDestaxa: '99',
        requerContinuacao: true,
        financialState: 'PENDING',
        classificacao: 'ACTION_REQUIRED',
        acao: { tipo: TIPOS_ACAO.DISPLAY, mensagem: 'Processando' }
      }
    ]);
    const ciclo = await executarCicloCrt({
      bridge,
      operacao: 'CRT',
      camposEntrada: { transacao_valor: '1.00' },
      transactionId: 'tef17-id',
      maxContinues: 2,
      persistirRespostaAntesContinue: async () => ({
        ok: true,
        duravel: true,
        confirmada: true,
        transactionId: 'tef17-id',
        solicitadaEm: '2026-12-01T14:58:20.000Z',
        estadoDespacho: 'INICIADO',
        despachoId: 'despacho',
        fingerprint: 'fp',
        identidade: {
          transactionId: 'tef17-id',
          operation_id: '',
          idempotency_key: 'idem',
          fingerprint: 'fp'
        },
        resposta: { displayAck: true }
      })
    });
    assert.strictEqual(ciclo.sucesso, false);
    assert.strictEqual(ciclo.inconclusivo, true);
    assert.strictEqual(ciclo.financialState, 'UNKNOWN');
    assert.strictEqual(ciclo.retryAllowed, false);
    assert.ok(String(ciclo.mensagem || '').includes('TX_CONTINUE bloqueado'));
    assert.strictEqual(bridge.continues.length, 0);
  });

  await test('6) reserva não persistida bloqueia CONTINUE', async () => {
    const bridge = bridgeSequencia([
      {
        sucesso: false,
        codigoDestaxa: '99',
        requerContinuacao: true,
        financialState: 'PENDING',
        classificacao: 'ACTION_REQUIRED',
        acao: { tipo: TIPOS_ACAO.DISPLAY, mensagem: 'Processando' }
      }
    ]);
    const ciclo = await executarCicloCrt({
      bridge,
      operacao: 'CRT',
      camposEntrada: { transacao_valor: '1.00' },
      transactionId: 'tef17-reserva',
      maxContinues: 2,
      persistirRespostaAntesContinue: persistirFalha(
        'TEF_CONTINUIDADE_PERSISTENCIA_FALHOU',
        'TX_CONTINUE bloqueado: reserva durável de uso único não confirmada'
      )
    });
    assert.strictEqual(ciclo.sucesso, false);
    assert.strictEqual(ciclo.inconclusivo, true);
    assert.strictEqual(ciclo.financialState, 'UNKNOWN');
    assert.strictEqual(ciclo.retryAllowed, false);
    assert.ok(String(ciclo.mensagem || '').includes('reserva durável'));
    assert.strictEqual(bridge.continues.length, 0);
  });

  await test('7) evento SSE tardio / resposta tardia do Client — ciclo já UNKNOWN não reenvia CONTINUE', async () => {
    let continues = 0;
    const bridge = {
      async iniciarTransacaoDestaxa() {
        return {
          sucesso: false,
          codigoDestaxa: '99',
          requerContinuacao: true,
          financialState: 'PENDING',
          classificacao: 'ACTION_REQUIRED',
          acao: { tipo: TIPOS_ACAO.DISPLAY, mensagem: 'Processando ...' }
        };
      },
      async continuarTransacaoDestaxa() {
        continues += 1;
        return SAIDA_00;
      },
      async finalizarTransacaoDestaxa() {
        throw new Error('FINALIZE não deve rodar em UNKNOWN');
      }
    };
    const ciclo = await executarCicloCrt({
      bridge,
      operacao: 'CRT',
      camposEntrada: { transacao_valor: '1.00' },
      transactionId: 'tef17-tardio',
      maxContinues: 2,
      persistirRespostaAntesContinue: persistirFalha(
        'TEF_CONTINUIDADE_PERSISTENCIA_FALHOU',
        'TX_CONTINUE bloqueado: reserva durável, identidade e resposta não foram confirmadas'
      )
    });
    assert.strictEqual(ciclo.financialState, 'UNKNOWN');
    assert.strictEqual(ciclo.retryAllowed, false);
    assert.strictEqual(continues, 0);
    const novamente = await executarCicloCrt({
      bridge,
      operacao: 'CRT',
      camposEntrada: { transacao_valor: '1.00' },
      transactionId: 'tef17-tardio',
      maxContinues: 2,
      persistirRespostaAntesContinue: persistirFalha(
        'TEF_CONTINUIDADE_PERSISTENCIA_FALHOU',
        'TX_CONTINUE bloqueado: reserva durável, identidade e resposta não foram confirmadas'
      )
    });
    assert.strictEqual(novamente.financialState, 'UNKNOWN');
    assert.strictEqual(continues, 0);
  });

  await test('8) UNKNOWN sem nova cobrança — sem FINALIZE(9) automático e sem retry', async () => {
    let finalizeCount = 0;
    const bridge = {
      async iniciarTransacaoDestaxa() {
        return {
          sucesso: false,
          codigoDestaxa: '99',
          requerContinuacao: true,
          financialState: 'PENDING',
          classificacao: 'ACTION_REQUIRED',
          acao: {
            tipo: TIPOS_ACAO.COLETA,
            chave: 'transacao_cartao_numero',
            mensagem: 'Insira o cartao'
          }
        };
      },
      async continuarTransacaoDestaxa() {
        throw new Error('TX_CONTINUE não deve ser chamado sem reserva');
      },
      async finalizarTransacaoDestaxa() {
        finalizeCount += 1;
        return { sucesso: true, codigoDestaxa: '00' };
      }
    };
    const ciclo = await executarCicloCrt({
      bridge,
      operacao: 'CRT',
      camposEntrada: { transacao_valor: '1.00' },
      transactionId: 'tef17-unknown',
      maxContinues: 2,
      persistirRespostaAntesContinue: persistirFalha(
        'TEF_CONTINUIDADE_PERSISTENCIA_FALHOU',
        'TX_CONTINUE bloqueado: reserva durável, identidade e resposta não foram confirmadas'
      )
    });
    assert.strictEqual(ciclo.inconclusivo, true);
    assert.strictEqual(ciclo.financialState, 'UNKNOWN');
    assert.strictEqual(ciclo.retryAllowed, false);
    assert.strictEqual(finalizeCount, 0);
    assert.strictEqual(ciclo.ciclo?.finalizado, false);
  });

  await test('9) equivalência informacao vazia × displayAck não libera identidade/reserva incompletas', () => {
    assert.ok(respostasContinuidadeEquivalentes({ informacao: '' }, { displayAck: true }));
    assert.ok(respostasContinuidadeEquivalentes({ displayAck: true }, { entradaVazia: true }));
    assert.ok(!respostasContinuidadeEquivalentes({ informacao: '1' }, { displayAck: true }));
    assert.ok(!respostasContinuidadeEquivalentes({ informacao: '', extra: true }, { displayAck: true }));
  });

  console.log(`\nResultado TEF-17: ${passou} ok, ${falhou} falhou\n`);
  if (falhou > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
