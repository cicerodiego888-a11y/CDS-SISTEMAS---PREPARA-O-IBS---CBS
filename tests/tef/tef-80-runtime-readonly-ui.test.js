'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const estornoUiSource = fs.readFileSync(
  path.join(__dirname, '../../frontend/pdv/js/pdvTefEstornoUi.js'),
  'utf8'
);
const estornoUi = require('../../frontend/pdv/js/pdvTefEstornoUi');

const helperPath = path.join(__dirname, '../../frontend/pdv/js/pdvTef28Homologacao.js');
const helperSource = fs.readFileSync(helperPath, 'utf8');
const erpAppSource = fs.readFileSync(
  path.join(__dirname, '../../frontend/erp/js/app.js'),
  'utf8'
);
const erpIndexSource = fs.readFileSync(
  path.join(__dirname, '../../frontend/erp/index.html'),
  'utf8'
);

function carregarHelper({ resposta, status = 200, falhaFetch = null }) {
  const chamadas = [];
  let textoCopiado = null;
  const window = {
    navigator: {
      clipboard: {
        writeText: async (texto) => { textoCopiado = texto; }
      }
    }
  };
  const sandbox = {
    window,
    API_URL: '/api',
    localStorage: { getItem: (chave) => (chave === 'token' ? 'unit-test-token' : null) },
    sessionStorage: { getItem: () => null },
    fetch: async (url, opcoes) => {
      chamadas.push({ url, opcoes });
      if (falhaFetch) throw falhaFetch;
      return {
        ok: status >= 200 && status < 300,
        status,
        json: async () => resposta
      };
    }
  };
  vm.runInNewContext(helperSource, sandbox, { filename: helperPath });
  return {
    api: window.PdvTef28Homologacao,
    chamadas,
    obterTextoCopiado: () => textoCopiado
  };
}

async function main() {
  const respostaHost = {
    sucesso: true,
    readOnly: true,
    nativeHost: { status: 'READY', pid: 4321 },
    lease: { status: 'ACTIVE', runtimeKey: 'runtime:destaxa:global' },
    authorization: 'Bearer simulated-secret',
    cookie: 'simulated-cookie'
  };
  const sucesso = carregarHelper({ resposta: respostaHost });
  const resultado = await sucesso.api.consultarEstadoRuntimeReadOnly();

  assert.strictEqual(sucesso.chamadas.length, 1, 'a ação deve fazer somente uma chamada');
  assert.strictEqual(
    sucesso.chamadas[0].url,
    '/api/tef/homologacao-tef28/estado-runtime-readonly'
  );
  assert.strictEqual(
    String(sucesso.chamadas[0].opcoes.method || 'GET').toUpperCase(),
    'GET',
    'consulta deve usar somente GET'
  );
  assert.strictEqual(sucesso.chamadas[0].opcoes.body, undefined, 'GET não deve enviar body');
  assert.strictEqual(sucesso.chamadas[0].opcoes.credentials, 'omit', 'não deve enviar cookies');
  assert.strictEqual(
    sucesso.chamadas[0].opcoes.headers.Authorization,
    'Bearer unit-test-token',
    'deve reutilizar o Bearer token da sessão via helper existente'
  );
  assert.strictEqual(resultado.ok, true);
  assert.strictEqual(resultado.httpStatus, 200);
  assert.ok(Number.isFinite(Date.parse(resultado.consultadoEm)));
  assert.deepStrictEqual(resultado.resposta.authorization, '[REDACTED]');
  assert.deepStrictEqual(resultado.resposta.cookie, '[REDACTED]');
  assert.ok(!resultado.json.includes('unit-test-token'));
  assert.ok(!resultado.json.includes('simulated-secret'));
  assert.ok(!resultado.json.includes('simulated-cookie'));

  const copiado = await sucesso.api.copiarJsonRuntimeReadOnly(resultado.json);
  assert.strictEqual(copiado, true);
  assert.strictEqual(sucesso.obterTextoCopiado(), resultado.json);
  assert.ok(!sucesso.obterTextoCopiado().includes('simulated-secret'));

  const semAutorizacao = carregarHelper({
    status: 401,
    resposta: { error: 'Acesso negado', token: 'simulated-secret' }
  });
  const erroHttp = await semAutorizacao.api.consultarEstadoRuntimeReadOnly();
  assert.strictEqual(erroHttp.ok, false);
  assert.strictEqual(erroHttp.httpStatus, 401);
  assert.ok(erroHttp.json.includes('HTTP') === false);
  assert.ok(erroHttp.json.includes('"httpStatus": 401'));
  assert.ok(erroHttp.json.includes('Acesso negado'));
  assert.ok(!erroHttp.json.includes('simulated-secret'));
  assert.match(estornoUiSource, /id="btnConsultarRuntimeTef28"/);
  assert.match(estornoUiSource, /homologacaoTef28\.consultarEstadoRuntimeReadOnly\(\)/);

  const falhaRede = carregarHelper({
    falhaFetch: new Error('Bearer simulated-secret')
  });
  const erroRede = await falhaRede.api.consultarEstadoRuntimeReadOnly();
  assert.strictEqual(erroRede.ok, false);
  assert.strictEqual(erroRede.httpStatus, null);
  assert.ok(erroRede.json.includes('Bearer [REDACTED]'));
  assert.ok(!erroRede.json.includes('simulated-secret'));

  const helperAnterior = global.PdvTef28Homologacao;
  global.PdvTef28Homologacao = {
    consultarEstadoRuntimeReadOnly: async () => ({}),
    copiarJsonRuntimeReadOnly: async () => true
  };
  try {
    const markup = estornoUi.renderConsultaRuntimeReadOnly();
    assert.match(markup, /id="blocoRuntimeTef28ReadOnly"/);
    assert.match(markup, /id="btnConsultarRuntimeTef28"/);
    assert.match(markup, /Consultar Native Host e lease/);
    assert.match(markup, /id="httpStatusRuntimeTef28"/);
    assert.match(markup, /id="horarioConsultaRuntimeTef28"/);
    assert.match(markup, /id="jsonRuntimeTef28"/);
    assert.match(markup, /id="btnCopiarRuntimeTef28"/);
  } finally {
    if (helperAnterior === undefined) delete global.PdvTef28Homologacao;
    else global.PdvTef28Homologacao = helperAnterior;
  }

  assert.match(
    erpAppSource,
    /vendas:\s*\[[\s\S]*?\/pdv\/js\/pdvTef28Homologacao\.js[\s\S]*?\/pdv\/js\/pdvTefEstornoUi\.js[\s\S]*?\/erp\/js\/vendas\.js/
  );
  assert.match(
    erpAppSource,
    /fiscal:\s*\[[\s\S]*?\/pdv\/js\/pdvTef28Homologacao\.js[\s\S]*?\/pdv\/js\/pdvTefEstornoUi\.js[\s\S]*?\/erp\/js\/fiscal\.js/
  );
  assert.match(
    erpIndexSource,
    /application\/cds-lazy[^>]*pdvTef28Homologacao\.js[\s\S]*?application\/cds-lazy[^>]*pdvTefEstornoUi\.js/
  );
  assert.match(estornoUiSource, /\$\{renderConsultaRuntimeReadOnly\(\)\}/);

  const elementos = {
    horario: { textContent: '' },
    httpStatus: { textContent: '', className: '' },
    json: { textContent: '' },
    copiar: { disabled: true }
  };
  estornoUi.renderizarResultadoRuntimeReadOnly(erroHttp, elementos);
  assert.strictEqual(elementos.horario.textContent, erroHttp.consultadoEm);
  assert.strictEqual(elementos.httpStatus.textContent, 'HTTP 401');
  assert.strictEqual(elementos.httpStatus.className, 'badge text-bg-danger');
  assert.strictEqual(elementos.json.textContent, erroHttp.json);
  assert.strictEqual(elementos.copiar.disabled, false);

  console.log('TEF-80: consulta autenticada, resposta/HTTP visíveis e cópia sanitizada aprovados.');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
