'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRequire } = require('node:module');
const vm = require('node:vm');
const express = require('express');
const request = require('supertest');

const {
  DestaxaNativeHostClient,
  ESTADOS_CLIENTE
} = require('../../backend/services/tef/destaxa/DestaxaNativeHostClient');
const { TerminalAllocator } = require('../../backend/services/tef/terminalAllocator/TerminalAllocator');
const tef28Ativacao = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');

function testarSnapshotNativeHostSemComandos() {
  let spawnCalls = 0;
  let sendCalls = 0;
  const client = new DestaxaNativeHostClient({
    spawner: () => {
      spawnCalls += 1;
      throw new Error('O snapshot não deve iniciar o Host');
    }
  });
  client._estado = ESTADOS_CLIENTE.READY;
  client._info = { pid: 4321 };
  client._processo = {
    pid: 4321,
    connected: true,
    enviar: () => { sendCalls += 1; }
  };

  const snapshot = client.obterSnapshotReadOnly();
  assert.equal(snapshot.status, 'READY');
  assert.equal(snapshot.pid, 4321);
  assert.equal(Object.isFrozen(snapshot), true);
  assert.equal(spawnCalls, 0);
  assert.equal(sendCalls, 0);

  client._processo.connected = false;
  assert.equal(client.obterSnapshotReadOnly().status, 'NOT_READY');
  assert.equal(spawnCalls, 0);
  assert.equal(sendCalls, 0);
}

function testarSnapshotLeaseSemSweep() {
  let agora = 100000;
  const allocator = new TerminalAllocator({
    now: () => agora,
    idFactory: () => 'lease-tef79'
  });
  const alocacao = allocator.adquirir({
    terminalTefId: 'TEF27-PIX',
    provedor: 'destaxa'
  });
  assert.equal(alocacao.ok, true);

  agora += 121000;
  const snapshot = allocator.obterSnapshotLeasesReadOnly();
  assert.equal(snapshot.leases.length, 1);
  assert.equal(snapshot.leases[0].expirado, true);
  assert.equal(snapshot.leases[0].liberado, false);
  assert.equal(allocator._leases.get('lease-tef79').liberado, false);
  assert.equal(allocator._porRuntime.get('runtime:destaxa:global'), 'lease-tef79');
  assert.equal(Object.isFrozen(snapshot.leases[0]), true);
  assert.equal(Object.hasOwn(snapshot.leases[0], 'meta'), false);
}

function criarLedgerSnapshotFixture(expiraEmMs) {
  return {
    versao: 1,
    atualizadoEm: '2026-01-01T00:00:00.000Z',
    sessao: {
      status: 'ATIVA',
      expiraEmMs,
      expiraEm: new Date(expiraEmMs).toISOString(),
      habilitarDestaxaRealTransactionEnabled: false,
      habilitarEstornoComercialGlobal: false,
      slots: {
        'TEF27-PIX': {
          slotId: 'TEF27-PIX',
          modalidade: 'pix',
          estado: 'AGUARDANDO_VINCULO',
          vendaId: null,
          valorCentavos: 100,
          fases: {
            PAGAMENTO: {
              status: 'BLOQUEADO',
              operacao: 'PIX',
              resultado: 'REVOGADO_PRE_TX',
              permitId: 'permit-snapshot-test'
            },
            DEVOLUCAO_PIX: { status: 'BLOQUEADO', operacao: 'DEVOLUCAO_PIX' }
          }
        }
      }
    },
    eventos: []
  };
}

function gravarLedgerFixture(ledgerPath, ledger) {
  fs.writeFileSync(ledgerPath, `${JSON.stringify(ledger, null, 2)}\n`, 'utf8');
}

function testarSnapshotTef28SemEfeitos(ledgerPath, diretorioTeste) {
  const caminhoInacessivel = path.join(diretorioTeste, 'caminho-inacessivel');
  fs.mkdirSync(caminhoInacessivel);
  const expiracaoAtiva = 5000;
  gravarLedgerFixture(ledgerPath, criarLedgerSnapshotFixture(expiracaoAtiva));
  tef28Ativacao.configurarCaminhoLedgerParaTeste(ledgerPath);
  const bytesAntes = fs.readFileSync(ledgerPath);

  const snapshot = tef28Ativacao.obterSnapshotTef28ReadOnly({
    runtimeAcessivel: true,
    agoraMs: 1000
  });
  assert.equal(snapshot.status, 'OBSERVED');
  assert.equal(snapshot.sessao.status, 'ATIVA');
  assert.equal(snapshot.slotPix.status, 'OBSERVED');
  assert.equal(snapshot.slotPix.estado, 'AGUARDANDO_VINCULO');
  assert.equal(snapshot.gates.global.status, 'OFF');
  assert.ok(!JSON.stringify(snapshot).includes('permit-snapshot-test'));
  assert.deepEqual(fs.readFileSync(ledgerPath), bytesAntes);
  assert.equal(fs.existsSync(`${ledgerPath}.lock`), false);

  fs.writeFileSync(ledgerPath, '{invalid json', 'utf8');
  assert.throws(
    () => tef28Ativacao.obterSnapshotTef28ReadOnly({
      runtimeAcessivel: true,
      agoraMs: 1000
    }),
    (error) => error.codigo === 'TEF28_LEDGER_JSON_INVALIDO'
  );

  const expiracaoLedger = criarLedgerSnapshotFixture(500);
  expiracaoLedger.sessao.slots['TEF27-PIX'].fases.PAGAMENTO.status = 'ISSUED';
  gravarLedgerFixture(ledgerPath, expiracaoLedger);
  const bytesAntesDaExpiracao = fs.readFileSync(ledgerPath);
  const snapshotExpirado = tef28Ativacao.obterSnapshotTef28ReadOnly({
    runtimeAcessivel: true,
    agoraMs: 1000
  });
  assert.equal(snapshotExpirado.sessao.status, 'EXPIRADA');
  assert.equal(snapshotExpirado.sessao.statusPersistido, 'ATIVA');
  assert.equal(snapshotExpirado.slotPix.status, 'NOT_VERIFIABLE');
  assert.equal(snapshotExpirado.slotPix.estado, null);
  assert.deepEqual(fs.readFileSync(ledgerPath), bytesAntesDaExpiracao);
  assert.equal(fs.existsSync(`${ledgerPath}.lock`), false);

  tef28Ativacao.configurarCaminhoLedgerParaTeste(caminhoInacessivel);
  const semRuntime = tef28Ativacao.obterSnapshotTef28ReadOnly({
    runtimeAcessivel: false,
    agoraMs: 1000
  });
  assert.equal(semRuntime.status, 'NOT_VERIFIABLE');
  assert.equal(semRuntime.sessao.status, 'NOT_VERIFIABLE');
  assert.equal(semRuntime.slotPix.status, 'NOT_VERIFIABLE');
  assert.equal(semRuntime.slotPix.estado, null);
  assert.equal(semRuntime.gates.status, 'NOT_VERIFIABLE');

  tef28Ativacao.configurarCaminhoLedgerParaTeste(ledgerPath);
}

function criarRouterDeTeste(estado) {
  const rotaPath = path.join(__dirname, '../../backend/rotas/tef.js');
  const requireFromRoute = createRequire(rotaPath);
  const router = express.Router();
  let autenticacoes = 0;
  let argumentosDiagnostico = null;
  const clientModule = {
    clienteCompartilhadoExistente: () => estado.client
  };
  const allocatorModule = {
    ISOLATION_POLICIES: {
      destaxa: { runtimeKey: 'runtime:destaxa:global' }
    },
    obterTerminalAllocatorExistente: () => estado.allocator
  };
  const databaseModule = new Proxy({}, {
    get(_target, propriedade) {
      if (propriedade === 'then') return undefined;
      estado.databaseCalls = (estado.databaseCalls || 0) + 1;
      throw new Error(`O snapshot não pode acessar database.${String(propriedade)}`);
    }
  });
  const mocks = new Map([
    ['express', { Router: () => router }],
    ['./tefConfiguracao', express.Router()],
    ['./tefConciliacao', express.Router()],
    ['../database', databaseModule],
    ['../services/tef', {}],
    ['../services/tef/sdkDetector', {}],
    ['../services/tef/tefConciliacaoService', {}],
    ['../services/tef/tefDiagnosticoService', {}],
    ['../services/tef/tefEvents', {}],
    ['../services/tef/tefContrato', {}],
    ['../middleware/auth', {
      verificarToken: (req, res, next) => {
        autenticacoes += 1;
        if (estado.exigirBearer
          && req.get('Authorization') !== 'Bearer runtime-snapshot-test') {
          return res.status(401).json({ error: 'Acesso negado.' });
        }
        next();
      }
    }],
    ['../middleware/exigirPermissaoOuSenhaAdmin', {
      exigirPermissaoOuSenhaAdmin: () => (_req, _res, next) => next()
    }],
    ['../services/tef/tefConfigService', {}],
    ['../services/tef/tefFluxoPagamento', {}],
    ['../services/configuracaoService', {}],
    ['../services/auditoria', { gravarAuditoria: async () => {} }],
    ['../services/fechamento-fiscal/NfceSituacaoFiscalService', {
      classificarSituacaoFiscalDaVenda: () => null
    }],
    ['../services/tef/destaxa/DestaxaNativeHostClient', clientModule],
    ['../services/tef/terminalAllocator', allocatorModule],
    ['../services/tef/destaxa/destaxaHomologacaoTef28Ativacao', tef28Ativacao],
    ['../services/tef/destaxa/destaxaEstPdvService', {
      diagnosticarDisponibilidadeDriverEstTef28: async (argumentos) => {
        argumentosDiagnostico = argumentos;
        return { driverProntoParaEst: false };
      }
    }]
  ]);
  const modulo = { exports: {} };
  const fonte = require('node:fs').readFileSync(rotaPath, 'utf8');

  vm.runInNewContext(fonte, {
    module: modulo,
    exports: modulo.exports,
    process,
    console,
    require: (id) => (mocks.has(id) ? mocks.get(id) : requireFromRoute(id))
  }, { filename: rotaPath });

  return {
    router: modulo.exports,
    obterAutenticacoes: () => autenticacoes,
    obterDatabaseCalls: () => estado.databaseCalls || 0,
    obterArgumentosDiagnostico: () => argumentosDiagnostico
  };
}

async function testarRotasAutenticadasESemFallback() {
  const estado = { client: null, allocator: null, databaseCalls: 0 };
  const teste = criarRouterDeTeste(estado);
  const app = express();
  app.use('/api/tef', teste.router);

  const bytesAntes = fs.readFileSync(tef28Ativacao.obterCaminhoLedger());
  const semProcesso = await request(app)
    .get('/api/tef/homologacao-tef28/estado-runtime-readonly')
    .expect(200);
  assert.equal(semProcesso.body.nativeHost.status, 'NOT_VERIFIABLE');
  assert.equal(semProcesso.body.lease.status, 'NOT_VERIFIABLE');
  assert.equal(semProcesso.body.slotPix.status, 'NOT_VERIFIABLE');
  assert.equal(semProcesso.body.slotPix.estado, null);
  assert.equal(semProcesso.body.sessao.status, 'NOT_VERIFIABLE');
  assert.equal(semProcesso.body.gates.status, 'NOT_VERIFIABLE');
  assert.equal(semProcesso.body.runtimeAcessivel, false);

  let hostReads = 0;
  let leaseReads = 0;
  let startCalls = 0;
  let messageCalls = 0;
  estado.client = {
    obterSnapshotReadOnly: () => {
      hostReads += 1;
      return {
        status: 'READY',
        estado: 'READY',
        pid: 4321,
        pronto: true,
        conectado: true,
        securityBootstrapState: 'READY',
        operacaoEmVoo: false
      };
    },
    iniciar: () => { startCalls += 1; },
    enviar: () => { messageCalls += 1; }
  };

  const semAllocator = await request(app)
    .get('/api/tef/homologacao-tef28/estado-runtime-readonly')
    .expect(200);
  assert.equal(semAllocator.body.nativeHost.status, 'READY');
  assert.equal(semAllocator.body.lease.status, 'NOT_VERIFIABLE');
  assert.equal(semAllocator.body.slotPix.status, 'NOT_VERIFIABLE');
  assert.equal(semAllocator.body.slotPix.estado, null);
  assert.equal(hostReads, 1);
  assert.equal(leaseReads, 0);

  estado.allocator = {
    obterSnapshotLeasesReadOnly: () => {
      leaseReads += 1;
      return {
        leases: [{
          leaseId: 'lease-tef79',
          runtimeKey: 'runtime:destaxa:global',
          provedor: 'destaxa',
          terminalTefId: 'TEF27-PIX',
          adquiridoEm: '2026-01-01T00:00:00.000Z',
          expiraEm: '2026-01-01T00:02:00.000Z',
          expirado: false,
          liberado: false,
          resultadoFinanceiroInconclusivo: false
        }]
      };
    }
  };

  const snapshot = await request(app)
    .get('/api/tef/homologacao-tef28/estado-runtime-readonly')
    .expect(200);
  assert.equal(snapshot.body.readOnly, true);
  assert.equal(snapshot.body.runtimeAcessivel, true);
  assert.equal(snapshot.body.nativeHost.status, 'READY');
  assert.equal(snapshot.body.lease.status, 'ACTIVE');
  assert.equal(snapshot.body.sessao.status, 'ATIVA');
  assert.equal(snapshot.body.slotPix.status, 'OBSERVED');
  assert.equal(snapshot.body.slotPix.estado, 'AGUARDANDO_VINCULO');
  assert.equal(snapshot.body.gates.global.status, 'OFF');
  assert.ok(Number.isFinite(Date.parse(snapshot.body.capturadoEm)));
  assert.equal(hostReads, 2);
  assert.equal(leaseReads, 1);
  assert.equal(startCalls, 0);
  assert.equal(messageCalls, 0);
  assert.equal(teste.obterDatabaseCalls(), 0);
  assert.deepEqual(fs.readFileSync(tef28Ativacao.obterCaminhoLedger()), bytesAntes);

  await request(app)
    .get('/api/tef/homologacao-tef28/driver-est/diagnostico?load=0&sync_security=0')
    .expect(200);
  assert.equal(teste.obterArgumentosDiagnostico().tef_transacao_id, null);
  assert.equal(teste.obterArgumentosDiagnostico().permitirLoadDiagnostico, false);
  assert.equal(teste.obterArgumentosDiagnostico().sincronizarHostSeguranca, false);
  assert.equal(teste.obterAutenticacoes(), 4);
}

async function testarRotaExigeAutenticacao() {
  const estado = { client: null, allocator: null, exigirBearer: true };
  const teste = criarRouterDeTeste(estado);
  const app = express();
  app.use('/api/tef', teste.router);

  await request(app)
    .get('/api/tef/homologacao-tef28/estado-runtime-readonly')
    .expect(401);
  const autorizado = await request(app)
    .get('/api/tef/homologacao-tef28/estado-runtime-readonly')
    .set('Authorization', 'Bearer runtime-snapshot-test')
    .expect(200);
  assert.equal(autorizado.body.lease.status, 'NOT_VERIFIABLE');
  assert.equal(teste.obterAutenticacoes(), 2);
}

async function main() {
  const diretorioTeste = fs.mkdtempSync(path.join(os.tmpdir(), 'tef28-snapshot-readonly-'));
  const ledgerPath = path.join(diretorioTeste, 'tef28.json');
  const gateOriginal = process.env.DESTAXA_REAL_TRANSACTION_ENABLED;
  process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';
  try {
    gravarLedgerFixture(ledgerPath, criarLedgerSnapshotFixture(Date.now() + 3600000));
    tef28Ativacao.configurarCaminhoLedgerParaTeste(ledgerPath);
    testarSnapshotNativeHostSemComandos();
    testarSnapshotLeaseSemSweep();
    testarSnapshotTef28SemEfeitos(ledgerPath, diretorioTeste);
    gravarLedgerFixture(ledgerPath, criarLedgerSnapshotFixture(Date.now() + 3600000));
    tef28Ativacao.configurarCaminhoLedgerParaTeste(ledgerPath);
    await testarRotasAutenticadasESemFallback();
    await testarRotaExigeAutenticacao();
    console.log('TEF-79: snapshot TEF-28 read-only, expiração virtual, autenticação e ausência de fallback aprovados.');
  } finally {
    tef28Ativacao.limparCaminhoLedgerDeTeste();
    if (gateOriginal == null) delete process.env.DESTAXA_REAL_TRANSACTION_ENABLED;
    else process.env.DESTAXA_REAL_TRANSACTION_ENABLED = gateOriginal;
    fs.rmSync(diretorioTeste, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
