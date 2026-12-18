'use strict';

/**
 * DESTAXA-REPRINT-03 — autenticação e escopo de instalação única.
 * Sem multiempresa. CDS_TEST_ISOLAR_BANCO=1.
 */

process.env.CDS_TEST_ISOLAR_BANCO = '1';
process.env.TEF_ENCRYPTION_KEY = process.env.TEF_ENCRYPTION_KEY || 'ab'.repeat(32);

const assert = require('node:assert/strict');
const test = require('node:test');
const path = require('node:path');
const fs = require('node:fs');
const sqlite3 = require('sqlite3').verbose();

const root = path.resolve(__dirname, '../..');
const cryptoService = require(path.join(root, 'backend/services/crypto/cryptoService'));
const {
  obterContextoInstalacao,
  exigirContextoInstalacaoAutenticado,
  opcoesSegurancaReimpressao,
  CODIGOS
} = require(path.join(root, 'backend/services/tef/destaxa/destaxaReimpressaoSeguranca'));
const {
  localizarTransacoesPorDataNsuValor
} = require(path.join(root, 'backend/services/tef/destaxa/destaxaReimpressaoConsulta'));
const DestaxaRealAdapter = require(path.join(root, 'backend/services/tef/adapters/DestaxaRealAdapter'));

const VIA1 = 'REPRINT03 PORTADOR';
const VIA2 = 'REPRINT03 LOJISTA';

function openDb() {
  return new sqlite3.Database(':memory:');
}
function run(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function (err) {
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
function all(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])));
  });
}

test('contexto instalação — auth obrigatória; body.empresa_id não autoriza', () => {
  const sem = exigirContextoInstalacaoAutenticado(obterContextoInstalacao({}));
  assert.equal(sem.ok, false);
  assert.equal(sem.codigo, CODIGOS.NAO_AUTENTICADO);

  const com = exigirContextoInstalacaoAutenticado(obterContextoInstalacao({
    user: { id: 42 },
    body: { empresa_id: 999, empresaId: 888 }
  }));
  assert.equal(com.ok, true);
  assert.equal(com.contexto.autorizadoInstalacao, true);
  assert.equal(com.contexto.usuarioId, 42);

  const raw = obterContextoInstalacao({
    user: { id: 1 },
    body: { empresa_id: 9 }
  });
  assert.equal(raw.empresaIdBodyIgnorado, true);
  assert.equal(raw.autenticado, true);
});

test('opcoesSegurancaReimpressao propaga autorizadoInstalacao', () => {
  const o = opcoesSegurancaReimpressao({ usuarioId: 7, autenticado: true });
  assert.equal(o.autorizadoInstalacao, true);
  assert.equal(o.nivel, 'instalacao');
  assert.equal(o.usuarioId, 7);
});

test('adapter — autenticado reimprime; sem auth bloqueia; id inexistente; 3 vias; empresa_id irrelevante', async () => {
  const db = openDb();
  try {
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
      )`);
    await run(db, `
      CREATE TABLE venda_pagamentos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        venda_id INTEGER,
        tef_transacao_id INTEGER,
        tef_comprovante_cliente TEXT,
        tef_comprovante_estabelecimento TEXT
      )`);
    const enc1 = cryptoService.criptografar(VIA1);
    const enc2 = cryptoService.criptografar(VIA2);
    const ins = await run(db, `
      INSERT INTO tef_transacoes
        (empresa_id, venda_id, nsu, valor, status, provedor, comprovante_cliente, comprovante_estabelecimento)
      VALUES (1, 50, 'R03', 12.34, 'aprovado', 'destaxa', ?, ?)`, [enc1, enc2]);
    const id = ins.lastID;

    const adapter = new DestaxaRealAdapter({}, {
      bridge: { iniciaTransacaoDestaxa() { throw new Error('DLL'); } },
      cryptoService,
      dbGet: (s, p) => get(db, s, p)
    });

    const bloqueado = await adapter.reimprimirComprovante(id, 'cliente', {});
    assert.equal(bloqueado.sucesso, false);
    assert.equal(bloqueado.codigo, 'TEF_REIMPRESSAO_CONTEXTO_INVALIDO');

    const auth = { autorizadoInstalacao: true };
    const c = await adapter.reimprimirComprovante(id, 'cliente', auth);
    assert.equal(c.sucesso, true);
    assert.equal(c.comprovanteCliente, VIA1);

    const l = await adapter.reimprimirComprovante(id, 'loja', auth);
    assert.equal(l.sucesso, true);
    assert.equal(l.comprovanteLoja, VIA2);

    const t = await adapter.reimprimirComprovante(id, 'todos', auth);
    assert.equal(t.sucesso, true);
    assert.equal(t.comprovanteCliente, VIA1);
    assert.equal(t.comprovanteLoja, VIA2);

    const inex = await adapter.reimprimirComprovante(999888, 'cliente', auth);
    assert.equal(inex.sucesso, false);
    assert.equal(inex.codigo, 'TEF_TRANSACAO_NAO_ENCONTRADA');

    // empresa_id no opcoes não concede/nega (instalação única)
    const ignora = await adapter.reimprimirComprovante(id, 'cliente', {
      autorizadoInstalacao: true,
      empresaId: 999
    });
    assert.equal(ignora.sucesso, true);
  } finally {
    await new Promise((r) => db.close(() => r()));
  }
});

test('localizar — empresa_id no critério não altera resultado da instalação', async () => {
  const db = openDb();
  try {
    await run(db, `
      CREATE TABLE tef_transacoes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        empresa_id INTEGER,
        venda_id INTEGER,
        nsu TEXT,
        valor REAL,
        status TEXT,
        autorizacao TEXT,
        criado_em TEXT,
        data_hora TEXT,
        comprovante_cliente TEXT,
        comprovante_estabelecimento TEXT
      )`);
    const enc = cryptoService.criptografar(VIA1);
    await run(db, `
      INSERT INTO tef_transacoes
        (empresa_id, venda_id, nsu, valor, status, autorizacao, criado_em, data_hora,
         comprovante_cliente, comprovante_estabelecimento)
      VALUES (1, 1, 'LOC03', 5.00, 'aprovado', 'X',
              '2026-12-17 08:00:00', '2026-12-17 08:00:00', ?, NULL)`, [enc]);

    const deps = { all: (s, p) => all(db, s, p) };
    const a = await localizarTransacoesPorDataNsuValor({
      data: '2026-12-17', nsu: 'LOC03', valor: 5, empresaId: 1
    }, deps);
    const b = await localizarTransacoesPorDataNsuValor({
      data: '2026-12-17', nsu: 'LOC03', valor: 5, empresaId: 999
    }, deps);
    assert.equal(a.ok, true);
    assert.equal(b.ok, true);
    assert.equal(a.candidato.id, b.candidato.id);
  } finally {
    await new Promise((r) => db.close(() => r()));
  }
});

test('fallback venda_pagamentos exige TX da instalação + auth', async () => {
  const db = openDb();
  try {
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
      )`);
    await run(db, `
      CREATE TABLE venda_pagamentos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        venda_id INTEGER,
        tef_transacao_id INTEGER,
        tef_comprovante_cliente TEXT,
        tef_comprovante_estabelecimento TEXT
      )`);
    const ins = await run(db, `
      INSERT INTO tef_transacoes
        (empresa_id, venda_id, nsu, valor, status, provedor, comprovante_cliente, comprovante_estabelecimento)
      VALUES (1, 70, 'FB03', 7, 'aprovado', 'destaxa', NULL, NULL)`);
    await run(db, `
      INSERT INTO venda_pagamentos
        (venda_id, tef_transacao_id, tef_comprovante_cliente, tef_comprovante_estabelecimento)
      VALUES (70, ?, ?, ?)`, [
      ins.lastID,
      cryptoService.criptografar(VIA1),
      cryptoService.criptografar(VIA2)
    ]);

    const adapter = new DestaxaRealAdapter({}, {
      bridge: {},
      cryptoService,
      dbGet: (s, p) => get(db, s, p)
    });
    const sem = await adapter.reimprimirComprovante(ins.lastID, 'todos', {});
    assert.equal(sem.codigo, 'TEF_REIMPRESSAO_CONTEXTO_INVALIDO');

    const ok = await adapter.reimprimirComprovante(ins.lastID, 'todos', { autorizadoInstalacao: true });
    assert.equal(ok.sucesso, true);
    assert.equal(ok.comprovanteCliente, VIA1);
    assert.equal(ok.comprovanteLoja, VIA2);
  } finally {
    await new Promise((r) => db.close(() => r()));
  }
});

test('contrato estático — rotas protegidas + impressão exige transacaoId', () => {
  const tef = fs.readFileSync(path.join(root, 'backend/rotas/tef.js'), 'utf8');
  assert.match(tef, /router\.post\('\/transacao\/:id\/reimprimir',\s*verificarToken/);
  assert.match(tef, /opcoesSegurancaReimpressao/);
  assert.match(tef, /empresa_id \/ empresaId intencionalmente ignorados/);

  const imp = fs.readFileSync(path.join(root, 'backend/rotas/impressao.js'), 'utf8');
  assert.match(imp, /transacaoId obrigatório/);
  assert.match(imp, /VINCULO_OBRIGATORIO/);
  assert.match(imp, /reimprimirPagamento/);
  assert.match(imp, /opcoesSegurancaReimpressao/);
  assert.match(imp, /router\.post\('\/tef'/);
  assert.doesNotMatch(imp, /comprovante_cliente\s*,\s*comprovante_estabelecimento\s*\}\s*=\s*req\.body/);

  const server = fs.readFileSync(path.join(root, 'backend/server.js'), 'utf8');
  assert.match(server, /app\.use\('\/api\/tef',\s*verificarToken/);
  assert.match(server, /app\.use\('\/api\/impressao',\s*verificarToken/);

  const pdv = fs.readFileSync(path.join(root, 'frontend/pdv/js/pdv.js'), 'utf8');
  assert.match(pdv, /transacaoId:\s*Number\(txPrintId\)/);
  assert.match(pdv, /Authorization.*token/);
});
