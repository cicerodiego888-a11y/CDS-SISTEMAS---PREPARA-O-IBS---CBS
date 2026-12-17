const path = require('path');
const { app, BrowserWindow, ipcMain, dialog, safeStorage } = require('electron');
const {
  logStartupEvent,
  sanitizeStartupUrl,
  serializeStartupError,
  startupId
} = require('./backend/startupDiagnostics');
const {
  abortStartup,
  isStartupAborted
} = require('./backend/startupLifecycleGate');
const {
  aguardarBackendPronto,
  carregarJanelaComDiagnostico
} = require('./electron-load-lifecycle');
const { STARTUP_READINESS_TIMEOUT_MS } = require('./backend/databaseReadiness');

const MODULO_ELECTRON = process.env.CDS_APP_MODULO;
if (!['erp', 'pdv'].includes(MODULO_ELECTRON)) {
  const error = new Error('CDS_APP_MODULO deve ser explicitamente erp ou pdv.');
  error.code = 'TEF_MODULO_INVALIDO';
  throw error;
}

// Propaga gate financeiro User→Process no boot (terminais antigos ficam com Process=0).
try {
  const {
    sincronizarGateFinanceiroDoUsuario
  } = require('./backend/services/tef/destaxa/destaxaGateEnvBootstrap');
  const syncGate = sincronizarGateFinanceiroDoUsuario();
  if (syncGate.aplicado) {
    console.info('[TEF] Gate financeiro sincronizado do User:', {
      antes: syncGate.antes,
      depois: syncGate.depois
    });
  }
} catch (erroSyncGate) {
  console.warn('[TEF] Falha ao sincronizar gate financeiro do User:', erroSyncGate.message);
}

// Dia de homologação Destaxa: libera CRT/PIX/EST sem sessão TEF-28.
// DESTAXA_HOMOLOGACAO_DIA=0 desliga. Não liga DESTAXA_REAL_TRANSACTION_ENABLED.
try {
  const atual = String(process.env.DESTAXA_HOMOLOGACAO_DIA || '').trim();
  if (!atual) process.env.DESTAXA_HOMOLOGACAO_DIA = '1';
  if (String(process.env.DESTAXA_HOMOLOGACAO_DIA).trim() === '1') {
    console.info('[TEF] Homologação dia Destaxa ATIVA (CRT/PIX/EST sem slot TEF-28).');
  }
} catch (erroHmlDia) {
  console.warn('[TEF] Falha ao aplicar homologação dia:', erroHmlDia.message);
}

delete process.env.TEF_ENCRYPTION_KEY;

const {
  configurarPerfilTef,
  finalizarContextoFirstInstall
} = require('./backend/services/tef/tefCryptoProfileProvisioner');
let contextoPerfilTef = null;
let erroContextoPerfilTef = null;
/** Evita provisionar/exibir diálogo TEF duas vezes no mesmo boot (whenReady + backend). */
let resultadoProvisionamentoChaveTef = null;
try {
  contextoPerfilTef = configurarPerfilTef({
    app,
    modulo: MODULO_ELECTRON,
    sourceLocalStatePath: process.env.CDS_TEF_LOCAL_STATE_SOURCE
  });
  console.info('[TEF] Contexto criptográfico do perfil validado:', {
    modulo: contextoPerfilTef.modulo,
    userDataPath: contextoPerfilTef.userDataPath,
    localStateSha256: contextoPerfilTef.localStateSha256,
    localStateInstalado: contextoPerfilTef.localStateInstalado,
    modo: contextoPerfilTef.modo || null,
    roteamento: contextoPerfilTef.roteamento || null,
    firstInstallPendente: contextoPerfilTef.firstInstallPendente === true
  });
} catch (error) {
  delete process.env.TEF_ENCRYPTION_KEY;
  erroContextoPerfilTef = error;
  console.error('[TEF] Falha no contexto criptográfico do perfil:', {
    modulo: MODULO_ELECTRON,
    etapa: error.etapa || 'contexto-criptografico',
    codigo: error.code || 'TEF_CONTEXTO_PERFIL_CONFIGURACAO_FALHOU'
  });
}

const { resolverIconeJanela } = require('./electron-icon');
const {
  KEY_FILENAME: TEF_SIGNING_KEY_FILENAME,
  provisionarChaveTef,
  avaliarSoftFailFirstInstallSemTef
} = require('./backend/services/tef/tefSigningKeyProvisioner');
const { configurarAberturaJanelas, registrarIpcAbrirModulo, registrarIpcForcarReflow, registrarIpcAbrirComprovante, registrarIpcImprimirRelatorioHtml, registrarJanelaPrincipalComoModulo, nomeImpressoraTermicaValido, enriquecerHtmlImpressaoTermica } = require('./electron-janelas-modulo');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const { tratarFalhaConexaoRemota, aplicarRecuperacaoModoLocal } = require('./electron-rede-recuperacao');
const { iniciarConexaoClienteRemoto, confirmarModoLocalEmergencia } = require('./electron-rede-cliente');
const {
  definirSessaoClienteRemoto,
  obterSessaoClienteRemoto,
  estaEmSessaoClienteRemoto
} = require('./electron-sessao-rede');
const {
  registrarAuditoriaStartup,
  invalidarCachesSessao,
  anexarAuditoriaNaJanela,
  mensagemPacoteDesatualizado,
  metadadosPacote
} = require('./electron-auditoria-rc3164');
const {
  garantirIntegridadeOuAbortar,
  registrarHandlersDiagnostico
} = require('./electron-diagnostico');

process.env.DB_DIR = process.env.DB_DIR || path.join(
  process.env.PROGRAMDATA || 'C:\\ProgramData',
  'MercantilFiscal',
  'dados'
);

let mainWindow;
let appModuloAtual = 'erp';
let appShutdownRequested = false;
/** idle | cleaning | done — coordena close SQLite antes de destruir o isolate. */
let encerramentoSeguroEstado = 'idle';
const servidoresMonitorados = new WeakSet();

function resolverModuloSeCarregado(modulePath) {
  try {
    const resolved = require.resolve(modulePath);
    return require.cache[resolved] ? resolved : null;
  } catch (_) {
    return null;
  }
}

function encerrarConnectionManagerSeCarregado() {
  const loaded = resolverModuloSeCarregado(
    './backend/motores/equipamentos/connection/ConnectionManager'
  );
  if (!loaded) return;
  try {
    const cm = require('./backend/motores/equipamentos/connection/ConnectionManager');
    if (cm && typeof cm.closeAll === 'function') {
      cm.closeAll().catch(() => {});
    }
  } catch (_) { /* ignore */ }
}

function encerrarElectronAposAbortoStartup() {
  appShutdownRequested = true;
  if (encerramentoSeguroEstado === 'done') {
    app.exit(process.exitCode || 1);
    return;
  }
  app.quit();
}

// Registrar handlers IPC globalmente (antes de criar a janela)
ipcMain.removeHandler('listar-impressoras');
ipcMain.handle('listar-impressoras', async (event) => {
  try {
    console.log('[IPC] listar-impressoras chamado');
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) {
      console.error('[IPC] Não foi possível obter a janela do evento');
      return [];
    }
    const impressoras = await win.webContents.getPrintersAsync();
    console.log('[IPC] Impressoras encontradas:', impressoras.length);
    return impressoras.map(imp => ({
      name: imp.name,
      description: imp.description,
      status: imp.status,
      isDefault: imp.isDefault
    }));
  } catch (error) {
    console.error('[IPC] Erro ao listar impressoras:', error);
    return [];
  }
});

ipcMain.removeHandler('gerar-codigo-barras-etiqueta');
ipcMain.handle('gerar-codigo-barras-etiqueta', async (_event, codigoBarras) => {
  try {
    const { gerarSvgCodigoBarras } = require('./backend/services/produto/gerarSvgCodigoBarras');
    return { sucesso: true, svg: gerarSvgCodigoBarras(codigoBarras) };
  } catch (error) {
    return { sucesso: false, erro: error.message || 'Falha ao gerar código de barras.' };
  }
});

ipcMain.removeHandler('selecionar-pasta-backup');
ipcMain.handle('selecionar-pasta-backup', async (event) => {
  const { selecionarPastaBackup: abrirSeletorPasta } = require('./backend/services/electronDialogoService');
  console.log('[IPC] selecionar-pasta-backup invocado');
  const resultado = abrirSeletorPasta(event);
  return resultado || { sucesso: false, cancelado: true };
});

// RC3.5.1 — Portal Nacional da NF-e (handlers IPC centralizados)
const { registrarPortalNfeHandlers } = require('./electron-registrar-portal-nfe');
registrarPortalNfeHandlers(ipcMain, () => mainWindow);

ipcMain.removeHandler('rede-obter-modo-estacao');
ipcMain.handle('rede-obter-modo-estacao', async () => {
  const sessao = obterSessaoClienteRemoto();
  if (sessao) {
    return sessao;
  }

  const configService = require('./backend/services/configuracaoService');
  return configService.obterModoEstacaoLocal();
});

ipcMain.removeHandler('rede-esta-em-modo-cliente');
ipcMain.handle('rede-esta-em-modo-cliente', async () => estaEmSessaoClienteRemoto());

ipcMain.removeHandler('rede-obter-hostname');
ipcMain.handle('rede-obter-hostname', async () => os.hostname());

ipcMain.removeHandler('rede-voltar-modo-local');
ipcMain.handle('rede-voltar-modo-local', async () => {
  const confirmacao = await dialog.showMessageBox({
    type: 'question',
    buttons: ['Cancelar', 'Voltar ao servidor local'],
    defaultId: 1,
    cancelId: 0,
    title: 'Sair do modo cliente',
    message: 'Voltar para o servidor local?',
    detail: 'O sistema será reiniciado neste computador com o backend local. A conexão com o servidor remoto será desativada nesta estação.'
  });

  if (confirmacao.response !== 1) {
    return { sucesso: false, cancelado: true };
  }

  try {
    const configService = require('./backend/services/configuracaoService');
    configService.voltarModoLocalEstacao();
    app.relaunch();
    app.exit(0);
    return { sucesso: true };
  } catch (error) {
    console.error('Erro ao voltar ao modo local:', error);
    return { sucesso: false, erro: error.message };
  }
});

ipcMain.removeHandler('rede-salvar-modo-estacao');
ipcMain.handle('rede-salvar-modo-estacao', async (_event, body = {}) => {
  try {
    const configService = require('./backend/services/configuracaoService');
    const modoAnterior = configService.getModoRedeElectron().modo;
    const modoNovo = String(body.modo || 'local').trim().toLowerCase() === 'cliente' ? 'cliente' : 'local';

    configService.salvarModoEstacaoLocal({
      modo: modoNovo,
      ipServidor: body.ipServidor,
      porta: body.porta
    });

    if (modoAnterior !== modoNovo) {
      const titulo = modoNovo === 'local' ? 'Usar servidor local' : 'Conectar como cliente';
      const mensagem = modoNovo === 'local'
        ? 'O sistema será reiniciado neste computador com o backend local.'
        : 'O sistema será reiniciado e conectará ao servidor remoto informado.';

      const confirmacao = await dialog.showMessageBox({
        type: 'question',
        buttons: ['Depois', 'Reiniciar agora'],
        defaultId: 1,
        cancelId: 0,
        title: titulo,
        message: 'Reiniciar para aplicar o modo de rede?',
        detail: mensagem
      });

      if (confirmacao.response === 1) {
        app.relaunch();
        app.exit(0);
        return { sucesso: true, reiniciado: true };
      }
    }

    return { sucesso: true, reiniciado: false };
  } catch (error) {
    console.error('Erro ao salvar modo da estação:', error);
    return { sucesso: false, erro: error.message };
  }
});

function obterPortaServidor() {
  const porta = Number.parseInt(process.env.PORT, 10);
  return Number.isFinite(porta) && porta > 0 ? porta : 3001;
}

function checarPortaLivre(porta) {
  return new Promise((resolve) => {
    const tester = net.createServer();
    tester.once('error', () => resolve(false));
    tester.once('listening', () => tester.close(() => resolve(true)));
    tester.listen(porta);
  });
}

async function encontrarPortaDisponivel(portaInicial, tentativas = 20) {
  let portaAtual = portaInicial;
  for (let i = 0; i < tentativas; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    const livre = await checarPortaLivre(portaAtual);
    if (livre) return portaAtual;
    portaAtual += 1;
  }
  throw new Error(`Nenhuma porta disponível encontrada a partir de ${portaInicial}.`);
}

function selecionarPortaBackend(portaPreferida) {
  return encontrarPortaDisponivel(portaPreferida).catch((cause) => {
    const error = new Error(cause.message || 'Nenhuma porta disponível para o backend.');
    error.code = 'PORT_UNAVAILABLE';
    error.stage = 'port-selection';
    error.cause = cause;
    logStartupEvent('BACKEND_STARTUP_FAILED', {
      stage: error.stage,
      preferredPort: portaPreferida,
      ...serializeStartupError(error)
    });
    throw error;
  });
}

function carregarJanelaComRobustez(window, url, timeout = 20000) {
  return carregarJanelaComDiagnostico(window, url, {
    timeoutMs: timeout,
    log: logStartupEvent
  });
}

function aguardarListening(server, timeout = STARTUP_READINESS_TIMEOUT_MS) {
  return aguardarBackendPronto(server, {
    timeoutMs: timeout,
    log: logStartupEvent
  });
}

function carregarConfiguracaoServidor(modulo = 'erp') {
  if (process.argv.includes('--cds-forcar-local')) {
    console.log('Modo local forçado via argumento --cds-forcar-local');
    return { modo: 'local', ipServidor: '127.0.0.1', porta: obterPortaServidor() };
  }

  if (modulo === 'erp') {
    console.log('Módulo ERP: esta estação inicia sempre com servidor local integrado.');
    return { modo: 'local', ipServidor: '127.0.0.1', porta: obterPortaServidor() };
  }

  try {
    const configService = require('./backend/services/configuracaoService');
    configService.consumirFlagForcarModoLocal();
    configService.ensureConfigFile();
    const estacao = configService.getModoRedeEstacaoElectron();
    console.log('CONFIG ESTAÇÃO (PDV):', estacao);
    return estacao;
  } catch (err) {
    console.warn('Não foi possível ler config da estação, usando modo local.', err.message);
    return { modo: 'local', ipServidor: '127.0.0.1', porta: 3001 };
  }
}

async function aguardarLocalStateFirstInstall(userDataPath, tentativas = 40, intervaloMs = 100) {
  const localStatePath = path.join(userDataPath, 'Local State');
  for (let i = 0; i < tentativas; i += 1) {
    try {
      if (fs.existsSync(localStatePath) && fs.statSync(localStatePath).isFile()) {
        return localStatePath;
      }
    } catch (_) { /* retry */ }
    await new Promise((resolve) => setTimeout(resolve, intervaloMs));
  }
  const error = new Error('Local State do Electron não materializou após whenReady (FIRST_INSTALL).');
  error.code = 'TEF_CONTEXTO_LOCAL_STATE_AUSENTE';
  error.etapa = 'contexto-criptografico';
  throw error;
}

async function prepararChaveCriptograficaTef() {
  if (resultadoProvisionamentoChaveTef !== null) {
    return resultadoProvisionamentoChaveTef;
  }
  try {
    if (erroContextoPerfilTef) throw erroContextoPerfilTef;

    let permitirGeracaoChave = false;
    if (contextoPerfilTef && contextoPerfilTef.firstInstallPendente === true) {
      await aguardarLocalStateFirstInstall(contextoPerfilTef.userDataPath);
      contextoPerfilTef = finalizarContextoFirstInstall({
        app,
        modulo: MODULO_ELECTRON
      });
      permitirGeracaoChave = contextoPerfilTef.permitirGeracaoChave === true;
      console.info('[TEF] FIRST_INSTALL finalizado no userData definitivo:', {
        modulo: MODULO_ELECTRON,
        userDataPath: contextoPerfilTef.userDataPath,
        localStateSha256: contextoPerfilTef.localStateSha256,
        markerCriado: contextoPerfilTef.markerCriado === true
      });
    } else if (contextoPerfilTef && contextoPerfilTef.permitirGeracaoChave === true) {
      permitirGeracaoChave = true;
    } else if (contextoPerfilTef && contextoPerfilTef.modo === 'FIRST_INSTALL') {
      // Reabertura FIRST_INSTALL: permite bootstrap oficial da chave se estiver ausente.
      // provisionarChaveTef continua fail-closed se houver evidências TEF no banco.
      // Migração (MIGRATION) NÃO entra aqui — permanece sem geração automática.
      permitirGeracaoChave = true;
    }

    const resultado = await provisionarChaveTef({
      safeStorage,
      dbDir: process.env.DB_DIR,
      permitirGeracaoChave
    });
    console.info('[TEF] Chave TEF provisionada pelo armazenamento protegido:', {
      modulo: MODULO_ELECTRON,
      etapa: 'provisionamento-da-chave',
      origem: resultado.origem,
      modo: contextoPerfilTef && contextoPerfilTef.modo ? contextoPerfilTef.modo : null,
      permitirGeracaoChave
    });
    resultadoProvisionamentoChaveTef = true;
    return true;
  } catch (error) {
    delete process.env.TEF_ENCRYPTION_KEY;
    const codigo = error && error.code ? error.code : 'TEF_CHAVE_PROVISIONAMENTO_FALHOU';
    const etapa = error && error.etapa ? error.etapa : 'provisionamento-da-chave';
    const mensagem = error && error.message
      ? error.message
      : 'O armazenamento seguro da chave TEF está indisponível.';
    const firstInstall = contextoPerfilTef
      && (contextoPerfilTef.modo === 'FIRST_INSTALL'
        || contextoPerfilTef.firstInstallPendente === true);
    const dbDirChave = typeof process.env.DB_DIR === 'string' ? process.env.DB_DIR.trim() : '';
    let storeExiste = false;
    if (dbDirChave) {
      try {
        storeExiste = fs.existsSync(path.join(dbDirChave, TEF_SIGNING_KEY_FILENAME));
      } catch (_) {
        storeExiste = false;
      }
    }
    const softFail = avaliarSoftFailFirstInstallSemTef({
      firstInstall,
      codigo,
      storeExiste
    });

    // Instalação nova sem store: ERP pode abrir sem TEF.
    // Store presente + decrypt/verify inválido: fail-closed (não soft-continuar).
    if (softFail.soft) {
      console.error('[TEF] FIRST_INSTALL: TEF indisponível; ERP segue sem chave TEF:', {
        modulo: MODULO_ELECTRON,
        etapa,
        codigo,
        mensagem,
        softFailMotivo: softFail.motivo,
        storeExiste,
        causaNativa: error.cause ? {
          nome: error.cause.name || null,
          codigo: error.cause.code || null
        } : null
      });
      resultadoProvisionamentoChaveTef = 'tef-indisponivel-first-install';
      return resultadoProvisionamentoChaveTef;
    }

    console.error('[TEF] Startup bloqueado por falha criptográfica:', {
      modulo: MODULO_ELECTRON,
      etapa,
      codigo,
      causaNativa: error.cause ? {
        nome: error.cause.name || null,
        codigo: error.cause.code || null
      } : null
    });
    abortStartup({
      code: codigo || 'TEF_STARTUP_BLOQUEADO',
      stage: etapa || 'provisionamento-da-chave',
      detail: 'tef-hard-fail'
    });
    dialog.showErrorBox('TEF indisponível', `${mensagem}\n\nEtapa: ${etapa}\nCódigo: ${codigo}`);
    resultadoProvisionamentoChaveTef = false;
    return false;
  }
}

async function exigirChaveCriptograficaTef() {
  const resultado = await prepararChaveCriptograficaTef();
  if (resultado === true || resultado === 'tef-indisponivel-first-install') return;
  const error = new Error('O backend não será iniciado sem a chave criptográfica TEF validada.');
  error.code = 'TEF_STARTUP_BLOQUEADO';
  error.etapa = 'provisionamento-da-chave';
  throw error;
}

function agendarInitClientErpOficialSeAutorizado() {
  // SPRINT-51.61 — INIT_CLIENT único no processo ERP (env gated; sem cobrança).
  if (String(process.env.CDS_TEF_ERP_INIT_CLIENT_ONCE || '').trim() !== '1') return;
  if (String(process.env.CDS_APP_MODULO || '').toLowerCase() !== 'erp') return;
  setImmediate(() => {
    try {
      const initOnce = require('./docs/homologacao/tef/SPRINT-51.61/tef-51-61-erp-init-once');
      Promise.resolve()
        .then(() => initOnce.executar())
        .then((r) => {
          console.log('[SPRINT-51.61]', JSON.stringify({
            classificacao: r?.classificacao,
            ok: r?.ok,
            erpPid: process.pid,
            hostPid: r?.nativeHost?.pid || null,
            hostSessionId: r?.nativeHost?.hostSessionId || null
          }));
        })
        .catch((error) => {
          console.error('[SPRINT-51.61] INIT ERP falhou', error && error.message ? error.message : error);
        });
    } catch (error) {
      console.error('[SPRINT-51.61] não foi possível carregar init-once', error && error.message ? error.message : error);
    }
  });
}

function iniciarBackendLocal(tituloJanela) {
  if (isStartupAborted() || appShutdownRequested) {
    const abortError = new Error('Startup abortado: backend local não será iniciado.');
    abortError.code = 'CDS_STARTUP_ABORTED';
    abortError.stage = 'backend-local';
    return Promise.reject(abortError);
  }
  aplicarRecuperacaoModoLocal();
  const portaPreferida = obterPortaServidor();
  logStartupEvent('PORT_SELECTION_STARTED', {
    stage: 'port-selection',
    preferredPort: portaPreferida,
    startupId
  });
  return selecionarPortaBackend(portaPreferida)
    .then(async (portaLivre) => {
      if (isStartupAborted() || appShutdownRequested) {
        const abortError = new Error('Startup abortado antes de carregar o backend.');
        abortError.code = 'CDS_STARTUP_ABORTED';
        abortError.stage = 'port-selection';
        throw abortError;
      }
      process.env.PORT = String(portaLivre);
      logStartupEvent('PORT_SELECTED', { stage: 'port-selection', port: portaLivre });
      try {
        await exigirChaveCriptograficaTef();
      } catch (error) {
        error.stage = error.stage || 'tef-key-validation';
        throw error;
      }
      if (isStartupAborted() || appShutdownRequested) {
        const abortError = new Error('Startup abortado antes de carregar o backend.');
        abortError.code = 'CDS_STARTUP_ABORTED';
        abortError.stage = 'tef-key-validation';
        throw abortError;
      }
      const server = require('./backend/server');
      monitorarEncerramentoBackend(server);
      return aguardarListening(server).then(() => server);
    })
    .then((server) => {
      if (isStartupAborted() || appShutdownRequested) {
        return null;
      }
      const address = server.address();
      const portaReal = address && typeof address === 'object' ? address.port : obterPortaServidor();
      logStartupEvent('BACKEND_READY', {
        stage: 'backend-readiness',
        port: portaReal,
        address: address && typeof address === 'object' ? address.address : String(address || '')
      });
      const janela = createWindow(portaReal, tituloJanela);
      agendarInitClientErpOficialSeAutorizado();
      return janela;
    });
}

function imprimirHtmlEmJanelaOculta(html, deviceName, callback) {
  const printWindow = new BrowserWindow({
    width: 380,
    height: 900,
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true
    }
  });

  const printOptions = {
    silent: true,
    printBackground: true,
    margins: { marginType: 'none' }
  };
  if (deviceName) printOptions.deviceName = deviceName;

  printWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(enriquecerHtmlImpressaoTermica(String(html || '')))}`);
  printWindow.webContents.once('did-finish-load', async () => {
    await printWindow.webContents.executeJavaScript('new Promise(r => setTimeout(r, 600));');
    printWindow.webContents.print(printOptions, () => {
      if (!printWindow.isDestroyed()) printWindow.destroy();
      if (typeof callback === 'function') callback();
    });
  });
}

function registrarHandlersIpc() {
  registrarIpcAbrirModulo(ipcMain);
  registrarIpcForcarReflow(ipcMain);
  registrarIpcAbrirComprovante(ipcMain);
  registrarIpcImprimirRelatorioHtml(ipcMain);

  ipcMain.removeHandler('imprimir-danfe-silencioso');
  ipcMain.handle('imprimir-danfe-silencioso', async (event, html, deviceName) => {
    const printWindow = new BrowserWindow({
      width: 380,
      height: 720,
      show: false,
      webPreferences: { nodeIntegration: false, contextIsolation: true }
    });
    await printWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(enriquecerHtmlImpressaoTermica(html))}`);
    const device = nomeImpressoraTermicaValido(deviceName);
    if (!device) {
      if (!printWindow.isDestroyed()) printWindow.close();
      return { sucesso: false, motivo: 'sem-impressora-termica' };
    }
    const printOptions = {
      silent: true,
      printBackground: true,
      deviceName: device,
      margins: { marginType: 'none' }
    };
    return new Promise((resolve, reject) => {
      printWindow.webContents.print(printOptions, (success, errorType) => {
        if (!printWindow.isDestroyed()) printWindow.close();
        if (success) resolve({ sucesso: true });
        else reject(new Error(`Falha na impressão: ${errorType}`));
      });
    });
  });

  ipcMain.removeHandler('selecionar-pasta-backup');
  ipcMain.handle('selecionar-pasta-backup', async (event) => {
    const { selecionarPastaBackup: abrirSeletorPasta } = require('./backend/services/electronDialogoService');
    const resultado = abrirSeletorPasta(event);
    return resultado || { sucesso: false, cancelado: true };
  });
}

function injetarHostnameEstacao(webContents) {
  if (!webContents || webContents.isDestroyed()) return;
  const hostname = os.hostname();
  const script = `(function(){try{var h=${JSON.stringify(hostname)};sessionStorage.setItem('cds_estacao_hostname',h);window.__CDS_ESTACAO_HOSTNAME__=h;}catch(e){}})();`;
  webContents.executeJavaScript(script, true).catch(() => {});
}

function criarMainWindow(tituloJanela, opcoes = {}) {
  const argumentosExtras = [];
  if (opcoes.modoClienteRemoto) {
    const { ipServidor, porta } = opcoes.modoClienteRemoto;
    argumentosExtras.push(`--cds-modo-cliente=${ipServidor}:${porta}`);
  }

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    title: tituloJanela || 'CDS Sistemas',
    show: false,
    autoHideMenuBar: true,
    focusable: true,
    skipTaskbar: false,
    icon: resolverIconeJanela(),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false,
      preload: path.join(__dirname, 'preload.js'),
      additionalArguments: argumentosExtras
    }
  });

  global.mainWindow = mainWindow;
  registrarJanelaPrincipalComoModulo(appModuloAtual === 'pdv' ? 'pdv' : 'erp', mainWindow);
  registrarHandlersIpc();
  registrarHandlersDiagnostico();

  mainWindow.webContents.on('preload-error', (_event, preloadPath, error) => {
    console.error('[ELECTRON] Erro no preload:', preloadPath, error?.message || error);
  });

  mainWindow.webContents.on('did-finish-load', () => {
    injetarHostnameEstacao(mainWindow.webContents);
  });

  configurarAberturaJanelas(mainWindow);

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    mainWindow.focus();
  });

  return mainWindow;
}

function montarUrlLogin(baseUrl) {
  const modulo = appModuloAtual === 'pdv' ? 'pdv' : 'erp';
  const hostname = encodeURIComponent(os.hostname());
  return `${baseUrl}/login?modulo=${modulo}&estacao_hostname=${hostname}`;
}

function abrirJanelaApp(url, tituloErro, mensagemErro, tituloJanela, opcoes = {}) {
  criarMainWindow(tituloJanela, opcoes);

  // RC3.16.4 — evidência de loadURL + snapshot de origin/CONFIG no renderer
  console.log('[RC3.16.4] loadURL (não loadFile):', url);
  logStartupEvent('WINDOW_URL_SELECTED', {
    stage: 'page-load',
    url: sanitizeStartupUrl(url),
    backendReady: true
  });
  anexarAuditoriaNaJanela(mainWindow, url, metadadosPacote());

  return carregarJanelaComRobustez(mainWindow, url)
    .then(() => {
      mainWindow.maximize();
      mainWindow.show();
    })
    .catch(async (error) => {
      logStartupEvent('WINDOW_LOAD_ABORTED', {
        stage: error.stage || 'page-load',
        ...serializeStartupError(error)
      });
      if (opcoes.modoClienteRemoto) {
        const acao = await tratarFalhaConexaoRemota({
          error,
          configServidor: opcoes.modoClienteRemoto,
          remoteUrl: url,
          modulo: appModuloAtual
        });

        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.destroy();
          mainWindow = null;
        }

        if (acao === 'retry') {
          return abrirJanelaApp(url, tituloErro, mensagemErro, tituloJanela, opcoes);
        }

        if (acao === 'local') {
          const confirmado = await confirmarModoLocalEmergencia(appModuloAtual);
          if (!confirmado) {
            return abrirJanelaApp(url, tituloErro, mensagemErro, tituloJanela, opcoes);
          }
          try {
            await iniciarBackendLocal(tituloJanela);
            return;
          } catch (localErr) {
            dialog.showErrorBox(
              'Erro ao iniciar servidor local',
              `${localErr.message}\n\nDB_DIR: ${process.env.DB_DIR}`
            );
          }
        }

        app.quit();
        return;
      }

      dialog.showErrorBox(tituloErro, mensagemErro(error));
      app.quit();
    });
}

async function testarBackendNaPorta(porta) {
  const portaValida = Number.parseInt(porta, 10);
  if (!Number.isSafeInteger(portaValida) || portaValida <= 0) return false;
  return new Promise((resolve) => {
    const request = http.get(
      `http://127.0.0.1:${portaValida}/ping`,
      { timeout: 1000 },
      (response) => {
        response.resume();
        resolve(response.statusCode >= 200 && response.statusCode < 300);
      }
    );
    request.once('timeout', () => {
      request.destroy();
      resolve(false);
    });
    request.once('error', () => resolve(false));
  });
}

async function resolverPortaBackendCarregavel(portaPreferida) {
  if (await testarBackendNaPorta(portaPreferida)) return portaPreferida;
  for (let porta = 3001; porta <= 3020; porta += 1) {
    if (porta === portaPreferida) continue;
    if (await testarBackendNaPorta(porta)) return porta;
  }
  return portaPreferida;
}

function createWindow(serverPort, tituloJanela) {
  definirSessaoClienteRemoto(null);
  return resolverPortaBackendCarregavel(serverPort).then((portaCarregavel) => {
    const url = montarUrlLogin(`http://127.0.0.1:${portaCarregavel}`);
    logStartupEvent('WINDOW_BACKEND_PORT_RESOLVED', {
      stage: 'page-load',
      requestedPort: Number(serverPort),
      resolvedPort: Number(portaCarregavel),
      url: sanitizeStartupUrl(url)
    });
    return abrirJanelaApp(
      url,
      'Erro ao carregar a página de entrada',
      (error) => {
        if (error.code === 'ELECTRON_LOAD_TIMEOUT') {
          const timeoutSeconds = Math.round((error.timeoutMs || 20000) / 1000);
          return `O backend foi confirmado pronto, mas a página não carregou em ${timeoutSeconds} segundos.\nURL: ${sanitizeStartupUrl(url)}\nErro: ${error.message}`;
        }
        return `O backend foi confirmado pronto, mas o Chromium falhou ao carregar a página.\nURL: ${sanitizeStartupUrl(error.url || url)}\nCódigo: ${error.errorCode !== undefined ? error.errorCode : error.code || 'desconhecido'}\nDescrição: ${error.errorDescription || error.message}`;
      },
      tituloJanela
    );
  });
}

function monitorarEncerramentoBackend(server) {
  if (!server || servidoresMonitorados.has(server)) return;
  servidoresMonitorados.add(server);
  server.once('close', () => {
    logStartupEvent('BACKEND_CLOSED', {
      stage: 'http-server-close',
      unexpected: !appShutdownRequested,
      wasListening: server.listening === false
    });
  });
}

function createWindowRemote(remoteUrl, tituloJanela, configServidor = {}) {
  definirSessaoClienteRemoto({
    ipServidor: configServidor.ipServidor,
    porta: configServidor.porta
  });

  return abrirJanelaApp(
    montarUrlLogin(remoteUrl),
    'Erro ao carregar servidor remoto',
    (error) => `Não foi possível conectar ao servidor remoto.\n\n${error.message}`,
    tituloJanela,
    {
      modoClienteRemoto: {
        ipServidor: configServidor.ipServidor,
        porta: configServidor.porta
      }
    }
  );
}

function iniciarAplicacaoElectron(options = {}) {
  const { modulo, tituloJanela = 'CDS Sistemas' } = options;
  if (modulo !== MODULO_ELECTRON) {
    const error = new Error('O módulo solicitado diverge da identidade definida pelo entrypoint Electron.');
    error.code = 'TEF_MODULO_DIVERGENTE';
    throw error;
  }
  appModuloAtual = modulo;
  appShutdownRequested = false;

  // Evita 2ª instância abrindo o mesmo mercadao.db (SQLITE_BUSY / open >60s).
  const possuiLockInstancia = app.requestSingleInstanceLock();
  if (!possuiLockInstancia) {
    logStartupEvent('ELECTRON_SECOND_INSTANCE_ABORTED', {
      stage: 'single-instance',
      module: modulo
    });
    console.error('[CDS-STARTUP] Outra instância do CDS já está em execução. Encerrando este processo.');
    app.quit();
    return;
  }
  app.on('second-instance', () => {
    logStartupEvent('ELECTRON_SECOND_INSTANCE_FOCUS', {
      stage: 'single-instance',
      module: modulo
    });
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.on('before-quit', (event) => {
    appShutdownRequested = true;
    if (!isStartupAborted()) {
      abortStartup({ code: 'ELECTRON_SHUTDOWN', stage: 'app-shutdown' });
    }
    logStartupEvent('ELECTRON_SHUTDOWN_REQUESTED', {
      stage: 'app-shutdown',
      startupAborted: isStartupAborted(),
      encerramentoSeguroEstado
    });

    if (encerramentoSeguroEstado === 'done') {
      return;
    }
    if (encerramentoSeguroEstado === 'cleaning') {
      event.preventDefault();
      return;
    }

    // Nunca carregar ConnectionManager/database sob demanda no shutdown:
    // ConnectionRepository faz require top-level de backend/database e abre SQLite
    // durante a destruição do isolate → napi_throw.
    const dbResolved = resolverModuloSeCarregado('./backend/database');
    if (!dbResolved) {
      encerrarConnectionManagerSeCarregado();
      encerramentoSeguroEstado = 'done';
      return;
    }

    event.preventDefault();
    encerramentoSeguroEstado = 'cleaning';
    let db;
    try {
      db = require('./backend/database');
    } catch (loadError) {
      logStartupEvent('DATABASE_CLOSE_ERROR', {
        stage: 'app-shutdown',
        reason: 'require-during-quit',
        ...serializeStartupError(loadError)
      });
      encerrarConnectionManagerSeCarregado();
      encerramentoSeguroEstado = 'done';
      app.exit(process.exitCode || 0);
      return;
    }

    Promise.resolve()
      .then(() => {
        if (typeof db.closeDatabaseAfterStartupFailure === 'function') {
          return db.closeDatabaseAfterStartupFailure({
            logEvent: logStartupEvent,
            reason: 'electron-before-quit'
          });
        }
        return null;
      })
      .catch((closeError) => {
        logStartupEvent('DATABASE_CLOSE_ERROR', {
          stage: 'app-shutdown',
          reason: 'electron-before-quit',
          ...serializeStartupError(closeError)
        });
      })
      .finally(() => {
        encerrarConnectionManagerSeCarregado();
        encerramentoSeguroEstado = 'done';
        app.exit(process.exitCode || 0);
      });
  });
  logStartupEvent('ELECTRON_STARTING', {
    stage: 'entrypoint',
    module: modulo,
    preferredPort: obterPortaServidor()
  });

  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('disable-gpu');
  app.commandLine.appendSwitch('disable-software-rasterizer');
  app.commandLine.appendSwitch('disable-features', 'UseSkiaRenderer');
  // RC3.16.4 — evita Chromium reutilizar JS/CSS antigos de http://127.0.0.1 após rebuilds
  app.commandLine.appendSwitch('disable-http-cache');

  app.whenReady().then(async () => {
    try {
      if (!(await prepararChaveCriptograficaTef())) {
        logStartupEvent('ELECTRON_STARTUP_ABORTED', {
          stage: 'tef-key-validation',
          code: process.env.CDS_STARTUP_ABORT_CODE || 'TEF_STARTUP_BLOQUEADO'
        });
        process.exitCode = 1;
        encerrarElectronAposAbortoStartup();
        return;
      }

      if (isStartupAborted() || appShutdownRequested) {
        return;
      }

      if (!fs.existsSync(process.env.DB_DIR)) {
        fs.mkdirSync(process.env.DB_DIR, { recursive: true });
      }

      const fiscalDir = path.join(process.env.DB_DIR, 'fiscal');
      if (!fs.existsSync(fiscalDir)) fs.mkdirSync(fiscalDir, { recursive: true });
      ['xml', 'danfe', 'debug', 'certificados'].forEach(sub => {
        const dir = path.join(fiscalDir, sub);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      });

      process.env.FISCAL_DIR = fiscalDir;

      const auditoria = registrarAuditoriaStartup({ modulo: appModuloAtual });
      await invalidarCachesSessao();

      if (isStartupAborted() || appShutdownRequested) {
        return;
      }

      // RC3.16.5 — manifesto/hashes: pacote inconsistente não inicia o ERP (asar)
      // CDS-STARTUP-PERF-02: uma única coleta/varredura; reutiliza diagnostico no log.
      const integridade = garantirIntegridadeOuAbortar({ modulo: appModuloAtual });
      if (!integridade.ok) {
        abortStartup({ code: 'INTEGRIDADE_PACOTE', stage: 'package-integrity' });
        process.exitCode = 1;
        encerrarElectronAposAbortoStartup();
        return;
      }

      const avisoPacote = mensagemPacoteDesatualizado(auditoria.ausentes);
      if (avisoPacote && auditoria.meta.rodandoDeAsar) {
        dialog.showErrorBox('Pacote Electron desatualizado (RC3.16.4)', avisoPacote);
        abortStartup({ code: 'PACOTE_DESATUALIZADO', stage: 'package-integrity' });
        process.exitCode = 1;
        encerrarElectronAposAbortoStartup();
        return;
      } else if (avisoPacote) {
        console.error(avisoPacote);
      }

      console.log('[RC3.16.5] diagnostico-resumo', integridade.diagnostico);

      const configServidor = carregarConfiguracaoServidor(appModuloAtual);

      if (configServidor.modo === 'cliente') {
        console.log(`Modo CLIENTE ativado. Servidor: http://${configServidor.ipServidor}:${configServidor.porta}`);
        iniciarConexaoClienteRemoto({
          configServidor,
          modulo: appModuloAtual,
          abrirJanelaRemota: (urlBase) => createWindowRemote(urlBase, tituloJanela, configServidor),
          iniciarServidorLocal: () => iniciarBackendLocal(tituloJanela),
          encerrarApp: () => app.quit()
        }).catch((error) => {
          dialog.showErrorBox('Erro ao conectar no servidor', error.message || String(error));
          abortStartup({ code: 'CLIENTE_REMOTO_FALHOU', stage: 'remote-client' });
          process.exitCode = 1;
          encerrarElectronAposAbortoStartup();
        });
        return;
      }

      if (modulo === 'pdv') {
        console.log('PDV local: iniciando backend compartilhado...');
      }

      if (isStartupAborted() || appShutdownRequested) {
        return;
      }

      const portaPreferida = obterPortaServidor();
      logStartupEvent('PORT_SELECTION_STARTED', {
        stage: 'port-selection',
        preferredPort: portaPreferida
      });
      selecionarPortaBackend(portaPreferida)
        .then(async (portaLivre) => {
          if (isStartupAborted() || appShutdownRequested) {
            const abortError = new Error('Startup abortado antes de carregar o backend.');
            abortError.code = 'CDS_STARTUP_ABORTED';
            abortError.stage = 'port-selection';
            throw abortError;
          }
          process.env.PORT = String(portaLivre);
          logStartupEvent('PORT_SELECTED', { stage: 'port-selection', port: portaLivre });
          try {
            await exigirChaveCriptograficaTef();
          } catch (error) {
            error.stage = error.stage || 'tef-key-validation';
            throw error;
          }
          if (isStartupAborted() || appShutdownRequested) {
            const abortError = new Error('Startup abortado antes de carregar o backend.');
            abortError.code = 'CDS_STARTUP_ABORTED';
            abortError.stage = 'tef-key-validation';
            throw abortError;
          }
          const server = require('./backend/server');
          monitorarEncerramentoBackend(server);
          return aguardarListening(server).then(() => server);
        })
        .then((server) => {
          if (isStartupAborted() || appShutdownRequested) {
            return;
          }
          const address = server.address();
          const portaReal = address && typeof address === 'object' ? address.port : obterPortaServidor();
          logStartupEvent('BACKEND_READY', {
            stage: 'backend-readiness',
            port: portaReal,
            address: address && typeof address === 'object' ? address.address : String(address || '')
          });
          createWindow(portaReal, tituloJanela);
          agendarInitClientErpOficialSeAutorizado();
        })
        .catch((error) => {
          if (error && error.code === 'CDS_STARTUP_ABORTED') {
            logStartupEvent('ELECTRON_STARTUP_ABORTED', {
              stage: error.stage || 'backend-startup',
              code: error.code
            });
            process.exitCode = 1;
            encerrarElectronAposAbortoStartup();
            return;
          }
          const stage = error.stage || 'backend-startup';
          abortStartup({ code: error.code || 'BACKEND_STARTUP_FAILED', stage });
          logStartupEvent('BACKEND_STARTUP_FAILED', {
            stage,
            port: Number(process.env.PORT) || null,
            ...serializeStartupError(error)
          });
          dialog.showErrorBox(
            'Erro ao iniciar o backend',
            `Falha na etapa: ${stage}\nCódigo: ${error.code || 'desconhecido'}\nDetalhe: ${error.message || String(error)}`
          );
          process.exitCode = 1;
          encerrarElectronAposAbortoStartup();
        });
    } catch (error) {
      abortStartup({
        code: error.code || 'ELECTRON_STARTUP_FAILED',
        stage: error.stage || 'electron-bootstrap'
      });
      logStartupEvent('ELECTRON_STARTUP_FAILED', {
        stage: error.stage || 'electron-bootstrap',
        ...serializeStartupError(error)
      });
      dialog.showErrorBox('Erro ao iniciar o sistema', error.stack || String(error));
      process.exitCode = 1;
      encerrarElectronAposAbortoStartup();
    }
  });

  app.on('window-all-closed', () => {
    encerrarConnectionManagerSeCarregado();
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('will-quit', () => {
    encerrarConnectionManagerSeCarregado();
  });
}

module.exports = { iniciarAplicacaoElectron };
