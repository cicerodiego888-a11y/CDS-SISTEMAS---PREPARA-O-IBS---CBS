/**
 * ERP and PDV route F12 changes through the same global backend endpoint.
 *
 * node --test tests/f12-roteamento-modulo.test.js
 */
'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const CORE_JS = fs.readFileSync(path.join(ROOT, 'frontend/shared/js/core.js'), 'utf8');
const DASHBOARD_JS = fs.readFileSync(path.join(ROOT, 'frontend/erp/js/dashboard.js'), 'utf8');
const RESOLVER_JS = fs.readFileSync(path.join(ROOT, 'frontend/shared/js/F12PolicyResolver.js'), 'utf8');
const ADMIN_JS = fs.readFileSync(path.join(ROOT, 'frontend/erp/js/f12-admin.js'), 'utf8');

describe('Toggle F12 único', () => {
  it('ERP e PDV delegam ao mesmo toggle confirmado pelo servidor', () => {
    assert.match(CORE_JS, /function alternarModoFiscalGlobal\(\)[\s\S]*alternarModoFiscalComPolitica\(\)/);
    assert.match(CORE_JS, /F12PolicyResolver\.alternarF12\(\)/);
    assert.doesNotMatch(CORE_JS, /alternarModoFiscalLegadoSessao\(\);/);
    assert.doesNotMatch(CORE_JS, /localStorage\.(?:getItem|setItem)\(['"](?:pdv_modo_fiscal_ativo|modo_dashboard_fiscal)/);
  });

  it('troca de caixa não determina o estado consultado', async () => {
    const calls = [];
    const sandbox = {
      API_URL: 'http://localhost/api',
      localStorage: { getItem: () => 'token' },
      fetch: async (url) => {
        calls.push(String(url));
        return { ok: true, json: async () => ({ ativo: true }) };
      },
      console,
      Date
    };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    vm.runInNewContext(RESOLVER_JS, sandbox);

    assert.equal(await sandbox.F12PolicyResolver.resolveF12Estado(1), true);
    assert.equal(await sandbox.F12PolicyResolver.resolveF12Estado(2), true);
    assert.deepEqual(calls, [
      'http://localhost/api/f12/estado-global',
      'http://localhost/api/f12/estado-global'
    ]);
  });

  it('dashboard atualiza o F12 pelo fluxo global e não grava modos locais', () => {
    assert.match(DASHBOARD_JS, /alternarModoFiscalGlobal\(\)/);
    assert.match(DASHBOARD_JS, /sincronizarEstadoF12Global/);
    assert.doesNotMatch(DASHBOARD_JS, /modo_dashboard_fiscal|pdv_modo_fiscal_ativo/);
  });

  it('admin apresenta uma única configuração global, sem estados por caixa', () => {
    assert.match(ADMIN_JS, /estado global do F12/);
    assert.match(ADMIN_JS, /Estado global atual — ERP e PDV/);
    assert.doesNotMatch(ADMIN_JS, /renderListaCaixasF12|salvarEstadoCaixaF12|INDIVIDUAL/);
  });
});
