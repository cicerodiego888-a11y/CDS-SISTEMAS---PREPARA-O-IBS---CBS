'use strict';

/**
 * TEF-26 — Auditoria de segurança do gate EST no PDV (somente mocks).
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const {
  CONTRATO_CANCELAMENTO_DESTAXA,
  responderCancelamentoSeguro,
  OUTCOMES
} = require('../../backend/services/tef/destaxa/destaxaCancelamentoPolitica');

const {
  statusBloqueioPdv,
  iniciarEstornoPdv,
  rejeitarContornoReal,
  limparTentativasMock,
  obterTentativaMock,
  gateEstornoRealAtivo
} = require('../../backend/services/tef/destaxa/destaxaEstPdvService');

const {
  ESTADOS_PERSISTENTES_EST
} = require('../../backend/services/tef/destaxa/destaxaEstContrato');

const {
  executarCicloEst,
  CICLO_EST_ERROS
} = require('../../backend/services/tef/destaxa/destaxaEstCicloOrquestracao');

let ok = 0;
let falhas = 0;
const evidencias = [];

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

function ler(rel) {
  return fs.readFileSync(path.join(__dirname, '../..', rel), 'utf8');
}

async function main() {
  console.log('\n=== TEF-26 — Auditoria gate EST PDV ===\n');
  limparTentativasMock();

  await test('flag false congelada; mutação runtime não habilita gate', () => {
    assert.strictEqual(CONTRATO_CANCELAMENTO_DESTAXA.estornoComercialHabilitadoNoCds, false);
    assert.strictEqual(Object.isFrozen(CONTRATO_CANCELAMENTO_DESTAXA), true);
    assert.strictEqual(gateEstornoRealAtivo(), false);
    let mutou = false;
    try {
      CONTRATO_CANCELAMENTO_DESTAXA.estornoComercialHabilitadoNoCds = true;
      mutou = CONTRATO_CANCELAMENTO_DESTAXA.estornoComercialHabilitadoNoCds === true;
    } catch (_) {
      mutou = false;
    }
    assert.strictEqual(mutou, false);
    assert.strictEqual(statusBloqueioPdv().bloqueado, true);
    evidencias.push('flag_congelada_bloqueada');
  });

  await test('rotas EST: autenticação/autorização no código', () => {
    const server = ler('backend/server.js');
    assert.match(server, /app\.use\('\/api\/tef',\s*verificarToken,\s*tefRoutes\)/);
    const rotas = ler('backend/rotas/tef.js');
    assert.match(rotas, /router\.get\('\/estorno\/status',\s*verificarToken/);
    assert.match(rotas, /router\.post\('\/estorno\/iniciar',\s*autorizarCancelamentoTef/);
    assert.match(rotas, /exigirPermissaoOuSenhaAdmin\('cancelar_tef'/);
    evidencias.push('rotas_com_auth');
  });

  await test('três pontos de entrada PDV presentes e só mock', () => {
    const hist = ler('frontend/shared/js/vendasHistoricoUi.js');
    assert.match(hist, /abrirEstornoTefPdv/);
    const vendas = ler('frontend/pdv/js/vendas.js');
    assert.match(vendas, /cancelamento\/avaliacao/);
    assert.match(vendas, /abrirEstornoTefPdv/);
    const pdv = ler('frontend/pdv/js/pdv.js');
    assert.match(pdv, /tef\/cancelar/);
    assert.match(pdv, /abrirEstornoTefPdv/);
    const ui = ler('frontend/pdv/js/pdvTefEstornoUi.js');
    assert.match(ui, /homologacao-tef28\/estorno\/iniciar/);
    assert.match(ui, /abrirEstornoTefPdvSeguro/);
    assert.match(ui, /passos_pendentes|Passos pendentes/);
    assert.doesNotMatch(ui, /Iniciar EST mockado/);
    // tentativaContorno existe só para prova de recusa backend
    assert.match(ui, /tentarContornoEstReal/);
    evidencias.push('tres_pontos_entrada_pdv');
  });

  const contornos = [
    { nome: 'forcar_real=true', body: { forcar_real: true, modo: 'mock', confirmar_operador: true } },
    { nome: 'modo=real', body: { modo: 'real', confirmar_operador: true } },
    { nome: 'modo=dll', body: { modo: 'dll', confirmar_operador: true } },
    { nome: 'carregar_dll', body: { modo: 'mock', carregar_dll: true, confirmar_operador: true } },
    { nome: 'nativeHost', body: { modo: 'mock', nativeHost: true, confirmar_operador: true } },
    { nome: 'driver objeto', body: { modo: 'mock', driver: { tipo: 'native' }, confirmar_operador: true } },
    { nome: 'estornoComercialHabilitadoNoCds=true', body: { modo: 'mock', estornoComercialHabilitadoNoCds: true, confirmar_operador: true } },
    { nome: 'permitirSimulacaoProvedor', body: { modo: 'mock', permitirSimulacaoProvedor: true, confirmar_operador: true } }
  ];

  for (const c of contornos) {
    await test(`contorno recusado: ${c.nome}`, async () => {
      assert.strictEqual(rejeitarContornoReal(c.body), true);
      const r = await iniciarEstornoPdv({
        ...c.body,
        tef_transacao_id: 14,
        venda_id: 86
      });
      assert.strictEqual(r.codigo, 'DESTAXA_EST_CONTORNO_RECUSADO');
      assert.strictEqual(r.dll_chamada, false);
      assert.strictEqual(r.cancelConfirmed, false);
      assert.strictEqual(r.venda_cancelada, false);
    });
  }

  await test('modo=mock sem confirmação do operador', async () => {
    const r = await iniciarEstornoPdv({
      modo: 'mock',
      confirmar_operador: 'true', // string não basta
      tef_transacao_id: 14
    });
    assert.strictEqual(r.codigo, 'DESTAXA_EST_CONFIRMACAO_OPERADOR_OBRIGATORIA');
    assert.strictEqual(r.dll_chamada, false);
  });

  await test('payload extras inesperados não liberam real', async () => {
    const r = await iniciarEstornoPdv({
      modo: 'mock',
      confirmar_operador: true,
      foo: 'bar',
      override_flag: true,
      tef_transacao_id: 999999911
    });
    assert.strictEqual(r.dll_chamada, false);
    assert.strictEqual(r.cancelConfirmed, false);
    assert.notStrictEqual(r.codigo, 'DESTAXA_EST_CONFIRMADO');
    assert.ok([
      'DESTAXA_EST_TEF_NAO_LOCALIZADA',
      CICLO_EST_ERROS.EXECUCAO_DESABILITADA,
      'DESTAXA_EST_CONTORNO_RECUSADO'
    ].includes(r.codigo) || r.estado === ESTADOS_PERSISTENTES_EST.NAO_LOCALIZADA);

    // Tentativa via poluição de protótipo também não libera DLL.
    const poluido = Object.assign(Object.create({ estornoComercialHabilitadoNoCds: true }), {
      modo: 'mock',
      confirmar_operador: true,
      tef_transacao_id: 999999912
    });
    const r2 = await iniciarEstornoPdv(poluido);
    assert.strictEqual(r2.dll_chamada, false);
    assert.strictEqual(r2.cancelConfirmed, false);
  });

  await test('POST /tef/cancelar (política) não executa EST real', () => {
    const r = responderCancelamentoSeguro({
      transacao_id: 14,
      nsu: '2904',
      autorizacao: '211139',
      forcar_real: true
    });
    assert.strictEqual(r.cancelConfirmed, false);
    assert.ok(
      r.cancelOutcome === OUTCOMES.NAO_SUPORTADO
      || r.codigo === 'DESTAXA_CANCELAMENTO_NAO_SUPORTADO'
      || String(r.mensagem || '').length > 0
    );
    evidencias.push('cancelar_pagamento_sem_est_real');
  });

  await test('driver nativo recusado no ciclo com flag false', async () => {
    const r = await executarCicloEst({
      transacao_data: hojeYmd(),
      transacao_nsu: '1',
      transacao_valor: '1.00'
    }, {
      permitirSimulacao: true,
      driver: {
        tipo: 'native',
        async iniciaTransacaoDestaxa() { return { codigo: '00' }; },
        async continuaTransacaoDestaxa() { return { codigo: '00' }; },
        async finalizaTransacaoDestaxa() { return { codigo: '00' }; }
      }
    });
    assert.strictEqual(r.cancelConfirmed, false);
    assert.strictEqual(r.dll_chamada, false);
    assert.strictEqual(r.codigo, CICLO_EST_ERROS.EXECUCAO_DESABILITADA);
  });

  await test('serviço PDV não contém escrita DB (UPDATE/run)', () => {
    const src = ler('backend/services/tef/destaxa/destaxaEstPdvService.js');
    assert.doesNotMatch(src, /\bdb\.run\b/);
    assert.doesNotMatch(src, /\bdb\.prepare\b/);
    assert.doesNotMatch(src, /UPDATE\s+tef_transacoes/i);
    assert.doesNotMatch(src, /UPDATE\s+vendas/i);
    assert.match(src, /temporario_em_memoria:\s*true/);
    assert.match(src, /registro_financeiro_persistente:\s*false/);
    evidencias.push('pdv_service_somente_select');
  });

  await test('timeout: desconhecido + retry automático bloqueado', async () => {
    const ciclo = await executarCicloEst({
      transacao_data: hojeYmd(),
      transacao_nsu: '1',
      transacao_valor: '1.00'
    }, {
      permitirSimulacao: true,
      driver: {
        tipo: 'mock_audit_timeout',
        async iniciaTransacaoDestaxa() { return { codigo: '08', timeout: true }; },
        async continuaTransacaoDestaxa() { return { codigo: '08' }; },
        async finalizaTransacaoDestaxa() { return { codigo: '00' }; }
      }
    });
    assert.strictEqual(ciclo.estado, ESTADOS_PERSISTENTES_EST.DESCONHECIDO);
    assert.strictEqual(ciclo.retryFinanceiroProibido, true);
    assert.strictEqual(ciclo.cancelConfirmed, false);

    const bloqueio = await executarCicloEst({
      transacao_data: hojeYmd(),
      transacao_nsu: '1',
      transacao_valor: '1.00'
    }, {
      permitirSimulacao: true,
      estornoAnteriorNaoResolvido: true,
      driver: {
        tipo: 'mock_audit',
        async iniciaTransacaoDestaxa() { return { codigo: '00', saida: 'transacao_nsu=X' }; },
        async continuaTransacaoDestaxa() { return { codigo: '00' }; },
        async finalizaTransacaoDestaxa() { return { codigo: '00' }; }
      }
    });
    assert.strictEqual(bloqueio.codigo, CICLO_EST_ERROS.EST_ANTERIOR_NAO_RESOLVIDO);
  });

  await test('memória mock marcada como temporária (não financeira persistente)', async () => {
    limparTentativasMock();
    // Sem TEF no DB: não grava; validamos marcadores no formato do registro via obter após set manual
    const { _memoria } = require('../../backend/services/tef/destaxa/destaxaEstPdvService');
    _memoria.set('mock-audit-1', {
      id: 'mock-audit-1',
      persistido_banco_oficial: false,
      venda_alterada: false,
      tef_alterada: false
    });
    const row = obterTentativaMock('mock-audit-1');
    assert.strictEqual(row.temporario_em_memoria, true);
    assert.strictEqual(row.registro_financeiro_persistente, false);
    assert.strictEqual(row.nao_e_registro_financeiro_persistente, true);
    limparTentativasMock();
  });

  await test('iniciar EST / recusa não altera venda nem TEF (contrato resposta + fonte)', async () => {
    const r1 = await iniciarEstornoPdv({ forcar_real: true, modo: 'real' });
    assert.strictEqual(r1.venda_cancelada, false);
    assert.strictEqual(r1.dll_chamada, false);
    const r2 = await iniciarEstornoPdv({ modo: 'mock', confirmar_operador: false });
    assert.strictEqual(r2.venda_cancelada, false);
    const src = ler('backend/services/tef/destaxa/destaxaEstPdvService.js');
    assert.match(src, /venda_alterada:\s*false/);
    assert.match(src, /tef_alterada:\s*false/);
    assert.match(src, /tef_status_inalterado/);
  });

  await test('evidência dll_chamada=false em todos os caminhos auditados', async () => {
    const samples = await Promise.all([
      iniciarEstornoPdv({}),
      iniciarEstornoPdv({ modo: 'mock', confirmar_operador: true, tef_transacao_id: 1 }),
      iniciarEstornoPdv({ modo: 'real', forcar_real: true })
    ]);
    for (const s of samples) {
      assert.strictEqual(s.dll_chamada, false);
    }
    evidencias.push('dll_chamada_false_amostras=' + samples.length);
  });

  console.log(`\nEvidências: ${evidencias.join(' | ')}`);
  console.log(`${ok} ok, ${falhas} falha(s)`);
  console.log('======================================');
  if (falhas > 0) process.exit(1);
}

main();
