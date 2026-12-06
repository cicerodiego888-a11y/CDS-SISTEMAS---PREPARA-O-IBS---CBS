/**
 * Ciclo de aprovação TEF sem venda. Banco temporário em memória.
 * Executar: node tests/tef/tef-ciclo-comercial-regressao.test.js
 */
'use strict';

const assert = require('assert');
const { DatabaseSync } = require('node:sqlite');
const { marcarTimeout, aplicarResultadoTardio } = require('../../backend/services/tef/tefMaquinaEstadosFinanceira');
const {
  classificarAprovacao,
  avaliarRetomada,
  concluirNoBanco,
  liberarNoBanco
} = require('../../backend/services/tef/tefCicloComercial');

let passou = 0;
let falhou = 0;

function test(nome, fn) {
  try {
    fn();
    passou += 1;
    console.log(`  OK  ${nome}`);
  } catch (error) {
    falhou += 1;
    console.error(`  FALHOU  ${nome}`);
    console.error(`         ${error && error.stack ? error.stack : error}`);
  }
}

function banco() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE tef_transacoes (
      id INTEGER PRIMARY KEY,
      status TEXT,
      venda_id INTEGER,
      valor REAL,
      nsu TEXT,
      autorizacao TEXT,
      idempotency_key TEXT,
      reconciliada INTEGER,
      quarentena_liberada INTEGER DEFAULT 0
    );
    CREATE TABLE vendas (
      id INTEGER PRIMARY KEY,
      total REAL,
      status TEXT,
      tef_transacao_id INTEGER,
      empresa_id INTEGER,
      unidade_id INTEGER,
      idempotency_key TEXT
    );
    CREATE TABLE vendas_itens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      venda_id INTEGER,
      produto_id INTEGER,
      quantidade REAL,
      preco REAL
    );
    CREATE TABLE tef_auditoria_ciclo (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      transacao_id INTEGER,
      evento TEXT,
      detalhe TEXT
    );
  `);
  return db;
}

function tef6(extra = {}) {
  return {
    id: 6,
    status: 'aprovado',
    venda_id: null,
    valor: 1,
    nsu: '2889',
    autorizacao: '211139',
    idempotency_key: 'tef-fp-a3560cb466d220dfc5e722b4d8434ed8',
    reconciliada: true,
    financialState: 'CONFIRMED_SUCCESS',
    ...extra
  };
}

const itens = [{ produto_id: 15, quantidade: 1, preco: 1 }];

function inserir(db, registro) {
  db.prepare(`
    INSERT INTO tef_transacoes (id, status, venda_id, valor, nsu, autorizacao, idempotency_key, reconciliada)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    registro.id,
    registro.status,
    registro.venda_id,
    registro.valor,
    registro.nsu,
    registro.autorizacao,
    registro.idempotency_key,
    registro.reconciliada ? 1 : 0
  );
}

test('timeout seguido de aprovação tardia não cobra de novo', () => {
  const timeout = marcarTimeout({ id: 6, status: 'pendente', idempotency_key: tef6().idempotency_key });
  assert.strictEqual(timeout.estado, 'UNKNOWN');
  assert.strictEqual(timeout.novaCobranca, false);
  const tardio = aplicarResultadoTardio({
    id: 6,
    status: 'pendente',
    payload_retorno: { estadoMaquina: 'UNKNOWN', financialState: 'UNKNOWN' }
  }, { transacaoId: 6, codigo: '00', nsu: '2889', autorizacao: '211139' });
  assert.strictEqual(tardio.estado, 'CONFIRMED_SUCCESS');
  assert.strictEqual(tardio.novaCobranca, false);
});

test('falha ao concluir a venda preserva a aprovação', () => {
  const db = banco();
  inserir(db, tef6());
  assert.throws(() => concluirNoBanco(db, tef6(), {
    itens,
    valor: 1,
    idempotencyVenda: 'venda-tef6',
    falharVinculo: true
  }));
  const linha = db.prepare('SELECT status, venda_id, nsu FROM tef_transacoes WHERE id = 6').get();
  const vendas = db.prepare('SELECT COUNT(*) AS qtd FROM vendas').get();
  assert.strictEqual(linha.status, 'aprovado');
  assert.strictEqual(linha.venda_id, null);
  assert.strictEqual(linha.nsu, '2889');
  assert.strictEqual(vendas.qtd, 0);
});

test('reinício mantém aprovação sem venda', () => {
  const classe = classificarAprovacao(tef6());
  assert.strictEqual(classe.estado, 'APROVACAO_PENDENTE_DE_VENDA');
  assert.strictEqual(classe.novaCobranca, false);
});

test('retomada após reinício vincula a venda real', () => {
  const db = banco();
  inserir(db, tef6());
  const resultado = concluirNoBanco(db, tef6(), { itens, valor: 1, empresa_id: 1, unidade_id: 5, idempotencyVenda: 'venda-tef6' });
  assert.strictEqual(resultado.novaCobranca, false);
  const linha = db.prepare('SELECT venda_id, nsu, autorizacao FROM tef_transacoes WHERE id = 6').get();
  const item = db.prepare('SELECT produto_id, quantidade FROM vendas_itens WHERE venda_id = ?').get(resultado.vendaId);
  assert.strictEqual(linha.venda_id, resultado.vendaId);
  assert.strictEqual(linha.nsu, '2889');
  assert.strictEqual(item.produto_id, 15);
});

test('venda criada com falha de vínculo não deixa aprovação apagada', () => {
  const db = banco();
  inserir(db, tef6());
  assert.throws(() => concluirNoBanco(db, tef6(), { itens, valor: 1, falharVinculo: true }));
  assert.strictEqual(db.prepare('SELECT venda_id FROM tef_transacoes WHERE id = 6').get().venda_id, null);
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS qtd FROM vendas').get().qtd, 0);
});

test('repetição da conclusão não cria outra venda', () => {
  const db = banco();
  inserir(db, tef6());
  const primeira = concluirNoBanco(db, tef6(), { itens, valor: 1, idempotencyVenda: 'venda-tef6' });
  const recarregada = { ...tef6(), venda_id: primeira.vendaId };
  const segunda = concluirNoBanco(db, recarregada, { itens, valor: 1, idempotencyVenda: 'venda-tef6' });
  assert.strictEqual(segunda.idempotente, true);
  assert.strictEqual(segunda.vendaId, primeira.vendaId);
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS qtd FROM vendas').get().qtd, 1);
});

test('venda existente recebe só o vínculo faltante', () => {
  const db = banco();
  inserir(db, tef6());
  db.prepare(`INSERT INTO vendas (id, total, status, tef_transacao_id, idempotency_key) VALUES (70, 1, 'concluida', NULL, 'venda-70')`).run();
  db.prepare('INSERT INTO vendas_itens (venda_id, produto_id, quantidade, preco) VALUES (70, 15, 1, 1)').run();
  const resultado = concluirNoBanco(db, tef6(), { vendaId: 70, itens, valor: 1 });
  assert.strictEqual(resultado.vendaId, 70);
  assert.strictEqual(db.prepare('SELECT tef_transacao_id FROM vendas WHERE id = 70').get().tef_transacao_id, 6);
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS qtd FROM vendas').get().qtd, 1);
});

test('valor divergente não vincula e não cobra', () => {
  const retomada = avaliarRetomada(tef6(), { itens, valor: 2 });
  assert.strictEqual(retomada.reutilizar, false);
  assert.strictEqual(retomada.novaCobranca, false);
});

test('sem dados comerciais a venda não é criada', () => {
  const db = banco();
  inserir(db, tef6());
  const retomada = avaliarRetomada(tef6(), { itens: [], valor: 1 });
  assert.strictEqual(retomada.exigeConfirmacaoOperador, true);
  assert.strictEqual(retomada.criarVenda, false);
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS qtd FROM vendas').get().qtd, 0);
});

test('liberação antes do vínculo é recusada', () => {
  const db = banco();
  inserir(db, tef6());
  assert.throws(() => liberarNoBanco(db, tef6(), []), { code: 'QUARENTENA_NAO_LIBERADA' });
  assert.strictEqual(db.prepare('SELECT quarentena_liberada FROM tef_transacoes WHERE id = 6').get().quarentena_liberada, 0);
});

test('liberação formal depois do vínculo é idempotente', () => {
  const db = banco();
  inserir(db, tef6());
  const venda = concluirNoBanco(db, tef6(), { itens, valor: 1, idempotencyVenda: 'venda-tef6' });
  const ligada = { ...tef6(), venda_id: venda.vendaId };
  const primeira = liberarNoBanco(db, ligada, []);
  assert.strictEqual(primeira.liberado, true);
  const segunda = liberarNoBanco(db, { ...ligada, quarentenaLiberada: true }, []);
  assert.strictEqual(segunda.idempotente, true);
  assert.strictEqual(db.prepare('SELECT COUNT(*) AS qtd FROM tef_auditoria_ciclo WHERE evento = ?').get('QUARENTENA_LIBERADA').qtd, 1);
});

test('nenhuma etapa autoriza segunda cobrança e outra pendência bloqueia a liberação', () => {
  const db = banco();
  inserir(db, tef6());
  const venda = concluirNoBanco(db, tef6(), { itens, valor: 1 });
  assert.throws(() => liberarNoBanco(db, { ...tef6(), venda_id: venda.vendaId }, [
    { id: 9, status: 'pendente', venda_id: null }
  ]), { code: 'QUARENTENA_NAO_LIBERADA' });
  assert.strictEqual(db.prepare('SELECT status FROM tef_transacoes WHERE id = 6').get().status, 'aprovado');
});

console.log(`\n${passou} ok, ${falhou} falha(s)`);
if (falhou > 0) process.exitCode = 1;
