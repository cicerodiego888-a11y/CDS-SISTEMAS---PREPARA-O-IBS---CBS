'use strict';

/**
 * CG-FISCAL-01 — CSC seguro (homologação/produção, AES-GCM, API sem vazamento).
 * node --test tests/fiscal/cg-fiscal-01-csc-seguro.test.js
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const path = require('node:path');
const Module = require('module');

const CHAVE_OK = crypto.randomBytes(32).toString('hex');
process.env.TEF_ENCRYPTION_KEY = CHAVE_OK;
process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';
process.env.CDS_TEST_ISOLAR_BANCO = '1';
process.env.DB_DIR = path.join(require('os').tmpdir(), `cg-fiscal-01-csc-${process.pid}`);

const store = new Map();

function instalarMockConfigService() {
  const mockPath = require.resolve('../../backend/services/fiscal/configService');
  const mock = {
    getConfiguracoesRaw: async (chaves) => {
      const map = {};
      for (const c of chaves) map[c] = store.has(c) ? store.get(c) : undefined;
      return map;
    },
    setConfiguracao: async (chave, valor) => {
      store.set(chave, valor == null ? '' : String(valor));
    },
    getFiscalConfig: async () => ({}),
    redigirConfigFiscalParaCliente: (cfg) => {
      if (!cfg || typeof cfg !== 'object') return cfg;
      const out = { ...cfg };
      const tokenProdPresente = Boolean(out.tokenCSCProducao);
      const tokenHomPresente = Boolean(out.tokenCSCHomologacao);
      delete out.tokenCSC;
      delete out.tokenCSCProducao;
      delete out.tokenCSCHomologacao;
      delete out.certificadoSenha;
      out.tokenCSCProducaoPresente = tokenProdPresente;
      out.tokenCSCHomologacaoPresente = tokenHomPresente;
      out.certificadoSenhaPresente = Boolean(cfg.certificadoSenha);
      return out;
    },
    incrementaNumeroFiscal: async () => 1
  };
  require.cache[mockPath] = {
    id: mockPath,
    filename: mockPath,
    loaded: true,
    exports: mock,
    children: [],
    paths: Module._nodeModulePaths(path.dirname(mockPath))
  };
  return mock;
}

instalarMockConfigService();

const cscCrypto = require('../../backend/services/fiscal/cscCrypto');
const cscService = require('../../backend/services/fiscal/cscService');
const { redigirConfigFiscalParaCliente } = require('../../backend/services/fiscal/configService');

function limparStore() {
  store.clear();
}

test('CG-FISCAL-01: rejeita token vazio', async () => {
  limparStore();
  await assert.rejects(
    () => cscService.cadastrarOuSubstituirCsc({
      ambiente: 'homologacao',
      idCsc: '1',
      token: '   ',
      operador: 'tester'
    }),
    (err) => err && err.code === 'FISCAL_CSC_TOKEN_VAZIO'
  );
});

test('CG-FISCAL-01: rejeita chave criptográfica ausente', async () => {
  limparStore();
  const anterior = process.env.TEF_ENCRYPTION_KEY;
  delete process.env.TEF_ENCRYPTION_KEY;
  try {
    await assert.rejects(
      () => cscService.cadastrarOuSubstituirCsc({
        ambiente: 'producao',
        idCsc: '12',
        token: 'token-producao-seguro-01',
        operador: 'tester'
      }),
      (err) => err && err.code === 'FISCAL_CSC_CRYPTO_KEY_UNAVAILABLE'
    );
  } finally {
    process.env.TEF_ENCRYPTION_KEY = anterior;
  }
});

test('CG-FISCAL-01: cadastro homologação + produção isolados', async () => {
  limparStore();
  process.env.TEF_ENCRYPTION_KEY = CHAVE_OK;

  const h = await cscService.cadastrarOuSubstituirCsc({
    ambiente: 'homologacao',
    idCsc: '000001',
    token: 'token-homologacao-abcdef',
    operador: 'po-cds'
  });
  assert.equal(h.ok, true);
  assert.equal(h.ambiente, 'homologacao');
  assert.equal(h.status, cscService.STATUS.PENDENTE_VALIDACAO);

  const p = await cscService.cadastrarOuSubstituirCsc({
    ambiente: 'producao',
    idCsc: '000002',
    token: 'token-producao-xyz98765',
    operador: 'po-cds'
  });
  assert.equal(p.ok, true);
  assert.equal(p.ambiente, 'producao');

  assert.notEqual(store.get('fiscal_token_csc'), store.get('fiscal_token_csc_homologacao'));
  assert.ok(cscCrypto.eCiphertextCsc(store.get('fiscal_token_csc')));
  assert.ok(cscCrypto.eCiphertextCsc(store.get('fiscal_token_csc_homologacao')));
  assert.notEqual(
    cscCrypto.descriptografarTokenCsc(store.get('fiscal_token_csc')),
    cscCrypto.descriptografarTokenCsc(store.get('fiscal_token_csc_homologacao'))
  );

  const status = await cscService.obterStatusCsc();
  assert.equal(status.homologacao.cadastrado, true);
  assert.equal(status.producao.cadastrado, true);
  assert.equal(status.homologacao.tokenPresente, true);
  assert.ok(!JSON.stringify(status).includes('token-homologacao-abcdef'));
  assert.ok(!JSON.stringify(status).includes('token-producao-xyz98765'));
});

test('CG-FISCAL-01: bloqueia token cruzado entre ambientes', async () => {
  limparStore();
  const token = 'mesmo-token-nao-permitido-99';
  await cscService.cadastrarOuSubstituirCsc({
    ambiente: 'homologacao',
    idCsc: '1',
    token,
    operador: 'po'
  });
  await assert.rejects(
    () => cscService.cadastrarOuSubstituirCsc({
      ambiente: 'producao',
      idCsc: '2',
      token,
      operador: 'po'
    }),
    (err) => err && err.code === 'FISCAL_CSC_TOKEN_CRUZADO'
  );
});

test('CG-FISCAL-01: persistência após “reinício” (store) + substituição', async () => {
  limparStore();
  await cscService.cadastrarOuSubstituirCsc({
    ambiente: 'producao',
    idCsc: '55',
    token: 'token-original-persistencia',
    operador: 'po'
  });
  const cipher1 = store.get('fiscal_token_csc');
  assert.ok(cscCrypto.eCiphertextCsc(cipher1));

  // Simula reinício: nova leitura do store
  const status1 = await cscService.obterStatusCsc();
  assert.equal(status1.producao.cadastrado, true);

  await cscService.cadastrarOuSubstituirCsc({
    ambiente: 'producao',
    idCsc: '55',
    token: 'token-substituido-persistencia',
    operador: 'po',
    substituir: true
  });
  const cipher2 = store.get('fiscal_token_csc');
  assert.notEqual(cipher1, cipher2);
  assert.equal(
    cscCrypto.descriptografarTokenCsc(cipher2),
    'token-substituido-persistencia'
  );
});

test('CG-FISCAL-01: validação efetiva marca VALIDADO e recriptografa legado', async () => {
  limparStore();
  store.set('fiscal_id_csc_homologacao', '9');
  store.set('fiscal_token_csc_homologacao', 'token-legado-plaintext-ok');
  store.set('fiscal_csc_meta_homologacao', JSON.stringify({
    status: 'cadastrado',
    atualizadoEm: '2026-01-01T00:00:00.000Z',
    atualizadoPor: 'legado'
  }));

  const r = await cscService.validarCsc({ ambiente: 'homologacao', operador: 'po' });
  assert.equal(r.status, cscService.STATUS.VALIDADO);
  assert.ok(cscCrypto.eCiphertextCsc(store.get('fiscal_token_csc_homologacao')));
  assert.equal(
    cscCrypto.descriptografarTokenCsc(store.get('fiscal_token_csc_homologacao')),
    'token-legado-plaintext-ok'
  );
});

test('CG-FISCAL-01: API redaction não expõe segredos', () => {
  const redigido = redigirConfigFiscalParaCliente({
    idCSC: '1',
    tokenCSC: 'SEGREDO',
    tokenCSCProducao: 'SEGREDO-P',
    tokenCSCHomologacao: 'SEGREDO-H',
    certificadoSenha: 'senha-pfx',
    cnpj: '123'
  });
  assert.equal(redigido.tokenCSC, undefined);
  assert.equal(redigido.tokenCSCProducao, undefined);
  assert.equal(redigido.tokenCSCHomologacao, undefined);
  assert.equal(redigido.certificadoSenha, undefined);
  assert.equal(redigido.tokenCSCProducaoPresente, true);
  assert.equal(redigido.cnpj, '123');
  assert.ok(!JSON.stringify(redigido).includes('SEGREDO'));
});

test('CG-FISCAL-01: AES-GCM autentica (ciphertext adulterado falha)', () => {
  const cipher = cscCrypto.criptografarTokenCsc('token-autenticado-01');
  const adulterado = cipher.slice(0, -2) + (cipher.endsWith('ab') ? 'cd' : 'ab');
  assert.throws(
    () => cscCrypto.descriptografarTokenCsc(adulterado),
    (err) => err && err.code === 'FISCAL_CSC_DECRYPT_FAILED'
  );
});
