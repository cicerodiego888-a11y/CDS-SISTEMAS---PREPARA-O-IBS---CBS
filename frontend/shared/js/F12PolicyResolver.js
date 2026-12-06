/**
 * F12 POLICY RESOLVER
 *
 * ERP and PDV resolve and update one server-authoritative global state.
 */
(function (root) {
  const resolver = {
    cache: {
      contexto: null,
      estadoGlobal: null,
      ultimaAtualizacao: 0
    },

    async obterCaixaAtual(contexto) {
      const api = root.ObterCaixaAtual;
      if (api && typeof api.obterCaixaAtual === 'function') {
        return api.obterCaixaAtual(contexto);
      }
      return {
        ok: false,
        caixaId: null,
        erro: 'Não foi possível identificar o caixa atual.'
      };
    },

    async obterEstadoGlobal() {
      this.cache.estadoGlobal = null;
      this.cache.ultimaAtualizacao = 0;
      try {
        const response = await fetch(`${API_URL}/f12/estado-global`, {
          headers: {
            Authorization: `Bearer ${localStorage.getItem('token') || ''}`
          }
        });
        if (!response.ok) return null;

        const data = await response.json();
        if (!data || typeof data.ativo !== 'boolean') return null;
        this.cache.estadoGlobal = data.ativo;
        this.cache.ultimaAtualizacao = Date.now();
        return data.ativo;
      } catch (error) {
        console.error('[F12] Não foi possível consultar o estado global:', error);
        return null;
      }
    },

    async obterContexto(caixaId) {
      const info = await this.obterInfo();
      if (!info) return null;
      return {
        ...info,
        ativo: info.estadoGlobal,
        caixaId: Number(caixaId) || null
      };
    },

    async resolveF12Estado() {
      return this.obterEstadoGlobal();
    },

    async obterPolitica() {
      const info = await this.obterInfo();
      return info ? (info.politicaLegada || info.politica || null) : null;
    },

    async alternarF12() {
      try {
        const response = await fetch(`${API_URL}/f12/alternar`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${localStorage.getItem('token') || ''}`
          },
          body: JSON.stringify({})
        });

        const data = await response.json();
        if (!response.ok) {
          return { success: false, error: data.error || 'Alteração não permitida' };
        }
        if (!data || typeof data.novoEstado !== 'boolean') {
          return { success: false, error: 'O servidor não confirmou o novo estado global.' };
        }

        this.cache.estadoGlobal = data.novoEstado;
        this.cache.ultimaAtualizacao = Date.now();
        return { success: true, novoEstado: data.novoEstado };
      } catch (error) {
        console.error('[F12] Falha ao alterar o estado global:', error);
        return { success: false, error: error.message || 'Falha de comunicação com o servidor.' };
      }
    },

    async definirEstadoGlobal(ativo) {
      if (typeof ativo !== 'boolean') {
        return { success: false, error: 'ativo deve ser boolean' };
      }

      try {
        const response = await fetch(`${API_URL}/f12/estado-global`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${localStorage.getItem('token') || ''}`
          },
          body: JSON.stringify({ ativo })
        });
        const data = await response.json();
        if (!response.ok) {
          return { success: false, error: data.error || 'Operação não permitida' };
        }
        if (!data || data.ativo !== ativo) {
          return { success: false, error: 'O servidor não confirmou o estado solicitado.' };
        }

        this.cache.estadoGlobal = data.ativo;
        this.cache.ultimaAtualizacao = Date.now();
        return { success: true, ativo: data.ativo };
      } catch (error) {
        console.error('[F12] Falha ao definir o estado global:', error);
        return { success: false, error: error.message || 'Falha de comunicação com o servidor.' };
      }
    },

    async definirEstadoCaixa(caixaId, ativo) {
      return this.definirEstadoGlobal(ativo);
    },

    async listarCaixas() {
      try {
        const response = await fetch(`${API_URL}/f12/caixas`, {
          headers: {
            Authorization: `Bearer ${localStorage.getItem('token') || ''}`
          }
        });
        if (!response.ok) return [];
        const data = await response.json();
        return Array.isArray(data.data) ? data.data : [];
      } catch (error) {
        console.error('[F12] Falha ao listar caixas:', error);
        return [];
      }
    },

    async obterInfo() {
      this.cache.contexto = null;
      this.cache.estadoGlobal = null;
      this.cache.ultimaAtualizacao = 0;
      try {
        const response = await fetch(`${API_URL}/f12/info`, {
          headers: {
            Authorization: `Bearer ${localStorage.getItem('token') || ''}`
          }
        });
        if (!response.ok) return null;
        const data = await response.json();
        if (!data || typeof data.estadoGlobal !== 'boolean') return null;
        this.cache.contexto = data;
        this.cache.estadoGlobal = data.estadoGlobal;
        this.cache.ultimaAtualizacao = Date.now();
        return data;
      } catch (error) {
        console.error('[F12] Falha ao consultar as configurações:', error);
        return null;
      }
    },

    async definirModelo(controle, escopo) {
      try {
        const response = await fetch(`${API_URL}/f12/controle`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${localStorage.getItem('token') || ''}`
          },
          body: JSON.stringify({ controle, escopo })
        });
        const data = await response.json();
        if (!response.ok) {
          return { success: false, error: data.error || 'Operação não permitida' };
        }
        this.limparCache();
        return { success: true, ...data };
      } catch (error) {
        return { success: false, error: error.message || 'Falha de comunicação com o servidor.' };
      }
    },

    limparCache() {
      this.cache.contexto = null;
      this.cache.estadoGlobal = null;
      this.cache.ultimaAtualizacao = 0;
    }
  };

  root.F12PolicyResolver = resolver;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = resolver;
  }
})(typeof window !== 'undefined' ? window : globalThis);
