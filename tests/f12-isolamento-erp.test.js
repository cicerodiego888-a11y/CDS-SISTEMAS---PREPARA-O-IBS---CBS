/**
 * ERP and PDV share one server-authoritative global F12 state.
 *
 * node --test tests/f12-isolamento-erp.test.js
 */
'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const CORE_JS = fs.readFileSync(path.join(ROOT, 'frontend/shared/js/core.js'), 'utf8');
const HELPERS_JS = fs.readFileSync(path.join(ROOT, 'frontend/shared/js/modoFiscalHelpers.js'), 'utf8');
const PDV_JS = fs.readFileSync(path.join(ROOT, 'frontend/pdv/js/pdv.js'), 'utf8');
const ADMIN_JS = fs.readFileSync(path.join(ROOT, 'frontend/erp/js/f12-admin.js'), 'utf8');
const ROUTES_JS = fs.readFileSync(path.join(ROOT, 'backend/rotas/f12.js'), 'utf8');
const SERVICE_JS = fs.readFileSync(path.join(ROOT, 'backend/services/F12PolicyService.js'), 'utf8');
const MODEL = require('../backend/lib/f12ModeloControle');

describe('ERP and PDV share global state', () => {
  it('initialization and polling use one backend state even if terminal setup fails', () => {
    assert.match(CORE_JS, /await inicializarContextoTerminalAntesDoModoFiscal\(\);\s*await carregarModoFiscalInicial\(\)/);
    assert.match(CORE_JS, /async function carregarModoFiscalInicial[\s\S]*sincronizarEstadoF12Global/);
    assert.match(CORE_JS, /async function sincronizarModoFiscalServidor[\s\S]*sincronizarEstadoF12Global/);
    assert.doesNotMatch(CORE_JS, /obterCaixaAtualParaF12|pdvUsaF12PolicyComoFonteOficial/);
  });

  it('communication failures expose unknown state instead of local fallback', () => {
    assert.match(CORE_JS, /window\.__cdsF12EstadoEfetivo = null/);
    assert.match(CORE_JS, /estado global só é confirmado pelo servidor/);
    assert.doesNotMatch(CORE_JS, /localStorage\.(?:getItem|setItem)\(['"](?:pdv_modo_fiscal_ativo|modo_dashboard_fiscal)/);
    assert.doesNotMatch(HELPERS_JS, /pdv_modo_fiscal_ativo/);
    assert.doesNotMatch(PDV_JS, /pdv_modo_fiscal_ativo/);
  });

  it('the global setting controls authorization, never per-cash state', () => {
    assert.equal(MODEL.resolverEstadoEfetivoF12({
      controle: 'OPERADOR',
      globalAtivo: true,
      caixaAtivo: false
    }), true);
    assert.equal(MODEL.resolverEstadoEfetivoF12({
      controle: 'OPERADOR',
      globalAtivo: false,
      caixaAtivo: true
    }), false);
    assert.equal(MODEL.resolverPodeAlterarF12({
      controle: 'OPERADOR',
      user: { perfil: 'OPERADOR', caixa_id: 1 },
      caixaId: 2
    }), true);
    assert.equal(MODEL.resolverPodeAlterarF12({
      controle: 'ADMINISTRADOR',
      user: { perfil: 'OPERADOR' }
    }), false);
    assert.equal(MODEL.resolverPodeAlterarF12({
      controle: 'ADMINISTRADOR',
      user: { perfil: 'ADMIN' }
    }), true);
    assert.doesNotMatch(SERVICE_JS, /UPDATE caixas SET f12_ativo|SELECT f12_ativo FROM caixas/);
  });

  it('direct global changes are authorized by policy at the backend', () => {
    assert.match(ROUTES_JS, /router\.put\('\/estado-global', verificarToken,/);
    assert.match(ROUTES_JS, /autorizarDefinirEstadoGlobal\(req\.user, modelo\)/);
    assert.match(ROUTES_JS, /router\.put\('\/alternar', verificarToken/);
    assert.match(ROUTES_JS, /executarToggleF12\(null, req\.user/);
    assert.match(ADMIN_JS, /Operador do Caixa — altera o estado global/);
    assert.match(ADMIN_JS, /Somente Administrador/);
    assert.doesNotMatch(ADMIN_JS, /salvarEstadoCaixaF12|renderListaCaixasF12|INDIVIDUAL/);
  });
});
