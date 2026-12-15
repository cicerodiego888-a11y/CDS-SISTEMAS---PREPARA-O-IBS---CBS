/**
 * F12 POLICY DATABASE MIGRATION
 *
 * Includes:
 * - f12_ativo column to caixas table
 * - f12_politica (legado)
 * - f12_global_ativo
 * - f12_controle / f12_escopo_admin (modelo oficial)
 */

const {
  mapearPoliticaLegadaParaModelo
} = require('./f12ModeloControle');

const migrationsInFlight = new WeakMap();

function upsertConfiguracao(db, chave, valor, tipo, descricao, callback) {
  db.run(
    `INSERT INTO configuracoes (chave, valor, tipo, descricao, updated_at)
     VALUES (?, ?, ?, ?, datetime('now', 'localtime'))
     ON CONFLICT(chave) DO UPDATE SET
       valor = excluded.valor,
       updated_at = datetime('now', 'localtime')`,
    [chave, valor, tipo, descricao],
    callback
  );
}

/**
 * Converte f12_politica → f12_controle / f12_escopo_admin.
 * Idempotente via marcador migracao_f12_controle_v1.
 */
function migrarModeloControleF12(db, callback) {
  const done = typeof callback === 'function' ? callback : () => {};

  db.get(
    `SELECT valor FROM configuracoes WHERE chave = 'migracao_f12_controle_v1'`,
    [],
    (markerErr, marker) => {
      if (markerErr) return done(markerErr);
      if (marker && String(marker.valor) === '1') {
        return done(null, { jaMigrado: true });
      }

      db.get(
        `SELECT valor FROM configuracoes WHERE chave = 'f12_politica'`,
        [],
        (polErr, polRow) => {
          if (polErr) return done(polErr);

          const modelo = mapearPoliticaLegadaParaModelo(polRow && polRow.valor);
          const escopoValor = modelo.escopo || '';

          upsertConfiguracao(
            db,
            'f12_controle',
            modelo.controle,
            'string',
            'Controle F12: OPERADOR | ADMINISTRADOR',
            (cErr) => {
              if (cErr) return done(cErr);
              upsertConfiguracao(
                db,
                'f12_escopo_admin',
                escopoValor,
                'string',
                'Escopo admin F12: TODOS | INDIVIDUAL (válido se controle=ADMINISTRADOR)',
                (eErr) => {
                  if (eErr) return done(eErr);
                  upsertConfiguracao(
                    db,
                    'migracao_f12_controle_v1',
                    '1',
                    'boolean',
                    'Migração F12 controle/escopo v1',
                    (kErr) => {
                      if (kErr) return done(kErr);
                      done(null, {
                        jaMigrado: false,
                        controle: modelo.controle,
                        escopo: modelo.escopo,
                        politicaLegada: polRow && polRow.valor ? String(polRow.valor).toUpperCase() : 'POR_CAIXA'
                      });
                    }
                  );
                }
              );
            }
          );
        }
      );
    }
  );
}

function promisifyRun(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function onRun(error) {
      if (error) return reject(error);
      resolve(this);
    });
  });
}

function promisifyGet(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (error, row) => (error ? reject(error) : resolve(row)));
  });
}

function promisifyAll(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (error, rows) => (error ? reject(error) : resolve(rows || [])));
  });
}

function migrarModeloControleF12ComoPromise(db) {
  return (async () => {
    const marcador = await promisifyGet(
      db,
      `SELECT valor FROM configuracoes WHERE chave = 'migracao_f12_controle_v1'`
    );
    if (marcador && String(marcador.valor) === '1') {
      return { jaMigrado: true };
    }

    const polRow = await promisifyGet(
      db,
      `SELECT valor FROM configuracoes WHERE chave = 'f12_politica'`
    );
    const modelo = mapearPoliticaLegadaParaModelo(polRow && polRow.valor);
    const escopoValor = modelo.escopo || '';

    await promisifyRun(
      db,
      `INSERT INTO configuracoes (chave, valor, tipo, descricao, updated_at)
       VALUES ('f12_controle', ?, 'string', 'Controle F12: OPERADOR | ADMINISTRADOR', datetime('now', 'localtime'))
       ON CONFLICT(chave) DO UPDATE SET
         valor = excluded.valor,
         updated_at = datetime('now', 'localtime')`,
      [modelo.controle]
    );
    await promisifyRun(
      db,
      `INSERT INTO configuracoes (chave, valor, tipo, descricao, updated_at)
       VALUES ('f12_escopo_admin', ?, 'string', 'Escopo admin F12: TODOS | INDIVIDUAL (válido se controle=ADMINISTRADOR)', datetime('now', 'localtime'))
       ON CONFLICT(chave) DO UPDATE SET
         valor = excluded.valor,
         updated_at = datetime('now', 'localtime')`,
      [escopoValor]
    );
    await promisifyRun(
      db,
      `INSERT INTO configuracoes (chave, valor, tipo, descricao, updated_at)
       VALUES ('migracao_f12_controle_v1', '1', 'boolean', 'Migração F12 controle/escopo v1', datetime('now', 'localtime'))
       ON CONFLICT(chave) DO UPDATE SET
         valor = excluded.valor,
         updated_at = datetime('now', 'localtime')`
    );

    return {
      jaMigrado: false,
      controle: modelo.controle,
      escopo: modelo.escopo,
      politicaLegada: polRow && polRow.valor ? String(polRow.valor).toUpperCase() : 'POR_CAIXA'
    };
  })();
}

async function aplicarAlteracaoF12(db, tabela, coluna, sql, descricao) {
  const colunas = await promisifyAll(db, `PRAGMA table_info(${tabela})`);
  if (colunas.some((item) => item && item.name === coluna)) {
    console.log(`Coluna ${coluna} já existe em ${tabela}`);
    return;
  }

  try {
    await promisifyRun(db, sql);
    console.log(`Migração F12: ${descricao} aplicada com sucesso`);
  } catch (error) {
    if (!/duplicate column name/i.test(String(error.message || ''))) throw error;
    const colunasAtualizadas = await promisifyAll(db, `PRAGMA table_info(${tabela})`);
    if (!colunasAtualizadas.some((item) => item && item.name === coluna)) throw error;
  }
}

async function migrarConfiguracaoGlobalLegada(db) {
  const marcador = await promisifyGet(
    db,
    `SELECT valor FROM configuracoes WHERE chave = 'migracao_f12_global_ativo_v1'`
  );
  if (marcador) return;

  const legado = await promisifyGet(
    db,
    `SELECT valor FROM configuracoes WHERE chave = 'modo_dashboard_fiscal'`
  );
  if (!legado || !legado.valor) return;

  const valor = legado.valor === '1' || legado.valor === 'true' ? '1' : '0';
  await promisifyRun(
    db,
    `UPDATE configuracoes SET valor = ?, updated_at = datetime('now', 'localtime')
     WHERE chave = 'f12_global_ativo'`,
    [valor]
  );
  await promisifyRun(
    db,
    `INSERT OR IGNORE INTO configuracoes (chave, valor, tipo, descricao)
     VALUES ('migracao_f12_global_ativo_v1', '1', 'boolean', 'Migração F12 Global Ativo v1')`
  );
  console.log(`Migração F12: f12_global_ativo herdado de modo_dashboard_fiscal (valor: ${valor})`);
}

async function executarMigracaoF12PolicyInterna(db) {
  await aplicarAlteracaoF12(
    db,
    'caixas',
    'f12_ativo',
    `ALTER TABLE caixas ADD COLUMN f12_ativo INTEGER DEFAULT 1`,
    'Adicionar coluna f12_ativo'
  );

  const configuracoes = [
    ['f12_politica', 'POR_CAIXA', 'string', 'Política F12: POR_CAIXA (operador controla), GLOBAL (admin controla todos), MODO_ADMIN (admin controla individual)'],
    ['f12_global_ativo', '1', 'boolean', 'Estado global F12 (usado quando ADMINISTRADOR + TODOS)'],
    ['f12_controle', 'OPERADOR', 'string', 'Controle F12: OPERADOR | ADMINISTRADOR'],
    ['f12_escopo_admin', '', 'string', 'Escopo admin F12: TODOS | INDIVIDUAL']
  ];

  for (const [chave, valor, tipo, descricao] of configuracoes) {
    await promisifyRun(
      db,
      `INSERT OR IGNORE INTO configuracoes (chave, valor, tipo, descricao, updated_at)
       VALUES (?, ?, ?, ?, datetime('now', 'localtime'))`,
      [chave, valor, tipo, descricao]
    );
  }

  await migrarConfiguracaoGlobalLegada(db);
  const modelo = await migrarModeloControleF12ComoPromise(db);
  if (modelo && !modelo.jaMigrado) {
    console.log(
      `Migração F12: modelo controle=${modelo.controle} escopo=${modelo.escopo || 'null'} (origem ${modelo.politicaLegada})`
    );
  }

  return { erros: [], sucesso: true, modelo: modelo || null };
}

// Failed partial runs are replayable: DDL is checked, seed writes ignore existing keys,
// and migration markers are written after their dependent updates.
function executarMigracaoF12Policy(db, callback) {
  if (!db || (typeof db !== 'object' && typeof db !== 'function')) {
    const invalidDatabase = Promise.reject(new TypeError('Database connection is required for F12 migration.'));
    if (typeof callback === 'function') {
      invalidDatabase.catch((error) => callback(error, {
        erros: [error.message],
        sucesso: false,
        modelo: null
      }));
    }
    return invalidDatabase;
  }

  let migration = migrationsInFlight.get(db);
  if (!migration) {
    migration = executarMigracaoF12PolicyInterna(db);
    migrationsInFlight.set(db, migration);
    const clearInFlight = () => {
      if (migrationsInFlight.get(db) === migration) {
        migrationsInFlight.delete(db);
      }
    };
    migration.then(clearInFlight, clearInFlight);
  }

  if (typeof callback === 'function') {
    migration.then(
      (result) => callback(null, result),
      (error) => callback(error, {
        erros: [error.message],
        sucesso: false,
        modelo: null
      })
    );
  }
  return migration;
}

module.exports = { executarMigracaoF12Policy, migrarModeloControleF12 };
