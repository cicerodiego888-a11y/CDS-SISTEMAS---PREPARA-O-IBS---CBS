'use strict';

/**
 * DESTAXA-PIX-11 / PIX-12 — Preferência de exibição adicional do QR Code PIX no computador.
 * Persistida no JSON oficial de Configurações Avançadas (sem schema/migration).
 *
 * Semântica confirmada pela Destaxa (PIX-12):
 * - displayAck faz o Client exibir o QR no PinPad (se conectado).
 * - O CDS não controla a exibição no PinPad.
 * - O CDS controla somente a exibição adicional no computador.
 *
 * Valores internos (compatíveis): PINPAD | TELA_DO_COMPUTADOR
 * Rótulo UI de TELA_DO_COMPUTADOR: "PINPAD + COMPUTADOR" (sem exclusividade).
 */

const fs = require('fs');

const CHAVE = 'pixQrLocalExibicao';
const LOCAIS = Object.freeze({
  PINPAD: 'PINPAD',
  TELA_DO_COMPUTADOR: 'TELA_DO_COMPUTADOR'
});
const PADRAO = LOCAIS.PINPAD;

function normalizarLocalExibicaoQrPix(valor) {
  const bruto = String(valor == null ? '' : valor).trim().toUpperCase();
  const s = bruto.replace(/\s+/g, '_');
  if (s === LOCAIS.PINPAD) return LOCAIS.PINPAD;
  if (
    s === LOCAIS.TELA_DO_COMPUTADOR
    || s === 'TELA_COMPUTADOR'
    || s === 'TELA'
    || s === 'PINPAD_+_COMPUTADOR'
    || s === 'PINPAD_COMPUTADOR'
    || bruto === 'TELA DO COMPUTADOR'
    || bruto === 'PINPAD + COMPUTADOR'
  ) {
    return LOCAIS.TELA_DO_COMPUTADOR;
  }
  return PADRAO;
}

function ehTelaComputador(valor) {
  return normalizarLocalExibicaoQrPix(valor) === LOCAIS.TELA_DO_COMPUTADOR;
}

function lerPreferencia(cfg) {
  try {
    const configService = require('../configuracaoService');
    const fonte = cfg && typeof cfg === 'object' ? cfg : configService.readConfig();
    return normalizarLocalExibicaoQrPix(fonte[CHAVE]);
  } catch (_) {
    return PADRAO;
  }
}

function gravarPreferencia(valor) {
  const configService = require('../configuracaoService');
  configService.ensureConfigFile();
  const normalizado = normalizarLocalExibicaoQrPix(valor);
  const current = configService.readConfig();
  const toSave = {
    ...current,
    [CHAVE]: normalizado
  };
  fs.writeFileSync(configService.getConfigPath(), `${JSON.stringify(toSave, null, 2)}\n`, 'utf8');
  if (typeof configService.syncElectronConfig === 'function') {
    configService.syncElectronConfig(toSave);
  }
  if (typeof configService.reloadGlobalConfig === 'function') {
    configService.reloadGlobalConfig();
  }
  return normalizado;
}

module.exports = {
  CHAVE,
  LOCAIS,
  PADRAO,
  normalizarLocalExibicaoQrPix,
  ehTelaComputador,
  lerPreferencia,
  gravarPreferencia
};
