'use strict';

/**
 * Proxy assíncrono do DestaxaNativeBridge executado no TEF Native Host.
 * Mesma superfície usada pelo DestaxaRealAdapter; nenhuma DLL é carregada
 * no processo principal.
 */

const { PROVIDER, ESTADOS } = require('./destaxaConstantes');
const { OPERACOES_HOST, ERROS_HOST, sanitizar } = require('./destaxaNativeHostProtocolo');
const { obterClienteCompartilhado } = require('./DestaxaNativeHostClient');

function diagnosticoIndisponivel(error) {
  return {
    provider: PROVIDER,
    mode: 'real',
    dllPath: null,
    dllExists: false,
    dllLoaded: false,
    exportsValid: false,
    exports: {},
    clientInitialized: false,
    clientResultCode: null,
    estado: error.code || ESTADOS.DLL_NOT_FOUND,
    tefDisponivel: false,
    transactionCommunicationValidated: false,
    authorizationAvailable: false,
    ultimoErro: { codigo: error.code, mensagem: error.message }
  };
}

class DestaxaHostBridge {
  constructor({ client = null, config = {} } = {}) {
    this._client = client || obterClienteCompartilhado();
    this.config = config;
    this._transactionId = null;
  }

  get client() {
    return this._client;
  }

  _chamar(operacao, payload = {}, transactionId = null, opcoes = {}) {
    return this._client.enviar(operacao, payload, {
      transactionId,
      timeoutMs: opcoes.timeoutMs,
      abortPinpad: opcoes.abortPinpad === true
    });
  }

  _falha(resposta) {
    return { sucesso: false, codigo: resposta.error.code, mensagem: resposta.error.message };
  }

  async _status() {
    return this._chamar(OPERACOES_HOST.STATUS);
  }

  async isLoaded() {
    const r = await this._status();
    return !r.error && r.output?.diagnostics?.dllLoaded === true;
  }

  async load() {
    const r = await this._chamar(OPERACOES_HOST.LOAD, { config: sanitizar(this.config) });
    return r.error ? this._falha(r) : r.output;
  }

  async getDiagnostics() {
    const r = await this._status();
    return r.error ? diagnosticoIndisponivel(r.error) : r.output.diagnostics;
  }

  async getHostStatus() {
    const r = await this._status();
    return r.error ? { disponivel: false, erro: r.error } : { disponivel: true, ...r.output };
  }

  async iniciarClient(config = this.config) {
    const r = await this._chamar(OPERACOES_HOST.INIT_CLIENT, { config: sanitizar(config) });
    return r.error ? { ...this._falha(r), estado: r.error.code } : r.output;
  }

  async habilitarTransacaoReal(opcoes = {}) {
    const payload = {};
    if (opcoes && opcoes.exceptionalPermit) {
      payload.exceptionalPermit = sanitizar(opcoes.exceptionalPermit);
    }
    const r = await this._chamar(OPERACOES_HOST.ENABLE_REAL, payload);
    return r.error ? this._falha(r) : r.output;
  }

  /**
   * DESTAXA-CPF-11 — solicita ao Native Host o armamento tipado de coleta CPF.
   * Renderer não chama isto diretamente; só Main/Adapter sob intent.
   */
  async habilitarColetaCpfAdministrativa(opcoes = {}) {
    const payload = {
      transactionId: opcoes.transactionId != null ? String(opcoes.transactionId) : null,
      capabilityId: opcoes.capabilityId != null ? String(opcoes.capabilityId) : null
    };
    if (opcoes.permitirDriverExistente === true) {
      payload.permitirDriverExistente = true;
    }
    const r = await this._chamar(
      OPERACOES_HOST.ENABLE_CPF_COLETA,
      sanitizar(payload),
      payload.transactionId
    );
    return r.error ? this._falha(r) : r.output;
  }

  async desarmarColetaCpfAdministrativa(opcoes = {}) {
    const payload = {
      transactionId: opcoes.transactionId != null ? String(opcoes.transactionId) : null,
      capabilityId: opcoes.capabilityId != null ? String(opcoes.capabilityId) : null
    };
    const r = await this._chamar(
      OPERACOES_HOST.DISARM_CPF_COLETA,
      sanitizar(payload),
      payload.transactionId
    );
    return r.error ? this._falha(r) : (r.output || { sucesso: true });
  }

  /**
   * Resultado transacional: resposta do host, UNKNOWN (timeout/queda: output do
   * cliente) ou "não executada" (ocupado/offline) — nunca aprovado/negado inferido.
   */
  _resultadoTransacional(r, transactionId) {
    if (!r.error) {
      if (r.output?.contexto?.transactionId) this._transactionId = r.output.contexto.transactionId;
      return r.output;
    }
    if (r.output) return r.output;
    const recusaLocalAntesDoEnvio = r.local === true
      && r.error.code === ERROS_HOST.HOST_RECONCILIATION_PENDING;
    const sessao = recusaLocalAntesDoEnvio && this._client && typeof this._client.getEstado === 'function'
      ? this._client.getEstado().hostSessionId
      : null;
    return {
      sucesso: false,
      codigo: r.error.code,
      codigoDestaxa: r.error.code,
      mensagem: r.error.message,
      estado: null,
      naoExecutada: true,
      retryAllowed: false,
      retryReason: r.error.code,
      requerContinuacao: false,
      local: r.local === true,
      origemResposta: r.local === true ? '_respostaLocal' : null,
      txStartEnviado: recusaLocalAntesDoEnvio ? false : null,
      inicioNativo: recusaLocalAntesDoEnvio ? false : null,
      envioExterno: recusaLocalAntesDoEnvio ? false : null,
      hostSessionId: sessao,
      contexto: transactionId ? { transactionId: String(transactionId) } : null
    };
  }

  async iniciarTransacaoDestaxa(operacao, camposEntrada = {}, opcoes = {}) {
    const transactionId = opcoes.transactionId != null ? String(opcoes.transactionId) : null;
    // DESTAXA-CPF-09 — identidade cpf-coleta:* é administrativa (não exige tef_transacoes).
    const { ehIdentidadeCpfColeta } = require('../tefNativeHostIntentCpf');
    const coletaCpf = ehIdentidadeCpfColeta(transactionId);
    // MRT-27 — com gate financeiro ON, TX_START financeiro exige identidade persistida
    if (!coletaCpf) {
      const { validarTxStartComPersistencia } = require('../tefPersistenciaObrigatoria');
      const guardTx = validarTxStartComPersistencia({ transactionId }, null);
      if (!guardTx.ok) {
        return {
          sucesso: false,
          codigo: guardTx.codigo,
          codigoDestaxa: guardTx.codigo,
          mensagem: guardTx.mensagem,
          estado: null,
          naoExecutada: true,
          retryAllowed: false,
          retryReason: guardTx.codigo,
          requerContinuacao: false,
          contexto: null
        };
      }
    } else if (!transactionId) {
      return {
        sucesso: false,
        codigo: 'DESTAXA_CPF_IDENTIDADE_AUSENTE',
        codigoDestaxa: 'DESTAXA_CPF_IDENTIDADE_AUSENTE',
        mensagem: 'Coleta CPF exige identidade não financeira cpf-coleta:*.',
        estado: null,
        naoExecutada: true,
        retryAllowed: false,
        retryReason: 'DESTAXA_CPF_IDENTIDADE_AUSENTE',
        requerContinuacao: false,
        contexto: null
      };
    }
    if (transactionId) this._transactionId = transactionId;
    // MRT-31 — documenta envelope IPC (transactionId ≠ campos DLL); não altera envio
    try {
      const { montarEnvelopeIpcTxStart } = require('./destaxaFluxoInstrumentacao');
      const envelope = montarEnvelopeIpcTxStart({
        operacao,
        campos: sanitizar(camposEntrada),
        transactionId
      });
      require('./destaxaLogger').registrar('fluxo.IPC_TX_START_ENVELOPE', {
        transactionId: envelope.transactionId,
        operacao: envelope.payload.operacao,
        chavesCampos: Object.keys(envelope.payload.campos || {}),
        transactionIdForaDaEntradaDll: true
      });
    } catch (_) { /* instrumentação best-effort */ }
    try {
      const {
        encerrarReconciliacaoNaoRealizadaPersistida,
        limparContextoHostResiduoNaoRealizada
      } = require('../encerrarReconciliacaoNaoRealizadaPersistida');
      const { leitorTransacaoParaReconciliacao } = require('../leitorTransacaoReconciliacao');
      // vendaId omitido: a trava é da transactionId latched (pode ser venda anterior
      // cujo QR expirou). Exigir a venda nova bloqueava TX_START com HOST_RECONCILIATION_PENDING.
      await encerrarReconciliacaoNaoRealizadaPersistida({
        cliente: this._client,
        leitor: leitorTransacaoParaReconciliacao,
        contexto: {
          vendaId: null,
          empresaId: null,
          hostSessionId: this._client && typeof this._client.getEstado === 'function'
            ? this._client.getEstado().hostSessionId
            : null
        }
      });
      // Latch local já limpo, mas NativeHost pode manter contexto UNKNOWN do QR.
      await limparContextoHostResiduoNaoRealizada({
        cliente: this._client,
        leitor: leitorTransacaoParaReconciliacao
      });
    } catch (_) { /* falha de leitura mantém a trava */ }
    const r = await this._chamar(
      OPERACOES_HOST.TX_START,
      { operacao, campos: sanitizar(camposEntrada) },
      transactionId,
      opcoes
    );
    return this._resultadoTransacional(r, transactionId);
  }

  async continuarTransacaoDestaxa(respostaEntrada = {}, opcoes = {}) {
    // MRT-23 — adapter pode ser recriado na continuidade; o IPC deve levar o
    // transactionId do ciclo (não só this._transactionId do bridge novo).
    const transactionId = opcoes.transactionId != null
      ? String(opcoes.transactionId)
      : (this._transactionId != null ? String(this._transactionId) : null);
    if (transactionId) this._transactionId = transactionId;
    const r = await this._chamar(
      OPERACOES_HOST.TX_CONTINUE,
      { resposta: sanitizar(respostaEntrada) },
      transactionId,
      opcoes
    );
    return this._resultadoTransacional(r, transactionId);
  }

  async finalizarTransacaoDestaxa(confirmacao, opcoes = {}) {
    const transactionId = opcoes.transactionId != null
      ? String(opcoes.transactionId)
      : (this._transactionId != null ? String(this._transactionId) : null);
    if (transactionId) this._transactionId = transactionId;
    const r = await this._chamar(
      OPERACOES_HOST.TX_FINALIZE,
      { confirmacao },
      transactionId,
      {
        ...opcoes,
        // Teste 17: só marca abortPinpad quando o caller pede (CONTINUE em voo).
        abortPinpad: opcoes.abortPinpad === true
      }
    );
    return this._resultadoTransacional(r, transactionId);
  }

  async getTransacaoContexto() {
    const r = await this._status();
    return r.error ? null : r.output.contexto;
  }

  async configurarDriverTransacaoMock(passos = []) {
    const r = await this._chamar(OPERACOES_HOST.CONFIGURE_MOCK, { passos: sanitizar(passos) });
    return r.error ? this._falha(r) : r.output;
  }

  async unload() {
    const r = await this._chamar(OPERACOES_HOST.UNLOAD);
    return r.error ? this._falha(r) : r.output;
  }
}

module.exports = DestaxaHostBridge;
