'use strict';

/**
 * Sincroniza DESTAXA_REAL_TRANSACTION_ENABLED do escopo User (Windows)
 * para process.env no boot do Electron.
 *
 * Motivo: terminais abertos antes de setx/User=1 continuam com Process=0
 * mesmo após reinício do npm start na mesma sessão.
 * Não liga o gate sozinho — só propaga o valor já persistido em User.
 */

const { execFileSync } = require('child_process');
const { REAL_TRANSACTION_ENV } = require('./destaxaConstantes');

function lerVariavelUsuarioWindows(nome) {
  if (process.platform !== 'win32') return null;
  try {
    const out = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `[Environment]::GetEnvironmentVariable('${nome}','User')`
      ],
      { encoding: 'utf8', windowsHide: true, timeout: 5000 }
    );
    return String(out || '').trim();
  } catch (_) {
    return null;
  }
}

/**
 * @returns {{ aplicado: boolean, antes: string|null, depois: string|null, fonte: string|null }}
 */
function sincronizarGateFinanceiroDoUsuario() {
  const antes = process.env[REAL_TRANSACTION_ENV] != null
    ? String(process.env[REAL_TRANSACTION_ENV])
    : null;

  if (process.platform !== 'win32') {
    return { aplicado: false, antes, depois: antes, fonte: null };
  }

  const userVal = lerVariavelUsuarioWindows(REAL_TRANSACTION_ENV);
  if (userVal == null || userVal === '') {
    return { aplicado: false, antes, depois: antes, fonte: null };
  }

  // Propaga literal do User (incluindo "0" ou "1") para o processo atual.
  process.env[REAL_TRANSACTION_ENV] = userVal;
  return {
    aplicado: true,
    antes,
    depois: userVal,
    fonte: 'User'
  };
}

module.exports = {
  sincronizarGateFinanceiroDoUsuario,
  lerVariavelUsuarioWindows
};
