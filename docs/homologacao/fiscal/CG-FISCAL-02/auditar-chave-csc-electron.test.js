'use strict';

/**
 * CG-FISCAL-02 — Auditoria controlada da chave CSC (sem banco oficial, sem SEFAZ).
 * Usa apenas memória + process.env. Não grava mercadao.db.
 *
 * node --test docs/homologacao/fiscal/CG-FISCAL-02/auditar-chave-csc-electron.test.js
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const Module = require('module');

const CHAVE_A = crypto.randomBytes(32).toString('hex');
const CHAVE_B = crypto.randomBytes(32).toString('hex');
process.env.TEF_ENCRYPTION_KEY = CHAVE_A;
process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';

const store = new Map();
const mockPath = require.resolve('../../../../backend/services/fiscal/configService');
require.cache[mockPath] = {
  id: mockPath,
  filename: mockPath,
  loaded: true,
  exports: {
    getConfiguracoesRaw: async (chaves) => {
      const map = {};
      for (const c of chaves) map[c] = store.has(c) ? store.get(c) : undefined;
      return map;
    },
    setConfiguracao: async (chave, valor) => {
      store.set(chave, valor == null ? '' : String(valor));
    },
    getFiscalConfig: async () => ({}),
    redigirConfigFiscalParaCliente: (c) => c,
    incrementaNumeroFiscal: async () => 1
  },
  children: [],
  paths: Module._nodeModulePaths(path.dirname(mockPath))
};

const cscCrypto = require('../../../../backend/services/fiscal/cscCrypto');
const cscService = require('../../../../backend/services/fiscal/cscService');
const cryptoService = require('../../../../backend/services/crypto/cryptoService');

function limpar() {
  store.clear();
  process.env.TEF_ENCRYPTION_KEY = CHAVE_A;
}

test('CG-02: mesma TEF_ENCRYPTION_KEY serve cryptoService e cscCrypto', () => {
  limpar();
  const token = 'csc-roundtrip-electron-sim';
  const cipherCsc = cscCrypto.criptografarTokenCsc(token);
  assert.ok(cscCrypto.eCiphertextCsc(cipherCsc));
  assert.equal(cscCrypto.descriptografarTokenCsc(cipherCsc), token);

  const cipherTef = cryptoService.criptografar(token);
  assert.ok(cipherTef.includes(':'));
  assert.equal(cryptoService.descriptografar(cipherTef), token);
  // Formatos distintos (GCM vs CBC), mesma origem de chave env
  assert.notEqual(cipherCsc, cipherTef);
});

test('CG-02: reinício de contexto (re-set env) ainda lê o ciphertext', () => {
  limpar();
  const cipher = cscCrypto.criptografarTokenCsc('token-persistente-ctx');
  // Simula reinício do processo: zera e reinsere a mesma chave provisionada
  delete process.env.TEF_ENCRYPTION_KEY;
  process.env.TEF_ENCRYPTION_KEY = CHAVE_A;
  assert.equal(cscCrypto.descriptografarTokenCsc(cipher), 'token-persistente-ctx');
});

test('CG-02: chave ausente bloqueia gravação sem expor token', async () => {
  limpar();
  delete process.env.TEF_ENCRYPTION_KEY;
  let erro;
  try {
    await cscService.cadastrarOuSubstituirCsc({
      ambiente: 'homologacao',
      idCsc: '1',
      token: 'NAO-DEVE-APARECER-NO-ERRO',
      operador: 'audit'
    });
  } catch (e) {
    erro = e;
  }
  assert.ok(erro);
  assert.equal(erro.code, 'FISCAL_CSC_CRYPTO_KEY_UNAVAILABLE');
  assert.ok(!String(erro.message).includes('NAO-DEVE-APARECER-NO-ERRO'));
  assert.equal(store.size, 0);
});

test('CG-02: chave inválida falha segura', () => {
  limpar();
  process.env.TEF_ENCRYPTION_KEY = 'nao-hex';
  assert.throws(
    () => cscCrypto.criptografarTokenCsc('token-x'),
    (err) => err && err.code === 'FISCAL_CSC_CRYPTO_KEY_INVALID'
  );
  process.env.TEF_ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  assert.throws(
    () => cscCrypto.criptografarTokenCsc('token-x'),
    (err) => err && err.code === 'FISCAL_CSC_CRYPTO_KEY_INVALID'
  );
});

test('CG-02: chave diferente após “reinício” não descriptografa (fail-closed)', () => {
  limpar();
  const cipher = cscCrypto.criptografarTokenCsc('token-chave-a');
  process.env.TEF_ENCRYPTION_KEY = CHAVE_B;
  assert.throws(
    () => cscCrypto.descriptografarTokenCsc(cipher),
    (err) => err && err.code === 'FISCAL_CSC_DECRYPT_FAILED'
  );
});

test('CG-02: legado plaintext → migração GCM na validação', async () => {
  limpar();
  store.set('fiscal_id_csc', '7');
  store.set('fiscal_token_csc', 'legado-plaintext-migracao');
  store.set('fiscal_csc_meta_producao', JSON.stringify({ status: 'cadastrado' }));
  const r = await cscService.validarCsc({ ambiente: 'producao', operador: 'audit' });
  assert.equal(r.status, 'validado');
  assert.ok(cscCrypto.eCiphertextCsc(store.get('fiscal_token_csc')));
  assert.equal(
    cscCrypto.descriptografarTokenCsc(store.get('fiscal_token_csc')),
    'legado-plaintext-migracao'
  );
});

test('CG-02: homologação e produção isoladas (sem acesso cruzado)', async () => {
  limpar();
  await cscService.cadastrarOuSubstituirCsc({
    ambiente: 'homologacao',
    idCsc: '11',
    token: 'somente-homologacao-aaaa',
    operador: 'audit'
  });
  await cscService.cadastrarOuSubstituirCsc({
    ambiente: 'producao',
    idCsc: '22',
    token: 'somente-producao-bbbb',
    operador: 'audit'
  });
  const pares = await cscService.obterParesCscParaEmissao();
  assert.equal(pares.tokenCSCHomologacao, 'somente-homologacao-aaaa');
  assert.equal(pares.tokenCSCProducao, 'somente-producao-bbbb');
  assert.notEqual(pares.tokenCSCHomologacao, pares.tokenCSCProducao);
  assert.notEqual(store.get('fiscal_token_csc'), store.get('fiscal_token_csc_homologacao'));

  await assert.rejects(
    () => cscService.cadastrarOuSubstituirCsc({
      ambiente: 'producao',
      idCsc: '33',
      token: 'somente-homologacao-aaaa',
      operador: 'audit',
      substituir: true
    }),
    (err) => err && err.code === 'FISCAL_CSC_TOKEN_CRUZADO'
  );
});

test('CG-02: status HTTP-like não contém CSC nem material de chave', async () => {
  limpar();
  await cscService.cadastrarOuSubstituirCsc({
    ambiente: 'homologacao',
    idCsc: '99',
    token: 'segredo-status-check-zzzz',
    operador: 'audit'
  });
  const status = await cscService.obterStatusCsc();
  const dump = JSON.stringify(status);
  assert.ok(!dump.includes('segredo-status-check-zzzz'));
  assert.ok(!dump.includes(CHAVE_A));
  assert.ok(!dump.includes('cscgcm1:'));
  assert.equal(status.criptografia.disponivel, true);
});
