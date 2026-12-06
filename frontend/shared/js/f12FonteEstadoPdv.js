/**
 * Compatibility helpers for the single server-authoritative global F12 state.
 */
(function (root) {
  const ORIGEM_F12 = 'f12-policy';

  function obterGlobals(contexto) {
    return contexto && contexto.globals ? contexto.globals : root;
  }

  function pdvUsaF12PolicyComoFonteOficial(contexto) {
    const ctx = contexto || {};
    const g = obterGlobals(ctx);
    const resolver = Object.prototype.hasOwnProperty.call(ctx, 'F12PolicyResolver')
      ? ctx.F12PolicyResolver
      : g.F12PolicyResolver;
    return !!resolver;
  }

  function normalizarEstado(valor) {
    if (valor === true || valor === '1' || valor === 1 || valor === 'true') return true;
    if (valor === false || valor === '0' || valor === 0 || valor === 'false') return false;
    return null;
  }

  function resolverEstadoEfetivoPdv(opcoes) {
    const opts = opcoes || {};
    const f12 = normalizarEstado(opts.estadoF12);
    const contexto = opts.contexto || opts;
    const usaBackend = pdvUsaF12PolicyComoFonteOficial(contexto);
    return {
      estadoEfetivo: usaBackend ? f12 : null,
      origem: usaBackend ? ORIGEM_F12 : null,
      legadoIgnorado: true,
      aplicadoLegado: false
    };
  }

  function aplicarTentativaSincronizacaoLegada(estadoAtualF12, estadoRemotoLegado, contexto) {
    return resolverEstadoEfetivoPdv({
      estadoF12: estadoAtualF12,
      estadoLegado: estadoRemotoLegado,
      contexto
    }).estadoEfetivo;
  }

  function podeMecanismoAntigoAlterarEstadoPdv() {
    return false;
  }

  const api = {
    ORIGEM_F12,
    pdvUsaF12PolicyComoFonteOficial,
    normalizarEstado,
    resolverEstadoEfetivoPdv,
    aplicarTentativaSincronizacaoLegada,
    podeMecanismoAntigoAlterarEstadoPdv
  };

  root.F12FonteEstadoPdv = api;
  root.pdvUsaF12PolicyComoFonteOficial = pdvUsaF12PolicyComoFonteOficial;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
