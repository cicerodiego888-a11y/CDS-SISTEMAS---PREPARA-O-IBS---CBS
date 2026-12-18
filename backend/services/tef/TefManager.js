const crypto = require('crypto');
const { AsyncLocalStorage } = require('async_hooks');
const { obterAdapter, criarAdapter } = require('./tefFactory');
const { selecionarAdapterPorRouteDecision } = require('./tefAdapterSelection');
const {
  obterAdapterDaTransacao,
  montarIdentidadeAdapterPersistencia,
  mesclarPayloadPreservandoIdentidade,
  hidratarTransacaoParaCiclo,
  lerPayloadTransacao
} = require('./tefAdapterCiclo');
const repository = require('./tefRepository');
const { criarTefExternalOperationGuard } = require('./tefExternalOperationGuard');
const {
  agruparPendenciasOperacoesExternas
} = require('./tefExternalOperationRecovery');
const {
  ehPayloadIndecifravel,
  ehMarcadorLeituraIndecifravel,
  exigirPayloadFinanceiroLegivel,
  extrairPayloadFinanceiroOuNulo,
  CODIGO_PAYLOAD_INDECIFRAVEL
} = require('./tefPayloadIntegridade');
const tefEvents = require('./tefEvents');
const tefContrato = require('./tefContrato');
const { evidenciarAbortoTimeoutDestaxa, timeoutLeituraQrPixSemCaptura } = require('./destaxa/destaxaProtocolo');
const TefFiscalValidator = require('./tefFiscalValidator');
const tefFiscalContextService = require('./tefFiscalContextService');
const DataMaskingService = require('../crypto/dataMaskingService');
const {
  EVENTO_LIBERACAO,
  EVENTO_COMMIT,
  criarClaimsEvidencia,
  assinarEvidencia,
  assinarAutorizacaoReconciliacao: assinarClaimsAutorizacaoReconciliacao,
  assinarBootstrapSeguranca: assinarClaimsBootstrapSeguranca,
  validarEvidenciaTransacao,
  obterChavePublica
} = require('./tefReconciliationEvidence');
const tefLockService = require('./tefLockService');
const tefFraudDetectionService = require('./tefFraudDetectionService');
const tefRetryService = require('./tefRetryService');
const tefCircuitBreakerService = require('./tefCircuitBreakerService');
const tefFailureNotificationService = require('./tefFailureNotificationService');
const tefFluxoPagamento = require('./tefFluxoPagamento');
const tefRouterIntegration = require('./tefRouterIntegration');
const {
  obterTerminalRecoveryService,
  mesclarFonteDuravel
} = require('./terminalRecovery');
const {
  ESTADOS_BOOTSTRAP,
  PROTOCOLO
} = require('./destaxa/destaxaNativeHostProtocolo');
const {
  FINANCIAL_STATES,
  classificarErroFinanceiro,
  classificarResultadoFinanceiro,
  decidirResultadoTardio,
  montarLogDecisao
} = require('./tefFinancialSafetyPolicy');
const {
  garantirIdentidadeOperacao,
  montarBlocoPersistenciaPreEnvio,
  classificarIdempotencia,
  projetarRecuperacaoIdentidade,
  ERROS_PERSISTENCIA
} = require('./tefPersistenciaObrigatoria');

const ESTADOS_TRAVA_RESULTADO_TARDIO = Object.freeze({
  AGUARDANDO_RESULTADO: 'AGUARDANDO_RESULTADO_TARDIO',
  RECONCILIACAO_PENDENTE: 'RECONCILIACAO_PENDENTE'
});

const STATUS_POR_RECONCILIACAO = Object.freeze({
  [FINANCIAL_STATES.CONFIRMED_SUCCESS]: tefContrato.STATUS.APROVADO,
  [FINANCIAL_STATES.CONFIRMED_DENIED]: tefContrato.STATUS.NEGADO,
  CANCELLED: tefContrato.STATUS.CANCELADO,
  /** Não houve cobrança na adquirente — distinto de CANCELLED (cancelamento financeiro). */
  [FINANCIAL_STATES.INEXISTENT]: tefContrato.STATUS.NAO_REALIZADA
});
const tefExternalOperationGuard = criarTefExternalOperationGuard(repository);

function fingerprintDerivadoDeIdempotency(idempotencyKey) {
  const chave = String(idempotencyKey || '').trim();
  if (!chave) return null;
  // TEF-21: UNKNOWN/legado pode não ter persistencia.fingerprint; derivação estável
  // a partir da idempotency_key para fechar identidade na reconciliação oficial.
  return crypto.createHash('sha256').update(chave, 'utf8').digest('hex').slice(0, 32);
}

function identidadeTransacaoPersistida(linha) {
  // Payload ilegível: identidade só a partir de colunas da linha — nunca do marcador sintético.
  const payload = ehPayloadIndecifravel(linha)
    ? {}
    : (extrairPayloadFinanceiroOuNulo(linha) || {});
  const persistencia = payload.persistencia || {};
  if (linha?.idempotency_key
    && persistencia.idempotency_key
    && String(linha.idempotency_key) !== String(persistencia.idempotency_key)) {
    const error = new Error('idempotency_key divergente entre linha e payload TEF');
    error.code = 'TEF_RECONCILIACAO_IDENTIDADE_DIVERGENTE';
    throw error;
  }
  const idempotencyKey = linha?.idempotency_key || persistencia.idempotency_key || null;
  const fingerprint = persistencia.fingerprint
    || fingerprintDerivadoDeIdempotency(idempotencyKey);
  return {
    transactionId: linha?.id != null ? String(linha.id) : null,
    operation_id: persistencia.operation_id || linha?.codigo_transacao || null,
    idempotency_key: idempotencyKey,
    fingerprint
  };
}

function validarRegistroReconciliacao(linha, dados, statusEsperado) {
  if (ehPayloadIndecifravel(linha)) {
    const error = new Error('Reconciliação recusada: payload TEF indecifrável (integridade)');
    error.code = CODIGO_PAYLOAD_INDECIFRAVEL;
    error.retryAllowed = false;
    throw error;
  }
  const identidade = identidadeTransacaoPersistida(linha);
  const reconciliacao = linha?.payload_retorno?.reconciliacao;
  const statusFinal = STATUS_POR_RECONCILIACAO[dados?.financialState];
  const identidadeIncompleta = [
    identidade.transactionId,
    identidade.operation_id,
    identidade.idempotency_key,
    identidade.fingerprint
  ].some((valor) => typeof valor !== 'string' || !valor.trim());
  const diferencaIdentidade = !reconciliacao
    || String(reconciliacao.transactionId || '') !== identidade.transactionId
    || (identidade.operation_id != null
      && String(reconciliacao.operation_id || '') !== String(identidade.operation_id))
    || (identidade.idempotency_key != null
      && String(reconciliacao.idempotency_key || '') !== String(identidade.idempotency_key))
    || (identidade.fingerprint != null
      && String(reconciliacao.fingerprint || '') !== String(identidade.fingerprint));
  if (!linha
    || identidadeIncompleta
    || String(linha.id) !== identidade.transactionId
    || linha.status !== statusEsperado
    || diferencaIdentidade
    || reconciliacao.financialState !== dados.financialState
    || reconciliacao.resultStatus !== statusFinal
    || String(reconciliacao.usuario || '') !== String(dados.usuario || '')
    || String(reconciliacao.observacao || '') !== String(dados.observacao || '')
    || reconciliacao.confirmacao_explicita !== true) {
    const error = new Error('Registro TEF não confirma integralmente a identidade e o desfecho da reconciliação');
    error.code = 'TEF_RECONCILIACAO_PERSISTENCIA_DIVERGENTE';
    throw error;
  }
  return { identidade, reconciliacao };
}

function lerPayloadEvidencia(row) {
  try {
    if (typeof row?.payload === 'string') return JSON.parse(row.payload);
    if (row?.payload && typeof row.payload === 'object' && !Array.isArray(row.payload)) return row.payload;
  } catch (_) {
    return null;
  }
  return null;
}

function eventoPertenceATransacao(row, transactionId) {
  if (String(row?.transacao_id ?? '') === String(transactionId)) return true;
  const payload = lerPayloadEvidencia(row);
  const transactionIdDoPayload = payload?.claims?.transactionId
    || payload?.transactionId
    || payload?.transacao_id;
  return transactionIdDoPayload != null
    && String(transactionIdDoPayload) === String(transactionId);
}

function validarParEvidenciasReconciliacao(linha, reconciliacao, identidade, eventos) {
  const id = String(linha.id);
  const liberacoes = eventos.filter((row) =>
    row.tipo === EVENTO_LIBERACAO && eventoPertenceATransacao(row, id));
  const commits = eventos.filter((row) =>
    row.tipo === EVENTO_COMMIT && eventoPertenceATransacao(row, id));
  if (liberacoes.length !== 1 || commits.length !== 1) {
    throw new Error('Evidência de RELEASE/COMMIT ausente ou duplicada');
  }

  const eventoRelease = liberacoes[0];
  const eventoCommit = commits[0];
  const release = validarEvidenciaTransacao(
    lerPayloadEvidencia(eventoRelease),
    EVENTO_LIBERACAO,
    identidade
  );
  const commit = validarEvidenciaTransacao(
    lerPayloadEvidencia(eventoCommit),
    EVENTO_COMMIT,
    identidade
  );
  if (!release || !commit
    || String(eventoRelease.transacao_id ?? '') !== id
    || String(eventoCommit.transacao_id ?? '') !== id
    || release.transacao_id !== id
    || release.financialState !== reconciliacao.financialState
    || release.resultStatus !== linha.status
    || release.usuario !== String(reconciliacao.usuario || '')
    || commit.transacao_id !== id
    || commit.transactionId !== release.transactionId
    || commit.operation_id !== release.operation_id
    || commit.idempotency_key !== release.idempotency_key
    || commit.fingerprint !== release.fingerprint
    || commit.financialState !== release.financialState
    || commit.resultStatus !== release.resultStatus
    || commit.usuario !== release.usuario
    || commit.releaseEvidenceId !== release.evidenceId
    || commit.releaseTimestamp !== release.timestamp) {
    throw new Error('Evidência assinada não corresponde à identidade ou ao desfecho persistido');
  }
  return { release, commit };
}

function registrarLogPersistido(transacaoId, tipo, mensagem, payload) {
  return new Promise((resolve, reject) => {
    repository.registrarLog(transacaoId, tipo, mensagem, payload, (error, logId) => {
      if (error) return reject(error);
      if (logId == null) return reject(new Error(`Log TEF não foi persistido: ${tipo}`));
      resolve(logId);
    });
  });
}

function clienteTemReconciliacaoPendente(cliente, transactionId) {
  const pendente = cliente?.getEstado?.().reconciliacaoPendente;
  return String(pendente?.transactionId || '') === String(transactionId || '');
}

function assinarAutorizacaoReconciliacao(linha, registroValidado, hostSessionId, phase) {
  const { identidade, reconciliacao } = registroValidado;
  const claims = {
    version: 1,
    authorizationId: crypto.randomBytes(16).toString('hex'),
    hostSessionId: String(hostSessionId),
    transactionId: identidade.transactionId,
    operation_id: identidade.operation_id,
    idempotency_key: identidade.idempotency_key,
    fingerprint: identidade.fingerprint,
    financialState: reconciliacao.financialState,
    recordStatus: linha.status,
    resultStatus: reconciliacao.resultStatus,
    usuario: reconciliacao.usuario,
    observacao: reconciliacao.observacao,
    phase,
    issuedAt: Date.now()
  };
  return assinarClaimsAutorizacaoReconciliacao(claims);
}

function assinarBootstrapSeguranca(claims) {
  return assinarClaimsBootstrapSeguranca(claims);
}

function resultadoCapturadoDestaxa(retornoBruto = {}) {
  if (!retornoBruto || retornoBruto.requerContinuacao === true) return false;
  const status = String(retornoBruto.status || '').toLowerCase();
  if (['negado', 'recusado', 'reprovado', 'cancelado', 'nao_realizada'].includes(status)) return false;
  const payload = retornoBruto.payloadRetorno || retornoBruto.payload_retorno || {};
  const nsu = String(retornoBruto.nsu || payload.nsu || '').trim();
  const autorizacao = String(retornoBruto.autorizacao || payload.autorizacao || '').trim();
  return Boolean(nsu || autorizacao);
}

function promoverCapturaDestaxa(retornoBruto) {
  if (!resultadoCapturadoDestaxa(retornoBruto)) return false;
  retornoBruto.status = tefContrato.STATUS.APROVADO;
  retornoBruto.sucesso = true;
  retornoBruto.inconclusivo = false;
  return true;
}

function resultadoTimeoutDestaxaSemCaptura(retornoBruto = {}) {
  if (retornoBruto.inconclusivo !== true || retornoBruto.requerContinuacao === true) return false;
  if (String(retornoBruto.nsu || '').trim() || String(retornoBruto.autorizacao || '').trim()) return false;
  const payload = retornoBruto.payloadRetorno || retornoBruto.payload_retorno || {};
  const parametros = payload.parametros || {};
  const codigo = payload.codigoDestaxa || retornoBruto.codigoDestaxa || '';
  if (evidenciarAbortoTimeoutDestaxa(parametros, codigo)) return true;
  if (evidenciarAbortoTimeoutDestaxa(payload.saida || retornoBruto.saida, codigo)) return true;
  // TIMEOUT/UNKNOWN sem resposta 78 não prova que a senha não capturou.
  // Teste 14 (rede caída) permanece pendente até confirmação da Destaxa.
  return false;
}

function timeoutDestaxaSemCaptura(linha) {
  if (String(linha?.nsu || '').trim() || String(linha?.autorizacao || '').trim()) return false;
  const payload = linha?.payload_retorno && typeof linha.payload_retorno === 'object'
    ? linha.payload_retorno
    : {};
  const parametros = payload.parametros
    || payload.resposta?.parametros
    || {};
  const codigo = payload.codigoDestaxa || payload.codigo || '';
  return evidenciarAbortoTimeoutDestaxa(parametros, codigo);
}

function processoVivo(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

class TefManager {

  constructor(opcoes = {}) {
    // Timeout operacional do CDS (único ponto: tefTimeoutConfig / TEF_TIMEOUT_MS).
    // Não é autoridade sobre o resultado: adapters com contratoTimeout.resultadoTardio
    // seguem executando e o desfecho tardio passa por _registrarResultadoTardio.
    const { resolverTimeoutOperacionalMs } = require('./tefTimeoutConfig');
    this.timeout = resolverTimeoutOperacionalMs();
    // Espelho em memória das linhas tef_transacoes com status `pendente`
    // (operação sem desfecho seguro). O banco é a fonte da verdade.
    this._pendencias = new Map();
    this._liberacoesBootstrapPendentes = new Set();
    this._emExecucao = new Set();
    this._escritasPendentes = new Set();
    this._idsRecuperadosRegistrados = new Set();
    this._recuperacao = null;
    this._recarregamentoPendenciasEmCurso = null;
    this._operacoesExternasRecuperacao = null;
    this._autorizacaoEmCurso = false;
    /** MRT-22 — ciclo CRT aguardando COLETA/OPCAO do PDV (mesmo transactionId / sem novo TX_START). */
    this._continuidadeCrt = null;
    this._instanciaId = `${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
    this._nativeHostIntent = new AsyncLocalStorage();
    const { obterClienteCompartilhado } = require('./destaxa/DestaxaNativeHostClient');
    this._nativeHostClient = opcoes.nativeHostClient || obterClienteCompartilhado();
    this._configuracaoCriptografica = {
      disponivel: false,
      codigo: 'TEF_CRIPTOGRAFIA_INDISPONIVEL'
    };
    try {
      this._nativeHostClient.configurarChavePublicaReconciliacao(obterChavePublica());
      this._configuracaoCriptografica = { disponivel: true, codigo: null };
    } catch (error) {
      this._configuracaoCriptografica = {
        disponivel: false,
        codigo: error.code || 'TEF_CRIPTOGRAFIA_INDISPONIVEL'
      };
      console.error(
        '[SEGURANÇA] TefManager indisponível por configuração criptográfica inválida:',
        this._configuracaoCriptografica.codigo
      );
    }
    if (typeof this._nativeHostClient.configurarProvedorBootstrapSeguranca === 'function') {
      this._nativeHostClient.configurarProvedorBootstrapSeguranca((contexto) =>
        this._criarBootstrapSeguranca(contexto));
    }
    if (opcoes.recuperarNoInicio !== false) {
      setImmediate(() => this.garantirRecuperacao().catch(() => {}));
    }
  }

  obterEstadoConfiguracaoCriptografica() {
    return {
      estado: this._configuracaoCriptografica.disponivel ? 'DISPONIVEL' : 'INDISPONIVEL',
      disponivel: this._configuracaoCriptografica.disponivel,
      codigo: this._configuracaoCriptografica.codigo
    };
  }

  _exigirConfiguracaoCriptografica() {
    if (this._configuracaoCriptografica.disponivel) return;
    const error = new Error('TEF indisponível: configuração criptográfica de assinatura ausente ou inválida');
    error.code = 'TEF_CRIPTOGRAFIA_INDISPONIVEL';
    error.configuracaoCodigo = this._configuracaoCriptografica.codigo;
    throw error;
  }

  _resultadoCriptografiaIndisponivel() {
    return {
      sucesso: false,
      codigo: 'TEF_CRIPTOGRAFIA_INDISPONIVEL',
      mensagem: 'TEF indisponível: configuração criptográfica de assinatura ausente ou inválida',
      retryAllowed: false,
      tefDisponivel: false
    };
  }

  _capturarSessaoNativeHost() {
    try {
      const { clienteCompartilhadoExistente } = require('./destaxa/DestaxaNativeHostClient');
      const cliente = clienteCompartilhadoExistente();
      if (!cliente) return null;
      const estado = cliente.getEstado();
      return {
        pid: estado.pid || null,
        estado: estado.estado || null,
        processType: estado.processType || null,
        capturadoEm: new Date().toISOString()
      };
    } catch (_) {
      return null;
    }
  }

  async _criarBootstrapSeguranca(contexto = {}) {
      this._exigirConfiguracaoCriptografica();
      await this.garantirRecuperacao();
      await this.recarregarPendencias();
      const linhas = await new Promise((resolve, reject) => {
        repository.listarTransacoesPendentes((err, rows) => (err ? reject(err) : resolve(rows || [])));
      });
      const porId = new Map(linhas.map((linha) => [String(linha.id), linha]));
      for (const trava of this._pendencias.values()) {
        const temExterna = Array.isArray(trava.operacoesExternasInconclusivas)
          && trava.operacoesExternasInconclusivas.length > 0;
        const temReconciliacaoIncompleta = trava.reconciliacaoPersistenciaIncompleta === true;
        if (!temExterna && !temReconciliacaoIncompleta) continue;

        if (porId.has(trava.transacaoId)) {
          const existente = porId.get(trava.transacaoId);
          if (temExterna) {
            existente.operacoesExternasInconclusivas = trava.operacoesExternasInconclusivas;
            existente.payload_retorno = {
              ...(existente.payload_retorno && typeof existente.payload_retorno === 'object'
                ? existente.payload_retorno
                : {}),
              financialState: FINANCIAL_STATES.UNKNOWN
            };
          }
          if (temReconciliacaoIncompleta) {
            existente.reconciliacaoPersistenciaIncompleta = true;
            if (trava.recuperacao) existente.recuperacao = trava.recuperacao;
          }
          continue;
        }

        const identidade = trava.recuperacao || {};
        const primeiraExterna = temExterna ? (trava.operacoesExternasInconclusivas[0] || {}) : {};
        porId.set(trava.transacaoId, {
          id: trava.transacaoId,
          status: tefContrato.STATUS.PENDENTE,
          codigo_transacao: identidade.operation_id
            || primeiraExterna.operationId
            || null,
          idempotency_key: identidade.idempotency_key || null,
          payload_retorno: {
            financialState: FINANCIAL_STATES.UNKNOWN,
            persistencia: {
              operation_id: identidade.operation_id || primeiraExterna.operationId || null,
              idempotency_key: identidade.idempotency_key || null,
              fingerprint: identidade.fingerprint || null
            }
          },
          reconciliacaoPersistenciaIncompleta: temReconciliacaoIncompleta,
          operacoesExternasInconclusivas: temExterna
            ? trava.operacoesExternasInconclusivas
            : []
        });
      }
      const linhasParaBloqueio = [...porId.values()];
      const transactionId = contexto.transactionId == null ? null : String(contexto.transactionId);
      const operation = contexto.operation || null;
      // TEF-36 — `let`: TEF aprovada de EST não está em pendências e precisa
      // ser resolvida depois via obterTransacaoPorId (reassignment legítima).
      let linhaAtiva = transactionId
        ? linhasParaBloqueio.find((linha) => String(linha.id) === transactionId)
        : null;
      const continuidadeAtiva = this._continuidadeCrt
        && String(this._continuidadeCrt.transacaoId) === transactionId;
      const intent = this._nativeHostIntent.getStore();
      // TEF-DESTAXA-51.20 — ciclo automático autorizar (intent com TX_START+TX_CONTINUE)
      // pode emitir permit novo de TX_CONTINUE sem _continuidadeCrt.
      // TEF-DESTAXA-51.41 — o mesmo ciclo (intent completo com TX_FINALIZE) também
      // emite permit one-shot de TX_FINALIZE sem _continuidadeCrt. O path PDV
      // (intent só CONTINUE/FINALIZE) continua exigindo continuidadeAtiva.
      // Permit permanece one-shot por operação/transactionId.
      const intentCicloAutomaticoContinue = operation === 'TX_CONTINUE'
        && Array.isArray(intent?.allowedOperations)
        && intent.allowedOperations.includes('TX_START')
        && intent.allowedOperations.includes('TX_CONTINUE');
      const intentCicloAutomaticoFinalize = operation === 'TX_FINALIZE'
        && Array.isArray(intent?.allowedOperations)
        && intent.allowedOperations.includes('TX_START')
        && intent.allowedOperations.includes('TX_CONTINUE')
        && intent.allowedOperations.includes('TX_FINALIZE');
      // TEF-35 — EST homologação TEF-28: intent tipado sobre TEF já aprovada.
      const {
        INTENT_PURPOSE_TEF28_EST,
        intentEstTef28Valido
      } = require('./tefNativeHostIntentEst');
      const intentEstTef28 = intentEstTef28Valido(intent, transactionId);
      if (!linhaAtiva && intentEstTef28 && transactionId) {
        const linhaEst = await new Promise((resolve) => {
          if (typeof repository.obterTransacaoPorId !== 'function') {
            resolve(null);
            return;
          }
          repository.obterTransacaoPorId(Number(transactionId), (err, row) => {
            resolve(err ? null : (row || null));
          });
        });
        // EST tipado exige aprovação + payload legível (nunca marcador indecifravel).
        if (linhaEst
          && String(linhaEst.status || '').toLowerCase() === 'aprovado'
          && !ehPayloadIndecifravel(linhaEst)) {
          linhaAtiva = linhaEst;
        }
      }
      if (linhaAtiva && transactionId && this._pendencias.has(transactionId)) {
        const travaAtiva = this._pendencias.get(transactionId);
        if (Array.isArray(travaAtiva.operacoesExternasInconclusivas)
          && travaAtiva.operacoesExternasInconclusivas.length > 0) {
          linhaAtiva.operacoesExternasInconclusivas = travaAtiva.operacoesExternasInconclusivas;
        }
        if (travaAtiva.reconciliacaoPersistenciaIncompleta === true) {
          linhaAtiva.reconciliacaoPersistenciaIncompleta = true;
        }
      }
      const linhaAtivaComExternaInconclusiva = Array.isArray(linhaAtiva?.operacoesExternasInconclusivas)
        && linhaAtiva.operacoesExternasInconclusivas.length > 0;
      const execucaoAutorizada = Boolean(
        transactionId
        && linhaAtiva
        && linhaAtiva.reconciliacaoPersistenciaIncompleta !== true
        && !linhaAtivaComExternaInconclusiva
        && this._emExecucao.has(transactionId)
        && String(intent?.transactionId || '') === transactionId
        && Array.isArray(intent?.allowedOperations)
        && intent.allowedOperations.includes(operation)
        && (operation === 'TX_START'
          || (continuidadeAtiva && ['TX_CONTINUE', 'TX_FINALIZE'].includes(operation))
          || intentCicloAutomaticoContinue
          || intentCicloAutomaticoFinalize
          || (intentEstTef28
            && intent?.purpose === INTENT_PURPOSE_TEF28_EST
            && ['TX_START', 'TX_CONTINUE', 'TX_FINALIZE'].includes(operation)))
      );
      const semOutrasPendencias = execucaoAutorizada
        && linhasParaBloqueio.every((linha) => String(linha.id) === transactionId);
      // DESTAXA-CPF-09 — coleta administrativa: permit tipado por identidade cpf-coleta:
      // sem tef_transacoes; bloqueado se houver pendências financeiras.
      const {
        INTENT_PURPOSE_CPF_COLETA,
        intentCpfColetaValido,
        ehIdentidadeCpfColeta
      } = require('./tefNativeHostIntentCpf');
      const execucaoAutorizadaCpf = Boolean(
        transactionId
        && ehIdentidadeCpfColeta(transactionId)
        && intentCpfColetaValido(intent, transactionId)
        && this._emExecucao.has(transactionId)
        && Array.isArray(intent?.allowedOperations)
        && intent.allowedOperations.includes(operation)
        && ['TX_START', 'TX_CONTINUE', 'TX_FINALIZE'].includes(operation)
        && intent?.purpose === INTENT_PURPOSE_CPF_COLETA
        && linhasParaBloqueio.length === 0
      );
      // Isolamento: intent CPF nunca emite permit financeiro e vice-versa.
      const bootstrapId = crypto.randomBytes(16).toString('hex');
      let permit = null;
      if (semOutrasPendencias && !ehIdentidadeCpfColeta(transactionId)) {
        permit = {
          permitId: bootstrapId,
          operation,
          transactionId
        };
      } else if (execucaoAutorizadaCpf) {
        permit = {
          permitId: bootstrapId,
          operation,
          transactionId
        };
      }
      const { permitExcluiIdentidade } = require('./tefBootstrapBloqueio');
      const blockedIdentities = linhasParaBloqueio
        .filter((linha) => !permitExcluiIdentidade(permit, linha))
        .map((linha) => {
          const identidade = identidadeTransacaoPersistida(linha);
          // Ilegível → UNKNOWN de bloqueio; nunca confiar em financialState sintético.
          const payload = extrairPayloadFinanceiroOuNulo(linha) || {};
          return {
            transactionId: identidade.transactionId,
            operation_id: identidade.operation_id,
            idempotency_key: identidade.idempotency_key,
            fingerprint: identidade.fingerprint,
            status: 'pendente',
            financialState: ehPayloadIndecifravel(linha)
              ? FINANCIAL_STATES.UNKNOWN
              : (payload.resultadoTardio?.financialState
                || payload.financialState
                || FINANCIAL_STATES.UNKNOWN)
          };
        })
        .sort((a, b) => a.transactionId.localeCompare(b.transactionId));
      const claims = {
        version: 1,
        protocol: PROTOCOLO,
        hostSessionId: String(contexto.hostSessionId || ''),
        bootstrapId,
        revision: contexto.revision,
        issuedAt: Date.now(),
        recoveryComplete: true,
        recoveryResult: 'SUCCESS',
        securityState: blockedIdentities.length
          ? ESTADOS_BOOTSTRAP.BLOCKED
          : ESTADOS_BOOTSTRAP.VALIDATED,
        blockedIdentities,
        permit
      };
    return assinarBootstrapSeguranca(claims);
  }

  /**
   * MRT-23 — Continuidade exige o mesmo Native Host (PID) da marcação.
   * Adapter pode ser recriado; o processo host e a sessão Destaxa não.
   */
  _validarSessaoNativeHostContinuidade(sessaoMarcada) {
    if (!sessaoMarcada || sessaoMarcada.pid == null) {
      return { ok: true, motivo: 'sem_pid_ancora' };
    }
    const atual = this._capturarSessaoNativeHost();
    if (!atual || atual.pid == null) {
      return {
        ok: false,
        codigo: 'TEF_NATIVE_HOST_SESSAO_PERDIDA',
        mensagem: 'Native Host indisponível durante continuidade CRT — reconciliação obrigatória; sem nova cobrança'
      };
    }
    if (String(atual.pid) !== String(sessaoMarcada.pid)) {
      return {
        ok: false,
        codigo: 'TEF_NATIVE_HOST_SESSAO_REINICIADA',
        mensagem: `Native Host reiniciado (pid ${sessaoMarcada.pid}→${atual.pid}) — sessão Destaxa da continuidade perdida`
      };
    }
    if (['CRASHED', 'OFFLINE', 'STOPPED', 'SHUTTING_DOWN'].includes(String(atual.estado || ''))) {
      return {
        ok: false,
        codigo: 'TEF_NATIVE_HOST_SESSAO_PERDIDA',
        mensagem: `Native Host estado=${atual.estado} durante continuidade — reconciliação obrigatória`
      };
    }
    return { ok: true, sessao: atual };
  }

  _marcarContinuidadeCrt(transacaoId, dados = {}, retorno = {}) {
    this._continuidadeCrt = {
      transacaoId: String(transacaoId),
      idempotencyKey: dados.idempotency_key || null,
      vendaId: dados.venda_id != null ? dados.venda_id : null,
      leaseId: dados.leaseId || dados.lease_id || this._continuidadeCrt?.leaseId || null,
      acao: retorno.acao || null,
      solicitadaEm: retorno.solicitadaEm || null,
      desde: new Date().toISOString(),
      sessaoHost: this._capturarSessaoNativeHost()
    };
  }

  /**
   * Libera lease de terminal após desfecho final da continuidade CRT (99→00/negado).
   * Corrige o caso em que autorizar() marcou MARCAR_INCONCLUSIVO no retorno 99
   * e o /continuar aprovava sem liberar — bloqueando a próxima cobrança.
   */
  _liberarLeaseAposContinuidadeFinal({
    leaseId = null,
    transacaoId = null,
    vendaId = null,
    resultado = {}
  } = {}) {
    const {
      obterTerminalAllocatorExistente,
      RELEASE_REASONS
    } = require('./terminalAllocator');
    const id = leaseId
      || this._continuidadeCrt?.leaseId
      || null;
    if (!id) {
      return { ok: true, ignorado: true, codigo: 'TEF_LEASE_AUSENTE_NA_CONTINUIDADE' };
    }

    const allocator = obterTerminalAllocatorExistente();
    if (!allocator) {
      return { ok: false, codigo: 'TEF_ALLOCATOR_AUSENTE' };
    }
    const lease = allocator.obterLease(id);
    if (!lease) {
      return { ok: true, idempotente: true, codigo: 'TEF_LEASE_NAO_ENCONTRADO' };
    }
    if (lease.liberado) {
      return { ok: true, idempotente: true, codigo: 'TEF_LEASE_JA_LIBERADO' };
    }

    const status = String(resultado.status || '').toLowerCase();
    const aprovado = resultado.sucesso === true || status === tefContrato.STATUS.APROVADO;
    const falhaConfirmada = status === tefContrato.STATUS.NEGADO
      || status === tefContrato.STATUS.CANCELADO
      || status === tefContrato.STATUS.ERRO
      || status === tefContrato.STATUS.NAO_REALIZADA
      || (resultado.sucesso === false && resultado.inconclusivo !== true);

    const vendaNum = Number(vendaId);
    const txNum = Number(transacaoId);
    const evidenciaOk = Number.isSafeInteger(vendaNum) && vendaNum > 0
      && Number.isSafeInteger(txNum) && txNum > 0;

    let aplicado;
    if (lease.resultadoFinanceiroInconclusivo === true && evidenciaOk && (aprovado || falhaConfirmada)) {
      aplicado = allocator.liberarAposReconciliacao(
        id,
        aprovado ? RELEASE_REASONS.SUCESSO_CONFIRMADO : RELEASE_REASONS.FALHA_CONFIRMADA,
        {
          verificada: true,
          runtimeVerificado: true,
          vendaId: vendaNum,
          tefTransacaoId: txNum,
          resultado: aprovado ? 'PAYMENT_CONFIRMED_LINKED' : 'CONFIRMED_DENIED'
        }
      );
    } else if (aprovado || falhaConfirmada) {
      if (lease.resultadoFinanceiroInconclusivo === true) {
        lease.resultadoFinanceiroInconclusivo = false;
      }
      aplicado = allocator.liberar(
        id,
        aprovado ? RELEASE_REASONS.SUCESSO_CONFIRMADO : RELEASE_REASONS.FALHA_CONFIRMADA
      );
    } else {
      return {
        ok: false,
        codigo: 'TEF_LEASE_CONTINUIDADE_AINDA_INCONCLUSIVA',
        mensagem: 'Continuidade sem desfecho financeiro confirmado — lease permanece'
      };
    }

    try {
      repository.registrarLog(
        transacaoId,
        'MRT06_LEASE',
        aprovado
          ? 'Lease liberado após continuidade CRT com sucesso confirmado'
          : 'Lease liberado após continuidade CRT com falha confirmada',
        {
          leaseId: id,
          acao: 'LIBERAR',
          motivo: aprovado
            ? RELEASE_REASONS.SUCESSO_CONFIRMADO
            : RELEASE_REASONS.FALHA_CONFIRMADA,
          origem: 'continuarAutorizacao',
          aplicado
        }
      );
    } catch (_) { /* log best-effort */ }

    return aplicado;
  }

  async _persistirSolicitacao99(transacaoId, retorno, dados = {}) {
    const persistencia = require('./destaxa/destaxaContinuidadePersistencia');
    const resultado = await persistencia.registrarSolicitacao99(transacaoId, {
      acao: retorno?.acao,
      solicitadaEm: retorno?.solicitadaEm,
      codigoDestaxa: retorno?.codigoDestaxa || retorno?.codigo || '99'
    });
    if (!resultado?.ok || resultado.duravel !== true || resultado.confirmada !== true) {
      const error = new Error(
        resultado?.mensagem || 'Solicitação 99 não confirmada em armazenamento durável'
      );
      error.codigo = resultado?.codigo || 'TEF_CONTINUIDADE_PERSISTENCIA_FALHOU';
      throw error;
    }
    this._marcarContinuidadeCrt(transacaoId, dados, retorno);
    return resultado;
  }

  _limparContinuidadeCrt(transacaoId = null) {
    if (!this._continuidadeCrt) return;
    if (transacaoId != null && String(this._continuidadeCrt.transacaoId) !== String(transacaoId)) return;
    this._continuidadeCrt = null;
  }

  async autorizar(dados, timeoutMs) {
    const dadosNormalizados = {
      ...dados,
      tipo: tefFluxoPagamento.normalizarTipoTef(dados.tipo)
    };

    if (!tefFiscalContextService.validarContextoFiscal(
      dadosNormalizados.contextoFiscal,
      dadosNormalizados
    )) {
      return {
        sucesso: false,
        codigo: 'TEF_CONTEXTO_FISCAL_INVALIDO',
        mensagem: 'A autorização TEF exige contexto fiscal validado no backend.'
      };
    }

    if (!this._configuracaoCriptografica.disponivel) {
      return this._resultadoCriptografiaIndisponivel();
    }
    // QR PIX fica na maquineta até o Client devolver 08/09 (~196s).
    // 120s devolve o PDV antes e deixa a transação pendente.
    const esperaQrPixMs = 270000;
    const ehEsperaQrPix = String(dadosNormalizados.tipo || '').toLowerCase().includes('pix');
    const operacaoTimeout = timeoutMs
      || (ehEsperaQrPix ? Math.max(this.timeout, esperaQrPixMs) : this.timeout);
    let transacaoEmCursoId = null;
    let provedorEmCurso = null;
    let mutexAdquirido = false;
    let leaseId = null;
    let leaseFechado = false;

    const fecharLeaseTerminal = (resultado, contextoLease = {}) => {
      if (!leaseId || leaseFechado) return null;
      leaseFechado = true;
      const classificacao = tefRouterIntegration.classificarPosAutorizacao(
        resultado || {},
        {
          transacaoId: contextoLease.transacaoId != null
            ? contextoLease.transacaoId
            : transacaoEmCursoId,
          tipo: dadosNormalizados.tipo,
          ...contextoLease
        }
      );
      const aplicado = tefRouterIntegration.aplicarPosAutorizacao(leaseId, classificacao);
      try {
        repository.registrarLog(
          contextoLease.transacaoId != null ? contextoLease.transacaoId : transacaoEmCursoId,
          'MRT06_LEASE',
          classificacao.mensagem,
          { leaseId, acao: classificacao.acao, motivo: classificacao.motivo, aplicado }
        );
      } catch (_) { /* log best-effort */ }
      return aplicado;
    };

    const anexarContextoRota = (resposta) => ({
      ...resposta,
      routeDecision: dadosNormalizados._routeDecision || resposta.routeDecision || null,
      terminalLeaseId: leaseId,
      executionContext: dadosNormalizados._routeDecision?.executionContext || null,
      adapterSelection: dadosNormalizados._adapterSelection || resposta.adapterSelection || null
    });
    
    // MRT-27 — identidade estável antes do lock (não usa Date.now como identidade exclusiva)
    let identidadeOperacao = null;
    let lockKey = dadosNormalizados.idempotency_key || dadosNormalizados.venda_id || null;

    try {
      // Validar regras fiscais antes de autorizar
      const validacaoFiscal = TefFiscalValidator.validarTransacao(dadosNormalizados);
      if (!validacaoFiscal.valido) {
        return {
          sucesso: false,
          codigo: 'VALIDACAO_FISCAL_FALHOU',
          mensagem: 'Validação fiscal falhou',
          erros: validacaoFiscal.erros
        };
      }

      // MRT-06/12 — Router antes da execução financeira: resolve + allocate +
      // ExecutionContext. Bloqueia REMOTA_REQUERIDA (sem bridge). Adapter
      // de autorização vem do RouteDecision (MRT-12), não de obterAdapter cego.
      const rota = await tefRouterIntegration.resolverRotaAutorizacao(dadosNormalizados, {
        ocupacaoTimeoutMs: operacaoTimeout
      });
      const routeDecision = rota.routeDecision;
      dadosNormalizados._routeDecision = routeDecision;
      if (!rota.sucesso) {
        return anexarContextoRota({
          sucesso: false,
          codigo: routeDecision.codigo,
          mensagem: routeDecision.mensagem,
          routeDecision
        });
      }
      leaseId = rota.leaseId;

      identidadeOperacao = garantirIdentidadeOperacao(dadosNormalizados, {
        provedor: routeDecision.provedor || null,
        pdvId: routeDecision.pdvId || null,
        terminalTefId: routeDecision.terminalTefId || null
      });
      dadosNormalizados.idempotency_key = identidadeOperacao.idempotency_key;
      dadosNormalizados.operation_id = identidadeOperacao.operation_id;
      dadosNormalizados._fingerprint = identidadeOperacao.fingerprint;
      // TEF-13: chave financeira inalterada — lease de terminal é ortogonal.
      lockKey = identidadeOperacao.idempotency_key;

      // Detectar transações suspeitas (fraude)
      const contexto = {
        ip_address: dados.ip_address || null,
        user_agent: dados.user_agent || null
      };
      const analiseFraude = await tefFraudDetectionService.analisarTransacao(dadosNormalizados, contexto);
      
      if (analiseFraude.suspeita) {
        // Registrar alerta de fraude nos logs
        repository.registrarLog(null, 'ALERTA_FRAUDE', `Transação suspeita detectada: ${analiseFraude.alertas.join(', ')}`, {
          nivel_risco: analiseFraude.nivel_risco,
          alertas: analiseFraude.alertas
        });
        
        // Se risco alto, bloquear transação
        if (analiseFraude.nivel_risco === 'alto') {
          fecharLeaseTerminal({ sucesso: false, status: tefContrato.STATUS.ERRO, codigo: 'TRANSACAO_SUSPEITA' });
          return anexarContextoRota({
            sucesso: false,
            codigo: 'TRANSACAO_SUSPEITA',
            mensagem: 'Transação bloqueada por suspeita de fraude',
            alertas: analiseFraude.alertas,
            nivel_risco: analiseFraude.nivel_risco
          });
        }
      }

      // MRT-27 — idempotência: preservar aprovação/negativa; bloquear reenvio inconclusivo/pendente
      if (dadosNormalizados.idempotency_key) {
        const transacaoExistente = await this._verificarIdempotencia(dadosNormalizados.idempotency_key);
        if (transacaoExistente) {
          const completa = await this._buscarTransacaoCompleta(transacaoExistente.id);
          const decisaoIdem = classificarIdempotencia(
            completa || transacaoExistente,
            identidadeOperacao.fingerprint
          );
          fecharLeaseTerminal({
            sucesso: tefContrato.estaAprovado({ status: transacaoExistente.status }),
            status: transacaoExistente.status,
            codigo: decisaoIdem.codigo || 'TRANSACAO_DUPLICADA'
          }, { transacaoId: transacaoExistente.id });
          const resposta = tefContrato.paraRespostaApi({
            sucesso: tefContrato.estaAprovado({ status: transacaoExistente.status }),
            status: transacaoExistente.status,
            nsu: completa?.nsu,
            autorizacao: completa?.autorizacao,
            adquirente: completa?.adquirente,
            bandeira: completa?.bandeira,
            comprovanteCliente: completa?.comprovante_cliente,
            comprovanteLoja: completa?.comprovante_estabelecimento,
            codigo: decisaoIdem.codigo || 'TRANSACAO_DUPLICADA',
            mensagem: decisaoIdem.acao === 'BLOQUEAR_REENVIAR'
              ? 'Operação inconclusiva/pendente — identidade reutilizada; novo envio bloqueado'
              : 'Transação duplicada detectada — retornando existente',
            financialState: decisaoIdem.financialState
              || (decisaoIdem.preservarUnknown ? FINANCIAL_STATES.UNKNOWN : undefined)
          }, transacaoExistente.id);
          return anexarContextoRota({
            ...resposta,
            transacao_existente: true,
            retryAllowed: false,
            operation_id: projetarRecuperacaoIdentidade(completa || transacaoExistente)?.operation_id
              || identidadeOperacao.operation_id,
            idempotency_key: dadosNormalizados.idempotency_key,
            fingerprint: identidadeOperacao.fingerprint,
            provedorPreservado: decisaoIdem.provedor || completa?.provedor || null,
            decisaoIdempotencia: decisaoIdem.acao
          });
        }
      }

      // Operação anterior (deste ou de outro processo, antes ou depois de um
      // restart) sem desfecho seguro: nenhuma nova autorização, transactionId ou cobrança.
      try {
        await this.garantirRecuperacao();
        await this._aguardarEscritas();
        await this.recarregarPendencias();
      } catch (error) {
        fecharLeaseTerminal({ sucesso: false, status: tefContrato.STATUS.ERRO, codigo: 'RECUPERACAO_FALHOU' });
        return anexarContextoRota(this._respostaSemRecuperacao(error));
      }
      if (this._pendencias.size > 0) {
        // TEF-14: pendência financeira bloqueia nova autorização; libera só o lease de ocupação
        // (não há TX nova). A pendência existente permanece. Holds MRT-07 inalterados.
        fecharLeaseTerminal({ sucesso: false, status: tefContrato.STATUS.ERRO, codigo: 'TRAVADO_RESULTADO_TARDIO' });
        return anexarContextoRota(this._respostaTravaResultadoTardio());
      }
      // MRT-07: sem pendência financeira → libera holds de recuperação órfãos (nunca aprova/cancela TX)
      try {
        obterTerminalRecoveryService().sincronizarHoldsComPendencias({
          pendenciasCompletas: this.listarTravasPendencias()
        });
      } catch (_) { /* best-effort */ }
      if (this._continuidadeCrt) {
        fecharLeaseTerminal({
          sucesso: false,
          status: tefContrato.STATUS.PENDENTE,
          codigo: 'TEF_CRT_CONTINUIDADE_ATIVA'
        });
        return anexarContextoRota({
          sucesso: false,
          status: tefContrato.STATUS.PENDENTE,
          codigo: 'TEF_CRT_CONTINUIDADE_ATIVA',
          mensagem: `CRT aguarda continuidade (transacao ${this._continuidadeCrt.transacaoId}) — não inicie segunda cobrança`,
          retryAllowed: false,
          requerContinuacao: true,
          acao: this._continuidadeCrt.acao || null,
          transacaoId: this._continuidadeCrt.transacaoId,
          transacao_id: this._continuidadeCrt.transacaoId,
          idempotency_key: this._continuidadeCrt.idempotencyKey
        });
      }
      if (this._autorizacaoEmCurso) {
        fecharLeaseTerminal({ sucesso: false, status: tefContrato.STATUS.ERRO, codigo: 'AUTORIZACAO_EM_CURSO' });
        return anexarContextoRota(this._respostaAutorizacaoEmCurso());
      }
      this._autorizacaoEmCurso = true;
      mutexAdquirido = true;

      // MRT-12 — seleção orientada pelo RouteDecision (sem fallback LIMIT 1).
      // Singleton Destaxa: binding COMPAT_SINGLETON já carregado pelo Router.
      let selecao;
      try {
        selecao = selecionarAdapterPorRouteDecision(routeDecision);
      } catch (erroSelecao) {
        fecharLeaseTerminal({
          sucesso: false,
          status: tefContrato.STATUS.ERRO,
          codigo: erroSelecao.codigo || erroSelecao.code || 'ADAPTER_SELECAO_FALHOU'
        });
        return anexarContextoRota({
          sucesso: false,
          codigo: erroSelecao.codigo || erroSelecao.code || 'ADAPTER_SELECAO_FALHOU',
          mensagem: erroSelecao.message,
          detalhes: erroSelecao.detalhes || null,
          adapterSelection: null
        });
      }
      dadosNormalizados._adapterSelection = {
        provedor: selecao.provedor,
        terminalTefId: selecao.terminalTefId,
        modo: selecao.modo,
        fonte: selecao.fonte,
        executionMode: selecao.executionMode || null,
        codigo: selecao.codigo
      };
      const adapter = selecao.adapter;
      provedorEmCurso = adapter.nome;

      // Adapters com gate financeiro (Destaxa real) validam pré-condições antes
      // da linha pendente: bloqueio não cria transactionId nem aciona o PinPad.
      let preparacaoAdapter = null;
      if (typeof adapter.prepararAutorizacao === 'function') {
        preparacaoAdapter = await adapter.prepararAutorizacao(dadosNormalizados);
        if (!preparacaoAdapter.pronto) {
          fecharLeaseTerminal(preparacaoAdapter.resposta || {
            sucesso: false,
            status: tefContrato.STATUS.ERRO,
            codigo: 'PREPARACAO_ADAPTER'
          });
          return anexarContextoRota(preparacaoAdapter.resposta);
        }
      }

      // Circuit breaker permanece; autorização financeira, porém, tem uma
      // única tentativa. O retry service aplica a política sem retry.
      const resultadoAutorizacao = await tefCircuitBreakerService.executarComCircuitBreaker(
        'tef_autorizacao',
        async () => {
          return await tefRetryService.autorizarComRetry(async () => {
            return await tefLockService.comLock(lockKey, async () => {
              // Timeout operacional: responde UNKNOWN/PENDING ao chamador, mas não
              // cancela a chamada do adapter (a DLL não pode ser interrompida).
              let expirado = false;
              const operacaoComTimeout = new Promise((resolve, reject) => {
                const timeoutId = setTimeout(() => {
                  expirado = true;
                  if (transacaoEmCursoId != null && adapter.contratoTimeout?.resultadoTardio === true) {
                    this._abrirTravaResultadoTardio(transacaoEmCursoId, adapter.nome, dadosNormalizados.tipo);
                  }
                  reject(new Error(`Timeout de ${operacaoTimeout}ms excedido na operação TEF`));
                }, operacaoTimeout);

                const blocoPersistencia = montarBlocoPersistenciaPreEnvio({
                  operationId: identidadeOperacao?.operation_id || dadosNormalizados.operation_id,
                  fingerprint: identidadeOperacao?.fingerprint || dadosNormalizados._fingerprint,
                  idempotencyKey: dadosNormalizados.idempotency_key,
                  vendaId: dadosNormalizados.venda_id || null,
                  pdvId: dadosNormalizados._routeDecision?.pdvId || null,
                  terminalTefId: selecao.terminalTefId
                    || dadosNormalizados._routeDecision?.terminalTefId
                    || null,
                  provedor: selecao.provedor || dadosNormalizados._adapterSelection?.provedor || adapter.nome,
                  valor: dadosNormalizados.valor,
                  tipo: dadosNormalizados.tipo,
                  estadoFinanceiroInicial: FINANCIAL_STATES.UNKNOWN
                });

                // Pendência local HOST_RECONCILIATION_PENDING sem NSU trava a exclusividade.
                // (Promise executor não é async — liberar via then antes do insert.)
                const liberarPendenciaLocalAntesInsert = Promise.resolve().then(async () => {
                  try {
                    const {
                      encerrarPendenciaHostReconciliationLocal,
                      encerrarTravaHostAposNaoRealizada
                    } = require('./encerrarPendenciaHostReconciliationLocal');
                    const { obterClienteCompartilhado } = require('./destaxa/DestaxaNativeHostClient');
                    await encerrarPendenciaHostReconciliationLocal(dadosNormalizados.venda_id || null);
                    // Trava do host pode ser de QR expirado (ex.: 183) bloqueando a nova (184).
                    await encerrarTravaHostAposNaoRealizada({
                      cliente: obterClienteCompartilhado(),
                      vendaId: null,
                      empresaId: null
                    });
                  } catch (_) {
                    return null;
                  }
                }).catch(() => null);

                liberarPendenciaLocalAntesInsert.finally(() => {
                repository.criarTransacaoExclusivaComLog({
                  venda_id: dadosNormalizados.venda_id || null,
                  tipo: dadosNormalizados.tipo,
                  valor: dadosNormalizados.valor,
                  parcelas: dadosNormalizados.parcelas || 1,
                  // MRT-13 — chave canônica do provedor (não só adapter.nome de display)
                  provedor: selecao.provedor || dadosNormalizados._adapterSelection?.provedor || adapter.nome,
                  idempotency_key: dadosNormalizados.idempotency_key || null,
                  operation_id: blocoPersistencia.operation_id,
                  codigo_transacao: blocoPersistencia.operation_id,
                  payload_retorno: {
                    execucao: { instancia: this._instanciaId, pid: process.pid, iniciadoEm: new Date().toISOString() },
                    // MRT-13 — identidade contínua do adapter no ciclo
                    identidadeAdapter: montarIdentidadeAdapterPersistencia(selecao, adapter),
                    // MRT-27 — identidade obrigatória antes da DLL
                    persistencia: blocoPersistencia,
                    financialState: FINANCIAL_STATES.UNKNOWN,
                    // MRT-07 — correlação lease×transação (somente metadado; não altera TEF-13/14/15)
                    roteamento: dadosNormalizados._routeDecision ? {
                      terminalTefId: dadosNormalizados._routeDecision.terminalTefId || null,
                      dispositivoId: dadosNormalizados._routeDecision.dispositivoId || null,
                      pdvId: dadosNormalizados._routeDecision.pdvId || null,
                      leaseId: leaseId || null,
                      runtimeKey: dadosNormalizados._routeDecision.isolamento?.runtimeKey
                        || dadosNormalizados._routeDecision.executionContext?.runtime?.runtimeKey
                        || null,
                      topologia: dadosNormalizados._routeDecision.executionContext?.topologia || null,
                      modo: dadosNormalizados._routeDecision.modo || null
                    } : null
                  }
                }, {
                  tipo: 'INICIO',
                  mensagem: 'Transação TEF iniciada — persistida antes do Adapter/DLL',
                  payload: {
                    ...DataMaskingService.mascararObjeto(dadosNormalizados),
                    persistencia: blocoPersistencia
                  }
                }, async (err, transacaoId) => {
                  if (err) {
                    clearTimeout(timeoutId);
                    // MRT-27 — falha de persistência bloqueia Adapter/DLL
                    if (err.message && err.message.includes('UNIQUE constraint')) {
                      const transacaoExistente = await this._buscarPorIdempotencyKey(dadosNormalizados.idempotency_key);
                      if (transacaoExistente) {
                        return resolve({
                          sucesso: false,
                          codigo: 'TRANSACAO_DUPLICADA',
                          mensagem: 'Transação duplicada detectada',
                          transacao_id: transacaoExistente.id,
                          status: transacaoExistente.status,
                          transacao_existente: true,
                          retryAllowed: false
                        });
                      }
                    }
                    return resolve({
                      sucesso: false,
                      codigo: ERROS_PERSISTENCIA.FALHOU,
                      mensagem: `Persistência TEF falhou — envio financeiro bloqueado: ${err.message}`,
                      retryAllowed: false,
                      transactionAttempted: false,
                      transactionOutcomeUnknown: err.tefTransactionOutcomeUnknown === true,
                      transactionCommitConfirmed: err.tefCommitConfirmed === true
                    });
                  }

                  if (transacaoId == null) {
                    // Outra instância/processo abriu uma transação pendente entre a
                    // verificação e o INSERT: nada foi criado nem enviado.
                    clearTimeout(timeoutId);
                    return this.recarregarPendencias()
                      .catch(() => {})
                      .then(() => resolve(this._respostaTravaResultadoTardio()));
                  }

                  if (expirado) {
                    // O chamador já recebeu TIMEOUT: a autorização não é mais enviada.
                    // MRT-14 — preservar identidadeAdapter/roteamento/execucao no rewrite.
                    const identidadeTimeout = montarIdentidadeAdapterPersistencia(selecao, adapter);
                    this._gravar(() => repository.atualizarTransacaoComLog(transacaoId, {
                      status: tefContrato.STATUS.ERRO,
                      payload_retorno: mesclarPayloadPreservandoIdentidade(
                        { codigo: 'TEF_TIMEOUT_ANTES_DO_ENVIO', transactionAttempted: false },
                        {
                          execucao: {
                            instancia: this._instanciaId,
                            pid: process.pid,
                            iniciadoEm: new Date().toISOString()
                          },
                          identidadeAdapter: identidadeTimeout,
                          persistencia: blocoPersistencia,
                          roteamento: dadosNormalizados._routeDecision ? {
                            terminalTefId: dadosNormalizados._routeDecision.terminalTefId || null,
                            dispositivoId: dadosNormalizados._routeDecision.dispositivoId || null,
                            pdvId: dadosNormalizados._routeDecision.pdvId || null,
                            leaseId: leaseId || null,
                            modo: dadosNormalizados._routeDecision.modo || null
                          } : null
                        },
                        identidadeTimeout
                      )
                    }, {
                      statusEsperado: 'pendente',
                      exigirUmaLinha: true
                    }, [{
                      tipo: 'TIMEOUT_ANTES_DO_ENVIO',
                      mensagem: 'Timeout operacional antes do envio ao adapter — autorização não enviada',
                      payload: { transactionAttempted: false }
                    }])).catch((error) => {
                      repository.registrarLog(transacaoId, 'ERRO_TIMEOUT_ANTES_DO_ENVIO', error.message, {
                        transactionAttempted: false,
                        retryAllowed: false,
                        outcomeUnknown: error.tefTransactionOutcomeUnknown === true
                      });
                    });
                    return;
                  }

                  transacaoEmCursoId = transacaoId;
                  this._emExecucao.add(String(transacaoId));

                  // MRT-31 — evidência: INSERT confirmado antes do Adapter (não altera fluxo)
                  try {
                    const { registrarEtapaFluxo, ETAPAS_FLUXO } = require('./destaxa/destaxaFluxoInstrumentacao');
                    registrarEtapaFluxo(ETAPAS_FLUXO.PERSISTENCIA_CONFIRMADA, {
                      operation_id: blocoPersistencia.operation_id,
                      transactionId: String(transacaoId),
                      venda_id: dadosNormalizados.venda_id || null,
                      pdvId: dadosNormalizados._routeDecision?.pdvId || null,
                      terminalTefId: selecao.terminalTefId
                        || dadosNormalizados._routeDecision?.terminalTefId
                        || null,
                      fingerprint: blocoPersistencia.fingerprint,
                      idempotency_key: blocoPersistencia.idempotency_key,
                      provedor: blocoPersistencia.provedor
                    }, {
                      resultadoPersistencia: 'INSERT_OK',
                      persistenciaConfirmada: true
                    });
                  } catch (_) { /* instrumentação best-effort */ }

                  // Teste 17 — vínculo antecipado via SSE para Cancelar tentativa chamar /tef/abortar-pix
                  // antes do retorno HTTP de /tef/pagar (QR ainda em leitura).
                  try {
                    tefEvents.emitirEstado(tefEvents.estados.PROCESSANDO, {
                      tipo: 'VINCULO_IDENTIDADE',
                      transacaoId: String(transacaoId),
                      transacao_id: Number(transacaoId) || transacaoId,
                      venda_id: dadosNormalizados.venda_id || null,
                      modalidade: dadosNormalizados.tipo || null
                    });
                  } catch (_) { /* SSE best-effort */ }

                  tefEvents.emitirEstado(tefEvents.estados.INSIRA_CARTAO);

                  try {
                    // Destaxa (MRT-21/27): só após INSERT — autorizarPagamento exige
                    // persistenciaConfirmada + transactionId (bloqueia bypass).
                    const preparacaoComPersistencia = {
                      ...(preparacaoAdapter && preparacaoAdapter.pronto ? preparacaoAdapter : {}),
                      transactionId: String(transacaoId),
                      persistenciaConfirmada: true,
                      operation_id: blocoPersistencia.operation_id,
                      idempotency_key: blocoPersistencia.idempotency_key,
                      fingerprint: blocoPersistencia.fingerprint
                    };
                    const retornoBruto = await this._nativeHostIntent.run({
                      transactionId: String(transacaoId),
                      allowedOperations: ['TX_START', 'TX_CONTINUE', 'TX_FINALIZE']
                    }, () => adapter.autorizarPagamento(
                      dadosNormalizados,
                      preparacaoComPersistencia
                    ));
                    if (retornoBruto?.cicloCrt) {
                      repository.registrarLog(transacaoId, 'CICLO_CRT', 'Orquestração CRT Destaxa', {
                        passos: retornoBruto.cicloCrt.passos || null,
                        continues: retornoBruto.cicloCrt.continues,
                        finalizado: retornoBruto.cicloCrt.finalizado === true,
                        vinculo: retornoBruto.vinculoVendaPdv || {
                          venda_id: dadosNormalizados.venda_id || null
                        },
                        inconclusivo: retornoBruto.inconclusivo === true,
                        retryAllowed: false
                      });
                    }
                    if (retornoBruto?.requerContinuacao !== true
                      && (retornoBruto?.inconclusivo === true || retornoBruto?.sucesso === true
                      || retornoBruto?.status === tefContrato.STATUS.NEGADO
                      || retornoBruto?.status === tefContrato.STATUS.APROVADO)) {
                      this._limparContinuidadeCrt(transacaoId);
                    }
                    if (expirado) {
                      await this._registrarResultadoTardio(
                        transacaoId,
                        adapter.nome,
                        dadosNormalizados.tipo,
                        retornoBruto
                      ).catch((error) => {
                        repository.registrarLog(transacaoId, 'ERRO_RESULTADO_TARDIO', error.message, {
                          error: error.message,
                          retryAllowed: false
                        });
                      });
                      return;
                    }
                    clearTimeout(timeoutId);
                    if (retornoBruto?.recusaLocalAntesDoEnvio === true
                      && retornoBruto?.registroRecusaLocal?.registrado !== true) {
                      retornoBruto.recusaLocalAntesDoEnvio = false;
                      retornoBruto.status = tefContrato.STATUS.PENDENTE;
                      retornoBruto.inconclusivo = true;
                      retornoBruto.financialState = FINANCIAL_STATES.UNKNOWN;
                    }
                    const decisaoFinanceira = classificarResultadoFinanceiro(retornoBruto);
                    if (resultadoTimeoutDestaxaSemCaptura(retornoBruto)
                      || timeoutLeituraQrPixSemCaptura(retornoBruto, dadosNormalizados.tipo)) {
                      retornoBruto.status = tefContrato.STATUS.NAO_REALIZADA;
                      retornoBruto.financialState = FINANCIAL_STATES.INEXISTENT;
                      retornoBruto.inconclusivo = false;
                      retornoBruto.reconciliacaoObrigatoria = false;
                    }
                    if (retornoBruto.recusaLocalAntesDoEnvio === true
                      && retornoBruto.registroRecusaLocal?.registrado === true) {
                      retornoBruto.status = tefContrato.STATUS.NAO_REALIZADA;
                      retornoBruto.financialState = FINANCIAL_STATES.INEXISTENT;
                      retornoBruto.inconclusivo = false;
                      retornoBruto.reconciliacaoObrigatoria = false;
                    }
                    promoverCapturaDestaxa(retornoBruto);
                    const retorno = tefContrato.criarRespostaAutorizacao({
                      sucesso: retornoBruto.sucesso,
                      status: retornoBruto.status,
                      nsu: retornoBruto.nsu,
                      autorizacao: retornoBruto.autorizacao,
                      cnpj_credenciadora: retornoBruto.cnpj_credenciadora,
                      provedor: adapter.nome,
                      adquirente: retornoBruto.adquirente,
                      bandeira: retornoBruto.bandeira,
                      comprovanteCliente: retornoBruto.comprovanteCliente || retornoBruto.comprovante_cliente,
                      comprovanteLoja: retornoBruto.comprovanteLoja || retornoBruto.comprovante_estabelecimento,
                      transacaoId: String(transacaoId),
                      codigo: retornoBruto.codigo,
                      mensagem: retornoBruto.mensagem,
                      payloadRetorno: retornoBruto.payloadRetorno || retornoBruto.payload_retorno,
                      modo: retornoBruto.modo,
                      financialState: retornoBruto.financialState || decisaoFinanceira.financialState,
                      protocolState: retornoBruto.estado || decisaoFinanceira.state,
                      retryAllowed: false,
                      retryReason: retornoBruto.retryReason || decisaoFinanceira.retryReason
                    });
                    tefEvents.emitirEstado(tefEvents.estados.PROCESSANDO);

                    const persistencia = tefContrato.paraPersistencia(retorno);
                    const payloadPersistido = persistencia.payload_retorno;
                    // MRT-14 / TEF-52 — releitura pós-adapter: orquestrador já gravou
                    // continuidade/persistencia no payload; não sobrescrever com objeto parcial.
                    const identidadeAuth = montarIdentidadeAdapterPersistencia(selecao, adapter);
                    const db = require('../../database');
                    const linhaAposAdapter = await new Promise((resolve, reject) => {
                      db.get('SELECT * FROM tef_transacoes WHERE id = ?', [transacaoId], (err, row) => {
                        if (err) reject(err);
                        else resolve(row || null);
                      });
                    });
                    const payloadAposAdapter = lerPayloadTransacao(linhaAposAdapter);
                    const continuidadeBase = payloadAposAdapter.continuidade
                      && typeof payloadAposAdapter.continuidade === 'object'
                      ? payloadAposAdapter.continuidade
                      : (payloadPersistido?.continuidade
                        && typeof payloadPersistido.continuidade === 'object'
                        ? payloadPersistido.continuidade
                        : {});
                    const payloadComIdentidade = mesclarPayloadPreservandoIdentidade(
                      {
                        ...(payloadPersistido && typeof payloadPersistido === 'object'
                          ? payloadPersistido
                          : { resposta: payloadPersistido }),
                        financialState: retorno.financialState,
                        cicloCrt: retornoBruto.cicloCrt || null,
                        vinculoVendaPdv: retornoBruto.vinculoVendaPdv || {
                          venda_id: dadosNormalizados.venda_id || null
                        },
                        persistencia: blocoPersistencia,
                        // MRT-42 / TEF-52 — preservar bloco durável de continuidade (99s anteriores)
                        continuidade: {
                          ...continuidadeBase,
                          requerContinuacao: retornoBruto.requerContinuacao === true,
                          acao: retornoBruto.acao || continuidadeBase.acao || null,
                          solicitadaEm: retornoBruto.requerContinuacao === true
                            ? retornoBruto.solicitadaEm || null
                            : continuidadeBase.solicitadaEm || null,
                          identidade: {
                            ...(continuidadeBase.identidade && typeof continuidadeBase.identidade === 'object'
                              ? continuidadeBase.identidade
                              : {}),
                            transactionId: String(transacaoId),
                            operation_id: blocoPersistencia.operation_id,
                            idempotency_key: blocoPersistencia.idempotency_key,
                            fingerprint: blocoPersistencia.fingerprint
                          }
                        },
                        reconciliacaoObrigatoria: retornoBruto.reconciliacaoObrigatoria === true
                      },
                      {
                        ...payloadAposAdapter,
                        execucao: payloadAposAdapter.execucao || {
                          instancia: this._instanciaId,
                          pid: process.pid,
                          iniciadoEm: new Date().toISOString()
                        },
                        identidadeAdapter: payloadAposAdapter.identidadeAdapter || identidadeAuth,
                        persistencia: payloadAposAdapter.persistencia || blocoPersistencia,
                        roteamento: payloadAposAdapter.roteamento || (dadosNormalizados._routeDecision ? {
                          terminalTefId: dadosNormalizados._routeDecision.terminalTefId || null,
                          dispositivoId: dadosNormalizados._routeDecision.dispositivoId || null,
                          pdvId: dadosNormalizados._routeDecision.pdvId || null,
                          leaseId: leaseId || null,
                          runtimeKey: dadosNormalizados._routeDecision.isolamento?.runtimeKey
                            || dadosNormalizados._routeDecision.executionContext?.runtime?.runtimeKey
                            || null,
                          topologia: dadosNormalizados._routeDecision.executionContext?.topologia || null,
                          modo: dadosNormalizados._routeDecision.modo || null
                        } : null)
                      },
                      identidadeAuth
                    );

                    // TEF-52 — não reescrever codigo_transacao com o id numérico da linha
                    // (paraPersistencia usa retorno.transacaoId = CDS id e apaga o op_*).
                    const {
                      codigo_transacao: _codigoTransacaoIgnorado,
                      ...persistenciaSemCodigoTx
                    } = persistencia;
                    const retornoMascarado = DataMaskingService.mascararObjeto(retorno);
                    repository.atualizarTransacaoComLog(transacaoId, {
                      venda_id: dados.venda_id || null,
                      ...persistenciaSemCodigoTx,
                      payload_retorno: payloadComIdentidade
                    }, {
                      statusEsperado: retornoBruto.recusaLocalAntesDoEnvio === true
                        ? tefContrato.STATUS.NAO_REALIZADA
                        : tefContrato.STATUS.PENDENTE
                    }, [
                      {
                        tipo: 'RETORNO',
                        mensagem: retorno.mensagem,
                        payload: retornoMascarado
                      },
                      {
                        tipo: 'DECISAO_RETRY',
                        mensagem: retorno.retryReason,
                        payload: montarLogDecisao({
                          transactionId: transacaoId,
                          provider: adapter.nome,
                          operation: dadosNormalizados.tipo,
                          decision: {
                            ...decisaoFinanceira,
                            financialState: retorno.financialState,
                            state: retorno.protocolState,
                            retryReason: retorno.retryReason
                          }
                        })
                      }
                    ]).then(async () => {
                      // Resposta financeira final e auditoria compartilham a transação SQLite.
                      if (retornoBruto.requerContinuacao === true) {
                        // 51.05 — cede o event loop do Electron main antes da persistência 99
                        await new Promise((r) => setImmediate(r));
                        try {
                          await this._persistirSolicitacao99(transacaoId, retornoBruto, {
                            idempotency_key: dadosNormalizados.idempotency_key,
                            venda_id: dadosNormalizados.venda_id,
                            leaseId: leaseId || null
                          });
                        } catch (error) {
                          clearTimeout(timeoutId);
                          repository.registrarLog(
                            transacaoId,
                            'CICLO_CRT_SOLICITACAO_99_PERSISTENCIA_FALHOU',
                            error.message,
                            { codigo: error.codigo || error.code || null }
                          );
                          this._concluirExecucao(transacaoId, tefContrato.STATUS.PENDENTE, {
                            provedor: adapter.nome,
                            operacao: dadosNormalizados.tipo,
                            financialState: FINANCIAL_STATES.UNKNOWN,
                            codigo: error.codigo || error.code || 'TEF_CONTINUIDADE_PERSISTENCIA_FALHOU'
                          });
                          return reject(error);
                        }
                        // 51.05 — libera _emExecucao para permitir POST /tef/continuar (sem concluir ciclo)
                        this._liberarSlotExecucaoParaContinuidade(transacaoId, {
                          tipoAcao: retornoBruto.acao?.tipo || null,
                          codigo: retornoBruto.codigo || '99'
                        });
                        // Preserva leaseId na continuidade — /continuar libera no desfecho final.
                        if (this._continuidadeCrt && leaseId) {
                          this._continuidadeCrt.leaseId = leaseId;
                        }
                      }
                      // MRT-42 — continuidade 99: não "concluir" o ciclo; PDV deve POST /tef/continuar
                      if (retornoBruto.requerContinuacao !== true) {
                        this._concluirExecucao(transacaoId, retorno.status, {
                          provedor: adapter.nome,
                          operacao: dadosNormalizados.tipo,
                          financialState: retorno.financialState,
                          codigo: retorno.codigo
                        });
                        if (String(selecao.provedor || adapter.nome).toLowerCase().includes('destaxa')) {
                          await this._reconciliarSlotDestaxa(
                            dadosNormalizados.venda_id || null,
                            transacaoId,
                            'resultado_tef_persistido'
                          );
                        }
                      }

                      // Timeout PIX / não realizada: encerra a trava do NativeHost agora,
                      // para a próxima tentativa não cair em HOST_RECONCILIATION_PENDING.
                      if ((retorno.status === tefContrato.STATUS.NAO_REALIZADA
                          || retornoBruto.timeoutQrPix === true)
                        && !String(retorno.nsu || '').trim()
                        && !String(retorno.autorizacao || '').trim()) {
                        try {
                          const {
                            encerrarTravaHostAposNaoRealizada
                          } = require('./encerrarPendenciaHostReconciliationLocal');
                          const { obterClienteCompartilhado } = require('./destaxa/DestaxaNativeHostClient');
                          const cliente = adapter?.bridge?.client
                            || adapter?.bridge?._client
                            || obterClienteCompartilhado();
                          await encerrarTravaHostAposNaoRealizada({
                            cliente,
                            // null: usa venda da linha latched (evita bloquear outra venda)
                            vendaId: null,
                            empresaId: null
                          });
                        } catch (_) { /* trava permanece; próximo TX_START tenta de novo */ }
                      }

                      if (tefContrato.estaAprovado(retorno)) {
                        tefEvents.emitirEstadoPinpad(tefEvents.estadosPinpad.TRANSACAO_APROVADA, { transacaoId });
                        tefEvents.emitirEstado(tefEvents.estados.APROVADO);
                      } else if (retorno.status === tefContrato.STATUS.NEGADO) {
                        tefEvents.emitirEstadoPinpad(tefEvents.estadosPinpad.TRANSACAO_NEGADA, { transacaoId });
                      }

                      clearTimeout(timeoutId);
                      // MRT-42 — espelha continuarAutorizacao: PDV precisa de requerContinuacao + acao
                      const api = tefContrato.paraRespostaApi(retorno, transacaoId);
                      let liberacaoNova = null;
                      try {
                        const {
                          avaliarLiberacaoNovaTentativa
                        } = require('../vendas/vendaReconciliacaoInterrompida');
                        liberacaoNova = avaliarLiberacaoNovaTentativa({
                          ...retorno,
                          ...api,
                          status: retorno.status,
                          nsu: retorno.nsu,
                          autorizacao: retorno.autorizacao,
                          financialState: retorno.financialState
                        });
                      } catch (_) { /* best-effort */ }
                      resolve({
                        ...api,
                        requerContinuacao: retornoBruto.requerContinuacao === true,
                        acao: retornoBruto.acao || null,
                        solicitadaEm: retornoBruto.solicitadaEm || null,
                        inconclusivo: retornoBruto.inconclusivo === true,
                        reconciliacaoObrigatoria: retornoBruto.reconciliacaoObrigatoria === true,
                        cicloCrt: retornoBruto.cicloCrt || null,
                        vinculoVendaPdv: retornoBruto.vinculoVendaPdv || null,
                        idempotency_key: dadosNormalizados.idempotency_key || null,
                        retryAllowed: false,
                        recusaLocalAntesDoEnvio: retornoBruto.recusaLocalAntesDoEnvio === true,
                        timeoutQrPix: retornoBruto.timeoutQrPix === true,
                        permite_nova_tentativa: liberacaoNova?.permite_nova_tentativa === true,
                        resultado_financeiro: liberacaoNova?.resultado_financeiro || null,
                        dispara_automatico: false
                      });
                    }).catch((updateErr) => {
                        if (!updateErr.tefTransactionPhase) return reject(updateErr);
                        clearTimeout(timeoutId);
                        this._concluirExecucao(transacaoId, tefContrato.STATUS.PENDENTE, {
                          provedor: adapter.nome,
                          operacao: dadosNormalizados.tipo,
                          financialState: FINANCIAL_STATES.UNKNOWN,
                          codigo: 'TEF_PERSISTENCIA_FALHOU'
                        });
                        return reject(updateErr);
                    });
                  } catch (error) {
                    clearTimeout(timeoutId);
                    repository.registrarLog(transacaoId, 'ERRO', error.message, { error: error.message });
                    if (expirado) {
                      await this._registrarResultadoTardio(transacaoId, adapter.nome, dadosNormalizados.tipo, {
                        codigo: error.code || 'TEF_UNKNOWN',
                        mensagem: error.message
                      }).catch((persistenciaError) => {
                        repository.registrarLog(transacaoId, 'ERRO_RESULTADO_TARDIO', persistenciaError.message, {
                          error: persistenciaError.message,
                          retryAllowed: false
                        });
                      });
                      return;
                    }
                    this._concluirExecucao(transacaoId, tefContrato.STATUS.PENDENTE, {
                      provedor: adapter.nome,
                      operacao: dadosNormalizados.tipo,
                      financialState: FINANCIAL_STATES.UNKNOWN,
                      codigo: error.code || 'TEF_UNKNOWN'
                    });
                    reject(error);
                  }
                });
                }); // liberarPendenciaLocalAntesInsert.finally
              });

              return await operacaoComTimeout;
            }, operacaoTimeout + 10000); // Lock com 10 segundos a mais que o timeout da operação
          }, {
            transactionId: transacaoEmCursoId,
            provider: adapter.nome,
            operation: dadosNormalizados.tipo
          });
        },
        {
          limiteFalhas: 5,
          timeoutAberto: 60000
        }
      );

      fecharLeaseTerminal(resultadoAutorizacao, {
        transacaoId: transacaoEmCursoId
          ?? resultadoAutorizacao?.transacao_id
          ?? resultadoAutorizacao?.transacaoId
          ?? null
      });
      return anexarContextoRota(resultadoAutorizacao);
    } catch (error) {
      const decisaoFinanceira = error.tefFinancialDecision || classificarErroFinanceiro(error);
      const logDecisao = montarLogDecisao({
        transactionId: transacaoEmCursoId,
        provider: provedorEmCurso,
        operation: dadosNormalizados.tipo,
        decision: decisaoFinanceira
      });

      // Tratamento específico para diferentes tipos de erro
      if (decisaoFinanceira.state === 'TIMEOUT') {
        await tefFailureNotificationService.notificarFalhaTimeout({
          mensagem: error.message,
          transactionId: transacaoEmCursoId,
          provider: provedorEmCurso,
          operation: dadosNormalizados.tipo
        });
        try {
          tefEvents.emitirEstado(tefEvents.estados.ERRO_COMUNICACAO, {
            transacaoId: transacaoEmCursoId,
            codigo: 'TIMEOUT',
            financialState: FINANCIAL_STATES.UNKNOWN,
            verificacaoPendente: true
          });
        } catch (_) { /* UI best-effort */ }
        const respTimeout = {
          sucesso: false,
          status: tefContrato.STATUS.PENDENTE,
          codigo: 'TIMEOUT',
          mensagem: error.message,
          tipo_erro: 'timeout',
          transacaoId: transacaoEmCursoId != null ? String(transacaoEmCursoId) : null,
          transacao_id: transacaoEmCursoId,
          financialState: decisaoFinanceira.financialState,
          protocolState: decisaoFinanceira.state,
          retryAllowed: false,
          retryReason: decisaoFinanceira.retryReason,
          transactionOutcomeUnknown: error.tefTransactionOutcomeUnknown === true,
          transactionCommitConfirmed: error.tefCommitConfirmed === true
        };
        fecharLeaseTerminal(respTimeout, {
          transacaoId: transacaoEmCursoId,
          forcarInconclusivo: transacaoEmCursoId != null
        });
        const eventoTimeout = {
          tipo: 'ERRO_TIMEOUT',
          mensagem: error.message,
          payload: logDecisao
        };
        if (transacaoEmCursoId == null) {
          repository.registrarLog(null, eventoTimeout.tipo, eventoTimeout.mensagem, eventoTimeout.payload);
        } else {
          await this._persistirTimeoutDesconhecido(
            transacaoEmCursoId,
            dadosNormalizados,
            eventoTimeout
          );
        }
        return anexarContextoRota(respTimeout);
      }
      if (error.message && error.message.includes('lock')) {
        repository.registrarLog(null, 'ERRO_LOCK', error.message, { error: error.message });
        const respLock = {
          sucesso: false,
          codigo: 'LOCK_NAO_ADQUIRIDO',
          mensagem: 'Operação em andamento, tente novamente',
          tipo_erro: 'conflito'
        };
        fecharLeaseTerminal(respLock);
        return anexarContextoRota(respLock);
      }
      if (error.message && error.message.includes('Circuit breaker')) {
        repository.registrarLog(null, 'ERRO_CIRCUIT_BREAKER', error.message, { error: error.message });
        await tefFailureNotificationService.notificarFalhaCircuitBreaker('tef_autorizacao', tefCircuitBreakerService.obterEstado('tef_autorizacao'), error);
        const respCb = {
          sucesso: false,
          codigo: 'CIRCUIT_BREAKER_ABERTO',
          mensagem: 'Serviço TEF temporariamente indisponível devido a falhas consecutivas',
          tipo_erro: 'servico_indisponivel'
        };
        fecharLeaseTerminal(respCb);
        return anexarContextoRota(respCb);
      }
      if (error.message && error.message.includes('TRANSACAO_SUSPEITA')) {
        repository.registrarLog(null, 'ALERTA_FRAUDE', 'Transação bloqueada por suspeita de fraude', error);
        await tefFailureNotificationService.notificarFalhaFraude(error);
        const respFraude = {
          sucesso: false,
          codigo: 'TRANSACAO_SUSPEITA',
          mensagem: error.mensagem,
          alertas: error.alertas,
          nivel_risco: error.nivel_risco,
          tipo_erro: 'seguranca'
        };
        fecharLeaseTerminal(respFraude);
        return anexarContextoRota(respFraude);
      }

      // Depois que a linha pendente foi criada, qualquer erro de transporte ou
      // resposta inconclusiva permanece UNKNOWN/PENDING com o mesmo ID.
      if (transacaoEmCursoId != null || decisaoFinanceira.transportError) {
        repository.registrarLog(
          transacaoEmCursoId,
          'ERRO_FINANCEIRO_INCONCLUSIVO',
          error.message,
          logDecisao
        );
        const respInc = {
          sucesso: false,
          status: tefContrato.STATUS.PENDENTE,
          codigo: decisaoFinanceira.resultCode || 'TEF_UNKNOWN',
          mensagem: error.message,
          tipo_erro: decisaoFinanceira.transportError ? 'transporte' : 'desconhecido',
          transacaoId: transacaoEmCursoId != null ? String(transacaoEmCursoId) : null,
          transacao_id: transacaoEmCursoId,
          financialState: decisaoFinanceira.financialState,
          protocolState: decisaoFinanceira.state,
          retryAllowed: false,
          retryReason: decisaoFinanceira.retryReason
        };
        fecharLeaseTerminal(respInc, {
          transacaoId: transacaoEmCursoId,
          forcarInconclusivo: true
        });
        return anexarContextoRota(respInc);
      }
      
      // Erro genérico
      repository.registrarLog(null, 'ERRO_GENERICO', error.message, { error: error.message, stack: error.stack });
      await tefFailureNotificationService.notificarFalhaGenerica(error, {
        transactionId: transacaoEmCursoId,
        provider: provedorEmCurso,
        operation: dadosNormalizados.tipo
      });
      fecharLeaseTerminal({
        sucesso: false,
        status: tefContrato.STATUS.ERRO,
        codigo: 'ERRO_GENERICO'
      }, { transacaoId: transacaoEmCursoId, forcarInconclusivo: transacaoEmCursoId != null });
      return Promise.reject(error);
    } finally {
      if (mutexAdquirido) this._autorizacaoEmCurso = false;
      // Rede de segurança: lease aberto sem tratamento explícito
      if (leaseId && !leaseFechado) {
        if (transacaoEmCursoId != null) {
          fecharLeaseTerminal({
            sucesso: false,
            status: tefContrato.STATUS.PENDENTE,
            codigo: 'TEF_UNKNOWN',
            financialState: FINANCIAL_STATES.UNKNOWN
          }, { transacaoId: transacaoEmCursoId, forcarInconclusivo: true });
        } else {
          fecharLeaseTerminal({
            sucesso: false,
            status: tefContrato.STATUS.ERRO,
            codigo: 'LEASE_FINALIZER'
          });
        }
      }
    }
  }

  _definirPendencia(transacaoId, dados) {
    const id = String(transacaoId);
    const atual = this._pendencias.get(id) || {};
    this._pendencias.set(id, {
      transacaoId: id,
      provedor: dados.provedor ?? atual.provedor ?? null,
      operacao: dados.operacao ?? atual.operacao ?? null,
      estado: dados.estado,
      desde: atual.desde || dados.desde || new Date().toISOString(),
      origem: dados.origem || atual.origem || 'instancia-atual',
      financialState: dados.financialState ?? atual.financialState ?? FINANCIAL_STATES.UNKNOWN,
      codigo: dados.codigo ?? atual.codigo ?? null,
      resultadoTardio: dados.resultadoTardio ?? atual.resultadoTardio ?? null,
      terminalTefId: dados.terminalTefId ?? atual.terminalTefId ?? null,
      pdvId: dados.pdvId ?? atual.pdvId ?? null,
      reconciliacaoPersistenciaIncompleta: dados.reconciliacaoPersistenciaIncompleta
        ?? atual.reconciliacaoPersistenciaIncompleta
        ?? false,
      operacoesExternasInconclusivas: dados.operacoesExternasInconclusivas
        ?? atual.operacoesExternasInconclusivas
        ?? [],
      recuperacao: dados.recuperacao ?? atual.recuperacao ?? null
    });
  }

  /**
   * TEF-DESTAXA-51.05 — libera o slot `_emExecucao` após 99 sem concluir o ciclo.
   * Mantém `_continuidadeCrt` / pendência para POST /tef/continuar.
   * Sem isso, continuarAutorizacao retorna TEF_CONTINUIDADE_EM_EXECUCAO e TX_CONTINUE nunca sai.
   */
  _liberarSlotExecucaoParaContinuidade(transacaoId, meta = {}) {
    const id = String(transacaoId);
    this._emExecucao.delete(id);
    try {
      const {
        registrarEventoContinuidade,
        ESTADOS_CONTINUIDADE
      } = require('./destaxa/destaxaContinuidadeEstados');
      registrarEventoContinuidade('aguardando_pdv', {
        estado: ESTADOS_CONTINUIDADE.AGUARDANDO_RESPOSTA_OPERADOR,
        transactionId: id,
        tipoAcao: meta.tipoAcao || null,
        codigo: meta.codigo || null
      });
    } catch (_) { /* best-effort */ }
    try {
      repository.registrarLog(id, 'CONTINUIDADE_AGUARDANDO_PDV', 'Slot _emExecucao liberado para POST /tef/continuar', {
        requerContinuacao: true,
        tipoAcao: meta.tipoAcao || null
      });
    } catch (_) { /* best-effort */ }
  }

  async _persistirTimeoutDesconhecido(transacaoId, dados = {}, eventoTimeout) {
    if (transacaoId == null) return;
    try {
      const { marcarTimeout } = require('./tefMaquinaEstadosFinanceira');
      const linha = await this._obterTransacaoPersistida(transacaoId);
      if (!linha || linha.status !== tefContrato.STATUS.PENDENTE) {
        repository.registrarLog(
          transacaoId,
          eventoTimeout?.tipo || 'ERRO_TIMEOUT',
          eventoTimeout?.mensagem || 'Timeout TEF sem atualização de transação pendente',
          eventoTimeout?.payload || { transactionOutcomeUnknown: true }
        );
        return;
      }
      const efeito = marcarTimeout({
        ...linha,
        idempotency_key: linha.idempotency_key || dados.idempotency_key || null
      });
      const payloadNovo = mesclarPayloadPreservandoIdentidade({
        financialState: efeito.financialState,
        estadoMaquina: efeito.estado,
        timeoutLocal: true,
        idempotency_key: efeito.idempotency_key
      }, lerPayloadTransacao(linha));
      await this._gravar(() => repository.atualizarTransacaoComLog(transacaoId, {
        status: tefContrato.STATUS.PENDENTE,
        payload_retorno: payloadNovo
      }, {
        statusEsperado: tefContrato.STATUS.PENDENTE,
        payloadEsperado: linha.payload_retorno_criptografado,
        exigirUmaLinha: true
      }, [{
        tipo: eventoTimeout?.tipo || 'ERRO_TIMEOUT',
        mensagem: eventoTimeout?.mensagem || 'Timeout TEF: resultado permanece UNKNOWN',
        payload: eventoTimeout?.payload || { transactionOutcomeUnknown: true }
      }]));
    } catch (error) {
      repository.registrarLog(transacaoId, 'ERRO_TIMEOUT_PERSISTENCIA_FALHOU', error.message, {
        transactionOutcomeUnknown: true,
        persistencePhase: error.tefTransactionPhase || null,
        retryAllowed: false
      });
      console.error('Falha ao persistir timeout TEF desconhecido; operação permanece bloqueada:', error);
    }
  }

  /** Chamada ao adapter terminou dentro do prazo: pendente mantém a trava, desfecho final a remove. */
  _concluirExecucao(transacaoId, status, dados) {
    const id = String(transacaoId);
    this._emExecucao.delete(id);
    if (status === tefContrato.STATUS.PENDENTE) {
      this._definirPendencia(id, { ...dados, estado: ESTADOS_TRAVA_RESULTADO_TARDIO.RECONCILIACAO_PENDENTE });
    } else {
      this._pendencias.delete(id);
    }
  }

  async _reconciliarSlotDestaxa(vendaId, tefTransacaoId, origem) {
    if (vendaId == null) return { status: 'NOOP', codigo: 'TEF_SLOT_VENDA_AUSENTE' };
    try {
      const { obterDestaxaSlotRecoveryService } = require('./destaxa/destaxaSlotRecoveryService');
      const resultado = await obterDestaxaSlotRecoveryService()
        .reconciliarVenda(vendaId, tefTransacaoId);
      if (resultado.status !== 'NOOP') {
        repository.registrarLog(
          tefTransacaoId,
          'TEF28_SLOT_RECOVERY',
          `Reconciliação automática de slot: ${resultado.status || 'CONCLUIDA'}`,
          { origem, resultado }
        );
      }
      return resultado;
    } catch (error) {
      repository.registrarLog(
        tefTransacaoId,
        'TEF28_SLOT_RECOVERY_ERRO',
        error.message || 'Falha ao reconciliar slot TEF-28.',
        { origem, codigo: error.codigo || error.code || null }
      );
      console.error('Falha explícita na reconciliação automática de slot TEF-28:', error);
      return { status: 'ERROR', codigo: error.codigo || error.code || 'TEF28_SLOT_RECOVERY_ERRO' };
    }
  }

  _gravar(executar) {
    const escrita = new Promise((resolve, reject) => {
      let concluida = false;
      const pronto = (error, resultado) => {
        if (concluida) return;
        concluida = true;
        if (error) reject(error);
        else resolve(resultado);
      };
      try {
        const retorno = executar(pronto);
        if (retorno && typeof retorno.then === 'function') {
          retorno.then((resultado) => pronto(null, resultado), pronto);
        }
      } catch (error) {
        pronto(error);
      }
    });
    this._escritasPendentes.add(escrita);
    escrita.then(
      () => this._escritasPendentes.delete(escrita),
      () => this._escritasPendentes.delete(escrita)
    );
    return escrita;
  }

  async _aguardarEscritas() {
    while (this._escritasPendentes.size > 0) {
      await Promise.all([...this._escritasPendentes]);
    }
  }

  /**
   * Recuperação no startup (uma vez por instância; refeita se falhar).
   * Reconstrói a trava a partir das linhas `pendente` de tef_transacoes (TEF-14).
   * MRT-07: após pendências, aplica recuperação segura de leases (holds Destaxa)
   * sem aprovar/cancelar/repetir pagamento.
   */
  garantirRecuperacao() {
    if (!this._recuperacao) {
      this._recuperacao = this.recarregarPendencias()
        .then(async (trava) => {
          try {
            const recovery = obterTerminalRecoveryService();
            let linhas = [];
            try {
              linhas = await new Promise((resolve, reject) => {
                repository.listarTransacoesComBloqueioFinanceiro((err, rows) => (
                  err ? reject(err) : resolve(rows || [])
                ));
              });
            } catch (_) {
              linhas = [];
            }
            const idsTrava = new Set(
              this.listarTravasPendencias().map((p) => String(p.transacaoId || p.id))
            );
            const linhasHold = linhas.filter((linha) => {
              if (String(linha.status || '').toLowerCase() !== 'pendente') return true;
              return idsTrava.has(String(linha.id));
            });
            this._ultimaRecuperacaoTerminais = recovery.recuperarAposReinicio({
              descobertaConfirmada: true,
              pendenciasCompletas: mesclarFonteDuravel(
                this.listarTravasPendencias(),
                linhasHold
              )
            });
            try {
              const { obterDestaxaSlotRecoveryService } = require('./destaxa/destaxaSlotRecoveryService');
              this._ultimaRecuperacaoSlotsDestaxa = await obterDestaxaSlotRecoveryService()
                .reconciliarTodos();
            } catch (error) {
              this._ultimaRecuperacaoSlotsDestaxa = {
                status: 'ERROR',
                codigo: error.codigo || error.code || 'TEF28_SLOT_RECOVERY_ERRO'
              };
              console.error('Falha explícita na recuperação de slots TEF-28:', error);
            }
            // DESTAXA-PIX-17 — bootstrap ciclo PIX: SELECT RO + ledger RO + rebuild cache (sem TX/FINALIZE/permit).
            try {
              const { bootstrapRecuperacaoCicloPix } = require('./destaxa/destaxaPixCicloBootstrap');
              this._ultimaRecuperacaoCicloPix = await bootstrapRecuperacaoCicloPix();
            } catch (cicloErr) {
              this._ultimaRecuperacaoCicloPix = {
                ok: false,
                codigo: cicloErr && cicloErr.message,
                seguranca: {
                  comandosFinanceiros: 0,
                  txStart: false,
                  finalize9: false,
                  escritaBancoOficial: false
                }
              };
            }
          } catch (_) {
            this._ultimaRecuperacaoTerminais = null;
          }
          return trava;
        })
        .catch((error) => {
          this._recuperacao = null;
          throw error;
        });
    }
    return this._recuperacao;
  }

  /**
   * MRT-07 — snapshot readonly do monitor de terminais (agrega Registry/Allocator/pendências).
   */
  monitorarTerminaisTef(opcoes = {}) {
    return obterTerminalRecoveryService().monitorar({
      pendenciasCompletas: this.listarTravasPendencias(),
      ...opcoes
    });
  }

  obterRecuperacaoTerminais() {
    return this._ultimaRecuperacaoTerminais || null;
  }

  /**
   * Sincroniza o espelho em memória com o banco. Linha `pendente` criada por
   * processo ainda vivo (outra instância) ou com chamada em andamento nesta
   * instância → AGUARDANDO_RESULTADO_TARDIO (reconciliação recusada); demais →
   * RECONCILIACAO_PENDENTE (o processo que executava a chamada terminou).
   */
  recarregarPendencias() {
    if (this._recarregamentoPendenciasEmCurso) {
      return this._recarregamentoPendenciasEmCurso;
    }
    const execucao = this._recarregarPendenciasImpl();
    this._recarregamentoPendenciasEmCurso = execucao;
    execucao.finally(() => {
      if (this._recarregamentoPendenciasEmCurso === execucao) {
        this._recarregamentoPendenciasEmCurso = null;
      }
    }).catch(() => {});
    return execucao;
  }

  async _recarregarPendenciasImpl() {
    await this._aguardarEscritas();
    const linhas = (await new Promise((resolve, reject) => {
      repository.listarTransacoesPendentes((err, rows) => (err ? reject(err) : resolve(rows || [])));
    })).filter((linha) => !timeoutDestaxaSemCaptura(linha));
    const idsComTentativaReconciliacao = await new Promise((resolve, reject) => {
      repository.listarIdsTransacoesComTentativaReconciliacao((err, ids) =>
        (err ? reject(err) : resolve(ids || [])));
    });
    const eventosReconciliacao = await new Promise((resolve, reject) => {
      repository.listarEvidenciasReconciliacao((err, rows) =>
        (err ? reject(err) : resolve(rows || [])));
    });
    const linhasFinalizadas = await new Promise((resolve, reject) => {
      repository.listarTransacoesFinalizadas((err, rows) =>
        (err ? reject(err) : resolve(rows || [])));
    });
    const operacoesExternasRecuperacao = await new Promise((resolve, reject) => {
      if (typeof repository.listarOperacoesExternasParaRecuperacao !== 'function') {
        const error = new Error('Consulta de marcadores externos indisponível');
        error.code = 'TEF_EXTERNAL_OPERATION_RECOVERY_UNAVAILABLE';
        return reject(error);
      }
      repository.listarOperacoesExternasParaRecuperacao((error, report) => (
        error ? reject(error) : resolve(report)
      ));
    });
    if (!operacoesExternasRecuperacao
      || !Array.isArray(operacoesExternasRecuperacao.marcadores)
      || !Array.isArray(operacoesExternasRecuperacao.legados)
      || !Array.isArray(operacoesExternasRecuperacao.inconsistencias)
      || !Array.isArray(operacoesExternasRecuperacao.pendencias)) {
      const error = new Error('Relatório de recuperação externa inválido');
      error.code = 'TEF_EXTERNAL_OPERATION_RECOVERY_REPORT_INVALID';
      throw error;
    }
    this._operacoesExternasRecuperacao = operacoesExternasRecuperacao;
    const linhasPendentesPorId = new Map(linhas.map((linha) => [String(linha.id), linha]));
    const linhasFinalizadasPorId = new Map(
      linhasFinalizadas.map((linha) => [String(linha.id), linha])
    );
    const idsComMarcadorTentativa = new Set(
      idsComTentativaReconciliacao.map((id) => String(id))
    );
    const idsCandidatosReconciliacao = new Set(
      idsComMarcadorTentativa
    );
    for (const linha of linhasFinalizadas) {
      if (linha.payload_retorno?.reconciliacao) {
        idsCandidatosReconciliacao.add(String(linha.id));
      }
    }
    for (const evento of eventosReconciliacao) {
      const payload = lerPayloadEvidencia(evento);
      const idsDoEvento = [
        evento.transacao_id,
        payload?.claims?.transacao_id,
        payload?.claims?.transactionId,
        payload?.transacao_id,
        payload?.transactionId
      ]
        .filter((id) => id != null && String(id).trim())
        .map((id) => String(id));
      if (idsDoEvento.length === 0) {
        const error = new Error(
          `Evidência de reconciliação ${evento.id} sem identidade legível`
        );
        error.code = 'TEF_RECONCILIACAO_EVIDENCIA_SEM_IDENTIDADE';
        throw error;
      }
      for (const id of idsDoEvento) idsCandidatosReconciliacao.add(id);
    }

    const reconciliacoesIncompletas = [];
    for (const id of idsCandidatosReconciliacao) {
      if (linhasPendentesPorId.has(String(id))) continue;
      const linha = linhasFinalizadasPorId.get(String(id))
        || await this._obterTransacaoPersistida(id);
      if (!linha) {
        if (!idsComMarcadorTentativa.has(String(id))) {
          reconciliacoesIncompletas.push({
            id: String(id),
            status: tefContrato.STATUS.PENDENTE,
            payload_retorno: {
              financialState: FINANCIAL_STATES.UNKNOWN,
              persistencia: {}
            },
            reconciliacaoPersistenciaIncompleta: true
          });
          continue;
        }
        const error = new Error(`Registro TEF ausente para candidata de reconciliação ${id}`);
        error.code = 'TEF_RECONCILIACAO_PERSISTENCIA_AUSENTE';
        throw error;
      }
      const reconciliacao = linha.payload_retorno?.reconciliacao;
      try {
        if (!reconciliacao
          || !STATUS_POR_RECONCILIACAO[reconciliacao.financialState]
          || linha.status !== STATUS_POR_RECONCILIACAO[reconciliacao.financialState]
          || clienteTemReconciliacaoPendente(this._nativeHostClient, id)) {
          throw new Error('Reconciliação sem desfecho persistido ou ainda pendente localmente');
        }
        validarRegistroReconciliacao(linha, {
          financialState: reconciliacao.financialState,
          usuario: String(reconciliacao.usuario || ''),
          observacao: String(reconciliacao.observacao || '')
        }, STATUS_POR_RECONCILIACAO[reconciliacao.financialState]);
        const identidade = identidadeTransacaoPersistida(linha);
        validarParEvidenciasReconciliacao(
          linha,
          reconciliacao,
          identidade,
          eventosReconciliacao
        );
      } catch (_) {
        reconciliacoesIncompletas.push({
          ...linha,
          reconciliacaoPersistenciaIncompleta: true
        });
      }
    }

    const linhasRecuperaveisPorId = new Map();
    for (const linha of [...linhas, ...reconciliacoesIncompletas]) {
      linhasRecuperaveisPorId.set(String(linha.id), linha);
    }
    const operacoesExternasPorId = agruparPendenciasOperacoesExternas(
      operacoesExternasRecuperacao.pendencias
    );
    for (const { transacaoId: id, operacoes } of operacoesExternasPorId) {
      const linhaExistente = linhasRecuperaveisPorId.get(id);
      if (linhaExistente) {
        linhaExistente.operacoesExternasInconclusivas = operacoes;
        linhaExistente.terminalTefId = operacoes[0].terminalTefId
          || linhaExistente.terminalTefId
          || null;
        linhaExistente.pdvId = operacoes[0].pdvId || linhaExistente.pdvId || null;
        continue;
      }
      const primeira = operacoes[0];
      linhasRecuperaveisPorId.set(id, {
        id,
        status: primeira.status || tefContrato.STATUS.PENDENTE,
        provedor: primeira.provedor || null,
        tipo: primeira.tipoTransacao || primeira.operacao || 'operacao_externa',
        venda_id: primeira.vendaId,
        terminalTefId: primeira.terminalTefId || null,
        pdvId: primeira.pdvId || null,
        criado_em: primeira.iniciadoEm || null,
        payload_retorno: { financialState: FINANCIAL_STATES.UNKNOWN },
        operacoesExternasInconclusivas: operacoes
      });
    }
    const linhasRecuperaveis = [...linhasRecuperaveisPorId.values()];
    const abertas = new Set(linhasRecuperaveis.map((linha) => String(linha.id)));
    for (const id of [...this._pendencias.keys()]) {
      if (!abertas.has(id) && !this._liberacoesBootstrapPendentes.has(id)) {
        this._pendencias.delete(id);
      }
    }

    for (const linha of linhasRecuperaveis) {
      const id = String(linha.id);
      const payload = linha.payload_retorno || {};
      const nsuCapturado = String(linha.nsu || payload.nsu || '').trim();
      const autorizacaoCapturada = String(linha.autorizacao || payload.autorizacao || '').trim();
      const vendaCapturada = linha.venda_id != null && linha.venda_id !== ''
        ? linha.venda_id
        : linha.vendaId;
      // NSU já gravado na venda: o pinpad capturou. Não ocupa o runtime global
      // nem bloqueia o restante da mesma venda.
      if ((nsuCapturado || autorizacaoCapturada)
        && vendaCapturada != null && vendaCapturada !== ''
        && linha.reconciliacaoPersistenciaIncompleta !== true
        && !(Array.isArray(linha.operacoesExternasInconclusivas)
          && linha.operacoesExternasInconclusivas.length > 0)) {
        this._pendencias.delete(id);
        continue;
      }
      const execucao = payload.execucao || null;
      const propria = execucao?.instancia === this._instanciaId;
      const origemViva = Boolean(execucao && !propria && execucao.pid && processoVivo(execucao.pid));
      const emAndamento = (propria && this._emExecucao.has(id)) || origemViva;
      const conhecida = this._pendencias.get(id);

      if (conhecida
        && linha.reconciliacaoPersistenciaIncompleta !== true
        && !linha.operacoesExternasInconclusivas?.length
        && !(conhecida.estado === ESTADOS_TRAVA_RESULTADO_TARDIO.AGUARDANDO_RESULTADO && !emAndamento && !propria)) {
        continue;
      }
      const identidadeRecuperada = projetarRecuperacaoIdentidade({
        ...linha,
        payload_retorno: payload
      });
      this._definirPendencia(id, {
        provedor: linha.provedor,
        operacao: linha.tipo,
        estado: emAndamento
          ? ESTADOS_TRAVA_RESULTADO_TARDIO.AGUARDANDO_RESULTADO
          : ESTADOS_TRAVA_RESULTADO_TARDIO.RECONCILIACAO_PENDENTE,
        desde: linha.criado_em,
        origem: propria ? 'instancia-atual' : 'persistida',
        financialState: linha.operacoesExternasInconclusivas?.length
          ? FINANCIAL_STATES.UNKNOWN
          : (payload.resultadoTardio?.financialState || payload.financialState || FINANCIAL_STATES.UNKNOWN),
        codigo: payload.resultadoTardio?.codigo || payload.codigoDestaxa || null,
        resultadoTardio: payload.resultadoTardio || null,
        terminalTefId: linha.terminalTefId || null,
        pdvId: linha.pdvId || null,
        reconciliacaoPersistenciaIncompleta: linha.reconciliacaoPersistenciaIncompleta === true,
        operacoesExternasInconclusivas: linha.operacoesExternasInconclusivas || [],
        // MRT-27 — identidade recuperável após reinício (sem reenvio automático)
        recuperacao: linha.reconciliacaoPersistenciaIncompleta === true
          ? {
            transactionId: id,
            operation_id: linha.payload_retorno?.persistencia?.operation_id || linha.codigo_transacao || null,
            idempotency_key: linha.idempotency_key || linha.payload_retorno?.persistencia?.idempotency_key || null,
            fingerprint: linha.payload_retorno?.persistencia?.fingerprint || null,
            reconciliationIncomplete: true
          }
          : identidadeRecuperada
      });

      if (!propria && !this._idsRecuperadosRegistrados.has(id)) {
        this._idsRecuperadosRegistrados.add(id);
        const pendencia = this._pendencias.get(id);
        repository.registrarLog(linha.id, 'TEF_RESULTADO_PENDENTE_RECUPERADO', 'Transação TEF sem desfecho seguro recuperada do banco — nova autorização bloqueada', {
          transactionId: id,
          status: linha.status,
          estado: pendencia.estado,
          financialState: pendencia.financialState,
          resultCode: pendencia.codigo,
          provider: linha.provedor || null,
          criadoEm: linha.criado_em || null,
          execucaoOrigemAtiva: origemViva,
          retryAllowed: false
        });
      }
    }
    try {
      const {
        obterTerminalAllocatorExistente,
        RELEASE_REASONS
      } = require('./terminalAllocator');
      const allocator = obterTerminalAllocatorExistente();
      if (allocator && typeof allocator.listarLeasesAtivos === 'function') {
        const idsPendentes = new Set([...this._pendencias.keys()].map(String));
        for (const lease of allocator.listarLeasesAtivos()) {
          if (lease.liberado) continue;
          const lista = [
            lease.meta && lease.meta.transacaoId,
            ...(Array.isArray(lease.meta && lease.meta.pendenciasDestaxa)
              ? lease.meta.pendenciasDestaxa
              : [])
          ].filter((item) => item != null).map(String);
          if (!lista.length || lista.some((id) => idsPendentes.has(id))) continue;
          if (lease.resultadoFinanceiroInconclusivo === true) {
            lease.resultadoFinanceiroInconclusivo = false;
          }
          allocator.liberar(lease.leaseId, RELEASE_REASONS.RECUPERACAO_REINICIO);
        }
      }
    } catch (_) { /* o próximo reinício não recria hold de captura já gravada */ }
    if (this._ultimaRecuperacaoTerminais) {
      try {
        obterTerminalRecoveryService().recuperarAposReinicio({
          descobertaConfirmada: true,
          preservarLeases: true,
          forcar: true,
          pendenciasCompletas: this.listarTravasPendencias()
        });
      } catch (_) { /* a falha não remove a trava em memória já aplicada */ }
    }
    return this.obterTravaResultadoTardio();
  }

  _abrirTravaResultadoTardio(transacaoId, provedor, operacao) {
    this._definirPendencia(transacaoId, {
      provedor,
      operacao,
      estado: ESTADOS_TRAVA_RESULTADO_TARDIO.AGUARDANDO_RESULTADO,
      financialState: FINANCIAL_STATES.UNKNOWN,
      desde: new Date().toISOString()
    });
    repository.registrarLog(transacaoId, 'TRAVA_RESULTADO_TARDIO', 'Timeout operacional do CDS com chamada nativa em andamento — nova autorização bloqueada', {
      transactionId: String(transacaoId),
      provider: provedor || null,
      retryAllowed: false
    });
  }

  /** Pendência mais antiga (a que bloqueia) + ids de todas as pendências abertas. */
  obterTravaResultadoTardio() {
    const [primeira] = this._pendencias.values();
    if (!primeira) return null;
    return {
      ...primeira,
      resultadoTardio: primeira.resultadoTardio ? { ...primeira.resultadoTardio } : null,
      pendentes: [...this._pendencias.keys()]
    };
  }

  /**
   * TEF-14 — listagem readonly das travas em memória (espelho das pendentes).
   * Não altera estado e não aprova/libera nada.
   */
  listarTravasPendencias() {
    return [...this._pendencias.entries()].map(([id, trava]) => ({
      transacaoId: String(id),
      estado: trava.estado || null,
      provedor: trava.provedor || null,
      operacao: trava.operacao || null,
      financialState: trava.financialState || null,
      codigo: trava.codigo || null,
      resultadoTardio: trava.resultadoTardio ? { ...trava.resultadoTardio } : null,
      terminalTefId: trava.terminalTefId || null,
      pdvId: trava.pdvId || null,
      operacoesExternasInconclusivas: (trava.operacoesExternasInconclusivas || [])
        .map((item) => ({ ...item }))
    }));
  }

  /**
   * Homologação / SEQ-02 — após liberar-forma-tef com tentativa sem NSU/autorização
   * (nao_realizada, erro, negado, cancelado), remove a trava em memória para permitir
   * nova autorização. NÃO libera UNKNOWN com evidência financeira.
   * Também libera lease de terminal preso por timeout inconclusivo sem NSU.
   */
  async liberarTravaAposTentativaSemEfeito(transacaoId) {
    const id = String(transacaoId || '').trim();
    if (!id) {
      return { ok: false, codigo: 'TEF_TRANSACAO_ID_INVALIDO', travaLiberada: false };
    }
    let linha = null;
    try {
      linha = await this._obterTransacaoPersistida(id);
    } catch (_) {
      linha = null;
    }
    const status = String(linha && linha.status ? linha.status : '').toLowerCase();
    const semEvidencia = !String(linha && linha.nsu ? linha.nsu : '').trim()
      && !String(linha && linha.autorizacao ? linha.autorizacao : '').trim();
    const statusSeguro = [
      'nao_realizada',
      'não_realizada',
      'erro',
      'negado',
      'cancelado',
      'recusado'
    ].includes(status);
    if (linha && (!statusSeguro || !semEvidencia)) {
      return {
        ok: false,
        codigo: 'TEF_TRAVA_NAO_SEGURA',
        travaLiberada: false,
        status_tef: status,
        tem_nsu: Boolean(String(linha.nsu || '').trim()),
        tem_autorizacao: Boolean(String(linha.autorizacao || '').trim())
      };
    }
    this._pendencias.delete(id);
    this._emExecucao.delete(id);
    if (this._liberacoesBootstrapPendentes && typeof this._liberacoesBootstrapPendentes.delete === 'function') {
      this._liberacoesBootstrapPendentes.delete(id);
    }
    const leaseIdContinuidade = this._continuidadeCrt
      && String(this._continuidadeCrt.transacaoId) === id
      ? this._continuidadeCrt.leaseId
      : null;
    if (this._continuidadeCrt && String(this._continuidadeCrt.transacaoId) === id) {
      this._continuidadeCrt = null;
    }

    let leaseLiberado = null;
    try {
      const {
        obterTerminalAllocatorExistente,
        RELEASE_REASONS
      } = require('./terminalAllocator');
      const allocator = obterTerminalAllocatorExistente();
      if (allocator && typeof allocator.listarLeasesAtivos === 'function') {
        const liberados = [];
        for (const lease of allocator.listarLeasesAtivos()) {
          if (lease.liberado) continue;
          const ids = [
            lease.meta?.transacaoId,
            ...(Array.isArray(lease.meta?.pendenciasDestaxa) ? lease.meta.pendenciasDestaxa : [])
          ].filter((item) => item != null).map(String);
          const cobreTx = ids.includes(id)
            || (leaseIdContinuidade && String(lease.leaseId) === String(leaseIdContinuidade));
          if (!cobreTx) continue;
          if (lease.resultadoFinanceiroInconclusivo === true) {
            lease.resultadoFinanceiroInconclusivo = false;
          }
          const lib = allocator.liberar(lease.leaseId, RELEASE_REASONS.FORCAR_ADMIN);
          if (lib.ok) liberados.push(lease.leaseId);
        }
        leaseLiberado = { ok: liberados.length > 0, liberados };
      }
    } catch (_) {
      leaseLiberado = { ok: false };
    }

    try {
      repository.registrarLog(
        Number(id) || null,
        'TEF_TRAVA_LIBERADA_SEM_EFEITO',
        'Trava em memória liberada após tentativa sem NSU/autorização',
        {
          transacaoId: id,
          status_tef: status || null,
          lease: leaseLiberado
        }
      );
    } catch (_) { /* best-effort */ }
    return {
      ok: true,
      codigo: 'TEF_TRAVA_LIBERADA',
      travaLiberada: true,
      status_tef: status || null,
      lease: leaseLiberado
    };
  }

  listarOperacoesExternasPendentes() {
    if (!this._operacoesExternasRecuperacao) {
      const error = new Error('Marcadores de operações externas ainda não foram recuperados');
      error.code = 'TEF_EXTERNAL_OPERATION_RECOVERY_NOT_READY';
      throw error;
    }
    return {
      marcadores: this._operacoesExternasRecuperacao.marcadores.map((item) => ({ ...item })),
      legados: this._operacoesExternasRecuperacao.legados.map((item) => ({
        ...item,
        eventos: item.eventos.map((evento) => ({ ...evento }))
      })),
      inconsistencias: this._operacoesExternasRecuperacao.inconsistencias.map((item) => ({ ...item })),
      pendencias: this._operacoesExternasRecuperacao.pendencias.map((item) => ({ ...item }))
    };
  }

  _respostaTravaResultadoTardio() {
    const trava = this.obterTravaResultadoTardio();
    let mensagem = 'Existe transação TEF pendente — nova autorização bloqueada';
    if (trava) {
      mensagem = trava.estado === ESTADOS_TRAVA_RESULTADO_TARDIO.AGUARDANDO_RESULTADO
        ? `Transação TEF ${trava.transacaoId} ainda em execução — nova autorização bloqueada`
        : `Transação TEF ${trava.transacaoId} aguarda reconciliação — nova autorização bloqueada`;
    }
    return {
      sucesso: false,
      status: tefContrato.STATUS.PENDENTE,
      codigo: 'TEF_RESULTADO_PENDENTE',
      mensagem,
      tipo_erro: 'conflito',
      transacaoId: null,
      transacao_pendente_id: trava ? trava.transacaoId : null,
      trava,
      retryAllowed: false,
      retryReason: 'TEF_LATE_RESULT_PENDING_NO_NEW_AUTHORIZATION'
    };
  }

  _respostaAutorizacaoEmCurso() {
    return {
      sucesso: false,
      status: tefContrato.STATUS.ERRO,
      codigo: 'TEF_AUTORIZACAO_EM_ANDAMENTO',
      mensagem: 'Outra autorização TEF está em andamento — nova autorização não enviada',
      tipo_erro: 'conflito',
      transacaoId: null,
      retryAllowed: false,
      retryReason: 'TEF_AUTHORIZATION_IN_PROGRESS_NO_NEW_AUTHORIZATION'
    };
  }

  _respostaSemRecuperacao(error) {
    return {
      sucesso: false,
      status: tefContrato.STATUS.ERRO,
      codigo: 'TEF_RECUPERACAO_PENDENCIAS_FALHOU',
      mensagem: `Não foi possível verificar transações TEF pendentes: ${error.message}`,
      tipo_erro: 'pre_condicao',
      transacaoId: null,
      retryAllowed: false,
      retryReason: 'TEF_PENDING_CHECK_FAILED_NO_NEW_AUTHORIZATION'
    };
  }

  /**
   * Desfecho de uma autorização que terminou depois do timeout operacional.
   * 03/04/09 tardio → negado e lock liberado; 00 tardio, 08, A0, A1, 99 ou erro
   * → linha permanece pendente e o lock só é liberado por reconciliarResultadoTardio.
   */
  async _obterTransacaoPersistida(transacaoId) {
    return new Promise((resolve, reject) => {
      repository.obterTransacaoPorId(transacaoId, (error, linha) => {
        if (error) return reject(error);
        resolve(linha || null);
      });
    });
  }

  async _atualizarTransacaoPersistida(transacaoId, dados, condicoes) {
    return this._gravar((pronto) => {
      repository.atualizarTransacao(
        transacaoId,
        dados,
        (error, resultado) => pronto(error, resultado),
        condicoes
      );
    });
  }

  async _registrarResultadoTardio(transacaoId, provedor, operacao, retornoBruto) {
    const decisao = decidirResultadoTardio(retornoBruto);
    const { aplicarResultadoTardio } = require('./tefMaquinaEstadosFinanceira');
    let aplicacaoTardia = null;
    try {
      const linhaPrevia = await this._obterTransacaoPersistida(transacaoId);
      exigirPayloadFinanceiroLegivel(linhaPrevia, '_registrarResultadoTardio');
      const payloadPrevio = lerPayloadTransacao(linhaPrevia);
      if (ehMarcadorLeituraIndecifravel(payloadPrevio)) {
        throw Object.assign(new Error('Payload TEF indecifrável'), {
          code: CODIGO_PAYLOAD_INDECIFRAVEL
        });
      }
      aplicacaoTardia = aplicarResultadoTardio({
        ...linhaPrevia,
        payload_retorno: payloadPrevio
      }, {
        transacaoId,
        codigo: retornoBruto.codigo,
        nsu: retornoBruto.nsu,
        autorizacao: retornoBruto.autorizacao,
        codigo_transacao: retornoBruto.codigo_transacao
      });
      if (aplicacaoTardia.idempotente) return decisao;
    } catch (error) {
      if (error.code === 'TEF_TRANSICAO_PROIBIDA' || error.code === 'TEF_RESULTADO_TARDIO_CORRELACAO' || error.code === 'TEF_RESULTADO_TARDIO_INCOMPLETO') {
        throw error;
      }
    }
    const status = decisao.releaseLock ? tefContrato.STATUS.NEGADO : tefContrato.STATUS.PENDENTE;
    const retorno = tefContrato.criarRespostaAutorizacao({
      sucesso: false,
      status,
      nsu: retornoBruto.nsu,
      autorizacao: retornoBruto.autorizacao,
      cnpj_credenciadora: retornoBruto.cnpj_credenciadora,
      provedor,
      adquirente: retornoBruto.adquirente,
      bandeira: retornoBruto.bandeira,
      comprovanteCliente: retornoBruto.comprovanteCliente || retornoBruto.comprovante_cliente,
      comprovanteLoja: retornoBruto.comprovanteLoja || retornoBruto.comprovante_estabelecimento,
      transacaoId: String(transacaoId),
      codigo: retornoBruto.codigo,
      mensagem: retornoBruto.mensagem,
      payloadRetorno: retornoBruto.payloadRetorno || retornoBruto.payload_retorno,
      modo: retornoBruto.modo,
      financialState: decisao.financialState,
      protocolState: retornoBruto.estado || decisao.state,
      retryAllowed: false,
      retryReason: decisao.retryReason
    });
    const resultadoTardio = {
      codigo: decisao.resultCode || null,
      financialState: decisao.financialState,
      estadoMaquina: aplicacaoTardia?.estado || decisao.estadoMaquina || null,
      sequencia: aplicacaoTardia?.sequencia || 1,
      correlacao: String(transacaoId),
      resolution: decisao.resolution,
      reconciliationRequired: decisao.reconciliationRequired,
      recebidoEm: new Date().toISOString()
    };
    const persistencia = tefContrato.paraPersistencia(retorno);
    const payloadPersistido = persistencia.payload_retorno;
    const id = String(transacaoId);
    this._emExecucao.delete(id);
    this._definirPendencia(id, {
      provedor,
      operacao,
      estado: ESTADOS_TRAVA_RESULTADO_TARDIO.RECONCILIACAO_PENDENTE,
      financialState: decisao.financialState,
      codigo: decisao.resultCode || null,
      resultadoTardio
    });

    // MRT-14 — ler payload atual e preservar identidadeAdapter antes do rewrite
    try {
      const linhaAnterior = await this._obterTransacaoPersistida(transacaoId);
      if (!linhaAnterior || linhaAnterior.status !== tefContrato.STATUS.PENDENTE) {
        const error = new Error('Transação pendente ausente ou alterada antes da gravação do resultado tardio');
        error.code = 'TEF_RESULTADO_TARDIO_PERSISTENCIA_DIVERGENTE';
        throw error;
      }
      const identidadeAnterior = identidadeTransacaoPersistida(linhaAnterior);
      const anterior = lerPayloadTransacao(linhaAnterior);
      const payloadNovo = mesclarPayloadPreservandoIdentidade(
        {
          ...(payloadPersistido && typeof payloadPersistido === 'object'
            ? payloadPersistido
            : { resposta: payloadPersistido }),
          resultadoTardio
        },
        anterior
      );
      await this._gravar(() => repository.atualizarTransacaoComLog(transacaoId, {
        ...persistencia,
        payload_retorno: payloadNovo
      }, {
        statusEsperado: tefContrato.STATUS.PENDENTE,
        payloadEsperado: linhaAnterior.payload_retorno_criptografado,
        exigirUmaLinha: true
      }, [{
        tipo: 'RESULTADO_TARDIO',
        mensagem: retorno.mensagem,
        payload: {
          ...montarLogDecisao({
            transactionId: transacaoId,
            provider: provedor,
            operation: operacao,
            decision: decisao
          }),
          resolution: decisao.resolution,
          reconciliationRequired: decisao.reconciliationRequired
        }
      }]));
      const linhaGravada = await this._obterTransacaoPersistida(transacaoId);
      const identidadeGravada = identidadeTransacaoPersistida(linhaGravada);
      if (!linhaGravada
        || linhaGravada.status !== status
        || JSON.stringify(identidadeGravada) !== JSON.stringify(identidadeAnterior)
        || linhaGravada.payload_retorno?.resultadoTardio?.financialState !== decisao.financialState
        || String(linhaGravada.payload_retorno?.resultadoTardio?.codigo || '')
          !== String(resultadoTardio.codigo || '')) {
        const error = new Error('Resultado tardio não foi confirmado pela leitura integral do registro TEF');
        error.code = 'TEF_RESULTADO_TARDIO_PERSISTENCIA_DIVERGENTE';
        throw error;
      }
    } catch (error) {
      repository.registrarLog(transacaoId, 'ERRO_RESULTADO_TARDIO', error.message, { error: error.message });
      throw error;
    }

    if (decisao.releaseLock) {
      this._pendencias.delete(id);
    }
    return decisao;
  }

  /**
   * Reconciliação explícita (operador) de transação com resultado tardio.
   * Só depois do desfecho da chamada nativa; nunca envia nova autorização.
   * @param {{financialState: 'CONFIRMED_SUCCESS'|'CONFIRMED_DENIED'|'CANCELLED'|'INEXISTENT', usuario: string, observacao: string}} dados
   */
  async reconciliarResultadoTardio(transacaoId, dados = {}) {
    this._exigirConfiguracaoCriptografica();
    const id = String(transacaoId);
    const trava = this._pendencias.get(id);
    const falhar = (code, message) => {
      const error = new Error(message);
      error.code = code;
      throw error;
    };
    if (!trava) {
      falhar('TEF_RECONCILIACAO_SEM_TRAVA', `Transação ${transacaoId} não possui resultado tardio pendente`);
    }
    if (trava.estado !== ESTADOS_TRAVA_RESULTADO_TARDIO.RECONCILIACAO_PENDENTE) {
      falhar('TEF_RECONCILIACAO_PREMATURA', `Transação ${transacaoId} ainda em execução no TEF — reconciliação somente após o desfecho`);
    }
    const status = STATUS_POR_RECONCILIACAO[dados.financialState];
    if (!status) {
      falhar('TEF_RECONCILIACAO_INVALIDA', `Estado de reconciliação inválido: ${dados.financialState}`);
    }
    if (!String(dados.usuario || '').trim() || !String(dados.observacao || '').trim()) {
      falhar('TEF_RECONCILIACAO_INVALIDA', 'Reconciliação exige usuário e observação');
    }
    if (dados.confirmacao_explicita !== true) {
      falhar('TEF_RECONCILIACAO_SEM_CONFIRMACAO', 'Reconciliação exige confirmação explícita');
    }

    const linhaAnterior = await this._obterTransacaoPersistida(transacaoId);
    if (!linhaAnterior) falhar('TEF_RECONCILIACAO_SEM_TRAVA', `Transação ${transacaoId} não existe na persistência`);
    try {
      exigirPayloadFinanceiroLegivel(linhaAnterior, 'reconciliarResultadoTardio');
    } catch (erroIntegridade) {
      falhar(
        erroIntegridade.code || CODIGO_PAYLOAD_INDECIFRAVEL,
        erroIntegridade.message
      );
    }
    const identidade = identidadeTransacaoPersistida(linhaAnterior);
    const reconciliacaoAnterior = linhaAnterior.payload_retorno?.reconciliacao;
    if (reconciliacaoAnterior) {
      const dadosPersistidos = {
        financialState: reconciliacaoAnterior.financialState,
        usuario: reconciliacaoAnterior.usuario,
        observacao: reconciliacaoAnterior.observacao
      };
      if (dadosPersistidos.financialState !== dados.financialState
        || dadosPersistidos.usuario !== String(dados.usuario)
        || dadosPersistidos.observacao !== String(dados.observacao)) {
        falhar('TEF_RECONCILIACAO_CONCORRENTE', 'Outra reconciliação já foi persistida para esta identidade');
      }
      validarRegistroReconciliacao(linhaAnterior, dadosPersistidos, linhaAnterior.status);
      if (![tefContrato.STATUS.PENDENTE, status].includes(linhaAnterior.status)) {
        falhar('TEF_RECONCILIACAO_STATUS_DIVERGENTE', 'Status persistido incompatível com a reconciliação solicitada');
      }
      if (dados.adiarPersistencia !== true) {
        await registrarLogPersistido(
          transacaoId,
          'RECONCILIACAO_RESULTADO_TARDIO',
          `Reconciliação como ${dados.financialState}`,
          {
            transactionId: identidade.transactionId,
            operation_id: identidade.operation_id,
            idempotency_key: identidade.idempotency_key,
            fingerprint: identidade.fingerprint,
            financialState: dados.financialState,
            usuario: String(dados.usuario),
            retryAllowed: false
          }
        );
      }
      trava.reconciliacao = reconciliacaoAnterior;
      return {
        transacaoId: id,
        status,
        financialState: dados.financialState,
        travaLiberada: false,
        persistenciaValidada: true,
        jaConcluida: linhaAnterior.status === status,
        identidade
      };
    }

    if (linhaAnterior.status !== tefContrato.STATUS.PENDENTE) {
      falhar('TEF_RECONCILIACAO_STATUS_DIVERGENTE', 'A transação não está pendente na persistência');
    }
    const reconciliacao = {
      transactionId: identidade.transactionId,
      operation_id: identidade.operation_id,
      idempotency_key: identidade.idempotency_key,
      fingerprint: identidade.fingerprint,
      financialState: dados.financialState,
      resultStatus: status,
      usuario: String(dados.usuario),
      observacao: String(dados.observacao),
      confirmacao_explicita: true,
      em: new Date().toISOString()
    };
    const payloadNovo = mesclarPayloadPreservandoIdentidade({
      reconciliacao
    }, lerPayloadTransacao(linhaAnterior));
    if (dados.adiarPersistencia === true) {
      return {
        transacaoId: id,
        status,
        financialState: dados.financialState,
        travaLiberada: false,
        persistenciaValidada: false,
        persistenciaAdiada: true,
        identidade,
        reconciliacaoProposta: reconciliacao,
        payloadProposto: payloadNovo
      };
    }
    await this._gravar(() => repository.atualizarTransacaoComLog(transacaoId, {
      status: tefContrato.STATUS.PENDENTE,
      payload_retorno: payloadNovo
    }, {
      statusEsperado: tefContrato.STATUS.PENDENTE,
      payloadEsperado: linhaAnterior.payload_retorno_criptografado,
      exigirUmaLinha: true
    }, [{
      tipo: 'RECONCILIACAO_RESULTADO_TARDIO',
      mensagem: `Reconciliado como ${dados.financialState}`,
      payload: {
        transactionId: identidade.transactionId,
        operation_id: identidade.operation_id,
        idempotency_key: identidade.idempotency_key,
        fingerprint: identidade.fingerprint,
        financialState: dados.financialState,
        resultadoTardio: trava.resultadoTardio,
        usuario: String(dados.usuario),
        retryAllowed: false
      }
    }]));
    const linhaGravada = await this._obterTransacaoPersistida(transacaoId);
    const validado = validarRegistroReconciliacao(
      linhaGravada,
      { financialState: dados.financialState, usuario: String(dados.usuario), observacao: String(dados.observacao) },
      tefContrato.STATUS.PENDENTE
    );
    trava.reconciliacao = validado.reconciliacao;
    return {
      transacaoId: id,
      status,
      financialState: dados.financialState,
      travaLiberada: false,
      persistenciaValidada: true,
      identidade: validado.identidade
    };
  }

  async reconciliarNativeHost(transacaoId, dados = {}, resultado = {}) {
    this._exigirConfiguracaoCriptografica();
    await this._aguardarEscritas();
    const id = String(transacaoId);
    const statusFinal = STATUS_POR_RECONCILIACAO[dados.financialState];
    if (!statusFinal
      || resultado.transacaoId !== id
      || resultado.status !== statusFinal
      || resultado.financialState !== dados.financialState
      || resultado.travaLiberada !== false) {
      const error = new Error('Dados da reconciliação não correspondem ao resultado validado pelo TefManager');
      error.code = 'TEF_RECONCILIACAO_RESULTADO_INVALIDO';
      throw error;
    }
    if (!this._pendencias.has(id)) {
      const error = new Error('Trava financeira ausente; reconciliação NativeHost recusada');
      error.code = 'TEF_RECONCILIACAO_SEM_TRAVA';
      throw error;
    }
    this._liberacoesBootstrapPendentes.add(id);

    const cliente = this._nativeHostClient;
    let linha = await this._obterTransacaoPersistida(transacaoId);
    if (resultado.persistenciaAdiada === true && linha?.status !== statusFinal) {
      if (typeof cliente.atualizarBootstrapSeguranca !== 'function') {
        const error = new Error('NativeHost sem atualização de bootstrap para a identidade persistida');
        error.code = 'TEF_NATIVE_HOST_BOOTSTRAP_FALHOU';
        throw error;
      }
      // TEF-21: bootstrap prévio exige host READY; preparar antes (host frio / sem CRT).
      if (typeof cliente.prepararHostParaReconciliacao === 'function') {
        const hostPrevio = await cliente.prepararHostParaReconciliacao(id);
        if (!hostPrevio?.sucesso || !hostPrevio.hostSessionId) {
          const error = new Error(
            hostPrevio?.mensagem || 'NativeHost indisponível para bootstrap pré-reconciliação'
          );
          error.code = hostPrevio?.codigo || 'TEF_NATIVE_HOST_INDISPONIVEL';
          throw error;
        }
      }
      const bootstrapPrevio = await cliente.atualizarBootstrapSeguranca();
      if (!bootstrapPrevio?.sucesso) {
        const error = new Error(
          bootstrapPrevio?.mensagem
            || (bootstrapPrevio?.codigo === 'HOST_BUSY'
              ? 'NativeHost ocupado ou não READY durante bootstrap pré-reconciliação'
              : 'Bootstrap não reconheceu a identidade persistida')
        );
        error.code = bootstrapPrevio?.codigo || 'TEF_NATIVE_HOST_BOOTSTRAP_FALHOU';
        throw error;
      }
    }
    if (linha?.status === statusFinal) {
      const registroFinal = validarRegistroReconciliacao(
        linha,
        { financialState: dados.financialState, usuario: String(dados.usuario), observacao: String(dados.observacao) },
        statusFinal
      );
      const eventosReconciliacao = await new Promise((resolve, reject) => {
        repository.listarEvidenciasReconciliacao((error, rows) =>
          (error ? reject(error) : resolve(rows || [])));
      });
      validarParEvidenciasReconciliacao(
        linha,
        registroFinal.reconciliacao,
        registroFinal.identidade,
        eventosReconciliacao
      );
      await this.recarregarPendencias();
      const travaAtual = this._pendencias.get(id);
      if (travaAtual?.reconciliacaoPersistenciaIncompleta === true) {
        const error = new Error('Evidência persistida não permite concluir o bootstrap de segurança');
        error.code = 'TEF_RECONCILIACAO_PERSISTENCIA_DIVERGENTE';
        throw error;
      }
      const bootstrapAtualizado = await cliente.atualizarBootstrapSeguranca();
      if (!bootstrapAtualizado?.sucesso) {
        const error = new Error(bootstrapAtualizado?.mensagem || 'NativeHost não confirmou o bootstrap pós-persistência');
        error.code = bootstrapAtualizado?.codigo || 'TEF_NATIVE_HOST_BOOTSTRAP_FALHOU';
        throw error;
      }
      this._liberacoesBootstrapPendentes.delete(id);
      this._pendencias.delete(id);
      return {
        ...resultado,
        persistenciaValidada: true,
        travaLiberada: true
      };
    }

    const linhaParaHost = linha?.payload_retorno?.reconciliacao
      ? linha
      : { ...linha, payload_retorno: resultado.payloadProposto };
    const registroValidado = validarRegistroReconciliacao(
      linhaParaHost,
      { financialState: dados.financialState, usuario: String(dados.usuario), observacao: String(dados.observacao) },
      tefContrato.STATUS.PENDENTE
    );
    cliente.marcarReconciliacaoPendente(id);
    const hostPreparado = await cliente.prepararHostParaReconciliacao(id);
    if (!hostPreparado?.sucesso || !hostPreparado.hostSessionId) {
      const error = new Error('NativeHost indisponível; trava financeira permanece ativa');
      error.code = hostPreparado?.codigo || 'TEF_NATIVE_HOST_INDISPONIVEL';
      throw error;
    }

    const autorizacaoRelease = assinarAutorizacaoReconciliacao(
      linha,
      registroValidado,
      hostPreparado.hostSessionId,
      'release'
    );
    const operacaoRelease = await tefExternalOperationGuard.iniciar(
      transacaoId,
      'reconciliacaoNativeHost',
      {
        statusEsperado: tefContrato.STATUS.PENDENTE,
        evento: {
          tipo: 'TEF_RECONCILIACAO_RELEASE_INICIADO',
          mensagem: 'RELEASE NativeHost reservado antes da chamada externa'
        },
        detalhes: {
          financialState: dados.financialState,
          hostSessionId: String(hostPreparado.hostSessionId)
        }
      }
    );
    linha = operacaoRelease.transaction;
    let liberacao;
    try {
      liberacao = await cliente.reconciliarTransacao(id, autorizacaoRelease);
    } catch (releaseError) {
      try {
        await tefExternalOperationGuard.transicionar(
          transacaoId,
          'reconciliacaoNativeHost',
          operacaoRelease.operationId,
          {
            state: 'UNKNOWN',
            dados: {
              errorCode: releaseError.code || null,
              errorMessage: releaseError.message
            },
            evento: {
              tipo: 'TEF_RECONCILIACAO_RELEASE_UNKNOWN',
              mensagem: 'RELEASE NativeHost sem confirmação persistível',
              payload: {
                financialState: dados.financialState,
                errorCode: releaseError.code || null,
                errorMessage: releaseError.message
              }
            }
          }
        );
      } catch (persistError) {
        releaseError.tefOutcomePersistenceError = persistError;
        console.error('Não foi possível registrar o resultado desconhecido do RELEASE TEF:', persistError);
      }
      throw releaseError;
    }
    if (!liberacao?.sucesso || String(liberacao.transactionId || '') !== id) {
      const error = new Error(liberacao?.mensagem || 'NativeHost não confirmou a liberação autorizada');
      error.code = liberacao?.codigo || 'TEF_NATIVE_HOST_RECONCILIACAO_FALHOU';
      try {
        await tefExternalOperationGuard.transicionar(
          transacaoId,
          'reconciliacaoNativeHost',
          operacaoRelease.operationId,
          {
            state: 'UNKNOWN',
            dados: { errorCode: error.code, errorMessage: error.message },
            evento: {
              tipo: 'TEF_RECONCILIACAO_RELEASE_UNKNOWN',
              mensagem: 'RELEASE NativeHost retornou sem confirmação válida',
              payload: {
                financialState: dados.financialState,
                transactionId: liberacao?.transactionId || null,
                errorCode: error.code
              }
            }
          }
        );
      } catch (persistError) {
        error.tefOutcomePersistenceError = persistError;
        console.error('Não foi possível registrar o resultado desconhecido do RELEASE TEF:', persistError);
      }
      throw error;
    }

    if (resultado.persistenciaAdiada === true && !linha?.payload_retorno?.reconciliacao) {
      const payloadProposto = {
        ...(resultado.payloadProposto || {}),
        tefExternalOperations: linha.payload_retorno?.tefExternalOperations
      };
      await this._gravar(() => repository.atualizarTransacaoComLog(transacaoId, {
        status: tefContrato.STATUS.PENDENTE,
        payload_retorno: payloadProposto
      }, {
        statusEsperado: tefContrato.STATUS.PENDENTE,
        payloadEsperado: linha.payload_retorno_criptografado,
        exigirUmaLinha: true
      }, [{
        tipo: 'RECONCILIACAO_RESULTADO_TARDIO',
        mensagem: `Reconciliado como ${dados.financialState}`,
        payload: {
          transactionId: registroValidado.identidade.transactionId,
          operation_id: registroValidado.identidade.operation_id,
          idempotency_key: registroValidado.identidade.idempotency_key,
          fingerprint: registroValidado.identidade.fingerprint,
          financialState: dados.financialState,
          usuario: String(dados.usuario),
          retryAllowed: false
        }
      }]));
      linha = await this._obterTransacaoPersistida(transacaoId);
    }

    const claimsLiberacao = criarClaimsEvidencia({
      eventType: EVENTO_LIBERACAO,
      identidade: registroValidado.identidade,
      financialState: dados.financialState,
      resultStatus: statusFinal,
      usuario: String(dados.usuario)
    });
    const evidenciaLiberacao = assinarEvidencia(claimsLiberacao);
    await this._gravar(() => tefExternalOperationGuard.transicionar(
      transacaoId,
      'reconciliacaoNativeHost',
      operacaoRelease.operationId,
      {
        state: 'RELEASE_PERSISTED',
        status: statusFinal,
        dados: {
          financialState: dados.financialState,
          releaseEvidenceId: claimsLiberacao.evidenceId
        },
        evento: {
          tipo: EVENTO_LIBERACAO,
          mensagem: 'Evidência assinada de RELEASE persistido; COMMIT pendente',
          payload: evidenciaLiberacao
        }
      }
    ));
    const linhaFinal = await this._obterTransacaoPersistida(transacaoId);
    const registroFinal = validarRegistroReconciliacao(
      linhaFinal,
      { financialState: dados.financialState, usuario: String(dados.usuario), observacao: String(dados.observacao) },
      statusFinal
    );

    const autorizacaoCommit = assinarAutorizacaoReconciliacao(
      linhaFinal,
      registroFinal,
      hostPreparado.hostSessionId,
      'commit'
    );
    const confirmado = cliente.confirmarReconciliacaoPersistida(autorizacaoCommit);
    if (!confirmado?.sucesso || String(confirmado.transactionId || '') !== id) {
      const error = new Error('Persistência final confirmada, mas o marcador local não foi liberado');
      error.code = confirmado?.codigo || 'TEF_NATIVE_HOST_COMMIT_FALHOU';
      throw error;
    }
    const claimsCommit = criarClaimsEvidencia({
      eventType: EVENTO_COMMIT,
      identidade: registroFinal.identidade,
      financialState: dados.financialState,
      resultStatus: statusFinal,
      usuario: String(dados.usuario),
      releaseEvidenceId: claimsLiberacao.evidenceId,
      releaseTimestamp: claimsLiberacao.timestamp
    });
    const evidenciaCommit = assinarEvidencia(claimsCommit);
    await tefExternalOperationGuard.transicionar(
      transacaoId,
      'reconciliacaoNativeHost',
      operacaoRelease.operationId,
      {
        estadoAnterior: 'RELEASE_PERSISTED',
        state: 'COMMITTED',
        status: statusFinal,
        dados: {
          financialState: dados.financialState,
          commitEvidenceId: claimsCommit.evidenceId
        },
        evento: {
          tipo: EVENTO_COMMIT,
          mensagem: 'Evidência assinada de COMMIT confirmado',
          payload: evidenciaCommit
        }
      }
    );

    const bootstrapAtualizado = await cliente.atualizarBootstrapSeguranca();
    if (!bootstrapAtualizado?.sucesso) {
      const error = new Error(bootstrapAtualizado?.mensagem || 'NativeHost não confirmou o bootstrap pós-persistência');
      error.code = bootstrapAtualizado?.codigo || 'TEF_NATIVE_HOST_BOOTSTRAP_FALHOU';
      throw error;
    }

    this._liberacoesBootstrapPendentes.delete(id);
    this._pendencias.delete(id);
    return {
      ...liberacao,
      persistenciaValidada: true,
      travaLiberada: true
    };
  }

  async _verificarIdempotencia(idempotencyKey) {
    return new Promise((resolve, reject) => {
      const db = require('../../database');

      db.get(`
        SELECT id, status, criado_em
        FROM tef_transacoes
        WHERE idempotency_key = ?
        ORDER BY criado_em DESC
        LIMIT 1
      `, [idempotencyKey], (err, row) => {
        if (err) return reject(err);
        resolve(row || null);
      });
    });
  }

  async _buscarPorIdempotencyKey(idempotencyKey) {
    return new Promise((resolve, reject) => {
      const db = require('../../database');

      db.get(`
        SELECT id, status, criado_em
        FROM tef_transacoes
        WHERE idempotency_key = ?
      `, [idempotencyKey], (err, row) => {
        if (err) return reject(err);
        resolve(row || null);
      });
    });
  }

  async _buscarTransacaoCompleta(transacaoId) {
    return new Promise((resolve, reject) => {
      const db = require('../../database');
      db.get('SELECT * FROM tef_transacoes WHERE id = ?', [transacaoId], (err, row) => {
        if (err) return reject(err);
        // MRT-14 — hidratar payload criptografado para o ciclo pós-reinício
        resolve(hidratarTransacaoParaCiclo(row));
      });
    });
  }

  /**
   * MRT-22 — Continuidade CRT (COLETA/OPCAO). Mesma transação e idempotency_key.
   * Não chama TX_START. Não cria nova cobrança.
   */
  async continuarAutorizacao(dados = {}) {
    if (!this._configuracaoCriptografica.disponivel) {
      return this._resultadoCriptografiaIndisponivel();
    }
    const transacaoId = dados.transacao_id || dados.transacaoId;
    if (transacaoId == null || String(transacaoId).trim() === '') {
      return {
        sucesso: false,
        codigo: 'TEF_CONTINUIDADE_SEM_TRANSACAO',
        mensagem: 'transacao_id obrigatório para continuidade CRT',
        retryAllowed: false
      };
    }

    const db = require('../../database');
    const transacao = await new Promise((resolve, reject) => {
      db.get('SELECT * FROM tef_transacoes WHERE id = ?', [transacaoId], (err, row) => {
        if (err) reject(err);
        else resolve(row || null);
      });
    });

    if (!transacao) {
      return {
        sucesso: false,
        codigo: 'TEF_TRANSACAO_NAO_ENCONTRADA',
        mensagem: 'Transação TEF não encontrada para continuidade',
        retryAllowed: false
      };
    }

    if (String(transacao.status || '').toLowerCase() !== tefContrato.STATUS.PENDENTE
      && String(transacao.status || '').toLowerCase() !== 'pendente') {
      return {
        sucesso: false,
        codigo: 'TEF_CONTINUIDADE_STATUS_INVALIDO',
        mensagem: `Continuidade só para status pendente; atual=${transacao.status}`,
        retryAllowed: false,
        status: transacao.status
      };
    }

    if (dados.idempotency_key && transacao.idempotency_key
      && String(dados.idempotency_key) !== String(transacao.idempotency_key)) {
      return {
        sucesso: false,
        codigo: 'TEF_IDEMPOTENCY_DIVERGENTE',
        mensagem: 'idempotency_key diverge da transação em continuidade — nova chave/cobrança proibida',
        retryAllowed: false
      };
    }

    if (this._continuidadeCrt
      && String(this._continuidadeCrt.transacaoId) !== String(transacaoId)) {
      return {
        sucesso: false,
        codigo: 'TEF_CRT_CONTINUIDADE_ATIVA',
        mensagem: `Outra continuidade CRT ativa (${this._continuidadeCrt.transacaoId})`,
        retryAllowed: false,
        requerContinuacao: true
      };
    }

    const validacaoHost = this._validarSessaoNativeHostContinuidade(this._continuidadeCrt?.sessaoHost);
    if (!validacaoHost.ok) {
      return {
        sucesso: false,
        status: tefContrato.STATUS.PENDENTE,
        codigo: validacaoHost.codigo,
        mensagem: validacaoHost.mensagem,
        retryAllowed: false,
        inconclusivo: true,
        reconciliacaoObrigatoria: true,
        transacao_id: Number(transacaoId) || transacaoId,
        transacaoId: String(transacaoId),
        idempotency_key: dados.idempotency_key || transacao.idempotency_key || null
      };
    }

    let financialStateConhecido = null;
    try {
      // MRT-23 — recria o wrapper adapter, mas força o mesmo DestaxaNativeHostClient
      // compartilhado (sessão nativa vive no processo host, não no objeto adapter).
      const { obterClienteCompartilhado } = require('./destaxa/DestaxaNativeHostClient');
      const cicloAdapter = await obterAdapterDaTransacao(transacao, {
        adapterOpcoes: {
          executionMode: 'native-host',
          hostClient: obterClienteCompartilhado()
        }
      });
      const adapter = cicloAdapter.adapter;
      if (typeof adapter.continuarPagamento !== 'function') {
        return {
          sucesso: false,
          codigo: 'TEF_CONTINUIDADE_NAO_SUPORTADA',
          mensagem: `Adapter ${adapter.nome || '?'} não implementa continuarPagamento`,
          retryAllowed: false
        };
      }

      // MRT-39.1 — enriquecer continuidade a partir do payload persistido (99/OPCAO)
      if (ehPayloadIndecifravel(transacao)) {
        return {
          sucesso: false,
          status: tefContrato.STATUS.PENDENTE,
          codigo: CODIGO_PAYLOAD_INDECIFRAVEL,
          mensagem: 'Continuidade recusada: payload TEF indecifrável',
          retryAllowed: false,
          financialState: FINANCIAL_STATES.UNKNOWN
        };
      }
      const payloadAnterior = lerPayloadTransacao(transacao);
      if (ehMarcadorLeituraIndecifravel(payloadAnterior)) {
        return {
          sucesso: false,
          status: tefContrato.STATUS.PENDENTE,
          codigo: CODIGO_PAYLOAD_INDECIFRAVEL,
          mensagem: 'Continuidade recusada: payload TEF indecifrável',
          retryAllowed: false,
          financialState: FINANCIAL_STATES.UNKNOWN
        };
      }
      const contPersistida = payloadAnterior.continuidade
        && typeof payloadAnterior.continuidade === 'object'
        ? payloadAnterior.continuidade
        : {};
      const sol99 = contPersistida.solicitacao99 && typeof contPersistida.solicitacao99 === 'object'
        ? contPersistida.solicitacao99
        : {};
      const {
        normalizarAcaoContinuidade,
        normalizarTimestampSolicitacao99
      } = require('./destaxa/destaxaContinuidadeContrato');
      const solicitadaEmPersistida = normalizarTimestampSolicitacao99(sol99.solicitadaEm);
      const solicitadaEmInformada = normalizarTimestampSolicitacao99(dados.solicitadaEm);
      if (!solicitadaEmPersistida
        || !solicitadaEmInformada
        || solicitadaEmInformada !== solicitadaEmPersistida) {
        return {
          sucesso: false,
          status: tefContrato.STATUS.PENDENTE,
          codigo: 'DESTAXA_CONTINUIDADE_IDENTIDADE_DIVERGENTE',
          mensagem: 'Continuidade recusada: timestamp original ausente ou divergente da solicitação 99 persistida',
          retryAllowed: false,
          inconclusivo: true,
          financialState: 'UNKNOWN',
          reconciliacaoObrigatoria: true,
          transactionAttempted: false,
          transacao_id: Number(transacaoId) || transacaoId,
          transacaoId: String(transacaoId)
        };
      }
      if (dados.acao
        && JSON.stringify(normalizarAcaoContinuidade(dados.acao))
          !== JSON.stringify(normalizarAcaoContinuidade(sol99.acao || contPersistida.acao))) {
        return {
          sucesso: false,
          status: tefContrato.STATUS.PENDENTE,
          codigo: 'DESTAXA_CONTINUIDADE_IDENTIDADE_DIVERGENTE',
          mensagem: 'Continuidade recusada: ação diverge da solicitação 99 persistida',
          retryAllowed: false,
          inconclusivo: true,
          financialState: 'UNKNOWN',
          reconciliacaoObrigatoria: true,
          transactionAttempted: false,
          transacao_id: Number(transacaoId) || transacaoId,
          transacaoId: String(transacaoId)
        };
      }
      if (this._emExecucao.has(String(transacaoId))) {
        return {
          sucesso: false,
          status: tefContrato.STATUS.PENDENTE,
          codigo: 'TEF_CONTINUIDADE_EM_EXECUCAO',
          mensagem: 'A transação já possui uma operação TEF em execução',
          retryAllowed: false,
          transactionAttempted: false,
          transacao_id: Number(transacaoId) || transacaoId
        };
      }
      this._emExecucao.add(String(transacaoId));
      let retornoBruto;
      try {
        retornoBruto = await this._nativeHostIntent.run({
          transactionId: String(transacaoId),
          allowedOperations: ['TX_CONTINUE', 'TX_FINALIZE']
        }, () => adapter.continuarPagamento({
          ...dados,
          transacao_id: Number(transacaoId) || transacaoId,
          venda_id: dados.venda_id != null ? dados.venda_id : transacao.venda_id,
          acao: dados.acao || sol99.acao || contPersistida.acao || null,
          solicitadaEm: solicitadaEmInformada,
          idempotency_key: dados.idempotency_key || transacao.idempotency_key || null,
          idempotency_key_persistida: transacao.idempotency_key || null,
          exigirRespostaPersistida: contPersistida.estado === 'RESPONDIDA',
          identidadePersistida: {
            transactionId: String(transacao.id),
            operation_id: payloadAnterior.persistencia?.operation_id
              || transacao.codigo_transacao
              || null,
            idempotency_key: transacao.idempotency_key
              || payloadAnterior.persistencia?.idempotency_key
              || null,
            fingerprint: payloadAnterior.persistencia?.fingerprint || null
          }
        }));
      } finally {
        this._emExecucao.delete(String(transacaoId));
      }

      const decisaoFinanceira = classificarResultadoFinanceiro(retornoBruto);
      if (resultadoTimeoutDestaxaSemCaptura(retornoBruto)
        || timeoutLeituraQrPixSemCaptura(retornoBruto, transacao.tipo)) {
        retornoBruto.status = tefContrato.STATUS.NAO_REALIZADA;
      }
      promoverCapturaDestaxa(retornoBruto);
      const retorno = tefContrato.criarRespostaAutorizacao({
        sucesso: retornoBruto.sucesso,
        status: retornoBruto.status,
        nsu: retornoBruto.nsu,
        autorizacao: retornoBruto.autorizacao,
        cnpj_credenciadora: retornoBruto.cnpj_credenciadora,
        provedor: adapter.nome,
        adquirente: retornoBruto.adquirente,
        bandeira: retornoBruto.bandeira,
        comprovanteCliente: retornoBruto.comprovanteCliente || retornoBruto.comprovante_cliente,
        comprovanteLoja: retornoBruto.comprovanteLoja || retornoBruto.comprovante_estabelecimento,
        transacaoId: String(transacaoId),
        codigo: retornoBruto.codigo,
        mensagem: retornoBruto.mensagem,
        payloadRetorno: retornoBruto.payloadRetorno || retornoBruto.payload_retorno,
        modo: retornoBruto.modo,
        financialState: retornoBruto.financialState || decisaoFinanceira.financialState,
        protocolState: retornoBruto.estado || decisaoFinanceira.state,
        retryAllowed: false,
        retryReason: retornoBruto.retryReason || decisaoFinanceira.retryReason
      });
      const parametrosCiclo = retornoBruto.payloadRetorno?.parametros
        || retornoBruto.payload_retorno?.parametros
        || {};
      const abortoTimeoutSemCaptura = resultadoTimeoutDestaxaSemCaptura(retornoBruto)
        || timeoutLeituraQrPixSemCaptura(retornoBruto, transacao.tipo)
        || (
          retornoBruto.inconclusivo === true
          && retornoBruto.requerContinuacao !== true
          && !String(retornoBruto.nsu || '').trim()
          && !String(retornoBruto.autorizacao || '').trim()
          && evidenciarAbortoTimeoutDestaxa(
            parametrosCiclo,
            retornoBruto.payloadRetorno?.codigoDestaxa || retornoBruto.codigo
          )
        );
      if (abortoTimeoutSemCaptura) {
        retorno.status = tefContrato.STATUS.NAO_REALIZADA;
      }
      const persistencia = tefContrato.paraPersistencia(retorno);
      const identidadeAuth = montarIdentidadeAdapterPersistencia(
        {
          provedor: cicloAdapter.provedor,
          registro: cicloAdapter.registro,
          terminalTefId: cicloAdapter.terminalTefId,
          ambiente: cicloAdapter.ambiente,
          fonte: cicloAdapter.fonte
        },
        adapter
      );
      // MRT-39.1 — releitura pós-adapter: DestaxaRealAdapter grava respostas em
      // payload_retorno.continuidade; não sobrescrever o bloco durável.
      const linhaAposAdapter = await new Promise((resolve, reject) => {
        db.get('SELECT * FROM tef_transacoes WHERE id = ?', [transacaoId], (err, row) => {
          if (err) reject(err);
          else resolve(row || null);
        });
      });
      const payloadAposAdapter = lerPayloadTransacao(linhaAposAdapter || transacao);
      financialStateConhecido = retorno.financialState;
      const continuidadeBase = payloadAposAdapter.continuidade
        && typeof payloadAposAdapter.continuidade === 'object'
        ? payloadAposAdapter.continuidade
        : contPersistida;
      const payloadComIdentidade = mesclarPayloadPreservandoIdentidade(
        {
          ...(persistencia.payload_retorno && typeof persistencia.payload_retorno === 'object'
            ? persistencia.payload_retorno
            : { resposta: persistencia.payload_retorno }),
          financialState: retorno.financialState,
          cicloCrt: retornoBruto.cicloCrt || null,
          vinculoVendaPdv: retornoBruto.vinculoVendaPdv || null,
          continuidade: {
            ...continuidadeBase,
            requerContinuacao: retornoBruto.requerContinuacao === true,
            acao: retornoBruto.acao || continuidadeBase.acao || null,
            solicitadaEm: retornoBruto.requerContinuacao === true
              ? retornoBruto.solicitadaEm || null
              : continuidadeBase.solicitadaEm || null
          },
          reconciliacaoObrigatoria: retornoBruto.reconciliacaoObrigatoria === true
        },
        { ...payloadAnterior, ...payloadAposAdapter },
        identidadeAuth
      );
      // TEF-52 — preservar codigo_transacao/operation_id canônico (não trocar por id numérico).
      const {
        codigo_transacao: _codigoTxContinuarIgnorado,
        ...persistenciaContinuarSemCodigoTx
      } = persistencia;
      await this._gravar(() => repository.atualizarTransacaoComLog(transacaoId, {
        venda_id: transacao.venda_id || dados.venda_id || null,
        ...persistenciaContinuarSemCodigoTx,
        payload_retorno: payloadComIdentidade
      }, {
        statusEsperado: tefContrato.STATUS.PENDENTE,
        payloadEsperado: linhaAposAdapter?.payload_retorno,
        exigirUmaLinha: true
      }, [{
        tipo: 'CICLO_CRT_CONTINUE_RETORNO',
        mensagem: retorno.mensagem,
        payload: DataMaskingService.mascararObjeto(retorno)
      }]));

      if (retornoBruto.requerContinuacao === true) {
        await this._persistirSolicitacao99(transacaoId, retornoBruto, {
          idempotency_key: dados.idempotency_key || transacao.idempotency_key,
          venda_id: dados.venda_id != null ? dados.venda_id : transacao.venda_id,
          leaseId: this._continuidadeCrt?.leaseId
            || payloadAposAdapter?.roteamento?.leaseId
            || payloadAnterior?.roteamento?.leaseId
            || null
        });
      }

      const leaseIdContinuidade = this._continuidadeCrt?.leaseId
        || payloadAposAdapter?.roteamento?.leaseId
        || payloadAnterior?.roteamento?.leaseId
        || null;

      if (retornoBruto.requerContinuacao !== true) {
        this._limparContinuidadeCrt(transacaoId);
      }

      if (retornoBruto.inconclusivo === true) {
        this._concluirExecucao(
          transacaoId,
          abortoTimeoutSemCaptura
            ? tefContrato.STATUS.NAO_REALIZADA
            : tefContrato.STATUS.PENDENTE,
          {
            provedor: adapter.nome,
            operacao: 'CRT_CONTINUE',
            financialState: FINANCIAL_STATES.UNKNOWN,
            codigo: retorno.codigo
          }
        );
        // Timeout CRT sem NSU: libera lease (não deixa terminal preso até reinício).
        const semNsuContinue = !String(retorno.nsu || retornoBruto.nsu || '').trim()
          && !String(retorno.autorizacao || retornoBruto.autorizacao || '').trim();
        if (semNsuContinue) {
          this._liberarLeaseAposContinuidadeFinal({
            leaseId: leaseIdContinuidade,
            transacaoId,
            vendaId: dados.venda_id != null ? dados.venda_id : transacao.venda_id,
            resultado: {
              sucesso: false,
              status: tefContrato.STATUS.ERRO,
              inconclusivo: false
            }
          });
          if (String(cicloAdapter.provedor || adapter.nome).toLowerCase().includes('destaxa')) {
            try {
              const {
                restaurarPermitPagamentoPreTxAtomico,
                inspecionarSessaoTef28SomenteLeitura
              } = require('./destaxa/destaxaHomologacaoTef28Ativacao');
              const snap = inspecionarSessaoTef28SomenteLeitura();
              const slots = (snap.sessao && snap.sessao.slots) || {};
              for (const slot of Object.values(slots)) {
                if (Number(slot.vendaId) !== Number(dados.venda_id || transacao.venda_id)) continue;
                if (slot.estado !== 'PAGAMENTO_EM_CURSO') continue;
                if (slot.tefTransacaoId != null) continue;
                restaurarPermitPagamentoPreTxAtomico({
                  slot_id: slot.slotId,
                  motivo: `CONTINUIDADE_TIMEOUT_SEM_NSU:${retorno.codigo || 'TIMEOUT'}`
                });
              }
            } catch (_) { /* best-effort */ }
          }
        }
      } else if (!retornoBruto.requerContinuacao) {
        this._concluirExecucao(transacaoId, retorno.status, {
          provedor: adapter.nome,
          operacao: 'CRT_CONTINUE',
          financialState: retorno.financialState,
          codigo: retorno.codigo
        });
        this._liberarLeaseAposContinuidadeFinal({
          leaseId: leaseIdContinuidade,
          transacaoId,
          vendaId: dados.venda_id != null ? dados.venda_id : transacao.venda_id,
          resultado: {
            sucesso: retorno.sucesso,
            status: retorno.status,
            inconclusivo: retornoBruto.inconclusivo === true
          }
        });
        if (String(cicloAdapter.provedor || adapter.nome).toLowerCase().includes('destaxa')) {
          await this._reconciliarSlotDestaxa(
            dados.venda_id || transacao.venda_id || null,
            transacaoId,
            'continuidade_tef_persistida'
          );
        }
      }

      const api = tefContrato.paraRespostaApi(retorno, transacaoId);
      return {
        ...api,
        requerContinuacao: retornoBruto.requerContinuacao === true,
        acao: retornoBruto.acao || null,
        solicitadaEm: retornoBruto.solicitadaEm || null,
        inconclusivo: retornoBruto.inconclusivo === true,
        reconciliacaoObrigatoria: retornoBruto.reconciliacaoObrigatoria === true,
        cicloCrt: retornoBruto.cicloCrt || null,
        vinculoVendaPdv: retornoBruto.vinculoVendaPdv || null,
        idempotency_key: dados.idempotency_key || transacao.idempotency_key || null,
        retryAllowed: false
      };
    } catch (error) {
      repository.registrarLog(transacaoId, 'CICLO_CRT_CONTINUE_ERRO', error.message, {
        codigo: error.codigo || error.code || null
      });
      return {
        sucesso: false,
        status: tefContrato.STATUS.PENDENTE,
        codigo: error.codigo || error.code || 'TEF_CONTINUIDADE_ERRO',
        mensagem: error.message,
        financialState: financialStateConhecido || FINANCIAL_STATES.UNKNOWN,
        inconclusivo: financialStateConhecido == null || financialStateConhecido === FINANCIAL_STATES.UNKNOWN,
        reconciliacaoObrigatoria: financialStateConhecido == null
          || financialStateConhecido === FINANCIAL_STATES.UNKNOWN,
        retryAllowed: false,
        transacao_id: Number(transacaoId) || transacaoId,
        transacaoId: String(transacaoId)
      };
    }
  }

  async cancelar(transacaoId, motivo = 'Cancelamento da venda') {
    if (!this._configuracaoCriptografica.disponivel) {
      return this._resultadoCriptografiaIndisponivel();
    }
    return new Promise((resolve, reject) => {
      const db = require('../../database');

      db.get(`
        SELECT *
        FROM tef_transacoes
        WHERE id = ?
      `, [transacaoId], async (err, transacao) => {
        if (err) return reject(err);

        if (!transacao) {
          return reject(new Error('Transação TEF não encontrada.'));
        }

        if (transacao.status === 'cancelado') {
          return resolve({
            cancelado: true,
            status: 'cancelado',
            mensagem: 'Transação TEF já estava cancelada.',
            transacao_id: transacaoId
          });
        }

        try {
          // MRT-13 — cancelamento no provedor original da transação (não LIMIT 1 cego)
          const ciclo = await obterAdapterDaTransacao(transacao);
          const adapter = ciclo.adapter;
          let operacao;
          try {
            operacao = await tefExternalOperationGuard.iniciar(transacaoId, 'cancelamento', {
              evento: {
                tipo: 'CANCELAMENTO_INICIO',
                mensagem: 'Cancelamento TEF reservado antes da chamada ao provedor'
              },
              detalhes: {
                motivo: String(motivo || ''),
                provedor: String(ciclo.provedor || adapter.nome || '')
              }
            });
          } catch (guardError) {
            if ([
              'TEF_EXTERNAL_OPERATION_PENDING',
              'TEF_EXTERNAL_OPERATION_LEGACY_PENDING'
            ].includes(guardError.code)) {
              return resolve(tefContrato.paraRespostaApi({
                sucesso: false,
                status: transacao.status,
                cancelConfirmed: false,
                financialState: 'UNKNOWN',
                retryAllowed: false,
                codigo: guardError.code,
                mensagem: guardError.message
              }, transacaoId));
            }
            return reject(guardError);
          }

          let retornoBruto;
          try {
            retornoBruto = await adapter.cancelarPagamento({
              transacao_id: transacaoId,
              nsu: operacao.transaction.nsu,
              autorizacao: operacao.transaction.autorizacao,
              motivo
            });
          } catch (externalError) {
            try {
              await tefExternalOperationGuard.transicionar(
                transacaoId,
                'cancelamento',
                operacao.operationId,
                {
                  state: 'UNKNOWN',
                  dados: {
                    errorCode: externalError.code || null,
                    errorMessage: externalError.message
                  },
                  evento: {
                    tipo: 'CANCELAMENTO_ERRO',
                    mensagem: 'Cancelamento sem resultado externo confirmado',
                    payload: {
                      errorCode: externalError.code || null,
                      errorMessage: externalError.message
                    }
                  }
                }
              );
            } catch (persistError) {
              externalError.tefOutcomePersistenceError = persistError;
              console.error('Não foi possível registrar o resultado desconhecido do cancelamento TEF:', persistError);
            }
            return reject(externalError);
          }

          const retorno = tefContrato.criarRespostaCancelamento({
            sucesso: retornoBruto.sucesso,
            status: retornoBruto.status,
            nsu: retornoBruto.nsu != null ? retornoBruto.nsu : operacao.transaction.nsu,
            autorizacao: retornoBruto.autorizacao != null
              ? retornoBruto.autorizacao
              : operacao.transaction.autorizacao,
            transacaoId: String(transacaoId),
            codigo: retornoBruto.codigo,
            mensagem: retornoBruto.mensagem,
            payloadRetorno: retornoBruto.payloadRetorno || retornoBruto.payload_retorno,
            modo: retornoBruto.modo,
            cancelConfirmed: retornoBruto.cancelConfirmed,
            cancelOutcome: retornoBruto.cancelOutcome,
            financialState: retornoBruto.financialState
          });

          const confirmado = tefContrato.cancelamentoConfirmado(retorno);

          // TEF-17: sem confirmação do provedor, status financeiro original permanece.
          if (!confirmado) {
            await tefExternalOperationGuard.transicionar(
              transacaoId,
              'cancelamento',
              operacao.operationId,
              {
                state: 'UNKNOWN',
                dados: {
                  financialState: retorno.financialState || 'UNKNOWN',
                  codigo: retorno.codigo || null
                },
                evento: {
                  tipo: 'CANCELAMENTO_NAO_CONFIRMADO',
                  mensagem: retorno.mensagem || 'Cancelamento TEF não confirmado pelo provedor',
                  payload: {
                    ...DataMaskingService.mascararObjeto(retorno),
                    statusAnterior: transacao.status
                  }
                }
              }
            );

            return resolve(tefContrato.paraRespostaApi({
              ...retorno,
              sucesso: false,
              status: transacao.status,
              cancelConfirmed: false,
              financialState: retorno.financialState || 'UNKNOWN',
              retryAllowed: false
            }, transacaoId));
          }

          // MRT-14 — cancelamento preserva identidadeAdapter via merge + repository
          // (repassa NSU/autorização para não zerar colunas no UPDATE do repository)
          const payloadCancel = mesclarPayloadPreservandoIdentidade(
            {
              cancelamento: retorno,
              financialState: 'CANCELLED'
            },
            operacao.transaction.payload_retorno
          );
          await tefExternalOperationGuard.transicionar(
            transacaoId,
            'cancelamento',
            operacao.operationId,
            {
              state: 'CONFIRMED',
              status: tefContrato.STATUS.CANCELADO,
              payloadPatch: payloadCancel,
              dados: {
                financialState: 'CANCELLED',
                codigo: retorno.codigo || null
              },
              evento: {
                tipo: 'CANCELAMENTO_RETORNO',
                mensagem: retorno.mensagem || 'Cancelamento TEF confirmado pelo provedor',
                payload: DataMaskingService.mascararObjeto(retorno)
              }
            }
          );

          resolve(tefContrato.paraRespostaApi({
            ...retorno,
            status: tefContrato.STATUS.CANCELADO,
            sucesso: true,
            cancelConfirmed: true,
            financialState: 'CANCELLED'
          }, transacaoId));

        } catch (error) {
          reject(error);
        }
      });
    });
  }

  async consultar(transacaoId) {
    try {
      const transacao = await this._buscarTransacaoCompleta(transacaoId);
      if (!transacao) {
        const error = new Error('Transação TEF não encontrada.');
        error.codigo = 'TEF_TRANSACAO_NAO_ENCONTRADA';
        throw error;
      }
      // MRT-13 — consulta no provedor original da transação
      const ciclo = await obterAdapterDaTransacao(transacao);
      return await ciclo.adapter.consultarTransacao(transacaoId);
    } catch (error) {
      return Promise.reject(error);
    }
  }

  async reimprimir(transacaoId, tipo = 'cliente', opcoes = {}) {
    try {
      const transacao = await this._buscarTransacaoCompleta(transacaoId);
      if (!transacao) {
        const error = new Error('Transação TEF não encontrada nesta instalação.');
        error.codigo = 'TEF_TRANSACAO_NAO_ENCONTRADA';
        throw error;
      }
      const ciclo = await obterAdapterDaTransacao(transacao);
      return await ciclo.adapter.reimprimirComprovante(transacaoId, tipo, opcoes || {});
    } catch (error) {
      return Promise.reject(error);
    }
  }

  /**
   * DESTAXA-CPF-02/09 — coleta CPF PinPad (Novo Fluxo) sob envelope Native Host
   * com identidade não financeira `cpf-coleta:*`. Não cria pagamento/NSU/tef_transacoes.
   */
  async coletarCpfPinpad(opcoes = {}) {
    const {
      mintIdentidadeCpfColeta,
      INTENT_PURPOSE_CPF_COLETA,
      OPERACOES_TX_CPF
    } = require('./tefNativeHostIntentCpf');

    const identidadeInformada = opcoes && opcoes.transactionId != null
      ? String(opcoes.transactionId)
      : (opcoes && opcoes.identidadeCpfColeta != null ? String(opcoes.identidadeCpfColeta) : '');
    const {
      ehIdentidadeCpfColeta
    } = require('./tefNativeHostIntentCpf');
    const identidade = (identidadeInformada && ehIdentidadeCpfColeta(identidadeInformada))
      ? identidadeInformada
      : mintIdentidadeCpfColeta();

    try {
      const envelope = await this.runWithNativeHostIntent({
        transactionId: identidade,
        allowedOperations: [...OPERACOES_TX_CPF],
        purpose: INTENT_PURPOSE_CPF_COLETA,
        operacaoDestaxa: 'CPF'
      }, async () => {
        const adapter = await obterAdapter();
        if (!adapter || typeof adapter.coletarCpfPinpad !== 'function') {
          return {
            sucesso: false,
            cpf: null,
            codigo: 'DESTAXA_CPF_ADAPTER_AUSENTE',
            mensagem: 'Adapter Destaxa não oferece coleta CPF PinPad.',
            financialState: 'UNCHANGED',
            geraNsuFinanceiro: false,
            geraPagamento: false,
            dllChamada: false,
            identidadeCpfColeta: identidade
          };
        }
        return adapter.coletarCpfPinpad({
          ...(opcoes || {}),
          transactionId: identidade,
          identidadeCpfColeta: identidade
        });
      });

      if (envelope && envelope.ok === false && envelope.codigo === 'TEF_EM_EXECUCAO') {
        return {
          sucesso: false,
          cpf: null,
          codigo: 'DESTAXA_CPF_EM_EXECUCAO',
          mensagem: envelope.mensagem || 'Coleta CPF já em execução para esta identidade.',
          financialState: 'UNCHANGED',
          geraNsuFinanceiro: false,
          geraPagamento: false,
          dllChamada: false,
          identidadeCpfColeta: identidade
        };
      }

      return {
        ...(envelope && typeof envelope === 'object' ? envelope : {}),
        identidadeCpfColeta: identidade,
        geraNsuFinanceiro: false,
        geraPagamento: false
      };
    } catch (error) {
      return {
        sucesso: false,
        cpf: null,
        codigo: error.codigo || 'DESTAXA_CPF_ERRO',
        mensagem: error.message || 'Falha na coleta CPF PinPad.',
        financialState: 'UNCHANGED',
        geraNsuFinanceiro: false,
        geraPagamento: false,
        dllChamada: false,
        identidadeCpfColeta: identidade
      };
    }
  }

  async status() {
    try {
      // Status de instalação (sem vínculo de transação) — singleton compat
      const adapter = await obterAdapter();
      return await adapter.status();
    } catch (error) {
      return Promise.reject(error);
    }
  }

  /**
   * Ponto de diagnóstico exclusivo da Sprint 06A.
   * Entrega ao harness o MESMO adapter criado pela Factory, evitando uma
   * segunda carga da DLL no mesmo processo. Nunca autoriza transação.
   */
  async prepararHarnessDestaxaReal() {
    if (String(process.env.DESTAXA_REAL_HARNESS || '').trim() !== '1') {
      const error = new Error('Harness Destaxa real desabilitado');
      error.code = 'DESTAXA_REAL_HARNESS_DISABLED';
      throw error;
    }
    if (String(process.env.DESTAXA_REAL_TRANSACTION_ENABLED || '').trim() === '1') {
      const error = new Error('Transação real deve permanecer desabilitada na Sprint 06A');
      error.code = 'DESTAXA_REAL_TRANSACTION_FLAG_MUST_BE_DISABLED';
      throw error;
    }

    // Diagnóstico 06A inspeciona o bridge de forma síncrona: execução in-process, sem transação.
    const adapter = criarAdapter({
      provedor: 'destaxa',
      ambiente: 'homologacao'
    }, { adapterOpcoes: { executionMode: 'in-process' } });
    const status = await adapter.status();
    return { adapter, status };
  }

  async vincularNfce(transacaoId, nfceNumero, nfceChave) {
    return new Promise((resolve, reject) => {
      const db = require('../../database');

      db.run(`
        UPDATE tef_transacoes
        SET
          nfce_numero = ?,
          nfce_chave = ?,
          atualizado_em = datetime('now')
        WHERE id = ?
      `, [nfceNumero, nfceChave, transacaoId], (err) => {
        if (err) return reject(err);

        repository.registrarLog(transacaoId, 'NFC_E_VINCULADA', `NFC-e ${nfceNumero} vinculada à transação TEF`, {
          nfce_numero: nfceNumero,
          nfce_chave: nfceChave
        });

        resolve({
          sucesso: true,
          mensagem: 'NFC-e vinculada com sucesso',
          transacao_id: transacaoId,
          nfce_numero: nfceNumero,
          nfce_chave: nfceChave
        });
      });
    });
  }

  /**
   * TEF-35 — envelope oficial Native Host (mesmo CRT):
   * registra `_emExecucao` + `nativeHostIntent` durante `fn`.
   */
  async runWithNativeHostIntent(spec = {}, fn) {
    const transactionId = spec.transactionId == null ? '' : String(spec.transactionId);
    if (!transactionId) {
      const err = new Error('transactionId obrigatório para nativeHostIntent');
      err.code = 'TEF_INTENT_SEM_TRANSACTION_ID';
      throw err;
    }
    if (typeof fn !== 'function') {
      const err = new Error('Callback obrigatório para runWithNativeHostIntent');
      err.code = 'TEF_INTENT_SEM_CALLBACK';
      throw err;
    }
    if (this._emExecucao.has(transactionId)) {
      return {
        ok: false,
        codigo: 'TEF_EM_EXECUCAO',
        mensagem: 'Já existe operação TEF em execução para este transactionId.',
        transactionId,
        dll_chamada_financeira: false,
        tx_start_enviado: false
      };
    }

    const {
      INTENT_PURPOSE_TEF28_EST,
      OPERACOES_TX_EST
    } = require('./tefNativeHostIntentEst');
    const allowedOperations = Array.isArray(spec.allowedOperations)
      ? spec.allowedOperations.map((op) => String(op).toUpperCase())
      : [...OPERACOES_TX_EST];
    const purpose = spec.purpose || null;

    this._emExecucao.add(transactionId);
    try {
      return await this._nativeHostIntent.run({
        transactionId,
        allowedOperations,
        purpose,
        tef28: purpose === INTENT_PURPOSE_TEF28_EST || spec.tef28 === true,
        operacaoDestaxa: spec.operacaoDestaxa || null,
        diagnostico: spec.diagnostico === true
      }, () => fn({
        transactionId,
        allowedOperations,
        purpose,
        emExecucao: true
      }));
    } finally {
      this._emExecucao.delete(transactionId);
    }
  }

  /**
   * TEF-35 — executa callback sob intent EST homologação TEF-28.
   * Não consome permit TEF-28 e não chama DLL por si só.
   */
  async executarNoEnvelopeEstHomologacaoTef28(ctx = {}, fn) {
    const {
      INTENT_PURPOSE_TEF28_EST,
      OPERACOES_TX_EST
    } = require('./tefNativeHostIntentEst');
    const tefTransacaoId = ctx.tefTransacaoId != null ? ctx.tefTransacaoId : ctx.tef_transacao_id;
    return this.runWithNativeHostIntent({
      transactionId: tefTransacaoId,
      allowedOperations: OPERACOES_TX_EST,
      purpose: INTENT_PURPOSE_TEF28_EST,
      tef28: true,
      operacaoDestaxa: 'EST',
      diagnostico: ctx.diagnostico === true
    }, fn);
  }

  /**
   * TEF-35 — diagnóstico de autorização TX_START EST (sem TX_START / sem DLL financeira).
   * Com sincronizarHost=true, envia apenas SECURITY_BOOTSTRAP ao Native Host.
   */
  async diagnosticarAutorizacaoTxStartEstTef28({
    tefTransacaoId = null,
    sincronizarHost = false,
    jaNoEnvelope = false,
    linhaTransacaoOverride = null
  } = {}) {
    const {
      INTENT_PURPOSE_TEF28_EST,
      OPERACOES_TX_EST,
      avaliarAutorizacaoTxStartEstTef28
    } = require('./tefNativeHostIntentEst');
    const idRaw = tefTransacaoId == null ? null : String(tefTransacaoId).trim();
    const id = idRaw && idRaw !== 'null' && idRaw !== 'undefined' ? idRaw : null;

    // TEF-36 — sem transactionId não entra no envelope (evita TypeError/mensagem opaca).
    if (!id) {
      return {
        autorizavel: false,
        contextoTefManagerRegistrado: false,
        intentAutorizado: false,
        txStartAutorizado: false,
        purpose: INTENT_PURPOSE_TEF28_EST,
        allowedOperations: OPERACOES_TX_EST,
        hostBootstrap: null,
        motivo: 'tef_transacao_id obrigatório para diagnóstico/autorização TX_START EST.',
        dll_chamada_financeira: false,
        est_executado: false,
        crt_chamada: false,
        tx_start_enviado: false
      };
    }

    const carregarLinha = async () => {
      if (linhaTransacaoOverride) return linhaTransacaoOverride;
      if (!id || typeof repository.obterTransacaoPorId !== 'function') return null;
      return new Promise((resolve) => {
        repository.obterTransacaoPorId(Number(id), (err, row) => {
          resolve(err ? null : (row || null));
        });
      });
    };

    const carregarPendenciasOutras = async () => {
      await this.recarregarPendencias();
      const linhas = await new Promise((resolve, reject) => {
        repository.listarTransacoesPendentes((err, rows) => (err ? reject(err) : resolve(rows || [])));
      });
      return (linhas || []).filter((l) => String(l.id) !== String(id));
    };

    const avaliarLocal = async (intent, emExecucao) => {
      const linha = await carregarLinha();
      // Com override de linha (harness), não misturar pendências do DB oficial/teste.
      let pendenciasOutras = [];
      if (linhaTransacaoOverride) {
        pendenciasOutras = [];
      } else {
        try {
          pendenciasOutras = await carregarPendenciasOutras();
        } catch (error) {
          return {
            autorizavel: false,
            intentValido: false,
            emExecucao: emExecucao === true,
            transactionId: id,
            operation: 'TX_START',
            linhaStatus: linha ? 'unknown' : null,
            pendenciasOutras: [],
            motivo: 'Recuperação TEF inconclusiva — diagnóstico EST bloqueado.',
            recoveryError: error.code || error.message || 'TEF_RECUPERACAO_FALHOU',
            tx_start_enviado: false,
            dll_chamada_financeira: false,
            est_executado: false,
            crt_chamada: false
          };
        }
      }
      const local = avaliarAutorizacaoTxStartEstTef28({
        intent,
        emExecucao,
        transactionId: id,
        operation: 'TX_START',
        linhaTransacao: linha,
        pendenciasOutras
      });
      return {
        ...local,
        contextoTefManagerRegistrado: emExecucao === true,
        intentAutorizado: local.intentValido === true,
        txStartAutorizado: local.autorizavel === true,
        purpose: INTENT_PURPOSE_TEF28_EST,
        allowedOperations: OPERACOES_TX_EST,
        hostBootstrap: null,
        dll_chamada_financeira: false,
        est_executado: false,
        crt_chamada: false,
        tx_start_enviado: false
      };
    };

    if (jaNoEnvelope === true) {
      const intent = this._nativeHostIntent.getStore();
      const emExecucao = id ? this._emExecucao.has(id) : false;
      const local = await avaliarLocal(intent, emExecucao);
      if (!sincronizarHost || !local.autorizavel) return local;
      return this._sincronizarBootstrapDiagnosticoEst(id, local);
    }

    return this.executarNoEnvelopeEstHomologacaoTef28({
      tefTransacaoId: id,
      diagnostico: true
    }, async ({ transactionId }) => {
      const intent = this._nativeHostIntent.getStore();
      const local = await avaliarLocal(intent, true);
      if (!sincronizarHost) {
        return {
          ...local,
          transactionId,
          mensagem: local.motivo
        };
      }
      return this._sincronizarBootstrapDiagnosticoEst(transactionId, local);
    });
  }

  async _sincronizarBootstrapDiagnosticoEst(transactionId, local) {
    try {
      if (!this._nativeHostClient
        || typeof this._nativeHostClient._sincronizarBootstrapSeguranca !== 'function') {
        return {
          ...local,
          hostBootstrap: { ok: false, motivo: 'cliente_native_host_ausente' }
        };
      }
      if (this._nativeHostClient._estado !== 'READY'
        && this._nativeHostClient._estado !== 'BUSY') {
        // TEF-36 — CRASHED/STOPPED não recuperam via iniciar(); reinicia explicitamente.
        const estadoAntes = this._nativeHostClient._estado;
        let ok = false;
        if (estadoAntes === 'CRASHED' || estadoAntes === 'STOPPED') {
          if (typeof this._nativeHostClient.reiniciar === 'function') {
            const r = await this._nativeHostClient.reiniciar();
            ok = r && r.sucesso === true;
          }
        } else {
          ok = await this._nativeHostClient.iniciar();
        }
        if (!ok) {
          return {
            ...local,
            autorizavel: false,
            txStartAutorizado: false,
            hostBootstrap: {
              ok: false,
              motivo: 'native_host_indisponivel',
              estado: this._nativeHostClient._estado,
              estadoAntes
            },
            motivo: 'Native Host indisponível para SECURITY_BOOTSTRAP de diagnóstico.'
          };
        }
      }
      const sync = await this._nativeHostClient._sincronizarBootstrapSeguranca({
        operation: 'TX_START',
        transactionId: String(transactionId)
      });
      const autorizavel = local.autorizavel
        && sync.ok === true
        && sync.permitAuthorized === true;
      return {
        ...local,
        autorizavel,
        txStartAutorizado: autorizavel,
        hostBootstrap: {
          ok: sync.ok === true,
          permitAuthorized: sync.permitAuthorized === true,
          mensagem: sync.mensagem || null
        },
        motivo: autorizavel
          ? 'SECURITY_BOOTSTRAP autorizou TX_START EST TEF-28 (sem TX_START/DLL financeira).'
          : (sync.mensagem || local.motivo || 'Bootstrap não autorizou TX_START EST.'),
        tx_start_enviado: false,
        dll_chamada_financeira: false
      };
    } catch (error) {
      return {
        ...local,
        autorizavel: false,
        txStartAutorizado: false,
        hostBootstrap: { ok: false, erro: error.message },
        motivo: error.message || 'Falha no bootstrap de diagnóstico EST.',
        tx_start_enviado: false,
        dll_chamada_financeira: false
      };
    }
  }

  /**
   * DESTAXA-PIX-15 — abort PIX em andamento via FINALIZE(9) na mesma sessão/continuidade.
   * Não usa FINALIZE(0), EST nem DEVOLUCAO_PIX.
   * Execução real da DLL exige DESTAXA_PIX_ABORT_REAL_ENABLED=1 (auditoria TL).
   */
  async abortarPixCorrente(dados = {}) {
    const pixAbort = require('./destaxa/destaxaPixAbortService');
    const {
      FINALIZACAO_CANCELAR,
      FINALIZACAO_CONFIRMAR
    } = require('./destaxa/destaxaConstantes');

    const transacaoId = dados.transacao_id ?? dados.transacaoId;
    const vendaId = dados.venda_id ?? dados.vendaId;
    if (transacaoId == null || String(transacaoId).trim() === '') {
      return pixAbort.abortarPixEmAndamento({ transacaoId, vendaId }, {});
    }

    const transacao = await new Promise((resolve, reject) => {
      if (typeof repository.obterTransacaoPorId !== 'function') {
        return reject(new Error('obterTransacaoPorId indisponível'));
      }
      repository.obterTransacaoPorId(Number(transacaoId), (err, row) => {
        if (err) reject(err);
        else resolve(row || null);
      });
    }).catch(() => null);

    if (!transacao) {
      return {
        ok: false,
        codigo: 'TEF_TRANSACAO_NAO_ENCONTRADA',
        estado: pixAbort.ESTADOS_ABORT.NAO_ELEGIVEL,
        cancelConfirmed: false,
        podeLiberarVenda: false,
        podeNovaCobranca: false,
        dll_chamada: false,
        mensagem: 'Transação TEF não encontrada',
        transacao_id: Number(transacaoId) || transacaoId
      };
    }

    const continuidade = this._continuidadeCrt && {
      transacaoId: this._continuidadeCrt.transacaoId,
      sessaoHost: this._continuidadeCrt.sessaoHost || null
    };

    const realHabilitado = (() => {
      const v = String(process.env.DESTAXA_PIX_ABORT_REAL_ENABLED || '').trim().toLowerCase();
      if (v === '1' || v === 'true' || v === 'on') return true;
      // Homologação do dia: Teste 17 precisa cancelar o QR na pinpad (FINALIZE 9).
      try {
        const { homologacaoDiaHabilitada } = require('./destaxa/destaxaHomologacaoDia');
        return homologacaoDiaHabilitada() === true;
      } catch (_) {
        return false;
      }
    })();

    const self = this;
    const resultado = await pixAbort.abortarPixEmAndamento({
      transacaoId,
      vendaId: vendaId != null ? vendaId : transacao.venda_id
    }, {
      transacao,
      continuidade,
      async executarFinalize9(pedido) {
        if (Number(pedido.confirmacao) !== FINALIZACAO_CANCELAR) {
          throw new Error('PIX abort exige confirmacao=9');
        }
        if (Number(pedido.confirmacaoProibida) === FINALIZACAO_CONFIRMAR
          && Number(pedido.confirmacao) === FINALIZACAO_CONFIRMAR) {
          throw new Error('FINALIZE(0) proibido no abort PIX');
        }
        if (self._continuidadeCrt
          && String(self._continuidadeCrt.transacaoId) !== String(transacaoId)) {
          return {
            dll_chamada: false,
            codigo: 'PIX_ABORT_SESSAO_DIVERGENTE',
            financialState: 'UNKNOWN',
            inconclusivo: true,
            mensagem: 'Sessão/continuidade diverge da transação do QR'
          };
        }
        // Teste 17: QR na pinpad — FINALIZE(9) em paralelo ao TX_CONTINUE (abortPinpad).
        if (self._emExecucao.has(String(transacaoId))) {
          const sinal = require('./destaxa/destaxaPixAbortSinal');
          sinal.solicitarAbortPixNoCiclo(transacaoId, {
            vendaId: vendaId != null ? vendaId : transacao.venda_id,
            motivo: 'teste_17_cancelar_leitura_qr'
          });

          if (!realHabilitado) {
            const viaCicloGateOff = await sinal.aguardarAbortPixNoCiclo(transacaoId, 60000);
            if (viaCicloGateOff) {
              return {
                ...viaCicloGateOff,
                confirmacaoEnviada: FINALIZACAO_CANCELAR,
                viaCicloQr: true
              };
            }
            return {
              dll_chamada: false,
              codigo: 'PIX_ABORT_REAL_DESABILITADO',
              status: 'pendente',
              financialState: 'UNKNOWN',
              inconclusivo: true,
              mensagem: 'Cancelamento CDS ok; pinpad só limpa com DESTAXA_PIX_ABORT_REAL_ENABLED=1 ou homologação do dia',
              confirmacaoEnviada: FINALIZACAO_CANCELAR
            };
          }

          const { obterClienteCompartilhado } = require('./destaxa/DestaxaNativeHostClient');
          const { OPERACOES_HOST } = require('./destaxa/destaxaNativeHostProtocolo');
          const cliente = obterClienteCompartilhado();
          let retornoAbort = null;
          try {
            const ipc = await cliente.enviar(
              OPERACOES_HOST.TX_FINALIZE,
              { confirmacao: FINALIZACAO_CANCELAR },
              {
                transactionId: String(transacaoId),
                abortPinpad: true,
                timeoutMs: 45000
              }
            );
            const output = ipc && ipc.output ? ipc.output : ipc;
            const cancelConfirmed = !ipc?.error
              && (output?.cancelConfirmed === true
                || String(output?.status || '').toLowerCase() === 'cancelado'
                || String(output?.codigo || output?.codigoDestaxa || '') === '09'
                || String(output?.codigo || output?.codigoDestaxa || '') === '00'
                || String(output?.codigo || '') === '9'
                || output?.financialState === 'CONFIRMED_CANCELLED'
                || ipc?.cancelDuranteContinue === true);
            retornoAbort = {
              ...(output || {}),
              dll_chamada: !ipc?.error,
              confirmacaoEnviada: FINALIZACAO_CANCELAR,
              abortPinpad: true,
              cancelConfirmed,
              financialState: cancelConfirmed
                ? 'CONFIRMED_CANCELLED'
                : (output?.financialState || 'UNKNOWN'),
              status: cancelConfirmed ? 'cancelado' : (output?.status || 'pendente'),
              codigo: ipc?.error?.code || output?.codigo || output?.codigoDestaxa || null,
              mensagem: ipc?.error?.message
                || output?.mensagem
                || (cancelConfirmed
                  ? 'QR cancelado na pinpad (FINALIZE 9)'
                  : 'FINALIZE(9) enviado à pinpad')
            };
            sinal.resolverAbortPixNoCiclo(transacaoId, retornoAbort);
          } catch (errAbort) {
            retornoAbort = {
              dll_chamada: false,
              confirmacaoEnviada: FINALIZACAO_CANCELAR,
              abortPinpad: true,
              inconclusivo: true,
              financialState: 'UNKNOWN',
              codigo: 'PIX_ABORT_FALHA_COMUNICACAO',
              mensagem: errAbort && errAbort.message
                ? errAbort.message
                : 'Falha ao FINALIZE(9) na pinpad'
            };
          }

          const viaCiclo = await sinal.aguardarAbortPixNoCiclo(transacaoId, 30000);
          if (viaCiclo && viaCiclo.cancelConfirmed === true) {
            return { ...viaCiclo, confirmacaoEnviada: FINALIZACAO_CANCELAR, viaCicloQr: true };
          }
          if (retornoAbort) {
            return retornoAbort;
          }
          return {
            dll_chamada: false,
            codigo: 'TEF_CONTINUIDADE_EM_EXECUCAO',
            estado: 'CANCELAMENTO_SOLICITADO',
            financialState: 'UNKNOWN',
            inconclusivo: true,
            aguardandoCiclo: true,
            mensagem: 'Cancelamento QR registrado — aguardando o pinpad liberar a leitura atual'
          };
        }
        if (!realHabilitado) {
          return {
            dll_chamada: false,
            inconclusivo: true,
            financialState: 'UNKNOWN',
            codigo: 'PIX_ABORT_REAL_DESABILITADO',
            status: 'pendente',
            mensagem: 'FINALIZE(9) implementado; execução real desabilitada até DESTAXA_PIX_ABORT_REAL_ENABLED=1 (auditoria TL)',
            confirmacaoEnviada: FINALIZACAO_CANCELAR
          };
        }
        const validacaoHost = self._validarSessaoNativeHostContinuidade(
          self._continuidadeCrt?.sessaoHost
        );
        if (!validacaoHost.ok) {
          return {
            dll_chamada: false,
            codigo: validacaoHost.codigo || 'TEF_HOST_SESSAO_INVALIDA',
            financialState: 'UNKNOWN',
            inconclusivo: true,
            mensagem: validacaoHost.mensagem || 'Sessão NativeHost inválida para abort'
          };
        }

        const { obterClienteCompartilhado } = require('./destaxa/DestaxaNativeHostClient');
        const cicloAdapter = await obterAdapterDaTransacao(transacao, {
          adapterOpcoes: {
            executionMode: 'native-host',
            hostClient: obterClienteCompartilhado()
          }
        });
        const adapter = cicloAdapter.adapter;
        if (typeof adapter.finalizarTransacao !== 'function') {
          return {
            dll_chamada: false,
            codigo: 'PIX_ABORT_ADAPTER_SEM_FINALIZE',
            financialState: 'UNKNOWN',
            inconclusivo: true,
            mensagem: 'Adapter não implementa finalizarTransacao'
          };
        }

        self._emExecucao.add(String(transacaoId));
        try {
          const retornoBruto = await self._nativeHostIntent.run({
            transactionId: String(transacaoId),
            allowedOperations: ['TX_FINALIZE']
          }, () => adapter.finalizarTransacao({
            confirmacao: FINALIZACAO_CANCELAR,
            confirmar: false,
            transacao_id: Number(transacaoId) || transacaoId,
            venda_id: vendaId != null ? vendaId : transacao.venda_id
          }));
          return {
            ...retornoBruto,
            dll_chamada: true,
            confirmacaoEnviada: FINALIZACAO_CANCELAR
          };
        } finally {
          self._emExecucao.delete(String(transacaoId));
        }
      }
    });

    // DESTAXA-PIX-15 — registrar ciclo (arquivo local; não apaga histórico financeiro).
    try {
      const ciclo = require('./destaxa/destaxaPixCicloAutomacao');
      const para = resultado.cancelConfirmed === true
        ? ciclo.ESTADOS_CICLO.CANCELADO_CONFIRMADO
        : (resultado.estado === pixAbort.ESTADOS_ABORT.PAGAMENTO_APROVADO
          ? ciclo.ESTADOS_CICLO.APROVADO
          : (resultado.estado === pixAbort.ESTADOS_ABORT.NEGADO
            ? ciclo.ESTADOS_CICLO.NEGADO
            : ciclo.ESTADOS_CICLO.RECONCILIACAO_PENDENTE));
      ciclo.registrarTransicaoCiclo({
        transacaoId,
        de: ciclo.ESTADOS_CICLO.CANCELAMENTO_SOLICITADO,
        para,
        motivo: resultado.codigo || resultado.estado
      });
    } catch (cicloErr) {
      console.warn('[DESTAXA-PIX-15] ciclo automação:', cicloErr && cicloErr.message);
    }

    // Reconciliação / persistência somente em desfechos confirmados (nunca UNKNOWN→cancelado).
    if (resultado.cancelConfirmed === true) {
      try {
        await this._gravar(() => repository.atualizarTransacaoComLog(Number(transacaoId), {
          status: tefContrato.STATUS.CANCELADO,
          mensagem_resposta: resultado.mensagem || 'PIX abort FINALIZE(9)',
          codigo_resposta: '9'
        }, {
          statusEsperado: tefContrato.STATUS.PENDENTE,
          exigirUmaLinha: false
        }, [{
          tipo: 'PIX_ABORT_FINALIZE9',
          mensagem: resultado.mensagem || 'Abort PIX confirmado',
          payload: { confirmacao: FINALIZACAO_CANCELAR }
        }]));
      } catch (e) {
        console.error('[DESTAXA-PIX-15] falha ao persistir cancelamento confirmado:', e.message);
      }
      this._limparContinuidadeCrt(transacaoId);
    } else if (resultado.estado === pixAbort.ESTADOS_ABORT.PAGAMENTO_APROVADO && resultado.nsu) {
      // Não marca cancelado; preserva evidências — reconciliação de aprovação.
      try {
        repository.registrarLog(
          Number(transacaoId),
          'PIX_ABORT_CORRIDA_APROVADO',
          'Abort FINALIZE(9) encontrou aprovação — não cancelar',
          { nsu: resultado.nsu, autorizacao: resultado.autorizacao || null }
        );
      } catch (_) { /* ignore */ }
    } else if (resultado.estado === pixAbort.ESTADOS_ABORT.NEGADO) {
      try {
        await this._gravar(() => repository.atualizarTransacaoComLog(Number(transacaoId), {
          status: tefContrato.STATUS.NEGADO,
          mensagem_resposta: resultado.mensagem || 'PIX negado no abort'
        }, {
          statusEsperado: tefContrato.STATUS.PENDENTE,
          exigirUmaLinha: false
        }, [{
          tipo: 'PIX_ABORT_NEGADO',
          mensagem: resultado.mensagem || 'Negado',
          payload: {}
        }]));
      } catch (_) { /* ignore */ }
      this._limparContinuidadeCrt(transacaoId);
    } else {
      try {
        repository.registrarLog(
          Number(transacaoId),
          'PIX_ABORT_INCONCLUSIVO',
          resultado.mensagem || 'Abort inconclusivo',
          {
            estado: resultado.estado,
            podeNovaCobranca: false,
            dll_chamada: resultado.dll_chamada === true
          }
        );
      } catch (_) { /* ignore */ }
    }

    return {
      ...resultado,
      transacao_id: Number(transacaoId) || transacaoId,
      venda_id: vendaId != null ? Number(vendaId) || vendaId : transacao.venda_id
    };
  }
}

module.exports = new TefManager();
module.exports.ESTADOS_TRAVA_RESULTADO_TARDIO = ESTADOS_TRAVA_RESULTADO_TARDIO;
module.exports.STATUS_POR_RECONCILIACAO = STATUS_POR_RECONCILIACAO;
module.exports.TefManager = TefManager;
