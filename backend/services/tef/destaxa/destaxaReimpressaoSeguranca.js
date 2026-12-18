'use strict';

/**
 * DESTAXA-REPRINT-03 — segurança da reimpressão TEF.
 * CDS = uma instalação / um CNPJ / um banco. Sem multiempresa.
 */

const CODIGOS = Object.freeze({
  NAO_AUTENTICADO: 'TEF_REIMPRESSAO_NAO_AUTENTICADO',
  CONTEXTO_INVALIDO: 'TEF_REIMPRESSAO_CONTEXTO_INVALIDO',
  VINCULO_OBRIGATORIO: 'TEF_REIMPRESSAO_VINCULO_OBRIGATORIO',
  TRANSACAO_AUSENTE: 'TEF_REIMPRESSAO_TRANSACAO_AUSENTE',
  ESCOPO_INSTALACAO: 'TEF_REIMPRESSAO_ESCOPO_INSTALACAO'
});

/**
 * Contexto da instalação a partir da requisição autenticada.
 * Ignora qualquer empresa_id do body (não é autoridade).
 */
function obterContextoInstalacao(req = {}) {
  const user = req.user || req.usuario || null;
  const usuarioId = user && (user.id != null ? user.id : user.usuario_id);
  const autenticado = usuarioId != null && String(usuarioId).trim() !== '';
  return {
    nivel: 'instalacao',
    autenticado,
    usuarioId: autenticado ? Number(usuarioId) || usuarioId : null,
    // Body nunca define escopo
    empresaIdBodyIgnorado: Boolean(
      req.body && (req.body.empresa_id != null || req.body.empresaId != null)
    )
  };
}

function exigirContextoInstalacaoAutenticado(contexto) {
  if (!contexto || contexto.autenticado !== true) {
    return {
      ok: false,
      codigo: CODIGOS.NAO_AUTENTICADO,
      mensagem: 'Autenticação obrigatória para reimpressão TEF.'
    };
  }
  return {
    ok: true,
    codigo: null,
    mensagem: null,
    contexto: {
      nivel: 'instalacao',
      autenticado: true,
      usuarioId: contexto.usuarioId,
      autorizadoInstalacao: true
    }
  };
}

/**
 * Opções propagadas ao adapter/TefManager após auth na rota.
 */
function opcoesSegurancaReimpressao(contextoValidado) {
  return {
    autorizadoInstalacao: true,
    nivel: 'instalacao',
    usuarioId: contextoValidado && contextoValidado.usuarioId != null
      ? contextoValidado.usuarioId
      : null
  };
}

module.exports = {
  CODIGOS,
  obterContextoInstalacao,
  exigirContextoInstalacaoAutenticado,
  opcoesSegurancaReimpressao
};
