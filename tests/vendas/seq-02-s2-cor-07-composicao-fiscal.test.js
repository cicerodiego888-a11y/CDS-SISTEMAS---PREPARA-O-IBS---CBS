'use strict';

/**
 * COR-07 — composição fiscal do pagamento sequencial vs Motor unitário.
 * Banco isolado. Sem TEF real / SEFAZ / NativeHost / financeiro oficial.
 */

process.env.CDS_TEST_ISOLAR_BANCO = '1';

const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const { describe, it, before } = require('node:test');

const ROOT = path.join(__dirname, '../..');
const db = require(path.join(ROOT, 'backend/database'));
const STAMP = require(path.join(ROOT, 'backend/services/vendas/composicaoSequencialStamp'));
const PdvPagamentoSequencial = require(path.join(ROOT, 'frontend/pdv/js/pdvPagamentoSequencial'));
const PdvPagamentoSequencialEletronico = require(path.join(ROOT, 'frontend/pdv/js/pdvPagamentoSequencialEletronico'));
const {
  confirmarPagamentoTef,
  persistirAguardandoTef,
  persistirAguardandoTefSequencial,
  recomporComposicaoFiscalSequencial,
  STATUS_AGUARDANDO
} = require(path.join(ROOT, 'backend/services/vendas/VendaAguardandoTefService'));
const {
  calcularDistribuicaoFiscalOficial
} = require(path.join(ROOT, 'backend/services/vendas/calcularDistribuicaoFiscalOficial'));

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
    status(code) { out.statusCode = code; return this; },
    json(payload) { out.body = payload; return this; }
  };
}

function centavos(v) {
  return Math.round(Number(v || 0) * 100);
}

async function persistSeq(body, chave, fingerprint = 'fp-cor07') {
  const res = mockRes();
  await persistirAguardandoTefSequencial({
    body,
    caixaSessaoId: 71001,
    caixaId: 71002,
    terminalId: 71003,
    operadorId: 71004,
    __vendaIdempotencia: { chave, fingerprint }
  }, res);
  return res.out;
}

async function recomporSeq(vendaId, recebimentosDinheiro = [], opcoes = {}) {
  const res = mockRes();
  const contexto = opcoes.contexto || {};
  await recomporComposicaoFiscalSequencial({
    params: { id: vendaId },
    body: {
      origem: 'PDV',
      recebimentos_dinheiro: recebimentosDinheiro,
      operacao_inconclusiva_idempotency_key: opcoes.idempotency_key || null
    },
    caixaSessaoId: contexto.caixaSessaoId === undefined ? 71001 : contexto.caixaSessaoId,
    caixaId: contexto.caixaId === undefined ? 71002 : contexto.caixaId,
    terminalId: contexto.terminalId === undefined ? 71003 : contexto.terminalId,
    operadorId: contexto.operadorId === undefined ? 71004 : contexto.operadorId
  }, res);
  return res.out;
}

async function inserirTransacaoSequencial(vendaId, valor, status, chave, tipo = 'cartao_debito') {
  return run(
    `INSERT INTO tef_transacoes (venda_id, tipo, valor, status, provedor, idempotency_key)
     VALUES (?, ?, ?, ?, 'TESTE_ISOLADO', ?)`,
    [vendaId, tipo, valor, status, chave]
  );
}

describe('COR-07 — composição fiscal sequencial', () => {
  let idFiscal;
  let idGerencial;
  let idMisto;

  before(async () => {
    await waitDbReady();
    await new Promise((r) => setTimeout(r, 1200));
    await run('PRAGMA foreign_keys = OFF');

    const insF = await run(
      `INSERT INTO produtos (
         nome, preco_venda, preco_compra, estoque_atual,
         saldo_fiscal, saldo_nao_fiscal, controla_estoque, item_fiscal
       ) VALUES ('COR07 FISCAL', 50, 10, 100, 100, 0, 1, 1)`
    );
    idFiscal = Number(insF.lastID);

    const insG = await run(
      `INSERT INTO produtos (
         nome, preco_venda, preco_compra, estoque_atual,
         saldo_fiscal, saldo_nao_fiscal, controla_estoque, item_fiscal
       ) VALUES ('COR07 GERENCIAL', 30, 10, 100, 0, 100, 1, 0)`
    );
    idGerencial = Number(insG.lastID);

    const insM = await run(
      `INSERT INTO produtos (
         nome, preco_venda, preco_compra, estoque_atual,
         saldo_fiscal, saldo_nao_fiscal, controla_estoque, item_fiscal
       ) VALUES ('COR07 MISTO', 2, 1, 100, 16, 16, 1, 0)`
    );
    idMisto = Number(insM.lastID);
  });

  it('1 — venda 100% fiscal: valor_fiscal = total e itens alinhados', async () => {
    const total = 50;
    const body = {
      total,
      desconto: 0,
      forma_pagamento: 'misto',
      emitir_fiscal: true,
      contrato_recebimento: STAMP.CONTRATO_RECEBIMENTO_SEQUENCIAL,
      // Payload propositalmente errado (legado COR-03) — servidor deve recalcular.
      valor_fiscal: total,
      valor_nao_fiscal: 0,
      itens: [{ produto_id: idFiscal, quantidade: 1, preco_unitario: 50 }]
    };
    const out = await persistSeq(body, `cor07-f-${Date.now()}`);
    assert.equal(out.statusCode, 200, JSON.stringify(out.body));
    assert.equal(out.body.status, STATUS_AGUARDANDO);
    assert.equal(centavos(out.body.valor_fiscal), centavos(total));
    assert.equal(centavos(out.body.valor_nao_fiscal), 0);
    assert.equal(centavos(out.body.total), centavos(total));

    const venda = await get('SELECT valor_fiscal, valor_nao_fiscal, total FROM vendas WHERE id = ?', [out.body.id]);
    assert.equal(centavos(venda.valor_fiscal), centavos(total));
    assert.equal(centavos(venda.valor_nao_fiscal), 0);

    const itens = await all('SELECT valor_fiscal, valor_nao_fiscal, quantidade_fiscal FROM vendas_itens WHERE venda_id = ?', [out.body.id]);
    assert.equal(itens.length, 1);
    assert.equal(centavos(itens[0].valor_fiscal), centavos(total));
    assert.ok(Number(itens[0].quantidade_fiscal) > 0);
  });

  it('2 — venda 100% gerencial: valor_fiscal NÃO recebe o total', async () => {
    const total = 30;
    const body = {
      total,
      emitir_fiscal: false,
      fluxo_venda: 'nao_fiscal',
      contrato_recebimento: STAMP.CONTRATO_RECEBIMENTO_SEQUENCIAL,
      // Simula bug antigo: cliente manda fiscal = total
      valor_fiscal: total,
      valor_nao_fiscal: 0,
      itens: [{ produto_id: idGerencial, quantidade: 1, preco_unitario: 30 }]
    };
    const out = await persistSeq(body, `cor07-g-${Date.now()}`);
    assert.equal(out.statusCode, 200, JSON.stringify(out.body));
    assert.equal(centavos(out.body.total), centavos(total));
    assert.equal(centavos(out.body.valor_fiscal), 0, 'gerencial não pode virar fiscal');
    assert.equal(centavos(out.body.valor_nao_fiscal), centavos(total));

    const venda = await get('SELECT valor_fiscal, valor_nao_fiscal, total FROM vendas WHERE id = ?', [out.body.id]);
    assert.equal(centavos(venda.valor_fiscal), 0);
    assert.equal(centavos(venda.valor_nao_fiscal), centavos(total));
    assert.equal(centavos(venda.valor_fiscal) + centavos(venda.valor_nao_fiscal), centavos(venda.total));
  });

  it('3 — composição fiscal + gerencial (produto misto)', async () => {
    const total = 40;
    const item = { produto_id: idMisto, quantidade: 20, preco_unitario: 2 };
    const oficial = await calcularDistribuicaoFiscalOficial(db, {
      itens: [item],
      emitir_fiscal: true,
      desconto: 0,
      acrescimo: 0,
      pagamentos: []
    });
    assert.equal(oficial.sucesso, true, JSON.stringify(oficial));
    assert.equal(centavos(oficial.valor_fiscal), 3200);
    assert.equal(centavos(oficial.valor_nao_fiscal), 800);
    assert.equal(
      centavos(oficial.valor_fiscal) + centavos(oficial.valor_nao_fiscal),
      centavos(total)
    );

    const out = await persistSeq({
      total,
      emitir_fiscal: true,
      contrato_recebimento: STAMP.CONTRATO_RECEBIMENTO_SEQUENCIAL,
      valor_fiscal: total, // bug legado
      valor_nao_fiscal: 0,
      itens: [item]
    }, `cor07-m-${Date.now()}`);
    assert.equal(out.statusCode, 200, JSON.stringify(out.body));
    assert.equal(centavos(out.body.valor_fiscal), centavos(oficial.valor_fiscal));
    assert.equal(centavos(out.body.valor_nao_fiscal), centavos(oficial.valor_nao_fiscal));
    assert.notEqual(centavos(out.body.valor_fiscal), centavos(total), 'não pode copiar total operacional');
  });

  it('4 — sequencial com dinheiro parcial (persistência mantém composição; saldo operacional intacto)', async () => {
    const seq = PdvPagamentoSequencial.criar({ totalVenda: 40 });
    seq.iniciar();
    seq.escolherForma('dinheiro');
    const dinheiro = seq.informarValor(10);
    assert.equal(dinheiro.codigo, 'DINHEIRO_CONFIRMADO');
    assert.equal(seq.totalConfirmado(), 10);
    assert.equal(seq.valorEmAberto(), 30);
    assert.deepEqual(seq.exportarPagamentosParaPrecalculoFiscal(), [
      {
        forma_pagamento: 'dinheiro',
        valor: 10,
        parcelas: 1,
        idempotency_key: seq.exportarPagamentosParaPrecalculoFiscal()[0].idempotency_key
      }
    ]);
  });

  it('5 — sequencial com operação eletrônica simulada (persistência pré-TEF; sem NativeHost)', async () => {
    const total = 40;
    const seq = PdvPagamentoSequencial.criar({ totalVenda: total });
    seq.iniciar();
    seq.escolherForma('dinheiro');
    seq.informarValor(10);
    seq.escolherForma('cartao_debito');
    const pedido = seq.informarValor(30);
    const chave = `cor07-tefsim-${Date.now()}`;
    let vendaPersistida;

    const resultado = await PdvPagamentoSequencialEletronico.executarParcial(seq, {
      forma: pedido.forma,
      valor: pedido.valor,
      parcelas: pedido.parcelas,
      novaOperacao: pedido.novaOperacao
    }, {
      montarPayloadVenda: async () => {
        const pagamentos = seq.exportarPagamentosParaPrecalculoFiscal();
        assert.equal(pagamentos.length, 1);
        assert.equal(pagamentos[0].forma_pagamento, 'dinheiro');
        assert.equal(pagamentos[0].valor, 10);
        const itens = [{ produto_id: idMisto, quantidade: 20, preco_unitario: 2 }];
        const dist = await calcularDistribuicaoFiscalOficial(db, {
          itens,
          emitir_fiscal: true,
          pagamentos,
          desconto: 0,
          acrescimo: 0
        });
        assert.equal(dist.sucesso, true, JSON.stringify(dist));
        return {
          total,
          emitir_fiscal: true,
          contrato_recebimento: STAMP.CONTRATO_RECEBIMENTO_SEQUENCIAL,
          pagamentos,
          itens: dist.itens_com_parcelas
        };
      },
      persistirVendaAguardandoTef: async (body) => {
        const out = await persistSeq(body, chave);
        assert.equal(out.statusCode, 200, JSON.stringify(out.body));
        vendaPersistida = out.body;
        return out.body;
      },
      recomporComposicaoFiscal: async (vendaId, opcoes) => {
        const out = await recomporSeq(
          vendaId,
          seq.exportarPagamentosParaPrecalculoFiscal(),
          opcoes
        );
        return out.body;
      },
      processarPagamentoTEF: async (tipo, valor, _parcelas, opcoes) => {
        const chaveTef = `cor07-tef-${Date.now()}`;
        const transacao = await inserirTransacaoSequencial(
          opcoes.venda_id,
          valor,
          'aprovado',
          chaveTef,
          tipo
        );
        return {
          aprovado: true,
          status: 'aprovado',
          transacao_id: transacao.lastID,
          idempotency_key: chaveTef,
          tipo,
          valor
        };
      }
    });

    assert.equal(resultado.ok, true, JSON.stringify(resultado));
    assert.equal(resultado.aprovado, true);
    assert.equal(resultado.confirmacaoMultiTefExecutada, false);
    assert.equal(resultado.aguardandoConfirmacaoMultiTef, true);
    assert.equal(resultado.composicaoFiscalValida, true);
    const vendaAtualizada = await get(
      'SELECT total, valor_fiscal, valor_nao_fiscal FROM vendas WHERE id = ?',
      [vendaPersistida.id]
    );
    assert.equal(centavos(vendaAtualizada.total), 4000);
    assert.equal(
      centavos(vendaAtualizada.valor_fiscal) + centavos(vendaAtualizada.valor_nao_fiscal),
      4000
    );
    assert.equal(seq.valorEmAberto(), 0);
    assert.equal(seq.podeFinalizar(), false);
    const recebimentos = await all(
      `SELECT COUNT(*) AS c, COALESCE(SUM(valor),0) AS soma
       FROM venda_recebimentos
       WHERE venda_id=? AND tef_transacao_id IS NULL
         AND LOWER(TRIM(COALESCE(forma_pagamento,''))) IN ('dinheiro','especie','cash')`,
      [vendaPersistida.id]
    );
    assert.ok(Number(recebimentos[0].c) >= 1);
    assert.equal(centavos(recebimentos[0].soma), 1000);
  });

  it('6 — unitário integral delega ao legado e confirma o valor fiscal persistido', async () => {
    const seq = PdvPagamentoSequencial.criar({ totalVenda: 50 });
    seq.iniciar();
    seq.escolherForma('cartao_debito');
    const decisao = seq.informarValor(50);
    assert.equal(decisao.delegarUnitario, true);

    const pdvSrc = fs.readFileSync(path.join(ROOT, 'frontend/pdv/js/pdv.js'), 'utf8');
    assert.match(pdvSrc, /precalcularDistribuicaoFiscalVenda\(\s*dados\.itens,\s*emitirFiscal/);
    assert.doesNotMatch(
      pdvSrc,
      /montarPayloadVendaAguardandoTefSequencialPdv[\s\S]{0,400}valor_fiscal:\s*total/
    );
    assert.match(pdvSrc, /if \(resultado\.delegarUnitario\)[\s\S]{0,500}selecionarPagamentoPDV\(resultado\.forma\)/);
    assert.match(pdvSrc, /formaConfirmada\.includes\('credito'\)[\s\S]{0,200}mostrarModalDecisaoFiscal/);
    assert.match(pdvSrc, /exportarPagamentosParaPrecalculoFiscal\(\)/);

    const oficial = await calcularDistribuicaoFiscalOficial(db, {
      itens: [{ produto_id: idFiscal, quantidade: 1, preco_unitario: 50 }],
      emitir_fiscal: true,
      pagamentos: [{ forma_pagamento: decisao.forma, valor: decisao.valor }]
    });
    assert.equal(oficial.sucesso, true, JSON.stringify(oficial));
    assert.equal(centavos(oficial.valor_fiscal), 5000);
    const chave = `cor07-unit-${Date.now()}`;
    const persistida = mockRes();
    await persistirAguardandoTef({
      body: {
        total: 50,
        emitir_fiscal: true,
        valor_fiscal: oficial.valor_fiscal,
        valor_nao_fiscal: oficial.valor_nao_fiscal,
        itens: oficial.itens_com_parcelas
      },
      __vendaIdempotencia: { chave, fingerprint: 'fp-cor07-unit' }
    }, persistida);
    assert.equal(persistida.out.statusCode, 200, JSON.stringify(persistida.out.body));
    assert.equal(persistida.out.body.composicao_sequencial, undefined);

    const tef = await run(
      `INSERT INTO tef_transacoes (tipo, valor, status, provedor)
       VALUES ('cartao_debito', ?, 'aprovado', 'TESTE_ISOLADO')`,
      [oficial.valor_fiscal]
    );
    let valorFiscalUsadoNaEmissao = null;
    const confirmado = mockRes();
    await confirmarPagamentoTef({
      params: { id: persistida.out.body.id },
      body: { tef_transacao_id: Number(tef.lastID), emitir_fiscal: true }
    }, confirmado, {
      emitirFiscalSeSolicitado: async (_id, _emitir, venda) => {
        valorFiscalUsadoNaEmissao = Number(venda.valor_fiscal);
        return { success: true, teste_isolado: true };
      }
    });

    assert.equal(confirmado.out.statusCode, 200, JSON.stringify(confirmado.out.body));
    assert.equal(centavos(confirmado.out.body.valor_fiscal), 5000);
    assert.equal(centavos(valorFiscalUsadoNaEmissao), 5000);
    const recebido = await get(
      `SELECT v.total, v.valor_fiscal, v.valor_nao_fiscal, v.status,
              vr.valor AS valor_recebimento, vp.valor AS valor_pagamento
       FROM vendas v
       JOIN venda_recebimentos vr ON vr.venda_id = v.id
       JOIN venda_pagamentos vp ON vp.venda_id = v.id
       WHERE v.id = ?`,
      [persistida.out.body.id]
    );
    assert.equal(centavos(recebido.total), 5000);
    assert.equal(centavos(recebido.valor_fiscal), 5000);
    assert.equal(centavos(recebido.valor_nao_fiscal), 0);
    assert.equal(centavos(recebido.valor_recebimento), 5000);
    assert.equal(centavos(recebido.valor_pagamento), 5000);
    assert.equal(recebido.status, 'concluida');
  });

  it('7 — F12/isolation: venda gerencial permanece fora da composição fiscal', async () => {
    const oficial = await calcularDistribuicaoFiscalOficial(db, {
      itens: [{ produto_id: idGerencial, quantidade: 1, preco_unitario: 30 }],
      emitir_fiscal: false,
      pagamentos: []
    });
    assert.equal(oficial.sucesso, true, JSON.stringify(oficial));
    assert.equal(centavos(oficial.valor_fiscal), 0);
    assert.equal(centavos(oficial.valor_nao_fiscal), 3000);
  });

  it('8 — valor_fiscal não recebe automaticamente o total operacional (cliente mentiroso)', async () => {
    const total = 40;
    const out = await persistSeq({
      total,
      emitir_fiscal: true,
      contrato_recebimento: STAMP.CONTRATO_RECEBIMENTO_SEQUENCIAL,
      valor_fiscal: total,
      valor_nao_fiscal: 0,
      itens: [{ produto_id: idMisto, quantidade: 20, preco_unitario: 2 }]
    }, `cor07-lie-${Date.now()}`);
    assert.equal(out.statusCode, 200, JSON.stringify(out.body));
    assert.ok(centavos(out.body.valor_fiscal) < centavos(total));
    assert.ok(centavos(out.body.valor_nao_fiscal) > 0);
  });

  it('9 — consistência enviada × persistida × resposta', async () => {
    const total = 40;
    const chave = `cor07-cons-${Date.now()}`;
    const pagamentos = [
      { forma_pagamento: 'dinheiro', valor: 10, idempotency_key: `cor07-cash-${Date.now()}` }
    ];
    const out = await persistSeq({
      total,
      emitir_fiscal: true,
      contrato_recebimento: STAMP.CONTRATO_RECEBIMENTO_SEQUENCIAL,
      pagamentos,
      itens: [{
        produto_id: idMisto,
        quantidade: 20,
        preco_unitario: 2
      }]
    }, chave);
    assert.equal(out.statusCode, 200, JSON.stringify(out.body));
    const venda = await get(
      `SELECT id, total, valor_fiscal, valor_nao_fiscal, idempotency_response_json
       FROM vendas WHERE idempotency_key = ?`,
      [chave]
    );
    assert.ok(venda);
    assert.equal(centavos(venda.total), centavos(out.body.total));
    assert.equal(centavos(venda.total), centavos(total));
    const oficial = await calcularDistribuicaoFiscalOficial(db, {
      itens: [{ produto_id: idMisto, quantidade: 20, preco_unitario: 2 }],
      emitir_fiscal: true,
      pagamentos
    });
    assert.equal(centavos(out.body.valor_fiscal), centavos(oficial.valor_fiscal));
    assert.equal(centavos(out.body.valor_nao_fiscal), centavos(oficial.valor_nao_fiscal));
    assert.equal(centavos(venda.valor_fiscal), centavos(out.body.valor_fiscal));
    assert.equal(centavos(venda.valor_nao_fiscal), centavos(out.body.valor_nao_fiscal));
    const stamp = STAMP.lerStampComposicaoSequencial(venda.idempotency_response_json);
    assert.equal(stamp.composicao_sequencial, true);
    const itens = await all(
      `SELECT SUM(valor_fiscal) AS sf, SUM(valor_nao_fiscal) AS snf FROM vendas_itens WHERE venda_id = ?`,
      [venda.id]
    );
    assert.equal(centavos(itens[0].sf), centavos(venda.valor_fiscal));
    assert.equal(centavos(itens[0].snf), centavos(venda.valor_nao_fiscal));

    const confirmar = mockRes();
    await confirmarPagamentoTef({
      params: { id: venda.id },
      body: { tef_transacao_id: 90002 }
    }, confirmar);
    assert.equal(confirmar.out.statusCode, 409);
    assert.equal(confirmar.out.body.composicao_sequencial, true);
    const estado = await get(
      `SELECT status, status_pagamento, valor_fiscal, valor_nao_fiscal
       FROM vendas WHERE id = ?`,
      [venda.id]
    );
    assert.equal(estado.status, STATUS_AGUARDANDO);
    assert.equal(estado.status_pagamento, STATUS_AGUARDANDO);
    assert.equal(centavos(estado.valor_fiscal), centavos(oficial.valor_fiscal));
    assert.equal(centavos(estado.valor_nao_fiscal), centavos(oficial.valor_nao_fiscal));
  });

  it('10 — rejeita cartão declarado pelo cliente como recebimento confirmado', async () => {
    const out = await persistSeq({
      total: 40,
      emitir_fiscal: true,
      contrato_recebimento: STAMP.CONTRATO_RECEBIMENTO_SEQUENCIAL,
      pagamentos: [{
        forma_pagamento: 'cartao_debito',
        valor: 40,
        idempotency_key: 'cliente-nao-e-autoridade-tef'
      }],
      itens: [{ produto_id: idMisto, quantidade: 20, preco_unitario: 2 }]
    }, `cor07-arbitrary-${Date.now()}`);
    assert.equal(out.statusCode, 400);
    assert.equal(out.body.codigo, 'RECEBIMENTO_DINHEIRO_INVALIDO');
    const vendas = await get('SELECT COUNT(*) AS c FROM vendas WHERE idempotency_key LIKE ?', [
      'cor07-arbitrary-%'
    ]);
    assert.equal(Number(vendas.c), 0);
  });

  it('11 — dinheiro confirmado + TEF recusado recompõe somente recebimentos aceitos', async () => {
    const chaveVenda = `cor07-recusa-${Date.now()}`;
    const chaveDinheiro = `${chaveVenda}-dinheiro`;
    const out = await persistSeq({
      total: 40,
      emitir_fiscal: true,
      contrato_recebimento: STAMP.CONTRATO_RECEBIMENTO_SEQUENCIAL,
      pagamentos: [{ forma_pagamento: 'dinheiro', valor: 10, idempotency_key: chaveDinheiro }],
      itens: [{ produto_id: idMisto, quantidade: 20, preco_unitario: 2 }]
    }, chaveVenda);
    assert.equal(out.statusCode, 200, JSON.stringify(out.body));
    const recusada = await inserirTransacaoSequencial(out.body.id, 30, 'negado', `${chaveVenda}-tef`);
    const recebimentos = [{ forma_pagamento: 'dinheiro', valor: 10, idempotency_key: chaveDinheiro }];
    const recomposicao = await recomporSeq(out.body.id, recebimentos);
    assert.equal(recomposicao.statusCode, 200, JSON.stringify(recomposicao.body));
    assert.equal(recomposicao.body.composicao_fiscal_valida, true);

    const oficial = await calcularDistribuicaoFiscalOficial(db, {
      itens: [{ produto_id: idMisto, quantidade: 20, preco_unitario: 2 }],
      emitir_fiscal: true,
      pagamentos: recebimentos
    });
    const venda = await get(
      'SELECT valor_fiscal, valor_nao_fiscal, total, idempotency_response_json FROM vendas WHERE id = ?',
      [out.body.id]
    );
    const estado = JSON.parse(venda.idempotency_response_json);
    assert.equal(centavos(venda.valor_fiscal), centavos(oficial.valor_fiscal));
    assert.equal(centavos(venda.valor_nao_fiscal), centavos(oficial.valor_nao_fiscal));
    assert.deepEqual(estado.composicao_sequencial_transacoes_tef, []);
    assert.deepEqual(estado.composicao_sequencial_recebimentos_dinheiro.map((item) => item.valor), [10]);
    assert.equal(centavos(venda.valor_fiscal) + centavos(venda.valor_nao_fiscal), centavos(venda.total));
    assert.equal(Number(recusada.lastID) > 0, true);
  });

  it('12 — TEF inconclusivo invalida composição e recuperação reutiliza a mesma transação', async () => {
    const chaveVenda = `cor07-inc-${Date.now()}`;
    const chaveTef = `${chaveVenda}-tef`;
    const chaveDinheiro = `${chaveVenda}-dinheiro`;
    const out = await persistSeq({
      total: 40,
      emitir_fiscal: true,
      contrato_recebimento: STAMP.CONTRATO_RECEBIMENTO_SEQUENCIAL,
      pagamentos: [{ forma_pagamento: 'dinheiro', valor: 10, idempotency_key: chaveDinheiro }],
      itens: [{ produto_id: idMisto, quantidade: 20, preco_unitario: 2 }]
    }, chaveVenda);
    const transacao = await inserirTransacaoSequencial(out.body.id, 30, 'pendente', chaveTef);
    const recebimentos = [{ forma_pagamento: 'dinheiro', valor: 10, idempotency_key: chaveDinheiro }];
    const inconclusiva = await recomporSeq(out.body.id, recebimentos, { idempotency_key: chaveTef });
    assert.equal(inconclusiva.statusCode, 200);
    assert.equal(inconclusiva.body.composicao_fiscal_valida, false);
    assert.equal(inconclusiva.body.codigo, 'TEF_INCONCLUSIVO');

    const confirmar = mockRes();
    await confirmarPagamentoTef({
      params: { id: out.body.id },
      body: { tef_transacao_id: transacao.lastID }
    }, confirmar);
    assert.equal(confirmar.out.statusCode, 409);
    assert.equal(confirmar.out.body.codigo, 'SEQ_COMPOSICAO_FISCAL_INVALIDA');

    await run(`UPDATE tef_transacoes SET status = 'aprovado' WHERE id = ?`, [transacao.lastID]);
    const recuperada = await recomporSeq(out.body.id, recebimentos, { idempotency_key: chaveTef });
    assert.equal(recuperada.statusCode, 200, JSON.stringify(recuperada.body));
    assert.equal(recuperada.body.composicao_fiscal_valida, true);
    const persistida = await get(
      'SELECT idempotency_response_json, valor_fiscal, valor_nao_fiscal FROM vendas WHERE id = ?',
      [out.body.id]
    );
    const estado = JSON.parse(persistida.idempotency_response_json);
    assert.equal(estado.composicao_sequencial_tef_inconclusivo_chaves.length, 0);
    assert.deepEqual(estado.composicao_sequencial_transacoes_tef.map((item) => item.id), [transacao.lastID]);
    assert.equal(centavos(persistida.valor_fiscal) + centavos(persistida.valor_nao_fiscal), 4000);
    const totalTransacoes = await get('SELECT COUNT(*) AS c FROM tef_transacoes WHERE venda_id = ?', [out.body.id]);
    assert.equal(Number(totalTransacoes.c), 1);
  });

  it('13 — nova tentativa após recusa usa o novo valor aprovado sem contar a recusada', async () => {
    const chaveVenda = `cor07-retry-${Date.now()}`;
    const chaveDinheiro = `${chaveVenda}-dinheiro`;
    const out = await persistSeq({
      total: 40,
      emitir_fiscal: true,
      contrato_recebimento: STAMP.CONTRATO_RECEBIMENTO_SEQUENCIAL,
      pagamentos: [{ forma_pagamento: 'dinheiro', valor: 10, idempotency_key: chaveDinheiro }],
      itens: [{ produto_id: idMisto, quantidade: 20, preco_unitario: 2 }]
    }, chaveVenda);
    await inserirTransacaoSequencial(out.body.id, 30, 'negado', `${chaveVenda}-tef-negado`);
    const recebimentos = [{ forma_pagamento: 'dinheiro', valor: 10, idempotency_key: chaveDinheiro }];
    const apósRecusa = await recomporSeq(out.body.id, recebimentos);
    assert.equal(apósRecusa.body.composicao_fiscal_valida, true);

    const novaTransacao = await inserirTransacaoSequencial(
      out.body.id,
      20,
      'aprovado',
      `${chaveVenda}-tef-nova`
    );
    const novoRecebimento = await recomporSeq(out.body.id, recebimentos);
    assert.equal(novoRecebimento.statusCode, 200, JSON.stringify(novoRecebimento.body));
    assert.equal(novoRecebimento.body.composicao_fiscal_valida, true);
    const persistida = await get(
      'SELECT valor_fiscal, valor_nao_fiscal, idempotency_response_json FROM vendas WHERE id = ?',
      [out.body.id]
    );
    const estado = JSON.parse(persistida.idempotency_response_json);
    assert.deepEqual(estado.composicao_sequencial_transacoes_tef.map((item) => item.id), [novaTransacao.lastID]);
    assert.equal(centavos(estado.composicao_sequencial_transacoes_tef[0].valor), 2000);
    assert.equal(centavos(persistida.valor_fiscal) + centavos(persistida.valor_nao_fiscal), 4000);
  });

  it('14 — mudança da divisão em dinheiro é persistida uma vez; chave não aceita outro valor', async () => {
    const chaveVenda = `cor07-split-${Date.now()}`;
    const chaveDinheiro = `${chaveVenda}-dinheiro`;
    const recebimentoInicial = { forma_pagamento: 'dinheiro', valor: 10, idempotency_key: chaveDinheiro };
    const out = await persistSeq({
      total: 40,
      emitir_fiscal: true,
      contrato_recebimento: STAMP.CONTRATO_RECEBIMENTO_SEQUENCIAL,
      pagamentos: [recebimentoInicial],
      itens: [{ produto_id: idMisto, quantidade: 20, preco_unitario: 2 }]
    }, chaveVenda);
    const chaveNovoDinheiro = `${chaveVenda}-dinheiro-2`;
    const recebimentosAtualizados = [
      recebimentoInicial,
      { forma_pagamento: 'dinheiro', valor: 5, idempotency_key: chaveNovoDinheiro }
    ];
    await inserirTransacaoSequencial(out.body.id, 20, 'aprovado', `${chaveVenda}-tef`);
    const recomposicao = await recomporSeq(out.body.id, recebimentosAtualizados);
    assert.equal(recomposicao.body.composicao_fiscal_valida, true);
    const venda = await get(
      'SELECT valor_fiscal, valor_nao_fiscal, idempotency_response_json FROM vendas WHERE id = ?',
      [out.body.id]
    );
    const estado = JSON.parse(venda.idempotency_response_json);
    assert.equal(estado.composicao_sequencial_recebimentos_dinheiro.length, 2);
    assert.equal(
      estado.composicao_sequencial_recebimentos_dinheiro.reduce((sum, item) => sum + centavos(item.valor), 0),
      1500
    );
    assert.equal(centavos(venda.valor_fiscal) + centavos(venda.valor_nao_fiscal), 4000);

    const duplicada = await recomporSeq(out.body.id, recebimentosAtualizados);
    assert.equal(duplicada.body.composicao_fiscal_valida, true);
    const repetidos = JSON.parse((await get(
      'SELECT idempotency_response_json FROM vendas WHERE id = ?',
      [out.body.id]
    )).idempotency_response_json);
    assert.equal(repetidos.composicao_sequencial_recebimentos_dinheiro.length, 2);

    const alterada = await recomporSeq(out.body.id, [
      recebimentoInicial,
      { forma_pagamento: 'dinheiro', valor: 6, idempotency_key: chaveNovoDinheiro }
    ]);
    assert.equal(alterada.statusCode, 409);
    assert.equal(alterada.body.codigo, 'RECEBIMENTO_DINHEIRO_IDEMPOTENCIA_CONFLITO');
  });

  it('14-A — R$ 10 substituído por R$ 5 remove o anterior e persiste o novo snapshot', async () => {
    const chaveVenda = `cor07-reduce-${Date.now()}`;
    const chaveDinheiro = `${chaveVenda}-dinheiro`;
    const inicial = await persistSeq({
      total: 40,
      emitir_fiscal: true,
      contrato_recebimento: STAMP.CONTRATO_RECEBIMENTO_SEQUENCIAL,
      pagamentos: [{ forma_pagamento: 'dinheiro', valor: 10, idempotency_key: chaveDinheiro }],
      itens: [{ produto_id: idMisto, quantidade: 20, preco_unitario: 2 }]
    }, chaveVenda);
    assert.equal(inicial.statusCode, 200, JSON.stringify(inicial.body));

    const reduzido = await recomporSeq(inicial.body.id, [
      { forma_pagamento: 'dinheiro', valor: 5, idempotency_key: `${chaveVenda}-dinheiro-novo` }
    ]);
    assert.equal(reduzido.statusCode, 200, JSON.stringify(reduzido.body));
    assert.equal(reduzido.body.composicao_fiscal_valida, true);
    const persistido = await get(
      `SELECT COALESCE(SUM(valor),0) AS v FROM venda_recebimentos
       WHERE venda_id=? AND tef_transacao_id IS NULL
         AND LOWER(TRIM(COALESCE(forma_pagamento,''))) IN ('dinheiro','especie','cash')`,
      [inicial.body.id]
    );
    assert.equal(centavos(persistido.v), 500);
  });

  it('14-B — R$ 10 removidos integralmente substitui o snapshot por lista vazia', async () => {
    const chaveVenda = `cor07-remove-${Date.now()}`;
    const chaveDinheiro = `${chaveVenda}-dinheiro`;
    const inicial = await persistSeq({
      total: 40,
      emitir_fiscal: true,
      contrato_recebimento: STAMP.CONTRATO_RECEBIMENTO_SEQUENCIAL,
      pagamentos: [{ forma_pagamento: 'dinheiro', valor: 10, idempotency_key: chaveDinheiro }],
      itens: [{ produto_id: idMisto, quantidade: 20, preco_unitario: 2 }]
    }, chaveVenda);
    assert.equal(inicial.statusCode, 200, JSON.stringify(inicial.body));

    const removido = await recomporSeq(inicial.body.id, []);
    assert.equal(removido.statusCode, 200, JSON.stringify(removido.body));
    assert.equal(removido.body.composicao_fiscal_valida, true);
    const venda = await get(
      'SELECT idempotency_response_json FROM vendas WHERE id = ?',
      [inicial.body.id]
    );
    const estado = JSON.parse(venda.idempotency_response_json);
    assert.deepEqual(estado.composicao_sequencial_recebimentos_dinheiro, []);
    assert.equal(centavos((await get(
      `SELECT COALESCE(SUM(valor),0) AS v FROM venda_recebimentos
       WHERE venda_id=? AND tef_transacao_id IS NULL
         AND LOWER(TRIM(COALESCE(forma_pagamento,''))) IN ('dinheiro','especie','cash')`,
      [inicial.body.id]
    )).v), 0);
  });

  it('14-C — R$ 10 + R$ 5 substituídos por R$ 8 completo, com repetição idempotente', async () => {
    const chaveVenda = `cor07-snapshot-${Date.now()}`;
    const inicial = await persistSeq({
      total: 40,
      emitir_fiscal: true,
      contrato_recebimento: STAMP.CONTRATO_RECEBIMENTO_SEQUENCIAL,
      pagamentos: [
        { forma_pagamento: 'dinheiro', valor: 10, idempotency_key: `${chaveVenda}-a` },
        { forma_pagamento: 'dinheiro', valor: 5, idempotency_key: `${chaveVenda}-b` }
      ],
      itens: [{ produto_id: idMisto, quantidade: 20, preco_unitario: 2 }]
    }, chaveVenda);
    const completo = [
      { forma_pagamento: 'dinheiro', valor: 8, idempotency_key: `${chaveVenda}-c` }
    ];
    const recomposto = await recomporSeq(inicial.body.id, completo);
    assert.equal(recomposto.statusCode, 200, JSON.stringify(recomposto.body));
    const repetido = await recomporSeq(inicial.body.id, completo);
    assert.equal(repetido.statusCode, 200, JSON.stringify(repetido.body));
    const venda = await get(
      'SELECT idempotency_response_json FROM vendas WHERE id = ?',
      [inicial.body.id]
    );
    const estado = JSON.parse(venda.idempotency_response_json);
    assert.equal(estado.composicao_sequencial_recebimentos_dinheiro.length, 1);
    assert.equal(centavos(estado.composicao_sequencial_recebimentos_dinheiro[0].valor), 800);
  });

  it('15 — composição recalculada está alinhada em cabeçalho, itens e resposta persistida', async () => {
    const chaveVenda = `cor07-persist-${Date.now()}`;
    const chaveDinheiro = `${chaveVenda}-dinheiro`;
    const recebimentos = [{ forma_pagamento: 'dinheiro', valor: 10, idempotency_key: chaveDinheiro }];
    const out = await persistSeq({
      total: 40,
      emitir_fiscal: true,
      contrato_recebimento: STAMP.CONTRATO_RECEBIMENTO_SEQUENCIAL,
      pagamentos: recebimentos,
      itens: [{ produto_id: idMisto, quantidade: 20, preco_unitario: 2 }]
    }, chaveVenda);
    const tef = await inserirTransacaoSequencial(out.body.id, 30, 'aprovado', `${chaveVenda}-tef`);
    const recomposicao = await recomporSeq(out.body.id, recebimentos);
    assert.equal(recomposicao.body.composicao_fiscal_valida, true);
    const venda = await get(
      `SELECT v.total, v.valor_fiscal, v.valor_nao_fiscal, v.idempotency_response_json,
              SUM(vi.valor_fiscal) AS itens_fiscal, SUM(vi.valor_nao_fiscal) AS itens_nao_fiscal
       FROM vendas v JOIN vendas_itens vi ON vi.venda_id = v.id
       WHERE v.id = ? GROUP BY v.id`,
      [out.body.id]
    );
    const estado = JSON.parse(venda.idempotency_response_json);
    assert.equal(centavos(recomposicao.body.valor_fiscal), centavos(venda.valor_fiscal));
    assert.equal(centavos(recomposicao.body.valor_nao_fiscal), centavos(venda.valor_nao_fiscal));
    assert.equal(centavos(venda.itens_fiscal), centavos(venda.valor_fiscal));
    assert.equal(centavos(venda.itens_nao_fiscal), centavos(venda.valor_nao_fiscal));
    assert.equal(centavos(venda.valor_fiscal) + centavos(venda.valor_nao_fiscal), centavos(venda.total));
    assert.equal(estado.composicao_sequencial_valida, true);
    assert.deepEqual(estado.composicao_sequencial_transacoes_tef.map((item) => item.id), [tef.lastID]);
  });

  it('16 — recomposição rejeita terminal fora do escopo da venda', async () => {
    const chaveVenda = `cor07-escopo-${Date.now()}`;
    const chaveDinheiro = `${chaveVenda}-dinheiro`;
    const out = await persistSeq({
      total: 40,
      emitir_fiscal: true,
      contrato_recebimento: STAMP.CONTRATO_RECEBIMENTO_SEQUENCIAL,
      pagamentos: [{ forma_pagamento: 'dinheiro', valor: 10, idempotency_key: chaveDinheiro }],
      itens: [{ produto_id: idMisto, quantidade: 20, preco_unitario: 2 }]
    }, chaveVenda);
    const antes = await get('SELECT valor_fiscal, valor_nao_fiscal FROM vendas WHERE id = ?', [out.body.id]);
    const negada = await recomporSeq(
      out.body.id,
      [{ forma_pagamento: 'dinheiro', valor: 10, idempotency_key: chaveDinheiro }],
      { contexto: { terminalId: 99999 } }
    );
    assert.equal(negada.statusCode, 403);
    assert.equal(negada.body.codigo, 'ESCOPO_VENDA_SEQUENCIAL_DIVERGENTE');
    const depois = await get('SELECT valor_fiscal, valor_nao_fiscal FROM vendas WHERE id = ?', [out.body.id]);
    assert.equal(centavos(depois.valor_fiscal), centavos(antes.valor_fiscal));
    assert.equal(centavos(depois.valor_nao_fiscal), centavos(antes.valor_nao_fiscal));
  });

  it('17 — falha ao persistir recebimento faz rollback da recomposição', async () => {
    const chaveVenda = `cor07-rollback-${Date.now()}`;
    const chaveDinheiro = `${chaveVenda}-dinheiro`;
    const inicial = await persistSeq({
      total: 40,
      emitir_fiscal: true,
      contrato_recebimento: STAMP.CONTRATO_RECEBIMENTO_SEQUENCIAL,
      pagamentos: [{ forma_pagamento: 'dinheiro', valor: 10, idempotency_key: chaveDinheiro }],
      itens: [{ produto_id: idMisto, quantidade: 20, preco_unitario: 2 }]
    }, chaveVenda);
    assert.equal(inicial.statusCode, 200, JSON.stringify(inicial.body));

    await run(
      `CREATE TEMP TRIGGER IF NOT EXISTS cor07_falha_recebimento
       BEFORE INSERT ON venda_pagamentos
       WHEN NEW.venda_id = ${Number(inicial.body.id)}
       BEGIN
         SELECT RAISE(ABORT, 'COR07_RECEBIMENTO_FALHA_FORCADA');
       END`
    );
    const antes = await get(
      'SELECT idempotency_response_json, valor_fiscal, valor_nao_fiscal FROM vendas WHERE id = ?',
      [inicial.body.id]
    );
    const falhou = await recomporSeq(inicial.body.id, [
      { forma_pagamento: 'dinheiro', valor: 5, idempotency_key: `${chaveVenda}-novo` }
    ]);
    assert.equal(falhou.statusCode, 500);
    const depois = await get(
      'SELECT idempotency_response_json, valor_fiscal, valor_nao_fiscal FROM vendas WHERE id = ?',
      [inicial.body.id]
    );
    assert.equal(depois.idempotency_response_json, antes.idempotency_response_json);
    assert.equal(centavos(depois.valor_fiscal), centavos(antes.valor_fiscal));
    assert.equal(centavos(depois.valor_nao_fiscal), centavos(antes.valor_nao_fiscal));
    await run('DROP TRIGGER IF EXISTS cor07_falha_recebimento');
  });
});
