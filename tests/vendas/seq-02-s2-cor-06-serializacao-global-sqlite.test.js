'use strict';

/**
 * SEQ-02-S2-COR-06 — serialização global da conexão SQLite singleton.
 * Banco isolado. Sem TEF real / SEFAZ / operações financeiras oficiais.
 */

process.env.CDS_TEST_ISOLAR_BANCO = '1';

const assert = require('node:assert/strict');
const path = require('path');
const { describe, it, before, after } = require('node:test');

const ROOT = path.join(__dirname, '../..');
const db = require(path.join(ROOT, 'backend/database'));
const {
  obterAutoridade,
  obterAutoridadeInterna,
  CODIGOS,
  MSG_NESTED,
  withImmediateSqliteTransaction
} = require(
  path.join(ROOT, 'backend/lib/sqliteConnectionAuthority')
);
const STAMP = require(path.join(ROOT, 'backend/services/vendas/composicaoSequencialStamp'));
const {
  persistirAguardandoTefSequencial,
  lerStampComposicaoSequencial,
  STATUS_AGUARDANDO
} = require(path.join(ROOT, 'backend/services/vendas/VendaAguardandoTefService'));

function waitDbReady(ms = 45000) {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const tick = () => {
      db.get('SELECT 1 AS ok', [], (err, row) => {
        if (!err && row) return resolve();
        if (Date.now() - t0 > ms) return reject(new Error('DB timeout'));
        setTimeout(tick, 200);
      });
    };
    setTimeout(tick, 600);
  });
}

function run(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function onRun(err) {
      if (err) return reject(err);
      resolve(this);
    });
  });
}

/**
 * COR-06-R2: restaurarContextoTx removido da API pública.
 * ALS propaga por callbacks SQLite e por setTimeout agendado sob o store do dono.
 */
function restaurarTxSeAberta() {
  /* no-op — compatível com suíte pré-R2 */
}

async function rollbackTx() {
  const auth = obterAutoridade(db);
  if (!auth || !auth.isTxHeld()) return;
  const internal = obterAutoridadeInterna(db);
  if (internal && typeof internal._enterOwnerForTests === 'function' && auth.getActiveTxId()) {
    try {
      internal._enterOwnerForTests(auth.getActiveTxId());
      await run('ROLLBACK');
      return;
    } catch (_) { /* fall through */ }
  }
  try {
    if (typeof internal?._releaseForTests === 'function') internal._releaseForTests();
  } catch (_) { /* ignore */ }
}

function get(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row || null)));
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function mockRes() {
  const out = { statusCode: 200, body: null };
  return {
    out,
    status(code) {
      out.statusCode = code;
      return this;
    },
    json(payload) {
      out.body = payload;
      return this;
    }
  };
}

function bodyVenda(extras = {}) {
  return {
    total: 40,
    valor_fiscal: 40,
    valor_nao_fiscal: 0,
    forma_pagamento: 'misto',
    aguardar_autorizacao_tef: true,
    contrato_recebimento: STAMP.CONTRATO_RECEBIMENTO_SEQUENCIAL,
    itens: [{
      produto_id: 1,
      quantidade: 1,
      preco_unitario: 40,
      subtotal: 40,
      quantidade_fiscal: 1,
      quantidade_nao_fiscal: 0,
      valor_fiscal: 40,
      valor_nao_fiscal: 0
    }],
    ...extras
  };
}

async function persistSequencial(chave, fingerprint = 'fp-cor06') {
  const res = mockRes();
  await persistirAguardandoTefSequencial({
    body: bodyVenda(),
    __vendaIdempotencia: { chave, fingerprint }
  }, res);
  return res.out;
}

/**
 * Simula TX no estilo VendaPagamentoService (serialize + callbacks; delay via SQL busy).
 * Restaura ALS após timers — espelha gaps async reais com restaurarContextoTx do dono.
 */
function txEstiloPagamento({ marker, delayMs = 80, fail = false }) {
  return new Promise((resolve, reject) => {
    db.serialize(() => {
      db.run('BEGIN IMMEDIATE', (beginErr) => {
        if (beginErr) return reject(beginErr);
        db.run(
          `INSERT INTO cor06_probe (modulo, marker, nota) VALUES ('pagamento', ?, 'hold')`,
          [marker],
          (insErr) => {
            if (insErr) {
              db.run('ROLLBACK', () => reject(insErr));
              return;
            }
            setTimeout(() => {
              restaurarTxSeAberta();
              if (fail) {
                db.run('ROLLBACK', (rbErr) => {
                  if (rbErr) return reject(rbErr);
                  resolve({ rolledBack: true, marker });
                });
                return;
              }
              db.run(
                `UPDATE cor06_probe SET nota = 'ok' WHERE marker = ?`,
                [marker],
                (upErr) => {
                  if (upErr) {
                    db.run('ROLLBACK', () => reject(upErr));
                    return;
                  }
                  db.run('COMMIT', (cErr) => (cErr ? reject(cErr) : resolve({ committed: true, marker })));
                }
              );
            }, delayMs);
          }
        );
      });
    });
  });
}

/** Simula TX no estilo VendaCancelamentoService. */
function txEstiloCancelamento({ marker, delayMs = 80 }) {
  return new Promise((resolve, reject) => {
    db.serialize(() => {
      db.run('BEGIN IMMEDIATE');
      db.run(
        `INSERT INTO cor06_probe (modulo, marker, nota) VALUES ('cancelamento', ?, 'hold')`,
        [marker],
        (err) => {
          if (err) {
            db.run('ROLLBACK');
            return reject(err);
          }
          setTimeout(() => {
            restaurarTxSeAberta();
            db.run('COMMIT', (cErr) => (cErr ? reject(cErr) : resolve({ committed: true, marker })));
          }, delayMs);
        }
      );
    });
  });
}

/** Simula TX no estilo rotas/caixa (BEGIN com callback). */
function txEstiloCaixa({ marker, delayMs = 80 }) {
  return new Promise((resolve, reject) => {
    db.serialize(() => {
      db.run('BEGIN IMMEDIATE', (beginErr) => {
        if (beginErr) return reject(beginErr);
        db.run(
          `INSERT INTO cor06_probe (modulo, marker, nota) VALUES ('caixa', ?, 'hold')`,
          [marker],
          (err) => {
            if (err) {
              db.run('ROLLBACK', () => reject(err));
              return;
            }
            setTimeout(() => {
              restaurarTxSeAberta();
              db.run('COMMIT', (cErr) => (cErr ? reject(cErr) : resolve({ committed: true, marker })));
            }, delayMs);
          }
        );
      });
    });
  });
}

describe('SEQ-02-S2-COR-06 — autoridade transacional global', () => {
  const auth = () => obterAutoridade(db);

  before(async () => {
    await waitDbReady();
    await sleep(1500);
    assert.ok(auth() && auth().installed, 'autoridade deve estar instalada no singleton');
    await run('PRAGMA foreign_keys = OFF');
    await run(
      `INSERT OR IGNORE INTO produtos (
         id, nome, preco_venda, preco_compra, estoque_atual,
         saldo_fiscal, saldo_nao_fiscal, controla_estoque, item_fiscal
       ) VALUES (1, 'AUD COR06', 40, 10, 100, 100, 0, 1, 1)`
    );
    await run(
      `UPDATE produtos SET preco_venda=40, estoque_atual=100,
       saldo_fiscal=100, saldo_nao_fiscal=0, controla_estoque=1, item_fiscal=1
       WHERE id=1`
    );
    await run(`
      CREATE TABLE IF NOT EXISTS cor06_probe (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        modulo TEXT NOT NULL,
        marker TEXT NOT NULL UNIQUE,
        nota TEXT,
        criado_em DATETIME DEFAULT CURRENT_TIMESTAMP
      )
    `);
    await run('DELETE FROM cor06_probe WHERE id IS NOT NULL');
  });

  it('0 — autoridade instalada; run/get passam pelo interceptor', () => {
    const a = auth();
    assert.equal(a.installed, true);
    assert.equal(typeof db.withSqliteTransaction, 'function');
    assert.equal(a.originais, undefined, 'API pública não deve expor originais');
    assert.equal(a.politicaHandles, 'A_SINGLETON_ONLY');
    const internal = obterAutoridadeInterna(db);
    assert.ok(internal && internal._originaisForTests);
    assert.ok(db.run !== internal._originaisForTests.run, 'db.run deve estar envelopado');
  });

  it('1 — SEQ-02 × TX VendaPagamentoService: ambos persistem íntegros', async () => {
    const chave = `cor06-pag-${Date.now()}`;
    const marker = `pag-${Date.now()}`;
    const [seq, pag] = await Promise.all([
      persistSequencial(chave),
      txEstiloPagamento({ marker, delayMs: 120 })
    ]);
    assert.equal(seq.statusCode, 200, JSON.stringify(seq.body));
    assert.equal(seq.body.composicao_sequencial, true);
    assert.equal(pag.committed, true);

    const venda = await get('SELECT id, status, idempotency_response_json FROM vendas WHERE idempotency_key = ?', [chave]);
    assert.ok(venda);
    assert.equal(venda.status, STATUS_AGUARDANDO);
    assert.equal(lerStampComposicaoSequencial(venda.idempotency_response_json).composicao_sequencial, true);

    const probe = await get('SELECT nota FROM cor06_probe WHERE marker = ?', [marker]);
    assert.equal(probe.nota, 'ok');
  });

  it('2 — SEQ-02 × cancelamento: ambos persistem íntegros', async () => {
    const chave = `cor06-can-${Date.now()}`;
    const marker = `can-${Date.now()}`;
    const [seq, can] = await Promise.all([
      persistSequencial(chave),
      txEstiloCancelamento({ marker, delayMs: 100 })
    ]);
    assert.equal(seq.statusCode, 200, JSON.stringify(seq.body));
    assert.equal(can.committed, true);
    const venda = await get('SELECT COUNT(*) AS c FROM vendas WHERE idempotency_key = ?', [chave]);
    assert.equal(Number(venda.c), 1);
    const probe = await get('SELECT modulo FROM cor06_probe WHERE marker = ?', [marker]);
    assert.equal(probe.modulo, 'cancelamento');
  });

  it('3 — SEQ-02 × caixa: ambos persistem íntegros', async () => {
    const chave = `cor06-cx-${Date.now()}`;
    const marker = `cx-${Date.now()}`;
    const [seq, cx] = await Promise.all([
      persistSequencial(chave),
      txEstiloCaixa({ marker, delayMs: 100 })
    ]);
    assert.equal(seq.statusCode, 200, JSON.stringify(seq.body));
    assert.equal(cx.committed, true);
    const probe = await get('SELECT nota FROM cor06_probe WHERE marker = ?', [marker]);
    assert.equal(probe.nota, 'hold'); // caixa sim não atualiza nota — insert hold + commit
  });

  it('4 — dois módulos iniciando TX simultaneamente: serializados, ambos commitam', async () => {
    const m1 = `duo-a-${Date.now()}`;
    const m2 = `duo-b-${Date.now()}`;
    const [a, b] = await Promise.all([
      txEstiloPagamento({ marker: m1, delayMs: 60 }),
      txEstiloCaixa({ marker: m2, delayMs: 60 })
    ]);
    assert.equal(a.committed, true);
    assert.equal(b.committed, true);
    const rows = await get(
      `SELECT COUNT(*) AS c FROM cor06_probe WHERE marker IN (?, ?)`,
      [m1, m2]
    );
    assert.equal(Number(rows.c), 2);
  });

  it('5 — exceção/rollback em um módulo não corrompe o outro', async () => {
    const chave = `cor06-ex-${Date.now()}`;
    const marker = `fail-${Date.now()}`;
    const [seq, failTx] = await Promise.all([
      persistSequencial(chave),
      txEstiloPagamento({ marker, delayMs: 50, fail: true })
    ]);
    assert.equal(seq.statusCode, 200, JSON.stringify(seq.body));
    assert.equal(failTx.rolledBack, true);
    const venda = await get('SELECT id FROM vendas WHERE idempotency_key = ?', [chave]);
    assert.ok(venda);
    const probe = await get('SELECT id FROM cor06_probe WHERE marker = ?', [marker]);
    assert.equal(probe, null);
  });

  it('6 — ROLLBACK só da TX proprietária (terceiro não aborta dono)', async () => {
    const marker = `own-${Date.now()}`;
    let alienRollbackCode = null;

    const alienFinished = new Promise((resolve) => {
      const poll = () => {
        if (auth().isTxHeld() && !auth().isOwner()) {
          db.run('ROLLBACK', (rbErr) => {
            alienRollbackCode = rbErr && rbErr.code ? rbErr.code : null;
            resolve();
          });
          return;
        }
        setImmediate(poll);
      };
      setImmediate(poll);
    });

    const owner = new Promise((resolve, reject) => {
      db.serialize(() => {
        db.run('BEGIN IMMEDIATE', (err) => {
          if (err) return reject(err);
          db.run(
            `INSERT INTO cor06_probe (modulo, marker, nota) VALUES ('owner', ?, 'alive')`,
            [marker],
            (insErr) => {
              if (insErr) return reject(insErr);
              setTimeout(() => {
                db.run('COMMIT', (cErr) => (cErr ? reject(cErr) : resolve({ ok: true })));
              }, 80);
            }
          );
        });
      });
    });

    const result = await owner;
    assert.equal(result.ok, true);
    await Promise.race([alienFinished, sleep(2000)]);
    // Alien sem ALS: ROLLBACK é deferido até liberar TX; após COMMIT não há TX → COMMIT/ROLLBACK_SEM_DONO
    assert.ok(
      alienRollbackCode === CODIGOS.ROLLBACK_SEM_DONO || alienRollbackCode == null,
      `rollback alien: ${alienRollbackCode}`
    );
    const probe = await get('SELECT nota FROM cor06_probe WHERE marker = ?', [marker]);
    assert.equal(probe.nota, 'alive');
  });

  it('7 — BEGIN externo ainda passa pela autoridade (sem bypass no singleton)', async () => {
    // Garante conexão livre após cenários anteriores
    await sleep(30);
    if (auth().isTxHeld()) await rollbackTx();
    const before = auth().snapshot().stats.begins;
    await withImmediateSqliteTransaction(db, async () => {
      assert.equal(auth().isTxHeld(), true);
      assert.equal(auth().isOwner(), true);
    });
    const after = auth().snapshot().stats.begins;
    assert.ok(after > before, 'BEGIN via autoridade deve incrementar contador');
    assert.equal(auth().isTxHeld(), false);
  });

  it('8 — operações async concorrentes (withSqliteTransaction × SEQ-02)', async () => {
    const chave = `cor06-async-${Date.now()}`;
    const marker = `async-${Date.now()}`;
    try {
      const [seq, tx] = await Promise.all([
        persistSequencial(chave),
        db.withSqliteTransaction(async () => {
          await run(
            `INSERT INTO cor06_probe (modulo, marker, nota) VALUES ('withTx', ?, 'async')`,
            [marker]
          );
          await sleep(30);
          return true;
        })
      ]);
      assert.equal(seq.statusCode, 200);
      assert.equal(tx, true);
      const probe = await get('SELECT nota FROM cor06_probe WHERE marker = ?', [marker]);
      assert.equal(probe.nota, 'async');
    } finally {
      if (auth().isTxHeld()) await rollbackTx();
    }
  });

  it('9 — política de TX aninhada: join via withTransaction; BEGIN aninhado rejeitado', async () => {
    try {
      await db.withSqliteTransaction(async () => {
        const joined = await db.withSqliteTransaction(async (info) => {
          assert.equal(info.joined, true);
          return 'joined-ok';
        });
        assert.equal(joined, 'joined-ok');

        let nestedErr = null;
        try {
          await run('BEGIN IMMEDIATE');
        } catch (err) {
          nestedErr = err;
        }
        assert.ok(nestedErr, 'BEGIN aninhado deve falhar');
        assert.equal(nestedErr.code, CODIGOS.NESTED);
        assert.match(String(nestedErr.message), /cannot start a transaction within a transaction/i);
        assert.equal(String(nestedErr.message), MSG_NESTED);
      });
      assert.equal(auth().isTxHeld(), false);
    } finally {
      if (auth().isTxHeld()) await rollbackTx();
    }
  });

  it('10 — reentrância: rejeição controlada sem deadlock', async () => {
    const t0 = Date.now();
    try {
      await db.withSqliteTransaction(async () => {
        await run(`INSERT INTO cor06_probe (modulo, marker, nota) VALUES ('reent', ?, 'x')`, [
          `reent-${Date.now()}`
        ]);
        await assert.rejects(() => run('BEGIN IMMEDIATE'), (err) => err.code === CODIGOS.NESTED);
        await run('SELECT 1 AS ok');
      });
      assert.ok(Date.now() - t0 < 5000, 'não deve hangar por deadlock');
      assert.equal(auth().isTxHeld(), false);
    } finally {
      if (auth().isTxHeld()) await rollbackTx();
    }
  });

  it('11 — rajada de operações concorrentes', async () => {
    const base = Date.now();
    const jobs = [];
    for (let i = 0; i < 8; i += 1) {
      jobs.push(txEstiloPagamento({ marker: `burst-p-${base}-${i}`, delayMs: 20 + (i % 3) * 10 }));
      jobs.push(txEstiloCaixa({ marker: `burst-c-${base}-${i}`, delayMs: 15 + (i % 2) * 10 }));
      if (i % 2 === 0) {
        jobs.push(persistSequencial(`cor06-burst-${base}-${i}`, `fp-b-${i}`));
      }
    }
    const results = await Promise.all(jobs);
    for (const r of results) {
      if (r && r.statusCode != null) {
        assert.equal(r.statusCode, 200, JSON.stringify(r.body));
      } else {
        assert.equal(r.committed, true);
      }
    }
    assert.equal(auth().isTxHeld(), false);
  });
});
