/**
 * Modelo global do controle F12: OPERADOR | ADMINISTRADOR
 *
 * node --test tests/f12-modelo-controle.test.js
 */
'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sqlite3 = require('sqlite3');

const ROOT = path.join(__dirname, '..');
const modelo = require('../backend/lib/f12ModeloControle');
const {
  executarMigracaoF12Policy,
  migrarModeloControleF12
} = require('../backend/lib/migracaoF12Policy');

const CORE_JS = fs.readFileSync(path.join(ROOT, 'frontend/shared/js/core.js'), 'utf8');
const ADMIN_JS = fs.readFileSync(path.join(ROOT, 'frontend/erp/js/f12-admin.js'), 'utf8');
const RESOLVER_JS = fs.readFileSync(path.join(ROOT, 'frontend/shared/js/F12PolicyResolver.js'), 'utf8');
const FONTE_JS = fs.readFileSync(path.join(ROOT, 'frontend/shared/js/f12FonteEstadoPdv.js'), 'utf8');
const CAIXA_JS = fs.readFileSync(path.join(ROOT, 'frontend/shared/js/obterCaixaAtual.js'), 'utf8');

function criarDbMemoria(seedPolitica) {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(':memory:');
    db.run(
      `CREATE TABLE configuracoes (
        chave TEXT PRIMARY KEY,
        valor TEXT,
        tipo TEXT,
        descricao TEXT,
        updated_at TEXT
      )`,
      (err) => {
        if (err) return reject(err);
        if (!seedPolitica) return resolve(db);
        db.run(
          `INSERT INTO configuracoes (chave, valor, tipo, descricao) VALUES ('f12_politica', ?, 'string', 'legado')`,
          [seedPolitica],
          (insErr) => (insErr ? reject(insErr) : resolve(db))
        );
      }
    );
  });
}

function migrar(db) {
  return new Promise((resolve, reject) => {
    migrarModeloControleF12(db, (err, result) => (err ? reject(err) : resolve(result)));
  });
}

function lerConfig(db, chave) {
  return new Promise((resolve, reject) => {
    db.get(`SELECT valor FROM configuracoes WHERE chave = ?`, [chave], (err, row) => {
      if (err) return reject(err);
      resolve(row ? row.valor : null);
    });
  });
}

function abrirDbArquivo(caminho) {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(caminho, (err) => (err ? reject(err) : resolve(db)));
  });
}

function executarSql(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, (err) => (err ? reject(err) : resolve()));
  });
}

function consultarTodos(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows)));
  });
}

function fecharDb(db) {
  return new Promise((resolve, reject) => {
    db.close((err) => (err ? reject(err) : resolve()));
  });
}

function executarMigracao(db) {
  return new Promise((resolve) => {
    executarMigracaoF12Policy(db, (err, result) => resolve({ err, result }));
  });
}

async function prepararDbMigracao(caminho, { restringirMarcador = false, criarCaixas = true } = {}) {
  const db = await abrirDbArquivo(caminho);
  const restricao = restringirMarcador
    ? ", CHECK (chave <> 'migracao_f12_global_ativo_v1')"
    : '';

  try {
    await executarSql(db, `CREATE TABLE configuracoes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chave TEXT UNIQUE NOT NULL,
      valor TEXT,
      tipo TEXT,
      descricao TEXT,
      updated_at TEXT${restricao}
    )`);
    if (criarCaixas) {
      await executarSql(db, 'CREATE TABLE caixas (id INTEGER PRIMARY KEY)');
    }
    await executarSql(
      db,
      `INSERT INTO configuracoes (chave, valor, tipo, descricao)
       VALUES ('modo_dashboard_fiscal', '1', 'boolean', 'valor legado')`
    );
  } finally {
    await fecharDb(db);
  }
}

describe('Mapeamento legado → modelo oficial', () => {
  it('cenário 4: POR_CAIXA → OPERADOR', () => {
    const r = modelo.mapearPoliticaLegadaParaModelo('POR_CAIXA');
    assert.equal(r.controle, 'OPERADOR');
    assert.equal(r.escopo, null);
  });

  it('cenário 5: GLOBAL → ADMINISTRADOR + TODOS', () => {
    const r = modelo.mapearPoliticaLegadaParaModelo('GLOBAL');
    assert.equal(r.controle, 'ADMINISTRADOR');
    assert.equal(r.escopo, 'TODOS');
  });

  it('cenário 6: MODO_ADMIN legado → ADMINISTRADOR + TODOS', () => {
    const r = modelo.mapearPoliticaLegadaParaModelo('MODO_ADMIN');
    assert.equal(r.controle, 'ADMINISTRADOR');
    assert.equal(r.escopo, 'TODOS');
  });
});

describe('Resolução de estado e permissão', () => {
  it('o modo OPERADOR usa o estado global, independentemente do caixa', () => {
    assert.equal(modelo.resolverEstadoEfetivoF12({
      controle: 'OPERADOR',
      escopo: null,
      globalAtivo: false,
      caixaAtivo: true
    }), false);
    assert.equal(modelo.resolverEstadoEfetivoF12({
      controle: 'OPERADOR',
      escopo: null,
      globalAtivo: true,
      caixaAtivo: false
    }), true);

    const operador = { perfil: 'OPERADOR' };
    assert.equal(modelo.podeAlterarViaTeclaF12('OPERADOR', operador), true);
    assert.equal(modelo.podeAlterarViaTeclaF12('OPERADOR', { perfil: 'ADMIN' }), true);
    assert.equal(modelo.podeAlterarViaTeclaF12('OPERADOR', { perfil: 'SUPER_ADMIN' }), true);
    assert.equal(modelo.operadorPodeAlterarEsteCaixa({ perfil: 'OPERADOR', caixa_id: 1 }, 1), true);
    assert.equal(modelo.operadorPodeAlterarEsteCaixa({ perfil: 'OPERADOR', caixa_id: 1 }, 2), true);
    assert.equal(modelo.operadorPodeAlterarEsteCaixa({ perfil: 'OPERADOR' }, 1), true);
    assert.equal(modelo.operadorPodeAlterarEsteCaixa({ perfil: 'USUARIO' }, 3), true);
    assert.equal(modelo.podeAlterarViaTeclaF12('OPERADOR', { perfil: 'USUARIO' }, 2), true);
    assert.equal(modelo.podeAlterarViaTeclaF12('OPERADOR', null, 2), false);
  });

  it('modo ADMINISTRADOR usa o estado global e só perfis admin podem alterá-lo', () => {
    assert.equal(modelo.resolverEstadoEfetivoF12({
      controle: 'ADMINISTRADOR',
      escopo: 'TODOS',
      globalAtivo: true,
      caixaAtivo: false
    }), true);
    assert.equal(modelo.resolverEstadoEfetivoF12({
      controle: 'ADMINISTRADOR',
      escopo: 'TODOS',
      globalAtivo: false,
      caixaAtivo: true
    }), false);
    assert.equal(modelo.podeAlterarViaTeclaF12('ADMINISTRADOR', { perfil: 'OPERADOR' }), false);
    assert.equal(modelo.podeAlterarViaTeclaF12('ADMINISTRADOR', { perfil: 'ADMIN' }), true);
    assert.equal(modelo.podeAlterarViaTeclaF12('ADMINISTRADOR', { perfil: 'SUPER_ADMIN' }), true);
    assert.equal(modelo.autorizarDefinirEstadoGlobal(
      { perfil: 'OPERADOR' },
      { controle: 'ADMINISTRADOR' }
    ).ok, false);
    assert.equal(modelo.autorizarDefinirEstadoGlobal(
      { perfil: 'ADMIN' },
      { controle: 'ADMINISTRADOR' }
    ).ok, true);
    assert.equal(modelo.normalizarModeloControle('ADMINISTRADOR', 'INDIVIDUAL').escopo, 'TODOS');
  });

  it('compatibilidade: podeOperadorAlterarF12 legado continua igual', () => {
    const op = { perfil: 'OPERADOR' };
    assert.equal(modelo.podeOperadorAlterarF12Compat('POR_CAIXA', op), true);
    assert.equal(modelo.podeOperadorAlterarF12Compat('GLOBAL', op), false);
    assert.equal(modelo.podeOperadorAlterarF12Compat('MODO_ADMIN', op), false);
    const admin = { perfil: 'ADMIN' };
    assert.equal(modelo.podeOperadorAlterarF12Compat('POR_CAIXA', admin), true);
    assert.equal(modelo.podeOperadorAlterarF12Compat('GLOBAL', admin), true);
    const superA = { perfil: 'SUPER_ADMIN' };
    assert.equal(modelo.podeOperadorAlterarF12Compat('MODO_ADMIN', superA), true);
  });
});

describe('Migração idempotente', () => {
  it('migra POR_CAIXA para OPERADOR e não altera na segunda execução', async () => {
    const db = await criarDbMemoria('POR_CAIXA');
    const primeira = await migrar(db);
    assert.equal(primeira.jaMigrado, false);
    assert.equal(primeira.controle, 'OPERADOR');
    assert.equal(await lerConfig(db, 'f12_controle'), 'OPERADOR');

    const segunda = await migrar(db);
    assert.equal(segunda.jaMigrado, true);
    assert.equal(await lerConfig(db, 'f12_controle'), 'OPERADOR');
    db.close();
  });

  it('migra GLOBAL para ADMINISTRADOR + TODOS', async () => {
    const db = await criarDbMemoria('GLOBAL');
    const r = await migrar(db);
    assert.equal(r.controle, 'ADMINISTRADOR');
    assert.equal(r.escopo, 'TODOS');
    assert.equal(await lerConfig(db, 'f12_controle'), 'ADMINISTRADOR');
    assert.equal(await lerConfig(db, 'f12_escopo_admin'), 'TODOS');
    db.close();
  });

  it('migra MODO_ADMIN para ADMINISTRADOR + TODOS', async () => {
    const db = await criarDbMemoria('MODO_ADMIN');
    const r = await migrar(db);
    assert.equal(r.controle, 'ADMINISTRADOR');
    assert.equal(r.escopo, 'TODOS');
    assert.equal(await lerConfig(db, 'f12_escopo_admin'), 'TODOS');
    db.close();
  });

  it('cenário 7: instalação sem f12_politica inicia sem erro com OPERADOR', async () => {
    const db = await criarDbMemoria(null);
    const r = await migrar(db);
    assert.equal(r.jaMigrado, false);
    assert.equal(r.controle, 'OPERADOR');
    assert.equal(await lerConfig(db, 'f12_controle'), 'OPERADOR');
    db.close();
  });
});

describe('Migração F12 concorrente', () => {
  it('grava um único marcador com duas conexões simultâneas', async () => {
    const diretorio = fs.mkdtempSync(path.join(os.tmpdir(), 'cds-f12-migration-'));
    const caminho = path.join(diretorio, 'f12.sqlite');
    let dbA;
    let dbB;

    try {
      await prepararDbMigracao(caminho);
      [dbA, dbB] = await Promise.all([abrirDbArquivo(caminho), abrirDbArquivo(caminho)]);

      const leiturasPendentes = [];
      [dbA, dbB].forEach((db) => {
        const getOriginal = db.get;
        db.get = function getSincronizado(sql, ...args) {
          if (String(sql).includes('migracao_f12_global_ativo_v1')) {
            const callback = args.pop();
            return getOriginal.call(this, sql, ...args, (err, row) => {
              leiturasPendentes.push(() => callback(err, row));
              if (leiturasPendentes.length === 2) {
                const callbacks = leiturasPendentes.splice(0);
                setImmediate(() => callbacks.forEach((executar) => executar()));
              }
            });
          }
          return getOriginal.apply(this, [sql, ...args]);
        };
      });

      const resultados = await Promise.all([executarMigracao(dbA), executarMigracao(dbB)]);
      assert.equal(resultados[0].err, null);
      assert.equal(resultados[1].err, null);

      const marcadores = await consultarTodos(
        dbA,
        `SELECT valor FROM configuracoes WHERE chave = 'migracao_f12_global_ativo_v1'`
      );
      const colunasCaixas = await consultarTodos(dbA, 'PRAGMA table_info(caixas)');
      assert.deepEqual(marcadores, [{ valor: '1' }]);
      assert.ok(colunasCaixas.some((coluna) => coluna.name === 'f12_ativo'));
    } finally {
      await Promise.all([dbA, dbB].filter(Boolean).map(fecharDb));
      fs.rmSync(diretorio, { recursive: true, force: true });
    }
  });

  it('preserva o marcador e o estado F12 já existentes', async () => {
    const diretorio = fs.mkdtempSync(path.join(os.tmpdir(), 'cds-f12-preserve-'));
    const caminho = path.join(diretorio, 'f12.sqlite');
    let db;

    try {
      await prepararDbMigracao(caminho);
      db = await abrirDbArquivo(caminho);
      await executarSql(
        db,
        `INSERT INTO configuracoes (chave, valor, tipo, descricao)
         VALUES ('migracao_f12_global_ativo_v1', 'marcador-existente', 'boolean', 'teste'),
                ('f12_global_ativo', '0', 'boolean', 'teste')`
      );

      const resultado = await executarMigracao(db);
      assert.equal(resultado.err, null);
      assert.equal(await lerConfig(db, 'migracao_f12_global_ativo_v1'), 'marcador-existente');
      assert.equal(await lerConfig(db, 'f12_global_ativo'), '0');
    } finally {
      if (db) await fecharDb(db);
      fs.rmSync(diretorio, { recursive: true, force: true });
    }
  });

  it('reporta restrições que não sejam conflito da chave', async () => {
    const diretorio = fs.mkdtempSync(path.join(os.tmpdir(), 'cds-f12-constraint-'));
    const caminho = path.join(diretorio, 'f12.sqlite');
    let db;

    try {
      await prepararDbMigracao(caminho, { restringirMarcador: true });
      db = await abrirDbArquivo(caminho);

      const resultado = await executarMigracao(db);
      assert.match(resultado.err.message, /CHECK constraint failed/);
      assert.ok(
        resultado.result.erros.some((erro) => erro.includes('CHECK constraint failed'))
      );
    } finally {
      if (db) await fecharDb(db);
      fs.rmSync(diretorio, { recursive: true, force: true });
    }
  });
});

describe('Frontend e regressão das sprints anteriores', () => {
  it('tela admin oferece apenas as duas opções de autorização e o estado global', () => {
    assert.doesNotMatch(ADMIN_JS, /POR_CAIXA/);
    assert.doesNotMatch(ADMIN_JS, /value="GLOBAL"/);
    assert.doesNotMatch(ADMIN_JS, /MODO_ADMIN/);
    assert.match(ADMIN_JS, /Operador do Caixa/);
    assert.match(ADMIN_JS, /Somente Administrador/);
    assert.match(ADMIN_JS, /estado global do F12/);
    assert.doesNotMatch(ADMIN_JS, /salvarEstadoCaixaF12|renderListaCaixasF12|INDIVIDUAL/);
  });

  it('core.js sempre consulta o estado global e nunca persiste estado F12 no browser', () => {
    assert.match(CORE_JS, /sincronizarEstadoF12Global/);
    assert.match(CORE_JS, /F12PolicyResolver\.alternarF12\(\)/);
    assert.match(CORE_JS, /estado global só é confirmado pelo servidor/);
    assert.doesNotMatch(CORE_JS, /localStorage\.setItem\(['"](?:pdv_modo_fiscal_ativo|modo_dashboard_fiscal)/);
    assert.doesNotMatch(CORE_JS, /info\.politica/);
    assert.doesNotMatch(CORE_JS, /caixaIdAtual\s*\|\|\s*window\.terminalId\s*\|\|\s*1/);
  });

  it('Resolver não usa localStorage como fallback e acessa somente endpoints globais', () => {
    assert.match(RESOLVER_JS, /\/f12\/estado-global/);
    assert.match(RESOLVER_JS, /\/f12\/alternar/);
    assert.doesNotMatch(RESOLVER_JS, /_fallbackParaLocalStorage|pdv_modo_fiscal_ativo|\/f12\/contexto\//);
  });

  it('Terminal → Caixa e fonte única do PDV permanecem', () => {
    assert.match(CAIXA_JS, /caixa_id/);
    assert.match(FONTE_JS, /pdvUsaF12PolicyComoFonteOficial/);
    assert.match(CORE_JS, /origemF12/);
    assert.match(CORE_JS, /sincronizarEstadoF12Global/);
    assert.doesNotMatch(CORE_JS, /window\.terminalId\s*\|\|\s*1/);
  });
});
