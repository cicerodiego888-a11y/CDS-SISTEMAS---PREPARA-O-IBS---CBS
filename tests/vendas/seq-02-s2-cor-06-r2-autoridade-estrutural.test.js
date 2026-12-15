'use strict';

/**
 * COR-06-R2 — autoridade estrutural + serviços reais (banco isolado).
 * Sem TEF/NativeHost/SEFAZ/financeiro oficial.
 */

process.env.CDS_TEST_ISOLAR_BANCO = '1';

const assert = require('node:assert/strict');
const path = require('path');
const { describe, it, before } = require('node:test');

const ROOT = path.join(__dirname, '../..');
const db = require(path.join(ROOT, 'backend/database'));
const {
  obterAutoridade,
  obterAutoridadeInterna,
  CODIGOS,
  classifySql,
  withImmediateSqliteTransaction
} = require(path.join(ROOT, 'backend/lib/sqliteConnectionAuthority'));
const STAMP = require(path.join(ROOT, 'backend/services/vendas/composicaoSequencialStamp'));
const {
  persistirAguardandoTefSequencial,
  STATUS_AGUARDANDO
} = require(path.join(ROOT, 'backend/services/vendas/VendaAguardandoTefService'));
const VendaFinanceiroService = require(path.join(ROOT, 'backend/services/vendas/VendaFinanceiroService'));
const { executarEmTransacao } = require(path.join(ROOT, 'backend/services/fiscalNaoFiscal/estoqueSaldosPublico'));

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
    status(code) { out.statusCode = code; return this; },
    json(payload) { out.body = payload; return this; }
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

async function persistSequencial(chave) {
  const res = mockRes();
  await persistirAguardandoTefSequencial({
    body: bodyVenda(),
    __vendaIdempotencia: { chave, fingerprint: 'fp-r2' }
  }, res);
  return res.out;
}

/** Harness fiel ao serialize+BEGIN de VendaPagamentoService (código transacional real via db). */
function txPagamentoRealStyle({ marker, delayMs = 40 }) {
  return new Promise((resolve, reject) => {
    db.serialize(() => {
      db.run('BEGIN IMMEDIATE', (beginErr) => {
        if (beginErr) return reject(beginErr);
        db.run(
          `INSERT INTO cor06r2_probe (modulo, marker, nota) VALUES ('pagamento', ?, 'hold')`,
          [marker],
          (insErr) => {
            if (insErr) {
              db.run('ROLLBACK', () => reject(insErr));
              return;
            }
            setTimeout(() => {
              db.run(
                `UPDATE cor06r2_probe SET nota = 'ok' WHERE marker = ?`,
                [marker],
                (upErr) => {
                  if (upErr) {
                    db.run('ROLLBACK', () => reject(upErr));
                    return;
                  }
                  db.run('COMMIT', (cErr) => (cErr ? reject(cErr) : resolve({ committed: true })));
                }
              );
            }, delayMs);
          }
        );
      });
    });
  });
}

function txCancelamentoRealStyle({ marker }) {
  return new Promise((resolve, reject) => {
    db.serialize(() => {
      db.run('BEGIN IMMEDIATE');
      db.run(
        `INSERT INTO cor06r2_probe (modulo, marker, nota) VALUES ('cancelamento', ?, 'ok')`,
        [marker],
        (err) => {
          if (err) {
            db.run('ROLLBACK');
            return reject(err);
          }
          db.run('COMMIT', (cErr) => (cErr ? reject(cErr) : resolve({ committed: true })));
        }
      );
    });
  });
}

function txCaixaRealStyle({ marker }) {
  return new Promise((resolve, reject) => {
    db.serialize(() => {
      db.run('BEGIN IMMEDIATE', (beginErr) => {
        if (beginErr) return reject(beginErr);
        db.run(
          `INSERT INTO cor06r2_probe (modulo, marker, nota) VALUES ('caixa', ?, 'ok')`,
          [marker],
          (err) => {
            if (err) {
              db.run('ROLLBACK', () => reject(err));
              return;
            }
            db.run('COMMIT', (cErr) => (cErr ? reject(cErr) : resolve({ committed: true })));
          }
        );
      });
    });
  });
}

describe('COR-06-R2 — autoridade estrutural', () => {
  before(async () => {
    await waitDbReady();
    await sleep(1200);
    await run('PRAGMA foreign_keys = OFF');
    await run(
      `INSERT OR IGNORE INTO produtos (
         id, nome, preco_venda, preco_compra, estoque_atual,
         saldo_fiscal, saldo_nao_fiscal, controla_estoque, item_fiscal
       ) VALUES (1, 'AUD COR06-R2', 40, 10, 100, 100, 0, 1, 1)`
    );
    await run(
      `UPDATE produtos SET preco_venda=40, estoque_atual=100,
       saldo_fiscal=100, saldo_nao_fiscal=0, controla_estoque=1, item_fiscal=1
       WHERE id=1`
    );
    await run(`
      CREATE TABLE IF NOT EXISTS cor06r2_probe (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        modulo TEXT NOT NULL,
        marker TEXT NOT NULL UNIQUE,
        nota TEXT
      )
    `);
    await run('DELETE FROM cor06r2_probe WHERE id IS NOT NULL');
  });

  it('API pública não expõe originais nem restore arbitrário', () => {
    const auth = obterAutoridade(db);
    assert.ok(auth.installed);
    assert.equal(auth.originais, undefined);
    assert.equal(auth.restaurarContextoTx, undefined);
    assert.equal(auth.politicaHandles, 'A_SINGLETON_ONLY');
    const internal = obterAutoridadeInterna(db);
    assert.ok(internal);
    assert.ok(internal._originaisForTests);
  });

  it('classifySql trata comentários de bloco e linha', () => {
    assert.equal(classifySql('BEGIN /*x*/ IMMEDIATE'), 'BEGIN');
    assert.equal(classifySql('-- c\nBEGIN IMMEDIATE'), 'BEGIN');
    assert.equal(classifySql('COMMIT -- fim'), 'COMMIT');
  });

  it('exec batch transacional é rejeitado', async () => {
    await assert.rejects(
      () => new Promise((resolve, reject) => {
        db.exec('BEGIN; SELECT 1; COMMIT;', (err) => (err ? reject(err) : resolve()));
      }),
      (err) => err.code === CODIGOS.EXEC_BATCH
    );
  });

  it('A BEGIN e B DML sem ALS — B não vê linhas da TX aberta de A', async () => {
    const markerA = `tick-a-${Date.now()}`;
    const markerB = `tick-b-${Date.now()}`;
    let releaseHold;
    const held = new Promise((r) => { releaseHold = r; });

    const ownerTx = new Promise((resolve, reject) => {
      db.serialize(() => {
        db.run('BEGIN IMMEDIATE', (err) => {
          if (err) return reject(err);
          db.run(
            `INSERT INTO cor06r2_probe (modulo, marker, nota) VALUES ('owner', ?, 'pending')`,
            [markerA],
            (insErr) => {
              if (insErr) return reject(insErr);
              releaseHold();
              setTimeout(() => {
                db.run(
                  `UPDATE cor06r2_probe SET nota = 'ok' WHERE marker = ?`,
                  [markerA],
                  (upErr) => {
                    if (upErr) return reject(upErr);
                    db.run('COMMIT', (cErr) => (cErr ? reject(cErr) : resolve()));
                  }
                );
              }, 60);
            }
          );
        });
      });
    });

    await held;
    let alienDone = false;
    db.run(
      `INSERT INTO cor06r2_probe (modulo, marker, nota) VALUES ('alien', ?, 'after')`,
      [markerB],
      () => { alienDone = true; }
    );
    await sleep(25);
    assert.equal(alienDone, false, 'INSERT alienígena não deve completar durante TX alheia');

    await ownerTx;
    await sleep(40);
    assert.equal(alienDone, true);
    const a = await get('SELECT nota FROM cor06r2_probe WHERE marker = ?', [markerA]);
    assert.equal(a.nota, 'ok');
  });

  it('await BEGIN sem restore manual (withSqliteTransaction) não deadlocka', async () => {
    const marker = `await-${Date.now()}`;
    await withImmediateSqliteTransaction(db, async () => {
      await run(
        `INSERT INTO cor06r2_probe (modulo, marker, nota) VALUES ('withTx', ?, 'ok')`,
        [marker]
      );
    });
    const row = await get('SELECT nota FROM cor06r2_probe WHERE marker = ?', [marker]);
    assert.equal(row.nota, 'ok');
    assert.equal(obterAutoridade(db).isTxHeld(), false);
  });

  it('SEQ-02 × harness pagamento real (serialize)', async () => {
    const chave = `r2-pag-${Date.now()}`;
    const marker = `pag-${Date.now()}`;
    const [seq, pag] = await Promise.all([
      persistSequencial(chave),
      txPagamentoRealStyle({ marker })
    ]);
    assert.equal(seq.statusCode, 200, JSON.stringify(seq.body));
    assert.equal(pag.committed, true);
    const venda = await get('SELECT status FROM vendas WHERE idempotency_key = ?', [chave]);
    assert.equal(venda.status, STATUS_AGUARDANDO);
    const probe = await get('SELECT nota FROM cor06r2_probe WHERE marker = ?', [marker]);
    assert.equal(probe.nota, 'ok');
  });

  it('SEQ-02 × harness cancelamento real', async () => {
    const chave = `r2-can-${Date.now()}`;
    const marker = `can-${Date.now()}`;
    const [seq, can] = await Promise.all([
      persistSequencial(chave),
      txCancelamentoRealStyle({ marker })
    ]);
    assert.equal(seq.statusCode, 200);
    assert.equal(can.committed, true);
  });

  it('SEQ-02 × harness caixa real', async () => {
    const chave = `r2-cx-${Date.now()}`;
    const marker = `cx-${Date.now()}`;
    const [seq, cx] = await Promise.all([
      persistSequencial(chave),
      txCaixaRealStyle({ marker })
    ]);
    assert.equal(seq.statusCode, 200);
    assert.equal(cx.committed, true);
  });

  it('VendaFinanceiroService real × SEQ-02 (gerenciarTransacao)', async () => {
    const chave = `r2-fin-${Date.now()}`;
    const seq = await persistSequencial(chave);
    assert.equal(seq.statusCode, 200);
    const vendaId = seq.body.id || seq.body.venda_id;
    // Cancela lançamentos (pode ser 0 linhas) sob withImmediateSqliteTransaction real do serviço
    const resultado = await VendaFinanceiroService.cancelarFinanceiroVenda(vendaId, {
      observacao: 'COR-06-R2 teste isolado'
    });
    assert.ok(resultado);
    assert.equal(obterAutoridade(db).isTxHeld(), false);
  });

  it('Estoque executarEmTransacao real × SEQ-02', async () => {
    const chave = `r2-est-${Date.now()}`;
    const marker = `est-${Date.now()}`;
    const [seq, est] = await Promise.all([
      persistSequencial(chave),
      executarEmTransacao(async (conn) => {
        await new Promise((resolve, reject) => {
          conn.run(
            `INSERT INTO cor06r2_probe (modulo, marker, nota) VALUES ('estoque', ?, 'ok')`,
            [marker],
            (err) => (err ? reject(err) : resolve())
          );
        });
        return true;
      })
    ]);
    assert.equal(seq.statusCode, 200);
    assert.equal(est, true);
    const probe = await get('SELECT nota FROM cor06r2_probe WHERE marker = ?', [marker]);
    assert.equal(probe.nota, 'ok');
  });

  it('statement prepare antes / run durante TX respeita dono', async () => {
    const marker = `stmt-${Date.now()}`;
    const stmt = db.prepare(
      `INSERT INTO cor06r2_probe (modulo, marker, nota) VALUES ('stmt', ?, 'ok')`
    );
    await withImmediateSqliteTransaction(db, async () => {
      await new Promise((resolve, reject) => {
        stmt.run([marker], (err) => (err ? reject(err) : resolve()));
      });
    });
    await new Promise((resolve) => stmt.finalize(() => resolve()));
    const row = await get('SELECT nota FROM cor06r2_probe WHERE marker = ?', [marker]);
    assert.equal(row.nota, 'ok');
  });
});
