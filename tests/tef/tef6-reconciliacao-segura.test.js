/**
 * Correção da reconciliação tardia da TEF 6.
 * Executar: node tests/tef/tef6-reconciliacao-segura.test.js
 */
'use strict';

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dirTeste = fs.mkdtempSync(path.join(os.tmpdir(), 'cds-tef6-recon-'));
process.env.DB_DIR = dirTeste;
process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';

const { DatabaseSync } = require('node:sqlite');
const { permitExcluiIdentidade } = require('../../backend/services/tef/tefBootstrapBloqueio');
const { atualizarTransacaoNaConexao } = require('../../backend/services/tef/tefRepository');
const database = require('../../backend/database');
const { DestaxaNativeHostRuntime } = require('../../backend/services/tef/destaxa/DestaxaNativeHost');
const DestaxaTransacaoOrquestrador = require('../../backend/services/tef/destaxa/destaxaTransacaoOrquestrador');
const {
  OPERACOES_HOST,
  PROTOCOLO,
  ESTADOS_BOOTSTRAP,
  criarRequest,
  serializarClaimsBootstrapSeguranca,
  serializarClaimsAutorizacaoReconciliacao
} = require('../../backend/services/tef/destaxa/destaxaNativeHostProtocolo');
const { FINANCIAL_STATES } = require('../../backend/services/tef/tefFinancialSafetyPolicy');
const { reconciliarExplicita } = require('../../backend/services/tef/tefPendenciasService');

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

const chaves = crypto.generateKeyPairSync('ed25519');
const chavePublica = chaves.publicKey.export({ format: 'der', type: 'spki' }).toString('base64');

function identidade(transactionId) {
  return {
    transactionId: String(transactionId),
    operation_id: 'op-tef6',
    idempotency_key: 'tef-fp-a3560cb466d220dfc5e722b4d8434ed8',
    fingerprint: 'a3560cb466d220dfc5e722b4d8434ed8',
    status: 'pendente',
    financialState: FINANCIAL_STATES.CONFIRMED_SUCCESS
  };
}

function assinar(claims, serializar) {
  return {
    claims,
    signature: crypto.sign(null, Buffer.from(serializar(claims), 'utf8'), chaves.privateKey).toString('base64')
  };
}

function novoHost(chamadas) {
  const driver = {
    iniciaTransacaoDestaxa() { chamadas.TX_START += 1; return { codigo: '99', saida: '' }; },
    continuaTransacaoDestaxa() { chamadas.TX_CONTINUE += 1; return { codigo: '00', saida: '' }; },
    finalizaTransacaoDestaxa() { chamadas.TX_FINALIZE += 1; return { codigo: '00', saida: '' }; }
  };
  const orquestrador = new DestaxaTransacaoOrquestrador({ driver });
  const host = new DestaxaNativeHostRuntime({
    modoTeste: true,
    reconciliationPublicKey: chavePublica,
    encerrarProcesso: () => {},
    bridge: {
      getTransacaoContexto: () => orquestrador.getContexto(),
      getOrquestradorTransacao: () => orquestrador,
      isLoaded: () => false,
      getDiagnostics: () => ({ dllLoaded: false })
    }
  });
  return host;
}

function bootstrap(host, bloqueadas) {
  const ordenadas = bloqueadas.slice().sort((a, b) => a.transactionId.localeCompare(b.transactionId));
  const claims = {
    version: 1,
    protocol: PROTOCOLO,
    hostSessionId: host.hostSessionId,
    bootstrapId: crypto.randomBytes(16).toString('hex'),
    revision: host._securityBootstrapRevision + 1,
    issuedAt: Date.now(),
    recoveryComplete: true,
    recoveryResult: 'SUCCESS',
    securityState: ordenadas.length ? ESTADOS_BOOTSTRAP.BLOCKED : ESTADOS_BOOTSTRAP.VALIDATED,
    blockedIdentities: ordenadas,
    permit: null
  };
  return host._processar(criarRequest(
    OPERACOES_HOST.SECURITY_BOOTSTRAP,
    { autorizacao: assinar(claims, serializarClaimsBootstrapSeguranca) },
    null,
    host._seqNativo
  ));
}

function autorizar(host, transactionId) {
  const claims = {
    version: 1,
    authorizationId: crypto.randomBytes(16).toString('hex'),
    hostSessionId: host.hostSessionId,
    transactionId: String(transactionId),
    operation_id: 'op-tef6',
    idempotency_key: 'tef-fp-a3560cb466d220dfc5e722b4d8434ed8',
    fingerprint: 'a3560cb466d220dfc5e722b4d8434ed8',
    financialState: FINANCIAL_STATES.CONFIRMED_SUCCESS,
    recordStatus: 'pendente',
    resultStatus: 'aprovado',
    usuario: 'Diego',
    observacao: 'NSU 2889 e autorizacao 211139',
    phase: 'release',
    issuedAt: Date.now()
  };
  return assinar(claims, serializarClaimsAutorizacaoReconciliacao);
}

function reconciliar(host, transactionId) {
  return host._processar(criarRequest(
    OPERACOES_HOST.RECONCILE,
    { autorizacao: autorizar(host, transactionId) },
    String(transactionId),
    host._seqNativo
  ));
}

function bancoTemporario() {
  const arquivo = path.join(dirTeste, `linha-tef6-${crypto.randomBytes(4).toString('hex')}.db`);
  const db = new DatabaseSync(arquivo);
  db.exec(`CREATE TABLE tef_transacoes (
    id INTEGER PRIMARY KEY,
    venda_id INTEGER,
    status TEXT,
    adquirente TEXT,
    bandeira TEXT,
    nsu TEXT,
    autorizacao TEXT,
    codigo_transacao TEXT,
    comprovante_cliente TEXT,
    comprovante_estabelecimento TEXT,
    payload_retorno TEXT,
    atualizado_em TEXT
  )`);
  db.prepare(`INSERT INTO tef_transacoes (
    id, venda_id, status, adquirente, bandeira, nsu, autorizacao, codigo_transacao,
    comprovante_cliente, comprovante_estabelecimento, payload_retorno, atualizado_em
  ) VALUES (6, NULL, 'pendente', 'Userede', 'Visa', '2889', '211139', '6', 'cliente', 'loja', 'payload', '2026-11-30 13:49:22')`).run();
  return {
    db,
    run(sql, params, callback) {
      try {
        const info = db.prepare(sql).run(...params);
        callback.call({ changes: info.changes }, null);
      } catch (error) {
        callback(error);
      }
    }
  };
}

function lerLinha(db) {
  return db.prepare(`SELECT status, venda_id, nsu, autorizacao, bandeira, adquirente, codigo_transacao,
    comprovante_cliente, comprovante_estabelecimento, payload_retorno
    FROM tef_transacoes WHERE id = 6`).get();
}

function atualizar(adaptador, dados) {
  return new Promise((resolve, reject) => {
    atualizarTransacaoNaConexao(adaptador, 6, dados, (error, resultado) => (
      error ? reject(error) : resolve(resultado)
    ));
  });
}

async function main() {
  assert.notStrictEqual(process.env.DESTAXA_REAL_TRANSACTION_ENABLED, '1');
  assert.ok(!String(database.dbPath).toLowerCase().includes('mercantilfiscal\\dados'));

  await test('bootstrap mantém a identidade persistida fora de um permit TX', () => {
    const linha = { id: 6 };
    assert.strictEqual(permitExcluiIdentidade(null, linha), false);
    assert.strictEqual(permitExcluiIdentidade({ operation: 'RECONCILE', transactionId: '6' }, linha), false);
    assert.strictEqual(permitExcluiIdentidade({ operation: 'TX_FINALIZE', transactionId: '7' }, linha), false);
    assert.strictEqual(permitExcluiIdentidade({ operation: 'TX_FINALIZE', transactionId: '6' }, linha), true);
  });

  await test('RECONCILE aceita a identidade persistida e recusa identidade ausente', () => {
    const chamadas = { TX_START: 0, TX_CONTINUE: 0, TX_FINALIZE: 0 };
    const host = novoHost(chamadas);
    const semBloqueio = reconciliar(host, 6);
    assert.strictEqual(semBloqueio.error.code, 'HOST_SECURITY_BOOTSTRAP_REQUIRED');
    const vazio = bootstrap(host, []);
    assert.strictEqual(vazio.output.sucesso, true);
    const naoBloqueada = reconciliar(host, 6);
    assert.strictEqual(naoBloqueada.error.code, 'HOST_RECONCILIATION_PENDING');
    const aplicado = bootstrap(host, [identidade(6)]);
    assert.strictEqual(aplicado.output.sucesso, true);
    assert.strictEqual(aplicado.output.blockedCount, 1);
    const invalida = reconciliar(host, 7);
    assert.strictEqual(invalida.error.code, 'HOST_RECONCILIATION_PENDING');
    const aceita = reconciliar(host, 6);
    assert.strictEqual(aceita.output.sucesso, true);
    assert.strictEqual(aceita.output.transactionId, '6');
    const repetida = reconciliar(host, 6);
    assert.strictEqual(repetida.output.sucesso, true);
    assert.deepStrictEqual(chamadas, { TX_START: 0, TX_CONTINUE: 0, TX_FINALIZE: 0 });
  });

  await test('recusa do host não altera a linha restaurada', async () => {
    const adaptador = bancoTemporario();
    const antes = lerLinha(adaptador.db);
    const chamadas = { TX_START: 0, TX_CONTINUE: 0, TX_FINALIZE: 0 };
    const host = novoHost(chamadas);
    bootstrap(host, []);
    const recusa = reconciliar(host, 6);
    assert.strictEqual(recusa.error.code, 'HOST_RECONCILIATION_PENDING');
    assert.deepStrictEqual(lerLinha(adaptador.db), antes);
    assert.deepStrictEqual(chamadas, { TX_START: 0, TX_CONTINUE: 0, TX_FINALIZE: 0 });
  });

  await test('campo ausente preserva valor e limpeza explícita é restrita', async () => {
    const adaptador = bancoTemporario();
    await atualizar(adaptador, { status: 'pendente' });
    let linha = lerLinha(adaptador.db);
    assert.strictEqual(linha.nsu, '2889');
    assert.strictEqual(linha.autorizacao, '211139');
    assert.strictEqual(linha.bandeira, 'Visa');
    assert.strictEqual(linha.adquirente, 'Userede');
    assert.strictEqual(linha.codigo_transacao, '6');
    assert.strictEqual(linha.payload_retorno, 'payload');
    await atualizar(adaptador, { status: 'pendente', nsu: null, autorizacao: '' });
    linha = lerLinha(adaptador.db);
    assert.strictEqual(linha.nsu, '2889');
    assert.strictEqual(linha.autorizacao, '211139');
    await atualizar(adaptador, { status: 'pendente', nsu: null, limparCampos: ['nsu'] });
    linha = lerLinha(adaptador.db);
    assert.strictEqual(linha.nsu, null);
    assert.strictEqual(linha.autorizacao, '211139');
    assert.strictEqual(linha.codigo_transacao, '6');
    await atualizar(adaptador, { status: 'pendente' });
    assert.strictEqual(lerLinha(adaptador.db).autorizacao, '211139');
  });

  await test('fluxo explícito não grava antes da aceitação e repetição concluída não chama o host', async () => {
    const eventos = [];
    await assert.rejects(() => reconciliarExplicita({
      transacaoId: 6,
      financialState: FINANCIAL_STATES.CONFIRMED_SUCCESS,
      usuario: 'Diego',
      observacao: 'NSU 2889',
      confirmacao_explicita: true,
      tefManager: {
        async reconciliarResultadoTardio(_id, dados) {
          assert.strictEqual(dados.adiarPersistencia, true);
          eventos.push('validar');
          return {
            transacaoId: '6',
            status: 'aprovado',
            financialState: dados.financialState,
            travaLiberada: false,
            persistenciaAdiada: true
          };
        },
        async reconciliarNativeHost() {
          eventos.push('host');
          const error = new Error('recusa');
          error.code = 'HOST_RECONCILIATION_PENDING';
          throw error;
        }
      },
      repository: {
        registrarLog() { eventos.push('log'); }
      }
    }), { code: 'HOST_RECONCILIATION_PENDING' });
    assert.deepStrictEqual(eventos, ['validar', 'host']);

    const repeticao = [];
    const concluida = await reconciliarExplicita({
      transacaoId: 6,
      financialState: FINANCIAL_STATES.CONFIRMED_SUCCESS,
      usuario: 'Diego',
      observacao: 'NSU 2889',
      confirmacao_explicita: true,
      tefManager: {
        async reconciliarResultadoTardio() {
          repeticao.push('validar');
          return { jaConcluida: true, transacaoId: '6', status: 'aprovado' };
        },
        async reconciliarNativeHost() {
          repeticao.push('host');
          return { sucesso: true };
        }
      },
      repository: { registrarLog() { repeticao.push('log'); } }
    });
    assert.strictEqual(concluida.sucesso, true);
    assert.deepStrictEqual(repeticao, ['validar']);
  });

  console.log(`\n${passou} ok, ${falhou} falha(s)`);
  if (falhou > 0) process.exitCode = 1;
}

main();
