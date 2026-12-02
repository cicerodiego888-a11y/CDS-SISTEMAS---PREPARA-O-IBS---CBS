'use strict';

/**
 * TEF-61 — propagação e validação do permit PIX no ciclo CRT/Native Host.
 * Todos os bridges abaixo são mocks; nenhuma DLL ou operação financeira é chamada.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DestaxaRealAdapter = require('../../backend/services/tef/adapters/DestaxaRealAdapter');
const DestaxaHostBridge = require('../../backend/services/tef/destaxa/DestaxaHostBridge');
const tef28 = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
const { executarCicloCrt } = require('../../backend/services/tef/destaxa/destaxaCrtCicloOrquestracao');
const { OPERACOES, REAL_TRANSACTION_ENV } = require('../../backend/services/tef/destaxa/destaxaConstantes');
const { OPERACOES_HOST } = require('../../backend/services/tef/destaxa/destaxaNativeHostProtocolo');
const { CAMINHOS } = require('../../backend/services/tef/tefPersistenciaObrigatoria');

const ledgerPath = path.join(os.tmpdir(), `tef61-${process.pid}.json`);
const permitId = 'tef61-fake-pix-permit';
const sessionId = 'tef61-fake-session';
const permitConsumedAt = new Date().toISOString();
const vendaId = 501;

function capability(overrides = {}) {
  return {
    exceptional: true,
    oneShot: true,
    tef28: true,
    authorizationId: permitId,
    permitId,
    sessaoId: sessionId,
    slotId: 'TEF27-PIX',
    fase: 'PAGAMENTO',
    valorCentavos: 100,
    tipoPermitido: ['pix', 'pix_tef'],
    modalidade: 'pix',
    operacao: OPERACOES.PIX,
    vendaId,
    tefTransacaoId: null,
    consumidoEm: permitConsumedAt,
    retryAllowed: false,
    ...overrides
  };
}

function meta() {
  return {
    slotId: 'TEF27-PIX',
    fase: 'PAGAMENTO',
    modalidade: 'pix',
    vendaId,
    operacao: OPERACOES.PIX,
    valorCentavos: 100
  };
}

function writeLedger(overrides = {}) {
  const pagamento = {
    permitId,
    status: 'ISSUED',
    operacao: OPERACOES.PIX,
    consumidoEm: null,
    resultado: null,
    ...overrides.pagamento
  };
  const slot = {
    slotId: 'TEF27-PIX',
    estado: 'PRONTO_PAGAMENTO',
    vendaId,
    valorCentavos: 100,
    modalidade: 'pix',
    fases: { PAGAMENTO: pagamento },
    ...overrides.slot
  };
  fs.writeFileSync(ledgerPath, JSON.stringify({
    versao: 1,
    sessao: {
      id: sessionId,
      status: 'ATIVA',
      expiraEmMs: Date.now() + 60_000,
      slots: { 'TEF27-PIX': slot }
    },
    eventos: []
  }), 'utf8');
}

function criarBridge() {
  return {
    habilitacoes: [],
    startRequests: [],
    realFinancialCalls: 0,
    async habilitarTransacaoReal(options = {}) {
      this.habilitacoes.push(options.exceptionalPermit || null);
      return { sucesso: true };
    },
    async iniciarTransacaoDestaxa(operacao, campos, options) {
      this.startRequests.push({ operacao, campos, options });
      return {
        sucesso: false,
        codigo: '03',
        codigoDestaxa: '03',
        estado: 'NEGADO',
        retryAllowed: false
      };
    }
  };
}

function criarNativeHostBridge() {
  const ipcRequests = [];
  const client = {
    async enviar(operation, payload, options) {
      ipcRequests.push({ operation, payload, options });
      if (operation === OPERACOES_HOST.ENABLE_REAL) {
        return { output: { sucesso: true } };
      }
      if (operation === OPERACOES_HOST.TX_START) {
        return {
          output: {
            sucesso: false,
            codigo: '03',
            codigoDestaxa: '03',
            estado: 'NEGADO',
            retryAllowed: false
          }
        };
      }
      return { output: {} };
    }
  };
  return { bridge: new DestaxaHostBridge({ client }), ipcRequests };
}

function preparacao(tipoPdv = 'pix') {
  return {
    pronto: true,
    transactionId: 'tef61-fake-transaction',
    persistenciaConfirmada: true,
    caminho: CAMINHOS.PRODUCAO_TEF_MANAGER,
    contexto: {
      operacao: OPERACOES.PIX,
      camposEntrada: { transacao_valor: '1.00' },
      valorCentavos: 100,
      tipoPdv,
      tef28: meta(),
      checks: {}
    }
  };
}

function criarAdapter(bridge) {
  return new DestaxaRealAdapter(
    { provedor: 'destaxa', ambiente: 'homologacao', pdvCodigo: 'PDV1', caixaCodigo: 'CX1' },
    { bridge, executionMode: 'in-process' }
  );
}

async function main() {
  const gateOriginal = process.env[REAL_TRANSACTION_ENV];
  process.env[REAL_TRANSACTION_ENV] = '0';
  tef28.configurarCaminhoLedgerParaTeste(ledgerPath);
  const resultados = [];
  const test = async (name, fn) => {
    await fn();
    resultados.push(name);
    console.log(`  OK — ${name}`);
  };

  try {
    await test('Native Host recebe e ciclo usa permit PIX válido', async () => {
      writeLedger();
      const { bridge, ipcRequests } = criarNativeHostBridge();
      const resultado = await criarAdapter(bridge).autorizarPagamento({
        tipo: 'pix_tef',
        valor: 1,
        venda_id: vendaId,
        slot_id: 'TEF27-PIX',
        transacao_id: 'tef61-fake-transaction',
        confirmacao_manual_operador: true
      }, preparacao('pix_tef'));

      const enableRequest = ipcRequests.find((request) => request.operation === OPERACOES_HOST.ENABLE_REAL);
      const startRequest = ipcRequests.find((request) => request.operation === OPERACOES_HOST.TX_START);
      assert.strictEqual(startRequest != null, true, JSON.stringify(resultado));
      assert.strictEqual(enableRequest.payload.exceptionalPermit.permitId, permitId);
      assert.strictEqual(startRequest.payload.operacao, OPERACOES.PIX);
      assert.strictEqual(ipcRequests.filter((request) => request.operation === OPERACOES_HOST.TX_START).length, 1);
      const ledger = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
      assert.strictEqual(ledger.sessao.slots['TEF27-PIX'].fases.PAGAMENTO.status, 'CONSUMED');
    });

    await test('PIX sem permit bloqueia antes de TX_START', async () => {
      const bridge = criarBridge();
      const result = await executarCicloCrt({
        bridge,
        operacao: OPERACOES.PIX,
        transactionId: 'tef61-no-permit',
        tef28Meta: meta(),
        vendaId,
        valorCentavos: 100
      });
      assert.strictEqual(result.codigo, 'DESTAXA_OPERACAO_NAO_PERMITIDA');
      assert.strictEqual(result.diagnosticoPermitPix.identidade.ok, false);
      assert.strictEqual(result.diagnosticoPermitPix.ledger.codigo, 'NAO_VALIDADO');
      assert.strictEqual(bridge.startRequests.length, 0);
    });

    await test('modalidade divergente bloqueia antes de TX_START', async () => {
      writeLedger();
      const bridge = criarBridge();
      const result = await executarCicloCrt({
        bridge,
        operacao: OPERACOES.PIX,
        exceptionalPermit: capability({
          modalidade: 'cartao_debito',
          tipoPermitido: ['cartao_debito', 'debito']
        }),
        tef28Meta: meta(),
        vendaId,
        valorCentavos: 100
      });
      assert.strictEqual(result.codigo, 'DESTAXA_OPERACAO_NAO_PERMITIDA');
      assert.strictEqual(result.diagnosticoPermitPix.modalidade.ok, false);
      assert.strictEqual(bridge.startRequests.length, 0);
    });

    await test('venda vinculada divergente bloqueia antes de TX_START', async () => {
      writeLedger();
      const bridge = criarBridge();
      const result = await executarCicloCrt({
        bridge,
        operacao: OPERACOES.PIX,
        exceptionalPermit: capability(),
        tef28Meta: { ...meta(), vendaId: vendaId + 1 },
        vendaId,
        valorCentavos: 100
      });
      assert.strictEqual(result.sucesso, false);
      assert.strictEqual(result.diagnosticoPermitPix.venda.ok, false);
      assert.strictEqual(bridge.startRequests.length, 0);
    });

    await test('permit revogado no ledger bloqueia antes de TX_START', async () => {
      writeLedger({ pagamento: { status: 'BLOQUEADO', resultado: 'REVOGADO_PRE_TX' } });
      const bridge = criarBridge();
      const result = await executarCicloCrt({
        bridge,
        operacao: OPERACOES.PIX,
        exceptionalPermit: capability(),
        tef28Meta: meta(),
        vendaId,
        valorCentavos: 100
      });
      assert.strictEqual(result.sucesso, false);
      assert.strictEqual(result.diagnosticoPermitPix.ledger.ok, false);
      assert.strictEqual(
        result.diagnosticoPermitPix.ledger.codigo,
        'TEF28_PERMIT_REVOGADO_OU_INDISPONIVEL'
      );
      assert.strictEqual(bridge.startRequests.length, 0);
    });

    await test('permit já consumido/indisponível bloqueia antes de habilitar o bridge', async () => {
      const bridge = criarBridge();
      const consumidoOriginal = tef28.consumirPermitFaseTef28Atomico;
      tef28.consumirPermitFaseTef28Atomico = () => ({
        ok: false,
        codigo: 'TEF28_PERMIT_JA_CONSUMIDO',
        mensagem: 'Permit já consumido — sem reuso'
      });
      try {
        await criarAdapter(bridge).autorizarPagamento({
          tipo: 'pix',
          valor: 1,
          venda_id: vendaId,
          confirmacao_manual_operador: true
        }, preparacao());
      } finally {
        tef28.consumirPermitFaseTef28Atomico = consumidoOriginal;
      }
      assert.strictEqual(bridge.habilitacoes.length, 0);
      assert.strictEqual(bridge.startRequests.length, 0);
    });

    await test('CRT convencional continua aceito sem permit TEF-28', async () => {
      const bridge = criarBridge();
      const result = await executarCicloCrt({
        bridge,
        operacao: OPERACOES.CRT,
        transactionId: 'tef61-conventional-crt'
      });
      assert.strictEqual(result.sucesso, false);
      assert.strictEqual(bridge.startRequests.length, 1);
      assert.strictEqual(bridge.startRequests[0].operacao, OPERACOES.CRT);
    });
  } finally {
    if (fs.existsSync(ledgerPath)) fs.unlinkSync(ledgerPath);
    if (fs.existsSync(`${ledgerPath}.lock`)) fs.unlinkSync(`${ledgerPath}.lock`);
    tef28.limparCaminhoLedgerDeTeste();
    if (gateOriginal == null) delete process.env[REAL_TRANSACTION_ENV];
    else process.env[REAL_TRANSACTION_ENV] = gateOriginal;
  }

  console.log(`\nTEF-61 concluído: ${resultados.length} testes; DLL/chamadas financeiras reais: 0.`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
