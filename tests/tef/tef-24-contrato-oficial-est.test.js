'use strict';

/**
 * TEF-24 — Contrato oficial EST Destaxa (mocks locais, sem DLL / sem EST real).
 * Atualizado por TEF24-EST-IMPLEMENTAÇÃO (Biblioteca Destaxa).
 */

const assert = require('assert');

const {
  CONTRATO_EST_DESTAXA,
  CAMPOS_ENTRADA_EST_PROVISORIOS,
  CAMPOS_ENTRADA_EST_OFICIAIS,
  ESTADOS_PERSISTENTES_EST,
  validarEstPedido,
  mapearCodigoEstParaEstadoPersistente,
  montarVinculoEstornoConfirmado,
  criteriosStatus
} = require('../../backend/services/tef/destaxa/destaxaEstContrato');

const {
  CONTRATO_CANCELAMENTO_DESTAXA,
  mapearResultadoProvedor,
  OUTCOMES
} = require('../../backend/services/tef/destaxa/destaxaCancelamentoPolitica');

const { OPERACOES } = require('../../backend/services/tef/destaxa/destaxaConstantes');
const {
  ESTADOS_FINANCEIROS_CDS,
  classificarEstadoFinanceiroTef
} = require('../../backend/services/vendas/VendaTefIntegridadeCancelamento');

function hojeYmd(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function hojeDdMmYyyy(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${day}/${m}/${y}`;
}

function hojeDdMmYy(d = new Date()) {
  const y = String(d.getFullYear()).slice(-2);
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${day}/${m}/${y}`;
}

let ok = 0;
let falhas = 0;

function test(nome, fn) {
  try {
    fn();
    ok += 1;
    console.log(`  OK  ${nome}`);
  } catch (err) {
    falhas += 1;
    console.error(`  FAIL  ${nome}`);
    console.error(`        ${err && err.stack ? err.stack : err}`);
  }
}

console.log('\n=== TEF-24 — Contrato oficial EST Destaxa ===\n');

test('contrato: EST reconhecida e execução desabilitada', () => {
  assert.strictEqual(OPERACOES.EST, 'EST');
  assert.strictEqual(CONTRATO_EST_DESTAXA.execucaoHabilitadaNoCds, false);
  assert.strictEqual(CONTRATO_CANCELAMENTO_DESTAXA.estornoComercialHabilitadoNoCds, false);
  assert.strictEqual(CONTRATO_CANCELAMENTO_DESTAXA.operacaoEstorno, 'EST');
  assert.ok(CAMPOS_ENTRADA_EST_OFICIAIS.transacao_nsu);
  assert.ok(CAMPOS_ENTRADA_EST_PROVISORIOS.transacao_data.formatosAceitosCds.length >= 3);
  assert.strictEqual(CONTRATO_EST_DESTAXA.fluxo.prazoMesmoDiaObrigatorio, true);
});

test('1) payload válido — validação passa sem autorizar execução', () => {
  const r = validarEstPedido({
    transacao_data: hojeYmd(),
    transacao_nsu: '2904',
    transacao_valor: '1.00',
    autorizacao: '211139',
    tef_transacao_id: 14,
    venda_id: 86
  });
  assert.strictEqual(r.valido, true);
  assert.strictEqual(r.execucaoPermitida, false);
  assert.strictEqual(r.payloadDllProvisorio.operacao, 'EST');
  assert.strictEqual(r.payloadDllProvisorio.entrada.transacao_nsu, '2904');
});

test('2) campo obrigatório ausente', () => {
  const r = validarEstPedido({ transacao_nsu: '2904', transacao_valor: 1 });
  assert.strictEqual(r.valido, false);
  assert.ok(r.erros.some((e) => e.campo === 'transacao_data' && e.codigo === 'OBRIGATORIO_AUSENTE'));
});

test('3) NSU/autorização incompatíveis com TEF original', () => {
  const r = validarEstPedido(
    {
      transacao_data: hojeDdMmYyyy(),
      transacao_nsu: '9999',
      transacao_valor: '1.00',
      autorizacao: '000000'
    },
    { nsuEsperado: '2904', autorizacaoEsperada: '211139', valorEsperado: 1 }
  );
  assert.strictEqual(r.valido, false);
  assert.ok(r.erros.some((e) => e.codigo === 'NSU_INCOMPATIVEL_COM_TEF_ORIGINAL'));
  assert.ok(r.erros.some((e) => e.codigo === 'AUTORIZACAO_INCOMPATIVEL_COM_TEF_ORIGINAL'));
});

test('4) valor divergente', () => {
  const r = validarEstPedido(
    { transacao_data: hojeDdMmYy(), transacao_nsu: '2904', transacao_valor: '5.00' },
    { valorEsperado: 1 }
  );
  assert.strictEqual(r.valido, false);
  assert.ok(r.erros.some((e) => e.codigo === 'VALOR_DIVERGENTE_DA_TEF_ORIGINAL'));
});

test('5) EST confirmado (mock) → estado persistente + vínculo', () => {
  const estado = mapearCodigoEstParaEstadoPersistente('00', { finalizaConfirmado: true });
  assert.strictEqual(estado.estado, ESTADOS_PERSISTENTES_EST.CONFIRMADO);
  assert.strictEqual(estado.cancelConfirmed, true);
  assert.strictEqual(estado.financialState, 'CANCELLED');

  const mapeado = mapearResultadoProvedor({
    sucesso: true,
    codigoDestaxa: '00',
    classificacao: 'SUCCESS',
    confirmadoPeloProvedor: true
  });
  assert.strictEqual(mapeado.outcome, OUTCOMES.CONFIRMADO);
  assert.strictEqual(mapeado.cancelConfirmed, true);

  const vinculo = montarVinculoEstornoConfirmado({
    tefOriginal: { id: 14, venda_id: 86, nsu: '2904', autorizacao: '211139', valor: 1 },
    vendaId: 86,
    pedido: { transacao_nsu: '2904' },
    resultado: { estado: estado.estado, nsu_estorno: 'EST-1' }
  });
  assert.strictEqual(vinculo.tef_transacao_id_original, 14);
  assert.strictEqual(vinculo.venda_id, 86);
  assert.strictEqual(vinculo.nsu_original, '2904');
  assert.strictEqual(vinculo.preservaComprovantesOriginais, true);
});

test('6) EST recusado (mock) — não confirma baixa', () => {
  const estado = mapearCodigoEstParaEstadoPersistente('05', { recusado: true });
  assert.strictEqual(estado.estado, ESTADOS_PERSISTENTES_EST.RECUSADO);
  assert.strictEqual(estado.cancelConfirmed, false);
  assert.strictEqual(estado.financialState, 'UNCHANGED');

  const mapeado = mapearResultadoProvedor({ recusado: true, codigoDestaxa: '05' });
  assert.strictEqual(mapeado.cancelConfirmed, false);
  assert.strictEqual(mapeado.financialState, 'UNCHANGED');
});

test('7) timeout/UNKNOWN — retry financeiro proibido', () => {
  const estado = mapearCodigoEstParaEstadoPersistente('08', { timeout: true });
  assert.strictEqual(estado.estado, ESTADOS_PERSISTENTES_EST.DESCONHECIDO);
  assert.strictEqual(estado.retryFinanceiroProibido, true);
  assert.strictEqual(estado.cancelConfirmed, false);

  const mapeado = mapearResultadoProvedor({ timeout: true, codigoDestaxa: '08' });
  assert.strictEqual(mapeado.outcome, OUTCOMES.TIMEOUT);
  assert.strictEqual(mapeado.cancelConfirmed, false);
});

test('8) resposta duplicada / idempotência (mock)', () => {
  const a = mapearCodigoEstParaEstadoPersistente('00', { finalizaConfirmado: true, jaRealizado: true });
  const b = mapearCodigoEstParaEstadoPersistente('00', { finalizaConfirmado: true, jaRealizado: true });
  assert.strictEqual(a.estado, ESTADOS_PERSISTENTES_EST.JA_REALIZADO);
  assert.deepStrictEqual(a, b);
  assert.strictEqual(a.retryFinanceiroProibido, true);
});

test('9) regressão TEF-23: TEF aprovada sem estorno bloqueia cancelamento comercial', () => {
  const classif = classificarEstadoFinanceiroTef({
    id: 14,
    status: 'aprovado',
    nsu: '2904',
    autorizacao: '211139',
    valor: 1
  });
  assert.strictEqual(classif.estado, ESTADOS_FINANCEIROS_CDS.TEF_APROVADA_SEM_ESTORNO);
  assert.strictEqual(classif.permiteCancelamentoComercialSimples, false);
  assert.strictEqual(classif.financialState, 'UNCHANGED');
});

test('10) regressão TEF-21: INEXISTENT ≠ CANCELLED; EST permanece off', () => {
  const classif = classificarEstadoFinanceiroTef({
    id: 13,
    status: 'nao_realizada',
    nsu: null,
    autorizacao: null,
    payload_retorno: JSON.stringify({
      reconciliacao: { financialState: 'INEXISTENT' }
    })
  });
  assert.strictEqual(classif.estado, ESTADOS_FINANCEIROS_CDS.TEF_NEGADA_OU_NAO_REALIZADA);
  assert.notStrictEqual(classif.financialState, 'CANCELLED');
  assert.strictEqual(CONTRATO_CANCELAMENTO_DESTAXA.estornoComercialHabilitadoNoCds, false);
});

test('H-EST: técnicos OK; H-EST-06 comercial pendente', () => {
  const status = criteriosStatus();
  const byId = Object.fromEntries(status.map((c) => [c.id, c]));
  assert.strictEqual(byId['H-EST-02'].satisfeitoContratoTecnico, true);
  assert.strictEqual(byId['H-EST-06'].satisfeitoContratoTecnico, false);
});

test('política referencia contrato oficial sem habilitar execução', () => {
  assert.ok(CONTRATO_CANCELAMENTO_DESTAXA.camposEntradaEstDocumentados);
  assert.strictEqual(CONTRATO_CANCELAMENTO_DESTAXA.estornoComercialHabilitadoNoCds, false);
  assert.strictEqual(CONTRATO_CANCELAMENTO_DESTAXA.prazoMesmoDiaObrigatorio, true);
  assert.match(CONTRATO_CANCELAMENTO_DESTAXA.motivoBloqueioEstorno, /bloqueada|homologação|estornoComercialHabilitadoNoCds/i);
});

console.log(`\n${ok} ok, ${falhas} falha(s)`);
console.log('======================================');
if (falhas > 0) process.exit(1);
