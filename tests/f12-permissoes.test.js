/**
 * Authorization modes for the single global F12 state.
 *
 * SUPER_ADMIN possui permissão total.
 * OPERADOR mode lets authenticated operators change the global state.
 * ADMINISTRADOR mode restricts changes to ADMIN and SUPER_ADMIN.
 *
 * node --test tests/f12-permissoes.test.js
 */
'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const m = require('../backend/lib/f12ModeloControle');

const CORE_JS = fs.readFileSync(path.join(ROOT, 'frontend/shared/js/core.js'), 'utf8');
const RESOLVER_JS = fs.readFileSync(path.join(ROOT, 'frontend/shared/js/F12PolicyResolver.js'), 'utf8');
const ROTAS_JS = fs.readFileSync(path.join(ROOT, 'backend/rotas/f12.js'), 'utf8');
const SERVICE_JS = fs.readFileSync(path.join(ROOT, 'backend/services/F12PolicyService.js'), 'utf8');

const OPERADOR = { perfil: 'OPERADOR', caixa_id: 1 };
const ADMIN = { perfil: 'ADMIN', caixa_id: 1 };
const SUPER = { perfil: 'SUPER_ADMIN', caixa_id: 99 };

function pode(controle, user, caixaId) {
  return m.resolverPodeAlterarF12({ controle, user, caixaId });
}

describe('Centralização SUPER_ADMIN', () => {
  it('temPermissaoTotalF12 / isSuperAdminF12 só aceitam SUPER_ADMIN', () => {
    assert.equal(m.temPermissaoTotalF12(SUPER), true);
    assert.equal(m.isSuperAdminF12(SUPER), true);
    assert.equal(m.temPermissaoTotalF12(ADMIN), false);
    assert.equal(m.temPermissaoTotalF12(OPERADOR), false);
    assert.equal(m.isPerfilAdmin(ADMIN), true);
    assert.equal(m.isPerfilAdmin(SUPER), false);
    assert.equal(m.isAdmin(ADMIN), true);
    assert.equal(m.isAdmin(SUPER), true);
    assert.equal(m.isAdmin(OPERADOR), false);
  });

  it('ADMIN e SUPER_ADMIN podem alterar no modo ADMINISTRADOR', () => {
    assert.equal(m.isAdmin(ADMIN), true);
    assert.equal(pode('OPERADOR', ADMIN, 1), true);
    assert.equal(pode('ADMINISTRADOR', ADMIN, 1), true);
  });
});

describe('CENÁRIO A — CONTROLE = OPERADOR', () => {
  const controle = 'OPERADOR';

  it('OPERADOR pode alterar o estado global independentemente do caixa', () => {
    assert.equal(pode(controle, OPERADOR, 1), true);
    assert.equal(pode(controle, OPERADOR, 2), true);
    assert.equal(m.operadorPodeAlterarEsteCaixa(OPERADOR, 2), true);
    const auth = m.autorizarDefinirEstadoCaixa(OPERADOR, { controle, escopo: null }, 2);
    assert.equal(auth.ok, true);
  });

  it('ADMIN no PDV: podeAlterar via F12 = true (Operador do Caixa)', () => {
    assert.equal(pode(controle, ADMIN, 1), true);
    const toggle = m.autorizarToggleF12(ADMIN, { podeAlterar: true, controle, escopo: null });
    assert.equal(toggle.ok, true);
  });

  it('ADMIN pode alterar o estado global quando controle = OPERADOR', () => {
    const auth = m.autorizarDefinirEstadoCaixa(ADMIN, { controle, escopo: null });
    assert.equal(auth.ok, true);
  });

  it('ADMIN continua podendo administrar o modelo', () => {
    assert.equal(m.autorizarDefinirModeloControle(ADMIN).ok, true);
    assert.equal(m.podeAdministrarConfiguracaoF12(ADMIN), true);
  });

  it('SUPER_ADMIN: podeAlterar = true em qualquer caixa', () => {
    assert.equal(pode(controle, SUPER, 1), true);
    assert.equal(pode(controle, SUPER, 2), true);
    assert.equal(m.autorizarToggleF12(SUPER, {
      podeAlterar: true,
      controle,
      escopo: null
    }).ok, true);
    assert.equal(m.autorizarDefinirEstadoCaixa(SUPER, { controle, escopo: null }, 9).ok, true);
  });
});

describe('CENÁRIO B — ADMINISTRADOR (escopo sempre global)', () => {
  const modelo = { controle: 'ADMINISTRADOR', escopo: 'TODOS' };

  it('OPERADOR: podeAlterar = false', () => {
    assert.equal(pode('ADMINISTRADOR', OPERADOR, 1), false);
    assert.equal(m.autorizarDefinirEstadoCaixa(OPERADOR, modelo, 1).ok, false);
    assert.equal(m.autorizarDefinirEstadoGlobal(OPERADOR, modelo).ok, false);
  });

  it('ADMIN: pode alterar estado global; operador não pode', () => {
    assert.equal(pode('ADMINISTRADOR', ADMIN, 1), true);
    const toggle = m.autorizarToggleF12(ADMIN, {
      podeAlterar: true,
      controle: 'ADMINISTRADOR',
      escopo: 'TODOS'
    });
    assert.equal(toggle.ok, true);
    assert.equal(m.autorizarDefinirEstadoGlobal(ADMIN, modelo).ok, true);
    assert.equal(m.autorizarDefinirModeloControle(ADMIN).ok, true);
    assert.equal(m.autorizarDefinirEstadoCaixa(ADMIN, modelo, 1).ok, true);
  });

  it('SUPER_ADMIN: podeAlterar = true e alteração global permitida', () => {
    assert.equal(pode('ADMINISTRADOR', SUPER, 1), true);
    const toggle = m.autorizarToggleF12(SUPER, {
      podeAlterar: true,
      controle: 'ADMINISTRADOR',
      escopo: 'TODOS'
    });
    assert.equal(toggle.ok, true);
    assert.equal(toggle.acao, 'GLOBAL');
    assert.equal(m.autorizarDefinirEstadoGlobal(SUPER, modelo).ok, true);
    assert.equal(m.autorizarDefinirEstadoCaixa(SUPER, modelo, 3).ok, true);
    assert.equal(m.autorizarDefinirModeloControle(SUPER).ok, true);
  });
});

describe('CENÁRIO C — legado INDIVIDUAL normalizado para global', () => {
  const modelo = { controle: 'ADMINISTRADOR', escopo: 'INDIVIDUAL' };

  it('OPERADOR não pode alterar no modo ADMINISTRADOR', () => {
    assert.equal(pode('ADMINISTRADOR', OPERADOR, 1), false);
    assert.equal(m.autorizarDefinirEstadoCaixa(OPERADOR, modelo, 1).ok, false);
  });

  it('ADMIN pode alterar globalmente e configuração ignora estado individual legado', () => {
    assert.equal(pode('ADMINISTRADOR', ADMIN, 1), true);
    assert.equal(m.autorizarDefinirEstadoCaixa(ADMIN, modelo, 8).ok, true);
    assert.equal(m.normalizarModeloControle('ADMINISTRADOR', 'INDIVIDUAL').escopo, 'TODOS');
    assert.equal(m.autorizarDefinirModeloControle(ADMIN).ok, true);
  });

  it('SUPER_ADMIN: podeAlterar = true e configura qualquer caixa', () => {
    assert.equal(pode('ADMINISTRADOR', SUPER, 1), true);
    assert.equal(pode('ADMINISTRADOR', SUPER, 99), true);
    const toggle = m.autorizarToggleF12(SUPER, {
      podeAlterar: true,
      controle: 'ADMINISTRADOR',
      escopo: 'INDIVIDUAL'
    });
    assert.equal(toggle.ok, true);
    assert.equal(toggle.acao, 'GLOBAL');
    assert.equal(m.autorizarDefinirEstadoCaixa(SUPER, modelo, 4).ok, true);
    assert.equal(m.autorizarDefinirModeloControle(SUPER).ok, true);
    assert.equal(m.autorizarDefinirEstadoGlobal(SUPER, modelo).ok, true);
  });
});

describe('Testes de segurança', () => {
  it('vínculo de caixa não restringe a alteração global autorizada', () => {
    assert.equal(pode('OPERADOR', OPERADOR, 1), true);
    assert.equal(pode('OPERADOR', { perfil: 'OPERADOR', caixa_id: 1 }, 999), true);
    assert.equal(pode('OPERADOR', { perfil: 'OPERADOR' }, 1), true);
    assert.equal(pode('OPERADOR', { perfil: 'USUARIO' }, 1), true);
  });

  it('perfil ADMIN só altera no modo ADMINISTRADOR ou OPERADOR conforme a política', () => {
    assert.equal(pode('OPERADOR', { perfil: 'ADMIN' }, 1), true);
    assert.equal(pode('OPERADOR', { perfil: 'admin' }, 1), true);
    assert.equal(pode('ADMINISTRADOR', { perfil: 'ADMIN' }, 1), true);
    assert.equal(pode('ADMINISTRADOR', { perfil: 'admin' }, 1), true);
  });

  it('SUPER_ADMIN recebe podeAlterar = true em todos os modos', () => {
    assert.equal(pode('OPERADOR', SUPER, 1), true);
    assert.equal(pode('ADMINISTRADOR', SUPER, 1), true);
    assert.equal(pode('ADMINISTRADOR', SUPER, null), true);
  });

  it('toggle oficial exige podeAlterar do backend — sem atalho isAdmin', () => {
    const adminCtx = { podeAlterar: false, controle: 'OPERADOR', escopo: null };
    assert.equal(m.autorizarToggleF12(ADMIN, adminCtx).ok, false);
    const superCtx = { podeAlterar: true, controle: 'ADMINISTRADOR', escopo: 'TODOS' };
    assert.equal(m.autorizarToggleF12(SUPER, superCtx).ok, true);
  });

  it('backend bloqueia tentativas não autorizadas de estado/global/controle', () => {
    assert.equal(m.autorizarDefinirModeloControle(OPERADOR).ok, false);
    assert.equal(m.autorizarDefinirEstadoGlobal(OPERADOR, {
      controle: 'ADMINISTRADOR',
      escopo: 'TODOS'
    }).ok, false);
    assert.equal(m.autorizarDefinirEstadoCaixa(OPERADOR, {
      controle: 'ADMINISTRADOR',
      escopo: 'INDIVIDUAL'
    }, 1).ok, false);
  });
});

describe('Frontend apenas respeita o backend', () => {
  it('core.js não concede permissão localmente', () => {
    assert.match(CORE_JS, /F12PolicyResolver\.alternarF12\(\)/);
    assert.doesNotMatch(CORE_JS, /perfil\s*===\s*['"]SUPER_ADMIN['"]/);
    assert.doesNotMatch(CORE_JS, /if\s*\(.*isAdmin/);
  });

  it('resolver não libera podeAlterar quando a API falha', () => {
    assert.match(RESOLVER_JS, /return null/);
    assert.doesNotMatch(RESOLVER_JS, /perfil\s*===\s*['"]SUPER_ADMIN['"]/);
  });

  it('rotas F12 usam a autorização central e o toggle oficial', () => {
    assert.match(ROTAS_JS, /executarToggleF12/);
    assert.match(ROTAS_JS, /autorizarDefinirEstadoCaixa/);
    assert.match(ROTAS_JS, /autorizarDefinirEstadoGlobal/);
    assert.match(ROTAS_JS, /resolverPodeAlterarF12/);
    assert.match(ROTAS_JS, /router\.put\('\/alternar', verificarToken/);
    assert.doesNotMatch(ROTAS_JS, /!contexto\.podeAlterar\s*&&\s*!isAdmin/);
    assert.match(SERVICE_JS, /temPermissaoTotalF12/);
    assert.match(SERVICE_JS, /resolverPodeAlterarF12/);
  });
});
