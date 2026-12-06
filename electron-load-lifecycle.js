'use strict';

const { sanitizeStartupUrl, serializeStartupError } = require('./backend/startupDiagnostics');
const { STARTUP_READINESS_TIMEOUT_MS } = require('./backend/databaseReadiness');

function aguardarBackendPronto(server, options = {}) {
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
    ? options.timeoutMs
    : STARTUP_READINESS_TIMEOUT_MS;
  const log = typeof options.log === 'function' ? options.log : () => {};

  return new Promise((resolve, reject) => {
    if (!server) {
      const error = new Error('Servidor backend não foi inicializado.');
      error.code = 'BACKEND_NOT_CREATED';
      error.stage = 'backend-readiness';
      reject(error);
      return;
    }
    if (server.listening) {
      resolve();
      return;
    }

    let settled = false;
    const timer = setTimeout(() => {
      const error = new Error(`Servidor não entrou em listening em ${timeoutMs} ms.`);
      error.code = 'BACKEND_LISTEN_TIMEOUT';
      error.stage = 'backend-readiness';
      log('BACKEND_STARTUP_TIMEOUT', {
        timeoutMs,
        ...serializeStartupError(error)
      });
      finish(error);
    }, timeoutMs);

    function cleanup() {
      clearTimeout(timer);
      server.off('listening', onListening);
      server.off('error', onError);
      server.off('close', onClose);
    }

    function finish(error) {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) reject(error);
      else resolve();
    }

    function onListening() {
      log('BACKEND_READY', { stage: 'backend-readiness' });
      finish();
    }

    function onError(error) {
      if (settled) return;
      if (!error.stage) error.stage = 'http-listen';
      log('BACKEND_STARTUP_FAILED', {
        stage: error.stage,
        ...serializeStartupError(error)
      });
      finish(error);
    }

    function onClose() {
      if (settled || server.listening) return;
      const error = new Error('Backend encerrou antes de confirmar listening.');
      error.code = 'BACKEND_CLOSED_BEFORE_READY';
      error.stage = 'backend-readiness';
      log('BACKEND_STARTUP_FAILED', {
        stage: error.stage,
        ...serializeStartupError(error)
      });
      finish(error);
    }

    server.once('listening', onListening);
    server.once('error', onError);
    server.once('close', onClose);
    if (server.startupPromise && typeof server.startupPromise.then === 'function') {
      server.startupPromise.then(
        () => {
          if (server.listening) finish();
        },
        onError
      );
    }
  });
}

function carregarJanelaComDiagnostico(window, url, options = {}) {
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
    ? options.timeoutMs
    : 20000;
  const log = typeof options.log === 'function' ? options.log : () => {};
  const safeUrl = sanitizeStartupUrl(url);

  return new Promise((resolve, reject) => {
    let settled = false;
    let pageLoaded = false;
    const loadStartedAt = Date.now();
    const timer = setTimeout(() => {
      const error = new Error(`Timeout ao carregar ${safeUrl} após ${timeoutMs} ms.`);
      error.code = 'ELECTRON_LOAD_TIMEOUT';
      error.stage = 'page-load';
      error.timeoutMs = timeoutMs;
      log('WINDOW_LOAD_TIMEOUT', {
        url: safeUrl,
        timeoutMs,
        loadDurationMs: Date.now() - loadStartedAt,
        ...serializeStartupError(error)
      });
      finish(error);
    }, timeoutMs);

    function cleanup() {
      clearTimeout(timer);
      window.webContents.off('did-finish-load', onFinish);
    }

    function finish(error) {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) reject(error);
      else resolve();
    }

    function onFinish() {
      pageLoaded = true;
      log('WINDOW_LOAD_FINISHED', {
        url: safeUrl,
        loadDurationMs: Date.now() - loadStartedAt
      });
      finish();
    }

    function onFail(_event, errorCode, errorDescription, validatedUrl, isMainFrame) {
      if (errorCode === -3) return;
      const failedUrl = sanitizeStartupUrl(validatedUrl || url);
      const details = {
        errorCode,
        errorDescription: String(errorDescription || ''),
        isMainFrame: !!isMainFrame,
        pageLoaded,
        url: failedUrl,
        loadDurationMs: Date.now() - loadStartedAt
      };
      const event = isMainFrame
        ? (pageLoaded ? 'WINDOW_NAVIGATION_FAILED_AFTER_LOAD' : 'WINDOW_LOAD_FAILED')
        : 'WINDOW_RESOURCE_LOAD_FAILED';
      log(event, details);
      if (!isMainFrame || pageLoaded) return;

      const error = new Error(`${errorDescription || 'Chromium falhou ao carregar a página'} (${errorCode}) em ${failedUrl}`);
      error.code = 'ELECTRON_DID_FAIL_LOAD';
      error.stage = 'page-load';
      error.errorCode = errorCode;
      error.errorDescription = String(errorDescription || '');
      error.url = failedUrl;
      finish(error);
    }

    function onConsoleMessage(_event, level, message, line, sourceId) {
      if (Number(level) < 2) return;
      const loginDiagnostic = String(message || '').match(/\[CDS-LOGIN-DIAG\]\s+([A-Z_]+)\s+(\{.*\})/);
      if (loginDiagnostic) {
        let status = null;
        try {
          const payload = JSON.parse(loginDiagnostic[2]);
          if (Number.isFinite(Number(payload.status))) status = Number(payload.status);
        } catch (_) {
          status = null;
        }
        log('WINDOW_AUTH_REQUEST_FAILED', {
          endpoint: 'auth/login',
          status,
          pageLoaded
        });
        return;
      }
      log('WINDOW_RENDERER_CONSOLE_ERROR', {
        level: Number(level),
        line: Number(line) || null,
        source: sanitizeStartupUrl(sourceId || '')
      });
    }

    function onWindowClosed() {
      window.webContents.off('did-fail-load', onFail);
      window.webContents.off('console-message', onConsoleMessage);
    }

    log('WINDOW_LOAD_START', { url: safeUrl, timeoutMs, loadStartedAt });
    window.webContents.on('did-finish-load', onFinish);
    window.webContents.on('did-fail-load', onFail);
    window.webContents.on('console-message', onConsoleMessage);
    if (typeof window.once === 'function') window.once('closed', onWindowClosed);

    window.loadURL(url).catch((loadError) => {
      const message = String(loadError && loadError.message ? loadError.message : loadError);
      if (message.includes('ERR_ABORTED')) return;
      const error = new Error(message);
      error.code = loadError && loadError.code ? loadError.code : 'ELECTRON_LOAD_URL_FAILED';
      error.stage = 'page-load';
      error.cause = loadError;
      log('WINDOW_LOAD_REQUEST_FAILED', {
        url: safeUrl,
        loadDurationMs: Date.now() - loadStartedAt,
        ...serializeStartupError(error)
      });
      finish(error);
    });
  });
}

module.exports = { aguardarBackendPronto, carregarJanelaComDiagnostico };
