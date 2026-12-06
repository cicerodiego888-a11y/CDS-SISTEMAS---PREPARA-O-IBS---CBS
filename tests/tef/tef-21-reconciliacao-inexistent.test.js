/**
 * SPRINT-TEF-21 — Reconciliação oficial INEXISTENT (não cobrada).
 * node tests/tef/tef-21-reconciliacao-inexistent.test.js
 */
'use strict';

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');
const { FINANCIAL_STATES } = require('../../backend/services/tef/tefFinancialSafetyPolicy');
const tefContrato = require('../../backend/services/tef/tefContrato');
const {
  ESTADOS_FINANCEIROS_RECONCILIACAO,
  reconciliarExplicita
} = require('../../backend/services/tef/tefPendenciasService');
const {
  statusOperacionalPorFinancialStateReconciliacao,
  serializarClaimsAutorizacaoReconciliacao,
  validarAutorizacaoReconciliacao
} = require('../../backend/services/tef/destaxa/destaxaNativeHostProtocolo');
const {
  contaComoPendenciaBloqueadora,
  simularExclusividadeAposStatus
} = require('../../backend/services/tef/tefReconciliacaoAdministrativaInexistente');

let passou = 0;
let falhou = 0;

function test(nome, fn) {
  return Promise.resolve()
    .then(() => fn())
    .then(() => {
      passou += 1;
      console.log(`  OK  ${nome}`);
    })
    .catch((error) => {
      falhou += 1;
      console.error(`  FALHOU  ${nome}`);
      console.error(`         ${error && error.stack ? error.stack : error}`);
    });
}

function carregarStatusPorReconciliacao() {
  // Carrega o export sem inicializar singleton de produção com banco real.
  const tefManagerMod = require('../../backend/services/tef/TefManager');
  assert.ok(tefManagerMod.STATUS_POR_RECONCILIACAO);
  return tefManagerMod.STATUS_POR_RECONCILIACAO;
}

function criarParChaves() {
  const chaves = crypto.generateKeyPairSync('ed25519');
  return {
    privada: chaves.privateKey,
    publicaB64: chaves.publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
  };
}

function assinarClaims(claims, privada) {
  return {
    claims,
    signature: crypto.sign(
      null,
      Buffer.from(serializarClaimsAutorizacaoReconciliacao(claims), 'utf8'),
      privada
    ).toString('base64')
  };
}

function claimsInexistent(phase, hostSessionId = 'host-tef21') {
  return {
    version: 1,
    authorizationId: crypto.randomBytes(16).toString('hex'),
    hostSessionId,
    transactionId: '13',
    operation_id: '13',
    idempotency_key: 'pdv-op-58182-tef21-test',
    fingerprint: 'a3560cb466d220dfc5e722b4d8434ed8',
    financialState: FINANCIAL_STATES.INEXISTENT,
    recordStatus: phase === 'release' ? 'pendente' : 'nao_realizada',
    resultStatus: 'nao_realizada',
    usuario: 'homologacao-po',
    observacao: 'GO: NÃO COBRADA / NÃO HOUVE COBRANÇA — TEF-13',
    phase,
    issuedAt: Date.now()
  };
}

async function main() {
  console.log('\n=== SPRINT-TEF-21 — Reconciliação INEXISTENT ===\n');

  await test('contrato: INEXISTENT distinto e mapeado para nao_realizada', () => {
    const mapa = carregarStatusPorReconciliacao();
    assert.strictEqual(mapa[FINANCIAL_STATES.INEXISTENT], tefContrato.STATUS.NAO_REALIZADA);
    assert.strictEqual(mapa[FINANCIAL_STATES.INEXISTENT], 'nao_realizada');
    assert.notStrictEqual(mapa[FINANCIAL_STATES.INEXISTENT], mapa.CANCELLED);
    assert.notStrictEqual(mapa[FINANCIAL_STATES.INEXISTENT], mapa[FINANCIAL_STATES.CONFIRMED_DENIED]);
    assert.notStrictEqual(mapa[FINANCIAL_STATES.INEXISTENT], mapa[FINANCIAL_STATES.CONFIRMED_SUCCESS]);
    assert.strictEqual(
      statusOperacionalPorFinancialStateReconciliacao(FINANCIAL_STATES.INEXISTENT),
      'nao_realizada'
    );
    assert.strictEqual(ESTADOS_FINANCEIROS_RECONCILIACAO.INEXISTENT, 'INEXISTENT');
  });

  await test('INEXISTENT exige confirmacao_explicita + observação + usuário', async () => {
    await assert.rejects(
      () => reconciliarExplicita({
        transacaoId: 13,
        financialState: FINANCIAL_STATES.INEXISTENT,
        usuario: 'homologacao-po',
        observacao: 'GO não cobrada',
        confirmacao_explicita: false,
        tefManager: { reconciliarNativeHost: async () => ({}) }
      }),
      (e) => e.code === 'TEF_RECONCILIACAO_SEM_CONFIRMACAO'
    );

    await assert.rejects(
      () => reconciliarExplicita({
        transacaoId: 13,
        financialState: 'INEXISTENTE',
        usuario: 'homologacao-po',
        observacao: 'GO não cobrada',
        confirmacao_explicita: true,
        tefManager: { reconciliarNativeHost: async () => ({}) }
      }),
      (e) => e.code === 'TEF_RECONCILIACAO_INVALIDA'
    );

    const eventos = [];
    const ok = await reconciliarExplicita({
      transacaoId: 13,
      financialState: FINANCIAL_STATES.INEXISTENT,
      usuario: 'homologacao-po',
      observacao: 'GO autorizado: NÃO COBRADA / NÃO HOUVE COBRANÇA — TEF-13',
      confirmacao_explicita: true,
      tefManager: {
        async reconciliarResultadoTardio(_id, dados) {
          assert.strictEqual(dados.financialState, 'INEXISTENT');
          assert.strictEqual(dados.confirmacao_explicita, true);
          assert.strictEqual(dados.adiarPersistencia, true);
          assert.ok(String(dados.observacao).includes('NÃO COBRADA'));
          eventos.push('validar');
          return {
            transacaoId: '13',
            status: 'nao_realizada',
            financialState: 'INEXISTENT',
            travaLiberada: false,
            persistenciaAdiada: true
          };
        },
        async reconciliarNativeHost(_id, dados, resultado) {
          assert.strictEqual(dados.financialState, 'INEXISTENT');
          assert.strictEqual(resultado.status, 'nao_realizada');
          eventos.push('host');
          return {
            sucesso: true,
            transacaoId: '13',
            status: 'nao_realizada',
            financialState: 'INEXISTENT',
            travaLiberada: true
          };
        }
      },
      repository: {
        registrarLog(id, tipo, msg, payload) {
          eventos.push({ id, tipo, msg, payload });
        }
      }
    });
    assert.strictEqual(ok.sucesso, true);
    assert.strictEqual(ok.financialState, 'INEXISTENT');
    assert.strictEqual(ok.status, 'nao_realizada');
    assert.strictEqual(ok.travaLiberada, true);
    assert.strictEqual(ok.historicoRegistrado, true);
    assert.strictEqual(eventos[0], 'validar');
    assert.strictEqual(eventos[1], 'host');
    assert.strictEqual(eventos[2].tipo, 'TEF14_RECONCILIACAO_EXPLICITA');
    assert.strictEqual(eventos[2].payload.financialState, 'INEXISTENT');
  });

  await test('classificação inequívoca: financialState INEXISTENT ≠ CANCELLED no payload de auditoria', async () => {
    const logs = [];
    await reconciliarExplicita({
      transacaoId: 13,
      financialState: FINANCIAL_STATES.INEXISTENT,
      usuario: 'homologacao-po',
      observacao: 'não houve cobrança',
      confirmacao_explicita: true,
      tefManager: {
        async reconciliarResultadoTardio() {
          return {
            transacaoId: '13',
            status: 'nao_realizada',
            financialState: 'INEXISTENT',
            travaLiberada: false
          };
        },
        async reconciliarNativeHost() {
          return { sucesso: true, travaLiberada: true, financialState: 'INEXISTENT', status: 'nao_realizada' };
        }
      },
      repository: {
        registrarLog(_id, tipo, _msg, payload) {
          logs.push({ tipo, payload });
        }
      }
    });
    assert.strictEqual(logs[0].payload.financialState, 'INEXISTENT');
    assert.notStrictEqual(logs[0].payload.financialState, 'CANCELLED');
  });

  await test('protocolo NativeHost: claims INEXISTENT release/commit válidos; CANCELLED distinto', () => {
    const { privada, publicaB64 } = criarParChaves();
    const hostSessionId = 'host-tef21';
    const release = validarAutorizacaoReconciliacao(
      assinarClaims(claimsInexistent('release', hostSessionId), privada),
      publicaB64,
      hostSessionId
    );
    assert.ok(release);
    assert.strictEqual(release.financialState, 'INEXISTENT');
    assert.strictEqual(release.resultStatus, 'nao_realizada');

    const commit = validarAutorizacaoReconciliacao(
      assinarClaims(claimsInexistent('commit', hostSessionId), privada),
      publicaB64,
      hostSessionId
    );
    assert.ok(commit);
    assert.strictEqual(commit.recordStatus, 'nao_realizada');

    const cancelledClaims = {
      ...claimsInexistent('release', hostSessionId),
      financialState: 'CANCELLED',
      resultStatus: 'cancelado',
      authorizationId: crypto.randomBytes(16).toString('hex')
    };
    const cancelled = validarAutorizacaoReconciliacao(
      assinarClaims(cancelledClaims, privada),
      publicaB64,
      hostSessionId
    );
    assert.ok(cancelled);
    assert.strictEqual(cancelled.resultStatus, 'cancelado');
    assert.notStrictEqual(cancelled.resultStatus, release.resultStatus);
  });

  await test('preserva identidade: idempotency/payload/logs da TEF-13 e não mexe na venda 83', async () => {
    const identidade = {
      transactionId: '13',
      operation_id: '13',
      idempotency_key: 'pdv-op-58182-original',
      fingerprint: 'fp-tef13-original'
    };
    const payloadOriginal = {
      persistencia: { ...identidade },
      continuidade: { estado: 'UNKNOWN' },
      historicoOriginal: true
    };
    let venda83 = { id: 83, status: 'cancelada', status_pagamento: 'cancelada' };
    const logsOriginais = [
      { tipo: 'TEF_UNKNOWN_NO_RETRY', id: 1 },
      { tipo: 'CRT_CICLO', id: 2 }
    ];
    const logs = logsOriginais.slice();

    await reconciliarExplicita({
      transacaoId: 13,
      financialState: FINANCIAL_STATES.INEXISTENT,
      usuario: 'homologacao-po',
      observacao: 'GO não cobrada — preservar histórico',
      confirmacao_explicita: true,
      tefManager: {
        async reconciliarResultadoTardio() {
          return {
            transacaoId: '13',
            status: 'nao_realizada',
            financialState: 'INEXISTENT',
            identidade,
            payloadProposto: {
              ...payloadOriginal,
              reconciliacao: {
                ...identidade,
                financialState: 'INEXISTENT',
                resultStatus: 'nao_realizada',
                confirmacao_explicita: true
              }
            },
            travaLiberada: false
          };
        },
        async reconciliarNativeHost(_id, _dados, resultado) {
          assert.strictEqual(resultado.identidade.idempotency_key, 'pdv-op-58182-original');
          assert.strictEqual(resultado.payloadProposto.historicoOriginal, true);
          assert.strictEqual(resultado.payloadProposto.continuidade.estado, 'UNKNOWN');
          // reconciliação TEF não altera venda
          assert.strictEqual(venda83.status, 'cancelada');
          return { sucesso: true, travaLiberada: true, status: 'nao_realizada', financialState: 'INEXISTENT' };
        }
      },
      repository: {
        registrarLog(id, tipo) {
          logs.push({ tipo, id });
        }
      }
    });

    assert.strictEqual(venda83.id, 83);
    assert.strictEqual(venda83.status, 'cancelada');
    assert.ok(logs.some((l) => l.tipo === 'TEF_UNKNOWN_NO_RETRY'));
    assert.ok(logs.some((l) => l.tipo === 'TEF14_RECONCILIACAO_EXPLICITA'));
    assert.strictEqual(logs.filter((l) => l.tipo === 'TEF_UNKNOWN_NO_RETRY').length, 1);
  });

  await test('bloqueio global só libera após status terminal nao_realizada', () => {
    assert.strictEqual(contaComoPendenciaBloqueadora('pendente'), true);
    assert.strictEqual(contaComoPendenciaBloqueadora('nao_realizada'), false);
    assert.strictEqual(contaComoPendenciaBloqueadora('cancelado'), false);

    const antes = simularExclusividadeAposStatus(['pendente']);
    assert.strictEqual(antes.bloqueada, true);

    const depois = simularExclusividadeAposStatus(['nao_realizada']);
    assert.strictEqual(depois.bloqueada, false);
    assert.strictEqual(depois.pendentesAtivos, 0);

    // criarTransacaoExclusiva permanece intacta no repositório
    const repoSrc = fs.readFileSync(
      path.join(ROOT, 'backend/services/tef/tefRepository.js'),
      'utf8'
    );
    assert.ok(repoSrc.includes('function criarTransacaoExclusiva'));
    assert.ok(repoSrc.includes("WHERE status = 'pendente'"));
  });

  await test('repetição idempotente não duplica host nem altera resultado', async () => {
    const eventos = [];
    const primeira = await reconciliarExplicita({
      transacaoId: 13,
      financialState: FINANCIAL_STATES.INEXISTENT,
      usuario: 'homologacao-po',
      observacao: 'GO não cobrada',
      confirmacao_explicita: true,
      tefManager: {
        async reconciliarResultadoTardio() {
          eventos.push('validar-1');
          return {
            jaConcluida: true,
            transacaoId: '13',
            status: 'nao_realizada',
            financialState: 'INEXISTENT'
          };
        },
        async reconciliarNativeHost() {
          eventos.push('host-nao-deve');
          return { sucesso: true };
        }
      },
      repository: {
        registrarLog() {
          eventos.push('log-nao-deve');
        }
      }
    });
    assert.strictEqual(primeira.sucesso, true);
    assert.strictEqual(primeira.travaLiberada, true);
    assert.strictEqual(primeira.historicoRegistrado, false);
    assert.deepStrictEqual(eventos, ['validar-1']);

    const segunda = await reconciliarExplicita({
      transacaoId: 13,
      financialState: FINANCIAL_STATES.INEXISTENT,
      usuario: 'homologacao-po',
      observacao: 'GO não cobrada',
      confirmacao_explicita: true,
      tefManager: {
        async reconciliarResultadoTardio() {
          eventos.push('validar-2');
          return {
            jaConcluida: true,
            transacaoId: '13',
            status: 'nao_realizada',
            financialState: 'INEXISTENT'
          };
        },
        async reconciliarNativeHost() {
          eventos.push('host-2');
          return { sucesso: true };
        }
      },
      repository: {
        registrarLog() {
          eventos.push('log-2');
        }
      }
    });
    assert.strictEqual(segunda.status, 'nao_realizada');
    assert.strictEqual(segunda.financialState, 'INEXISTENT');
    assert.deepStrictEqual(eventos, ['validar-1', 'validar-2']);
  });

  await test('path admin 51.27 permanece restrito a id=1 (não solução TEF-13)', () => {
    const adminSrc = fs.readFileSync(
      path.join(ROOT, 'backend/services/tef/tefReconciliacaoAdministrativaInexistente.js'),
      'utf8'
    );
    assert.ok(adminSrc.includes('TEF_RECONC_INEXISTENTE_ID_NAO_AUTORIZADO'));
    assert.ok(adminSrc.includes('id=1') || adminSrc.includes('OPERACAO_AUTORIZADA_51_27'));
    const pendSrc = fs.readFileSync(
      path.join(ROOT, 'backend/services/tef/tefPendenciasService.js'),
      'utf8'
    );
    assert.ok(pendSrc.includes('Path admin 51.27'));
  });

  console.log(`\n${passou} ok, ${falhou} falha(s)`);
  if (falhou > 0) process.exitCode = 1;
}

main();
