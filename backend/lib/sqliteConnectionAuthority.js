'use strict';

/**
 * COR-06-R2 — Autoridade transacional do singleton SQLite.
 *
 * Política:
 * - Propriedade por token (ALS), nunca por “mesmo tick”.
 * - `withSqliteTransaction` é a API preferida (ALS do início ao fim).
 * - `db.serialize(fn)` roda `fn` em sessão ALS; BEGIN dentro da sessão adota o token.
 * - BEGIN/COMMIT/ROLLBACK via run/get/all/exec/prepare passam pelo envelope.
 * - Batches `exec` com mais de um statement transacional: rejeitados.
 * - API pública não expõe originais nem restore arbitrário.
 * - Escopo COR-06: somente o handle singleton (política A). Handles secundários ≠ protegidos.
 */

const { AsyncLocalStorage } = require('node:async_hooks');

const CODIGOS = Object.freeze({
  NESTED: 'SQLITE_TX_NESTED_REJECTED',
  COMMIT_SEM_DONO: 'SQLITE_TX_COMMIT_SEM_DONO',
  ROLLBACK_SEM_DONO: 'SQLITE_TX_ROLLBACK_SEM_DONO',
  EXEC_BATCH: 'SQLITE_TX_EXEC_BATCH_UNSUPPORTED',
  AUTHORITY: 'SQLITE_TX_AUTHORITY'
});

const MSG_NESTED = 'cannot start a transaction within a transaction';

const storage = new AsyncLocalStorage();

/** @type {WeakMap<object, object>} */
const internalApiByDb = new WeakMap();

function stripSqlNoise(sql) {
  let s = String(sql || '');
  s = s.replace(/\/\*[\s\S]*?\*\//g, ' ');
  s = s.replace(/--[^\n\r]*/g, ' ');
  return s.replace(/\s+/g, ' ').trim();
}

function classifySql(sql) {
  const s = stripSqlNoise(sql);
  if (!s) return 'OTHER';
  if (/^begin(\s+transaction)?(\s+immediate|\s+deferred|\s+exclusive)?$/i.test(s)) return 'BEGIN';
  if (/^commit(\s+transaction)?$/i.test(s)) return 'COMMIT';
  if (/^end(\s+transaction)?$/i.test(s)) return 'COMMIT';
  if (/^rollback(\s+transaction)?(\s+to(\s+savepoint)?\s+\w+)?$/i.test(s)) return 'ROLLBACK';
  return 'OTHER';
}

function splitStatements(sql) {
  const raw = String(sql || '');
  const parts = [];
  let buf = '';
  let inSq = false;
  let inDq = false;
  let inLine = false;
  let inBlock = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    const next = raw[i + 1];
    if (inLine) {
      buf += ch;
      if (ch === '\n') inLine = false;
      continue;
    }
    if (inBlock) {
      buf += ch;
      if (ch === '*' && next === '/') {
        buf += '/';
        i += 1;
        inBlock = false;
      }
      continue;
    }
    if (!inSq && !inDq && ch === '-' && next === '-') {
      inLine = true;
      buf += ch;
      continue;
    }
    if (!inSq && !inDq && ch === '/' && next === '*') {
      inBlock = true;
      buf += ch;
      continue;
    }
    if (ch === "'" && !inDq) {
      inSq = !inSq;
      buf += ch;
      continue;
    }
    if (ch === '"' && !inSq) {
      inDq = !inDq;
      buf += ch;
      continue;
    }
    if (ch === ';' && !inSq && !inDq) {
      const piece = buf.trim();
      if (piece) parts.push(piece);
      buf = '';
      continue;
    }
    buf += ch;
  }
  const tail = buf.trim();
  if (tail) parts.push(tail);
  return parts;
}

function extrairCallbackEParams(args) {
  if (!args.length) return { leading: [], callback: null };
  const last = args[args.length - 1];
  if (typeof last === 'function') {
    return { leading: args.slice(0, -1), callback: last };
  }
  return { leading: args.slice(), callback: null };
}

function criarErro(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

/**
 * @param {import('sqlite3').Database} db
 * @param {{ label?: string }} [opcoes]
 */
function aplicarAutoridadeTransacionalSqlite(db, opcoes = {}) {
  if (!db || typeof db.run !== 'function') {
    throw new Error('aplicarAutoridadeTransacionalSqlite: db inválido');
  }
  if (db.__cdsSqliteTxAuthority && db.__cdsSqliteTxAuthority.installed) {
    return db.__cdsSqliteTxAuthority;
  }

  const label = opcoes.label || 'singleton';
  let txHeld = false;
  let activeTxId = null;
  let txSeq = 0;
  let serializeSessionSeq = 0;
  /** @type {Array<() => void>} */
  let waiters = [];
  let lockChain = Promise.resolve();

  const stats = {
    begins: 0,
    commits: 0,
    rollbacks: 0,
    nestedRejected: 0,
    orphanCommitRejected: 0,
    orphanRollbackRejected: 0,
    deferredOps: 0,
    execBatchRejected: 0
  };

  function snapshot() {
    return {
      label,
      installed: true,
      txHeld,
      activeTxId,
      waiterCount: waiters.length,
      stats: { ...stats },
      ownerStore: storage.getStore() || null,
      politicaHandles: 'A_SINGLETON_ONLY'
    };
  }

  function currentStore() {
    return storage.getStore() || null;
  }

  function isOwner() {
    const store = currentStore();
    return Boolean(store && store.txId && store.txId === activeTxId);
  }

  function isNestedBegin() {
    const store = currentStore();
    return Boolean(txHeld && store && store.txId === activeTxId);
  }

  function notifyWaiters() {
    if (!waiters.length) return;
    const pendentes = waiters;
    waiters = [];
    for (const liberar of pendentes) {
      try { liberar(); } catch (_) { /* ignore */ }
    }
  }

  function releaseTx() {
    txHeld = false;
    activeTxId = null;
    const store = currentStore();
    if (store && store.serializeSession) {
      store.txId = null;
    }
    notifyWaiters();
  }

  function waitUntilFree() {
    if (!txHeld) return Promise.resolve();
    stats.deferredOps += 1;
    return new Promise((resolve) => {
      waiters.push(resolve);
    });
  }

  function whenConnectionFree(work) {
    const tentar = () => {
      if (txHeld) return waitUntilFree().then(tentar);
      return work();
    };
    return tentar();
  }

  function bindCallback(cb, storeOverride) {
    if (typeof cb !== 'function') return cb;
    const store = storeOverride || currentStore()
      || (txHeld && activeTxId && isOwner()
        ? { txId: activeTxId, authority: true, label, via: 'callback' }
        : null);
    if (!store || !store.txId) return cb;
    return function autoridadeCb(...cbArgs) {
      return storage.run(store, () => cb.apply(this, cbArgs));
    };
  }

  function deliverErr(callback, err, thisArg) {
    if (typeof callback === 'function') {
      process.nextTick(() => {
        try { callback.call(thisArg, err); } catch (_) { /* ignore */ }
      });
      return thisArg;
    }
    return thisArg;
  }

  function claimBeginSync() {
    const txId = ++txSeq;
    txHeld = true;
    activeTxId = txId;
    const store = currentStore();
    if (store && store.serializeSession) {
      store.txId = txId;
      store.via = 'serialize';
      store.authority = true;
      store.label = label;
    }
    return txId;
  }

  function ownerStoreForBind() {
    const store = currentStore();
    if (store && store.txId && store.txId === activeTxId) return store;
    // BEGIN fora de serialize: callback do próprio BEGIN recebe o token (cadeia callback).
    if (txHeld && activeTxId && isOwner()) {
      return { txId: activeTxId, authority: true, label, via: 'callback' };
    }
    if (txHeld && activeTxId && !store) {
      return { txId: activeTxId, authority: true, label, via: 'callback' };
    }
    return null;
  }

  function invokeOriginal(originalFn, thisArg, sql, leading, callback, onSettled) {
    const needsCb = typeof callback === 'function' || typeof onSettled === 'function';
    if (!needsCb) {
      return originalFn.call(thisArg, sql, ...leading);
    }
    const store = ownerStoreForBind();
    const wrappedCb = function wrapped(err, ...rest) {
      try {
        if (typeof onSettled === 'function') onSettled(err);
      } finally {
        if (typeof callback === 'function') {
          callback.call(this, err, ...rest);
        }
      }
    };
    const bound = bindCallback(wrappedCb, store);
    if (leading.length === 0) return originalFn.call(thisArg, sql, bound);
    if (
      leading.length === 1
      && (Array.isArray(leading[0]) || (leading[0] && typeof leading[0] === 'object'))
    ) {
      return originalFn.call(thisArg, sql, leading[0], bound);
    }
    return originalFn.call(thisArg, sql, ...leading, bound);
  }

  function invokeStmtOriginal(originalStmtFn, stmt, leading, callback, onSettled) {
    const needsCb = typeof callback === 'function' || typeof onSettled === 'function';
    if (!needsCb) return originalStmtFn(...leading);
    const store = ownerStoreForBind();
    const wrappedCb = function wrapped(err, ...rest) {
      try {
        if (typeof onSettled === 'function') onSettled(err);
      } finally {
        if (typeof callback === 'function') {
          callback.call(this, err, ...rest);
        }
      }
    };
    const bound = bindCallback(wrappedCb, store);
    if (leading.length === 0) return originalStmtFn(bound);
    if (
      leading.length === 1
      && (Array.isArray(leading[0]) || (leading[0] && typeof leading[0] === 'object'))
    ) {
      return originalStmtFn(leading[0], bound);
    }
    return originalStmtFn(...leading, bound);
  }

  function deferAlienCall(fn) {
    stats.deferredOps += 1;
    whenConnectionFree(() => Promise.resolve().then(fn)).catch(() => undefined);
  }

  function handleBegin(originalFn, thisArg, sql, leading, callback, asStatement) {
    if (isNestedBegin()) {
      stats.nestedRejected += 1;
      return deliverErr(callback, criarErro(CODIGOS.NESTED, MSG_NESTED), thisArg);
    }
    if (txHeld) {
      deferAlienCall(() => handleBegin(originalFn, thisArg, sql, leading, callback, asStatement));
      return thisArg;
    }

    claimBeginSync();
    stats.begins += 1;

    const onSettled = (err) => {
      if (err) releaseTx();
    };

    if (asStatement) {
      return invokeStmtOriginal(originalFn, thisArg, leading, callback, onSettled);
    }
    return invokeOriginal(originalFn, thisArg, sql, leading, callback, onSettled);
  }

  function handleCommitOrRollback(kind, originalFn, thisArg, sql, leading, callback, asStatement) {
    if (!txHeld) {
      if (kind === 'COMMIT') {
        stats.orphanCommitRejected += 1;
        return deliverErr(
          callback,
          criarErro(CODIGOS.COMMIT_SEM_DONO, 'COMMIT rejeitado: nenhuma transação sob propriedade da autoridade'),
          thisArg
        );
      }
      stats.orphanRollbackRejected += 1;
      return deliverErr(
        callback,
        criarErro(CODIGOS.ROLLBACK_SEM_DONO, 'ROLLBACK rejeitado: nenhuma transação sob propriedade da autoridade'),
        thisArg
      );
    }

    if (!isOwner()) {
      deferAlienCall(() => {
        handleCommitOrRollback(kind, originalFn, thisArg, sql, leading, callback, asStatement);
      });
      return thisArg;
    }

    const onSettled = () => {
      if (kind === 'COMMIT') stats.commits += 1;
      else stats.rollbacks += 1;
      releaseTx();
    };

    if (asStatement) {
      return invokeStmtOriginal(originalFn, thisArg, leading, callback, onSettled);
    }
    return invokeOriginal(originalFn, thisArg, sql, leading, callback, onSettled);
  }

  function handleOther(originalFn, thisArg, sql, leading, callback, asStatement) {
    if (txHeld && !isOwner()) {
      deferAlienCall(() => handleOther(originalFn, thisArg, sql, leading, callback, asStatement));
      return thisArg;
    }
    if (asStatement) {
      return invokeStmtOriginal(originalFn, thisArg, leading, callback, null);
    }
    return invokeOriginal(originalFn, thisArg, sql, leading, callback, null);
  }

  function dispatch(originalFn, thisArg, sql, args, asStatement) {
    const kind = classifySql(sql);
    const { leading, callback } = extrairCallbackEParams(args);
    if (kind === 'BEGIN') {
      return handleBegin(originalFn, thisArg, sql, leading, callback, asStatement);
    }
    if (kind === 'COMMIT' || kind === 'ROLLBACK') {
      return handleCommitOrRollback(kind, originalFn, thisArg, sql, leading, callback, asStatement);
    }
    return handleOther(originalFn, thisArg, sql, leading, callback, asStatement);
  }

  function wrapMethod(originalFn) {
    return function autoridadeSql(sql, ...args) {
      return dispatch(originalFn, this, sql, args, false);
    };
  }

  function wrapPrepare(originalPrepare) {
    return function autoridadePrepare(sql, ...prepArgs) {
      const stmt = originalPrepare.apply(this, [sql, ...prepArgs]);
      if (!stmt || typeof stmt.run !== 'function') return stmt;

      const kindFixo = classifySql(sql);
      for (const metodo of ['run', 'get', 'all', 'each']) {
        if (typeof stmt[metodo] !== 'function') continue;
        const originalStmtFn = stmt[metodo].bind(stmt);
        stmt[metodo] = function autoridadeStmt(...stmtArgs) {
          if (kindFixo === 'BEGIN' || kindFixo === 'COMMIT' || kindFixo === 'ROLLBACK') {
            return dispatch(originalStmtFn, stmt, sql, stmtArgs, true);
          }
          const { leading, callback } = extrairCallbackEParams(stmtArgs);
          return handleOther(originalStmtFn, stmt, sql, leading, callback, true);
        };
      }
      if (typeof stmt.finalize === 'function') {
        const originalFinalize = stmt.finalize.bind(stmt);
        stmt.finalize = function autoridadeFinalize(...finArgs) {
          // finalize não altera TX; ainda assim serializa se alien durante TX.
          if (txHeld && !isOwner()) {
            deferAlienCall(() => originalFinalize(...finArgs));
            return stmt;
          }
          return originalFinalize(...finArgs);
        };
      }
      return stmt;
    };
  }

  function wrapExecFixed(originalExec) {
    return function autoridadeExec(sql, callback) {
      const parts = splitStatements(sql);
      if (parts.length > 1) {
        const kinds = parts.map(classifySql);
        const hasTx = kinds.some((k) => k === 'BEGIN' || k === 'COMMIT' || k === 'ROLLBACK');
        if (hasTx) {
          stats.execBatchRejected += 1;
          return deliverErr(
            callback,
            criarErro(
              CODIGOS.EXEC_BATCH,
              'exec com múltiplos statements transacionais não é suportado pela autoridade; use withSqliteTransaction / run separados'
            ),
            db
          );
        }
      }

      const first = parts[0] || '';
      const kind = classifySql(first);
      const leading = [];
      const runExec = (ignore, ...a) => originalExec.call(db, sql, ...a);

      if (kind === 'BEGIN') {
        return handleBegin(runExec, db, first, leading, callback, false);
      }
      if (kind === 'COMMIT' || kind === 'ROLLBACK') {
        return handleCommitOrRollback(kind, runExec, db, first, leading, callback, false);
      }
      return handleOther(runExec, db, first, leading, callback, false);
    };
  }

  const originais = {
    run: db.run.bind(db),
    get: db.get.bind(db),
    all: db.all.bind(db),
    each: typeof db.each === 'function' ? db.each.bind(db) : null,
    exec: typeof db.exec === 'function' ? db.exec.bind(db) : null,
    prepare: typeof db.prepare === 'function' ? db.prepare.bind(db) : null,
    serialize: typeof db.serialize === 'function' ? db.serialize.bind(db) : null
  };

  db.run = wrapMethod(originais.run);
  db.get = wrapMethod(originais.get);
  db.all = wrapMethod(originais.all);
  if (originais.each) db.each = wrapMethod(originais.each);
  if (originais.exec) db.exec = wrapExecFixed(originais.exec);
  if (originais.prepare) db.prepare = wrapPrepare(originais.prepare);

  if (originais.serialize) {
    db.serialize = function autoridadeSerialize(fn) {
      if (typeof fn !== 'function') {
        return originais.serialize(fn);
      }
      return originais.serialize(() => {
        // Nunca herdar activeTxId alheio — senão BEGIN concorrente vira "nested" em vez de defer.
        const session = {
          serializeSession: true,
          serializeSessionId: ++serializeSessionSeq,
          txId: null,
          authority: true,
          label,
          via: 'serialize'
        };
        return storage.run(session, () => fn.call(db));
      });
    };
  }

  async function withTransaction(fn, opts = {}) {
    const immediate = opts.immediate !== false;
    const beginSql = immediate ? 'BEGIN IMMEDIATE' : 'BEGIN';

    if (txHeld && isOwner()) {
      return fn({ joined: true, txId: activeTxId });
    }

    await new Promise((resolve, reject) => {
      db.run(beginSql, (err) => (err ? reject(err) : resolve()));
    });

    const txId = activeTxId;
    const store = { txId, authority: true, label, via: 'withTransaction' };

    try {
      const result = await storage.run(store, () => fn({ joined: false, txId }));
      await storage.run(store, () => new Promise((resolve, reject) => {
        db.run('COMMIT', (err) => (err ? reject(err) : resolve()));
      }));
      return result;
    } catch (err) {
      await storage.run(store, () => new Promise((resolve) => {
        db.run('ROLLBACK', () => resolve());
      }));
      throw err;
    }
  }

  async function withConnectionLock(fn) {
    const anterior = lockChain;
    let liberar;
    const gate = new Promise((resolve) => {
      liberar = resolve;
    });
    lockChain = anterior.then(() => gate, () => gate);
    await anterior.catch(() => undefined);
    await whenConnectionFree(() => Promise.resolve());
    try {
      return await fn();
    } finally {
      liberar();
    }
  }

  const publicApi = {
    installed: true,
    label,
    CODIGOS,
    classifySql,
    stripSqlNoise,
    splitStatements,
    snapshot,
    isOwner,
    isTxHeld: () => txHeld,
    getActiveTxId: () => activeTxId,
    withTransaction,
    withConnectionLock,
    politicaHandles: 'A_SINGLETON_ONLY'
  };

  const internalApi = {
    ...publicApi,
    storage,
    _releaseForTests: () => releaseTx(),
    _originaisForTests: originais,
    _enterOwnerForTests(txId) {
      if (!txHeld || txId !== activeTxId) {
        throw criarErro(CODIGOS.AUTHORITY, 'enterOwnerForTests sem TX ativa correspondente');
      }
      storage.enterWith({ txId, authority: true, label, via: 'test' });
    }
  };

  internalApiByDb.set(db, internalApi);

  db.__cdsSqliteTxAuthority = publicApi;
  db.withSqliteTransaction = withTransaction;
  db.withSqliteConnectionLock = withConnectionLock;

  return publicApi;
}

function obterAutoridade(db) {
  return db && db.__cdsSqliteTxAuthority ? db.__cdsSqliteTxAuthority : null;
}

function obterAutoridadeInterna(db) {
  return internalApiByDb.get(db) || null;
}

/**
 * Executa work sob BEGIN IMMEDIATE/COMMIT no singleton (ou join se já dono).
 * API única preferida para consumidores async.
 */
function withImmediateSqliteTransaction(db, work) {
  if (!db || typeof db.withSqliteTransaction !== 'function') {
    throw new Error('withImmediateSqliteTransaction: autoridade não instalada no db');
  }
  return db.withSqliteTransaction(work, { immediate: true });
}

function withDeferredSqliteTransaction(db, work) {
  if (!db || typeof db.withSqliteTransaction !== 'function') {
    throw new Error('withDeferredSqliteTransaction: autoridade não instalada no db');
  }
  return db.withSqliteTransaction(work, { immediate: false });
}

module.exports = {
  CODIGOS,
  MSG_NESTED,
  classifySql,
  stripSqlNoise,
  splitStatements,
  aplicarAutoridadeTransacionalSqlite,
  obterAutoridade,
  obterAutoridadeInterna,
  withImmediateSqliteTransaction,
  withDeferredSqliteTransaction,
  storage
};
