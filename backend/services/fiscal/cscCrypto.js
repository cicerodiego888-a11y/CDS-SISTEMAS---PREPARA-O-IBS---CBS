'use strict';

/**
 * CG-FISCAL-01 — Criptografia autenticada (AES-256-GCM) para tokens CSC.
 * Usa exclusivamente TEF_ENCRYPTION_KEY provisionada no servidor (Electron/safeStorage).
 * Nunca usa chave fixa no código-fonte.
 */

const crypto = require('crypto');
const { chaveDesenvolvimentoProibida } = require('../tef/tefReconciliationEvidence');

const PREFIXO = 'cscgcm1';
const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;

function criarErro(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function obterChaveServidor() {
  const envKey = process.env.TEF_ENCRYPTION_KEY;
  if (envKey == null || String(envKey).trim() === '') {
    throw criarErro(
      'FISCAL_CSC_CRYPTO_KEY_UNAVAILABLE',
      'Chave criptográfica ausente. Não é possível gravar ou ler o token CSC.'
    );
  }
  if (!/^[0-9a-fA-F]{64}$/.test(envKey)) {
    throw criarErro(
      'FISCAL_CSC_CRYPTO_KEY_INVALID',
      'Chave criptográfica inválida. Não é possível gravar ou ler o token CSC.'
    );
  }
  if (chaveDesenvolvimentoProibida(envKey)) {
    throw criarErro(
      'FISCAL_CSC_CRYPTO_KEY_INVALID',
      'Chave criptográfica de desenvolvimento proibida para CSC.'
    );
  }
  return Buffer.from(envKey, 'hex');
}

function chaveDisponivel() {
  try {
    obterChaveServidor();
    return { ok: true };
  } catch (error) {
    return { ok: false, code: error.code, message: error.message };
  }
}

function eCiphertextCsc(valor) {
  return typeof valor === 'string' && valor.startsWith(`${PREFIXO}:`);
}

/**
 * @param {string} textoClaro
 * @returns {string} ciphertext versionado
 */
function criptografarTokenCsc(textoClaro) {
  if (textoClaro == null || String(textoClaro).trim() === '') {
    throw criarErro('FISCAL_CSC_TOKEN_VAZIO', 'Token CSC não pode ser vazio.');
  }
  const key = obterChaveServidor();
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const plaintext = Buffer.from(String(textoClaro), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [
    PREFIXO,
    iv.toString('base64url'),
    tag.toString('base64url'),
    encrypted.toString('base64url')
  ].join(':');
}

/**
 * @param {string} ciphertext
 * @returns {string}
 */
function descriptografarTokenCsc(ciphertext) {
  if (!eCiphertextCsc(ciphertext)) {
    throw criarErro(
      'FISCAL_CSC_CIPHER_INVALID',
      'Formato de token CSC criptografado inválido.'
    );
  }
  const partes = String(ciphertext).split(':');
  if (partes.length !== 4) {
    throw criarErro('FISCAL_CSC_CIPHER_INVALID', 'Formato de token CSC criptografado inválido.');
  }
  const [, ivB64, tagB64, dataB64] = partes;
  const key = obterChaveServidor();
  try {
    const iv = Buffer.from(ivB64, 'base64url');
    const tag = Buffer.from(tagB64, 'base64url');
    const data = Buffer.from(dataB64, 'base64url');
    if (iv.length !== IV_LENGTH || tag.length !== AUTH_TAG_LENGTH) {
      throw new Error('iv/tag length');
    }
    const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(data), decipher.final()]);
    return plain.toString('utf8');
  } catch (error) {
    if (error && error.code && String(error.code).startsWith('FISCAL_CSC_')) throw error;
    throw criarErro(
      'FISCAL_CSC_DECRYPT_FAILED',
      'Falha ao descriptografar token CSC (chave ausente, inválida ou ciphertext corrompido).'
    );
  }
}

/**
 * Resolve token em claro para uso interno (emissão).
 * Aceita ciphertext novo ou legado plaintext (migração).
 */
function resolverTokenEmClaro(valorArmazenado) {
  if (valorArmazenado == null || String(valorArmazenado).trim() === '') {
    return '';
  }
  const raw = String(valorArmazenado);
  if (eCiphertextCsc(raw)) {
    return descriptografarTokenCsc(raw);
  }
  // Legado plaintext — não logar. Consumidor deve migrar na próxima gravação.
  return raw;
}

module.exports = {
  PREFIXO,
  chaveDisponivel,
  obterChaveServidor,
  eCiphertextCsc,
  criptografarTokenCsc,
  descriptografarTokenCsc,
  resolverTokenEmClaro
};
