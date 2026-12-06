'use strict';

const { OPERACOES_HOST } = require('./destaxaNativeHostProtocolo');
const { transacaoRealHabilitada } = require('./destaxaConstantes');
const { obterClienteCompartilhado, ESTADOS_CLIENTE } = require('./DestaxaNativeHostClient');

let inicializacao = null;

function criarErro(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function validarStatusHostReadyOnly(status, estadoCliente) {
  return Boolean(status
    && status.pid === estadoCliente.pid
    && status.processType === estadoCliente.processType
    && status.securityBootstrapState === 'SECURITY_BOOTSTRAP_REQUIRED'
    && status.securityBootstrapRevision === 0
    && status.gateReal === false
    && status.operacaoAtiva === null
    && status.diagnostics?.dllLoaded === false
    && status.contadores?.dllLoads === 0);
}

async function encerrarAposFalha(cliente, erro) {
  try {
    const resultado = await cliente.encerrar();
    if (!resultado?.encerrado) erro.encerramento = resultado;
  } catch (erroEncerramento) {
    erro.erroEncerramento = erroEncerramento;
  }
  throw erro;
}

async function executarBootstrapRuntime(cliente) {
  try {
    const iniciado = await cliente.iniciarSomenteHostReady();
    if (!iniciado) {
      const detalhe = cliente.getEstado()?.ultimaSaida?.motivo;
      throw criarErro(
        'TEF_RUNTIME_HOST_READY_FALHOU',
        `NativeHost não confirmou HOST_READY${detalhe ? `: ${detalhe}` : '.'}`
      );
    }

    const estadoCliente = cliente.getEstado();
    if (estadoCliente.estado !== ESTADOS_CLIENTE.HOST_READY_ONLY
        || estadoCliente.hostReadyOnly !== true
        || !Number.isSafeInteger(estadoCliente.pid)
        || estadoCliente.pid <= 0) {
      throw criarErro(
        'TEF_RUNTIME_HOST_READY_INVALIDO',
        'O singleton NativeHost não está em estado HOST_READY_ONLY com PID válido.'
      );
    }

    const resposta = await cliente.enviar(OPERACOES_HOST.STATUS);
    if (resposta.error) {
      throw criarErro(
        'TEF_RUNTIME_STATUS_FALHOU',
        `NativeHost não respondeu ao STATUS: ${resposta.error.message || resposta.error.code}`
      );
    }

    const status = resposta.output;
    const statusSeguro = validarStatusHostReadyOnly(status, estadoCliente);
    if (!statusSeguro) {
      throw criarErro(
        'TEF_RUNTIME_STATUS_INSEGURO',
        'STATUS não comprova PID correspondente, gates desligados, bootstrap criptográfico não executado e DLL não carregada.'
      );
    }

    const statusSnapshot = Object.freeze(JSON.parse(JSON.stringify(status)));
    const hostReady = Object.freeze({
      pid: estadoCliente.pid,
      pidPai: process.pid,
      processType: estadoCliente.processType,
      hostSessionId: estadoCliente.hostSessionId,
      confirmado: true,
      eventos: Object.freeze(estadoCliente.eventosCiclo.slice())
    });
    return Object.freeze({
      hostReady,
      status: statusSnapshot,
      encerrar: () => cliente.encerrar()
    });
  } catch (error) {
    return encerrarAposFalha(cliente, error);
  }
}

/**
 * Inicializa somente o processo NativeHost no Electron main e retorna evidência
 * de HOST_READY/STATUS. Não assina claims nem executa bootstrap de segurança.
 */
function prepararNativeHostBootstrapRuntime({ app } = {}) {
  if (!process.versions.electron || process.type !== 'browser') {
    return Promise.reject(criarErro(
      'TEF_RUNTIME_FORA_DO_ELECTRON_MAIN',
      'O bootstrap runtime só pode ser solicitado pelo processo principal do Electron.'
    ));
  }
  if (!app || typeof app.isReady !== 'function' || !app.isReady()) {
    return Promise.reject(criarErro(
      'TEF_RUNTIME_ELECTRON_NAO_PRONTO',
      'O app Electron precisa estar pronto antes do spawn isolado do NativeHost.'
    ));
  }
  if (transacaoRealHabilitada()) {
    return Promise.reject(criarErro(
      'TEF_RUNTIME_GATE_REAL_ATIVO',
      'O bootstrap runtime exige o gate financeiro real desligado.'
    ));
  }
  if (inicializacao) return inicializacao;

  const cliente = obterClienteCompartilhado();
  const estado = cliente.getEstado();
  if (estado.estado !== ESTADOS_CLIENTE.OFFLINE) {
    return Promise.reject(criarErro(
      'TEF_RUNTIME_CLIENTE_NAO_OFFLINE',
      `Bootstrap runtime recusado: singleton NativeHost está em ${estado.estado}.`
    ));
  }

  inicializacao = executarBootstrapRuntime(cliente).catch((error) => {
    inicializacao = null;
    throw error;
  });
  return inicializacao;
}

module.exports = {
  prepararNativeHostBootstrapRuntime,
  validarStatusHostReadyOnly
};
