/**
 * F12 POLICY SERVICE
 *
 * O F12 utiliza um único estado global; a política define somente quem pode alterá-lo.
 *
 * Compatibilidade:
 *   POR_CAIXA   ↔ OPERADOR
 *   GLOBAL      ↔ ADMINISTRADOR + TODOS
 *   MODO_ADMIN  ↔ ADMINISTRADOR + TODOS
 */

const db = require('../database');
const {
  mapearPoliticaLegadaParaModelo,
  mapearModeloParaPoliticaLegada,
  normalizarModeloControle,
  resolverEstadoEfetivoF12,
  resolverPodeAlterarF12,
  podeOperadorAlterarF12Compat,
  autorizarToggleF12,
  temPermissaoTotalF12
} = require('../lib/f12ModeloControle');

function upsertConfig(chave, valor, tipo, descricao, callback) {
  db.run(
    `INSERT INTO configuracoes (chave, valor, tipo, descricao, updated_at)
     VALUES (?, ?, ?, ?, datetime('now', 'localtime'))
     ON CONFLICT(chave) DO UPDATE SET
       valor = ?,
       updated_at = datetime('now', 'localtime')`,
    [chave, valor, tipo, descricao, valor],
    callback
  );
}

class F12PolicyService {
  static obterModeloControle(callback) {
    db.all(
      `SELECT chave, valor FROM configuracoes
       WHERE chave IN ('f12_controle', 'f12_escopo_admin', 'f12_politica', 'f12_global_ativo')`,
      [],
      (err, rows) => {
        if (err) return callback(err);

        const configs = {};
        (rows || []).forEach((row) => {
          if (row && row.chave) configs[row.chave] = row.valor;
        });

        let controle = String(configs.f12_controle || '').toUpperCase();
        let escopo = String(configs.f12_escopo_admin || '').toUpperCase();

        if (controle !== 'OPERADOR' && controle !== 'ADMINISTRADOR') {
          const mapped = mapearPoliticaLegadaParaModelo(configs.f12_politica);
          controle = mapped.controle;
          escopo = mapped.escopo;
        } else if (controle === 'OPERADOR') {
          escopo = null;
        } else if (controle === 'ADMINISTRADOR') {
          escopo = 'TODOS';
        }

        const estadoGlobal = String(configs.f12_global_ativo ?? '').trim().toLowerCase();
        if (!['1', 'true', '0', 'false'].includes(estadoGlobal)) {
          return callback(new Error('Configuração global do F12 ausente ou inválida'));
        }
        const globalAtivo = estadoGlobal === '1' || estadoGlobal === 'true';
        callback(null, { controle, escopo, globalAtivo });
      }
    );
  }

  static definirModeloControle(controle, escopo, callback) {
    const normalizado = normalizarModeloControle(controle, escopo);
    if (!normalizado.ok) {
      return callback(new Error(normalizado.erro));
    }

    const politicaLegada = mapearModeloParaPoliticaLegada(normalizado.controle, normalizado.escopo);
    const escopoValor = normalizado.escopo || '';

    upsertConfig(
      'f12_controle',
      normalizado.controle,
      'string',
      'Controle F12: OPERADOR | ADMINISTRADOR',
      (cErr) => {
        if (cErr) return callback(cErr);
        upsertConfig(
          'f12_escopo_admin',
          escopoValor,
          'string',
          'Escopo admin F12: TODOS | INDIVIDUAL',
          (eErr) => {
            if (eErr) return callback(eErr);
            upsertConfig(
              'f12_politica',
              politicaLegada,
              'string',
              'Política F12 (compatibilidade legada)',
              (pErr) => callback(pErr || null)
            );
          }
        );
      }
    );
  }

  /**
   * Contexto comum ao ERP e ao PDV. caixaId é apenas informativo/compatível.
   * @param {number|null} caixaId
   * @param {object} user
   * @param {Function} callback
   */
  static resolverContextoF12(caixaId, user, callback) {
    this.obterModeloControle((modeloErr, modelo) => {
      if (modeloErr) return callback(modeloErr);

      this.obterEstadoGlobal((estadoErr, globalAtivo) => {
        if (estadoErr) return callback(estadoErr);
        const { controle, escopo } = modelo;
        const id = Number(caixaId) || null;
        callback(null, {
          caixaId: id,
          controle,
          escopo,
          podeAlterar: resolverPodeAlterarF12({ controle, user }),
          politicaLegada: mapearModeloParaPoliticaLegada(controle, escopo),
          ativo: resolverEstadoEfetivoF12({ globalAtivo })
        });
      });
    });
  }

  static resolveF12Estado(caixaId, callback) {
    this.resolverContextoF12(caixaId, null, (err, contexto) => {
      if (err) return callback(err);
      callback(null, !!(contexto && contexto.ativo));
    });
  }

  static obterPolitica(callback) {
    this.obterModeloControle((err, modelo) => {
      if (err) return callback(err);
      callback(null, mapearModeloParaPoliticaLegada(modelo.controle, modelo.escopo));
    });
  }

  static definirPolitica(politica, callback) {
    const valor = String(politica || '').toUpperCase().trim();
    if (!['POR_CAIXA', 'GLOBAL', 'MODO_ADMIN'].includes(valor)) {
      return callback(new Error(`Política inválida: ${valor}`));
    }
    const modelo = mapearPoliticaLegadaParaModelo(valor);
    this.definirModeloControle(modelo.controle, modelo.escopo, callback);
  }

  static obterEstadoGlobal(callback) {
    db.get(
      `SELECT valor FROM configuracoes WHERE chave = 'f12_global_ativo'`,
      [],
      (err, row) => {
        if (err) return callback(err);
        if (!row) return callback(new Error('Configuração global do F12 não encontrada'));
        const valor = String(row.valor).trim().toLowerCase();
        if (['1', 'true'].includes(valor)) return callback(null, true);
        if (['0', 'false'].includes(valor)) return callback(null, false);
        return callback(new Error('Configuração global do F12 inválida'));
      }
    );
  }

  static definirEstadoGlobal(ativo, callback) {
    if (typeof ativo !== 'boolean') {
      return callback(new Error('Estado global do F12 deve ser boolean'));
    }
    const valor = ativo ? '1' : '0';
    db.run(
      `INSERT INTO configuracoes (chave, valor, tipo, descricao, updated_at)
       VALUES ('f12_global_ativo', ?, 'boolean', 'Estado global do F12', datetime('now', 'localtime'))
       ON CONFLICT(chave) DO UPDATE SET
         valor = ?,
         updated_at = datetime('now', 'localtime')`,
      [valor, valor],
      callback
    );
  }

  static alternarEstadoGlobal(callback) {
    db.run(
      `INSERT INTO configuracoes (chave, valor, tipo, descricao, updated_at)
       VALUES ('f12_global_ativo', '1', 'boolean', 'Estado global do F12', datetime('now', 'localtime'))
       ON CONFLICT(chave) DO UPDATE SET
         valor = CASE
           WHEN lower(trim(valor)) IN ('1', 'true') THEN '0'
           WHEN lower(trim(valor)) IN ('0', 'false') THEN '1'
           ELSE valor
         END,
         updated_at = datetime('now', 'localtime')`,
      [],
      (err) => {
        if (err) return callback(err);
        this.obterEstadoGlobal(callback);
      }
    );
  }

  static obterEstadoCaixa(caixaId, callback) {
    this.obterEstadoGlobal(callback);
  }

  static definirEstadoCaixa(caixaId, ativo, callback) {
    this.definirEstadoGlobal(ativo, callback);
  }

  static alternarEstadoCaixa(caixaId, callback) {
    this.alternarEstadoGlobal((err, novoEstado) => callback(err, novoEstado));
  }

  static listarCaixasComEstado(callback) {
    db.all(
      `SELECT id, nome, descricao, ativo FROM caixas ORDER BY id ASC`,
      [],
      (err, caixas) => {
        if (err) return callback(err);
        this.obterEstadoGlobal((estadoErr, ativo) => {
          if (estadoErr) return callback(estadoErr);
          callback(null, (caixas || []).map((caixa) => ({ ...caixa, f12_ativo: ativo })));
        });
      }
    );
  }

  static podeOperadorAlterarF12(politica, user) {
    return podeOperadorAlterarF12Compat(politica, user);
  }

  static podeAlterarViaTeclaF12(controle, user, caixaId) {
    return resolverPodeAlterarF12({ controle, user, caixaId });
  }

  static temPermissaoTotalF12(user) {
    return temPermissaoTotalF12(user);
  }

  /**
   * Fluxo oficial da tecla F12: alterna atomicamente o estado global.
   */
  static executarToggleF12(caixaId, user, callback) {
    this.resolverContextoF12(caixaId, user, (ctxErr, contexto) => {
      if (ctxErr) return callback(ctxErr);

      const auth = autorizarToggleF12(user, contexto);
      if (!auth.ok) return callback(auth.erro);

      this.alternarEstadoGlobal((altErr, novoEstado) => {
        if (altErr) return callback(altErr);
        callback(null, { novoEstado, origem: 'GLOBAL', caixaId: contexto.caixaId });
      });
    });
  }
}

module.exports = F12PolicyService;
