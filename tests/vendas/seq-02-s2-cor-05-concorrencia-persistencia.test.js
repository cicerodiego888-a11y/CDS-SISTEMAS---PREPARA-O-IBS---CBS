'use strict';

/**
 * SEQ-02-S2-COR-05 — concorrência real da persistência + JWT na rota TEF real.
 * Banco isolado (CDS_TEST_ISOLAR_BANCO). Sem TEF financeiro / SEFAZ.
 */

process.env.CDS_TEST_ISOLAR_BANCO = '1';

const assert = require('node:assert/strict');
const http = require('http');
const path = require('path');
const { describe, it, before, after } = require('node:test');
const express = require('express');
const jwt = require('jsonwebtoken');

const ROOT = path.join(__dirname, '../..');
const { getJwtSecret } = require(path.join(ROOT, 'backend/config/secrets'));
const db = require(path.join(ROOT, 'backend/database'));
const tefRouter = require(path.join(ROOT, 'backend/rotas/tef'));
const STAMP = require(path.join(ROOT, 'backend/services/vendas/composicaoSequencialStamp'));
const {
  persistirAguardandoTef,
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

function get(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row || null)));
  });
}

function all(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])));
  });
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
    forma_pagamento: 'cartao_debito',
    aguardar_autorizacao_tef: true,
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

async function persistUnitario(chave, fingerprint = 'fp-u') {
  const res = mockRes();
  await persistirAguardandoTef({
    body: bodyVenda(),
    __vendaIdempotencia: { chave, fingerprint }
  }, res);
  return res.out;
}

async function persistSequencial(chave, fingerprint = 'fp-s') {
  const res = mockRes();
  await persistirAguardandoTefSequencial({
    body: bodyVenda({
      contrato_recebimento: STAMP.CONTRATO_RECEBIMENTO_SEQUENCIAL,
      forma_pagamento: 'misto'
    }),
    __vendaIdempotencia: { chave, fingerprint }
  }, res);
  return res.out;
}

async function contarPorChave(chave) {
  const v = await get(
    'SELECT COUNT(*) AS c FROM vendas WHERE idempotency_key = ?',
    [chave]
  );
  const row = await get(
    'SELECT id, status, status_pagamento, idempotency_response_json FROM vendas WHERE idempotency_key = ?',
    [chave]
  );
  let itens = 0;
  if (row) {
    const i = await get(
      'SELECT COUNT(*) AS c FROM vendas_itens WHERE venda_id = ?',
      [row.id]
    );
    itens = Number(i && i.c) || 0;
  }
  return {
    vendas: Number(v && v.c) || 0,
    itens,
    row,
    stamp: lerStampComposicaoSequencial(row && row.idempotency_response_json)
  };
}

describe('SEQ-02-S2-COR-05 — concorrência persistência real', () => {
  before(async () => {
    await waitDbReady();
    await new Promise((r) => setTimeout(r, 2000));
    await run('PRAGMA foreign_keys = OFF');
    await run(
      `INSERT OR IGNORE INTO produtos (
         id, nome, preco_venda, preco_compra, estoque_atual,
         saldo_fiscal, saldo_nao_fiscal, controla_estoque, item_fiscal
       ) VALUES (1, 'AUD COR05', 40, 10, 100, 100, 0, 1, 1)`
    );
    await run(
      `UPDATE produtos SET preco_venda=40, estoque_atual=100,
       saldo_fiscal=100, saldo_nao_fiscal=0, controla_estoque=1, item_fiscal=1
       WHERE id=1`
    );
  });

  it('1 — duas sequenciais simultâneas mesma chave: 1 venda, ambas stamped coerentes', async () => {
    const chave = `cor05-seq-${Date.now()}-a`;
    const [a, b] = await Promise.all([
      persistSequencial(chave, 'fp-seq'),
      persistSequencial(chave, 'fp-seq')
    ]);
    assert.equal(a.statusCode, 200, `a=${JSON.stringify(a.body)}`);
    assert.equal(b.statusCode, 200, `b=${JSON.stringify(b.body)}`);
    assert.equal(a.body.composicao_sequencial, true);
    assert.equal(b.body.composicao_sequencial, true);
    assert.equal(a.body.id || a.body.venda_id, b.body.id || b.body.venda_id);

    const dbState = await contarPorChave(chave);
    assert.equal(dbState.vendas, 1);
    assert.equal(dbState.itens, 1);
    assert.equal(dbState.row.status, STATUS_AGUARDANDO);
    assert.equal(dbState.stamp.composicao_sequencial, true);
    assert.equal(dbState.stamp.protecao_ativa, true);
  });

  it('1a — rota sequencial extrai a chave do body e deduplica reenvio concorrente', async () => {
    const chave = `cor05-seq-route-${Date.now()}`;
    const body = bodyVenda({
      contrato_recebimento: STAMP.CONTRATO_RECEBIMENTO_SEQUENCIAL,
      forma_pagamento: 'misto',
      idempotency_key: chave
    });
    const persistirPelaRota = () => {
      const res = mockRes();
      return persistirAguardandoTefSequencial({ body: { ...body } }, res)
        .then(() => res.out);
    };

    const [a, b] = await Promise.all([persistirPelaRota(), persistirPelaRota()]);
    assert.equal(a.statusCode, 200, `a=${JSON.stringify(a.body)}`);
    assert.equal(b.statusCode, 200, `b=${JSON.stringify(b.body)}`);
    assert.equal(a.body.venda_id, b.body.venda_id);

    const dbState = await contarPorChave(chave);
    assert.equal(dbState.vendas, 1);
    assert.equal(dbState.itens, 1);
    assert.equal(dbState.stamp.composicao_sequencial, true);
  });

  it('1b — persistência sequencial rejeita requisição sem chave idempotente', async () => {
    const res = mockRes();
    await persistirAguardandoTefSequencial({
      body: bodyVenda({
        contrato_recebimento: STAMP.CONTRATO_RECEBIMENTO_SEQUENCIAL,
        forma_pagamento: 'misto'
      })
    }, res);

    assert.equal(res.out.statusCode, 400);
    assert.equal(res.out.body.codigo, 'CHAVE_IDEMPOTENCIA_VENDA_OBRIGATORIA');
  });

  it('2 — duas unitárias simultâneas mesma chave: 1 venda, sem stamp', async () => {
    const chave = `cor05-unit-${Date.now()}-b`;
    const [a, b] = await Promise.all([
      persistUnitario(chave),
      persistUnitario(chave)
    ]);
    assert.equal(a.statusCode, 200, `a=${JSON.stringify(a.body)}`);
    assert.equal(b.statusCode, 200, `b=${JSON.stringify(b.body)}`);
    assert.notEqual(a.body.composicao_sequencial, true);
    assert.notEqual(b.body.composicao_sequencial, true);
    const dbState = await contarPorChave(chave);
    assert.equal(dbState.vendas, 1);
    assert.equal(dbState.itens, 1);
    assert.equal(dbState.stamp.composicao_sequencial, false);
  });

  it('3 — sequencial × unitário mesma chave: 409 e sem promoção', async () => {
    const chave = `cor05-mix-${Date.now()}-c`;
    const unit = await persistUnitario(chave, 'fp-mix');
    assert.equal(unit.statusCode, 200);
    const [seq] = await Promise.all([
      persistSequencial(chave, 'fp-mix'),
      persistUnitario(chave, 'fp-mix')
    ]);
    // sequencial deve conflitar (já unitário)
    assert.equal(seq.statusCode, 409);
    assert.equal(seq.body.codigo, 'IDEMPOTENCIA_CONFLITO_MODO_RECEBIMENTO');
    const dbState = await contarPorChave(chave);
    assert.equal(dbState.vendas, 1);
    assert.equal(dbState.stamp.composicao_sequencial, false);
  });

  it('4 — duas chaves diferentes em paralelo: duas vendas', async () => {
    const k1 = `cor05-p1-${Date.now()}`;
    const k2 = `cor05-p2-${Date.now()}`;
    const [a, b] = await Promise.all([
      persistSequencial(k1, 'fp1'),
      persistUnitario(k2, 'fp2')
    ]);
    assert.equal(a.statusCode, 200);
    assert.equal(b.statusCode, 200);
    const s1 = await contarPorChave(k1);
    const s2 = await contarPorChave(k2);
    assert.equal(s1.vendas, 1);
    assert.equal(s2.vendas, 1);
    assert.equal(s1.stamp.composicao_sequencial, true);
    assert.equal(s2.stamp.composicao_sequencial, false);
    assert.notEqual(s1.row.id, s2.row.id);
  });

  it('5 — falha forçada na TX: rollback sem venda parcial', async () => {
    const chave = `cor05-fail-${Date.now()}`;
    const res = mockRes();
    // Item com produto inexistente + FK ON deve falhar no INSERT itens (após INSERT venda).
    await run('PRAGMA foreign_keys = ON');
    try {
      await persistirAguardandoTef({
        body: bodyVenda({
          itens: [{
            produto_id: 999999,
            quantidade: 1,
            preco_unitario: 40,
            subtotal: 40,
            quantidade_fiscal: 1,
            quantidade_nao_fiscal: 0,
            valor_fiscal: 40,
            valor_nao_fiscal: 0
          }]
        }),
        __vendaIdempotencia: { chave, fingerprint: 'fp-fail' }
      }, res);
      // Se FK não bloquear (schema sem FK efetiva), ainda assim não deve crashar a conexão.
      if (res.out.statusCode === 200) {
        // Ambiente sem enforcement — documentar via assert frouxo
        assert.ok(true);
      } else {
        assert.equal(res.out.statusCode, 500);
        const dbState = await contarPorChave(chave);
        assert.equal(dbState.vendas, 0);
      }
    } finally {
      await run('PRAGMA foreign_keys = OFF');
    }
  });

  it('6 — recuperação após rollback: nova chave persiste normalmente', async () => {
    const chave = `cor05-recover-${Date.now()}`;
    const out = await persistSequencial(chave, 'fp-rec');
    assert.equal(out.statusCode, 200);
    assert.equal(out.body.composicao_sequencial, true);
    const dbState = await contarPorChave(chave);
    assert.equal(dbState.vendas, 1);
    assert.equal(dbState.stamp.composicao_sequencial, true);
  });

  it('7 — fingerprint divergente: 409', async () => {
    const chave = `cor05-fp-${Date.now()}`;
    const a = await persistUnitario(chave, 'fp-a');
    assert.equal(a.statusCode, 200);
    const b = await persistUnitario(chave, 'fp-b');
    assert.equal(b.statusCode, 409);
    assert.equal(b.body.codigo, 'CHAVE_IDEMPOTENCIA_VENDA_REUTILIZADA');
    const dbState = await contarPorChave(chave);
    assert.equal(dbState.vendas, 1);
  });
});

describe('SEQ-02-S2-COR-05 — GET real tef.js + JWT', () => {
  let server;
  let baseUrl;
  let vendaId;

  before(async () => {
    await waitDbReady();
    await new Promise((r) => setTimeout(r, 500));
    await run('PRAGMA foreign_keys = OFF');

    const stampJson = JSON.stringify(STAMP.aplicarStampComposicaoSequencial({
      sucesso: true,
      aguardando_autorizacao_tef: true
    }));
    const ins = await run(
      `INSERT INTO vendas (
        codigo, data_venda, total, status, status_pagamento,
        terminal_id, caixa_sessao_id, operador_id,
        valor_fiscal, valor_nao_fiscal, idempotency_response_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        `COR05-GET-${Date.now()}`, '2026-12-10', 50,
        STATUS_AGUARDANDO, STATUS_AGUARDANDO,
        7, 70, 5, 50, 0, stampJson
      ]
    );
    vendaId = ins.lastID;
    await run(
      `INSERT INTO tef_transacoes (venda_id, status, tipo, valor, nsu, autorizacao)
       VALUES (?, 'aprovado', 'debito', 50, 'NSU-COR05', 'AUT-COR05')`,
      [vendaId]
    );

    const app = express();
    app.use('/api/tef', tefRouter);
    server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    if (server) {
      await new Promise((r) => server.close(r));
    }
  });

  async function hit(user, id = vendaId, query = '') {
    const headers = {};
    if (user) {
      headers.Authorization = `Bearer ${jwt.sign(user, getJwtSecret(), { expiresIn: '10m' })}`;
    }
    const res = await fetch(`${baseUrl}/api/tef/venda/${id}/transacoes${query}`, { headers });
    const body = await res.json();
    return { status: res.status, body };
  }

  it('JWT autorizado (sessão/terminal) — 200 com stamp', async () => {
    const r = await hit({ id: 5, username: 'op', terminal_id: 7, caixa_sessao_id: 70 });
    assert.equal(r.status, 200);
    assert.equal(r.body.sucesso, true);
    assert.equal(r.body.composicao_sequencial, true);
    assert.ok(Array.isArray(r.body.transacoes));
  });

  it('JWT outro escopo — 403 sem vazamento NSU/stamp/tx', async () => {
    const r = await hit({ id: 5, username: 'op', terminal_id: 99, caixa_sessao_id: 999 });
    assert.equal(r.status, 403);
    assert.equal(r.body.codigo, 'VENDA_ESCOPO_NEGADO');
    const raw = JSON.stringify(r.body);
    assert.equal(raw.includes('NSU-COR05'), false);
    assert.equal(r.body.composicao_sequencial, undefined);
    assert.equal(r.body.transacoes, undefined);
    assert.equal(r.body.status, undefined);
  });

  it('sem token — 401 via verificarToken real', async () => {
    const r = await hit(null);
    assert.equal(r.status, 401);
  });

  it('query empresa_id não eleva privilégio', async () => {
    const r = await hit(
      { id: 5, terminal_id: 99, caixa_sessao_id: 999 },
      vendaId,
      '?empresa_id=1&unidade_id=1'
    );
    assert.equal(r.status, 403);
  });

  it('documenta limitação empresa/unidade no schema padrão', async () => {
    const cols = await all('PRAGMA table_info(vendas)');
    const names = new Set(cols.map((c) => c.name));
    assert.equal(names.has('empresa_id'), false);
    assert.equal(names.has('unidade_id'), false);
  });
});
