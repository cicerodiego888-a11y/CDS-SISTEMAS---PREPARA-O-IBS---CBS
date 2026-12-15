'use strict';

process.env.CDS_TEST_ISOLAR_BANCO = '1';

const assert = require('node:assert/strict');
const path = require('node:path');
const { test, before, beforeEach } = require('node:test');

const ROOT = path.join(__dirname, '../..');
const db = require(path.join(ROOT, 'backend/database'));
const {
  confirmarFechamentoMultiTefSequencial,
  recomporComposicaoFiscalSequencial
} = require(path.join(ROOT, 'backend/services/vendas/VendaAguardandoTefService'));
const Stamp = require(path.join(ROOT, 'backend/services/vendas/composicaoSequencialStamp'));
const Seq = require(path.join(ROOT, 'frontend/pdv/js/pdvPagamentoSequencial'));

function waitReady() {
  return new Promise((resolve, reject) => {
    db.whenReady((error) => error ? reject(error) : resolve());
  });
}

function run(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function onRun(error) {
      if (error) reject(error);
      else resolve({ lastID: this.lastID, changes: this.changes });
    });
  });
}

function get(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (error, row) => error ? reject(error) : resolve(row || null));
  });
}

function all(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (error, rows) => error ? reject(error) : resolve(rows || []));
  });
}

function mockResponse() {
  return {
    statusCode: null,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; }
  };
}

async function criarVendaSequencial(total, dinheiro, transacoes) {
  const stampBase = Stamp.aplicarStampComposicaoSequencial({
    sucesso: true,
    composicao_sequencial_recebimentos_dinheiro: dinheiro,
    composicao_sequencial_recebimentos_dinheiro_historico: {},
    composicao_sequencial_valida: true,
    composicao_sequencial_hash: `hash-s3-${Date.now()}`
  });
  const venda = await run(
    `INSERT INTO vendas (
       codigo, data_venda, total, desconto, forma_pagamento, status,
       status_pagamento, status_venda, cancelada, tef_transacao_id,
       valor_fiscal, valor_nao_fiscal, caixa_sessao_id, idempotency_response_json
     ) VALUES (?, DATE('now'), ?, 0, 'misto',
       'aguardando_pagamento', 'aguardando_pagamento', 'ABERTA', 0, NULL,
       ?, ?, 1, ?)`,
    [
      `S3-${Date.now()}-${Math.random()}`,
      total,
      total,
      0,
      JSON.stringify(stampBase)
    ]
  );
  for (const item of transacoes) {
    await run(
      `INSERT INTO tef_transacoes (
         venda_id, tipo, valor, parcelas, status, provedor, nsu, autorizacao,
         bandeira, adquirente, comprovante_cliente, comprovante_estabelecimento,
         idempotency_key
       ) VALUES (?, ?, ?, ?, ?, 'TESTE_ISOLADO', ?, ?, ?, ?, ?, ?, ?)`,
      [
        venda.lastID,
        item.tipo,
        item.valor,
        item.parcelas || 1,
        item.status,
        item.nsu || null,
        item.autorizacao || null,
        item.bandeira || (item.tipo === 'cartao_debito' ? 'Visa' : null),
        item.adquirente || (item.tipo === 'cartao_debito' ? 'Userede' : null),
        item.comprovante_cliente || null,
        item.comprovante_estabelecimento || null,
        item.idempotency_key || `s3-key-${venda.lastID}-${item.tipo}-${item.valor}-${Math.random()}`
      ]
    );
  }
  return venda.lastID;
}

function reqSequencial(vendaId, body = {}) {
  return {
    params: { id: String(vendaId) },
    body: { sequencial: true, confirmacao_multi_tef: true, ...body },
    caixaSessaoId: 1,
    operadorId: null,
    terminalId: null
  };
}

async function adicionarItemVendaIsolado(vendaId, total = 25) {
  const produto = await run(
    `INSERT INTO produtos (codigo,nome,preco_venda,estoque_atual,saldo_fiscal,controla_estoque)
     VALUES (?, ?, ?, 5, 5, 1)`,
    [`REC-${vendaId}-${Date.now()}`, `Produto recuperação venda ${vendaId}`, total]
  );
  await run(
    `INSERT INTO vendas_itens (
       venda_id,produto_id,quantidade,preco_unitario,preco_unitario_interno,
       subtotal,item_fiscal,quantidade_fiscal,quantidade_nao_fiscal,
       valor_fiscal,valor_nao_fiscal,controla_estoque
     ) VALUES (?, ?, 1, ?, ?, ?, 1, 1, 0, ?, 0, 1)`,
    [vendaId, produto.lastID, total, total, total, total]
  );
}

before(async () => {
  await waitReady();
});

beforeEach(async () => {
  await run('PRAGMA foreign_keys=OFF');
  await run('DROP TRIGGER IF EXISTS fail_recovery_receipt');
  await run('DROP TRIGGER IF EXISTS fail_recovery_payment');
  await run('DROP TRIGGER IF EXISTS fail_recovery_snapshot');
});

test('S3 máquina aceita composição dinheiro + PIX + débito + crédito', () => {
  const seq = Seq.criar({ totalVenda: 100 });
  seq.iniciar();
  seq.escolherForma('dinheiro');
  seq.informarValor(25);
  seq.escolherForma('pix_tef');
  seq.informarValor(25);
  seq.registrarEletronicoAprovado({
    forma: 'pix_tef',
    valor: 25,
    tef_transacao_id: 1,
    idempotency_key: 's3-pix'
  });
  seq.escolherForma('cartao_debito');
  seq.informarValor(25);
  seq.registrarEletronicoAprovado({
    forma: 'cartao_debito',
    valor: 25,
    tef_transacao_id: 2,
    idempotency_key: 's3-debito'
  });
  seq.escolherForma('cartao_credito');
  seq.informarValor(25);
  seq.registrarEletronicoAprovado({
    forma: 'cartao_credito',
    valor: 25,
    parcelas: 12,
    tef_transacao_id: 3,
    idempotency_key: 's3-credito'
  });
  const visao = seq.visao();
  assert.equal(visao.valorEmAberto, 0);
  assert.equal(visao.operacoesConfirmadas.length, 4);
  assert.equal(visao.aguardandoConfirmacaoMultiTef, true);
  assert.equal(visao.podeConfirmarFechamentoMultiTef, true);
});

test('S3 servidor fecha dinheiro + PIX + débito + crédito uma única vez', async () => {
  const vendaId = await criarVendaSequencial(
    100,
    [{ idempotency_key: 'cash-1', valor: 25 }],
    [
      { tipo: 'pix_tef', valor: 25, status: 'aprovado', nsu: 'PIX1' },
      { tipo: 'cartao_debito', valor: 25, status: 'aprovado', nsu: 'DEB1' },
      { tipo: 'cartao_credito', valor: 25, status: 'aprovado', nsu: 'CRE1', parcelas: 12 }
    ]
  );
  const res = mockResponse();
  await confirmarFechamentoMultiTefSequencial(
    reqSequencial(vendaId),
    res,
    { emitirFiscalSeSolicitado: async () => ({ success: true }) }
  );
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(res.body.status_pagamento, 'quitada');
  assert.equal(res.body.composicao_sequencial_confirmada, true);

  const venda = await get(
    'SELECT status,status_pagamento,tef_transacao_id FROM vendas WHERE id=?',
    [vendaId]
  );
  assert.equal(venda.status, 'concluida');
  assert.equal(venda.status_pagamento, 'quitada');

  const pagamentos = await all(
    'SELECT forma_pagamento,valor,tef_transacao_id FROM venda_pagamentos WHERE venda_id=? ORDER BY id',
    [vendaId]
  );
  assert.equal(pagamentos.length, 4);
  assert.equal(pagamentos.filter((p) => p.forma_pagamento === 'dinheiro').length, 1);

  const receipts = await all(
    'SELECT forma_pagamento,valor,tef_transacao_id FROM venda_recebimentos WHERE venda_id=? ORDER BY id',
    [vendaId]
  );
  assert.equal(receipts.length, 4);
});

test('S3 repetição da confirmação final é idempotente e não duplica pagamentos', async () => {
  const vendaId = await criarVendaSequencial(
    50,
    [{ idempotency_key: 'cash-2', valor: 25 }],
    [{ tipo: 'pix_tef', valor: 25, status: 'aprovado', nsu: 'PIX2' }]
  );
  const req = reqSequencial(vendaId);
  const first = mockResponse();
  await confirmarFechamentoMultiTefSequencial(req, first);
  assert.equal(first.statusCode, 200);
  const second = mockResponse();
  await confirmarFechamentoMultiTefSequencial(req, second);
  assert.equal(second.statusCode, 200);
  assert.equal(second.body.ja_confirmada, true);
  const countPayments = await get(
    'SELECT COUNT(*) AS c FROM venda_pagamentos WHERE venda_id=?',
    [vendaId]
  );
  assert.equal(Number(countPayments.c), 2);
});

test('S3 ignora recusa intermediária quando saldo aprovado já fecha o total', async () => {
  const vendaId = await criarVendaSequencial(
    50,
    [{ idempotency_key: 'cash-3', valor: 25 }],
    [
      { tipo: 'pix_tef', valor: 25, status: 'aprovado', nsu: 'PIX3' },
      { tipo: 'cartao_debito', valor: 25, status: 'negado', nsu: null }
    ]
  );
  const res = mockResponse();
  await confirmarFechamentoMultiTefSequencial(reqSequencial(vendaId), res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.status, 'concluida');
  assert.equal(res.body.composicao_sequencial_confirmada, true);
  const venda = await get(
    'SELECT status,status_pagamento FROM vendas WHERE id=?',
    [vendaId]
  );
  assert.equal(venda.status, 'concluida');
  assert.equal(venda.status_pagamento, 'quitada');
});

test('S3 não fecha se só houver recusa e o saldo aprovado não cobre o total', async () => {
  const vendaId = await criarVendaSequencial(
    50,
    [{ idempotency_key: 'cash-3b', valor: 10 }],
    [
      { tipo: 'cartao_debito', valor: 25, status: 'negado', nsu: null }
    ]
  );
  const res = mockResponse();
  await confirmarFechamentoMultiTefSequencial(reqSequencial(vendaId), res);
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.codigo, 'SEQ_COMPOSICAO_SALDO_PENDENTE');
  const venda = await get(
    'SELECT status,status_pagamento FROM vendas WHERE id=?',
    [vendaId]
  );
  assert.equal(venda.status, 'aguardando_pagamento');
});

test('S3 bloqueia inconclusivo e não inicia fechamento', async () => {
  const vendaId = await criarVendaSequencial(
    50,
    [{ idempotency_key: 'cash-4', valor: 25 }],
    [{ tipo: 'cartao_credito', valor: 25, status: 'pendente', parcelas: 6 }]
  );
  const res = mockResponse();
  await confirmarFechamentoMultiTefSequencial(reqSequencial(vendaId), res);
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.codigo, 'SEQ_TEF_INCONCLUSIVO');
});

test('S3 rejeita composição cujo saldo não fecha o total', async () => {
  const vendaId = await criarVendaSequencial(
    100,
    [{ idempotency_key: 'cash-5', valor: 25 }],
    [{ tipo: 'pix_tef', valor: 25, status: 'aprovado' }]
  );
  const res = mockResponse();
  await confirmarFechamentoMultiTefSequencial(reqSequencial(vendaId), res);
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.codigo, 'SEQ_COMPOSICAO_SALDO_PENDENTE');
});

test('S3 duas confirmações concorrentes terminam uma única vez', async () => {
  const vendaId = await criarVendaSequencial(
    100,
    [{ idempotency_key: 'cash-6', valor: 25 }],
    [
      { tipo: 'pix_tef', valor: 25, status: 'aprovado' },
      { tipo: 'cartao_debito', valor: 25, status: 'aprovado' },
      { tipo: 'cartao_credito', valor: 25, status: 'aprovado', parcelas: 3 }
    ]
  );
  const first = mockResponse();
  const second = mockResponse();
  await Promise.all([
    confirmarFechamentoMultiTefSequencial(reqSequencial(vendaId), first),
    confirmarFechamentoMultiTefSequencial(reqSequencial(vendaId), second)
  ]);
  assert.ok([first.statusCode, second.statusCode].every((code) => code === 200));
  const count = await get(
    'SELECT COUNT(*) AS c FROM venda_pagamentos WHERE venda_id=?',
    [vendaId]
  );
  assert.equal(Number(count.c), 4);
});

test('S3 crédito parcelas 1 a 12 permanece persistido na transação TEF', async () => {
  for (let parcelas = 1; parcelas <= 12; parcelas += 1) {
    const vendaId = await criarVendaSequencial(
      100,
      [{ idempotency_key: `cash-${parcelas}`, valor: 50 }],
      [{
        tipo: 'cartao_credito',
        valor: 50,
        status: 'aprovado',
        parcelas
      }]
    );
    const res = mockResponse();
    await confirmarFechamentoMultiTefSequencial(reqSequencial(vendaId), res);
    assert.equal(res.statusCode, 200);
    const tef = await get(
      'SELECT parcelas FROM tef_transacoes WHERE venda_id=? AND tipo=?',
      [vendaId, 'cartao_credito']
    );
    assert.equal(Number(tef.parcelas), parcelas);
  }
});

test('S3 combina dinheiro, PIX, débito e crédito em cenários de composição', async () => {
  const cenarios = [
    {
      nome: 'dinheiro-pix',
      total: 50,
      dinheiro: 25,
      tefs: [{ tipo: 'pix_tef', valor: 25, status: 'aprovado' }]
    },
    {
      nome: 'dinheiro-debito',
      total: 50,
      dinheiro: 25,
      tefs: [{ tipo: 'cartao_debito', valor: 25, status: 'aprovado' }]
    },
    {
      nome: 'dinheiro-credito',
      total: 50,
      dinheiro: 25,
      tefs: [{ tipo: 'cartao_credito', valor: 25, status: 'aprovado', parcelas: 6 }]
    },
    {
      nome: 'pix-debito-credito',
      total: 75,
      dinheiro: 0,
      tefs: [
        { tipo: 'pix_tef', valor: 25, status: 'aprovado' },
        { tipo: 'cartao_debito', valor: 25, status: 'aprovado' },
        { tipo: 'cartao_credito', valor: 25, status: 'aprovado', parcelas: 10 }
      ]
    }
  ];
  for (const cenario of cenarios) {
    const cash = cenario.dinheiro > 0
      ? [{ idempotency_key: `cash-${cenario.nome}`, valor: cenario.dinheiro }]
      : [];
    const vendaId = await criarVendaSequencial(cenario.total, cash, cenario.tefs);
    const res = mockResponse();
    await confirmarFechamentoMultiTefSequencial(reqSequencial(vendaId), res);
    assert.equal(res.statusCode, 200, `${cenario.nome}: ${JSON.stringify(res.body)}`);
  }
});

test('S3 permite repetir a mesma modalidade em operações independentes', async () => {
  const vendaId = await criarVendaSequencial(
    100,
    [{ idempotency_key: 'cash-repeated', valor: 20 }],
    [
      { tipo: 'cartao_debito', valor: 20, status: 'aprovado', nsu: 'D1' },
      { tipo: 'cartao_debito', valor: 20, status: 'aprovado', nsu: 'D2' },
      { tipo: 'cartao_credito', valor: 20, status: 'aprovado', parcelas: 2 },
      { tipo: 'cartao_credito', valor: 20, status: 'aprovado', parcelas: 4 }
    ]
  );
  const res = mockResponse();
  await confirmarFechamentoMultiTefSequencial(reqSequencial(vendaId), res);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  const pagamentos = await all(
    'SELECT tef_transacao_id FROM venda_pagamentos WHERE venda_id=? AND tef_transacao_id IS NOT NULL',
    [vendaId]
  );
  assert.equal(pagamentos.length, 4);
});

test('RECUPERACAO — rollback restaura venda, snapshot e linhas quando recebimento falha', async () => {
  const vendaId = await criarVendaSequencial(
    25,
    [],
    [{ tipo: 'cartao_debito', valor: 12, status: 'aprovado', nsu: '3282', autorizacao: '211139' }]
  );
  await adicionarItemVendaIsolado(vendaId, 25);
  await run(
    `CREATE TRIGGER fail_recovery_receipt
     BEFORE INSERT ON venda_recebimentos
     WHEN NEW.venda_id = ${vendaId}
     BEGIN SELECT RAISE(ABORT, 'RECUPERACAO_RECEBIMENTO_FALHOU'); END`
  );
  const res = mockResponse();
  await recomporComposicaoFiscalSequencial({
    params: { id: String(vendaId) },
    body: { recebimentos_dinheiro: [] },
    caixaSessaoId: 1,
    caixaId: null,
    terminalId: null,
    operadorId: null
  }, res);
  assert.equal(res.statusCode, 500);

  const venda = await get(
    'SELECT status,status_pagamento,valor_fiscal,valor_nao_fiscal FROM vendas WHERE id=?',
    [vendaId]
  );
  assert.equal(venda.status, 'aguardando_pagamento');
  assert.equal(venda.status_pagamento, 'aguardando_pagamento');
  assert.equal(Number(venda.valor_fiscal), 25);
  assert.equal(Number(venda.valor_nao_fiscal), 0);
  assert.equal((await get('SELECT COUNT(*) c FROM venda_recebimentos WHERE venda_id=?', [vendaId])).c, 0);
  assert.equal((await get('SELECT COUNT(*) c FROM venda_pagamentos WHERE venda_id=?', [vendaId])).c, 0);
});

test('RECUPERACAO — rollback restaura snapshot quando pagamento falha', async () => {
  const vendaId = await criarVendaSequencial(
    25,
    [],
    [{ tipo: 'cartao_debito', valor: 12, status: 'aprovado', nsu: '3282', autorizacao: '211139' }]
  );
  await adicionarItemVendaIsolado(vendaId, 25);
  await run(
    `CREATE TRIGGER fail_recovery_payment
     BEFORE INSERT ON venda_pagamentos
     WHEN NEW.venda_id = ${vendaId}
     BEGIN SELECT RAISE(ABORT, 'RECUPERACAO_PAGAMENTO_FALHOU'); END`
  );
  const before = await get(
    'SELECT idempotency_response_json FROM vendas WHERE id=?',
    [vendaId]
  );
  const res = mockResponse();
  await recomporComposicaoFiscalSequencial({
    params: { id: String(vendaId) },
    body: { recebimentos_dinheiro: [] },
    caixaSessaoId: 1,
    caixaId: null,
    terminalId: null,
    operadorId: null
  }, res);
  assert.equal(res.statusCode, 500);
  const after = await get(
    'SELECT idempotency_response_json FROM vendas WHERE id=?',
    [vendaId]
  );
  assert.equal(after.idempotency_response_json, before.idempotency_response_json);
  assert.equal((await get('SELECT COUNT(*) c FROM venda_recebimentos WHERE venda_id=?', [vendaId])).c, 0);
  assert.equal((await get('SELECT COUNT(*) c FROM venda_pagamentos WHERE venda_id=?', [vendaId])).c, 0);
});

test('RECUPERACAO — rollback restaura todas as tabelas quando snapshot falha', async () => {
  const vendaId = await criarVendaSequencial(
    25,
    [],
    [{ tipo: 'cartao_debito', valor: 12, status: 'aprovado', nsu: '3282', autorizacao: '211139' }]
  );
  await run(
    `CREATE TRIGGER fail_recovery_snapshot
     BEFORE UPDATE OF idempotency_response_json ON vendas
     WHEN NEW.id = ${vendaId}
     BEGIN SELECT RAISE(ABORT, 'RECUPERACAO_SNAPSHOT_FALHOU'); END`
  );
  const res = mockResponse();
  await recomporComposicaoFiscalSequencial({
    params: { id: String(vendaId) },
    body: { recebimentos_dinheiro: [] },
    caixaSessaoId: 1,
    caixaId: null,
    terminalId: null,
    operadorId: null
  }, res);
  assert.equal(res.statusCode, 500);
  assert.equal((await get('SELECT COUNT(*) c FROM venda_recebimentos WHERE venda_id=?', [vendaId])).c, 0);
  assert.equal((await get('SELECT COUNT(*) c FROM venda_pagamentos WHERE venda_id=?', [vendaId])).c, 0);
});

test('RECUPERACAO — concorrência repetida não duplica pagamento nem recebe', async () => {
  const vendaId = await criarVendaSequencial(
    25,
    [],
    [{ tipo: 'cartao_debito', valor: 12, status: 'aprovado', nsu: '3282', autorizacao: '211139' }]
  );
  await adicionarItemVendaIsolado(vendaId, 25);
  const req = {
    params: { id: String(vendaId) },
    body: { recebimentos_dinheiro: [] },
    caixaSessaoId: 1,
    caixaId: null,
    terminalId: null,
    operadorId: null
  };
  const first = mockResponse();
  const second = mockResponse();
  await Promise.all([
    recomporComposicaoFiscalSequencial(req, first),
    recomporComposicaoFiscalSequencial(req, second)
  ]);
  assert.ok([first.statusCode, second.statusCode].includes(200));
  assert.equal((await get('SELECT COUNT(*) c FROM venda_recebimentos WHERE venda_id=?', [vendaId])).c, 1);
  assert.equal((await get('SELECT COUNT(*) c FROM venda_pagamentos WHERE venda_id=?', [vendaId])).c, 1);
});

test('RECUPERACAO — duas aprovadas preservam NSU/autorização/modalidade/valor', async () => {
  const vendaId = await criarVendaSequencial(
    25,
    [],
    [
      { tipo: 'cartao_debito', valor: 7, status: 'aprovado', nsu: 'NSU1', autorizacao: 'AUT1' },
      { tipo: 'cartao_debito', valor: 5, status: 'aprovado', nsu: 'NSU2', autorizacao: 'AUT2' }
    ]
  );
  await adicionarItemVendaIsolado(vendaId, 25);
  const res = mockResponse();
  await recomporComposicaoFiscalSequencial({
    params: { id: String(vendaId) },
    body: { recebimentos_dinheiro: [] },
    caixaSessaoId: 1,
    caixaId: null,
    terminalId: null,
    operadorId: null
  }, res);
  assert.equal(res.statusCode, 200);
  const pagamentos = await all(
    'SELECT forma_pagamento,valor,tef_nsu,tef_autorizacao,tef_adquirente FROM venda_pagamentos WHERE venda_id=? ORDER BY id',
    [vendaId]
  );
  assert.equal(pagamentos.length, 2);
  assert.deepEqual(pagamentos.map((p) => [p.forma_pagamento, Number(p.valor), p.tef_nsu, p.tef_autorizacao]), [
    ['cartao_debito', 7, 'NSU1', 'AUT1'],
    ['cartao_debito', 5, 'NSU2', 'AUT2']
  ]);
});

test('RECUPERACAO — linha divergente em venda_pagamentos bloqueia reconciliação', async () => {
  const vendaId = await criarVendaSequencial(
    25,
    [],
    [{
      tipo: 'cartao_debito',
      valor: 12,
      status: 'aprovado',
      nsu: '3282',
      autorizacao: '211139',
      bandeira: 'Visa',
      adquirente: 'Userede'
    }]
  );
  await adicionarItemVendaIsolado(vendaId, 25);
  const tef = await get(
    'SELECT id FROM tef_transacoes WHERE venda_id=?',
    [vendaId]
  );
  await run(
    `INSERT INTO venda_pagamentos
     (venda_id,forma_pagamento,valor,tipo_recebimento,tef_transacao_id)
     VALUES (?, 'cartao_debito', 99, 'fiscal', ?)`,
    [vendaId, tef.id]
  );
  const res = mockResponse();
  await recomporComposicaoFiscalSequencial({
    params: { id: String(vendaId) },
    body: { recebimentos_dinheiro: [] },
    caixaSessaoId: 1,
    caixaId: null,
    terminalId: null,
    operadorId: null
  }, res);
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.codigo, 'SEQ_PAGAMENTO_TEF_DIVERGENTE');
});

test('RECUPERACAO — duplicidade comercial da mesma transação bloqueia reconciliação', async () => {
  const vendaId = await criarVendaSequencial(
    25,
    [],
    [{ tipo: 'cartao_debito', valor: 12, status: 'aprovado', nsu: '3282', autorizacao: '211139' }]
  );
  await adicionarItemVendaIsolado(vendaId, 25);
  const tef = await get(
    'SELECT id FROM tef_transacoes WHERE venda_id=?',
    [vendaId]
  );
  await run(
    `INSERT INTO venda_pagamentos
     (venda_id,forma_pagamento,valor,tipo_recebimento,tef_transacao_id)
     VALUES (?, 'cartao_debito', 12, 'fiscal', ?),
            (?, 'cartao_debito', 12, 'fiscal', ?)`,
    [vendaId, tef.id, vendaId, tef.id]
  );
  const res = mockResponse();
  await recomporComposicaoFiscalSequencial({
    params: { id: String(vendaId) },
    body: { recebimentos_dinheiro: [] },
    caixaSessaoId: 1,
    caixaId: null,
    terminalId: null,
    operadorId: null
  }, res);
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.codigo, 'SEQ_PAGAMENTO_TEF_DUPLICADO');
});

test('RECUPERACAO — recusa/inconclusiva/TEF outra venda não promovem pagamento', async () => {
  const vendaId = await criarVendaSequencial(
    25,
    [],
    [{ tipo: 'cartao_debito', valor: 12, status: 'negado', nsu: 'NO', autorizacao: 'NO' }]
  );
  await adicionarItemVendaIsolado(vendaId, 25);
  await run(
    `INSERT INTO tef_transacoes (venda_id,tipo,valor,parcelas,status,provedor,idempotency_key)
     VALUES (?, 'cartao_credito', 5, 1, 'aprovado', 'TESTE_ISOLADO', ?)`,
    [vendaId + 1000, `other-${Date.now()}`]
  );
  const res = mockResponse();
  await recomporComposicaoFiscalSequencial({
    params: { id: String(vendaId) },
    body: { recebimentos_dinheiro: [] },
    caixaSessaoId: 1,
    caixaId: null,
    terminalId: null,
    operadorId: null
  }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.composicao_fiscal_valida, true);
  assert.equal((await get('SELECT COUNT(*) c FROM venda_recebimentos WHERE venda_id=?', [vendaId])).c, 0);
  assert.equal((await get('SELECT COUNT(*) c FROM venda_pagamentos WHERE venda_id=?', [vendaId])).c, 0);
});

test('RECUPERACAO — débito aprovado R$12 persiste uma linha parcial e mantém R$13 aberto', async () => {
  const vendaId = await criarVendaSequencial(
    25,
    [],
    [{ tipo: 'cartao_debito', valor: 12, status: 'aprovado', nsu: '3282', autorizacao: '211139' }]
  );
  const produto = await run(
    `INSERT INTO produtos (codigo,nome,preco_venda,estoque_atual,saldo_fiscal,controla_estoque)
     VALUES (?, ?, 25, 5, 5, 1)`,
    [`REC91-${Date.now()}`, 'Produto recuperação R$25']
  );
  await run(
    `INSERT INTO vendas_itens (
       venda_id,produto_id,quantidade,preco_unitario,preco_unitario_interno,
       subtotal,item_fiscal,quantidade_fiscal,quantidade_nao_fiscal,
       valor_fiscal,valor_nao_fiscal,controla_estoque
     ) VALUES (?, ?, 1, 25, 25, 25, 1, 1, 0, 25, 0, 1)`,
    [vendaId, produto.lastID]
  );
  const recomposicao = mockResponse();
  await recomporComposicaoFiscalSequencial({
    params: { id: String(vendaId) },
    body: { recebimentos_dinheiro: [] },
    caixaSessaoId: 1,
    caixaId: null,
    terminalId: null,
    operadorId: null
  }, recomposicao);
  assert.equal(recomposicao.statusCode, 200, JSON.stringify(recomposicao.body));

  await recomporComposicaoFiscalSequencial({
    params: { id: String(vendaId) },
    body: { recebimentos_dinheiro: [] },
    caixaSessaoId: 1,
    caixaId: null,
    terminalId: null,
    operadorId: null
  }, mockResponse());

  const venda = await get(
    'SELECT status,status_pagamento,total,valor_fiscal,valor_nao_fiscal FROM vendas WHERE id=?',
    [vendaId]
  );
  assert.equal(venda.status, 'aguardando_pagamento');
  assert.equal(venda.status_pagamento, 'aguardando_pagamento');
  assert.equal(Number(venda.total), 25);
  assert.equal(Number(venda.valor_fiscal), 25);
  assert.equal(Number(venda.valor_nao_fiscal), 0);

  const pagamentos = await all(
    'SELECT tef_transacao_id,forma_pagamento,valor,tipo_recebimento FROM venda_pagamentos WHERE venda_id=?',
    [vendaId]
  );
  assert.equal(pagamentos.length, 1);
  assert.equal(pagamentos[0].forma_pagamento, 'cartao_debito');
  assert.equal(Number(pagamentos[0].valor), 12);

  const recebimentos = await all(
    'SELECT tef_transacao_id,forma_pagamento,valor,tipo_recebimento FROM venda_recebimentos WHERE venda_id=?',
    [vendaId]
  );
  assert.equal(recebimentos.length, 1);
  assert.equal(recebimentos[0].tef_transacao_id, pagamentos[0].tef_transacao_id);
  assert.equal(Number(recebimentos[0].valor), 12);

  const estoque = await all(
    'SELECT id FROM venda_estoque_reservas WHERE venda_id=?',
    [vendaId]
  );
  assert.equal(estoque.length, 0);
});

test('S3 baixa estoque exatamente uma vez mesmo com confirmação repetida', async () => {
  const produto = await run(
    `INSERT INTO produtos (
       codigo, nome, preco_venda, estoque_atual, saldo_fiscal, controla_estoque
     ) VALUES (?, ?, 10, 10, 10, 1)`,
    [`S3-P-${Date.now()}`, 'Produto S3 isolado']
  );
  const vendaId = await criarVendaSequencial(
    100,
    [{ idempotency_key: 'cash-stock', valor: 50 }],
    [{ tipo: 'pix_tef', valor: 50, status: 'aprovado', nsu: 'PIX-STOCK' }]
  );
  await run(
    `INSERT INTO vendas_itens (
       venda_id, produto_id, quantidade, preco_unitario, preco_unitario_interno,
       subtotal, item_fiscal, quantidade_fiscal, quantidade_nao_fiscal,
       valor_fiscal, valor_nao_fiscal, controla_estoque
     ) VALUES (?, ?, 2, 50, 50, 100, 1, 2, 0, 100, 0, 1)`,
    [vendaId, produto.lastID]
  );
  const first = mockResponse();
  await confirmarFechamentoMultiTefSequencial(reqSequencial(vendaId), first);
  assert.equal(first.statusCode, 200);
  const repeated = mockResponse();
  await confirmarFechamentoMultiTefSequencial(reqSequencial(vendaId), repeated);
  assert.equal(repeated.statusCode, 200);
  const produtoAtual = await get(
    'SELECT estoque_atual,saldo_fiscal FROM produtos WHERE id=?',
    [produto.lastID]
  );
  assert.equal(Number(produtoAtual.estoque_atual), 8);
  assert.equal(Number(produtoAtual.saldo_fiscal), 8);
});

test('S3 PDV exibe NFC-e e pergunta impressão após confirmação multi-TEF', () => {
  const fs = require('node:fs');
  const pdv = fs.readFileSync(path.join(ROOT, 'frontend/pdv/js/pdv.js'), 'utf8');
  assert.match(pdv, /confirmacaoMultiTefExecutada && resultado\.confirmacaoMultiTef/);
  assert.match(pdv, /processarFiscalPosPagamentoPosVenda\(vendaIdMulti,\s*confMulti\)/);
  assert.match(pdv, /limparProtecaoSequencialMultiTefAposCancelamentoPdv\(vendaIdMulti\)/);
});
