'use strict';

/**
 * DESTAXA-REPRINT-01 — reimpressão local (sem DLL / sem TX financeira).
 * CDS_TEST_ISOLAR_BANCO=1 — não toca mercadao.db oficial.
 */

process.env.CDS_TEST_ISOLAR_BANCO = '1';
process.env.TEF_ENCRYPTION_KEY = process.env.TEF_ENCRYPTION_KEY || 'ab'.repeat(32);

const assert = require('node:assert/strict');
const test = require('node:test');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const crypto = require('node:crypto');
const sqlite3 = require('sqlite3').verbose();

const root = path.resolve(__dirname, '../..');
const cryptoService = require(path.join(root, 'backend/services/crypto/cryptoService'));
const {
  extrairViasDaLinha,
  montarRespostaReimpressaoLocal,
  descriptografarCampoComprovante
} = require(path.join(root, 'backend/services/tef/destaxa/destaxaReimpressaoLocal'));
const tefContrato = require(path.join(root, 'backend/services/tef/tefContrato'));
const DestaxaRealAdapter = require(path.join(root, 'backend/services/tef/adapters/DestaxaRealAdapter'));

const VIA1 = [
  'DESTAXA',
  'COMPROVANTE PORTADOR',
  'NSU: 90001',
  'AUTH: ABC123',
  'VALOR: 10.00',
  'DATA: 17/12/2026'
].join('\n');

const VIA2 = [
  'DESTAXA',
  'COMPROVANTE LOJISTA',
  'NSU: 90001',
  'AUTH: ABC123',
  'VALOR: 10.00',
  'DATA: 17/12/2026'
].join('\n');

function openMemoryDb() {
  return new sqlite3.Database(':memory:');
}

function run(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function onRun(err) {
      if (err) reject(err);
      else resolve(this);
    });
  });
}

function get(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row || null)));
  });
}

async function prepararSchema(db) {
  await run(db, `
    CREATE TABLE tef_transacoes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      empresa_id INTEGER,
      venda_id INTEGER,
      nsu TEXT,
      valor REAL,
      status TEXT,
      provedor TEXT,
      comprovante_cliente TEXT,
      comprovante_estabelecimento TEXT
    )
  `);
  await run(db, `
    CREATE TABLE venda_pagamentos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      venda_id INTEGER,
      tef_transacao_id INTEGER,
      tef_comprovante_cliente TEXT,
      tef_comprovante_estabelecimento TEXT
    )
  `);
}

function bridgeSpy() {
  const calls = [];
  return {
    calls,
    bridge: {
      iniciaTransacaoDestaxa(...a) { calls.push(['iniciaTransacaoDestaxa', a]); throw new Error('DLL proibida'); },
      continuaTransacaoDestaxa(...a) { calls.push(['continuaTransacaoDestaxa', a]); throw new Error('DLL proibida'); },
      finalizaTransacaoDestaxa(...a) { calls.push(['finalizaTransacaoDestaxa', a]); throw new Error('DLL proibida'); },
      iniciaClientDestaxa(...a) { calls.push(['iniciaClientDestaxa', a]); throw new Error('DLL proibida'); },
      diagnosticar() { return { sucesso: true }; }
    }
  };
}

function criarAdapter(db, spy) {
  return new DestaxaRealAdapter(
    { provedor: 'destaxa' },
    {
      bridge: spy.bridge,
      cryptoService,
      dbGet: (sql, params) => get(db, sql, params),
      repository: {
        obterTransacaoPorId(id, cb) {
          get(db, 'SELECT * FROM tef_transacoes WHERE id = ?', [id])
            .then((row) => cb(null, row))
            .catch((err) => cb(err));
        }
      }
    }
  );
}

const OPT_AUTH = { autorizadoInstalacao: true };

test('descriptografa comprovante AES e rejeita ciphertext inválido', () => {
  const enc = cryptoService.criptografar(VIA1);
  assert.match(enc, /^[0-9a-fA-F]{32}:/);
  const ok = descriptografarCampoComprovante(enc, cryptoService);
  assert.equal(ok.ok, true);
  assert.equal(ok.texto, VIA1);
  assert.equal(ok.criptografado, true);

  // Ciphertext com IV válido mas payload inválido → falha de decrypt (não KEY).
  const falha = descriptografarCampoComprovante(
    `${crypto.randomBytes(16).toString('hex')}:${'00'.repeat(32)}`,
    cryptoService
  );
  assert.equal(falha.ok, false);
  assert.equal(falha.codigo, 'TEF_CRYPTO_DECRYPTION_FAILED');
});

test('montarResposta — cliente / loja / todos e vias ausentes', () => {
  const viasOk = { ok: true, cliente: VIA1, loja: VIA2, meta: { lenCliente: VIA1.length, lenLoja: VIA2.length } };
  const r1 = montarRespostaReimpressaoLocal({
    tipo: 'cliente',
    vias: viasOk,
    criarRespostaReimpressao: tefContrato.criarRespostaReimpressao,
    modo: 'real',
    transacaoId: 1
  });
  assert.equal(r1.sucesso, true);
  assert.equal(r1.comprovante, VIA1);
  assert.equal(r1.comprovanteCliente, VIA1);
  assert.equal(r1.dllChamada, false);

  const r2 = montarRespostaReimpressaoLocal({
    tipo: 'loja',
    vias: viasOk,
    criarRespostaReimpressao: tefContrato.criarRespostaReimpressao,
    modo: 'real',
    transacaoId: 1
  });
  assert.equal(r2.sucesso, true);
  assert.equal(r2.comprovanteLoja, VIA2);

  const r3 = montarRespostaReimpressaoLocal({
    tipo: 'todos',
    vias: viasOk,
    criarRespostaReimpressao: tefContrato.criarRespostaReimpressao,
    modo: 'real',
    transacaoId: 1
  });
  assert.equal(r3.sucesso, true);
  assert.equal(r3.comprovanteCliente, VIA1);
  assert.equal(r3.comprovanteLoja, VIA2);

  const sem1 = montarRespostaReimpressaoLocal({
    tipo: 'cliente',
    vias: { ok: true, cliente: null, loja: VIA2 },
    criarRespostaReimpressao: tefContrato.criarRespostaReimpressao,
    modo: 'real',
    transacaoId: 1
  });
  assert.equal(sem1.sucesso, false);
  assert.equal(sem1.codigo, 'TEF_COMPROVANTE_1VIA_AUSENTE');

  const sem2 = montarRespostaReimpressaoLocal({
    tipo: 'loja',
    vias: { ok: true, cliente: VIA1, loja: null },
    criarRespostaReimpressao: tefContrato.criarRespostaReimpressao,
    modo: 'real',
    transacaoId: 1
  });
  assert.equal(sem2.sucesso, false);
  assert.equal(sem2.codigo, 'TEF_COMPROVANTE_2VIA_AUSENTE');

  const todosSem1 = montarRespostaReimpressaoLocal({
    tipo: 'todos',
    vias: { ok: true, cliente: null, loja: VIA2 },
    criarRespostaReimpressao: tefContrato.criarRespostaReimpressao,
    modo: 'real',
    transacaoId: 1
  });
  assert.equal(todosSem1.sucesso, false);
  assert.match(todosSem1.mensagem, /primeira via/i);
});

test('adapter — 1ª, 2ª e todas as vias a partir de comprovantes criptografados (sem DLL)', async () => {
  const db = openMemoryDb();
  const spy = bridgeSpy();
  try {
    await prepararSchema(db);
    const enc1 = cryptoService.criptografar(VIA1);
    const enc2 = cryptoService.criptografar(VIA2);
    const ins = await run(
      db,
      `INSERT INTO tef_transacoes
        (empresa_id, venda_id, nsu, valor, status, provedor, comprovante_cliente, comprovante_estabelecimento)
       VALUES (7, 100, '90001', 10, 'aprovado', 'destaxa', ?, ?)`,
      [enc1, enc2]
    );
    const id = ins.lastID;
    const adapter = criarAdapter(db, spy);

    const c = await adapter.reimprimirComprovante(id, 'cliente', OPT_AUTH);
    assert.equal(c.sucesso, true);
    assert.equal(c.comprovanteCliente, VIA1);
    assert.equal(c.comprovante, VIA1);
    assert.equal(c.dllChamada, false);

    const l = await adapter.reimprimirComprovante(id, 'loja', OPT_AUTH);
    assert.equal(l.sucesso, true);
    assert.equal(l.comprovanteLoja, VIA2);

    const t = await adapter.reimprimirComprovante(id, 'todos', OPT_AUTH);
    assert.equal(t.sucesso, true);
    assert.equal(t.comprovanteCliente, VIA1);
    assert.equal(t.comprovanteLoja, VIA2);
    assert.match(t.comprovante, /COMPROVANTE PORTADOR/);
    assert.match(t.comprovante, /COMPROVANTE LOJISTA/);

    assert.equal(spy.calls.length, 0, 'nenhuma chamada à DLL/bridge');
  } finally {
    await new Promise((resolve) => db.close(() => resolve()));
  }
});

test('adapter — sem 1ª via / sem 2ª via / inexistente / escopo empresa', async () => {
  const db = openMemoryDb();
  const spy = bridgeSpy();
  try {
    await prepararSchema(db);
    const soLoja = await run(
      db,
      `INSERT INTO tef_transacoes
        (empresa_id, venda_id, nsu, valor, status, provedor, comprovante_cliente, comprovante_estabelecimento)
       VALUES (7, 101, '90002', 5, 'aprovado', 'destaxa', NULL, ?)`,
      [cryptoService.criptografar(VIA2)]
    );
    const soCli = await run(
      db,
      `INSERT INTO tef_transacoes
        (empresa_id, venda_id, nsu, valor, status, provedor, comprovante_cliente, comprovante_estabelecimento)
       VALUES (7, 102, '90003', 5, 'aprovado', 'destaxa', ?, NULL)`,
      [cryptoService.criptografar(VIA1)]
    );
    const ok = await run(
      db,
      `INSERT INTO tef_transacoes
        (empresa_id, venda_id, nsu, valor, status, provedor, comprovante_cliente, comprovante_estabelecimento)
       VALUES (7, 103, '90004', 5, 'aprovado', 'destaxa', ?, ?)`,
      [cryptoService.criptografar(VIA1), cryptoService.criptografar(VIA2)]
    );
    const adapter = criarAdapter(db, spy);

    const r1 = await adapter.reimprimirComprovante(soLoja.lastID, 'cliente', OPT_AUTH);
    assert.equal(r1.sucesso, false);
    assert.equal(r1.codigo, 'TEF_COMPROVANTE_1VIA_AUSENTE');

    const r2 = await adapter.reimprimirComprovante(soCli.lastID, 'loja', OPT_AUTH);
    assert.equal(r2.sucesso, false);
    assert.equal(r2.codigo, 'TEF_COMPROVANTE_2VIA_AUSENTE');

    const inex = await adapter.reimprimirComprovante(999999, 'cliente', OPT_AUTH);
    assert.equal(inex.sucesso, false);
    assert.equal(inex.codigo, 'TEF_TRANSACAO_NAO_ENCONTRADA');

    const semAuth = await adapter.reimprimirComprovante(ok.lastID, 'cliente', {});
    assert.equal(semAuth.sucesso, false);
    assert.equal(semAuth.codigo, 'TEF_REIMPRESSAO_CONTEXTO_INVALIDO');

    const escopoOk = await adapter.reimprimirComprovante(ok.lastID, 'cliente', OPT_AUTH);
    assert.equal(escopoOk.sucesso, true);

    assert.equal(spy.calls.length, 0);
  } finally {
    await new Promise((resolve) => db.close(() => resolve()));
  }
});

test('adapter — falha de descriptografia não expõe ciphertext em mensagem', async () => {
  const db = openMemoryDb();
  const spy = bridgeSpy();
  try {
    await prepararSchema(db);
    const ins = await run(
      db,
      `INSERT INTO tef_transacoes
        (empresa_id, venda_id, nsu, valor, status, provedor, comprovante_cliente, comprovante_estabelecimento)
       VALUES (7, 104, '90005', 5, 'aprovado', 'destaxa', ?, NULL)`,
      [`${'b'.repeat(32)}:00ff`]
    );
    const adapter = criarAdapter(db, spy);
    const r = await adapter.reimprimirComprovante(ins.lastID, 'cliente', OPT_AUTH);
    assert.equal(r.sucesso, false);
    assert.equal(r.codigo, 'TEF_CRYPTO_DECRYPTION_FAILED');
    assert.doesNotMatch(String(r.mensagem || ''), /00ff|bbbb/);
    assert.equal(spy.calls.length, 0);
  } finally {
    await new Promise((resolve) => db.close(() => resolve()));
  }
});

test('adapter — fallback venda_pagamentos quando tef_transacoes sem vias', async () => {
  const db = openMemoryDb();
  const spy = bridgeSpy();
  try {
    await prepararSchema(db);
    const ins = await run(
      db,
      `INSERT INTO tef_transacoes
        (empresa_id, venda_id, nsu, valor, status, provedor, comprovante_cliente, comprovante_estabelecimento)
       VALUES (7, 200, '90006', 8, 'aprovado', 'destaxa', NULL, NULL)`
    );
    await run(
      db,
      `INSERT INTO venda_pagamentos
        (venda_id, tef_transacao_id, tef_comprovante_cliente, tef_comprovante_estabelecimento)
       VALUES (200, ?, ?, ?)`,
      [ins.lastID, cryptoService.criptografar(VIA1), cryptoService.criptografar(VIA2)]
    );
    const adapter = criarAdapter(db, spy);
    const r = await adapter.reimprimirComprovante(ins.lastID, 'todos', OPT_AUTH);
    assert.equal(r.sucesso, true);
    assert.equal(r.comprovanteCliente, VIA1);
    assert.equal(r.comprovanteLoja, VIA2);
    assert.equal(spy.calls.length, 0);
  } finally {
    await new Promise((resolve) => db.close(() => resolve()));
  }
});

test('rota TEF aceita tipo todos (contrato estático)', () => {
  const src = fs.readFileSync(path.join(root, 'backend/rotas/tef.js'), 'utf8');
  assert.match(src, /\['cliente',\s*'loja',\s*'todos'\]/);
  assert.match(src, /comprovanteCliente/);
  assert.match(src, /dllChamada/);
});

test('UI Config TEF expõe Portador, Lojista e Todos + impressao/tef', () => {
  const src = fs.readFileSync(path.join(root, 'frontend/erp/js/configuracao_tef.js'), 'utf8');
  // REPRINT-06: botões abrem visualização; impressão física permanece em /impressao/tef
  assert.match(src, /visualizarComprovanteTEF\(\$\{t\.id\}, 'todos'\)/);
  assert.match(src, /Portador — 1ª via/);
  assert.match(src, /Lojista — 2ª via/);
  assert.match(src, /\/impressao\/tef/);
  assert.match(src, /imprimirComprovanteTEFFisico/);
  assert.match(src, /dllChamada === true/);
});

test('extrairViasDaLinha preserva texto original sem alterar', () => {
  const enc1 = cryptoService.criptografar(VIA1);
  const enc2 = cryptoService.criptografar(VIA2);
  const vias = extrairViasDaLinha({
    comprovante_cliente: enc1,
    comprovante_estabelecimento: enc2
  }, cryptoService);
  assert.equal(vias.ok, true);
  assert.equal(vias.cliente, VIA1);
  assert.equal(vias.loja, VIA2);
  // Original criptografado intacto
  assert.equal(enc1.split(':')[0].length, 32);
});

// Evita warning de arquivo órfão / tmp
test('ambiente de teste isolado marcado', () => {
  assert.equal(process.env.CDS_TEST_ISOLAR_BANCO, '1');
  assert.ok(os.tmpdir());
});
