/**
 * Pure F12 policy tests. Database and HTTP behavior are covered by
 * f12-api.test.js using an in-memory database and an isolated router.
 *
 * node --test tests/f12-policy.test.js
 */
'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const modelo = require('../backend/lib/f12ModeloControle');
const faturamentoSource = fs.readFileSync(
  path.join(__dirname, '../backend/services/faturamento/FaturamentoService.js'),
  'utf8'
);

describe('F12 global policy', () => {
  it('resolves the same global value regardless of legacy per-box value', () => {
    for (const controle of ['OPERADOR', 'ADMINISTRADOR']) {
      assert.equal(modelo.resolverEstadoEfetivoF12({
        controle,
        globalAtivo: true,
        caixaAtivo: false
      }), true);
      assert.equal(modelo.resolverEstadoEfetivoF12({
        controle,
        globalAtivo: false,
        caixaAtivo: true
      }), false);
    }
  });

  it('operator control allows authorized users and admin-only control restricts to admins', () => {
    const operator = { perfil: 'OPERADOR', caixa_id: 1 };
    const admin = { perfil: 'ADMIN' };
    assert.equal(modelo.resolverPodeAlterarF12({ controle: 'OPERADOR', user: operator, caixaId: 2 }), true);
    assert.equal(modelo.resolverPodeAlterarF12({ controle: 'ADMINISTRADOR', user: operator }), false);
    assert.equal(modelo.resolverPodeAlterarF12({ controle: 'ADMINISTRADOR', user: admin }), true);
  });

  it('legacy INDIVIDUAL scope is normalized to the single global scope', () => {
    assert.equal(modelo.normalizarModeloControle('ADMINISTRADOR', 'INDIVIDUAL').escopo, 'TODOS');
    assert.deepEqual(modelo.mapearPoliticaLegadaParaModelo('MODO_ADMIN'), {
      controle: 'ADMINISTRADOR',
      escopo: 'TODOS'
    });
  });

  it('backend Faturamento reads the global key and does not fall back to the legacy key', () => {
    assert.match(faturamentoSource, /SELECT valor FROM configuracoes WHERE chave = \?/);
    assert.match(faturamentoSource, /\['f12_global_ativo'\]/);
    assert.match(faturamentoSource, /Configuração global do F12 não encontrada/);
    assert.doesNotMatch(faturamentoSource, /modo_dashboard_fiscal/);
  });
});
