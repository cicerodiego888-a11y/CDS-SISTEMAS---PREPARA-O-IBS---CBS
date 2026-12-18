'use strict';

const crypto = require('crypto');
const BaseAdapter = require('./BaseAdapter');
const tefContrato = require('../tefContrato');
const DestaxaNativeBridge = require('../destaxa/DestaxaNativeBridge');
const DestaxaHostBridge = require('../destaxa/DestaxaHostBridge');
const { normalizarTipoTef } = require('../tefFluxoPagamento');
const {
  buildCrtInput,
  buildPixInput,
  mapearTipoCartaoCrt,
  mapearFormaPagamentoCrt,
  valorReaisParaCentavos,
  parseParametrosDestaxa,
  extrairEvidenciasRetorno00,
  extrairCnpjCredenciadoraDeParametros,
  extrairQrPixDaAcao
} = require('../destaxa/destaxaProtocolo');
const {
  PROVIDER,
  ESTADOS,
  ERROS,
  OPERACOES,
  OPERACOES_REAIS_PERMITIDAS,
  OPERACOES_COLETA_PERMITIDAS,
  OPERACOES_REAIS_SUPORTADAS,
  AMBIENTE_TRANSACAO_REAL,
  ehValorHomologacaoCentavosValido,
  mensagemValorHomologacaoInvalido,
  REAL_TRANSACTION_ENV,
  CLASSIFICACAO_CODIGO,
  CODIGO_CLIENT_OK,
  EXPORTS_OBRIGATORIOS,
  FINALIZACAO_CONFIRMAR,
  FINALIZACAO_CANCELAR,
  DESTAXA_GLOBAL_TIMEOUT_NAO_DOCUMENTADO,
  transacaoRealHabilitada
} = require('../destaxa/destaxaConstantes');
const {
  homologacaoDiaHabilitada,
  mintPermitHomologacaoDia
} = require('../destaxa/destaxaHomologacaoDia');
const {
  validarContextoHomologacaoDebito
} = require('../destaxa/destaxaHomologacaoDebitoPolitica');

const READINESS_REAL = 'READY_FOR_REAL_TRANSACTION';

const TIPOS_CRT = new Set([
  '',
  'credito',
  'debito',
  'cartao',
  'cartao_credito',
  'cartao_debito',
  'tef'
]);

const STATUS_POR_CLASSIFICACAO = Object.freeze({
  [CLASSIFICACAO_CODIGO.SUCCESS]: tefContrato.STATUS.APROVADO,
  [CLASSIFICACAO_CODIGO.DENIED]: tefContrato.STATUS.NEGADO,
  [CLASSIFICACAO_CODIGO.ACTION_REQUIRED]: tefContrato.STATUS.PENDENTE,
  [CLASSIFICACAO_CODIGO.TIMEOUT]: tefContrato.STATUS.PENDENTE,
  [CLASSIFICACAO_CODIGO.UNKNOWN]: tefContrato.STATUS.PENDENTE,
  [CLASSIFICACAO_CODIGO.UNCONFIRMED]: tefContrato.STATUS.PENDENTE,
  [CLASSIFICACAO_CODIGO.BLOCKED]: tefContrato.STATUS.PENDENTE
});

/**
 * Adapter real Destaxa — adapta o contrato TEF do CDS ao DestaxaNativeBridge.
 * Não contém FFI/DLL.
 * CRT: gate global DESTAXA_REAL_TRANSACTION_ENABLED=1 ou permit excepcional/TEF-28.
 * PIX: operação oficial DLL `PIX` (nunca convertida para CRT); exige permit TEF-28
 * tipado PIX ISSUED — nunca reutiliza permit CRT. Homologação: valor variável positivo.
 */
class DestaxaRealAdapter extends BaseAdapter {
  constructor(config = {}, opcoes = {}) {
    super(config);
    this.nome = 'Destaxa';
    this.modo = 'real';
    if (opcoes.bridge) {
      this.bridge = opcoes.bridge;
    } else if (DestaxaRealAdapter.usaHostNativo(opcoes)) {
      this.bridge = new DestaxaHostBridge({ client: opcoes.hostClient, config });
    } else {
      this.bridge = new DestaxaNativeBridge({
        config,
        nativeLoader: opcoes.nativeLoader,
        resolver: opcoes.resolver,
        arch: opcoes.arch
      });
    }
    this.execucaoNativa = this.bridge instanceof DestaxaHostBridge ? 'native-host' : 'in-process';
    this.contratoTimeout = Object.freeze({
      resultadoTardio: true,
      cancelamentoFisico: false,
      autoridadeResultado: 'Client Destaxa (DLL)',
      timeoutGlobalDestaxa: DESTAXA_GLOBAL_TIMEOUT_NAO_DOCUMENTADO
    });
    // DESTAXA-REPRINT-01 — injeção só para testes isolados (sem DLL).
    this._repositoryInjetado = opcoes.repository || null;
    this._cryptoServiceInjetado = opcoes.cryptoService || null;
    this._dbGetInjetado = typeof opcoes.dbGet === 'function' ? opcoes.dbGet : null;
    // Carregados sob demanda: evitam abrir banco/PowerShell em testes de protocolo.
    this._configServiceInjetado = opcoes.configService || null;
    this._sdkDetectorInjetado = opcoes.sdkDetector || null;
  }

  /**
   * Execução nativa padrão no TEF Native Host (processo isolado). In-process
   * somente quando explicitado ou com loader/resolver injetados (testes/diagnóstico).
   */
  static usaHostNativo(opcoes = {}) {
    if (opcoes.executionMode === 'in-process') return false;
    if (opcoes.executionMode === 'native-host') return true;
    return !(opcoes.nativeLoader || opcoes.resolver);
  }

  /**
   * Disponibilidade do adapter real sem carregar a DLL: DLL resolvível para a
   * arquitetura do processo e módulo FFI (koffi) instalado.
   */
  static verificarDisponibilidade(config = {}, opcoes = {}) {
    const resolver = opcoes.resolver || require('../destaxa/destaxaDllResolver');
    const resolucao = resolver.resolverDll(config, { arch: opcoes.arch });
    if (!resolucao.sucesso) {
      return {
        disponivel: false,
        codigo: resolucao.codigo || ERROS.DESTAXA_REAL_ADAPTER_INDISPONIVEL,
        mensagem: resolucao.mensagem || 'DLL Destaxa indisponível',
        dllPath: resolucao.dllPath || null
      };
    }
    try {
      (opcoes.resolverModulo || require.resolve)('koffi');
    } catch (error) {
      return {
        disponivel: false,
        codigo: ERROS.DESTAXA_REAL_ADAPTER_INDISPONIVEL,
        mensagem: `Módulo koffi indisponível: ${error.message}`,
        dllPath: resolucao.dllPath
      };
    }
    return { disponivel: true, codigo: null, mensagem: null, dllPath: resolucao.dllPath };
  }

  _configService() {
    return this._configServiceInjetado || require('../tefConfigService');
  }

  _sdkDetector() {
    return this._sdkDetectorInjetado || require('../sdkDetector');
  }

  async diagnosticar() {
    const carregada = await this.bridge.isLoaded();
    if (!carregada) {
      await this.bridge.load();
    }
    const atual = await this.bridge.getDiagnostics();
    const dllOk = atual.dllLoaded === true && atual.exportsValid === true;

    return tefContrato.criarRespostaDiagnostico({
      sucesso: dllOk,
      mensagem: dllOk
        ? (atual.clientInitialized
          ? 'DLL validada e Client Destaxa inicializado; comunicação transacional não testada'
          : 'DLL Destaxa carregada e exports validados — Client ainda não inicializado')
        : (atual.ultimoErro?.mensagem || 'Diagnóstico Destaxa incompleto'),
      detalhes: {
        ...atual,
        transactionCommunicationValidated: false,
        authorizationAvailable: false
      }
    });
  }

  async testarConexao() {
    const client = await this.bridge.iniciarClient(this.config);
    return tefContrato.criarRespostaDiagnostico({
      sucesso: client.sucesso === true,
      mensagem: client.mensagem,
      detalhes: {
        ...client.diagnostico,
        codigoDestaxa: client.codigoDestaxa || null,
        estado: client.estado,
        entrada: client.entrada || null,
        tamanhoEntrada: client.tamanhoEntrada || null
      }
    });
  }

  _normalizarRespostaProtocolo(resultado) {
    if (!resultado) {
      return { sucesso: false, mensagem: 'Resposta Destaxa vazia' };
    }
    return {
      sucesso: resultado.sucesso === true,
      codigoDestaxa: resultado.codigoDestaxa || resultado.codigo || null,
      classificacao: resultado.classificacao || null,
      financialState: resultado.financialState || null,
      estado: resultado.estado || null,
      acao: resultado.acao || null,
      requerContinuacao: resultado.requerContinuacao === true,
      saida: resultado.saida || '',
      contexto: resultado.contexto || null,
      mensagem: resultado.descricao || resultado.mensagem || '',
      retryAllowed: resultado.retryAllowed === true,
      retryReason: resultado.retryReason || null,
      confirmacao: resultado.confirmacao,
      confirmacaoDescricao: resultado.confirmacaoDescricao
    };
  }

  configurarMockTransacao(passos) {
    return this.bridge.configurarDriverTransacaoMock(passos);
  }

  async iniciarTransacao(dados = {}) {
    const operacao = dados.operacao || dados.funcao || OPERACOES.CRT;
    const campos = dados.campos && typeof dados.campos === 'object' ? dados.campos : dados;
    const resultado = await this.bridge.iniciarTransacaoDestaxa(operacao, campos);
    return this._normalizarRespostaProtocolo(resultado);
  }

  /**
   * Continuidade de protocolo (mock / orquestrador in-process).
   * Com driver nativo (produção): CONTINUE direto permanece bloqueado —
   * use `continuarPagamento` (reserva durável). Não cria nova cobrança/TX_START.
   */
  async continuarTransacao(contexto = {}) {
    const transactionId = contexto?.transactionId ?? contexto?.transacao_id ?? null;

    if (this._bridgeUsaDriverNativo()) {
      return {
        sucesso: false,
        status: tefContrato.STATUS.PENDENTE,
        codigo: 'DESTAXA_CONTINUIDADE_AUTORIZACAO_NAO_COMPROVADA',
        codigoDestaxa: 'DESTAXA_CONTINUIDADE_AUTORIZACAO_NAO_COMPROVADA',
        mensagem: 'Continuidade direta bloqueada; use continuarPagamento para validar solicitação e reserva durável',
        transacaoId: transactionId == null ? null : String(transactionId),
        transactionAttempted: false,
        financialState: 'UNKNOWN',
        retryAllowed: false,
        reconciliacaoObrigatoria: true,
        inconclusivo: true
      };
    }

    const ctxAtivo = typeof this.bridge.getTransacaoContexto === 'function'
      ? this.bridge.getTransacaoContexto()
      : null;
    if (!ctxAtivo) {
      return this._normalizarRespostaProtocolo({
        sucesso: false,
        codigoDestaxa: ERROS.DESTAXA_TRANSACAO_NAO_ENCONTRADA,
        codigo: ERROS.DESTAXA_TRANSACAO_NAO_ENCONTRADA,
        mensagem: 'Nenhuma transação Destaxa ativa para continuar',
        estado: 'ERROR',
        retryAllowed: false,
        requerContinuacao: false,
        contexto: null
      });
    }

    if (transactionId != null
      && String(transactionId) !== String(ctxAtivo.transactionId || '')) {
      return this._normalizarRespostaProtocolo({
        sucesso: false,
        codigoDestaxa: ERROS.DESTAXA_TRANSACAO_SEM_CONTEXTO,
        codigo: ERROS.DESTAXA_TRANSACAO_SEM_CONTEXTO,
        mensagem: 'transactionId diverge do contexto CRT ativo — CONTINUE recusado',
        estado: ctxAtivo.estado || null,
        retryAllowed: false,
        requerContinuacao: false,
        contexto: { ...ctxAtivo }
      });
    }

    const resultado = await this.bridge.continuarTransacaoDestaxa(contexto);
    return this._normalizarRespostaProtocolo(resultado);
  }

  _bridgeUsaDriverNativo() {
    if (this.execucaoNativa === 'native-host') return true;
    try {
      const orq = typeof this.bridge.getOrquestradorTransacao === 'function'
        ? this.bridge.getOrquestradorTransacao()
        : null;
      return orq?._driver?.nome === 'native';
    } catch (_) {
      return false;
    }
  }

  async finalizarTransacao(contexto = {}) {
    let confirmacao = contexto.confirmacao;
    if (confirmacao == null && contexto.confirmar === true) confirmacao = FINALIZACAO_CONFIRMAR;
    if (confirmacao == null && contexto.confirmar === false) confirmacao = FINALIZACAO_CANCELAR;
    const resultado = await this.bridge.finalizarTransacaoDestaxa(confirmacao);
    return this._normalizarRespostaProtocolo(resultado);
  }

  _resolverOperacao(dados = {}) {
    const explicita = dados.operacao || dados.funcao;
    if (explicita) return String(explicita).trim().toUpperCase();
    const tipo = normalizarTipoTef(dados.tipo);
    if (tipo === 'pix_tef') return OPERACOES.PIX;
    return TIPOS_CRT.has(tipo) ? OPERACOES.CRT : String(tipo).toUpperCase();
  }

  _resolverValorCentavos(dados = {}) {
    const porReais = dados.valor != null ? valorReaisParaCentavos(dados.valor) : null;
    if (dados.valor != null && porReais == null) return null;
    if (dados.valorCentavos == null) return porReais;
    const informado = Number(dados.valorCentavos);
    if (!Number.isSafeInteger(informado)) return null;
    if (porReais != null && porReais !== informado) return null;
    return informado;
  }

  _respostaBloqueio(codigo, mensagem, checks, extra = {}) {
    return {
      ...tefContrato.criarRespostaAutorizacao({
        sucesso: false,
        status: tefContrato.STATUS.ERRO,
        provedor: PROVIDER,
        codigo,
        mensagem,
        modo: this.modo,
        retryAllowed: false,
        retryReason: codigo
      }),
      transacaoId: null,
      transactionAttempted: false,
      autorizacaoIniciada: false,
      tipo_erro: extra.tipoErro || 'pre_condicao',
      readiness: extra.readiness || null,
      preparacao: checks,
      ...(extra.preValidacaoAmbiente ? { preValidacaoAmbiente: extra.preValidacaoAmbiente } : {})
    };
  }

  /**
   * Validações do caminho CRT real + gate financeiro. Nunca chama funções
   * transacionais da DLL e nunca cria transactionId.
   * Pode carregar a DLL e chamar iniciaClientDestaxa (mesmo contrato da 06A).
   * @returns {Promise<{pronto: boolean, contexto?: object, resposta?: object}>}
   */
  async prepararAutorizacao(dados = {}) {
    const checks = {};
    const bloquear = (codigo, mensagem) => ({
      pronto: false,
      resposta: this._respostaBloqueio(codigo, mensagem, checks)
    });

    const provedor = String(this.config.provedor || '').trim().toLowerCase();
    checks.provider = provedor || null;
    if (provedor !== 'destaxa') {
      return bloquear(ERROS.DESTAXA_PROVIDER_INVALIDO, `Provider TEF ${provedor || '(vazio)'} não é Destaxa`);
    }

    const ambiente = String(this.config.ambiente || '').trim().toLowerCase();
    checks.environment = ambiente || null;
    if (ambiente !== AMBIENTE_TRANSACAO_REAL) {
      return bloquear(
        ERROS.DESTAXA_AMBIENTE_NAO_PERMITIDO,
        `Transação Destaxa real permitida somente em ${AMBIENTE_TRANSACAO_REAL}; recebido ${ambiente || '(vazio)'}`
      );
    }

    checks.adapterMode = this.modo;
    if (this.modo !== 'real') {
      return bloquear(ERROS.DESTAXA_INVALID_CONFIGURATION, 'Adapter Destaxa não está em modo real');
    }

    const operacao = this._resolverOperacao(dados);
    checks.operation = operacao;

    const valorCentavos = this._resolverValorCentavos(dados);
    checks.valueCents = valorCentavos;
    // TEF-HML-VALOR-01 — sem teto R$1,00; exige apenas centavos inteiros positivos.
    if (!ehValorHomologacaoCentavosValido(valorCentavos)) {
      return bloquear(
        ERROS.DESTAXA_VALOR_NAO_PERMITIDO,
        mensagemValorHomologacaoInvalido(valorCentavos)
      );
    }

    // TEF-28 — permit tipado ISSUED (débito/crédito/PIX) com sessão ativa; gate env permanece OFF.
    let tef28Meta = null;
    try {
      const {
        encontrarPermitPagamentoIssuidoTef28,
        detectarContornoCliente
      } = require('../destaxa/destaxaHomologacaoTef28Ativacao');
      if (detectarContornoCliente(dados)) {
        return bloquear('TEF28_CONTORNO_CLIENTE_RECUSADO', 'Parâmetros do cliente não contornam TEF-28');
      }
      const achado = encontrarPermitPagamentoIssuidoTef28({
        modalidade: dados.tipo,
        valorCentavos,
        vendaId: dados.venda_id != null ? Number(dados.venda_id) : null,
        slotId: dados.slot_id || dados.tef28_slot_id || null,
        operacaoEsperada: operacao === OPERACOES.PIX || operacao === OPERACOES.CRT
          ? operacao
          : null
      });
      if (achado.ok) tef28Meta = achado.permitMeta;
      checks.tef28 = {
        encontrada: achado.ok === true,
        slotId: achado.permitMeta?.slotId || null,
        codigo: achado.ok ? null : (achado.codigo || null),
        sessaoAtiva: achado.sessaoAtiva === true,
        operacaoPermit: achado.permitMeta?.operacao || null
      };
    } catch (_) {
      checks.tef28 = { encontrada: false, slotId: null, codigo: null, sessaoAtiva: false };
    }

    // PIX-TEF-01 / liberação restrita — tipagem estrita por modalidade.
    // Permit CRT nunca autoriza PIX; permit PIX nunca autoriza CRT.
    if (operacao === OPERACOES.PIX) {
      checks.operacaoSuportada = OPERACOES_REAIS_SUPORTADAS.includes(OPERACOES.PIX);
      const permitPixOk = homologacaoDiaHabilitada() || Boolean(
        tef28Meta
        && String(tef28Meta.operacao || '').toUpperCase() === OPERACOES.PIX
      );
      checks.pixTef28 = {
        exigido: true,
        permitOk: permitPixOk,
        slotId: tef28Meta?.slotId || null,
        operacaoPermit: tef28Meta?.operacao || null
      };
      if (!permitPixOk) {
        return bloquear(
          ERROS.DESTAXA_OPERACAO_NAO_PERMITIDA,
          `Operação PIX não permitida; somente ${OPERACOES_REAIS_PERMITIDAS.join(', ')}`
            + ' (PIX exige permit TEF-28 tipado PIX ISSUED; permit CRT não é reutilizável)'
        );
      }
    } else if (!OPERACOES_REAIS_PERMITIDAS.includes(operacao)) {
      return bloquear(
        ERROS.DESTAXA_OPERACAO_NAO_PERMITIDA,
        `Operação ${operacao} não permitida; somente ${OPERACOES_REAIS_PERMITIDAS.join(', ')}`
      );
    } else if (tef28Meta && String(tef28Meta.operacao || '').toUpperCase() !== OPERACOES.CRT) {
      return bloquear(
        ERROS.DESTAXA_OPERACAO_NAO_PERMITIDA,
        `Permit TEF-28 ${tef28Meta.operacao || '?'} não pode autorizar operação CRT`
      );
    }

    // MRT-50.67 — homologação reservada: somente débito, salvo TEF-28 tipado
    // (crédito/PIX) ou sessão TEF-28 ativa (aí o permit tipado é a única liberação).
    const sessaoTef28JaDetectada = checks.tef28?.sessaoAtiva === true;
    if (!tef28Meta && !sessaoTef28JaDetectada && !homologacaoDiaHabilitada()) {
      const homologDebito = validarContextoHomologacaoDebito({
        ambiente,
        tipoPdv: dados.tipo,
        valorCentavos,
        modoAdapter: this.modo
      });
      checks.homologacaoDebito = {
        ok: homologDebito.ok === true,
        tipo: homologDebito.tipoNormalizado || normalizarTipoTef(dados.tipo) || null,
        codigo: homologDebito.ok ? null : homologDebito.codigo
      };
      if (!homologDebito.ok) {
        return bloquear(homologDebito.codigo, homologDebito.mensagem);
      }
    } else {
      checks.homologacaoDebito = {
        ok: true,
        tipo: normalizarTipoTef(dados.tipo) || tef28Meta?.modalidade || null,
        codigo: null,
        viaTef28: Boolean(tef28Meta),
        sessaoTef28Ativa: sessaoTef28JaDetectada
      };
    }

    const configService = this._configService();
    const configTef = await configService.obterConfiguracao();
    const validacao = configService.validarConfiguracao(configTef, { modoAdapter: 'real' });
    const portaConfigurada = String(configTef?.portaCom || '').trim() || null;
    checks.configuration = {
      valid: validacao.valida === true,
      pendencias: validacao.pendencias || [],
      provider: String(configTef?.tefProvedor || '').toLowerCase() || null,
      pinpadEnabled: String(configTef?.pinpadHabilitado) === 'true' || configTef?.pinpadHabilitado === true,
      configuredPort: portaConfigurada
    };
    if (!checks.configuration.valid) {
      return bloquear(ERROS.DESTAXA_INVALID_CONFIGURATION, `Configuração TEF inválida: ${checks.configuration.pendencias.join('; ')}`);
    }
    if (checks.configuration.provider !== 'destaxa') {
      return bloquear(ERROS.DESTAXA_PROVIDER_INVALIDO, 'Configuração TEF persistida não usa provider Destaxa');
    }
    if (!checks.configuration.pinpadEnabled || !portaConfigurada) {
      return bloquear(ERROS.DESTAXA_INVALID_CONFIGURATION, 'PinPad não habilitado ou sem porta COM configurada');
    }

    // Teste 18 — PinPad antes de DLL/Client: falha rápida sem abrir canal financeiro.
    // Cache positivo (porta ok) acelera; cache negativo/stale NÃO bloqueia —
    // após reconectar o USB o SERIALCOMM muda e o cache de "ausente" ficaria preso.
    {
      const detectorPin = this._sdkDetector();
      const pinpadCache = detectorPin.detectarGertecPPC930({
        portaConfigurada,
        aceitarStale: true,
        somenteCache: true
      });
      const portaCache = pinpadCache && pinpadCache.porta
        ? String(pinpadCache.porta).toUpperCase()
        : null;
      const portaCfg = String(portaConfigurada || '').toUpperCase();
      const cachePositivoOk = pinpadCache
        && pinpadCache.detectado === true
        && portaCache
        && portaCache === portaCfg;

      if (cachePositivoOk) {
        checks.pinpad = {
          model: pinpadCache.modelo || null,
          port: pinpadCache.porta || null,
          configuredPort: portaConfigurada,
          detected: true,
          state: pinpadCache.estado || null,
          usb: pinpadCache.usb === true,
          origem: 'cache'
        };
      } else {
        const comCheck = typeof detectorPin.verificarPortaComPresente === 'function'
          ? detectorPin.verificarPortaComPresente(portaCfg)
          : { presente: false, origem: null };
        if (!comCheck || comCheck.presente !== true) {
          checks.pinpad = {
            model: null,
            port: null,
            configuredPort: portaConfigurada,
            detected: false,
            state: 'COM_AUSENTE',
            usb: null,
            origem: comCheck?.origem || 'registro'
          };
          return bloquear(
            ERROS.DESTAXA_PINPAD_NAO_DETECTADO,
            `Falha de conexão com o PinPad: porta ${portaCfg || '(não configurada)'} ausente. Verifique o cabo USB.`
          );
        }
        checks.pinpad = {
          model: 'GERTEC_PPC930',
          port: portaConfigurada,
          configuredPort: portaConfigurada,
          detected: true,
          state: 'COM_PRESENTE',
          usb: null,
          origem: comCheck.origem || 'registro'
        };
        console.log('[TEF-DETECCAO] pinpad.com-presente', {
          porta: portaConfigurada,
          origem: comCheck.origem || 'registro'
        });
      }
    }

    // TEF-14 — pré-validação passiva (sem API oficial). Bloqueia só com evidência
    // confiável de tabela EMV expirada / timeout cloud recente. Nunca afirma OK de rede.
    // Executada antes de LOAD/INIT/NativeHost para não abrir canal de pagamento.
    // Com config/sdk injetados (harness de teste) a leitura do log real é omitida,
    // salvo override explícito (_vspagueLogTexto / _forcarPreValidacaoAmbiente).
    const harnessTeste = Boolean(this._configServiceInjetado || this._sdkDetectorInjetado);
    const forcarPre = dados._forcarPreValidacaoAmbiente === true
      || dados._vspagueLogTexto != null
      || typeof dados._preValidacaoAmbienteOverride === 'function'
      || Boolean(dados._vspagueLogPath);
    const pularPre = dados._skipPreValidacaoAmbiente === true
      || (harnessTeste && !forcarPre);
    if (!pularPre) {
      const {
        avaliarPreValidacaoAmbiente
      } = require('../destaxa/destaxaPreValidacaoAmbiente');
      const preAmbiente = typeof dados._preValidacaoAmbienteOverride === 'function'
        ? dados._preValidacaoAmbienteOverride()
        : avaliarPreValidacaoAmbiente({
          logPath: dados._vspagueLogPath || undefined,
          textoLog: dados._vspagueLogTexto != null ? dados._vspagueLogTexto : undefined,
          janelaMs: dados._preValidacaoJanelaMs,
          agoraMs: dados._preValidacaoAgoraMs
        });
      checks.preValidacaoAmbiente = {
        mecanismoOficialDisponivel: preAmbiente.mecanismoOficialDisponivel === true,
        ambienteConfirmadoPronto: false,
        status: preAmbiente.status || null,
        codigo: preAmbiente.codigo || null,
        bloquear: preAmbiente.bloquear === true,
        tcpTlsNaoGaranteAplicacao: preAmbiente.tcpTlsNaoGaranteAplicacao === true
      };
      if (preAmbiente.bloquear === true) {
        return {
          pronto: false,
          resposta: this._respostaBloqueio(
            preAmbiente.codigo || ERROS.DESTAXA_AMBIENTE_TABELA_EMV_EXPIRADA,
            preAmbiente.mensagem
              || 'Ambiente TEF indisponível ou tabela EMV expirada. Solicite a atualização oficial à Destaxa/ACB antes de iniciar o pagamento.',
            checks,
            {
              tipoErro: 'pre_crt_ambiente',
              preValidacaoAmbiente: {
                status: preAmbiente.status,
                evidencias: preAmbiente.evidencias || null,
                diagnostico: preAmbiente.diagnostico || null
              }
            }
          )
        };
      }
    } else {
      checks.preValidacaoAmbiente = {
        mecanismoOficialDisponivel: false,
        ambienteConfirmadoPronto: false,
        status: 'OMITIDA_HARNESS_TESTE',
        codigo: null,
        bloquear: false,
        tcpTlsNaoGaranteAplicacao: true
      };
    }

    if (!(await this.bridge.isLoaded())) {
      const carga = await this.bridge.load();
      if (!carga.sucesso) {
        checks.dll = { loaded: false, exports: 0 };
        return bloquear(carga.codigo || ERROS.DESTAXA_DLL_LOAD_FAILED, carga.mensagem || 'Falha ao carregar DLL Destaxa');
      }
    }
    let diag = await this.bridge.getDiagnostics();
    checks.nativeExecution = this.execucaoNativa;
    if (this.bridge instanceof DestaxaHostBridge) {
      const host = this.bridge.client.getEstado();
      checks.nativeHost = { state: host.estado, pid: host.pid, processType: host.processType };
    }
    checks.dll = {
      loaded: diag.dllLoaded === true,
      exportsValid: diag.exportsValid === true,
      exports: EXPORTS_OBRIGATORIOS.filter((nome) => diag.exports?.[nome] === true).length,
      path: diag.dllPath || null
    };
    if (!checks.dll.loaded || !checks.dll.exportsValid) {
      return bloquear(ERROS.DESTAXA_EXPORT_MISSING, 'DLL Destaxa sem os quatro exports obrigatórios');
    }

    if (!diag.clientInitialized) {
      await this.bridge.iniciarClient(this.config);
      diag = await this.bridge.getDiagnostics();
    }
    checks.client = {
      initialized: diag.clientInitialized === true && diag.estado === ESTADOS.CLIENT_INITIALIZED,
      clientInitializationCode: diag.clientResultCode || null,
      state: diag.estado
    };
    if (!checks.client.initialized || checks.client.clientInitializationCode !== CODIGO_CLIENT_OK) {
      return bloquear(
        ERROS.DESTAXA_CLIENT_INIT_FAILED,
        `iniciaClientDestaxa não retornou 00/CLIENT_INITIALIZED: ${checks.client.clientInitializationCode}`
      );
    }

    const detector = this._sdkDetector();
    // CRÍTICO (Electron): NUNCA PowerShell sync no /tef/pagar (PIX/débito/crédito).
    // iniciaClient=00 já prova V$Pague; pinpad usa COM configurada + cache se houver.
    // Aquecimento em background preenche cache para a próxima — sem travar a UI.
    const vspagueCache = detector.detectarVsPagueClient({
      aceitarStale: true,
      somenteCache: true
    });
    if (vspagueCache && vspagueCache._cache === true && vspagueCache.executando === true) {
      checks.vspague = {
        found: true,
        running: true,
        responding: vspagueCache.responding !== false,
        pid: vspagueCache.pid != null ? String(vspagueCache.pid) : null,
        origem: 'cache'
      };
    } else {
      const hostPid = checks.nativeHost && checks.nativeHost.pid != null
        ? String(checks.nativeHost.pid)
        : null;
      checks.vspague = {
        found: true,
        running: true,
        responding: true,
        pid: hostPid,
        origem: 'host_inicializado'
      };
      console.log('[TEF-DETECCAO] vspague.confiar-host', {
        motivo: 'somenteCache_miss_apos_INIT_CLIENT'
      });
    }

    // PinPad já validado antes de DLL (Teste 18). Mantém checks.pinpad do pré-check.
    if (!checks.pinpad) {
      checks.pinpad = {
        model: null,
        port: portaConfigurada,
        configuredPort: portaConfigurada,
        detected: true,
        state: 'PRECHECK',
        usb: null,
        origem: 'precheck'
      };
    }

    // NÃO aquecer aqui (nem setImmediate): PowerShell sync no event loop do Electron
    // ainda congela a UI no meio do PIX/CRT. Cache vem do POST /tef/aquecer-deteccao.

    // Modalidade escolhida no PDV preservada até a entrada DLL.
    // PIX: somente transacao_valor (docs/06 + RTF §3). CRT: campos cartão docs/06.
    const tipoPdv = dados.tipo || null;
    const parcelas = dados.parcelas != null ? Number(dados.parcelas) : null;
    const tipoCartaoDestaxa = operacao === OPERACOES.PIX ? null : mapearTipoCartaoCrt(tipoPdv);
    const formaPagamentoDestaxa = operacao === OPERACOES.PIX
      ? null
      : mapearFormaPagamentoCrt(tipoPdv, parcelas);
    const entradaOperacao = operacao === OPERACOES.PIX
      ? buildPixInput({ valorCentavos })
      : buildCrtInput({
        valorCentavos,
        tipoPdv,
        parcelas
      });
    const gateAberto = transacaoRealHabilitada() || homologacaoDiaHabilitada();
    // PIX: operação vem do resolver (nunca CRT). CRT: TEF-28 tipado ou CRT default.
    const operacaoEfetiva = operacao === OPERACOES.PIX
      ? OPERACOES.PIX
      : (tef28Meta?.operacao
        ? String(tef28Meta.operacao).toUpperCase()
        : OPERACOES.CRT);
    checks.crt = {
      operation: operacaoEfetiva,
      valueCents: valorCentavos,
      input: entradaOperacao.texto,
      tipoPdv: tipoPdv || null,
      tipoCartaoDestaxa,
      formaPagamentoDestaxa,
      parcelas: Number.isFinite(parcelas) ? parcelas : null,
      transacaoParcela: entradaOperacao.campos && entradaOperacao.campos.transacao_parcela
        ? entradaOperacao.campos.transacao_parcela
        : null,
      transacaoFinanciado: entradaOperacao.campos && entradaOperacao.campos.transacao_financiado
        ? entradaOperacao.campos.transacao_financiado
        : null,
      chavesEntrada: entradaOperacao.chaves,
      pix: operacaoEfetiva === OPERACOES.PIX
    };
    checks.realTransactionGate = { env: REAL_TRANSACTION_ENV, enabled: gateAberto };

    // TEF-DESTAXA-51.02 / 51.51 — autorização excepcional ISSUED (ainda não consumida)
    // Vínculo operacional: Destaxa + porta COM configurada + pinpad + canal PDV.
    const vinculoOperacional = {
      provedor: 'destaxa',
      portaCom: portaConfigurada,
      pinpadCodigo: String(
        configTef?.pinpadCodigo
        || configTef?.pinpadModelo
        || checks.pinpad?.model
        || ''
      ).trim() || null,
      canal: 'pdv_oficial'
    };
    let autorizacaoExcepcionalId = null;
    const sessaoTef28Ativa = checks.tef28?.sessaoAtiva === true;
    // Com sessão TEF-28 ativa, só permit tipado TEF-28 libera pagamento (não misturar com excepcional legado).
    if (!gateAberto && !tef28Meta && !sessaoTef28Ativa && operacao === OPERACOES.CRT) {
      const {
        encontrarAutorizacaoIssuidaCompativel
      } = require('../destaxa/destaxaAutorizacaoExcepcional');
      const encontrada = encontrarAutorizacaoIssuidaCompativel({
        valorCentavos,
        tipoPdv: dados.tipo,
        operacao: OPERACOES.CRT,
        authorizationId: dados.autorizacaoExcepcionalId || dados.authorizationId || null,
        vinculo: vinculoOperacional
      });
      checks.autorizacaoExcepcional = {
        encontrada: encontrada.ok === true,
        authorizationId: encontrada.autorizacao?.authorizationId || null,
        status: encontrada.autorizacao?.status || null,
        codigo: encontrada.ok ? null : (encontrada.codigo || null),
        vinculo: vinculoOperacional
      };
      if (encontrada.ok) {
        autorizacaoExcepcionalId = encontrada.autorizacao.authorizationId;
      }
    } else {
      checks.autorizacaoExcepcional = {
        encontrada: false,
        authorizationId: null,
        status: null,
        codigo: null,
        vinculo: vinculoOperacional,
        viaTef28: Boolean(tef28Meta),
        sessaoTef28Ativa
      };
    }

    const contexto = {
      operacao: operacaoEfetiva,
      valorCentavos,
      camposEntrada: entradaOperacao.campos,
      tipoPdv,
      tipoCartaoDestaxa,
      formaPagamentoDestaxa,
      clientInitializationCode: checks.client.clientInitializationCode,
      autorizacaoExcepcionalId,
      tef28: tef28Meta,
      vinculoOperacional,
      checks
    };

    if (tef28Meta && dados.confirmacao_manual_operador !== true && !homologacaoDiaHabilitada()) {
      return {
        pronto: false,
        readiness: READINESS_REAL,
        contexto,
        resposta: this._respostaBloqueio(
          'TEF28_CONFIRMACAO_MANUAL_OBRIGATORIA',
          'Confirmação manual do operador é obrigatória antes de consumir o permit TEF-28 e iniciar TX_START.',
          checks,
          { tipoErro: 'pre_condicao', readiness: READINESS_REAL }
        )
      };
    }

    if (!gateAberto && !autorizacaoExcepcionalId && !tef28Meta && !homologacaoDiaHabilitada()) {
      const codigoTef28 = checks.tef28?.codigo || null;
      const orientacaoTef28 = sessaoTef28Ativa
        ? ` Sessão TEF-28 ativa, mas sem permit ISSUED compatível (${codigoTef28 || 'TEF28_PERMIT_AUSENTE'}).`
          + ' Vincule uma venda nova ao slot da modalidade e confirme o operador.'
        : ' Gate global permanece OFF. Ative a sessão TEF-28, vincule venda nova ao slot e confirme o operador.';
      return {
        pronto: false,
        readiness: READINESS_REAL,
        contexto,
        resposta: this._respostaBloqueio(
          sessaoTef28Ativa
            ? (codigoTef28 || ERROS.DESTAXA_REAL_TRANSACTION_DISABLED)
            : ERROS.DESTAXA_REAL_TRANSACTION_DISABLED,
          `Caminho ${operacaoEfetiva} real pronto; transação bloqueada pelo gate financeiro (${REAL_TRANSACTION_ENV} != 1).`
            + orientacaoTef28,
          checks,
          { tipoErro: 'gate_financeiro', readiness: READINESS_REAL }
        )
      };
    }

    return {
      pronto: true,
      readiness: READINESS_REAL,
      contexto,
      autorizacaoExcepcionalId,
      tef28: tef28Meta
    };
  }

  _mapearResultadoCrt(resultado, contexto) {
    const classificacao = resultado.classificacao || null;
    const status = STATUS_POR_CLASSIFICACAO[classificacao] || tefContrato.STATUS.ERRO;
    // TEF-DESTAXA-51.25 — evidências oficiais do retorno 00 (não usar só FINALIZE)
    const evidencias = resultado.evidencias
      || extrairEvidenciasRetorno00(resultado);
    const parametros = {
      ...(evidencias.parametros || parseParametrosDestaxa(resultado.saida) || {})
    };
    const operacaoCtx = String(
      contexto?.operacao
      || contexto?.checks?.crt?.operation
      || resultado?.operacao
      || OPERACOES.CRT
    ).toUpperCase();
    const qrPix = extrairQrPixDaAcao(resultado.acao || null);
    const acao = resultado.acao
      ? {
        tipo: resultado.acao.tipo || null,
        mensagem: resultado.acao.mensagem || '',
        opcoes: resultado.acao.opcoes || null,
        tipoDado: resultado.acao.tipoDado || null,
        mascara: resultado.acao.mascara || null,
        chave: resultado.acao.chave || null,
        timeout: resultado.acao.timeout || null,
        pix_copia_cola: qrPix.pixCopiaCola,
        pix_qr_png_base64: qrPix.pixQrPngBase64,
        exibir_qr_tela: qrPix.exibirQrTela === true
      }
      : null;

    // TEF-DESTAXA-51.54 — CNPJ fiscal = somente parametros.transacao_rede_cnpj (14 dígitos).
    // Proibido: CNPJ Destaxa do comprovante/conf, provedor, terminal ou estabelecimento.
    const cnpjCredenciadora = evidencias.cnpj_credenciadora
      || extrairCnpjCredenciadoraDeParametros(parametros);
    const adquirente = evidencias.adquirente
      || (parametros.transacao_rede != null && String(parametros.transacao_rede).trim()
        ? String(parametros.transacao_rede).trim()
        : null);
    const bandeira = evidencias.bandeira
      || (parametros.transacao_administradora != null && String(parametros.transacao_administradora).trim()
        ? String(parametros.transacao_administradora).trim()
        : null);

    // PIX: docs/06 — transacao_autorizacao = txid do PSP recebedor.
    const autorizacaoOuTxid = evidencias.autorizacao
      || parametros.transacao_autorizacao
      || null;
    const pixCopiaCola = qrPix.pixCopiaCola
      || contexto?.pixCopiaCola
      || null;

    return {
      ...tefContrato.criarRespostaAutorizacao({
        sucesso: resultado.sucesso === true,
        status,
        nsu: evidencias.nsu || parametros.transacao_nsu || null,
        autorizacao: autorizacaoOuTxid,
        cnpj_credenciadora: cnpjCredenciadora,
        adquirente,
        bandeira,
        comprovanteCliente: evidencias.comprovanteCliente
          || parametros.transacao_comprovante_1via
          || null,
        comprovanteLoja: evidencias.comprovanteLoja
          || parametros.transacao_comprovante_2via
          || null,
        provedor: PROVIDER,
        transacaoId: resultado.contexto?.transactionId || null,
        codigo: resultado.codigoDestaxa || resultado.codigo || null,
        mensagem: parametros.mensagem
          || resultado.mensagem
          || resultado.descricao
          || '',
        payloadRetorno: {
          operacao: operacaoCtx,
          codigoDestaxa: resultado.codigoDestaxa || null,
          estado: resultado.estado || null,
          acao,
          parametros,
          cnpj_credenciadora: cnpjCredenciadora,
          pix_copia_cola: pixCopiaCola,
          pix_qr_png_base64: qrPix.pixQrPngBase64,
          exibir_qr_tela: qrPix.exibirQrTela === true || Boolean(pixCopiaCola),
          txid: operacaoCtx === OPERACOES.PIX ? autorizacaoOuTxid : null,
          evidenciasDestaxa00: {
            transacao_nsu: evidencias.transacao_nsu,
            transacao_autorizacao: evidencias.transacao_autorizacao,
            transacao_comprovante_1via: evidencias.transacao_comprovante_1via,
            transacao_comprovante_2via: evidencias.transacao_comprovante_2via,
            transacao_rede_cnpj: evidencias.transacao_rede_cnpj || null,
            saidaOriginal: evidencias.saidaOriginal || null
          }
        },
        modo: this.modo,
        financialState: resultado.financialState || null,
        protocolState: resultado.estado || null,
        retryAllowed: false,
        retryReason: resultado.retryReason || null
      }),
      pix_copia_cola: pixCopiaCola,
      pix_qr_png_base64: qrPix.pixQrPngBase64,
      exibir_qr_tela: qrPix.exibirQrTela === true || Boolean(pixCopiaCola),
      txid: operacaoCtx === OPERACOES.PIX ? autorizacaoOuTxid : null,
      transactionAttempted: true,
      requerContinuacao: resultado.requerContinuacao === true,
      requerFinalizacao: classificacao === CLASSIFICACAO_CODIGO.SUCCESS,
      acao,
      evidenciasDestaxa00: evidencias,
      clientInitializationCode: contexto.clientInitializationCode,
      transactionCode: resultado.codigoDestaxa || null
    };
  }

  /**
   * CRT real (fluxo TefManager): validações → persistência obrigatória → gate → ciclo
   * completo no mesmo bridge/host: TX_START → (99 → TX_CONTINUE)* → TX_FINALIZE(0).
   * Não repete TX_START. Não trata 99 como aprovação. Timeout → inconclusivo (sem cancel).
   * MRT-27: chamada direta sem TefManager/persistência é bloqueada (exceto harness simulado gate OFF).
   * @param {object} dados - { tipo, valor | valorCentavos, respostasContinuidade?, venda_id? }
   * @param {object} [preparacao] - resultado de prepararAutorizacao (+ transactionId + persistenciaConfirmada)
   */
  async autorizarPagamento(dados = {}, preparacao = null) {
    const preparo = preparacao?.pronto === true ? preparacao : await this.prepararAutorizacao(dados);
    if (!preparo.pronto) {
      return preparo.resposta;
    }

    // TEF-DESTAXA-51.02 / TEF-28 — consumo atômico do permit ANTES de TX
    let exceptionalPermit = null;
    const authExcepcionalId = preparo.autorizacaoExcepcionalId
      || preparo.contexto?.autorizacaoExcepcionalId
      || dados.autorizacaoExcepcionalId
      || null;
    let tef28Meta = preparo.tef28 || preparo.contexto?.tef28 || null;
    if (!transacaoRealHabilitada()) {
      if (homologacaoDiaHabilitada()) {
        exceptionalPermit = mintPermitHomologacaoDia({
          valorCentavos: preparo.contexto?.valorCentavos,
          tipoPdv: preparo.contexto?.tipoPdv || dados.tipo,
          operacao: preparo.contexto?.operacao || OPERACOES.CRT,
          vendaId: dados.venda_id,
          tefTransacaoId: dados.transacao_id || dados.transactionId || null
        });
      } else if (tef28Meta) {
        const {
          consumirPermitFaseTef28Atomico,
          FASES
        } = require('../destaxa/destaxaHomologacaoTef28Ativacao');
        const consumo28 = consumirPermitFaseTef28Atomico({
          slot_id: tef28Meta.slotId,
          fase: FASES.PAGAMENTO,
          modalidade: preparo.contexto?.tipoPdv || dados.tipo || tef28Meta.modalidade,
          valor_centavos: preparo.contexto?.valorCentavos,
          venda_id: tef28Meta.vendaId != null ? tef28Meta.vendaId : dados.venda_id,
          confirmacao_manual_operador: dados.confirmacao_manual_operador === true
            || dados.confirmar_operador === true
        });
        if (!consumo28.ok || !consumo28.permit) {
          return this._respostaBloqueio(
            consumo28.codigo || ERROS.DESTAXA_REAL_TRANSACTION_DISABLED,
            consumo28.mensagem || 'Falha ao consumir permit TEF-28',
            {
              ...(preparo.contexto?.checks || {}),
              tef28Consumo: {
                ok: false,
                codigo: consumo28.codigo || null,
                slotId: tef28Meta.slotId
              }
            },
            { tipoErro: 'gate_financeiro', readiness: READINESS_REAL }
          );
        }
        exceptionalPermit = consumo28.permit;
        // Alinha meta ao valor efetivo sincronizado no consumo (2º PIX ≠ stamp 100).
        if (exceptionalPermit) {
          tef28Meta = {
            ...tef28Meta,
            valorCentavos: exceptionalPermit.valorCentavos,
            vendaId: exceptionalPermit.vendaId != null
              ? exceptionalPermit.vendaId
              : tef28Meta.vendaId
          };
        }
      } else if (!authExcepcionalId) {
        return this._respostaBloqueio(
          ERROS.DESTAXA_REAL_TRANSACTION_DISABLED,
          `Transação Destaxa real desabilitada: ${REAL_TRANSACTION_ENV} != 1`,
          preparo.contexto?.checks || {},
          { tipoErro: 'gate_financeiro', readiness: READINESS_REAL }
        );
      } else {
        const {
          consumirAutorizacaoExcepcionalAtomico
        } = require('../destaxa/destaxaAutorizacaoExcepcional');
        const consumo = consumirAutorizacaoExcepcionalAtomico({
          authorizationId: authExcepcionalId,
          valorCentavos: preparo.contexto?.valorCentavos,
          tipoPdv: preparo.contexto?.tipoPdv || dados.tipo,
          operacao: preparo.contexto?.operacao || OPERACOES.CRT,
          vinculo: preparo.contexto?.vinculoOperacional || null
        });
        if (!consumo.ok || !consumo.permit) {
          return this._respostaBloqueio(
            consumo.codigo || ERROS.DESTAXA_REAL_TRANSACTION_DISABLED,
            consumo.mensagem || 'Falha ao consumir autorização excepcional',
            {
              ...(preparo.contexto?.checks || {}),
              autorizacaoExcepcionalConsumo: {
                ok: false,
                codigo: consumo.codigo || null,
                authorizationId: authExcepcionalId
              }
            },
            { tipoErro: 'gate_financeiro', readiness: READINESS_REAL }
          );
        }
        exceptionalPermit = consumo.permit;
      }
    }

    // MRT-27 — bloquear bypass de produção antes de qualquer chamada financeira à DLL
    const {
      validarPersistenciaAntesEnvioFinanceiro,
      ERROS_PERSISTENCIA
    } = require('../tefPersistenciaObrigatoria');
    const guardPersistencia = validarPersistenciaAntesEnvioFinanceiro(preparacao, dados, {
      gateOn: transacaoRealHabilitada() || Boolean(exceptionalPermit)
    });
    if (!guardPersistencia.ok) {
      return this._respostaBloqueio(
        guardPersistencia.codigo || ERROS.TEF_PERSISTENCIA_OBRIGATORIA || ERROS_PERSISTENCIA.OBRIGATORIA,
        guardPersistencia.mensagem,
        preparo.contexto?.checks || {},
        { tipoErro: 'persistencia_obrigatoria' }
      );
    }

    // MRT-31 — evidência: Adapter aceitou identidade persistida (antes do gate/DLL)
    try {
      const { registrarEtapaFluxo, ETAPAS_FLUXO } = require('../destaxa/destaxaFluxoInstrumentacao');
      registrarEtapaFluxo(ETAPAS_FLUXO.ADAPTER_AUTORIZADO, {
        operation_id: preparacao?.operation_id || dados.operation_id || null,
        transactionId: guardPersistencia.transactionId,
        venda_id: dados.venda_id != null ? dados.venda_id : null,
        fingerprint: preparacao?.fingerprint || dados._fingerprint || null,
        provedor: 'destaxa'
      }, {
        persistenciaConfirmada: true,
        gateFinanceiro: transacaoRealHabilitada() === true,
        autorizacaoExcepcional: Boolean(exceptionalPermit),
        preparacaoPronta: true
      });
    } catch (_) { /* instrumentação best-effort */ }

    const habilitacao = await this.bridge.habilitarTransacaoReal(
      exceptionalPermit ? { exceptionalPermit } : {}
    );
    if (!habilitacao.sucesso) {
      return this._respostaBloqueio(habilitacao.codigo, habilitacao.mensagem, preparo.contexto.checks, {
        tipoErro: habilitacao.codigo === ERROS.DESTAXA_REAL_TRANSACTION_DISABLED ? 'gate_financeiro' : 'pre_condicao'
      });
    }

    const { executarCicloCrt } = require('../destaxa/destaxaCrtCicloOrquestracao');
    const transactionId = guardPersistencia.transactionId
      || preparacao?.transactionId
      || dados.transacao_id
      || null;
    const ciclo = await executarCicloCrt({
      bridge: this.bridge,
      operacao: preparo.contexto.operacao,
      camposEntrada: preparo.contexto.camposEntrada,
      transactionId,
      exceptionalPermit,
      tef28Meta,
      vendaId: dados.venda_id != null ? Number(dados.venda_id) : null,
      empresaId: dados.empresa_id != null ? dados.empresa_id : null,
      valorCentavos: preparo.contexto.valorCentavos,
      exigirPersistencia: true,
      exigirEvidenciasAntesFinalize: true,
      respostasContinuidade: dados.respostasContinuidade || dados.continuidade || [],
      maxContinues: dados.maxContinuesCrt,
      persistirRespostaAntesContinue: (continuidade) =>
        this._persistirRespostaContinuidade({
          ...continuidade,
          idempotencyKey: guardPersistencia.idempotencyKey
            || preparacao?.idempotency_key
            || dados.idempotency_key,
          permitirCriarSolicitacao: true
        }),
      persistirEvidenciasAntesFinalize: (payload) =>
        this._persistirEvidenciasRetorno00({
          ...payload,
          idempotencyKey: guardPersistencia.idempotencyKey
            || preparacao?.idempotency_key
            || dados.idempotency_key
        })
    });

    // Recusa pré-TX (validação PIX): devolve permit ISSUED para não travar cobranças seguintes.
    // Timeout/inconclusivo sem NSU (Destaxa 09/78): idem — slot não pode ficar PAGAMENTO_EM_CURSO.
    const cicloSemEvidenciaFinanceira = !String(ciclo?.nsu || ciclo?.resultadoUltimo?.nsu || '').trim()
      && !String(ciclo?.autorizacao || ciclo?.resultadoUltimo?.autorizacao || '').trim();
    const restaurarSlotPosCiclo = tef28Meta
      && ciclo
      && ciclo.ciclo
      && (
        (
          ciclo.ciclo.txStartExecutado === false
          && (
            ciclo.codigo === ERROS.DESTAXA_OPERACAO_NAO_PERMITIDA
            || /permit TEF-28 PIX ausente|inválido ou desvinculado/i.test(String(ciclo.mensagem || ''))
          )
        )
        || (
          (ciclo.inconclusivo === true || ciclo.reconciliacaoObrigatoria === true)
          && ciclo.requerContinuacao !== true
          && cicloSemEvidenciaFinanceira
        )
      );
    if (restaurarSlotPosCiclo) {
      try {
        const {
          restaurarPermitPagamentoPreTxAtomico
        } = require('../destaxa/destaxaHomologacaoTef28Ativacao');
        const rb = restaurarPermitPagamentoPreTxAtomico({
          slot_id: tef28Meta.slotId,
          motivo: ciclo.inconclusivo === true || ciclo.reconciliacaoObrigatoria === true
            ? `ADAPTER_CICLO_TIMEOUT_SEM_NSU:${ciclo.codigo || 'INCONCLUSIVO'}`
            : `ADAPTER_CICLO_PRE_TX:${ciclo.codigo || 'RECUSA'}`
        });
        ciclo.rollbackPermitPagamentoPreTx = {
          ok: rb.ok === true,
          codigo: rb.codigo || null
        };
      } catch (_) { /* best-effort */ }
    }

    const vinculo = {
      venda_id: dados.venda_id != null ? dados.venda_id : null,
      pdv_codigo: dados.pdv_codigo || dados.pdvCodigo || this.config.pdvCodigo || null,
      caixa_codigo: dados.caixa_codigo || dados.caixaCodigo || this.config.caixaCodigo || null,
      transactionId: ciclo.transactionId || transactionId
    };

    if (ciclo && ciclo.recusaLocalAntesDoEnvio === true) {
      try {
        const { registrarRecusaLocalAntesDoEnvio } = require('../registrarRecusaLocalAntesDoEnvio');
        const { leitorTransacaoParaReconciliacao } = require('../leitorTransacaoReconciliacao');
        const { gravarRecusaLocalAntesDoEnvio } = require('../gravarRecusaLocalAntesDoEnvio');
        const sessaoAtual = this.bridge && this.bridge.client && typeof this.bridge.client.getEstado === 'function'
          ? this.bridge.client.getEstado().hostSessionId
          : null;
        ciclo.registroRecusaLocal = await registrarRecusaLocalAntesDoEnvio({
          transacaoId,
          evidencia: ciclo.evidenciaRecusaLocal,
          contexto: {
            transacaoId,
            vendaId: dados.venda_id,
            empresaId: dados.empresa_id != null ? dados.empresa_id : null,
            hostSessionId: sessaoAtual
          },
          leitor: leitorTransacaoParaReconciliacao,
          gravador: gravarRecusaLocalAntesDoEnvio
        });
      } catch (_) {
        ciclo.registroRecusaLocal = { registrado: false, motivo: 'PERSISTENCIA_FALHOU' };
      }
      if (!ciclo.registroRecusaLocal || ciclo.registroRecusaLocal.registrado !== true) {
        ciclo.recusaLocalAntesDoEnvio = false;
        ciclo.inconclusivo = true;
        ciclo.reconciliacaoObrigatoria = true;
        ciclo.financialState = 'UNKNOWN';
        ciclo.status = 'pendente';
      }
    }

    return this._mapearSaidaCiclo(ciclo, preparo.contexto, vinculo, transactionId);
  }

  _fonteEvidenciasCiclo(ciclo, transactionId) {
    const inicio = ciclo?.resultadoInicio || null;
    const evidencias = ciclo?.evidencias
      || (inicio ? extrairEvidenciasRetorno00(inicio) : null);
    return {
      resultadoFonte: inicio || ciclo?.resultadoUltimo || null,
      evidencias,
      transactionId: ciclo?.transactionId || transactionId || null
    };
  }

  _mapearSaidaCiclo(ciclo, contextoChecks, vinculo, transactionId) {
    const { CICLO_ERROS } = require('../destaxa/destaxaCrtCicloOrquestracao');
    const {
      normalizarAcaoContinuidade
    } = require('../destaxa/destaxaContinuidadeContrato');
    const { resultadoFonte, evidencias } = this._fonteEvidenciasCiclo(ciclo, transactionId);

    if (ciclo.recusaLocalAntesDoEnvio === true && ciclo.registroRecusaLocal?.registrado === true) {
      return {
        sucesso: false,
        status: tefContrato.STATUS.NAO_REALIZADA,
        codigo: ciclo.codigo,
        mensagem: ciclo.mensagem,
        financialState: 'INEXISTENT',
        nsu: null,
        autorizacao: null,
        retryAllowed: false,
        inconclusivo: false,
        reconciliacaoObrigatoria: false,
        recusaLocalAntesDoEnvio: true,
        registroRecusaLocal: ciclo.registroRecusaLocal,
        evidenciaRecusaLocal: ciclo.evidenciaRecusaLocal,
        transactionAttempted: false,
        local: true,
        cicloCrt: ciclo.ciclo,
        vinculoVendaPdv: vinculo
      };
    }

    if (ciclo.falhaComunicacaoPinpad === true
      || ciclo.codigo === CICLO_ERROS.FALHA_PINPAD
      || ciclo.codigo === ERROS.DESTAXA_PINPAD_COMUNICACAO_FALHOU) {
      return {
        sucesso: false,
        status: tefContrato.STATUS.NAO_REALIZADA,
        codigo: ciclo.codigo || ERROS.DESTAXA_PINPAD_COMUNICACAO_FALHOU,
        codigoDestaxa: ciclo.codigoDestaxa || null,
        mensagem: ciclo.mensagem
          || 'Falha de conexão com o PinPad. Transação não realizada — nenhuma cobrança foi enviada.',
        financialState: 'INEXISTENT',
        nsu: null,
        autorizacao: null,
        retryAllowed: false,
        inconclusivo: false,
        reconciliacaoObrigatoria: false,
        transactionAttempted: true,
        falhaComunicacaoPinpad: true,
        cicloCrt: ciclo.ciclo,
        vinculoVendaPdv: vinculo
      };
    }

    if (ciclo.inconclusivo === true || ciclo.reconciliacaoObrigatoria === true) {
      const fonte = resultadoFonte || ciclo.resultadoUltimo || {
        sucesso: false,
        codigoDestaxa: ciclo.codigoDestaxa,
        codigo: ciclo.codigo,
        mensagem: ciclo.mensagem,
        financialState: ciclo.financialState,
        estado: ciclo.estado,
        retryAllowed: false
      };
      return {
        ...this._mapearResultadoCrt({
          ...fonte,
          evidencias: evidencias || fonte.evidencias || null,
          sucesso: false,
          financialState: ciclo.financialState || fonte.financialState || 'UNKNOWN',
          retryAllowed: false
        }, contextoChecks || {}),
        sucesso: false,
        status: tefContrato.STATUS.PENDENTE,
        codigo: ciclo.codigo || CICLO_ERROS.INCONCLUSIVO,
        mensagem: ciclo.mensagem,
        financialState: ciclo.financialState || 'UNKNOWN',
        retryAllowed: false,
        inconclusivo: true,
        reconciliacaoObrigatoria: true,
        evidenciasPersistidas: ciclo.evidenciasPersistidas === true,
        finalizeExecutado: ciclo.finalizeExecutado === true,
        bloqueadoA1: ciclo.bloqueadoA1 === true,
        a1: ciclo.a1 || null,
        transactionAttempted: true,
        cicloCrt: ciclo.ciclo,
        vinculoVendaPdv: vinculo
      };
    }

    if (ciclo.codigo === CICLO_ERROS.HOST_BUSY || ciclo.codigo === CICLO_ERROS.HOST_ENCERRADO) {
      return {
        ...this._respostaBloqueio(ciclo.codigo, ciclo.mensagem, contextoChecks?.checks || {}, {
          tipoErro: 'infraestrutura'
        }),
        transactionAttempted: ciclo.ciclo?.txStartExecutado === true,
        retryAllowed: false,
        cicloCrt: ciclo.ciclo,
        vinculoVendaPdv: vinculo
      };
    }

    if (ciclo.codigo === CICLO_ERROS.CONTINUIDADE_SEM_RESPOSTA || ciclo.requerContinuacao === true) {
      const acao = normalizarAcaoContinuidade(ciclo.acao || ciclo.resultadoUltimo?.acao);
      return {
        ...this._mapearResultadoCrt(ciclo.resultadoUltimo || {
          sucesso: false,
          codigoDestaxa: '99',
          requerContinuacao: true,
          acao: ciclo.acao,
          mensagem: ciclo.mensagem,
          retryAllowed: false
        }, contextoChecks || {}),
        sucesso: false,
        status: tefContrato.STATUS.PENDENTE,
        codigo: ciclo.codigo || CICLO_ERROS.CONTINUIDADE_SEM_RESPOSTA,
        mensagem: ciclo.mensagem,
        retryAllowed: false,
        requerContinuacao: true,
        acao,
        solicitadaEm: ciclo.solicitadaEm || null,
        transactionAttempted: true,
        cicloCrt: ciclo.ciclo,
        vinculoVendaPdv: vinculo
      };
    }

    if (ciclo.timeoutQrPix === true || (ciclo.status === 'nao_realizada' && ciclo.conclusivo === true)) {
      const mapeado = this._mapearResultadoCrt(ciclo.resultadoUltimo || {
        sucesso: false,
        codigoDestaxa: ciclo.codigoDestaxa || ciclo.codigo,
        mensagem: ciclo.mensagem,
        financialState: 'INEXISTENT'
      }, contextoChecks || {});
      return {
        ...mapeado,
        sucesso: false,
        status: tefContrato.STATUS.NAO_REALIZADA,
        codigo: ciclo.codigo || mapeado.codigo,
        mensagem: ciclo.mensagem || mapeado.mensagem,
        financialState: 'INEXISTENT',
        nsu: null,
        autorizacao: null,
        timeoutQrPix: true,
        inconclusivo: false,
        reconciliacaoObrigatoria: false,
        retryAllowed: false,
        cicloCrt: ciclo.ciclo,
        vinculoVendaPdv: vinculo
      };
    }

    if (ciclo.negado === true) {
      const mapeado = this._mapearResultadoCrt(ciclo.resultadoUltimo, contextoChecks || {});
      return {
        ...mapeado,
        sucesso: false,
        status: tefContrato.STATUS.NEGADO,
        retryAllowed: false,
        cicloCrt: ciclo.ciclo,
        vinculoVendaPdv: vinculo
      };
    }

    if (ciclo.sucesso === true && ciclo.conclusivo === true) {
      // TEF-DESTAXA-51.25 — mapear evidências de resultadoInicio (00), não de FINALIZE
      const fonte00 = ciclo.resultadoInicio || resultadoFonte || ciclo.resultadoUltimo || {};
      const mapeado = this._mapearResultadoCrt({
        ...fonte00,
        saida: fonte00.saida || evidencias?.saidaOriginal || '',
        evidencias: ciclo.evidencias || evidencias || null,
        sucesso: true,
        codigoDestaxa: ciclo.codigoDestaxa || '00',
        classificacao: CLASSIFICACAO_CODIGO.SUCCESS,
        financialState: ciclo.financialState || 'CONFIRMED_SUCCESS',
        contexto: {
          ...(fonte00.contexto || {}),
          transactionId: ciclo.transactionId || transactionId
        },
        retryAllowed: false
      }, contextoChecks || {});
      return {
        ...mapeado,
        sucesso: true,
        status: tefContrato.STATUS.APROVADO,
        retryAllowed: false,
        evidenciasPersistidas: ciclo.evidenciasPersistidas === true,
        finalizeExecutado: ciclo.finalizeExecutado === true,
        confirmacao: ciclo.confirmacao,
        cicloCrt: ciclo.ciclo,
        vinculoVendaPdv: vinculo,
        requerFinalizacao: false,
        requerContinuacao: false
      };
    }

    return {
      ...this._mapearResultadoCrt(ciclo.resultadoUltimo || {
        sucesso: false,
        codigo: ciclo.codigo,
        mensagem: ciclo.mensagem,
        retryAllowed: false
      }, contextoChecks || {}),
      retryAllowed: false,
      cicloCrt: ciclo.ciclo,
      vinculoVendaPdv: vinculo
    };
  }

  /**
   * MRT-22 — Continuidade CRT (COLETA/OPCAO) no mesmo Native Host.
   * Não chama TX_START. Não gera nova cobrança.
   */
  async continuarPagamento(dados = {}) {
    const { continuarCicloCrt } = require('../destaxa/destaxaCrtCicloOrquestracao');
    const {
      normalizarAcaoContinuidade,
      normalizarTimestampSolicitacao99,
      validarContinuidadeCompleta,
      ERROS_CONTINUIDADE
    } = require('../destaxa/destaxaContinuidadeContrato');
    const persistencia = require('../destaxa/destaxaContinuidadePersistencia');

    const transactionId = dados.transacao_id || dados.transacaoId || dados.transactionId || null;
    if (transactionId == null || String(transactionId).trim() === '') {
      return this._respostaContinuidadeBloqueada(
        ERROS_CONTINUIDADE.IDENTIDADE_AUSENTE,
        'Continuidade recusada: transactionId ausente'
      );
    }

    let recuperacao;
    try {
      recuperacao = await persistencia.recuperarSolicitacao99(transactionId);
    } catch (error) {
      return this._respostaContinuidadeBloqueada(
        ERROS_CONTINUIDADE.PERSISTENCIA_FALHOU,
        `Continuidade recusada: leitura da solicitação 99 falhou: ${error.message}`
      );
    }
    if (!recuperacao?.ok) {
      return this._respostaContinuidadeBloqueada(
        recuperacao?.codigo || 'DESTAXA_CONTINUIDADE_SEM_SOLICITACAO',
        'Continuidade recusada: solicitação 99 durável não encontrada'
      );
    }

    const solicitacao99 = recuperacao.solicitacao99;
    const solicitadaEm = normalizarTimestampSolicitacao99(solicitacao99.solicitadaEm);
    const acaoPersistida = normalizarAcaoContinuidade(solicitacao99.acao);
    const acaoInformada = dados.acao ? normalizarAcaoContinuidade(dados.acao) : acaoPersistida;
    if (!solicitadaEm
      || !normalizarTimestampSolicitacao99(dados.solicitadaEm)
      || normalizarTimestampSolicitacao99(dados.solicitadaEm) !== solicitadaEm
      || (dados.acao && JSON.stringify(acaoInformada) !== JSON.stringify(acaoPersistida))
      || (dados.idempotency_key
        && String(dados.idempotency_key) !== String(recuperacao.identidade?.idempotency_key || ''))) {
      return this._respostaContinuidadeBloqueada(
        ERROS_CONTINUIDADE.IDENTIDADE_DIVERGENTE,
        'Continuidade recusada: timestamp, ação ou identidade diverge da solicitação 99 persistida'
      );
    }
    if (dados.identidadePersistida
      && ['transactionId', 'operation_id', 'idempotency_key', 'fingerprint']
        .some((campo) => String(dados.identidadePersistida[campo] || '')
          !== String(recuperacao.identidade?.[campo] || ''))) {
      return this._respostaContinuidadeBloqueada(
        ERROS_CONTINUIDADE.IDENTIDADE_DIVERGENTE,
        'Continuidade recusada: identidade completa diverge do registro persistido'
      );
    }

    const acao = acaoPersistida;
    let respostaBruta = dados.resposta_continuidade ?? dados.resposta ?? dados.respostaOperador;
    if (respostaBruta == null) {
      let respostaRecuperada;
      try {
        respostaRecuperada = await persistencia.recuperarRespostaOperador(transactionId, {
          solicitadaEm,
          acao,
          identidadeEsperada: recuperacao.identidade
        });
      } catch (error) {
        return this._respostaContinuidadeBloqueada(
          ERROS_CONTINUIDADE.PERSISTENCIA_FALHOU,
          `Continuidade recusada: releitura da resposta persistida falhou: ${error.message}`
        );
      }
      if (!respostaRecuperada?.ok) {
        return this._respostaContinuidadeBloqueada(
          respostaRecuperada?.codigo || ERROS_CONTINUIDADE.PERSISTENCIA_FALHOU,
          respostaRecuperada?.mensagem || 'Continuidade recusada: resposta persistida não encontrada'
        );
      }
      respostaBruta = respostaRecuperada.resposta;
    }
    const validacao = validarContinuidadeCompleta({
      acao,
      respostaBruta,
      transactionId,
      idempotencyKeyInformada: dados.idempotency_key || dados.idempotencyKey || null,
      idempotencyKeyPersistida: recuperacao.identidade?.idempotency_key || null,
      solicitadaEm,
      ambienteOperador: dados.ambienteOperador || null,
      registrarDuplicata: false
    });
    if (!validacao.ok) {
      const timeoutOuDup = validacao.codigo === 'DESTAXA_CONTINUIDADE_TIMEOUT'
        || validacao.codigo === 'DESTAXA_CONTINUIDADE_RESPOSTA_DUPLICADA'
        || validacao.codigo === 'DESTAXA_PDV_SEM_TTY'
        || validacao.codigo === 'DESTAXA_PDV_SEM_OPERADOR';
      return {
        sucesso: false,
        status: tefContrato.STATUS.PENDENTE,
        codigo: validacao.codigo,
        mensagem: validacao.mensagem,
        retryAllowed: false,
        requerContinuacao: !timeoutOuDup,
        inconclusivo: validacao.codigo === 'DESTAXA_CONTINUIDADE_TIMEOUT',
        financialState: validacao.financialStateHint || null,
        reconciliacaoObrigatoria: validacao.reconciliacaoObrigatoria === true,
        acao,
        transactionAttempted: false,
        vinculoVendaPdv: {
          venda_id: dados.venda_id != null ? dados.venda_id : null,
          transactionId
        }
      };
    }

    const ciclo = await continuarCicloCrt({
      bridge: this.bridge,
      transactionId: validacao.transactionId || transactionId,
      respostaOperador: validacao.resposta,
      respostasContinuidade: dados.respostasContinuidade || [],
      acaoAtual: validacao.acao || acao,
      solicitadaEm,
      maxContinues: dados.maxContinuesCrt,
      exigirEvidenciasAntesFinalize: true,
      persistirRespostaAntesContinue: (continuidade) =>
        this._persistirRespostaContinuidade({
          ...continuidade,
          idempotencyKey: recuperacao.identidade?.idempotency_key,
          identidadeEsperada: dados.identidadePersistida || recuperacao.identidade,
          exigirRespostaPersistida: dados.exigirRespostaPersistida === true,
          permitirCriarSolicitacao: true
        }),
      persistirEvidenciasAntesFinalize: (payload) =>
        this._persistirEvidenciasRetorno00({
          ...payload,
          idempotencyKey: recuperacao.identidade?.idempotency_key
        })
    });

    const vinculo = {
      venda_id: dados.venda_id != null ? dados.venda_id : null,
      pdv_codigo: dados.pdv_codigo || dados.pdvCodigo || this.config.pdvCodigo || null,
      caixa_codigo: dados.caixa_codigo || dados.caixaCodigo || this.config.caixaCodigo || null,
      transactionId: ciclo.transactionId || transactionId
    };

    return this._mapearSaidaCiclo(ciclo, {}, vinculo, transactionId);
  }

  _respostaContinuidadeBloqueada(codigo, mensagem) {
    return {
      sucesso: false,
      status: tefContrato.STATUS.PENDENTE,
      codigo,
      mensagem,
      retryAllowed: false,
      inconclusivo: true,
      financialState: 'UNKNOWN',
      reconciliacaoObrigatoria: true,
      transactionAttempted: false
    };
  }

  /**
   * TEF-DESTAXA-51.25 — persiste NSU/autorização/comprovantes do retorno 00
   * antes de FINALIZE(0). Mantém status pendente. Confirma por re-leitura.
   * Não executa FINALIZE(9) em falha. Não toca operações históricas sem id.
   */
  async _persistirEvidenciasRetorno00({
    transactionId,
    resultado00 = null,
    evidencias = null,
    idempotencyKey = null
  } = {}) {
    const repository = require('../tefRepository');
    const txId = transactionId == null ? '' : String(transactionId).trim();
    if (!txId) {
      return {
        ok: false,
        confirmada: false,
        duravel: false,
        codigo: 'TEF_EVIDENCIAS_SEM_TRANSACTION_ID',
        mensagem: 'Persistência de evidências 00 bloqueada: transactionId ausente'
      };
    }

    const evid = evidencias || extrairEvidenciasRetorno00(resultado00);
    if (evid.completa !== true || !evid.nsu) {
      return {
        ok: false,
        confirmada: false,
        duravel: false,
        codigo: 'TEF_EVIDENCIAS_00_INCOMPLETAS',
        mensagem: 'Persistência de evidências 00 bloqueada: NSU ausente ou parcial',
        evidencias: evid,
        transactionId: txId
      };
    }

    const obter = () => new Promise((resolve, reject) => {
      repository.obterTransacaoPorId(txId, (err, row) => (err ? reject(err) : resolve(row || null)));
    });

    let atual;
    try {
      atual = await obter();
    } catch (error) {
      return {
        ok: false,
        confirmada: false,
        duravel: false,
        codigo: error.code || 'TEF_EVIDENCIAS_LEITURA_FALHOU',
        mensagem: `Falha ao ler transação para evidências 00: ${error.message}`,
        evidencias: evid,
        transactionId: txId
      };
    }

    if (!atual) {
      return {
        ok: false,
        confirmada: false,
        duravel: false,
        codigo: 'TEF_TRANSACAO_NAO_ENCONTRADA',
        mensagem: `Transação ${txId} ausente para persistir evidências 00`,
        evidencias: evid,
        transactionId: txId
      };
    }

    const {
      ehPayloadIndecifravel: payloadTefIndecifravel
    } = require('../tefPayloadIntegridade');
    if (payloadTefIndecifravel(atual)) {
      return {
        ok: false,
        confirmada: false,
        duravel: false,
        codigo: 'TEF_PAYLOAD_INDECIFRAVEL',
        mensagem: `Persistência de evidências 00 bloqueada: payload TEF ${txId} indecifrável`,
        evidencias: evid,
        transactionId: txId
      };
    }

    if (idempotencyKey
      && atual.idempotency_key
      && String(atual.idempotency_key) !== String(idempotencyKey)) {
      return {
        ok: false,
        confirmada: false,
        duravel: false,
        codigo: 'TEF_EVIDENCIAS_IDENTIDADE_DIVERGENTE',
        mensagem: 'Persistência de evidências 00 bloqueada: idempotency_key diverge',
        evidencias: evid,
        transactionId: txId
      };
    }

    const payloadAtual = atual.payload_retorno && typeof atual.payload_retorno === 'object'
      ? { ...atual.payload_retorno }
      : {};
    const blocoExistente = payloadAtual.evidenciasDestaxa00;
    if (blocoExistente?.confirmada === true
      && String(blocoExistente.transacao_nsu || '') === String(evid.nsu)
      && String(atual.nsu || '') === String(evid.nsu)
      && (evid.autorizacao == null || String(atual.autorizacao || '') === String(evid.autorizacao))) {
      return {
        ok: true,
        confirmada: true,
        duravel: true,
        idempotente: true,
        transactionId: txId,
        evidencias: evid,
        codigo: 'TEF_EVIDENCIAS_00_JA_PERSISTIDAS'
      };
    }

    payloadAtual.evidenciasDestaxa00 = {
      transacao_nsu: evid.transacao_nsu,
      transacao_autorizacao: evid.transacao_autorizacao,
      transacao_comprovante_1via: evid.transacao_comprovante_1via,
      transacao_comprovante_2via: evid.transacao_comprovante_2via,
      saidaOriginal: evid.saidaOriginal || null,
      confirmada: true,
      persistidoEm: new Date().toISOString(),
      fase: 'ANTES_FINALIZE_0',
      sprint: 'TEF-DESTAXA-51.25'
    };

    const evidenciaHash = crypto.createHash('sha256').update(JSON.stringify({
      transactionId: txId,
      nsu: String(evid.nsu),
      autorizacao: String(evid.autorizacao || ''),
      comprovanteCliente: String(evid.comprovanteCliente || ''),
      comprovanteLoja: String(evid.comprovanteLoja || '')
    })).digest('hex');

    try {
      await repository.atualizarTransacaoComLog(txId, {
        status: atual.status || 'pendente',
        nsu: evid.nsu,
        autorizacao: evid.autorizacao,
        codigo_transacao: atual.codigo_transacao || null,
        adquirente: atual.adquirente || null,
        bandeira: atual.bandeira || null,
        comprovante_cliente: evid.comprovanteCliente,
        comprovante_estabelecimento: evid.comprovanteLoja,
        payload_retorno: payloadAtual,
        venda_id: atual.venda_id || null
      }, {
        statusEsperado: atual.status,
        payloadEsperado: atual.payload_retorno_criptografado,
        exigirUmaLinha: true
      }, [{
        tipo: 'DESTAXA_EVIDENCIAS_00_PERSISTIDAS',
        mensagem: 'Evidências do retorno 00 persistidas antes do finalize',
        payload: {
          transactionId: txId,
          nsu: String(evid.nsu),
          evidenceHash: evidenciaHash,
          fase: 'ANTES_FINALIZE_0'
        }
      }]);
    } catch (error) {
      return {
        ok: false,
        confirmada: false,
        duravel: false,
        codigo: error.code || 'TEF_EVIDENCIAS_PERSISTENCIA_FALHOU',
        mensagem: `Falha ao gravar evidências 00: ${error.message}`,
        evidencias: evid,
        transactionId: txId
      };
    }

    let relida;
    try {
      relida = await obter();
    } catch (error) {
      return {
        ok: false,
        confirmada: false,
        duravel: false,
        codigo: 'TEF_EVIDENCIAS_CONFIRMACAO_FALHOU',
        mensagem: `Evidências 00 gravadas sem confirmação por re-leitura: ${error.message}`,
        evidencias: evid,
        transactionId: txId
      };
    }

    const nsuOk = relida && String(relida.nsu || '') === String(evid.nsu);
    const authOk = !evid.autorizacao
      || (relida && String(relida.autorizacao || '') === String(evid.autorizacao));
    const blocoOk = relida?.payload_retorno?.evidenciasDestaxa00?.confirmada === true
      && String(relida.payload_retorno.evidenciasDestaxa00.transacao_nsu || '') === String(evid.nsu);

    if (!nsuOk || !authOk || !blocoOk) {
      return {
        ok: false,
        confirmada: false,
        duravel: false,
        codigo: 'TEF_EVIDENCIAS_CONFIRMACAO_DIVERGENTE',
        mensagem: 'Re-leitura não confirmou NSU/autorização/evidênciasDestaxa00',
        evidencias: evid,
        transactionId: txId
      };
    }

    return {
      ok: true,
      confirmada: true,
      duravel: true,
      transactionId: txId,
      evidencias: evid,
      codigo: 'TEF_EVIDENCIAS_00_PERSISTIDAS'
    };
  }

  async _persistirRespostaContinuidade({
    transactionId,
    acao,
    resposta,
    solicitadaEm,
    idempotencyKey,
    identidadeEsperada = null,
    exigirRespostaPersistida = false,
    permitirCriarSolicitacao = false
  }) {
    const {
      normalizarAcaoContinuidade,
      normalizarTimestampSolicitacao99,
      validarContinuidadeCompleta,
      ERROS_CONTINUIDADE
    } = require('../destaxa/destaxaContinuidadeContrato');
    const persistencia = require('../destaxa/destaxaContinuidadePersistencia');
    const timestamp = normalizarTimestampSolicitacao99(solicitadaEm);
    const acaoNormalizada = normalizarAcaoContinuidade(acao);
    if (!timestamp) {
      return {
        ok: false,
        codigo: ERROS_CONTINUIDADE.TIMESTAMP_INVALIDO,
        mensagem: 'TX_CONTINUE bloqueado: timestamp original ausente ou inválido'
      };
    }

    let recuperacao = await persistencia.recuperarSolicitacao99(transactionId);
    const recuperadaTimestamp = normalizarTimestampSolicitacao99(
      recuperacao?.solicitacao99?.solicitadaEm
    );
    if (permitirCriarSolicitacao
      && (!recuperacao.ok
        || recuperadaTimestamp !== timestamp
        || JSON.stringify(normalizarAcaoContinuidade(recuperacao.solicitacao99?.acao))
          !== JSON.stringify(acaoNormalizada))) {
      const solicitacao = await persistencia.registrarSolicitacao99(transactionId, {
        acao: acaoNormalizada,
        solicitadaEm: timestamp
      });
      if (!solicitacao?.ok || solicitacao.duravel !== true || solicitacao.confirmada !== true) {
        return {
          ok: false,
          codigo: solicitacao?.codigo || ERROS_CONTINUIDADE.PERSISTENCIA_FALHOU,
          mensagem: solicitacao?.mensagem || 'Solicitação 99 não confirmada em armazenamento durável'
        };
      }
      recuperacao = await persistencia.recuperarSolicitacao99(transactionId);
    }
    if (!recuperacao?.ok) {
      return {
        ok: false,
        codigo: recuperacao?.codigo || ERROS_CONTINUIDADE.PERSISTENCIA_FALHOU,
        mensagem: 'TX_CONTINUE bloqueado: solicitação 99 não pode ser relida'
      };
    }

    const stored = recuperacao.solicitacao99;
    const storedTime = normalizarTimestampSolicitacao99(stored.solicitadaEm);
    const storedAction = normalizarAcaoContinuidade(stored.acao);
    if (storedTime !== timestamp
      || JSON.stringify(storedAction) !== JSON.stringify(acaoNormalizada)
      || String(recuperacao.identidade?.transactionId || '') !== String(transactionId)
      || (idempotencyKey
        && String(recuperacao.identidade?.idempotency_key || '') !== String(idempotencyKey))
      || (identidadeEsperada
        && JSON.stringify(recuperacao.identidade) !== JSON.stringify(identidadeEsperada))) {
      return {
        ok: false,
        codigo: ERROS_CONTINUIDADE.IDENTIDADE_DIVERGENTE,
        mensagem: 'TX_CONTINUE bloqueado: solicitação 99 ou identidade divergente'
      };
    }

    const respostaExistente = await persistencia.recuperarRespostaOperador(transactionId, {
      solicitadaEm: storedTime,
      acao: storedAction,
      identidadeEsperada: recuperacao.identidade,
      respostaEsperada: resposta
    });
    if (!respostaExistente.ok
      && respostaExistente.codigo !== 'DESTAXA_CONTINUIDADE_RESPOSTA_AUSENTE') {
      return {
        ok: false,
        codigo: respostaExistente.codigo || ERROS_CONTINUIDADE.PERSISTENCIA_FALHOU,
        mensagem: respostaExistente.mensagem || 'TX_CONTINUE bloqueado: resposta persistida não pôde ser validada'
      };
    }
    if (!respostaExistente.ok && exigirRespostaPersistida) {
      return {
        ok: false,
        codigo: respostaExistente.codigo || ERROS_CONTINUIDADE.PERSISTENCIA_FALHOU,
        mensagem: 'TX_CONTINUE bloqueado: resposta confirmada anteriormente não foi encontrada'
      };
    }

    const respostaParaValidar = respostaExistente.ok
      ? respostaExistente.resposta
      : resposta;
    const validacao = validarContinuidadeCompleta({
      acao: storedAction,
      respostaBruta: respostaParaValidar,
      transactionId,
      idempotencyKeyInformada: idempotencyKey || recuperacao.identidade.idempotency_key,
      idempotencyKeyPersistida: recuperacao.identidade.idempotency_key,
      solicitadaEm: storedTime,
      ambienteOperador: { tty: true },
      registrarDuplicata: true
    });
    if (!validacao.ok) {
      return {
        ok: false,
        codigo: validacao.codigo || ERROS_CONTINUIDADE.TIMESTAMP_INVALIDO,
        mensagem: validacao.mensagem || 'TX_CONTINUE bloqueado pela validação da resposta'
      };
    }

    let gravacao = respostaExistente;
    if (!respostaExistente.ok) {
      gravacao = await persistencia.registrarRespostaOperador(transactionId, {
        resposta: validacao.resposta,
        incrementarContinue: true,
        exigirSolicitacao: true,
        acao: storedAction,
        solicitadaEm: storedTime,
        identidadeEsperada: recuperacao.identidade
      });
    }
    if (!gravacao?.ok
      || (gravacao.estadoDespacho !== 'PRONTA' && gravacao.estadoDespacho !== 'INICIADO')
      || (gravacao.duravel !== true && gravacao.confirmada !== true)
      || gravacao.solicitadaEm !== storedTime
      || String(gravacao.identidade?.transactionId || '') !== String(transactionId)) {
      return {
        ok: false,
        codigo: gravacao?.codigo || ERROS_CONTINUIDADE.PERSISTENCIA_FALHOU,
        mensagem: gravacao?.mensagem || 'TX_CONTINUE bloqueado: resposta não confirmada após releitura'
      };
    }
    const despacho = await persistencia.reservarDespachoResposta(transactionId, {
      solicitadaEm: storedTime,
      acao: storedAction,
      identidadeEsperada: recuperacao.identidade,
      respostaEsperada: validacao.resposta
    });
    if (!despacho?.ok
      || despacho.duravel !== true
      || despacho.confirmada !== true
      || despacho.solicitadaEm !== storedTime
      || String(despacho.transactionId || despacho.identidade?.transactionId || '') !== String(transactionId)
      || String(despacho.identidade?.transactionId || '') !== String(transactionId)
      || !despacho.identidade.operation_id
      || !despacho.identidade.idempotency_key
      || !despacho.identidade.fingerprint
      || typeof despacho.despachoId !== 'string'
      || despacho.despachoId.trim() === ''
      || typeof despacho.fingerprint !== 'string'
      || despacho.fingerprint.trim() === ''
      || !despacho.resposta) {
      return {
        ok: false,
        codigo: despacho?.codigo || ERROS_CONTINUIDADE.PERSISTENCIA_FALHOU,
        mensagem: despacho?.mensagem || 'TX_CONTINUE bloqueado: reserva durável de uso único não confirmada'
      };
    }
    return {
      ok: true,
      duravel: true,
      confirmada: true,
      fingerprint: despacho.fingerprint,
      solicitadaEm: storedTime,
      despachoId: despacho.despachoId,
      estadoDespacho: 'INICIADO',
      identidade: despacho.identidade,
      resposta: despacho.resposta,
      transactionId: String(transactionId)
    };
  }

  /**
   * DESTAXA-CPF-11 — LOAD + INIT_CLIENT antes do armamento tipado.
   * Mesmo pré-requisito do CRT (sem gate financeiro / sem tef_transacoes).
   */
  async _garantirDllEClientParaColetaCpf() {
    const bridge = this.bridge;
    if (!bridge) {
      return {
        ok: false,
        codigo: 'DESTAXA_CPF_DRIVER_AUSENTE',
        mensagem: 'Bridge Destaxa indisponível para coleta CPF.'
      };
    }

    if (typeof bridge.isLoaded === 'function' && !(await bridge.isLoaded())) {
      if (typeof bridge.load !== 'function') {
        return {
          ok: false,
          codigo: ERROS.DESTAXA_DLL_LOAD_FAILED,
          mensagem: 'Bridge sem LOAD — DLL Destaxa não pode ser carregada para coleta CPF.'
        };
      }
      const carga = await bridge.load();
      if (!carga || carga.sucesso === false) {
        return {
          ok: false,
          codigo: (carga && carga.codigo) || ERROS.DESTAXA_DLL_LOAD_FAILED,
          mensagem: (carga && carga.mensagem) || 'Falha ao carregar DLL Destaxa para coleta CPF.'
        };
      }
    }

    let diag = typeof bridge.getDiagnostics === 'function'
      ? await bridge.getDiagnostics()
      : null;
    if (diag && (diag.dllLoaded !== true || diag.exportsValid !== true)) {
      return {
        ok: false,
        codigo: ERROS.DESTAXA_EXPORT_MISSING,
        mensagem: 'DLL Destaxa sem exports válidos para coleta CPF.'
      };
    }

    if (!diag || diag.clientInitialized !== true) {
      if (typeof bridge.iniciarClient !== 'function') {
        return {
          ok: false,
          codigo: ERROS.DESTAXA_CLIENT_INIT_FAILED,
          mensagem: 'Bridge sem INIT_CLIENT — Client Destaxa não inicializado para coleta CPF.'
        };
      }
      const client = await bridge.iniciarClient(this.config);
      if (!client || client.sucesso !== true) {
        return {
          ok: false,
          codigo: (client && (client.codigo || client.codigoDestaxa)) || ERROS.DESTAXA_CLIENT_INIT_FAILED,
          mensagem: (client && client.mensagem)
            || 'iniciaClientDestaxa falhou — coleta CPF nativa não armada.'
        };
      }
      diag = typeof bridge.getDiagnostics === 'function'
        ? await bridge.getDiagnostics()
        : diag;
    }

    const codigoClient = diag && (diag.clientResultCode || diag.codigoDestaxa) != null
      ? String(diag.clientResultCode || diag.codigoDestaxa)
      : null;
    const clientOk = diag
      && diag.clientInitialized === true
      && (diag.estado == null || diag.estado === ESTADOS.CLIENT_INITIALIZED)
      && (codigoClient == null || codigoClient === CODIGO_CLIENT_OK);

    if (!clientOk) {
      return {
        ok: false,
        codigo: ERROS.DESTAXA_CLIENT_INIT_FAILED,
        mensagem: `DLL/Client Destaxa não inicializados — coleta CPF nativa não armada`
          + (codigoClient ? ` (client=${codigoClient})` : '')
      };
    }

    return { ok: true, diagnostico: diag };
  }

  /**
   * DESTAXA-CPF-11 — arma driver nativo tipado para coleta CPF (via Host ou in-process).
   * Não chama ENABLE_REAL; não aceita identity/purpose do renderer como autoridade.
   */
  async habilitarColetaCpfAdministrativa(opcoes = {}) {
    const bridge = this.bridge;
    if (!bridge || typeof bridge.habilitarColetaCpfAdministrativa !== 'function') {
      return {
        sucesso: false,
        codigo: 'DESTAXA_CPF_ARMAMENTO_AUSENTE',
        mensagem: 'Bridge Destaxa sem habilitarColetaCpfAdministrativa'
      };
    }
    return bridge.habilitarColetaCpfAdministrativa({
      transactionId: opcoes.transactionId,
      capabilityId: opcoes.capabilityId,
      permitirDriverExistente: opcoes.permitirDriverExistente === true
    });
  }

  async desarmarColetaCpfAdministrativa(opcoes = {}) {
    const bridge = this.bridge;
    if (!bridge || typeof bridge.desarmarColetaCpfAdministrativa !== 'function') {
      return { sucesso: true, jaLimpo: true };
    }
    return bridge.desarmarColetaCpfAdministrativa({
      transactionId: opcoes.transactionId,
      capabilityId: opcoes.capabilityId
    });
  }

  /**
   * DESTAXA-CPF-02/11 — coleta CPF PinPad (Novo Fluxo §6).
   * Não é pagamento: não grava tef_transacoes, não gera NSU financeiro, sem CPFC+.
   * Armamento tipado ENABLE_CPF_COLETA sob intent Main; limpa em finally.
   */
  async coletarCpfPinpad(opcoes = {}) {
    const { executarCicloCpf } = require('../destaxa/destaxaCpfCicloOrquestracao');
    const { CONTRATO_CPF_DESTAXA } = require('../destaxa/destaxaCpfContrato');
    const { parseParametrosDestaxa } = require('../destaxa/destaxaProtocolo');
    const { mintCapabilityIdCpfColeta } = require('../tefNativeHostIntentCpf');

    if (!OPERACOES_COLETA_PERMITIDAS.includes(OPERACOES.CPF)) {
      return {
        sucesso: false,
        cpf: null,
        codigo: 'DESTAXA_CPF_OPERACAO_NAO_PERMITIDA',
        mensagem: 'CPF não está na allowlist de coleta.',
        financialState: 'UNCHANGED',
        geraNsuFinanceiro: false,
        geraPagamento: false,
        dllChamada: false
      };
    }

    const permitirSimulacao = opcoes.permitirSimulacao === true;
    const permitirExecucaoReal = opcoes.permitirExecucaoReal === true
      || transacaoRealHabilitada()
      || homologacaoDiaHabilitada();

    const identidadeCpf = opcoes.transactionId != null
      ? String(opcoes.transactionId)
      : (opcoes.identidadeCpfColeta != null ? String(opcoes.identidadeCpfColeta) : null);
    const capabilityId = opcoes.capabilityId
      ? String(opcoes.capabilityId)
      : mintCapabilityIdCpfColeta();

    let armado = false;
    try {
      // DESTAXA-CPF-11 — LOAD+INIT_CLIENT, depois armamento tipado (exceto simulação / driver injetado).
      if (!permitirSimulacao && !opcoes.driver
        && typeof this.habilitarColetaCpfAdministrativa === 'function') {
        const prep = await this._garantirDllEClientParaColetaCpf();
        if (!prep.ok) {
          return {
            sucesso: false,
            cpf: null,
            codigo: prep.codigo || ERROS.DESTAXA_CLIENT_INIT_FAILED,
            mensagem: prep.mensagem
              || 'DLL/Client Destaxa não inicializados — coleta CPF nativa não armada',
            financialState: 'UNCHANGED',
            geraNsuFinanceiro: false,
            geraPagamento: false,
            dllChamada: false,
            identidadeCpfColeta: identidadeCpf,
            capabilityId
          };
        }

        const arm = await this.habilitarColetaCpfAdministrativa({
          transactionId: identidadeCpf,
          capabilityId,
          permitirDriverExistente: opcoes.permitirDriverExistente === true
        });
        if (!arm || arm.sucesso !== true) {
          return {
            sucesso: false,
            cpf: null,
            codigo: (arm && arm.codigo) || 'DESTAXA_CPF_ARMAMENTO_RECUSADO',
            mensagem: (arm && arm.mensagem)
              || 'Armamento tipado de coleta CPF recusado.',
            financialState: 'UNCHANGED',
            geraNsuFinanceiro: false,
            geraPagamento: false,
            dllChamada: false,
            identidadeCpfColeta: identidadeCpf,
            capabilityId
          };
        }
        armado = true;
      }

      let driver = opcoes.driver || null;
      if (!driver && !permitirSimulacao) {
        const bridge = this.bridge;
        if (!bridge || typeof bridge.iniciarTransacaoDestaxa !== 'function') {
          return {
            sucesso: false,
            cpf: null,
            codigo: 'DESTAXA_CPF_DRIVER_AUSENTE',
            mensagem: 'Bridge Destaxa indisponível para coleta CPF.',
            financialState: 'UNCHANGED',
            geraNsuFinanceiro: false,
            geraPagamento: false,
            dllChamada: false
          };
        }
        driver = {
          tipo: 'destaxa_bridge_cpf',
          nativeHost: true,
          identidadeCpfColeta: identidadeCpf,
          async iniciaTransacaoDestaxa({ operacao, entrada, campos }) {
            const mapa = campos && typeof campos === 'object' && Object.keys(campos).length
              ? campos
              : parseParametrosDestaxa(entrada || '');
            const r = await bridge.iniciarTransacaoDestaxa(
              operacao || OPERACOES.CPF,
              mapa && Object.keys(mapa).length ? mapa : { coleta_pinpad_formato: '1' },
              { transactionId: identidadeCpf }
            );
            const codigoDll = r?.codigoDestaxa || r?.codigo || r?.resultado || null;
            return {
              codigo: codigoDll,
              codigoDestaxa: codigoDll,
              saida: r?.saida != null ? r.saida : (r?.output || ''),
              requerContinuacao: r?.requerContinuacao === true,
              error: r?.sucesso === false ? (r?.codigo || r?.error || null) : null,
              mensagem: r?.mensagem || r?.descricao || null
            };
          },
          async continuaTransacaoDestaxa({ entrada }) {
            let r;
            if (typeof bridge.continuarTransacaoDestaxaAsync === 'function') {
              r = await bridge.continuarTransacaoDestaxaAsync(entrada || '', { transactionId: identidadeCpf });
            } else {
              r = await Promise.resolve(
                bridge.continuarTransacaoDestaxa(entrada || '', { transactionId: identidadeCpf })
              );
            }
            const codigoDll = r?.codigoDestaxa || r?.codigo || r?.resultado || null;
            return {
              codigo: codigoDll,
              codigoDestaxa: codigoDll,
              saida: r?.saida != null ? r.saida : (r?.output || ''),
              requerContinuacao: r?.requerContinuacao === true,
              mensagem: r?.mensagem || r?.descricao || null
            };
          },
          async finalizaTransacaoDestaxa({ confirmacao }) {
            const r = await Promise.resolve(
              bridge.finalizarTransacaoDestaxa(confirmacao, { transactionId: identidadeCpf })
            );
            const codigoDll = r?.codigoDestaxa || r?.codigo || r?.resultado || null;
            return {
              codigo: codigoDll,
              codigoDestaxa: codigoDll,
              saida: r?.saida != null ? r.saida : (r?.output || ''),
              mensagem: r?.mensagem || r?.descricao || null
            };
          }
        };
      }

      const ciclo = await executarCicloCpf(opcoes.pedido || {}, {
        driver,
        permitirSimulacao,
        permitirExecucaoReal,
        maxContinues: opcoes.maxContinues
      });

      return {
        ...ciclo,
        contrato: CONTRATO_CPF_DESTAXA.fluxo,
        dllChamada: permitirSimulacao !== true && ciclo.execucaoRealRecusada !== true,
        pagamentoCriado: false,
        nsuFinanceiro: null,
        identidadeCpfColeta: identidadeCpf || opcoes.identidadeCpfColeta || opcoes.transactionId || null,
        capabilityId: armado ? capabilityId : null,
        geraNsuFinanceiro: false,
        geraPagamento: false
      };
    } finally {
      if (armado) {
        try {
          await this.desarmarColetaCpfAdministrativa({
            transactionId: identidadeCpf,
            capabilityId
          });
        } catch (_) { /* limpeza best-effort */ }
      }
    }
  }

  /**
   * DESTAXA-REPRINT-01 — reimpressão local das vias persistidas.
   * Não chama inicia/continua/finaliza da DLL. Não gera NSU nem nova TX.
   * Tipos: cliente (1ª via), loja (2ª via), todos (ambas).
   */
  async reimprimirComprovante(transacaoId, tipo = 'cliente', opcoes = {}) {
    const {
      extrairViasDaLinha,
      montarRespostaReimpressaoLocal,
      montarIdentificacaoReimpressao,
      aplicarClassificacaoSemanticaVias
    } = require('../destaxa/destaxaReimpressaoLocal');
    const cryptoService = this._cryptoServiceInjetado
      || require('../../crypto/cryptoService');
    const repository = this._repositoryInjetado || require('../tefRepository');
    const txId = Number(transacaoId);

    const falha = (mensagem, codigo, identificacao = null) => ({
      ...tefContrato.criarRespostaReimpressao({
        sucesso: false,
        suportado: true,
        tipo: String(tipo || 'cliente').toLowerCase(),
        mensagem,
        modo: this.modo
      }),
      codigo: codigo || 'TEF_REIMPRESSAO_FALHOU',
      comprovanteCliente: null,
      comprovanteLoja: null,
      vias: { cliente: false, loja: false },
      dllChamada: false,
      origem: 'persistencia_local',
      transacaoId: Number.isFinite(txId) ? txId : null,
      nsu: identificacao && identificacao.nsu != null ? identificacao.nsu : null,
      nsuDisponivel: identificacao ? identificacao.nsuDisponivel === true : false,
      nsuMotivo: identificacao ? identificacao.nsuMotivo : null,
      valor: identificacao && identificacao.valor != null ? identificacao.valor : null,
      data: identificacao && identificacao.data != null ? identificacao.data : null
    });

    // DESTAXA-REPRINT-03 — instalação única: exige autorização da rota autenticada.
    // empresa_id do cliente NÃO é autoridade (sem multiempresa).
    const autorizado = opcoes.autorizadoInstalacao === true
      || opcoes.permitirHarnessTeste === true;
    if (!autorizado) {
      return falha(
        'Reimpressão TEF exige contexto autenticado da instalação.',
        'TEF_REIMPRESSAO_CONTEXTO_INVALIDO'
      );
    }

    if (!Number.isFinite(txId) || txId <= 0) {
      return falha('Transação TEF inválida para reimpressão.', 'TEF_TRANSACAO_INVALIDA');
    }

    const sqlBase = `
      SELECT id, empresa_id, venda_id, nsu, valor, status, provedor,
             comprovante_cliente, comprovante_estabelecimento
      FROM tef_transacoes WHERE id = ?`;
    const sqlComData = `
      SELECT id, empresa_id, venda_id, nsu, valor, status, provedor, criado_em,
             comprovante_cliente, comprovante_estabelecimento
      FROM tef_transacoes WHERE id = ?`;

    const dbGet = (sql, params) => {
      if (typeof this._dbGetInjetado === 'function') {
        return this._dbGetInjetado(sql, params);
      }
      const db = require('../../../database');
      return new Promise((resolve, reject) => {
        db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row || null)));
      });
    };

    const obterPorId = async () => {
      try {
        return await dbGet(sqlComData, [txId]);
      } catch (err) {
        if (!/no such column:\s*criado_em/i.test(String(err && err.message))) {
          // tenta SQL mínimo (fixtures isolados)
          try {
            return await dbGet(sqlBase, [txId]);
          } catch (_) {
            /* repository abaixo */
          }
        } else {
          try {
            return await dbGet(sqlBase, [txId]);
          } catch (_) {
            /* repository abaixo */
          }
        }
      }
      if (typeof repository.obterTransacaoPorId !== 'function') {
        throw new Error('obterTransacaoPorId indisponível');
      }
      return new Promise((resolve, reject) => {
        repository.obterTransacaoPorId(txId, (err, row) => (err ? reject(err) : resolve(row || null)));
      });
    };

    let linha;
    try {
      linha = await obterPorId();
    } catch (error) {
      return falha(
        'Falha ao ler a transação TEF para reimpressão.',
        error.code || 'TEF_REIMPRESSAO_LEITURA_FALHOU'
      );
    }

    if (!linha) {
      return falha(
        'Transação TEF não encontrada nesta instalação.',
        'TEF_TRANSACAO_NAO_ENCONTRADA'
      );
    }

    let vias = extrairViasDaLinha(linha, cryptoService);
    if (vias.ok === true && !vias.cliente && !vias.loja) {
      // Fallback espelho em venda_pagamentos (mesmo conteúdo original, se existir).
      try {
        const espelho = await this._obterComprovantesVendaPagamento(txId, linha.venda_id);
        if (espelho) {
          vias = extrairViasDaLinha(espelho, cryptoService);
        }
      } catch (_) {
        // Mantém vias da tef_transacoes.
      }
    }

    // DESTAXA-REPRINT-10 — classificação semântica na leitura (não altera banco).
    const { vias: viasResolvidas, viasClassificacao } = aplicarClassificacaoSemanticaVias(vias);
    vias = viasResolvidas;

    const identificacao = montarIdentificacaoReimpressao(linha, {
      cliente: vias && vias.cliente,
      loja: vias && vias.loja
    });
    if (!identificacao.nsuDisponivel) {
      console.warn('[TEF-REPRINT] nsu indisponivel', {
        transacaoId: txId,
        motivo: identificacao.nsuMotivo
      });
    }

    if (vias.ok !== true) {
      console.warn('[TEF-REPRINT] descriptografia falhou', {
        transacaoId: txId,
        via: vias.via || null,
        codigo: vias.codigo || null
      });
    } else {
      console.log('[TEF-REPRINT] vias locais', {
        transacaoId: txId,
        tipo: String(tipo || 'cliente').toLowerCase(),
        lenCliente: vias.meta?.lenCliente || 0,
        lenLoja: vias.meta?.lenLoja || 0,
        nsuDisponivel: identificacao.nsuDisponivel,
        viasClassificacao: viasClassificacao && viasClassificacao.estrategia,
        dllChamada: false
      });
    }

    return montarRespostaReimpressaoLocal({
      tipo,
      vias,
      criarRespostaReimpressao: tefContrato.criarRespostaReimpressao,
      modo: this.modo,
      transacaoId: txId,
      identificacao,
      viasClassificacao
    });
  }

  _obterComprovantesVendaPagamento(tefTransacaoId, vendaId) {
    const dbGet = this._dbGetInjetado || ((sql, params) => new Promise((resolve, reject) => {
      const db = require('../../../database');
      db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row || null)));
    }));
    const params = [];
    let sql = `
      SELECT tef_comprovante_cliente AS comprovante_cliente,
             tef_comprovante_estabelecimento AS comprovante_estabelecimento
      FROM venda_pagamentos
      WHERE 1 = 1`;
    if (tefTransacaoId != null) {
      sql += ' AND tef_transacao_id = ?';
      params.push(Number(tefTransacaoId));
    } else if (vendaId != null) {
      sql += ' AND venda_id = ?';
      params.push(Number(vendaId));
    } else {
      return Promise.resolve(null);
    }
    sql += ' ORDER BY id DESC LIMIT 1';
    return dbGet(sql, params);
  }

  /**
   * TEF-17 — cancelamento/estorno comercial Destaxa.
   * Não executa EST nem INIT: campos de entrada EST não documentados.
   * finalizaTransacaoDestaxa(9) aborta tx corrente (docs/08) e NÃO é estorno.
   * Testes podem injetar resultadoProvedorSimulado sem chamar a DLL.
   */
  async cancelarPagamento(dados = {}, opcoes = {}) {
    const info = this._normalizarDadosCancelamento(dados);
    const {
      responderCancelamentoSeguro
    } = require('../destaxa/destaxaCancelamentoPolitica');

    return responderCancelamentoSeguro(
      {
        ...info,
        ...dados,
        transacao_id: info.transacao_id,
        nsu: info.nsu,
        autorizacao: info.autorizacao
      },
      {
        modo: this.modo,
        permitirSimulacaoProvedor: opcoes.permitirSimulacaoProvedor === true
          || opcoes.resultadoProvedorSimulado != null,
        resultadoProvedorSimulado: opcoes.resultadoProvedorSimulado
      }
    );
  }

  async status() {
    const diag = await this.diagnosticar();
    return {
      ativo: diag.detalhes?.clientInitialized === true,
      provedor: this.nome,
      modo: this.modo,
      estado: diag.detalhes?.estado || ESTADOS.DLL_NOT_FOUND,
      ...diag.detalhes
    };
  }
}

module.exports = DestaxaRealAdapter;
