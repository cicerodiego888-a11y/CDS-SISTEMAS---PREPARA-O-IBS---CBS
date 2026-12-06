/**
 * Modelo oficial de controle do F12.
 *
 * Nível 1 — quem controla: OPERADOR | ADMINISTRADOR
 * O estado fiscal é sempre global. O controle define apenas quem pode alterá-lo.
 *
 * Matriz de permissões (tecla F12 = podeAlterar):
 *   SUPER_ADMIN → sempre true
 *   Controle OPERADOR → qualquer usuário autenticado autorizado
 *   Controle ADMINISTRADOR → ADMIN ou SUPER_ADMIN
 *
 * Mapeamento legado (compatibilidade):
 *   POR_CAIXA   → OPERADOR
 *   GLOBAL      → ADMINISTRADOR + TODOS
 *   MODO_ADMIN  → ADMINISTRADOR + TODOS
 */

const CONTROLES = ['OPERADOR', 'ADMINISTRADOR'];
const ESCOPOS_ADMIN = ['TODOS', 'INDIVIDUAL'];
const POLITICAS_LEGADAS = ['POR_CAIXA', 'GLOBAL', 'MODO_ADMIN'];

function normalizarTexto(valor) {
  return String(valor || '').trim().toUpperCase();
}

function mapearPoliticaLegadaParaModelo(politica) {
  const p = normalizarTexto(politica);
  if (p === 'GLOBAL') {
    return { controle: 'ADMINISTRADOR', escopo: 'TODOS' };
  }
  if (p === 'MODO_ADMIN') {
    return { controle: 'ADMINISTRADOR', escopo: 'TODOS' };
  }
  return { controle: 'OPERADOR', escopo: null };
}

function mapearModeloParaPoliticaLegada(controle, escopo) {
  const c = normalizarTexto(controle);
  if (c === 'ADMINISTRADOR') return 'GLOBAL';
  return 'POR_CAIXA';
}

function normalizarModeloControle(controle, escopo) {
  const c = normalizarTexto(controle);
  if (!CONTROLES.includes(c)) {
    return { ok: false, erro: `Controle inválido: ${controle}` };
  }
  if (c === 'OPERADOR') {
    return { ok: true, controle: 'OPERADOR', escopo: null };
  }
  const e = normalizarTexto(escopo);
  if (e && !ESCOPOS_ADMIN.includes(e)) {
    return { ok: false, erro: 'Escopo administrativo inválido. Use TODOS ou INDIVIDUAL.' };
  }
  return { ok: true, controle: 'ADMINISTRADOR', escopo: 'TODOS' };
}

function resolverEstadoEfetivoF12({ globalAtivo }) {
  return globalAtivo === true;
}

/**
 * SUPER_ADMIN possui permissão total sobre o controle F12.
 * Nunca confundir com ADMIN: ADMIN != SUPER_ADMIN.
 */
function temPermissaoTotalF12(usuario) {
  return normalizarTexto(usuario && usuario.perfil) === 'SUPER_ADMIN';
}

function isSuperAdminF12(usuario) {
  return temPermissaoTotalF12(usuario);
}

function isSuperAdmin(user) {
  return temPermissaoTotalF12(user);
}

function isPerfilAdmin(user) {
  return normalizarTexto(user && user.perfil) === 'ADMIN';
}

/**
 * ADMIN ou SUPER_ADMIN — somente para tela / endpoints administrativos.
 * Nunca usar esta função para liberar a tecla F12.
 */
function isAdmin(user) {
  return temPermissaoTotalF12(user) || isPerfilAdmin(user);
}

function podeAdministrarConfiguracaoF12(user) {
  return isAdmin(user);
}

/**
 * Matriz oficial: podeAlterar via tecla F12.
 *
 * SUPER_ADMIN → sempre true.
 * Controle OPERADOR → usuário autenticado pode alterar o estado global.
 * Controle ADMINISTRADOR → somente ADMIN ou SUPER_ADMIN.
 */
function resolverPodeAlterarF12({ controle, user, caixaId } = {}) {
  if (temPermissaoTotalF12(user)) return true;

  if (normalizarTexto(controle) === 'OPERADOR') {
    return !!user;
  }

  return isAdmin(user);
}

function podeAlterarViaTeclaF12(controle, user, caixaId) {
  return resolverPodeAlterarF12({ controle, user, caixaId });
}

function operadorPodeAlterarEsteCaixa(user, caixaId) {
  return !!user;
}

function resolverAcaoToggleF12(controle, escopo) {
  return 'GLOBAL';
}

function erroAutorizacaoF12(status, mensagem) {
  const erro = new Error(mensagem);
  erro.status = status;
  return erro;
}

/**
 * Autoriza o fluxo oficial da tecla F12. O estado sempre é global.
 */
function autorizarToggleF12(user, contexto) {
  if (!contexto || contexto.podeAlterar !== true) {
    return {
      ok: false,
      erro: erroAutorizacaoF12(
        403,
        'Você não pode alterar o estado global do modo Fiscal / Não Fiscal.'
      )
    };
  }
  return {
    ok: true,
    acao: resolverAcaoToggleF12(contexto.controle, contexto.escopo)
  };
}

/**
 * Compatibilidade para rotas antigas por caixa: a alteração continua global.
 */
function autorizarDefinirEstadoCaixa(user, modelo, caixaId) {
  return autorizarDefinirEstadoGlobal(user, modelo);
}

/**
 * Autoriza qualquer alteração ao estado único conforme a opção administrativa.
 */
function autorizarDefinirEstadoGlobal(user, modelo) {
  const controle = modelo && modelo.controle;
  if (resolverPodeAlterarF12({ controle, user })) return { ok: true };
  return {
    ok: false,
    erro: erroAutorizacaoF12(403, 'Você não tem permissão para alterar o estado global do F12.')
  };
}

function autorizarDefinirModeloControle(user) {
  if (podeAdministrarConfiguracaoF12(user)) return { ok: true };
  return {
    ok: false,
    erro: erroAutorizacaoF12(403, 'Apenas administrador pode alterar o controle do F12.')
  };
}

/**
 * Compatibilidade com podeOperadorAlterarF12(politica, user).
 * Aceita política legada ou controle novo.
 */
function podeOperadorAlterarF12Compat(politicaOuControle, user) {
  if (isSuperAdmin(user)) return true;

  const valor = normalizarTexto(politicaOuControle);
  const politica = valor === 'OPERADOR'
    ? 'POR_CAIXA'
    : (valor === 'ADMINISTRADOR' ? 'GLOBAL' : valor);

  if (politica === 'POR_CAIXA') {
    return !!user;
  }
  return isAdmin(user);
}

module.exports = {
  CONTROLES,
  ESCOPOS_ADMIN,
  POLITICAS_LEGADAS,
  mapearPoliticaLegadaParaModelo,
  mapearModeloParaPoliticaLegada,
  normalizarModeloControle,
  resolverEstadoEfetivoF12,
  temPermissaoTotalF12,
  isSuperAdminF12,
  isSuperAdmin,
  isPerfilAdmin,
  isAdmin,
  podeAdministrarConfiguracaoF12,
  resolverPodeAlterarF12,
  podeAlterarViaTeclaF12,
  operadorPodeAlterarEsteCaixa,
  resolverAcaoToggleF12,
  autorizarToggleF12,
  autorizarDefinirEstadoCaixa,
  autorizarDefinirEstadoGlobal,
  autorizarDefinirModeloControle,
  podeOperadorAlterarF12Compat
};
