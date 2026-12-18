'use strict';

/**
 * DESTAXA-REPRINT-02 — localização Data + NSU + Valor + reimpressão local.
 * CDS_TEST_ISOLAR_BANCO=1 — sem mercadao.db oficial / sem DLL.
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
  validarCriterios,
  localizarTransacoesPorDataNsuValor,
  CODIGOS
} = require(path.join(root, 'backend/services/tef/destaxa/destaxaReimpressaoConsulta'));
const DestaxaRealAdapter = require(path.join(root, 'backend/services/tef/adapters/DestaxaRealAdapter'));

const VIA1 = 'VIA1 PORTADOR NSU90010 VALOR15.50';
const VIA2 = 'VIA2 LOJISTA NSU90010 VALOR15.50';

function openDb() {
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

function all(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])));
  });
}

function get(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row || null)));
  });
}

async function schema(db) {
  await run(db, `
    CREATE TABLE tef_transacoes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      empresa_id INTEGER,
      venda_id INTEGER,
      nsu TEXT,
      valor REAL,
      status TEXT,
      autorizacao TEXT,
      provedor TEXT,
      criado_em TEXT,
      data_hora TEXT,
      comprovante_cliente TEXT,
      comprovante_estabelecimento TEXT
    )
  `);
}

function bridgeSpy() {
  const calls = [];
  return {
    calls,
    bridge: {
      iniciaTransacaoDestaxa(...a) { calls.push(['inicia', a]); throw new Error('DLL'); },
      continuaTransacaoDestaxa(...a) { calls.push(['continua', a]); throw new Error('DLL'); },
      finalizaTransacaoDestaxa(...a) { calls.push(['finaliza', a]); throw new Error('DLL'); }
    }
  };
}

function adapterComDb(db, spy) {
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
            .catch((e) => cb(e));
        }
      }
    }
  );
}

test('validarCriterios exige Data + NSU + Valor', () => {
  assert.equal(validarCriterios({}).codigo, CODIGOS.CAMPOS_OBRIGATORIOS);
  assert.equal(validarCriterios({ data: '2026-12-17', nsu: '1' }).codigo, CODIGOS.CAMPOS_OBRIGATORIOS);
  assert.equal(validarCriterios({ data: '17/13/2026', nsu: '1', valor: 1 }).codigo, CODIGOS.DATA_INVALIDA);
  const ok = validarCriterios({ data: '17/12/2026', nsu: ' 90010 ', valor: '15,50' });
  assert.equal(ok.ok, true);
  assert.equal(ok.data, '2026-12-17');
  assert.equal(ok.nsu, '90010');
  assert.equal(ok.valor, 15.5);
});

test('localiza por Data+NSU+Valor — única, inexistente, data/valor errados, ambígua; empresa_id ignorado', async () => {
  const db = openDb();
  try {
    await schema(db);
    const enc1 = cryptoService.criptografar(VIA1);
    const enc2 = cryptoService.criptografar(VIA2);

    await run(db, `
      INSERT INTO tef_transacoes
        (empresa_id, venda_id, nsu, valor, status, autorizacao, provedor, criado_em, data_hora,
         comprovante_cliente, comprovante_estabelecimento)
      VALUES (7, 1, '90010', 15.50, 'aprovado', 'AUTH1', 'destaxa',
              '2026-12-17 10:00:00', '2026-12-17 10:00:00', ?, ?)`, [enc1, enc2]);

    await run(db, `
      INSERT INTO tef_transacoes
        (empresa_id, venda_id, nsu, valor, status, autorizacao, provedor, criado_em, data_hora,
         comprovante_cliente, comprovante_estabelecimento)
      VALUES (7, 2, '90010', 15.50, 'aprovado', 'AUTH2', 'destaxa',
              '2026-12-17 11:00:00', '2026-12-17 11:00:00', ?, ?)`, [enc1, enc2]);

    await run(db, `
      INSERT INTO tef_transacoes
        (empresa_id, venda_id, nsu, valor, status, autorizacao, provedor, criado_em, data_hora,
         comprovante_cliente, comprovante_estabelecimento)
      VALUES (7, 4, '90011', 20.00, 'aprovado', 'AUTH4', 'destaxa',
              '2026-12-17 13:00:00', '2026-12-17 13:00:00', ?, NULL)`, [enc1]);

    await run(db, `
      INSERT INTO tef_transacoes
        (empresa_id, venda_id, nsu, valor, status, autorizacao, provedor, criado_em, data_hora,
         comprovante_cliente, comprovante_estabelecimento)
      VALUES (7, 5, '90012', 9.99, 'aprovado', 'AUTH5', 'destaxa',
              '2026-12-17 14:00:00', '2026-12-17 14:00:00', ?, ?)`, [enc1, enc2]);

    const deps = { all: (sql, params) => all(db, sql, params) };

    // Ambígua na instalação (duas 90010 / 15.50 / 17-12)
    const amb = await localizarTransacoesPorDataNsuValor({
      data: '2026-12-17', nsu: '90010', valor: 15.5, empresaId: 999
    }, deps);
    assert.equal(amb.ok, false);
    assert.equal(amb.codigo, CODIGOS.AMBIGUA);
    assert.equal(amb.total, 2);
    assert.equal(amb.exigeSelecao, true);
    assert.equal(amb.dllChamada, false);
    assert.equal(JSON.stringify(amb).includes(VIA1), false);

    // empresaId no critério não restringe (instalação única)
    const unica = await localizarTransacoesPorDataNsuValor({
      data: '17/12/2026', nsu: '90012', valor: '9.99', empresaId: 1
    }, deps);
    assert.equal(unica.ok, true);
    assert.equal(unica.codigo, CODIGOS.UNICA);
    assert.equal(unica.candidato.viasDisponiveis.cliente, true);

    const nsuX = await localizarTransacoesPorDataNsuValor({
      data: '2026-12-17', nsu: '99999', valor: 15.5
    }, deps);
    assert.equal(nsuX.codigo, CODIGOS.NAO_ENCONTRADA);

    const dataX = await localizarTransacoesPorDataNsuValor({
      data: '2026-12-16', nsu: '90012', valor: 9.99
    }, deps);
    assert.equal(dataX.codigo, CODIGOS.NAO_ENCONTRADA);

    const valorX = await localizarTransacoesPorDataNsuValor({
      data: '2026-12-17', nsu: '90012', valor: 9.98
    }, deps);
    assert.equal(valorX.codigo, CODIGOS.NAO_ENCONTRADA);

    const so1 = await localizarTransacoesPorDataNsuValor({
      data: '2026-12-17', nsu: '90011', valor: 20
    }, deps);
    assert.equal(so1.ok, true);
    assert.equal(so1.candidato.viasDisponiveis.cliente, true);
    assert.equal(so1.candidato.viasDisponiveis.loja, false);
  } finally {
    await new Promise((r) => db.close(() => r()));
  }
});

test('após localização — reimpressão 1ª/2ª/todas sem DLL; vias ausentes', async () => {
  const db = openDb();
  const spy = bridgeSpy();
  try {
    await schema(db);
    const enc1 = cryptoService.criptografar(VIA1);
    const enc2 = cryptoService.criptografar(VIA2);
    await run(db, `
      INSERT INTO tef_transacoes
        (empresa_id, venda_id, nsu, valor, status, autorizacao, provedor, criado_em, data_hora,
         comprovante_cliente, comprovante_estabelecimento)
      VALUES (7, 10, '80001', 10.00, 'aprovado', 'A', 'destaxa',
              '2026-12-17 09:00:00', '2026-12-17 09:00:00', ?, ?)`, [enc1, enc2]);
    await run(db, `
      INSERT INTO tef_transacoes
        (empresa_id, venda_id, nsu, valor, status, autorizacao, provedor, criado_em, data_hora,
         comprovante_cliente, comprovante_estabelecimento)
      VALUES (7, 11, '80002', 11.00, 'aprovado', 'B', 'destaxa',
              '2026-12-17 09:30:00', '2026-12-17 09:30:00', NULL, ?)`, [enc2]);

    const loc = await localizarTransacoesPorDataNsuValor({
      data: '2026-12-17', nsu: '80001', valor: 10
    }, { all: (s, p) => all(db, s, p) });
    assert.equal(loc.ok, true);
    const id = loc.candidato.id;
    const adapter = adapterComDb(db, spy);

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

    const loc2 = await localizarTransacoesPorDataNsuValor({
      data: '2026-12-17', nsu: '80002', valor: 11
    }, { all: (s, p) => all(db, s, p) });
    const r1 = await adapter.reimprimirComprovante(loc2.candidato.id, 'cliente', auth);
    assert.equal(r1.sucesso, false);
    assert.equal(r1.codigo, 'TEF_COMPROVANTE_1VIA_AUSENTE');
    const r2 = await adapter.reimprimirComprovante(loc2.candidato.id, 'loja', auth);
    assert.equal(r2.sucesso, true);

    assert.equal(spy.calls.length, 0);
  } finally {
    await new Promise((r) => db.close(() => r()));
  }
});

test('contrato estático — rota localizar + UI específica + impressora vinculada', () => {
  const rota = fs.readFileSync(path.join(root, 'backend/rotas/tef.js'), 'utf8');
  assert.match(rota, /\/reimpressao\/localizar/);
  assert.match(rota, /TEF_REIMPRESSAO_AMBIGUA/);
  assert.match(rota, /exigeSelecao/);
  assert.match(rota, /empresa_id \/ empresaId intencionalmente ignorados/);

  const ui = fs.readFileSync(path.join(root, 'frontend/erp/js/configuracao_tef.js'), 'utf8');
  assert.match(ui, /localizarComprovanteEspecificoTEF/);
  assert.match(ui, /reimpData/);
  assert.match(ui, /reimpNsu/);
  assert.match(ui, /reimpValor/);
  assert.match(ui, /\/tef\/reimpressao\/localizar/);
  assert.match(ui, /Falha na comunicação com a impressora/);
  assert.match(ui, /\/impressao\/tef/);
  assert.match(ui, /transacaoId:\s*Number\(transacaoId\)/);
});

test('tefService exporta localizarParaReimpressao', () => {
  const src = fs.readFileSync(path.join(root, 'backend/services/tef/index.js'), 'utf8');
  assert.match(src, /localizarParaReimpressao/);
  assert.match(src, /destaxaReimpressaoConsulta/);
});
