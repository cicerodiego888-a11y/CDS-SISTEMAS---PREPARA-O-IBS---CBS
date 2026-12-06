'use strict';

const assert = require('assert');

const runtimePath = require.resolve('../../backend/services/tef/destaxa/tefNativeHostBootstrapRuntime');
const clientPath = require.resolve('../../backend/services/tef/destaxa/DestaxaNativeHostClient');
const constantesPath = require.resolve('../../backend/services/tef/destaxa/destaxaConstantes');
const protocoloPath = require.resolve('../../backend/services/tef/destaxa/destaxaNativeHostProtocolo');

const originalCache = new Map();
for (const path of [runtimePath, clientPath, constantesPath, protocoloPath]) {
  originalCache.set(path, require.cache[path]);
}

const originalElectron = Object.getOwnPropertyDescriptor(process.versions, 'electron');
const originalType = Object.getOwnPropertyDescriptor(process, 'type');

function configurarProcessoElectron({ electron = true, type = 'browser' } = {}) {
  if (electron) {
    Object.defineProperty(process.versions, 'electron', {
      value: 'test',
      configurable: true,
      enumerable: true
    });
  } else if (originalElectron) {
    Object.defineProperty(process.versions, 'electron', originalElectron);
  } else {
    delete process.versions.electron;
  }
  Object.defineProperty(process, 'type', {
    value: type,
    configurable: true,
    enumerable: true,
    writable: true
  });
}

function restaurarCache() {
  for (const path of [runtimePath, clientPath, constantesPath, protocoloPath]) {
    delete require.cache[path];
  }
  for (const [path, cached] of originalCache) {
    if (cached) require.cache[path] = cached;
  }
  if (originalElectron) {
    Object.defineProperty(process.versions, 'electron', originalElectron);
  } else {
    delete process.versions.electron;
  }
  if (originalType) {
    Object.defineProperty(process, 'type', originalType);
  } else {
    delete process.type;
  }
}

function mockarRuntime({ gateReal = false, cliente } = {}) {
  require.cache[constantesPath] = {
    id: constantesPath,
    filename: constantesPath,
    loaded: true,
    exports: { transacaoRealHabilitada: () => gateReal }
  };
  require.cache[clientPath] = {
    id: clientPath,
    filename: clientPath,
    loaded: true,
    exports: {
      obterClienteCompartilhado: () => cliente,
      ESTADOS_CLIENTE: {
        OFFLINE: 'OFFLINE',
        HOST_READY_ONLY: 'HOST_READY_ONLY',
        READY: 'READY',
        BUSY: 'BUSY'
      }
    }
  };
  delete require.cache[runtimePath];
  return require(runtimePath);
}

function criarClienteMock({
  estadoInicial = 'OFFLINE',
  iniciarResultado = true,
  status,
  encerramento = { encerrado: true }
} = {}) {
  let estado = estadoInicial;
  const chamadas = [];
  const statusPadrao = {
    pid: 48271,
    processType: 'child_process',
    securityBootstrapState: 'SECURITY_BOOTSTRAP_REQUIRED',
    securityBootstrapRevision: 0,
    gateReal: false,
    operacaoAtiva: null,
    diagnostics: { dllLoaded: false },
    contadores: { dllLoads: 0 }
  };
  const cliente = {
    chamadas,
    getEstado() {
      if (estado === 'OFFLINE') {
        return { estado, pid: null, processType: null, hostReadyOnly: false, eventosCiclo: [] };
      }
      return {
        estado,
        pid: 48271,
        processType: 'child_process',
        hostReadyOnly: true,
        hostSessionId: 'host-session-runtime-test',
        eventosCiclo: ['host.ready'],
        ultimaSaida: null
      };
    },
    async iniciarSomenteHostReady() {
      chamadas.push('HOST_READY_ONLY');
      if (iniciarResultado) estado = 'HOST_READY_ONLY';
      return iniciarResultado;
    },
    async enviar(operation) {
      chamadas.push(operation);
      if (operation === 'STATUS') {
        return status || { error: null, output: statusPadrao };
      }
      throw new Error(`Operação não esperada: ${operation}`);
    },
    async encerrar() {
      chamadas.push('SHUTDOWN');
      return encerramento;
    }
  };
  return cliente;
}

async function executar() {
  try {
    configurarProcessoElectron({ electron: false, type: 'renderer' });
    let runtime = mockarRuntime({ cliente: criarClienteMock() });
    await assert.rejects(
      runtime.prepararNativeHostBootstrapRuntime({ app: { isReady: () => true } }),
      (error) => error.code === 'TEF_RUNTIME_FORA_DO_ELECTRON_MAIN'
    );

    configurarProcessoElectron({ electron: true, type: 'browser' });
    runtime = mockarRuntime({ cliente: criarClienteMock() });
    await assert.rejects(
      runtime.prepararNativeHostBootstrapRuntime({ app: { isReady: () => false } }),
      (error) => error.code === 'TEF_RUNTIME_ELECTRON_NAO_PRONTO'
    );

    runtime = mockarRuntime({ gateReal: true, cliente: criarClienteMock() });
    await assert.rejects(
      runtime.prepararNativeHostBootstrapRuntime({ app: { isReady: () => true } }),
      (error) => error.code === 'TEF_RUNTIME_GATE_REAL_ATIVO'
    );

    runtime = mockarRuntime({ cliente: criarClienteMock({ estadoInicial: 'READY' }) });
    await assert.rejects(
      runtime.prepararNativeHostBootstrapRuntime({ app: { isReady: () => true } }),
      (error) => error.code === 'TEF_RUNTIME_CLIENTE_NAO_OFFLINE'
    );

    const clientePositivo = criarClienteMock();
    runtime = mockarRuntime({ cliente: clientePositivo });
    const resultado = await runtime.prepararNativeHostBootstrapRuntime({
      app: { isReady: () => true }
    });
    assert.strictEqual(resultado.hostReady.confirmado, true);
    assert.strictEqual(resultado.hostReady.pid, 48271);
    assert.strictEqual(resultado.hostReady.processType, 'child_process');
    assert.strictEqual(resultado.status.pid, 48271);
    assert.deepStrictEqual(clientePositivo.chamadas, ['HOST_READY_ONLY', 'STATUS']);
    assert.strictEqual(clientePositivo.chamadas.includes('INIT_CLIENT'), false);
    assert.strictEqual(clientePositivo.chamadas.includes('PING'), false);
    assert.strictEqual(clientePositivo.chamadas.includes('LOAD'), false);
    await resultado.encerrar();
    assert.strictEqual(clientePositivo.chamadas.at(-1), 'SHUTDOWN');

    const statusPadrao = {
      pid: 48271,
      processType: 'child_process',
      securityBootstrapState: 'SECURITY_BOOTSTRAP_REQUIRED',
      securityBootstrapRevision: 0,
      gateReal: false,
      operacaoAtiva: null,
      diagnostics: { dllLoaded: false },
      contadores: { dllLoads: 0 }
    };
    const divergencias = [
      { name: 'pid', altera: (status) => { status.pid = 48272; } },
      { name: 'processType', altera: (status) => { status.processType = 'electron'; } },
      { name: 'bootstrap state', altera: (status) => { status.securityBootstrapState = 'READY'; } },
      { name: 'bootstrap revision', altera: (status) => { status.securityBootstrapRevision = 1; } },
      { name: 'gate real', altera: (status) => { status.gateReal = true; } },
      { name: 'operacao ativa', altera: (status) => { status.operacaoAtiva = 'TX_START'; } },
      { name: 'DLL carregada', altera: (status) => { status.diagnostics.dllLoaded = true; } },
      { name: 'DLL loads', altera: (status) => { status.contadores.dllLoads = 1; } }
    ];
    for (const divergencia of divergencias) {
      const status = JSON.parse(JSON.stringify(statusPadrao));
      divergencia.altera(status);
      assert.strictEqual(
        runtime.validarStatusHostReadyOnly(status, { pid: 48271, processType: 'child_process' }),
        false,
        divergencia.name
      );
    }

    const clienteStatusDivergente = criarClienteMock({
      status: { error: null, output: { ...statusPadrao, gateReal: true } }
    });
    runtime = mockarRuntime({ cliente: clienteStatusDivergente });
    await assert.rejects(
      runtime.prepararNativeHostBootstrapRuntime({ app: { isReady: () => true } }),
      (error) => error.code === 'TEF_RUNTIME_STATUS_INSEGURO'
    );
    assert.strictEqual(clienteStatusDivergente.chamadas.at(-1), 'SHUTDOWN');

    const clienteStatusFalhou = criarClienteMock({
      status: { error: { code: 'HOST_TIMEOUT', message: 'timeout' }, output: null }
    });
    runtime = mockarRuntime({ cliente: clienteStatusFalhou });
    await assert.rejects(
      runtime.prepararNativeHostBootstrapRuntime({ app: { isReady: () => true } }),
      (error) => error.code === 'TEF_RUNTIME_STATUS_FALHOU'
    );
    assert.strictEqual(clienteStatusFalhou.chamadas.at(-1), 'SHUTDOWN');

    const clienteEncerramentoFalhou = criarClienteMock({
      status: { error: null, output: { ...statusPadrao, pid: 48272 } },
      encerramento: { encerrado: false, terminationConfirmed: false }
    });
    runtime = mockarRuntime({ cliente: clienteEncerramentoFalhou });
    await assert.rejects(
      runtime.prepararNativeHostBootstrapRuntime({ app: { isReady: () => true } }),
      (error) => error.code === 'TEF_RUNTIME_STATUS_INSEGURO'
        && error.encerramento?.encerrado === false
    );
    assert.strictEqual(clienteEncerramentoFalhou.chamadas.at(-1), 'SHUTDOWN');

    const falhaHostReady = criarClienteMock({ iniciarResultado: false });
    runtime = mockarRuntime({ cliente: falhaHostReady });
    await assert.rejects(
      runtime.prepararNativeHostBootstrapRuntime({ app: { isReady: () => true } }),
      (error) => error.code === 'TEF_RUNTIME_HOST_READY_FALHOU'
    );
    assert.strictEqual(falhaHostReady.chamadas.includes('STATUS'), false);
    assert.strictEqual(falhaHostReady.chamadas.at(-1), 'SHUTDOWN');

    console.log('TEF-28 runtime readiness: testes positivos e negativos passaram sem processos reais.');
  } finally {
    restaurarCache();
  }
}

executar().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
