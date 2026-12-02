'use strict';

/**
 * TEF-52 — Persistência da continuidade CRT (99) com identidade estável.
 * Banco de teste isolado. Sem DLL / NativeHost / pagamento real / ledger oficial.
 */

const path = require('path');
const os = require('os');
const crypto = require('crypto');

const DB_DIR_TESTE = path.join(os.tmpdir(), `cds-tef52-${process.pid}-${Date.now()}`);
process.env.CDS_TEST_ISOLAR_BANCO = '1';
process.env.DB_DIR = DB_DIR_TESTE;
process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';
process.env.TEF_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');

const assert = require('assert');
const { describe, it, before, after, beforeEach } = require('node:test');

const db = require('../../backend/database');
const persistencia = require('../../backend/services/tef/destaxa/destaxaContinuidadePersistencia');
const {
  ERROS_CONTINUIDADE
} = require('../../backend/services/tef/destaxa/destaxaContinuidadeContrato');
const {
  mesclarPayloadPreservandoIdentidade,
  lerPayloadTransacao
} = require('../../backend/services/tef/tefAdapterCiclo');
const {
  executarCicloCrt
} = require('../../backend/services/tef/destaxa/destaxaCrtCicloOrquestracao');
const { TIPOS_ACAO } = require('../../backend/services/tef/destaxa/destaxaConstantes');
const repository = require('../../backend/services/tef/tefRepository');

const SUFFIX = crypto.randomBytes(4).toString('hex');

function whenReady() {
  return new Promise((resolve, reject) => {
    if (typeof db.whenReady === 'function') {
      db.whenReady((err) => (err ? reject(err) : resolve()));
    } else setTimeout(resolve, 1500);
  });
}

function idsNovos(tag) {
  return {
    idempotency_key: `mrt39_tef52_${tag}_${SUFFIX}`,
    operation_id: `op_tef52_${tag}_${SUFFIX}`,
    fingerprint: crypto.createHash('md5').update(`tef52-${tag}-${SUFFIX}`).digest('hex')
  };
}

const ACAO_CARTAO = Object.freeze({
  tipo: TIPOS_ACAO.COLETA,
  mensagem: 'INSIRA OU PASSE O CARTAO',
  chave: 'transacao_cartao_numero',
  tipoDado: 'P',
  timeout: '60',
  opcoes: []
});

const ACAO_DISPLAY = Object.freeze({
  tipo: TIPOS_ACAO.DISPLAY,
  mensagem: 'PROCESSANDO',
  chave: null,
  opcoes: []
});

function bridgeSequencia(passos) {
  const fila = [...passos];
  const continues = [];
  let inicia = 0;
  let finaliza = 0;
  return {
    continues,
    get contadores() {
      return { inicia, continua: continues.length, finaliza };
    },
    async iniciarTransacaoDestaxa() {
      inicia += 1;
      return fila.shift();
    },
    async continuarTransacaoDestaxa(resposta) {
      continues.push(resposta);
      return fila.shift();
    },
    async finalizarTransacaoDestaxa() {
      finaliza += 1;
      return fila.shift() || { sucesso: true, codigoDestaxa: '00' };
    }
  };
}

function resultado99(acao) {
  return {
    sucesso: false,
    codigoDestaxa: '99',
    codigo: '99',
    requerContinuacao: true,
    financialState: 'PENDING',
    classificacao: 'ACTION_REQUIRED',
    acao,
    saida: `mensagem=${acao.mensagem || ''}`
  };
}

function resultado00() {
  return {
    sucesso: true,
    codigoDestaxa: '00',
    codigo: '00',
    requerContinuacao: false,
    financialState: 'CONFIRMED_SUCCESS',
    classificacao: 'APPROVED',
    nsu: '9001',
    autorizacao: 'ABC123',
    adquirente: 'Userede',
    bandeira: 'Visa'
  };
}

function resultadoNegado() {
  return {
    sucesso: false,
    codigoDestaxa: '05',
    codigo: '05',
    requerContinuacao: false,
    financialState: 'CONFIRMED_DENIED',
    classificacao: 'DENIED',
    mensagem: 'Negada'
  };
}

async function criarTxComIdentidade(ids) {
  return persistencia.criarTransacaoContinuidadeTeste({
    idempotencyKey: ids.idempotency_key,
    operationId: ids.operation_id,
    fingerprint: ids.fingerprint,
    valor: 1
  });
}

function criarPersistirAntesContinue(txId, ids) {
  return async ({ transactionId, acao, resposta, solicitadaEm }) => {
    assert.strictEqual(String(transactionId), String(txId));
    const sol = await persistencia.registrarSolicitacao99(transactionId, {
      acao,
      solicitadaEm
    });
    if (!sol.ok) {
      return { ok: false, codigo: sol.codigo, mensagem: sol.mensagem };
    }
    assert.strictEqual(sol.identidade.fingerprint, ids.fingerprint);
    assert.strictEqual(sol.identidade.operation_id, ids.operation_id);

    const resp = await persistencia.registrarRespostaOperador(transactionId, {
      resposta,
      exigirSolicitacao: true,
      acao,
      solicitadaEm
    });
    if (!resp.ok) {
      return { ok: false, codigo: resp.codigo, mensagem: resp.mensagem };
    }

    const despacho = await persistencia.reservarDespachoResposta(transactionId, {
      solicitadaEm,
      acao,
      identidadeEsperada: sol.identidade,
      respostaEsperada: resposta
    });
    if (!despacho.ok) {
      return { ok: false, codigo: despacho.codigo, mensagem: despacho.mensagem };
    }

    return {
      ok: true,
      duravel: true,
      confirmada: true,
      transactionId: String(transactionId),
      solicitadaEm,
      resposta: despacho.resposta,
      fingerprint: despacho.fingerprint,
      identidade: despacho.identidade,
      estadoDespacho: 'INICIADO',
      despachoId: despacho.despachoId
    };
  };
}

describe('TEF-52 persistência continuidade 99', () => {
  before(async () => {
    await whenReady();
  });

  after(async () => {
    try {
      await persistencia.limparRegistrosTesteMrt39({ incluirMrt40: true });
    } catch (_) { /* ignore */ }
  });

  beforeEach(async () => {
    await persistencia.limparRegistrosTesteMrt39({ incluirMrt40: true });
  });

  it('mesclarPayloadPreservandoIdentidade mantém persistencia/fingerprint no rewrite', () => {
    const anterior = {
      persistencia: {
        operation_id: 'op_abc',
        fingerprint: 'fp_abc',
        idempotency_key: 'mrt39_k'
      },
      identidadeAdapter: { provedor: 'destaxa' },
      continuidade: { estado: 'RESPONDIDA', respostas: [{ fingerprint: 'informacao=' }] }
    };

    const bug = mesclarPayloadPreservandoIdentidade(
      { financialState: 'UNKNOWN', continuidade: { requerContinuacao: true } },
      { identidadeAdapter: { provedor: 'destaxa' } }
    );
    assert.ok(!bug.persistencia || !bug.persistencia.fingerprint);

    const okMerge = mesclarPayloadPreservandoIdentidade(
      { financialState: 'UNKNOWN', continuidade: { requerContinuacao: true, acao: ACAO_DISPLAY } },
      anterior
    );
    assert.strictEqual(okMerge.persistencia.operation_id, 'op_abc');
    assert.strictEqual(okMerge.persistencia.fingerprint, 'fp_abc');
    assert.strictEqual(okMerge.persistencia.idempotency_key, 'mrt39_k');
    assert.strictEqual(okMerge.identidadeAdapter.provedor, 'destaxa');
  });

  it('2º 99 após pinpad_ack_vazio persiste com mesma identidade (sem novo TX_START)', async () => {
    const ids = idsNovos('multi');
    const tx = await criarTxComIdentidade(ids);
    const t1 = '2026-12-02T12:00:00.000Z';
    const t2 = '2026-12-02T12:00:07.000Z';

    const s1 = await persistencia.registrarSolicitacao99(tx.id, {
      acao: ACAO_CARTAO,
      solicitadaEm: t1
    });
    assert.strictEqual(s1.ok, true, s1.mensagem);
    assert.strictEqual(s1.identidade.fingerprint, ids.fingerprint);

    const r1 = await persistencia.registrarRespostaOperador(tx.id, {
      resposta: { informacao: '' },
      exigirSolicitacao: true,
      acao: ACAO_CARTAO,
      solicitadaEm: t1
    });
    assert.strictEqual(r1.ok, true, r1.mensagem);

    const row = await new Promise((resolve, reject) => {
      db.get('SELECT * FROM tef_transacoes WHERE id = ?', [tx.id], (e, r) => (e ? reject(e) : resolve(r)));
    });
    const payloadAntes = lerPayloadTransacao(row);
    const payloadNovo = mesclarPayloadPreservandoIdentidade(
      {
        financialState: 'UNKNOWN',
        persistencia: {
          operation_id: ids.operation_id,
          fingerprint: ids.fingerprint,
          idempotency_key: ids.idempotency_key
        },
        continuidade: {
          ...payloadAntes.continuidade,
          requerContinuacao: true,
          acao: ACAO_DISPLAY,
          solicitadaEm: t2,
          identidade: {
            transactionId: String(tx.id),
            operation_id: ids.operation_id,
            idempotency_key: ids.idempotency_key,
            fingerprint: ids.fingerprint
          }
        }
      },
      payloadAntes
    );
    await new Promise((resolve, reject) => {
      repository.atualizarTransacao(tx.id, { payload_retorno: payloadNovo }, (err) => (
        err ? reject(err) : resolve()
      ));
    });

    const s2 = await persistencia.registrarSolicitacao99(tx.id, {
      acao: ACAO_DISPLAY,
      solicitadaEm: t2
    });
    assert.strictEqual(s2.ok, true, s2.mensagem || s2.codigo);
    assert.strictEqual(s2.identidade.fingerprint, ids.fingerprint);
    assert.strictEqual(s2.identidade.operation_id, ids.operation_id);
    assert.strictEqual(s2.identidade.idempotency_key, ids.idempotency_key);
    assert.strictEqual(String(s2.identidade.transactionId), String(tx.id));
  });

  it('mesma solicitação 99 é idempotente; identidade ausente bloqueia com segurança', async () => {
    const ids = idsNovos('idem');
    const tx = await criarTxComIdentidade(ids);
    const t1 = '2026-12-02T12:10:00.000Z';

    const a = await persistencia.registrarSolicitacao99(tx.id, {
      acao: ACAO_CARTAO,
      solicitadaEm: t1
    });
    assert.strictEqual(a.ok, true);
    const b = await persistencia.registrarSolicitacao99(tx.id, {
      acao: ACAO_CARTAO,
      solicitadaEm: t1
    });
    assert.strictEqual(b.ok, true);
    assert.strictEqual(b.solicitacao99.solicitadaEm, t1);

    await new Promise((resolve, reject) => {
      repository.atualizarTransacao(tx.id, {
        payload_retorno: { continuidade: { estado: 'RESPONDIDA' } }
      }, (err) => (err ? reject(err) : resolve()));
    });
    const falha = await persistencia.registrarSolicitacao99(tx.id, {
      acao: ACAO_DISPLAY,
      solicitadaEm: '2026-12-02T12:10:10.000Z'
    });
    assert.strictEqual(falha.ok, false);
    assert.strictEqual(falha.codigo, ERROS_CONTINUIDADE.IDENTIDADE_DIVERGENTE);
  });

  it('ciclo CRT com vários 99 (ack vazio + display) até 00 — 1 TX_START, sem aprovação fictícia', async () => {
    const ids = idsNovos('crt00');
    const tx = await criarTxComIdentidade(ids);
    const bridge = bridgeSequencia([
      resultado99(ACAO_CARTAO),
      resultado99(ACAO_DISPLAY),
      resultado99(ACAO_DISPLAY),
      resultado00()
    ]);

    const ciclo = await executarCicloCrt({
      bridge,
      operacao: 'CRT',
      camposEntrada: { transacao_valor: '1.00' },
      transactionId: String(tx.id),
      maxContinues: 10,
      persistirRespostaAntesContinue: criarPersistirAntesContinue(tx.id, ids),
      persistirEvidenciasAntesFinalize: async () => ({ ok: true, confirmada: true, evidencias: {} }),
      exigirEvidenciasAntesFinalize: false
    });

    assert.strictEqual(bridge.contadores.inicia, 1);
    assert.ok(bridge.contadores.continua >= 2);
    // Não abortou por identidade incompleta no 2º/3º 99
    assert.notStrictEqual(ciclo.codigo, 'TEF_CONTINUIDADE_PERSISTENCIA_FALHOU');
    assert.notStrictEqual(ciclo.codigo, ERROS_CONTINUIDADE.IDENTIDADE_DIVERGENTE);
    assert.ok(!String(ciclo.mensagem || '').includes('identidade completa'));
    const codigoFinal = String(
      ciclo.codigoDestaxa || ciclo.resultadoUltimo?.codigoDestaxa || ciclo.codigo || ''
    );
    assert.ok(codigoFinal === '00' || ciclo.sucesso === true || ciclo.ciclo?.finalizado === true, {
      codigoFinal,
      sucesso: ciclo.sucesso,
      mensagem: ciclo.mensagem,
      passos: (ciclo.ciclo?.passos || []).map((p) => p.passo)
    });
  });

  it('ciclo CRT com vários 99 até negação — sem aprovação implícita', async () => {
    const ids = idsNovos('crtneg');
    const tx = await criarTxComIdentidade(ids);
    const bridge = bridgeSequencia([
      resultado99(ACAO_CARTAO),
      resultado99(ACAO_DISPLAY),
      resultadoNegado()
    ]);

    const ciclo = await executarCicloCrt({
      bridge,
      operacao: 'CRT',
      camposEntrada: { transacao_valor: '1.00' },
      transactionId: String(tx.id),
      maxContinues: 10,
      persistirRespostaAntesContinue: criarPersistirAntesContinue(tx.id, ids),
      persistirEvidenciasAntesFinalize: async () => ({ ok: true, confirmada: true, evidencias: {} }),
      exigirEvidenciasAntesFinalize: false
    });

    assert.strictEqual(bridge.contadores.inicia, 1);
    assert.strictEqual(ciclo.sucesso, false);
    assert.notStrictEqual(String(ciclo.codigoDestaxa || ciclo.codigo || ''), '00');
  });

  it('rewrite sem persistencia (regressão TEF-17) bloqueia 2º 99; merge correto libera', async () => {
    const ids = idsNovos('reg');
    const tx = await criarTxComIdentidade(ids);
    const t1 = '2026-12-02T13:00:00.000Z';
    const t2 = '2026-12-02T13:00:08.000Z';

    assert.strictEqual((await persistencia.registrarSolicitacao99(tx.id, {
      acao: ACAO_CARTAO, solicitadaEm: t1
    })).ok, true);
    assert.strictEqual((await persistencia.registrarRespostaOperador(tx.id, {
      resposta: { informacao: '' }, exigirSolicitacao: true, acao: ACAO_CARTAO, solicitadaEm: t1
    })).ok, true);

    await new Promise((resolve, reject) => {
      repository.atualizarTransacao(tx.id, {
        codigo_transacao: String(tx.id),
        payload_retorno: {
          financialState: 'UNKNOWN',
          continuidade: {
            estado: 'RESPONDIDA',
            requerContinuacao: true,
            acao: ACAO_DISPLAY,
            solicitadaEm: t2,
            respostas: []
          }
        }
      }, (err) => (err ? reject(err) : resolve()));
    });

    const bloqueado = await persistencia.registrarSolicitacao99(tx.id, {
      acao: ACAO_DISPLAY, solicitadaEm: t2
    });
    assert.strictEqual(bloqueado.ok, false);
    assert.strictEqual(bloqueado.codigo, ERROS_CONTINUIDADE.IDENTIDADE_DIVERGENTE);

    const payloadCorrigido = mesclarPayloadPreservandoIdentidade(
      {
        financialState: 'UNKNOWN',
        continuidade: {
          estado: 'RESPONDIDA',
          requerContinuacao: true,
          acao: ACAO_DISPLAY,
          solicitadaEm: t2,
          identidade: {
            transactionId: String(tx.id),
            operation_id: ids.operation_id,
            idempotency_key: ids.idempotency_key,
            fingerprint: ids.fingerprint
          }
        },
        persistencia: {
          operation_id: ids.operation_id,
          fingerprint: ids.fingerprint,
          idempotency_key: ids.idempotency_key
        }
      },
      {
        persistencia: {
          operation_id: ids.operation_id,
          fingerprint: ids.fingerprint,
          idempotency_key: ids.idempotency_key
        }
      }
    );
    await new Promise((resolve, reject) => {
      repository.atualizarTransacao(tx.id, {
        codigo_transacao: ids.operation_id,
        payload_retorno: payloadCorrigido
      }, (err) => (err ? reject(err) : resolve()));
    });

    const liberado = await persistencia.registrarSolicitacao99(tx.id, {
      acao: ACAO_DISPLAY, solicitadaEm: t2
    });
    assert.strictEqual(liberado.ok, true, liberado.mensagem || liberado.codigo);
  });
});
