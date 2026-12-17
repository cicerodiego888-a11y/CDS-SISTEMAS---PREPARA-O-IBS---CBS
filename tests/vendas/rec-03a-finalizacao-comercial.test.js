'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3');
const {
  finalizarRecuperacaoComercial,
  cancelarVendaInterrompidaSemCaptura
} = require('../../backend/services/vendas/vendaRecuperacaoComercial');

function abrir() {
  const db = new sqlite3.Database(':memory:');
  const exec = (sql) => new Promise((resolve, reject) => db.exec(sql, (err) => (err ? reject(err) : resolve())));
  const get = (sql, params = []) => new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row)));
  });
  return { db, exec, get, close: () => new Promise((resolve) => db.close(() => resolve())) };
}

async function base() {
  const cx = abrir();
  await cx.exec(`
    CREATE TABLE vendas (
      id INTEGER PRIMARY KEY, codigo TEXT, total REAL, desconto REAL, valor_fiscal REAL,
      valor_nao_fiscal REAL, status TEXT, status_pagamento TEXT,       forma_pagamento TEXT,
      tef_transacao_id INTEGER, operador_id INTEGER,
      cancelada INTEGER DEFAULT 0, data_cancelamento TEXT
    );
    CREATE TABLE tef_transacoes (
      id INTEGER PRIMARY KEY, venda_id INTEGER, status TEXT, tipo TEXT, valor REAL,
      nsu TEXT, autorizacao TEXT, bandeira TEXT, adquirente TEXT, payload_retorno TEXT
    );
    CREATE TABLE venda_recebimentos (
      id INTEGER PRIMARY KEY AUTOINCREMENT, venda_id INTEGER, tipo_recebimento TEXT,
      forma_pagamento TEXT, valor REAL, tef_transacao_id INTEGER, nsu TEXT,
      autorizacao TEXT, status TEXT
    );
    CREATE TABLE venda_pagamentos (
      id INTEGER PRIMARY KEY AUTOINCREMENT, venda_id INTEGER, forma_pagamento TEXT, valor REAL,
      tipo_recebimento TEXT, tef_transacao_id INTEGER, tef_nsu TEXT, tef_autorizacao TEXT,
      tef_bandeira TEXT, tef_adquirente TEXT
    );
    CREATE TABLE vendas_itens (
      id INTEGER PRIMARY KEY, venda_id INTEGER, produto_id INTEGER,
      quantidade REAL, quantidade_fiscal REAL, quantidade_nao_fiscal REAL
    );
    CREATE TABLE produtos (
      id INTEGER PRIMARY KEY, saldo_fiscal REAL, estoque_atual REAL, controla_estoque INTEGER
    );
    INSERT INTO produtos (id, saldo_fiscal, estoque_atual, controla_estoque) VALUES (9, 10, 10, 1);
  `);
  return cx;
}

function payload(extra) {
  return JSON.stringify(extra);
}

async function vender(cx, venda, tefs, item) {
  await new Promise((resolve, reject) => {
    cx.db.run(
      `INSERT INTO vendas (id, codigo, total, desconto, valor_fiscal, valor_nao_fiscal, status,
        status_pagamento, forma_pagamento, tef_transacao_id, operador_id)
       VALUES (?, 'V', ?, 0, ?, 0, ?, ?, 'pix_tef', ?, 4)`,
      [venda.id, venda.total, venda.valor_fiscal, venda.status, venda.status_pagamento || venda.status, venda.tef_transacao_id || null],
      (err) => (err ? reject(err) : resolve())
    );
  });
  for (const tef of tefs) {
    await new Promise((resolve, reject) => {
      cx.db.run(
        `INSERT INTO tef_transacoes
          (id, venda_id, status, tipo, valor, nsu, autorizacao, payload_retorno)
         VALUES (?, ?, ?, 'pix_tef', ?, ?, ?, ?)`,
        [tef.id, venda.id, tef.status, tef.valor, tef.nsu || null, tef.autorizacao || null, tef.payload || null],
        (err) => (err ? reject(err) : resolve())
      );
    });
  }
  await new Promise((resolve, reject) => {
    cx.db.run(
      `INSERT INTO vendas_itens (id, venda_id, produto_id, quantidade, quantidade_fiscal, quantidade_nao_fiscal)
       VALUES (?, ?, 9, ?, ?, 0)`,
      [venda.id, venda.id, item || 2, item || 2],
      (err) => (err ? reject(err) : resolve())
    );
  });
}

const aprovado = {
  id: 11,
  status: 'aprovado',
  valor: 20,
  nsu: '30001',
  autorizacao: 'AUT1',
  payload: payload({ financialState: 'CONFIRMED_SUCCESS' })
};

describe('REC-03A finalização comercial isolada', () => {
  it('regulariza aprovação comprovada uma vez e preserva a repetição', async () => {
    const cx = await base();
    await vender(cx, { id: 501, total: 20, valor_fiscal: 20, status: 'aguardando_pagamento' }, [aprovado]);
    const primeira = await finalizarRecuperacaoComercial(cx.db, { vendaId: 501, operadorId: 4 });
    const segunda = await finalizarRecuperacaoComercial(cx.db, { vendaId: 501, operadorId: 4 });
    const estoque = await cx.get('SELECT estoque_atual FROM produtos WHERE id = 9');
    const pags = await cx.get('SELECT COUNT(*) AS c FROM venda_pagamentos');
    const tef = await cx.get('SELECT status, nsu FROM tef_transacoes WHERE id = 11');
    assert.equal(primeira.sucesso, true);
    assert.equal(primeira.ja_confirmada, false);
    assert.equal(primeira.nova_cobranca, false);
    assert.equal(primeira.fiscal_executada, false);
    assert.equal(primeira.fiscal_pendente, true);
    assert.equal(segunda.ja_confirmada, true);
    assert.equal(segunda.estoque_alterado, false);
    assert.equal(segunda.recebimento_novo, false);
    assert.equal(estoque.estoque_atual, 8);
    assert.equal(pags.c, 1);
    assert.equal(tef.status, 'aprovado');
    assert.equal(tef.nsu, '30001');
    await cx.close();
  });

  it('status aprovado sem financialState legível regulariza uma vez e não cobra de novo', async () => {
    const cx = await base();
    await vender(cx, { id: 520, total: 20, valor_fiscal: 20, status: 'aguardando_pagamento' }, [
      { id: 30, status: 'aprovado', valor: 20, nsu: '888', autorizacao: 'A8', payload: payload({}) }
    ]);
    const primeira = await finalizarRecuperacaoComercial(cx.db, { vendaId: 520, operadorId: 4 });
    const segunda = await finalizarRecuperacaoComercial(cx.db, { vendaId: 520, operadorId: 4 });
    assert.equal(primeira.sucesso, true);
    assert.equal(primeira.nova_cobranca, false);
    assert.equal(primeira.fiscal_executada, false);
    assert.equal(segunda.ja_confirmada, true);
    assert.equal(segunda.recebimento_novo, false);
    await cx.close();
  });

  it('não confirma NSU sem estado, UNKNOWN, timeout, recusa ou venda sem pagamento', async () => {
    const cx = await base();
    await vender(cx, { id: 502, total: 20, valor_fiscal: 20, status: 'aguardando_pagamento' }, [
      { id: 21, status: 'pendente', valor: 20, nsu: '999', payload: payload({}) }
    ]);
    const nsu = await finalizarRecuperacaoComercial(cx.db, { vendaId: 502, operadorId: 4 });
    assert.equal(nsu.codigo, 'AGUARDANDO_CONSULTA');
    assert.equal(nsu.nova_cobranca, false);

    await vender(cx, { id: 503, total: 10, valor_fiscal: 10, status: 'aguardando_pagamento' }, [
      { id: 22, status: 'pendente', valor: 10, payload: payload({ financialState: 'UNKNOWN' }) }
    ]);
    const unknown = await finalizarRecuperacaoComercial(cx.db, { vendaId: 503, operadorId: 4 });
    assert.equal(unknown.codigo, 'INCONCLUSIVO');

    await vender(cx, { id: 504, total: 10, valor_fiscal: 10, status: 'aguardando_pagamento' }, [
      {
        id: 23,
        status: 'pendente',
        valor: 10,
        payload: payload({
          financialState: 'UNKNOWN',
          codigoDestaxa: '09',
          parametros: { transacao_resposta: '078' }
        })
      }
    ]);
    const timeout = await finalizarRecuperacaoComercial(cx.db, { vendaId: 504, operadorId: 4 });
    assert.equal(timeout.codigo, 'INCONCLUSIVO');
    assert.notEqual(timeout.codigo, 'RECUSADO_CONFIRMADO');

    await vender(cx, { id: 505, total: 10, valor_fiscal: 10, status: 'aguardando_pagamento' }, [
      { id: 24, status: 'negado', valor: 10, payload: payload({ financialState: 'CONFIRMED_DENIED' }) }
    ]);
    const recusa = await finalizarRecuperacaoComercial(cx.db, { vendaId: 505, operadorId: 4 });
    assert.equal(recusa.sucesso, false);
    assert.notEqual(recusa.codigo, 'APROVADO_CONFIRMADO');

    await vender(cx, { id: 506, total: 10, valor_fiscal: 10, status: 'aguardando_pagamento' }, []);
    const vazio = await finalizarRecuperacaoComercial(cx.db, { vendaId: 506, operadorId: 4 });
    assert.equal(vazio.codigo, 'SEM_PAGAMENTO');
    const estoque = await cx.get('SELECT estoque_atual FROM produtos WHERE id = 9');
    assert.equal(estoque.estoque_atual, 10);
    await cx.close();
  });

  it('preserva várias tentativas, recusa parcial e reverte falha antes do commit', async () => {
    const cx = await base();
    await vender(cx, { id: 507, total: 20, valor_fiscal: 20, status: 'aguardando_pagamento' }, [
      aprovado,
      { id: 12, status: 'negado', valor: 20, payload: payload({ financialState: 'CONFIRMED_DENIED' }) }
    ]);
    const multi = await finalizarRecuperacaoComercial(cx.db, { vendaId: 507, operadorId: 4 });
    const tentativas = await new Promise((resolve, reject) => {
      cx.db.all('SELECT id, status, nsu FROM tef_transacoes WHERE venda_id = 507 ORDER BY id', (err, rows) => (
        err ? reject(err) : resolve(rows)
      ));
    });
    assert.equal(multi.sucesso, true);
    assert.deepEqual(tentativas.map((linha) => linha.status), ['aprovado', 'negado']);
    assert.equal(tentativas[0].nsu, '30001');

    await vender(cx, { id: 508, total: 40, valor_fiscal: 40, status: 'aguardando_pagamento' }, [
      { ...aprovado, id: 31, valor: 10 }
    ]);
    const parcial = await finalizarRecuperacaoComercial(cx.db, { vendaId: 508, operadorId: 4 });
    assert.equal(parcial.codigo, 'PAGAMENTO_PARCIAL');

    await new Promise((resolve, reject) => {
      cx.db.run(
        `INSERT INTO venda_recebimentos (venda_id, tipo_recebimento, forma_pagamento, valor, status)
         VALUES (509, 'fiscal', 'dinheiro', 5, 'registrado')`,
        (err) => (err ? reject(err) : resolve())
      );
    });
    await vender(cx, { id: 509, total: 20, valor_fiscal: 20, status: 'aguardando_pagamento' }, [
      { ...aprovado, id: 32 }
    ]);
    const comParcial = await finalizarRecuperacaoComercial(cx.db, { vendaId: 509, operadorId: 4 });
    assert.equal(comParcial.codigo, 'PAGAMENTO_PARCIAL');

    await vender(cx, { id: 510, total: 20, valor_fiscal: 20, status: 'aguardando_pagamento' }, [
      { ...aprovado, id: 33 }
    ]);
    const falha = await finalizarRecuperacaoComercial(cx.db, {
      vendaId: 510,
      operadorId: 4,
      falharAntesDoCommit() { throw new Error('queda'); }
    });
    const venda = await cx.get('SELECT status FROM vendas WHERE id = 510');
    const pags = await cx.get('SELECT COUNT(*) AS c FROM venda_pagamentos WHERE venda_id = 510');
    assert.equal(falha.codigo, 'FINALIZACAO_REVERTIDA');
    assert.equal(venda.status, 'aguardando_pagamento');
    assert.equal(pags.c, 0);
    await cx.close();
  });

  it('duas chamadas simultâneas e venda já quitada não duplicam estoque nem nota', async () => {
    const cx = await base();
    await vender(cx, { id: 511, total: 20, valor_fiscal: 20, status: 'aguardando_pagamento' }, [
      { ...aprovado, id: 41 }
    ]);
    const dupla = await Promise.all([
      finalizarRecuperacaoComercial(cx.db, { vendaId: 511, operadorId: 4 }),
      finalizarRecuperacaoComercial(cx.db, { vendaId: 511, operadorId: 4 })
    ]);
    const estoque = await cx.get('SELECT estoque_atual FROM produtos WHERE id = 9');
    const pags = await cx.get('SELECT COUNT(*) AS c FROM venda_pagamentos WHERE venda_id = 511');
    assert.equal(dupla.filter((item) => item.sucesso === true).length, 2);
    assert.equal(dupla.filter((item) => item.ja_confirmada === true).length, 1);
    assert.equal(dupla.every((item) => item.fiscal_executada === false), true);
    assert.equal(estoque.estoque_atual, 8);
    assert.equal(pags.c, 1);

    await vender(cx, {
      id: 512,
      total: 20,
      valor_fiscal: 20,
      status: 'concluida',
      status_pagamento: 'quitada',
      tef_transacao_id: 42
    }, [{ ...aprovado, id: 42 }]);
    const fiscal = await finalizarRecuperacaoComercial(cx.db, { vendaId: 512, operadorId: 4 });
    assert.equal(fiscal.ja_confirmada, true);
    assert.equal(fiscal.fiscal_executada, false);
    assert.equal(fiscal.fiscal_pendente, true);
    assert.equal((await cx.get('SELECT estoque_atual FROM produtos WHERE id = 9')).estoque_atual, 8);
    await cx.close();
  });

  it('o operador cancela pendente sem NSU e não cancela venda com captura', async () => {
    const cx = await base();
    await vender(cx, { id: 520, total: 25, valor_fiscal: 25, status: 'aguardando_pagamento' }, [
      { id: 70, status: 'pendente', valor: 25, payload: payload({ financialState: 'UNKNOWN' }) }
    ]);
    const cancelou = await cancelarVendaInterrompidaSemCaptura(cx.db, { vendaId: 520, operadorId: 4 });
    const deNovo = await cancelarVendaInterrompidaSemCaptura(cx.db, { vendaId: 520, operadorId: 4 });
    const venda = await cx.get('SELECT status, cancelada FROM vendas WHERE id = 520');
    const tef = await cx.get('SELECT status, nsu FROM tef_transacoes WHERE id = 70');
    assert.equal(cancelou.sucesso, true);
    assert.equal(cancelou.nova_cobranca, false);
    assert.equal(deNovo.ja_cancelada, true);
    assert.equal(venda.status, 'cancelada');
    assert.equal(venda.cancelada, 1);
    assert.equal(tef.status, 'nao_realizada');
    assert.equal(tef.nsu, null);

    await vender(cx, { id: 521, total: 27.4, valor_fiscal: 27.4, status: 'aguardando_pagamento' }, [aprovado]);
    const bloqueio = await cancelarVendaInterrompidaSemCaptura(cx.db, { vendaId: 521, operadorId: 4 });
    const protegida = await cx.get('SELECT status FROM vendas WHERE id = 521');
    const tefAprovado = await cx.get('SELECT status, nsu FROM tef_transacoes WHERE id = 11');
    assert.equal(bloqueio.codigo, 'CANCELAMENTO_BLOQUEADO_CAPTURA');
    assert.equal(protegida.status, 'aguardando_pagamento');
    assert.equal(tefAprovado.status, 'aprovado');
    assert.equal(tefAprovado.nsu, '30001');
    await cx.close();
  });

  it('não chama a DLL', () => {
    const fonte = fs.readFileSync(
      path.join(__dirname, '../../backend/services/vendas/vendaRecuperacaoComercial.js'),
      'utf8'
    );
    assert.equal(fonte.includes('iniciaTransacaoDestaxa'), false);
    assert.equal(fonte.includes('DestaxaNativeHostClient'), false);
    assert.equal(fonte.includes('emitirFiscalSeSolicitado'), false);
  });
});
