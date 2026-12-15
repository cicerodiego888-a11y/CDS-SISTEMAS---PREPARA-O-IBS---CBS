'use strict';

/**
 * COR-06-R2 — compatibilidade para helpers `run(db, sql)` com `await BEGIN/COMMIT`.
 *
 * Em vez de restore manual de ALS, BEGIN inicia `withSqliteTransaction` e suspende
 * até COMMIT/ROLLBACK; DML intermediário reentra no store da TX.
 */

const {
  withImmediateSqliteTransaction,
  withDeferredSqliteTransaction,
  classifySql,
  storage
} = require('./sqliteConnectionAuthority');

/** @type {WeakMap<object, object>} */
const pendingByDb = new WeakMap();

function emTransacaoImediata(db, work) {
  return withImmediateSqliteTransaction(db, work);
}

function emTransacaoDeferred(db, work) {
  return withDeferredSqliteTransaction(db, work);
}

/**
 * Cria `run(db, sql, params)` ciente de TX (padrão FechamentoFiscal / importação).
 */
function createLegacyTxAwareRun() {
  return function run(db, sql, params = []) {
    const kind = classifySql(sql);
    const pending = pendingByDb.get(db);

    if (kind === 'BEGIN') {
      if (pending) {
        return Promise.reject(Object.assign(
          new Error(MSG_NESTED_SAFE),
          { code: 'SQLITE_TX_NESTED_REJECTED' }
        ));
      }
      return new Promise((resolveBegin, rejectBegin) => {
        let settledBegin = false;
        let resolveBody;
        let rejectBody;
        const gate = new Promise((resolve, reject) => {
          resolveBody = resolve;
          rejectBody = reject;
        });
        const holder = { bodyPromise: null };
        holder.bodyPromise = withImmediateSqliteTransaction(db, async () => {
          const store = storage.getStore();
          pendingByDb.set(db, {
            store,
            resolveBody,
            rejectBody,
            get bodyPromise() { return holder.bodyPromise; },
            immediate: /immediate/i.test(String(sql))
          });
          if (!settledBegin) {
            settledBegin = true;
            resolveBegin({ lastID: 0, changes: 0 });
          }
          await gate;
        });
        holder.bodyPromise.catch((err) => {
          pendingByDb.delete(db);
          if (!settledBegin) {
            settledBegin = true;
            rejectBegin(err);
          }
        });
      });
    }

    if (kind === 'COMMIT') {
      if (!pending) {
        return Promise.reject(Object.assign(
          new Error('COMMIT rejeitado: nenhuma transação sob propriedade da autoridade'),
          { code: 'SQLITE_TX_COMMIT_SEM_DONO' }
        ));
      }
      const { resolveBody, bodyPromise } = pending;
      pendingByDb.delete(db);
      resolveBody();
      return Promise.resolve(bodyPromise).then(() => ({ lastID: 0, changes: 0 }));
    }

    if (kind === 'ROLLBACK') {
      if (!pending) {
        return Promise.reject(Object.assign(
          new Error('ROLLBACK rejeitado: nenhuma transação sob propriedade da autoridade'),
          { code: 'SQLITE_TX_ROLLBACK_SEM_DONO' }
        ));
      }
      const { rejectBody, bodyPromise } = pending;
      pendingByDb.delete(db);
      rejectBody(Object.assign(new Error('ROLLBACK'), { code: 'SQLITE_TX_LEGACY_ROLLBACK' }));
      return Promise.resolve(bodyPromise).then(
        () => ({ lastID: 0, changes: 0 }),
        () => ({ lastID: 0, changes: 0 })
      );
    }

    const exec = () => new Promise((resolve, reject) => {
      db.run(sql, params, function onRun(err) {
        if (err) return reject(err);
        resolve({ lastID: this.lastID, changes: this.changes });
      });
    });

    if (pending && pending.store) {
      return storage.run(pending.store, exec);
    }
    return exec();
  };
}

/**
 * Variante `run(sql, params)` com db fixo no closure (Pedido-style / Motor).
 */
function createLegacyTxAwareRunBound(db) {
  const runDb = createLegacyTxAwareRun();
  return function run(sql, params = []) {
    return runDb(db, sql, params);
  };
}

/**
 * `dbRun(db, sql, params)` no estilo importação.
 */
function createLegacyTxAwareDbRun() {
  const runDb = createLegacyTxAwareRun();
  return function dbRun(db, sql, params = []) {
    return runDb(db, sql, params);
  };
}

function createLegacyTxAwareRead(methodName) {
  return function read(db, sql, params = []) {
    const pending = pendingByDb.get(db);
    const exec = () => new Promise((resolve, reject) => {
      db[methodName](sql, params, (err, result) => {
        if (err) return reject(err);
        if (methodName === 'all') return resolve(result || []);
        resolve(result == null ? null : result);
      });
    });
    if (pending && pending.store) {
      return storage.run(pending.store, exec);
    }
    return exec();
  };
}

function createLegacyTxAwareGet() {
  return createLegacyTxAwareRead('get');
}

function createLegacyTxAwareAll() {
  return createLegacyTxAwareRead('all');
}

function createLegacyTxAwareGetBound(db) {
  const getDb = createLegacyTxAwareGet();
  return function get(sql, params = []) {
    return getDb(db, sql, params);
  };
}

function createLegacyTxAwareAllBound(db) {
  const allDb = createLegacyTxAwareAll();
  return function all(sql, params = []) {
    return allDb(db, sql, params);
  };
}

/**
 * Helpers get/all/run bound a um db, reentrando no store da TX legado.
 */
function createLegacyTxAwareHelpers(db) {
  const run = createLegacyTxAwareRunBound(db);
  return {
    run,
    get: createLegacyTxAwareGetBound(db),
    all: createLegacyTxAwareAllBound(db),
    exec: (sql) => run(sql)
  };
}

const MSG_NESTED_SAFE = 'cannot start a transaction within a transaction';

module.exports = {
  emTransacaoImediata,
  emTransacaoDeferred,
  createLegacyTxAwareRun,
  createLegacyTxAwareRunBound,
  createLegacyTxAwareDbRun,
  createLegacyTxAwareGet,
  createLegacyTxAwareAll,
  createLegacyTxAwareGetBound,
  createLegacyTxAwareAllBound,
  createLegacyTxAwareHelpers
};
