'use strict';

/**
 * TEF-14 — pré-validação passiva Destaxa + bloqueio pré-CRT (mocks only).
 * Sem CRT/TX real, sem NativeHost, sem PinPad, gate OFF.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..', '..');
const {
  avaliarPreValidacaoAmbiente,
  montarRelatorioDiagnosticoSanitizado,
  MENSAGEM_BLOQUEIO_OPERADOR,
  CODIGOS
} = require(path.join(ROOT, 'backend/services/tef/destaxa/destaxaPreValidacaoAmbiente'));
const {
  ERROS,
  CLASSIFICACAO_CODIGO,
  inspecionarGateFinanceiro,
  transacaoRealHabilitada,
  VALOR_HOMOLOGACAO_CENTAVOS
} = require(path.join(ROOT, 'backend/services/tef/destaxa/destaxaConstantes'));
const {
  classificarCodigoTransacao,
  evidenciarAbortoTimeoutDestaxa,
  parseParametrosDestaxa
} = require(path.join(ROOT, 'backend/services/tef/destaxa/destaxaProtocolo'));
const {
  classificarResultadoFinanceiro,
  FINANCIAL_STATES
} = require(path.join(ROOT, 'backend/services/tef/tefFinancialSafetyPolicy'));
const {
  executarCicloCrt
} = require(path.join(ROOT, 'backend/services/tef/destaxa/destaxaCrtCicloOrquestracao'));
const DestaxaRealAdapter = require(path.join(ROOT, 'backend/services/tef/adapters/DestaxaRealAdapter'));
const Tent = require(path.join(ROOT, 'frontend/shared/js/tefTentativaEstado.js'));

const AGORA = Date.parse('2026-12-01T13:35:00.000Z');
const TS_TLI = '2026-12-01 10:29:26,018';
const TS_078 = '2026-12-01 10:30:18,708';

const LOG_TABELA = [
  `${TS_TLI} INFO lib.device.pinpad.VeSPinpadCompartilhado [Cartao Vender-vspg-id-9ef6b013] <- {commandId:'TLI', statusCode='020', isSuccess='false', display='TABELA EXPIRADA'}`
].join('\n');

const LOG_078 = [
  '2026-12-01 10:29:56,496 INFO enviando servico [V&SCommService/Configura Transacao]',
  `${TS_078} INFO coletaTransacaoResposta:78 Tempo de resposta foi excedido`
].join('\n');

const LOG_LIMPO = [
  '2026-12-01 10:00:00,000 INFO Client started',
  '2026-12-01 10:00:01,000 INFO Connected successfull TLS'
].join('\n');

function criarAdapterHarness() {
  const bridge = {
    async isLoaded() { return false; },
    async load() {
      throw new Error('LOAD não deve ser chamado após bloqueio pré-CRT');
    },
    async getDiagnostics() {
      throw new Error('getDiagnostics não deve ser chamado após bloqueio pré-CRT');
    },
    async iniciarClient() {
      throw new Error('iniciarClient não deve ser chamado após bloqueio pré-CRT');
    }
  };
  const adapter = new DestaxaRealAdapter(
    { provedor: 'destaxa', ambiente: 'homologacao' },
    { bridge, executionMode: 'in-process' }
  );
  adapter._configServiceInjetado = {
    obterConfiguracao: async () => ({
      tefProvedor: 'destaxa',
      pinpadHabilitado: true,
      portaCom: 'COM4'
    }),
    validarConfiguracao: () => ({ valida: true, pendencias: [] })
  };
  adapter._sdkDetectorInjetado = {
    detectarVsPagueClient: () => ({ detectado: true, executando: true, responding: true, pid: 1 }),
    detectarGertecPPC930: () => ({
      detectado: true, porta: 'COM4', modelo: 'PPC930', estado: 'ok', usb: true
    })
  };
  return adapter;
}

test('gate permanece OFF nesta sprint', () => {
  const gate = inspecionarGateFinanceiro();
  assert.equal(gate.habilitado, false);
  assert.equal(transacaoRealHabilitada(), false);
});

test('Bloco A: sem mecanismo oficial; sem falso OK de rede/log limpo', () => {
  const r = avaliarPreValidacaoAmbiente({
    textoLog: LOG_LIMPO,
    agoraMs: AGORA,
    janelaMs: 6 * 60 * 60 * 1000
  });
  assert.equal(r.mecanismoOficialDisponivel, false);
  assert.equal(r.mecanismoOficial, null);
  assert.equal(r.ambienteConfirmadoPronto, false);
  assert.equal(r.tcpTlsNaoGaranteAplicacao, true);
  assert.equal(r.bloquear, false);
  assert.equal(r.status, 'SEM_EVIDENCIA_BLOQUEANTE');
});

test('Bloco A: log ausente não inventa OK nem bloqueia', () => {
  const r = avaliarPreValidacaoAmbiente({
    logPath: path.join(ROOT, 'nao-existe-vspague-tef14.log'),
    agoraMs: AGORA
  });
  assert.equal(r.bloquear, false);
  assert.equal(r.ambienteConfirmadoPronto, false);
  assert.equal(r.status, 'SEM_EVIDENCIA_BLOQUEANTE');
});

test('tabela expirada (TLI 020) detectada na janela → bloqueia', () => {
  const r = avaliarPreValidacaoAmbiente({
    textoLog: LOG_TABELA,
    agoraMs: AGORA,
    janelaMs: 6 * 60 * 60 * 1000
  });
  assert.equal(r.bloquear, true);
  assert.equal(r.codigo, CODIGOS.TABELA_EMV_EXPIRADA);
  assert.equal(r.mensagem, MENSAGEM_BLOQUEIO_OPERADOR);
  assert.ok(r.evidencias.tabelaEmvExpirada);
});

test('timeout 078 recente → bloqueia (sem afirmar TCP=OK)', () => {
  const r = avaliarPreValidacaoAmbiente({
    textoLog: LOG_078,
    agoraMs: AGORA,
    janelaMs: 6 * 60 * 60 * 1000
  });
  assert.equal(r.bloquear, true);
  assert.equal(r.codigo, CODIGOS.CLOUD_TIMEOUT_RECENTE);
  assert.equal(r.ambienteConfirmadoPronto, false);
});

test('evidência fora da janela não bloqueia', () => {
  const r = avaliarPreValidacaoAmbiente({
    textoLog: LOG_TABELA,
    agoraMs: Date.parse('2026-12-02T20:00:00.000Z'),
    janelaMs: 60 * 60 * 1000
  });
  assert.equal(r.bloquear, false);
  assert.equal(r.status, 'SEM_EVIDENCIA_BLOQUEANTE');
});

test('Bloco B: prepararAutorizacao bloqueia pré-CRT sem LOAD/DLL', async () => {
  const adapter = criarAdapterHarness();
  const prep = await adapter.prepararAutorizacao({
    tipo: 'cartao_debito',
    valorCentavos: VALOR_HOMOLOGACAO_CENTAVOS,
    _vspagueLogTexto: LOG_TABELA,
    _preValidacaoAgoraMs: AGORA,
    _preValidacaoJanelaMs: 6 * 60 * 60 * 1000
  });
  assert.equal(prep.pronto, false);
  assert.equal(prep.resposta.codigo, ERROS.DESTAXA_AMBIENTE_TABELA_EMV_EXPIRADA);
  assert.equal(prep.resposta.autorizacaoIniciada, false);
  assert.equal(prep.resposta.transactionAttempted, false);
  assert.equal(prep.resposta.transacaoId, null);
  assert.equal(prep.resposta.tipo_erro, 'pre_crt_ambiente');
  assert.match(prep.resposta.mensagem, /Destaxa\/ACB/);
});

test('Bloco B: sem evidência bloqueante não gera falso OK de ambiente', async () => {
  const adapter = criarAdapterHarness();
  // Sem evidência: segue para LOAD — bridge mock lança se LOAD for chamado.
  // Aqui só validamos o check intermediário via override que não bloqueia.
  let loadChamado = false;
  adapter.bridge = {
    async isLoaded() { return false; },
    async load() {
      loadChamado = true;
      return { sucesso: false, codigo: 'DESTAXA_DLL_LOAD_FAILED', mensagem: 'mock stop' };
    },
    async getDiagnostics() { return {}; },
    async iniciarClient() { return {}; }
  };
  const prep = await adapter.prepararAutorizacao({
    tipo: 'cartao_debito',
    valorCentavos: VALOR_HOMOLOGACAO_CENTAVOS,
    _vspagueLogTexto: LOG_LIMPO,
    _preValidacaoAgoraMs: AGORA
  });
  assert.equal(prep.pronto, false);
  assert.equal(loadChamado, true);
  assert.notEqual(prep.resposta.codigo, ERROS.DESTAXA_AMBIENTE_TABELA_EMV_EXPIRADA);
  assert.equal(prep.resposta.preparacao?.preValidacaoAmbiente?.ambienteConfirmadoPronto, false);
  assert.equal(prep.resposta.preparacao?.preValidacaoAmbiente?.bloquear, false);
});

test('erro pré-CRT classifica NOT_STARTED (pode nova cobrança após correção Destaxa)', () => {
  const c = Tent.classificarTentativa({
    autorizacaoIniciada: false,
    codigo: ERROS.DESTAXA_AMBIENTE_TABELA_EMV_EXPIRADA,
    mensagem: MENSAGEM_BLOQUEIO_OPERADOR
  });
  assert.equal(c.estado, 'NOT_STARTED');
  assert.equal(c.podeNovaCobranca, true);
});

test('Bloco C: timeout cloud durante CRT permanece UNKNOWN sem FINALIZE(9)', async () => {
  const SAIDA_78 = 'transacao_resposta=78;mensagem=Tempo de resposta foi excedido. Isso pode ser momentaneo. Tente novamente;';
  assert.equal(evidenciarAbortoTimeoutDestaxa(SAIDA_78, '09'), true);
  const cls = classificarCodigoTransacao('09', { saida: SAIDA_78 });
  assert.equal(cls.classificacao, CLASSIFICACAO_CODIGO.TIMEOUT);
  assert.equal(cls.financialState, FINANCIAL_STATES.UNKNOWN);

  const fin = classificarResultadoFinanceiro({
    codigoDestaxa: '09',
    parametros: parseParametrosDestaxa(SAIDA_78)
  });
  assert.equal(fin.financialState, FINANCIAL_STATES.UNKNOWN);
  assert.equal(fin.retryAllowed, false);

  const chamadas = { finalize: [] };
  const bridge = {
    async iniciarTransacaoDestaxa() {
      return {
        sucesso: false,
        codigoDestaxa: '99',
        classificacao: CLASSIFICACAO_CODIGO.ACTION_REQUIRED,
        requerContinuacao: true,
        financialState: 'PENDING',
        saida: 'mensagem=Aguarde;chave=transacao_cartao_numero;',
        acao: { tipo: 'COLETA', chave: 'transacao_cartao_numero', mensagem: 'Aguarde' },
        contexto: { transactionId: 'tef14' }
      };
    },
    async continuarTransacaoDestaxa() {
      return {
        sucesso: false,
        codigoDestaxa: '09',
        classificacao: CLASSIFICACAO_CODIGO.TIMEOUT,
        financialState: FINANCIAL_STATES.UNKNOWN,
        saida: SAIDA_78,
        parametros: parseParametrosDestaxa(SAIDA_78),
        contexto: { transactionId: 'tef14' }
      };
    },
    async finalizarTransacaoDestaxa(conf) {
      chamadas.finalize.push(conf);
      return { sucesso: true, codigoDestaxa: '00' };
    },
    getOrquestradorTransacao() {
      return { _driver: { nome: 'mock' } };
    }
  };

  const ciclo = await executarCicloCrt({
    bridge,
    operacao: 'CRT',
    camposEntrada: { transacao_valor: '1.00' },
    transactionId: 'tef14',
    persistirRespostaAntesContinue: async ({ resposta, solicitadaEm }) => ({
      ok: true,
      duravel: true,
      confirmada: true,
      transactionId: 'tef14',
      solicitadaEm,
      estadoDespacho: 'INICIADO',
      despachoId: 'despacho-tef14',
      fingerprint: 'fp-tef14-aaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      resposta,
      identidade: {
        transactionId: 'tef14',
        operation_id: 'op-tef14',
        idempotency_key: 'idem-tef14',
        fingerprint: 'fp-tef14-aaaaaaaaaaaaaaaaaaaaaaaaaaaa'
      }
    })
  });

  assert.equal(ciclo.inconclusivo, true);
  assert.equal(ciclo.financialState, FINANCIAL_STATES.UNKNOWN);
  assert.deepEqual(chamadas.finalize, []);

  const unknown = Tent.classificarTentativa({
    financialState: 'UNKNOWN',
    inconclusivo: true,
    codigo: '09',
    mensagem: 'Tempo de resposta foi excedido'
  });
  assert.equal(unknown.estado, 'UNKNOWN');
  assert.equal(unknown.podeNovaCobranca, false);
});

test('ACTION_REQUIRED não é recusa e política não cancela automaticamente', () => {
  const c = classificarCodigoTransacao('99');
  assert.equal(c.classificacao, CLASSIFICACAO_CODIGO.ACTION_REQUIRED);
  assert.notEqual(c.financialState, FINANCIAL_STATES.CONFIRMED_DENIED);
  const cicloSrc = fs.readFileSync(
    path.join(ROOT, 'backend/services/tef/destaxa/destaxaCrtCicloOrquestracao.js'),
    'utf8'
  );
  // Em ACTION_REQUIRED o ciclo aguarda continuidade; não há auto FINALIZE(9).
  assert.match(cicloSrc, /ACTION_REQUIRED/);
  assert.ok(
    !/ACTION_REQUIRED[\s\S]{0,200}finalizarTransacaoDestaxa\(\s*9\s*\)/.test(cicloSrc),
    'não deve haver FINALIZE(9) automático acoplado a ACTION_REQUIRED'
  );
});

test('Bloco D: relatório sanitizado sem PAN e com confirmação sem FINALIZE(9)', () => {
  const rel = montarRelatorioDiagnosticoSanitizado({
    agoraMs: AGORA,
    textoLog: `${LOG_TABELA}\nPAN 4111111111111111 senha=1234`,
    vsPagueClient: '5.0.0',
    dllDestaxa: '1.83 64-bit',
    endpointHost: 'app-partner.destaxa.cloud',
    endpointPorta: 60410,
    codigoDll: '09',
    codigoColeta: '078',
    duracaoObservadaMs: 15004,
    idsCorrelacao: ['vspg-id-9ef6b013', 'tef-12'],
    probeTcp: { ok: true, ms: 73 },
    probeTls: { ok: true, versao: 'TLSv1.2' },
    finaliza9Enviado: false,
    gateFinanceiro: 'OFF'
  });
  const json = JSON.stringify(rel);
  assert.equal(rel.cds.confirmacaoSemFinalize9, true);
  assert.equal(rel.cds.cancelamentoAutomaticoActionRequired, false);
  assert.equal(rel.preValidacao.mecanismoOficialDisponivel, false);
  assert.equal(rel.preValidacao.ambienteConfirmadoPronto, false);
  assert.equal(rel.ocorrenciaTli020.sim, true);
  assert.ok(!json.includes('4111111111111111'));
  assert.ok(!json.includes('senha=1234'));
  assert.ok(json.includes('[PAN_REDACTED]') || !json.includes('4111'));
});

test('PDV: ehBloqueioPreAutorizacaoTef reconhece DESTAXA_AMBIENTE_*', () => {
  const src = fs.readFileSync(path.join(ROOT, 'frontend/pdv/js/pdv.js'), 'utf8');
  assert.match(src, /DESTAXA_AMBIENTE_/);
  assert.match(src, /autorizacaoIniciada === false/);
});

test('venda/desconto: bloqueio pré-CRT não cria transacaoId (contrato resposta)', async () => {
  const adapter = criarAdapterHarness();
  const prep = await adapter.prepararAutorizacao({
    tipo: 'cartao_debito',
    valorCentavos: VALOR_HOMOLOGACAO_CENTAVOS,
    _vspagueLogTexto: LOG_078,
    _preValidacaoAgoraMs: AGORA
  });
  assert.equal(prep.resposta.transacaoId, null);
  assert.equal(prep.resposta.transactionAttempted, false);
  assert.equal(prep.resposta.autorizacaoIniciada, false);
});
