'use strict';

/**
 * DESTAXA-CPF-04 — Solicitar CPF do consumidor no início da venda.
 * Persistido em `configuracoes` (chave/valor). Somente SUPER_ADMIN altera.
 * Sem migration/schema novo.
 */

const CHAVE = 'pdv_solicitar_cpf_consumidor';
const MODALIDADES = Object.freeze({
  PINPAD: 'PINPAD',
  TECLADO: 'TECLADO'
});
const PADRAO = Object.freeze({
  solicitar: false,
  modalidade: MODALIDADES.PINPAD
});
const DESCRICAO =
  'Solicitar CPF do consumidor no início da venda (PinPad ou Teclado). Somente Super Usuário.';

let cacheValor = { ...PADRAO };
let cacheHidratado = false;

function ehChave(chave) {
  return String(chave || '') === CHAVE;
}

function normalizarModalidade(valor) {
  const s = String(valor == null ? '' : valor).trim().toUpperCase();
  if (s === MODALIDADES.TECLADO || s === 'TECLADO_PDV' || s === 'KEYBOARD') {
    return MODALIDADES.TECLADO;
  }
  return MODALIDADES.PINPAD;
}

function normalizarSolicitar(valor) {
  if (valor === true || valor === 1) return true;
  const s = String(valor == null ? '' : valor).trim().toUpperCase();
  return s === '1' || s === 'TRUE' || s === 'SIM' || s === 'ON' || s === 'ATIVADO';
}

function parseValorArmazenado(bruto) {
  if (bruto == null || String(bruto).trim() === '') {
    return { ...PADRAO };
  }
  const texto = String(bruto).trim();
  try {
    if (texto.startsWith('{')) {
      const obj = JSON.parse(texto);
      const solicitar = normalizarSolicitar(obj.solicitar);
      return {
        solicitar,
        modalidade: solicitar
          ? normalizarModalidade(obj.modalidade)
          : MODALIDADES.PINPAD
      };
    }
  } catch (_) { /* fallback legado */ }

  // Legado: ATIVADO/DESATIVADO → solicitar, modalidade padrão PinPad
  const upper = texto.toUpperCase();
  if (upper === 'ATIVADO' || upper === '1' || upper === 'TRUE') {
    return { solicitar: true, modalidade: MODALIDADES.PINPAD };
  }
  return { ...PADRAO };
}

function serializarValor(cfg) {
  const solicitar = cfg.solicitar === true;
  return JSON.stringify({
    solicitar,
    modalidade: solicitar ? normalizarModalidade(cfg.modalidade) : MODALIDADES.PINPAD
  });
}

function aplicarCache(cfg) {
  cacheValor = {
    solicitar: cfg.solicitar === true,
    modalidade: normalizarModalidade(cfg.modalidade)
  };
  cacheHidratado = true;
  return { ...cacheValor };
}

function montarResposta(cfg) {
  const solicitar = cfg.solicitar === true;
  const modalidade = solicitar
    ? normalizarModalidade(cfg.modalidade)
    : MODALIDADES.PINPAD;
  return Object.freeze({
    chave: CHAVE,
    solicitar,
    modalidade,
    valor: {
      solicitar,
      modalidade
    },
    // Compatível com selects ATIVADO/DESATIVADO de outras configs PDV
    estado: solicitar ? 'ATIVADO' : 'DESATIVADO'
  });
}

function lerSync() {
  return montarResposta(cacheValor);
}

function ler(db, callback) {
  db.get(
    'SELECT valor FROM configuracoes WHERE chave = ?',
    [CHAVE],
    (err, row) => {
      if (err) return callback(err);
      const cfg = parseValorArmazenado(row && row.valor);
      aplicarCache(cfg);
      callback(null, montarResposta(cfg));
    }
  );
}

function hidratar(db, callback) {
  ler(db, (err, dados) => {
    if (typeof callback === 'function') callback(err, dados);
  });
}

function salvar(db, entrada, callback) {
  let solicitar;
  let modalidade;
  if (entrada && typeof entrada === 'object' && !Array.isArray(entrada)) {
    solicitar = normalizarSolicitar(
      entrada.solicitar != null ? entrada.solicitar : entrada.valor
    );
    modalidade = normalizarModalidade(entrada.modalidade);
  } else if (typeof entrada === 'string' && entrada.trim().startsWith('{')) {
    const parsed = parseValorArmazenado(entrada);
    solicitar = parsed.solicitar;
    modalidade = parsed.modalidade;
  } else {
    solicitar = normalizarSolicitar(entrada);
    modalidade = MODALIDADES.PINPAD;
  }

  if (solicitar !== true) {
    solicitar = false;
    modalidade = MODALIDADES.PINPAD;
  } else if (modalidade !== MODALIDADES.PINPAD && modalidade !== MODALIDADES.TECLADO) {
    const erro = new Error('Modalidade inválida. Use PINPAD ou TECLADO.');
    erro.status = 400;
    return callback(erro);
  }

  const cfg = { solicitar, modalidade };
  const serializado = serializarValor(cfg);

  db.run(
    `INSERT INTO configuracoes (chave, valor, tipo, descricao, updated_at)
     VALUES (?, ?, 'string', ?, datetime('now', 'localtime'))
     ON CONFLICT(chave) DO UPDATE SET
       valor = excluded.valor,
       tipo = excluded.tipo,
       descricao = excluded.descricao,
       updated_at = excluded.updated_at`,
    [CHAVE, serializado, DESCRICAO],
    function onSave(err) {
      if (err) return callback(err);
      aplicarCache(cfg);
      callback(null, montarResposta(cfg));
    }
  );
}

function exigirSuperAdminAlteracao(req, res, next) {
  const perfilLogado = String(req.user?.perfil || '').toUpperCase();
  if (perfilLogado !== 'SUPER_ADMIN') {
    return res.status(403).json({
      error: 'Apenas SUPER USUÁRIO (proprietário) pode alterar esta configuração.',
      erro: 'Apenas SUPER USUÁRIO (proprietário) pode alterar esta configuração.'
    });
  }
  return next();
}

module.exports = {
  CHAVE,
  MODALIDADES,
  PADRAO,
  DESCRICAO,
  ehChave,
  normalizarModalidade,
  normalizarSolicitar,
  parseValorArmazenado,
  serializarValor,
  montarResposta,
  lerSync,
  ler,
  hidratar,
  salvar,
  exigirSuperAdminAlteracao,
  _resetCacheForTests: () => {
    cacheValor = { ...PADRAO };
    cacheHidratado = false;
  },
  _cacheHidratado: () => cacheHidratado
};
