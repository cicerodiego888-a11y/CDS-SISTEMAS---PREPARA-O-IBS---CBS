/**
 * Feature flag MIP — Sprint 02.
 * Default OFF: nenhum consumidor deve ativar até validação.
 * @module motores/produto-identidade/config/produtoIdentidadeFlags
 */

const FLAG_CHAVE = 'produto_identidade_enabled';
const MIP_HYDRATION_TIMEOUT_MS = 3000;

/** Estado em memória (default OFF). */
let _enabled = false;

/**
 * @returns {boolean}
 */
function isProdutoIdentidadeEnabled() {
  if (process.env.PRODUTO_IDENTIDADE_ENABLED === '1'
    || process.env.PRODUTO_IDENTIDADE_ENABLED === 'true') {
    return true;
  }
  if (process.env.PRODUTO_IDENTIDADE_ENABLED === '0'
    || process.env.PRODUTO_IDENTIDADE_ENABLED === 'false') {
    return false;
  }
  return _enabled === true;
}

/**
 * Apenas para testes / admin explícito. Não ligar em produção sem homologação.
 * @param {boolean} valor
 */
function setProdutoIdentidadeEnabled(valor) {
  _enabled = valor === true;
}

function getFlagChave() {
  return FLAG_CHAVE;
}

/**
 * Tenta hidratar da tabela configuracoes; ausência do registro mantém o default.
 * @param {Object} db
 * @returns {Promise<boolean>}
 */
function hidratarFlagDoBanco(db, options = {}) {
  return new Promise((resolve, reject) => {
    if (!db || typeof db.get !== 'function') {
      reject(new TypeError('Database connection is required to hydrate the product identity flag.'));
      return;
    }

    const hydrationOptions = options && typeof options === 'object' ? options : {};
    const timeoutMs = Number.isFinite(hydrationOptions.timeoutMs) && hydrationOptions.timeoutMs > 0
      ? hydrationOptions.timeoutMs
      : MIP_HYDRATION_TIMEOUT_MS;
    let settled = false;
    const timer = setTimeout(() => {
      const error = new Error(`MIP flag hydration timed out after ${timeoutMs} ms.`);
      error.code = 'MIP_HYDRATION_TIMEOUT';
      error.stage = 'mip-hydration';
      error.timeoutMs = timeoutMs;
      settled = true;
      reject(error);
    }, timeoutMs);

    function finish(error, row) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) {
        reject(error);
        return;
      }
      if (row) {
        const value = String(row.valor || '').toLowerCase();
        _enabled = value === '1' || value === 'true' || value === 'sim';
      }
      resolve(isProdutoIdentidadeEnabled());
    }

    try {
      db.get(
        'SELECT valor FROM configuracoes WHERE chave = ? LIMIT 1',
        [FLAG_CHAVE],
        finish
      );
    } catch (error) {
      finish(error);
    }
  });
}

module.exports = {
  FLAG_CHAVE,
  MIP_HYDRATION_TIMEOUT_MS,
  isProdutoIdentidadeEnabled,
  setProdutoIdentidadeEnabled,
  getFlagChave,
  hidratarFlagDoBanco
};
