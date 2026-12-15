'use strict';

/**
 * Escopo de autorização de leitura de venda (PDV / TEF).
 * Padrão oficial do projeto (sem migration):
 * - JWT / req.user é a autoridade (não query/body do frontend).
 * - Eixos operacionais: terminal_id, caixa_sessao_id, operador_id.
 * - Multiempresa / multiunidade: empresa_id e unidade_id|filial_id
 *   quando presentes no usuário autenticado E na venda (mesmo padrão
 *   fail-safe de RelatorioVendasService.montarEmpresaFiltroSegura).
 */

function parsePositiveInteger(value) {
  const num = Number(value);
  return Number.isInteger(num) && num > 0 ? num : null;
}

function perfilPrivilegiado(user = {}) {
  const role = String(user.role || '').toLowerCase();
  const perfil = String(user.perfil || '').toUpperCase();
  return role === 'admin'
    || perfil === 'ADMIN'
    || perfil === 'SUPER_ADMIN'
    || perfil === 'SUPORTE';
}

/**
 * Escopo autorizado a partir do usuário autenticado.
 * Ignora empresa/unidade/terminal vindos de query/body como autoridade.
 */
function resolverEscopoUsuarioAutenticado(req = {}) {
  const user = req.user || {};
  return {
    usuario_id: parsePositiveInteger(user.id ?? user.usuario_id),
    empresa_id: parsePositiveInteger(user.empresa_id ?? user.company_id ?? user.tenant_id),
    unidade_id: parsePositiveInteger(user.unidade_id ?? user.filial_id),
    terminal_id: parsePositiveInteger(user.terminal_id),
    caixa_sessao_id: parsePositiveInteger(user.caixa_sessao_id),
    privilegiado: perfilPrivilegiado(user)
  };
}

function mesmoId(a, b) {
  const x = parsePositiveInteger(a);
  const y = parsePositiveInteger(b);
  if (x == null || y == null) return false;
  return x === y;
}

/**
 * Avalia se a venda está no escopo do usuário.
 * Fail-closed quando há eixo de escopo na venda e o usuário não prova vínculo.
 *
 * @returns {{ ok: boolean, codigo?: string, motivo?: string }}
 */
function avaliarEscopoLeituraVenda(venda, escopoUsuario) {
  if (!venda || venda.id == null) {
    return { ok: false, codigo: 'VENDA_NAO_ENCONTRADA', motivo: 'venda_ausente' };
  }
  const escopo = escopoUsuario || {};

  const vendaEmpresa = parsePositiveInteger(venda.empresa_id);
  const vendaUnidade = parsePositiveInteger(
    venda.unidade_id != null ? venda.unidade_id : venda.filial_id
  );
  const vendaTerminal = parsePositiveInteger(venda.terminal_id);
  const vendaSessao = parsePositiveInteger(venda.caixa_sessao_id);
  const vendaOperador = parsePositiveInteger(venda.operador_id);

  // Multiempresa: se ambos possuem, devem coincidir.
  if (vendaEmpresa != null && escopo.empresa_id != null && !mesmoId(vendaEmpresa, escopo.empresa_id)) {
    return { ok: false, codigo: 'VENDA_ESCOPO_NEGADO', motivo: 'empresa_divergente' };
  }
  if (vendaEmpresa != null && escopo.empresa_id == null && !escopo.privilegiado) {
    return { ok: false, codigo: 'VENDA_ESCOPO_NEGADO', motivo: 'empresa_usuario_ausente' };
  }

  // Multiunidade / filial.
  if (vendaUnidade != null && escopo.unidade_id != null && !mesmoId(vendaUnidade, escopo.unidade_id)) {
    return { ok: false, codigo: 'VENDA_ESCOPO_NEGADO', motivo: 'unidade_divergente' };
  }
  if (vendaUnidade != null && escopo.unidade_id == null && !escopo.privilegiado) {
    return { ok: false, codigo: 'VENDA_ESCOPO_NEGADO', motivo: 'unidade_usuario_ausente' };
  }

  // Eixos operacionais PDV (padrão oficial sem coluna empresa na maioria dos DBs).
  if (vendaSessao != null && escopo.caixa_sessao_id != null) {
    if (!mesmoId(vendaSessao, escopo.caixa_sessao_id)) {
      return { ok: false, codigo: 'VENDA_ESCOPO_NEGADO', motivo: 'sessao_divergente' };
    }
    return { ok: true, motivo: 'sessao' };
  }

  if (vendaTerminal != null && escopo.terminal_id != null) {
    if (!mesmoId(vendaTerminal, escopo.terminal_id)) {
      return { ok: false, codigo: 'VENDA_ESCOPO_NEGADO', motivo: 'terminal_divergente' };
    }
    return { ok: true, motivo: 'terminal' };
  }

  if (vendaOperador != null && escopo.usuario_id != null) {
    if (mesmoId(vendaOperador, escopo.usuario_id) || escopo.privilegiado) {
      return { ok: true, motivo: escopo.privilegiado ? 'privilegiado' : 'operador' };
    }
    return { ok: false, codigo: 'VENDA_ESCOPO_NEGADO', motivo: 'operador_divergente' };
  }

  // Venda sem eixos de escopo gravados: só privilegiado (fail-closed TEF).
  if (vendaEmpresa == null && vendaUnidade == null
    && vendaSessao == null && vendaTerminal == null && vendaOperador == null) {
    if (escopo.privilegiado) {
      return { ok: true, motivo: 'privilegiado_sem_escopo_venda' };
    }
    return { ok: false, codigo: 'VENDA_ESCOPO_NEGADO', motivo: 'venda_sem_escopo' };
  }

  // Venda tem escopo, usuário não apresentou claim correspondente.
  if (escopo.privilegiado) {
    return { ok: true, motivo: 'privilegiado' };
  }
  return { ok: false, codigo: 'VENDA_ESCOPO_NEGADO', motivo: 'escopo_usuario_insuficiente' };
}

module.exports = {
  parsePositiveInteger,
  perfilPrivilegiado,
  resolverEscopoUsuarioAutenticado,
  avaliarEscopoLeituraVenda
};
