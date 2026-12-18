'use strict';

/**
 * TEF-IMPRESSÃO-01 — impressão HTML na impressora de cupom (Electron).
 * Substitui ESC/POS USB como caminho principal das vias TEF.
 */

function nomeImpressoraValido(deviceName) {
  const n = String(deviceName || '').trim();
  return n || null;
}

/**
 * @param {string} html
 * @param {string|null} deviceName
 * @param {{ BrowserWindow?: Function, enriquecerHtml?: Function }} deps
 */
async function imprimirHtmlCupomElectron(html, deviceName, deps = {}) {
  const device = nomeImpressoraValido(deviceName);
  if (!device) {
    return { sucesso: false, motivo: 'sem-impressora-termica' };
  }

  let BrowserWindow = deps.BrowserWindow;
  if (!BrowserWindow) {
    try {
      ({ BrowserWindow } = require('electron'));
    } catch (_) {
      return { sucesso: false, motivo: 'electron-ausente' };
    }
  }

  let enriquecer = deps.enriquecerHtml;
  if (typeof enriquecer !== 'function') {
    try {
      const janelas = require('../../../electron-janelas-modulo');
      if (typeof janelas.enriquecerHtmlImpressaoTermica === 'function') {
        enriquecer = janelas.enriquecerHtmlImpressaoTermica;
      }
    } catch (_) { /* ignore */ }
  }
  if (typeof enriquecer !== 'function') {
    enriquecer = (h) => String(h || '');
  }

  const printWindow = new BrowserWindow({
    width: 380,
    height: 900,
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true
    }
  });

  const payload = enriquecer(String(html || ''));
  await printWindow.loadURL(
    `data:text/html;charset=utf-8,${encodeURIComponent(payload)}`
  );

  const printOptions = {
    silent: true,
    printBackground: true,
    deviceName: device,
    margins: { marginType: 'none' }
  };

  return new Promise((resolve) => {
    printWindow.webContents.print(printOptions, (success, errorType) => {
      try {
        if (!printWindow.isDestroyed()) printWindow.close();
      } catch (_) { /* ignore */ }
      if (success) {
        resolve({ sucesso: true });
      } else {
        resolve({
          sucesso: false,
          motivo: String(errorType || 'falha-impressao')
        });
      }
    });
  });
}

/**
 * Resolve deviceName da config impressora_cupom (callback sqlite).
 */
function obterImpressoraCupomDb(db, callback) {
  if (!db || typeof db.get !== 'function') {
    callback(null, null);
    return;
  }
  db.get(
    "SELECT valor FROM configuracoes WHERE chave = 'impressora_cupom'",
    (err, row) => {
      if (err) {
        callback(err, null);
        return;
      }
      callback(null, row && row.valor ? String(row.valor) : null);
    }
  );
}

function obterImpressoraCupomAsync(db) {
  return new Promise((resolve, reject) => {
    obterImpressoraCupomDb(db, (err, nome) => {
      if (err) reject(err);
      else resolve(nome);
    });
  });
}

module.exports = {
  imprimirHtmlCupomElectron,
  obterImpressoraCupomDb,
  obterImpressoraCupomAsync,
  nomeImpressoraValido
};
