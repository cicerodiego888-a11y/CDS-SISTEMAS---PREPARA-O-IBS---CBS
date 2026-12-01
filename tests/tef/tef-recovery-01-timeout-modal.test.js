/**
 * TEF-RECOVERY-01 — timeout operacional 120s + política pós-timeout + modal automático.
 * Sem NativeHost, DLL, PinPad, CRT real ou reconciliação do TEF 7.
 *
 * Executar: node tests/tef/tef-recovery-01-timeout-modal.test.js
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3').verbose();

const {
  TIMEOUT_OPERACIONAL_PADRAO_MS,
  ENV_CHAVE,
  resolverTimeoutOperacionalMs,
  resolverTimeoutHttpVendaMs,
  inspecionarTimeoutOperacional
} = require('../../backend/services/tef/tefTimeoutConfig');
const {
  criarSessao,
  aplicarEvento,
  MENSAGENS
} = require('../../frontend/pdv/js/pdvTefProgressoVisual.js');
const {
  aplicarResultadoTardio,
  decidirConsumoTef,
  marcarTimeout
} = require('../../backend/services/tef/tefMaquinaEstadosFinanceira');

let passou = 0;
let falhou = 0;

async function test(nome, fn) {
  try {
    await fn();
    passou += 1;
    console.log(`  OK  ${nome}`);
  } catch (error) {
    falhou += 1;
    console.error(`  FALHOU  ${nome}`);
    console.error(`         ${error && error.stack ? error.stack : error}`);
  }
}

function lerTef7() {
  const dbPath = 'C:/ProgramData/MercantilFiscal/dados/mercadao.db';
  if (!fs.existsSync(dbPath)) return null;
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(dbPath, sqlite3.OPEN_READONLY);
    db.get(
      'SELECT id, status, venda_id, nsu, autorizacao FROM tef_transacoes WHERE id = 7',
      (err, row) => {
        db.close();
        if (err) reject(err);
        else resolve(row || null);
      }
    );
  });
}

async function main() {
  console.log('\n=== TEF-RECOVERY-01 — inventário / timeout / UX / idempotência ===\n');

  await test('timeout padrão centralizado = 120000ms', () => {
    const env = { ...process.env };
    delete env[ENV_CHAVE];
    assert.strictEqual(resolverTimeoutOperacionalMs(env), 120000);
    assert.strictEqual(TIMEOUT_OPERACIONAL_PADRAO_MS, 120000);
  });

  await test('TEF_TIMEOUT_MS sobrescreve o padrão', () => {
    assert.strictEqual(resolverTimeoutOperacionalMs({ [ENV_CHAVE]: '90000' }), 90000);
  });

  await test('HTTP venda = operacional + 30s', () => {
    assert.strictEqual(resolverTimeoutHttpVendaMs({ [ENV_CHAVE]: '120000' }), 150000);
  });

  await test('inspeção documenta provider sem timeout global', () => {
    const info = inspecionarTimeoutOperacional({});
    assert.strictEqual(info.operacionalMs, 120000);
    assert.ok(String(info.providerGlobalTimeout).includes('NAO_DOCUMENTADO'));
  });

  await test('TefManager usa tefTimeoutConfig (não 30000 hardcoded)', () => {
    const src = fs.readFileSync(
      path.join(__dirname, '../../backend/services/tef/TefManager.js'),
      'utf8'
    );
    assert.ok(src.includes("require('./tefTimeoutConfig')"));
    assert.ok(src.includes('resolverTimeoutOperacionalMs'));
    assert.ok(!/this\.timeout\s*=\s*Number\(process\.env\.TEF_TIMEOUT_MS\)\s*\|\|\s*30000/.test(src));
  });

  await test('35s < 120s: espera operacional acomodaria CRT de 35s', () => {
    assert.ok(35000 < resolverTimeoutOperacionalMs({}));
  });

  await test('67s < 120s: espera operacional acomodaria CRT do incidente TEF7', () => {
    assert.ok(67000 < resolverTimeoutOperacionalMs({}));
    assert.ok(67000 > 30000, 'prova: antigo 30s era insuficiente para 67s');
  });

  await test('CRT acima do novo limite ainda marca UNKNOWN sem liberar nova cobrança', () => {
    const reg = marcarTimeout({
      id: 7,
      status: 'pendente',
      idempotency_key: 'tef-fp-demo',
      payload_retorno: { financialState: 'UNKNOWN' }
    });
    assert.strictEqual(reg.financialState, 'UNKNOWN');
    assert.strictEqual(reg.novaCobranca, false);
    assert.strictEqual(reg.bloqueada, true);
    assert.strictEqual(reg.recusa, false);
    assert.strictEqual(reg.cancelada, false);
  });

  await test('resultado tardio aprovado correlaciona e exige retomada (sem nova cobrança)', () => {
    const aplicacao = aplicarResultadoTardio({
      id: 7,
      status: 'pendente',
      nsu: null,
      autorizacao: null,
      payload_retorno: { financialState: 'UNKNOWN', timeoutLocal: true }
    }, {
      transacaoId: '7',
      codigo: '00',
      nsu: '2897',
      autorizacao: '211139'
    });
    assert.strictEqual(aplicacao.estado, 'CONFIRMED_SUCCESS');
    assert.strictEqual(aplicacao.novaCobranca, false);
    const consumo = decidirConsumoTef({
      pagamento: { tef_transacao_id: 7, valor: 1 },
      transacao: {
        id: 7,
        status: 'pendente',
        valor: 1,
        nsu: '2897',
        autorizacao: '211139',
        financialState: 'CONFIRMED_SUCCESS',
        payload_retorno: { financialState: 'CONFIRMED_SUCCESS' }
      },
      itensComerciais: [{ produto_id: 595, quantidade: 1 }]
    });
    assert.strictEqual(consumo.novaCobranca, false);
    assert.strictEqual(consumo.reutilizar, false);
    assert.ok(/reconciliada|aprovação/i.test(String(consumo.erro || '')));
  });

  await test('resultado tardio recusado não gera nova cobrança', () => {
    const aplicacao = aplicarResultadoTardio({
      id: 8,
      status: 'pendente',
      payload_retorno: { financialState: 'UNKNOWN' }
    }, {
      transacaoId: '8',
      codigo: '03',
      nsu: '1',
      autorizacao: 'x'
    });
    assert.strictEqual(aplicacao.estado, 'CONFIRMED_DENIED');
    assert.strictEqual(aplicacao.novaCobranca, false);
  });

  await test('resultado tardio duplicado é idempotente', () => {
    const segunda = aplicarResultadoTardio({
      id: 7,
      status: 'pendente',
      nsu: '2897',
      autorizacao: '211139',
      payload_retorno: {
        financialState: 'CONFIRMED_SUCCESS',
        resultadoTardio: { codigo: '00', sequencia: 1 }
      },
      financialState: 'CONFIRMED_SUCCESS'
    }, {
      transacaoId: '7',
      codigo: '00',
      nsu: '2897',
      autorizacao: '211139'
    });
    assert.strictEqual(segunda.idempotente, true);
    assert.strictEqual(segunda.novaCobranca, false);
  });

  await test('UX: timeout visual permanece em verificação (não conclui)', () => {
    const sessao = criarSessao({ valor: 1 });
    aplicarEvento(sessao, { tipo: 'ENVIANDO', fonte: 'local' });
    aplicarEvento(sessao, { tipo: 'VINCULO_IDENTIDADE', transacaoId: '7', fonte: 'local' });
    const snap = aplicarEvento(sessao, {
      tipo: 'TIMEOUT',
      codigo: 'TIMEOUT',
      financialState: 'UNKNOWN',
      transacaoId: '7',
      fonte: 'local',
      inconclusivo: true
    });
    assert.strictEqual(snap.verificando, true);
    assert.strictEqual(snap.concluido, false);
    assert.strictEqual(snap.mensagem, MENSAGENS.VERIFICANDO);
  });

  await test('UX: aprovação sem venda não conclui', () => {
    const sessao = criarSessao({ valor: 1 });
    aplicarEvento(sessao, { tipo: 'ENVIANDO', fonte: 'local' });
    aplicarEvento(sessao, { tipo: 'VINCULO_IDENTIDADE', transacaoId: '7', fonte: 'local' });
    aplicarEvento(sessao, {
      tipo: 'APROVADO',
      financialState: 'CONFIRMED_SUCCESS',
      transacaoId: '7',
      fonte: 'local'
    });
    const snap = aplicarEvento(sessao, {
      tipo: 'VENDA_CONCLUIDA',
      vendaId: 70,
      tefVinculada: false,
      fonte: 'local'
    });
    assert.strictEqual(snap.concluido, false);
  });

  await test('UX: venda + vínculo permite conclusão', () => {
    const sessao = criarSessao({ valor: 1 });
    aplicarEvento(sessao, { tipo: 'ENVIANDO', fonte: 'local' });
    aplicarEvento(sessao, { tipo: 'VINCULO_IDENTIDADE', transacaoId: '7', fonte: 'local' });
    aplicarEvento(sessao, {
      tipo: 'APROVADO',
      financialState: 'CONFIRMED_SUCCESS',
      transacaoId: '7',
      fonte: 'local'
    });
    aplicarEvento(sessao, { tipo: 'PERSISTINDO_VENDA', fonte: 'local' });
    aplicarEvento(sessao, {
      tipo: 'TEF_VINCULADO',
      vendaId: 70,
      tefVinculada: true,
      fonte: 'local'
    });
    const snap = aplicarEvento(sessao, {
      tipo: 'VENDA_CONCLUIDA',
      vendaId: 70,
      tefVinculada: true,
      fonte: 'local'
    });
    assert.strictEqual(snap.concluido, true);
  });

  await test('fluxo automático PDV persiste venda antes do TEF e confirma depois', () => {
    const src = fs.readFileSync(
      path.join(__dirname, '../../frontend/pdv/js/pdv.js'),
      'utf8'
    );
    assert.ok(src.includes('persistirVendaAguardandoTefPdv'));
    assert.ok(src.includes('confirmarVendaComTefPdv'));
    assert.ok(src.includes('aguardar_autorizacao_tef: true'));
    assert.ok(src.includes('venda_id: vendaAguardandoTefId'));
    assert.ok(src.includes('processarPagamentosMistosTEF(pagamentosMistos, {'));
    assert.ok(src.includes('retornoTef.inconclusivo === true'));
    assert.ok(src.includes('ehBloqueioPreAutorizacaoTef'));
    assert.ok(src.includes('AUTORIZACAO_NAO_INICIADA'));
  });

  await test('TEF 7 permanece recuperado (aprovado + venda vinculada) sem alteração nesta sprint', async () => {
    const row = await lerTef7();
    if (!row) {
      console.log('  (skip db — TEF 7 ausente neste ambiente)');
      return;
    }
    assert.strictEqual(row.status, 'aprovado');
    assert.ok(row.venda_id != null);
    assert.strictEqual(String(row.nsu), '2897');
    assert.strictEqual(String(row.autorizacao), '211139');
  });

  console.log(`\n${passou} ok, ${falhou} falha(s)`);
  if (falhou > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
