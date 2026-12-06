/**
 * ERP and PDV share the server-authoritative global F12 state.
 *
 * node --test tests/f12-fonte-estado-pdv.test.js
 */
'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const CORE_JS = fs.readFileSync(path.join(ROOT, 'frontend/shared/js/core.js'), 'utf8');
const RESOLVER_JS = fs.readFileSync(path.join(ROOT, 'frontend/shared/js/F12PolicyResolver.js'), 'utf8');
const PDV_HTML = fs.readFileSync(path.join(ROOT, 'frontend/pdv/index.html'), 'utf8');
const ERP_HTML = fs.readFileSync(path.join(ROOT, 'frontend/erp/index.html'), 'utf8');
const Fonte = require('../frontend/shared/js/f12FonteEstadoPdv');

describe('Fonte global do F12', () => {
  for (const modulo of ['pdv', 'erp']) {
    it(`${modulo.toUpperCase()} usa o estado confirmado do backend`, () => {
      const resultado = Fonte.resolverEstadoEfetivoPdv({
        estadoF12: true,
        estadoLegado: false,
        contexto: {
          CDS_MODULE: modulo,
          F12PolicyResolver: {}
        }
      });
      assert.equal(resultado.estadoEfetivo, true);
      assert.equal(resultado.origem, 'f12-policy');
      assert.equal(resultado.legadoIgnorado, true);
      assert.equal(resultado.aplicadoLegado, false);
    });
  }

  it('estado desconhecido não é substituído pelo valor legado', () => {
    const resultado = Fonte.resolverEstadoEfetivoPdv({
      estadoF12: null,
      estadoLegado: true,
      contexto: { CDS_MODULE: 'erp', F12PolicyResolver: {} }
    });
    assert.equal(resultado.estadoEfetivo, null);
    assert.equal(Fonte.podeMecanismoAntigoAlterarEstadoPdv({}), false);
  });
});

describe('Integração estática ERP/PDV', () => {
  it('core inicializa, consulta e alterna o mesmo estado global nos dois módulos', () => {
    assert.match(CORE_JS, /async function carregarModoFiscalInicial/);
    assert.match(CORE_JS, /F12PolicyResolver\.obterEstadoGlobal\(\)/);
    assert.match(CORE_JS, /F12PolicyResolver\.alternarF12\(\)/);
    assert.match(CORE_JS, /async function sincronizarModoFiscalServidor[\s\S]*sincronizarEstadoF12Global/);
    assert.doesNotMatch(CORE_JS, /pdvUsaF12PolicyComoFonteOficial|obterCaixaAtualParaF12/);
    assert.doesNotMatch(CORE_JS, /localStorage\.(?:getItem|setItem)\(['"](?:pdv_modo_fiscal_ativo|modo_dashboard_fiscal)/);
  });

  it('resolver não usa estado local em falha de comunicação', async () => {
    const storageReads = [];
    const sandbox = {
      console,
      Date,
      API_URL: 'http://localhost/api',
      localStorage: {
        getItem: (key) => {
          storageReads.push(key);
          return key === 'token' ? 'token' : '1';
        }
      },
      fetch: async () => { throw new Error('offline'); }
    };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    vm.runInNewContext(RESOLVER_JS, sandbox);

    const state = await sandbox.F12PolicyResolver.resolveF12Estado();
    assert.equal(state, null);
    assert.equal(sandbox.F12PolicyResolver.cache.estadoGlobal, null);
    assert.deepEqual(storageReads, ['token']);
  });

  it('ambos os módulos carregam o mesmo resolver antes do core', () => {
    assert.match(PDV_HTML, /F12PolicyResolver\.js[\s\S]*core\.js/);
    assert.match(ERP_HTML, /F12PolicyResolver\.js[\s\S]*core\.js/);
  });
});
