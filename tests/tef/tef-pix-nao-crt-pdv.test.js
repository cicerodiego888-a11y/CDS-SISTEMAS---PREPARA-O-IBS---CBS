'use strict';

/**
 * PIX PDV não deve ir para Destaxa/CRT.
 * Sem pagamento real / SEFAZ / NativeHost.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const fluxo = require('../../backend/services/tef/tefFluxoPagamento');

let ok = 0;
let falhas = 0;

function test(nome, fn) {
  try {
    fn();
    ok += 1;
    console.log(`  OK  ${nome}`);
  } catch (err) {
    falhas += 1;
    console.error(`  FAIL  ${nome}`);
    console.error(`        ${err && err.stack ? err.stack : err}`);
  }
}

function ler(rel) {
  return fs.readFileSync(path.join(__dirname, '../..', rel), 'utf8');
}

console.log('\n=== PIX PDV ≠ CRT Destaxa ===\n');

test('pix genérico fora de FORMAS_TEF; pix_tef permanece', () => {
  assert.ok(!fluxo.FORMAS_TEF.has('pix'));
  assert.ok(fluxo.FORMAS_TEF.has('pix_tef'));
  assert.strictEqual(fluxo.formaPagamentoUsaTEF('pix'), false);
  assert.strictEqual(fluxo.formaPagamentoUsaTEF('pix_tef'), true);
});

test('PDV: seleção PIX prioriza Pix automático; TEF on → pix_tef (não CRT)', () => {
  const src = ler('frontend/pdv/js/pdv.js');
  const trecho = src.slice(
    src.indexOf("} else if (forma === 'pix') {"),
    src.indexOf("} else if (forma === 'prazo') {")
  );
  assert.match(trecho, /pixAutomaticoHabilitado/);
  assert.match(trecho, /iniciarPixAutomaticoPDV/);
  assert.match(trecho, /formaPagamentoSelecionadaPDV = 'pix_tef'/);
  assert.doesNotMatch(trecho, /OPERACOES\.CRT|operacao:\s*['"]CRT['"]/);
});

test('contrato Destaxa: PIX sem TEF-28 continua rejeitado; permit CRT não reutilizável', () => {
  const src = ler('backend/services/tef/adapters/DestaxaRealAdapter.js');
  assert.match(src, /Operação PIX não permitida; somente/);
  assert.match(src, /OPERACOES_REAIS_PERMITIDAS/);
  assert.match(src, /permit TEF-28 tipado PIX/);
  assert.match(src, /buildPixInput/);
});

console.log(`\n${ok} ok, ${falhas} falha(s)`);
process.exit(falhas ? 1 : 0);
