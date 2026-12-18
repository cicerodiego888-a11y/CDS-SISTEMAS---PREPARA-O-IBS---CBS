'use strict';

/**
 * DESTAXA-CPF-04 — config proprietário, CPF único, fiscal, ciclo de vida (banco isolado).
 * Sem DLL real, sem SEFAZ, sem TEF financeiro.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sqlite3 = require('sqlite3').verbose();

const cfg = require('../../backend/services/estoque/pdvSolicitarCpfConsumidorConfig');
const logica = require('../../backend/services/pdv/pdvCpfConsumidorLogica');
const { validarCpf } = require('../../backend/services/cadastro/documentoCpfCnpj');
const {
  OPERACOES_REAIS_PERMITIDAS,
  OPERACOES_COLETA_PERMITIDAS
} = require('../../backend/services/tef/destaxa/destaxaConstantes');
const { executarCicloCpf } = require('../../backend/services/tef/destaxa/destaxaCpfCicloOrquestracao');

const CPF_VALIDO = '52998224725';
assert.ok(validarCpf(CPF_VALIDO), 'fixture CPF deve ter DV válido');

let ok = 0;
let falhas = 0;

function test(nome, fn) {
  return Promise.resolve()
    .then(() => fn())
    .then(() => {
      ok += 1;
      console.log(`  OK  ${nome}`);
    })
    .catch((err) => {
      falhas += 1;
      console.error(`  FAIL  ${nome}`);
      console.error(`        ${err && err.stack ? err.stack : err}`);
    });
}

function criarDbIsolado() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cds-cpf04-'));
  const arquivo = path.join(dir, 'isolado.db');
  const db = new sqlite3.Database(arquivo);
  return new Promise((resolve, reject) => {
    db.serialize(() => {
      db.run(`CREATE TABLE configuracoes (
        chave TEXT PRIMARY KEY,
        valor TEXT,
        tipo TEXT,
        descricao TEXT,
        updated_at TEXT
      )`, (err) => {
        if (err) return reject(err);
        resolve({ db, arquivo, dir });
      });
    });
  });
}

function fecharDb(ctx) {
  return new Promise((resolve) => {
    ctx.db.close(() => {
      try { fs.unlinkSync(ctx.arquivo); } catch (_) { /* ignore */ }
      try { fs.rmdirSync(ctx.dir); } catch (_) { /* ignore */ }
      resolve();
    });
  });
}

function salvarAsync(db, entrada) {
  return new Promise((resolve, reject) => {
    cfg.salvar(db, entrada, (err, dados) => (err ? reject(err) : resolve(dados)));
  });
}

function lerAsync(db) {
  return new Promise((resolve, reject) => {
    cfg.ler(db, (err, dados) => (err ? reject(err) : resolve(dados)));
  });
}

function criarDriverScript(script) {
  const fila = [...script.iniciaContinua];
  let finalizaResp = script.finaliza;
  return {
    async iniciaTransacaoDestaxa() {
      const step = fila.shift();
      if (!step) throw new Error('esgotado');
      return step;
    },
    async continuaTransacaoDestaxa() {
      const step = fila.shift();
      if (!step) throw new Error('esgotado');
      return step;
    },
    async finalizaTransacaoDestaxa() {
      const r = finalizaResp;
      finalizaResp = null;
      return r;
    }
  };
}

async function main() {
  console.log('\n=== DESTAXA-CPF-04 — CPF consumidor config + fiscal ===\n');
  cfg._resetCacheForTests();

  let ctx;
  await test('config PinPad ativada persiste (banco isolado)', async () => {
    ctx = await criarDbIsolado();
    const salva = await salvarAsync(ctx.db, { solicitar: true, modalidade: 'PINPAD' });
    assert.strictEqual(salva.solicitar, true);
    assert.strictEqual(salva.modalidade, 'PINPAD');
    const lida = await lerAsync(ctx.db);
    assert.strictEqual(lida.solicitar, true);
    assert.strictEqual(lida.modalidade, 'PINPAD');
  });

  await test('config Teclado ativada persiste', async () => {
    const salva = await salvarAsync(ctx.db, { solicitar: true, modalidade: 'TECLADO' });
    assert.strictEqual(salva.modalidade, 'TECLADO');
    const lida = await lerAsync(ctx.db);
    assert.strictEqual(lida.modalidade, 'TECLADO');
  });

  await test('config desmarcada: não solicitar; modalidade volta ao padrão', async () => {
    const salva = await salvarAsync(ctx.db, { solicitar: false, modalidade: 'TECLADO' });
    assert.strictEqual(salva.solicitar, false);
    assert.strictEqual(salva.modalidade, 'PINPAD');
  });

  await test('usuário sem SUPER_ADMIN não altera (middleware)', () => {
    const req = { user: { perfil: 'OPERADOR' } };
    const res = {
      statusCode: 200,
      body: null,
      status(c) { this.statusCode = c; return this; },
      json(b) { this.body = b; return this; }
    };
    let nextCalled = false;
    cfg.exigirSuperAdminAlteracao(req, res, () => { nextCalled = true; });
    assert.strictEqual(res.statusCode, 403);
    assert.strictEqual(nextCalled, false);
    const reqOk = { user: { perfil: 'SUPER_ADMIN' } };
    const resOk = { status() { return this; }, json() { return this; } };
    cfg.exigirSuperAdminAlteracao(reqOk, resOk, () => { nextCalled = true; });
    assert.strictEqual(nextCalled, true);
  });

  await test('CPF válido aceito; inválido rejeitado', () => {
    assert.strictEqual(logica.normalizarCpfConsumidor(CPF_VALIDO).ok, true);
    assert.strictEqual(logica.normalizarCpfConsumidor('12345678901').ok, false);
    assert.strictEqual(logica.normalizarCpfConsumidor('123').ok, false);
    assert.strictEqual(logica.normalizarCpfConsumidor('').ok, false);
  });

  await test('CPF-07: início de venda nunca oferece coleta automática', () => {
    assert.strictEqual(logica.deveOferecerColetaInicioVenda({
      config: { solicitar: true, modalidade: 'PINPAD' },
      cpfAtual: null,
      carrinhoLength: 0
    }), false);
    assert.strictEqual(logica.deveOferecerColetaInicioVenda({
      config: { solicitar: false },
      cpfAtual: null,
      carrinhoLength: 0
    }), false);
    assert.strictEqual(logica.deveOferecerColetaInicioVenda({
      config: { solicitar: true },
      cpfAtual: CPF_VALIDO,
      carrinhoLength: 0
    }), false);
  });

  await test('CPF PinPad e teclado alimentam o mesmo campo fiscal', () => {
    const viaPinpad = logica.resolverCpfCnpjNotaFinalizacao({
      cpfSessao: CPF_VALIDO,
      cpfModalFiscal: null,
      emitirFiscal: true
    });
    const viaTeclado = logica.resolverCpfCnpjNotaFinalizacao({
      cpfSessao: CPF_VALIDO,
      cpfModalFiscal: null,
      emitirFiscal: false
    });
    assert.strictEqual(viaPinpad.ok, true);
    assert.strictEqual(viaPinpad.valor, CPF_VALIDO);
    assert.strictEqual(viaTeclado.valor, CPF_VALIDO);
  });

  await test('não perguntar de novo se já existe CPF', () => {
    assert.strictEqual(logica.devePularModalFiscalCpf({ cpfSessao: CPF_VALIDO }), true);
    assert.strictEqual(logica.devePularModalFiscalCpf({ cpfSessao: null }), false);
  });

  await test('persistência associada / snapshot mental: mesma string na venda', () => {
    const venda = { id: 1, cpf_cnpj_nota: null };
    const r = logica.resolverCpfCnpjNotaFinalizacao({
      cpfSessao: CPF_VALIDO,
      cpfModalFiscal: null,
      emitirFiscal: true
    });
    venda.cpf_cnpj_nota = r.valor;
    assert.strictEqual(venda.cpf_cnpj_nota, CPF_VALIDO);
  });

  await test('recuperação de venda aberta preserva CPF (simulado)', () => {
    const snap = { cpf_cnpj_nota: CPF_VALIDO, carrinho: [{ id: 1 }] };
    const restaurado = snap.cpf_cnpj_nota;
    assert.strictEqual(restaurado, CPF_VALIDO);
    assert.strictEqual(logica.devePularModalFiscalCpf({ cpfSessao: restaurado }), true);
  });

  await test('cancelamento limpa contexto; nova venda não herda', () => {
    let sessao = CPF_VALIDO;
    sessao = logica.limparSessaoParaNovaVenda();
    assert.strictEqual(sessao, null);
    assert.strictEqual(logica.deveOferecerColetaInicioVenda({
      config: { solicitar: true },
      cpfAtual: sessao,
      carrinhoLength: 0
    }), false);
  });

  await test('conflito sessão vs modal não sobrescreve', () => {
    const r = logica.resolverCpfCnpjNotaFinalizacao({
      cpfSessao: CPF_VALIDO,
      cpfModalFiscal: '39053344705',
      emitirFiscal: true
    });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.codigo, 'CPF_CONFLITO');
  });

  await test('ausência de NSU/pagamento na coleta (ciclo mock)', async () => {
    // Usa CPF com DV válido no retorno mock
    const driver = criarDriverScript({
      iniciaContinua: [
        { codigo: '99', saida: 'mensagem=AGUARDE' },
        { codigo: '00', saida: `informacao=${CPF_VALIDO}` }
      ],
      finaliza: { codigo: '00' }
    });
    const r = await executarCicloCpf({}, { driver, permitirSimulacao: true });
    assert.strictEqual(r.sucesso, true);
    assert.strictEqual(r.cpf, CPF_VALIDO);
    assert.strictEqual(r.nsu, null);
    assert.strictEqual(r.pagamentoCriado, false);
    assert.strictEqual(r.financialState, 'UNCHANGED');
  });

  await test('regressão allowlist CRT / coleta CPF', () => {
    assert.deepStrictEqual([...OPERACOES_REAIS_PERMITIDAS], ['CRT']);
    assert.deepStrictEqual([...OPERACOES_COLETA_PERMITIDAS], ['CPF']);
  });

  if (ctx) await fecharDb(ctx);
  cfg._resetCacheForTests();

  console.log(`\n=== Resultado CPF-04: ${ok} ok, ${falhas} falha(s) ===\n`);
  process.exit(falhas > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
