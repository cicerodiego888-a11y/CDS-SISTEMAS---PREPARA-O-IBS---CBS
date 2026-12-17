'use strict';

const crypto = require('crypto');

function ordenarJsonEstavel(valor) {
  if (Array.isArray(valor)) return valor.map(ordenarJsonEstavel);
  if (!valor || typeof valor !== 'object') return valor;
  return Object.keys(valor).sort().reduce((obj, chave) => {
    obj[chave] = ordenarJsonEstavel(valor[chave]);
    return obj;
  }, {});
}

function resolverIdempotenciaVenda(body = {}) {
  const valor = body.idempotency_key;
  if (valor == null || String(valor).trim() === '') return null;
  const chave = String(valor).trim();
  if (chave.length > 128 || /[^\x21-\x7E]/.test(chave)) {
    const erro = new Error('Chave de idempotência da venda inválida.');
    erro.status = 400;
    return { erro };
  }

  const payload = { ...body };
  delete payload.idempotency_key;
  const fingerprint = crypto
    .createHash('sha256')
    .update(JSON.stringify(ordenarJsonEstavel(payload)))
    .digest('hex');
  return { chave, fingerprint };
}

module.exports = { resolverIdempotenciaVenda };
