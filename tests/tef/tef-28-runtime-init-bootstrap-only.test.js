'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const destaxaLogger = require('../../backend/services/tef/destaxa/destaxaLogger');
const {
  DestaxaNativeHostClient,
  ESTADOS_CLIENTE,
  obterClienteCompartilhado
} = require('../../backend/services/tef/destaxa/DestaxaNativeHostClient');
const {
  OPERACOES_HOST,
  PROTOCOLO,
  criarResponse
} = require('../../backend/services/tef/destaxa/destaxaNativeHostProtocolo');
const {
  prepararNativeHostBootstrapRuntime
} = require('../../backend/services/tef/destaxa/tefNativeHostBootstrapRuntime');

const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tef-28-bootstrap-only-'));
destaxaLogger.configurarArquivoAuditoria(path.join(logDir, 'nativehost.jsonl'));

function criarHarness({
  pidReady,
  noReady = false,
  noReadySpawns = [],
  statusNaoResponde = false,
  matarFalha = false,
  desconectarTermina = true,
  shutdownTermina = true,
  timeoutInicioMs = 100,
  timeoutEncerramentoMs = 25
} = {}) {
  const operacoes = [];
  const processos = [];
  let matarChamadas = 0;
  let desconectarChamadas = 0;
  const status = {
    pid: 48271,
    processType: 'child_process',
    securityBootstrapState: 'SECURITY_BOOTSTRAP_REQUIRED',
    securityBootstrapRevision: 0,
    gateReal: false,
    operacaoAtiva: null,
    diagnostics: { dllLoaded: false },
    contadores: { dllLoads: 0 }
  };
  const spawner = () => {
    const indice = processos.length;
    const pid = 48271 + indice;
    let receber;
    const listenersSaida = [];
    const processo = {
      pid,
      tipo: 'child_process',
      connected: true,
      ref() {},
      unref() {},
      aoReceber(callback) {
        receber = callback;
        if (!noReady && !noReadySpawns.includes(indice)) {
          setImmediate(() => receber({
            tipo: 'HOST_READY',
            protocol: PROTOCOLO,
            pid: pidReady ?? pid,
            processType: 'child_process',
            hostSessionId: 'host-session-test',
            versions: {},
            modoTeste: false,
            tripwire: false
          }));
        }
      },
      aoSair(callback) { listenersSaida.push(callback); },
      aoErro() {},
      enviar(request) {
        operacoes.push(request.operation);
        if (request.operation === OPERACOES_HOST.STATUS) {
          status.pid = pid;
          if (!statusNaoResponde) {
            setImmediate(() => receber(criarResponse(request, { output: status })));
          }
        } else if (request.operation === OPERACOES_HOST.SHUTDOWN) {
          if (!shutdownTermina) return;
          setImmediate(() => {
            receber(criarResponse(request, { output: { sucesso: true } }));
            processo.connected = false;
            processo.emitirSaida(0, null);
          });
        }
      },
      matar() {
        matarChamadas += 1;
        if (matarFalha) throw Object.assign(new Error('kill denied'), { code: 'EACCES' });
        processo.connected = false;
        setImmediate(() => processo.emitirSaida(1, 'SIGTERM'));
      },
      desconectarIpc() {
        desconectarChamadas += 1;
        if (!desconectarTermina) return;
        processo.connected = false;
        setImmediate(() => processo.emitirSaida(0, null));
      },
      emitirSaida(code, signal) {
        for (const listener of listenersSaida.slice()) listener(code, signal);
      }
    };
    processos.push(processo);
    return processo;
  };
  const client = new DestaxaNativeHostClient({
    spawner,
    timeoutInicioMs,
    timeoutEncerramentoMs,
    timeoutMs: 100
  });
  return {
    client,
    operacoes,
    processos,
    get processo() { return processos[0]; },
    get spawns() { return processos.length; },
    emitirSaida(indice, code = 1, signal = 'SIGKILL') {
      processos[indice].connected = false;
      processos[indice].emitirSaida(code, signal);
    },
    get matarChamadas() { return matarChamadas; },
    get desconectarChamadas() { return desconectarChamadas; }
  };
}

function criarClienteNormalEmEstado(estado) {
  let spawns = 0;
  const processo = { pid: 59384, tipo: 'child_process', connected: true };
  const client = new DestaxaNativeHostClient({
    spawner: () => {
      spawns += 1;
      throw new Error('spawn não esperado');
    }
  });
  client._processo = processo;
  client._info = { pid: processo.pid, processType: processo.tipo };
  client._estado = estado;
  if (estado === ESTADOS_CLIENTE.BUSY) {
    client._emVoo = {
      req: { operation: OPERACOES_HOST.PING },
      reservando: false,
      inicio: Date.now(),
      resolve() {},
      timer: null
    };
  }
  return {
    client,
    processo,
    get spawns() { return spawns; }
  };
}

async function executar() {
  try {
    assert.strictEqual(obterClienteCompartilhado(), obterClienteCompartilhado());
    await assert.rejects(
      prepararNativeHostBootstrapRuntime({ app: { isReady: () => true } }),
      (error) => error.code === 'TEF_RUNTIME_FORA_DO_ELECTRON_MAIN'
    );

    let bootstrapCriptograficoChamadas = 0;
    const harness = criarHarness();
    harness.client.configurarProvedorBootstrapSeguranca(() => {
      bootstrapCriptograficoChamadas += 1;
      throw new Error('bootstrap criptográfico não esperado');
    });

    const primeiraInicializacao = harness.client.iniciarSomenteHostReady();
    const inicializacaoDuplicada = harness.client.iniciarSomenteHostReady();
    assert.strictEqual(inicializacaoDuplicada, primeiraInicializacao);
    assert.strictEqual(await primeiraInicializacao, true);
    assert.strictEqual(harness.client.getEstado().estado, ESTADOS_CLIENTE.HOST_READY_ONLY);
    assert.strictEqual(harness.client.getEstado().pid, harness.processo.pid);
    assert.strictEqual(harness.client.getEstado().hostReadyOnly, true);
    assert.strictEqual(bootstrapCriptograficoChamadas, 0);
    assert.strictEqual(await harness.client.iniciar(), false);
    assert.strictEqual((await harness.client.reiniciar()).sucesso, false);

    const statusResposta = await harness.client.enviar(OPERACOES_HOST.STATUS);
    assert.strictEqual(statusResposta.error, null);
    assert.strictEqual(statusResposta.output.pid, harness.processo.pid);
    assert.strictEqual(harness.client.getEstado().estado, ESTADOS_CLIENTE.HOST_READY_ONLY);
    const bloqueada = await harness.client.enviar(OPERACOES_HOST.PING);
    assert.strictEqual(bloqueada.error.code, 'HOST_SECURITY_BOOTSTRAP_REQUIRED');
    const loadBloqueado = await harness.client.enviar(OPERACOES_HOST.LOAD);
    assert.strictEqual(loadBloqueado.error.code, 'HOST_SECURITY_BOOTSTRAP_REQUIRED');
    assert.deepStrictEqual(harness.operacoes, [OPERACOES_HOST.STATUS]);
    assert.strictEqual(bootstrapCriptograficoChamadas, 0);

    const encerramento = await harness.client.encerrar();
    assert.strictEqual(encerramento.encerrado, true);
    assert.strictEqual(harness.operacoes.includes(OPERACOES_HOST.SHUTDOWN), true);

    const quedaAposReady = criarHarness();
    let bootstrapAposQueda = 0;
    quedaAposReady.client.configurarProvedorBootstrapSeguranca(() => {
      bootstrapAposQueda += 1;
      throw new Error('bootstrap criptográfico não esperado');
    });
    assert.strictEqual(await quedaAposReady.client.iniciarSomenteHostReady(), true);
    assert.strictEqual(quedaAposReady.client.getEstado().hostReadyOnly, true);
    quedaAposReady.emitirSaida(0);
    assert.strictEqual(quedaAposReady.client.getEstado().estado, ESTADOS_CLIENTE.CRASHED);
    assert.strictEqual(quedaAposReady.client.getEstado().pid, null);
    assert.strictEqual(quedaAposReady.client.getEstado().hostReadyOnly, false);
    assert.strictEqual(quedaAposReady.client._info, null);
    assert.strictEqual(quedaAposReady.client._hostReadyOnlyRetryAllowed, true);
    assert.strictEqual(await quedaAposReady.client.iniciar(), false);
    const retryAposReady = quedaAposReady.client.iniciarSomenteHostReady();
    assert.strictEqual(quedaAposReady.client.iniciarSomenteHostReady(), retryAposReady);
    assert.strictEqual(await retryAposReady, true);
    assert.strictEqual(quedaAposReady.spawns, 2);
    const statusAposRetry = await quedaAposReady.client.enviar(OPERACOES_HOST.STATUS);
    assert.strictEqual(statusAposRetry.error, null);
    assert.strictEqual(statusAposRetry.output.pid, quedaAposReady.processos[1].pid);
    assert.strictEqual(statusAposRetry.output.gateReal, false);
    assert.strictEqual(statusAposRetry.output.diagnostics.dllLoaded, false);
    assert.strictEqual(statusAposRetry.output.contadores.dllLoads, 0);
    assert.strictEqual((await quedaAposReady.client.enviar(OPERACOES_HOST.PING)).error.code, 'HOST_SECURITY_BOOTSTRAP_REQUIRED');
    assert.strictEqual((await quedaAposReady.client.enviar(OPERACOES_HOST.LOAD)).error.code, 'HOST_SECURITY_BOOTSTRAP_REQUIRED');
    assert.deepStrictEqual(quedaAposReady.operacoes, [OPERACOES_HOST.STATUS]);
    assert.strictEqual(bootstrapAposQueda, 0);
    const geracaoDoRetry = quedaAposReady.client._geracao;
    quedaAposReady.processos[0].emitirSaida(9, 'SIGKILL');
    assert.strictEqual(quedaAposReady.client._processo, quedaAposReady.processos[1]);
    assert.strictEqual(quedaAposReady.client._info.pid, quedaAposReady.processos[1].pid);
    assert.strictEqual(quedaAposReady.client.getEstado().estado, ESTADOS_CLIENTE.HOST_READY_ONLY);
    assert.strictEqual(quedaAposReady.client._geracao, geracaoDoRetry);

    const quedaDuranteInicio = criarHarness({ noReadySpawns: [0] });
    const inicioInterrompido = quedaDuranteInicio.client.iniciarSomenteHostReady();
    quedaDuranteInicio.emitirSaida(0);
    assert.strictEqual(await inicioInterrompido, false);
    assert.strictEqual(quedaDuranteInicio.client.getEstado().estado, ESTADOS_CLIENTE.OFFLINE);
    assert.strictEqual(quedaDuranteInicio.client._processo, null);
    assert.strictEqual(quedaDuranteInicio.client._info, null);
    assert.strictEqual(quedaDuranteInicio.client._hostReadyOnlyRetryAllowed, true);
    assert.strictEqual(await quedaDuranteInicio.client.iniciarSomenteHostReady(), true);
    assert.strictEqual(quedaDuranteInicio.spawns, 2);

    const statusInterrompido = criarHarness({ statusNaoResponde: true });
    assert.strictEqual(await statusInterrompido.client.iniciarSomenteHostReady(), true);
    const promiseStatusInterrompido = statusInterrompido.client.enviar(OPERACOES_HOST.STATUS);
    statusInterrompido.emitirSaida(0);
    const respostaAposCrash = await promiseStatusInterrompido;
    assert.strictEqual(respostaAposCrash.error.code, 'HOST_CRASHED');
    assert.strictEqual(statusInterrompido.client._emVoo, null);
    assert.strictEqual(statusInterrompido.client._processo, null);

    for (const estadoNormal of [ESTADOS_CLIENTE.READY, ESTADOS_CLIENTE.BUSY]) {
      const clienteExistente = criarClienteNormalEmEstado(estadoNormal);
      await assert.rejects(
        clienteExistente.client.iniciarSomenteHostReady(),
        (error) => error.code === 'HOST_READY_ONLY_UNAVAILABLE'
      );
      assert.strictEqual(clienteExistente.client.getEstado().estado, estadoNormal);
      assert.strictEqual(clienteExistente.client.getEstado().hostReadyOnly, false);
      assert.strictEqual(clienteExistente.client._processo, clienteExistente.processo);
      assert.strictEqual(clienteExistente.spawns, 0);
    }

    const pidIncorreto = criarHarness({ pidReady: 48272 });
    assert.strictEqual(await pidIncorreto.client.iniciarSomenteHostReady(), false);
    assert.strictEqual(pidIncorreto.matarChamadas, 1);
    assert.strictEqual(pidIncorreto.client.getEstado().estado, ESTADOS_CLIENTE.CRASHED);

    const timeoutComFallback = criarHarness({
      noReady: true,
      matarFalha: true,
      timeoutInicioMs: 15,
      timeoutEncerramentoMs: 15
    });
    assert.strictEqual(await timeoutComFallback.client.iniciarSomenteHostReady(), false);
    assert.strictEqual(timeoutComFallback.matarChamadas, 1);
    assert.strictEqual(timeoutComFallback.desconectarChamadas, 1);
    assert.strictEqual(timeoutComFallback.client.getEstado().estado, ESTADOS_CLIENTE.CRASHED);
    assert.strictEqual(timeoutComFallback.client._processo, null);

    const processoPersistente = criarHarness({
      noReady: true,
      matarFalha: true,
      desconectarTermina: false,
      timeoutInicioMs: 10,
      timeoutEncerramentoMs: 10
    });
    assert.strictEqual(await processoPersistente.client.iniciarSomenteHostReady(), false);
    const encerramentoNaoConfirmado = await processoPersistente.client.encerrar({ aguardarMs: 10 });
    assert.strictEqual(encerramentoNaoConfirmado.encerrado, false);
    assert.strictEqual(encerramentoNaoConfirmado.terminationConfirmed, false);
    assert.strictEqual(processoPersistente.client._processo, processoPersistente.processo);
    assert.strictEqual(processoPersistente.client.getEstado().ultimaSaida.terminationConfirmed, false);
    assert.strictEqual(await processoPersistente.client.iniciarSomenteHostReady(), false);
    assert.strictEqual(await processoPersistente.client.iniciar(), false);
    assert.strictEqual(processoPersistente.spawns, 1);
    const geracaoAntesDaReconciliacao = processoPersistente.client._geracao;
    const reconciliacaoComProcessoVivo = await processoPersistente.client.prepararHostParaReconciliacao('simulacao-auditoria');
    assert.strictEqual(reconciliacaoComProcessoVivo.sucesso, false);
    assert.strictEqual(reconciliacaoComProcessoVivo.terminationConfirmed, false);
    assert.strictEqual(processoPersistente.client._processo, processoPersistente.processo);
    assert.strictEqual(processoPersistente.client._geracao, geracaoAntesDaReconciliacao);
    assert.strictEqual(processoPersistente.spawns, 1);

    const shutdownPersistente = criarHarness({
      matarFalha: true,
      desconectarTermina: false,
      shutdownTermina: false,
      timeoutEncerramentoMs: 10
    });
    assert.strictEqual(await shutdownPersistente.client.iniciarSomenteHostReady(), true);
    const shutdownNaoConfirmado = await shutdownPersistente.client.encerrar({ aguardarMs: 10 });
    assert.strictEqual(shutdownNaoConfirmado.encerrado, false);
    assert.strictEqual(shutdownNaoConfirmado.terminationConfirmed, false);
    assert.strictEqual(shutdownPersistente.client._processo, shutdownPersistente.processo);

    const registros = fs.readFileSync(path.join(logDir, 'nativehost.jsonl'), 'utf8');
    assert.match(registros, /"tipo":"host\.ready"/);
    assert.match(registros, /"tipo":"host\.ready\.rejected"/);
    assert.match(registros, /"tipo":"host\.termination\.fallback"/);
    assert.match(registros, /"tipo":"host\.termination\.unconfirmed"/);
    assert.match(registros, /"pidHost":48271/);

    console.log('TEF-28 runtime init bootstrap-only: testes passaram com spawn simulado; sem bootstrap criptográfico ou operação financeira.');
  } finally {
    destaxaLogger.limparArquivoAuditoriaConfigurado();
    const logPath = path.join(logDir, 'nativehost.jsonl');
    if (fs.existsSync(logPath)) fs.unlinkSync(logPath);
    fs.rmdirSync(logDir);
  }
}

executar().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
