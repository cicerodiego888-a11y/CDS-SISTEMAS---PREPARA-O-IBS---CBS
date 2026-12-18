'use strict';

/**
 * DESTAXA-CPF-13 — auditoria de protocolo: confirmação CPF no PinPad.
 * Não implementa comando hipotético; valida o contrato disponível e a lacuna.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const {
  CONTRATO_CPF_DESTAXA,
  montarEntradaCpfNovoFluxo
} = require('../../backend/services/tef/destaxa/destaxaCpfContrato');
const { executarCicloCpf } = require('../../backend/services/tef/destaxa/destaxaCpfCicloOrquestracao');

const ROOT = path.resolve(__dirname, '../..');
const CONTRATO_SRC = fs.readFileSync(
  path.join(ROOT, 'backend/services/tef/destaxa/destaxaCpfContrato.js'),
  'utf8'
);
const CICLO_SRC = fs.readFileSync(
  path.join(ROOT, 'backend/services/tef/destaxa/destaxaCpfCicloOrquestracao.js'),
  'utf8'
);
const PDV = fs.readFileSync(path.join(ROOT, 'frontend/pdv/js/pdv.js'), 'utf8');
const EXTRACT = fs.readFileSync(
  path.join(ROOT, 'docs/homologacao/tef/SPRINT-TEF-24/_extract-biblioteca-destaxa.txt'),
  'utf8'
);
const REL_70 = fs.readFileSync(
  path.join(ROOT, 'docs/homologacao/tef/SPRINT-51.70/RELATORIO.md'),
  'utf8'
);

const CPF_VALIDO = '52998224725';

let ok = 0;
let falhas = 0;

function test(nome, fn) {
  return Promise.resolve()
    .then(() => fn())
    .then(() => {
      ok += 1;
      console.log(`  OK  ${nome}`);
    })
    .catch((err) => {
      falhas += 1;
      console.error(`  FAIL  ${nome}`);
      console.error(`        ${err && err.stack ? err.stack : err}`);
    });
}

function criarDriverScript(passos) {
  let i = 0;
  return {
    tipo: 'mock',
    iniciaTransacaoDestaxa: async () => {
      const p = passos.iniciaContinua[i++] || passos.iniciaContinua[passos.iniciaContinua.length - 1];
      return { codigoDestaxa: p.codigo, saida: p.saida || '' };
    },
    continuaTransacaoDestaxa: async () => {
      const p = passos.iniciaContinua[i++] || passos.iniciaContinua[passos.iniciaContinua.length - 1];
      return { codigoDestaxa: p.codigo, saida: p.saida || '' };
    },
    finalizaTransacaoDestaxa: async () => passos.finaliza || { codigoDestaxa: '00' }
  };
}

async function main() {
  console.log('\n=== DESTAXA-CPF-13 — auditoria protocolo confirmação PinPad ===\n');

  await test('contrato Novo Fluxo proíbe CPFC+ e não declara confirmação PinPad', () => {
    assert.strictEqual(CONTRATO_CPF_DESTAXA.usaCpfcPlus, false);
    assert.strictEqual(CONTRATO_CPF_DESTAXA.fluxo, 'novo_fluxo_secao_6');
    assert.strictEqual(CONTRATO_CPF_DESTAXA.valorParametro, '1');
    assert.match(CONTRATO_SRC, /usaCpfcPlus:\s*false/);
    assert.doesNotMatch(CONTRATO_SRC, /CONFIRMAR_PINPAD|confirmacao_pinpad|CPF_CONFERIR/);
  });

  await test('entrada oficial só coleta_pinpad_formato=1', () => {
    assert.deepStrictEqual(montarEntradaCpfNovoFluxo(), { coleta_pinpad_formato: '1' });
  });

  await test('documentação extraída: §6 é digitação no PinPad, sem menu CONFIRMAR/CORRIGIR', () => {
    assert.match(EXTRACT, /6\.\s*Coleta de CPF via Pinpad \(Novo Fluxo\)/);
    assert.match(EXTRACT, /coleta_pinpad_formato/);
    assert.doesNotMatch(
      EXTRACT.slice(EXTRACT.indexOf('6. Coleta de CPF'), EXTRACT.indexOf('7. Aborte')),
      /CONFIRMAR|CORRIGIR|CANCELAR|conferência|conferencia/
    );
  });

  await test('SPRINT-51.70: sequência oficial = informacao + finaliza(0); CPFC+ é legado divergente', () => {
    assert.match(REL_70, /informacao=53926584125/);
    assert.match(REL_70, /finaliza\(0\)/);
    assert.match(REL_70, /mensagem=CPFC\+/);
    assert.match(REL_70, /não mostra `CPFC`|não mostra CPFC|Novo Fluxo/);
  });

  await test('ciclo bloqueia pedido CPFC+', async () => {
    const r = await executarCicloCpf(
      { mensagem: 'CPFC+', usarCpfcPlus: true },
      { permitirSimulacao: true, driver: criarDriverScript({ iniciaContinua: [{ codigo: '00' }] }) }
    );
    assert.strictEqual(r.sucesso, false);
    assert.match(String(r.mensagem || ''), /CPFC\+/);
  });

  await test('ciclo Novo Fluxo: 99→00+informacao→finaliza(0) sem etapa de confirmação PinPad', async () => {
    const driver = criarDriverScript({
      iniciaContinua: [
        { codigo: '99', saida: 'mensagem=DIGITE CPF' },
        { codigo: '00', saida: `informacao=${CPF_VALIDO}` }
      ],
      finaliza: { codigoDestaxa: '00' }
    });
    const r = await executarCicloCpf({}, { driver, permitirSimulacao: true });
    assert.strictEqual(r.sucesso, true);
    assert.strictEqual(r.cpf, CPF_VALIDO);
    assert.strictEqual(r.usaCpfcPlus, false);
    const apis = (r.passos || []).map((p) => p.api);
    assert.deepStrictEqual(
      apis.filter((a) => a === 'finalizaTransacaoDestaxa').length,
      1
    );
    assert.ok(!apis.some((a) => /confirm|confer/i.test(a)));
  });

  await test('PDV mantém confirmação no computador (CPF-07) — sem segunda via PinPad inventada', () => {
    assert.match(PDV, /mostrarModalConfirmacaoCpfPinpadPdv/);
    assert.match(PDV, /btnCpfPinpadConfirmar/);
    assert.doesNotMatch(PDV, /confirmacaoPinpadDestaxa|CPFC\+|mensagem=CPFC/);
  });

  await test('ciclo fonte não envia mensagem de confirmação PinPad', () => {
    assert.match(CICLO_SRC, /Sem CPFC\+/);
    assert.doesNotMatch(CICLO_SRC, /mensagem=CPFC|confirmarCpfPinpad|opcao=Confirmar/);
  });

  await test('artefatos CPF-13 de pendência formal existem', () => {
    const pend = path.join(ROOT, 'docs/homologacao/tef/DESTAXA-CPF-13/PENDENCIA-FORMAL-DESTAXA.md');
    assert.ok(fs.existsSync(pend));
    const txt = fs.readFileSync(pend, 'utf8');
    assert.match(txt, /CONFIRMAR/);
    assert.match(txt, /coleta_pinpad_formato=1/);
    assert.match(txt, /CPFC\+/);
  });

  console.log(`\nResultado: ${ok} ok, ${falhas} falha(s)\n`);
  if (falhas > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
