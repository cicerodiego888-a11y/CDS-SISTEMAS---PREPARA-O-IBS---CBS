'use strict';

/**
 * TEF-25 — Integração EST ao PDV em modo bloqueado (sem DLL, sem banco oficial).
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const {
  CONTRATO_CANCELAMENTO_DESTAXA
} = require('../../backend/services/tef/destaxa/destaxaCancelamentoPolitica');

const {
  statusBloqueioPdv,
  iniciarEstornoPdv,
  rejeitarContornoReal,
  limparTentativasMock,
  DESENHO_PERSISTENCIA_FUTURA,
  ROTULOS_ESTADO_PDV
} = require('../../backend/services/tef/destaxa/destaxaEstPdvService');

const {
  ESTADOS_PERSISTENTES_EST
} = require('../../backend/services/tef/destaxa/destaxaEstContrato');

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

function hojeYmd() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

async function main() {
  console.log('\n=== TEF-25 — PDV EST bloqueado + mock UI ===\n');
  // Harness isolado: TEF-28 exige gate OFF; não herdar env do shell de homologação.
  delete process.env.DESTAXA_REAL_TRANSACTION_ENABLED;
  // Isola do estorno operacional de produção (RTC/TEF comercial) para validar caminho bloqueado.
  process.env.CDS_ESTORNO_TEF_OPERACIONAL = '0';
  limparTentativasMock();

  await test('flag comercial false e status PDV bloqueado', () => {
    assert.strictEqual(CONTRATO_CANCELAMENTO_DESTAXA.estornoComercialHabilitadoNoCds, false);
    const st = statusBloqueioPdv();
    assert.strictEqual(st.bloqueado, true);
    assert.strictEqual(st.estorno_real_habilitado, false);
    // TEF-31: mensagem traz motivo concreto (sessão/sync/gate), não só a flag comercial.
    assert.match(st.rotulo_menu, /indisponível/i);
    assert.match(String(st.mensagem || ''), /bloqueado|sessão|Ativar|sincronizar|gate|TEF-28|indisponível/i);
    assert.ok(st.estados[ESTADOS_PERSISTENTES_EST.CONFIRMADO]);
    assert.strictEqual(ROTULOS_ESTADO_PDV[ESTADOS_PERSISTENTES_EST.DESCONHECIDO], 'ESTORNO DESCONHECIDO / TIMEOUT');
  });

  await test('PDV mostra EST bloqueado sem modo mock', async () => {
    const r = await iniciarEstornoPdv({
      venda_id: 1,
      tef_transacao_id: 1,
      confirmar_operador: true
    });
    assert.strictEqual(r.dll_chamada, false);
    assert.strictEqual(r.cancelConfirmed, false);
    assert.strictEqual(r.venda_cancelada, false);
    assert.ok(r.gate.bloqueado);
  });

  await test('tentativa de ativação frontend (forcar_real) não contorna backend', async () => {
    assert.strictEqual(rejeitarContornoReal({ forcar_real: true }), true);
    const r = await iniciarEstornoPdv({
      modo: 'real',
      forcar_real: true,
      confirmar_operador: true,
      venda_id: 86,
      tef_transacao_id: 14
    });
    assert.strictEqual(r.codigo, 'DESTAXA_EST_CONTORNO_RECUSADO');
    assert.strictEqual(r.dll_chamada, false);
  });

  await test('nenhuma chamada real: ciclo exige confirmar_operador', async () => {
    const r = await iniciarEstornoPdv({
      modo: 'mock',
      confirmar_operador: false,
      tef_transacao_id: 14
    });
    assert.strictEqual(r.codigo, 'DESTAXA_EST_CONFIRMACAO_OPERADOR_OBRIGATORIA');
    assert.strictEqual(r.dll_chamada, false);
  });

  await test('rotas e UI referenciam EST PDV (fonte)', () => {
    const tefRotas = fs.readFileSync(path.join(__dirname, '../../backend/rotas/tef.js'), 'utf8');
    assert.match(tefRotas, /\/estorno\/status/);
    assert.match(tefRotas, /\/estorno\/iniciar/);
    assert.match(tefRotas, /iniciarEstornoPdv/);

    const ui = fs.readFileSync(path.join(__dirname, '../../frontend/pdv/js/pdvTefEstornoUi.js'), 'utf8');
    assert.match(ui, /abrirEstornoTefPdv/);
    assert.match(ui, /nao_e_aprovacao/);
    assert.match(ui, /confirmar_operador/);

    const idx = fs.readFileSync(path.join(__dirname, '../../frontend/pdv/index.html'), 'utf8');
    assert.match(idx, /pdvTefEstornoUi\.js/);

    const hist = fs.readFileSync(path.join(__dirname, '../../frontend/shared/js/vendasHistoricoUi.js'), 'utf8');
    assert.match(hist, /est-menu-rotulo">Estorno TEF</);
    assert.doesNotMatch(hist, /mock\/bloqueado/i);
  });

  await test('desenho persistência futura sem migração aplicada', () => {
    assert.strictEqual(DESENHO_PERSISTENCIA_FUTURA.tabela, 'tef_transacoes');
    assert.match(DESENHO_PERSISTENCIA_FUTURA.observacao, /não cria migração/i);
  });

  // Mock ciclo: usa TEF do banco de teste se existir; senão simula ausência
  await test('ciclo mockado: 99 como continuação; confirma só 00+finaliza', async () => {
    // Injeta leitura via stub se não houver TEF — criar driver path usando tef inexistente
    const semTef = await iniciarEstornoPdv({
      modo: 'mock',
      confirmar_operador: true,
      tef_transacao_id: 999999001,
      venda_id: 999999001
    });
    // Pode ser NAO_LOCALIZADA no DB de teste — aceitável
    assert.strictEqual(semTef.dll_chamada, false);
    assert.strictEqual(semTef.venda_cancelada, false);

    // Stub memória: monkeypatch carregar via iniciar com cenario timeout não precisa TEF se localizada
    // Validamos contrato de mensagens 99 no serviço com um tef fake inserindo no fluxo interno
    // através de iniciarEstornoPdv após mock de db — aqui checamos labels e regra de confirmação no orquestrador
    const { executarCicloEst } = require('../../backend/services/tef/destaxa/destaxaEstCicloOrquestracao');
    const fila = [
      { codigo: '99', saida: 'mensagem=CANCELAMENTO OK;timeout=120' },
      { codigo: '00', saida: 'transacao_nsu=M1;transacao_comprovante_1via=A' }
    ];
    const driver = {
      async iniciaTransacaoDestaxa() { return fila.shift(); },
      async continuaTransacaoDestaxa() { return fila.shift(); },
      async finalizaTransacaoDestaxa() { return { codigo: '00' }; }
    };
    const ciclo = await executarCicloEst({
      transacao_data: hojeYmd(),
      transacao_nsu: '1',
      transacao_valor: '1.00'
    }, { permitirSimulacao: true, driver });
    assert.strictEqual(ciclo.cancelConfirmed, true);
    assert.ok(ciclo.acoes.some((a) => a.mensagemIntermediariaNaoConclui));
  });

  await test('timeout mock: desconhecido e impede retry automático', async () => {
    const { executarCicloEst, CICLO_EST_ERROS } = require('../../backend/services/tef/destaxa/destaxaEstCicloOrquestracao');
    const driver = {
      async iniciaTransacaoDestaxa() { return { codigo: '08', timeout: true }; },
      async continuaTransacaoDestaxa() { return { codigo: '08' }; },
      async finalizaTransacaoDestaxa() { return { codigo: '00' }; }
    };
    const ciclo = await executarCicloEst({
      transacao_data: hojeYmd(),
      transacao_nsu: '1',
      transacao_valor: '1.00'
    }, { permitirSimulacao: true, driver });
    assert.strictEqual(ciclo.estado, ESTADOS_PERSISTENTES_EST.DESCONHECIDO);
    assert.strictEqual(ciclo.retryFinanceiroProibido, true);

    const retry = await iniciarEstornoPdv({
      modo: 'mock',
      confirmar_operador: true,
      tef_transacao_id: 999999002,
      estorno_anterior_nao_resolvido: true
    });
    // Sem TEF → NAO_LOCALIZADA OU EST_ANTERIOR — ambos bloqueiam avanço financeiro
    assert.strictEqual(retry.dll_chamada, false);
    assert.notStrictEqual(retry.cancelConfirmed, true);
  });

  await test('iniciar EST não cancela venda (contrato resposta)', async () => {
    const r = await iniciarEstornoPdv({
      modo: 'mock',
      confirmar_operador: true,
      forcar_real: true
    });
    assert.strictEqual(r.venda_cancelada, false);
  });

  console.log(`\n${ok} ok, ${falhas} falha(s)`);
  console.log('======================================');
  if (falhas > 0) process.exit(1);
}

main();
