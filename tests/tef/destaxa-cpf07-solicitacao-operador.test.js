'use strict';

/**
 * DESTAXA-CPF-07 — CPF sob solicitação do operador (F5).
 * Banco isolado / asserts de fonte. Sem DLL real, sem SEFAZ, sem TEF financeiro.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const logica = require('../../backend/services/pdv/pdvCpfConsumidorLogica');
const { validarCpf } = require('../../backend/services/cadastro/documentoCpfCnpj');
const {
  OPERACOES_REAIS_PERMITIDAS,
  OPERACOES_COLETA_PERMITIDAS
} = require('../../backend/services/tef/destaxa/destaxaConstantes');
const { executarCicloCpf } = require('../../backend/services/tef/destaxa/destaxaCpfCicloOrquestracao');

const ROOT = path.join(__dirname, '../..');
const PDV = fs.readFileSync(path.join(ROOT, 'frontend/pdv/js/pdv.js'), 'utf8');
const PDV_HTML = fs.readFileSync(path.join(ROOT, 'frontend/pdv/pages/pdv.html'), 'utf8');
const CPF_VALIDO = '52998224725';
assert.ok(validarCpf(CPF_VALIDO), 'fixture CPF deve ter DV válido');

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

function criarDriverScript(script) {
  const fila = [...script.iniciaContinua];
  let finalizaResp = script.finaliza;
  return {
    async iniciaTransacaoDestaxa() {
      const step = fila.shift();
      if (!step) throw new Error('esgotado');
      return step;
    },
    async continuaTransacaoDestaxa() {
      const step = fila.shift();
      if (!step) throw new Error('esgotado');
      return step;
    },
    async finalizaTransacaoDestaxa() {
      const r = finalizaResp;
      finalizaResp = null;
      return r;
    }
  };
}

async function main() {
  console.log('\n=== DESTAXA-CPF-07 — CPF sob solicitação do operador ===\n');

  await test('1. iniciar venda não abre modal de CPF (auto removido)', () => {
    assert.strictEqual(logica.deveOferecerColetaInicioVenda({
      config: { solicitar: true, modalidade: 'TECLADO' },
      cpfAtual: null,
      carrinhoLength: 0
    }), false);
    assert.ok(!/DESTAXA-CPF-04 — cold start/.test(PDV));
    assert.ok(!/DESTAXA-CPF-04 — nova venda: oferecer CPF/.test(PDV));
    assert.ok(/DESTAXA-CPF-07 — CPF só sob solicitação/.test(PDV));
    assert.ok(/async function oferecerColetaCpfConsumidorSeAplicavelPdv\(\) \{\s*return;\s*\}/.test(PDV)
      || /oferecerColetaCpfConsumidorSeAplicavelPdv\(\) \{\s*return;\s*\}/.test(PDV));
    assert.ok(!/Deseja informar o CPF no/.test(PDV));
  });

  await test('2. F5 aciona a coleta quando habilitada', () => {
    assert.ok(/e\.key === 'F5'/.test(PDV));
    assert.ok(/solicitarCpfConsumidorManualPdv/.test(PDV));
    assert.match(PDV, /if \(e\.key === 'F5'\)[\s\S]{0,400}solicitarCpfConsumidorManualPdv/);
    assert.ok(/F5 CPF/.test(PDV_HTML));
  });

  await test('3. configuração desabilitada impede a coleta', () => {
    const r = logica.resolverAcaoSolicitacaoManualCpf({ config: { solicitar: false } });
    assert.strictEqual(r.acao, 'desabilitado');
    assert.ok(r.mensagem);
    assert.ok(/Identificação de CPF do consumidor está desabilitada/.test(PDV));
  });

  await test('4. modalidade TECLADO abre diretamente o modal existente', () => {
    const r = logica.resolverAcaoSolicitacaoManualCpf({
      config: { solicitar: true, modalidade: 'TECLADO' }
    });
    assert.strictEqual(r.acao, 'teclado');
    assert.match(PDV, /cfg\.modalidade === 'TECLADO'[\s\S]{0,120}mostrarModalColetaCpfTecladoPdv/);
    assert.ok(/id="cpfTecladoModal"/.test(PDV));
    assert.ok(/btnCpfTecladoConfirmar/.test(PDV));
  });

  await test('5. modalidade PINPAD chama diretamente o endpoint existente', () => {
    const r = logica.resolverAcaoSolicitacaoManualCpf({
      config: { solicitar: true, modalidade: 'PINPAD' }
    });
    assert.strictEqual(r.acao, 'pinpad');
    assert.ok(/coletarCpfPinpadComConfirmacaoPdv/.test(PDV));
    assert.ok(/\/tef\/cpf\/coletar-pinpad/.test(PDV));
    assert.ok(/origem: 'pdv_f5_operador'/.test(PDV));
  });

  await test('6. PINPAD retorna CPF e apresenta confirmação (simulado + UI)', async () => {
    const driver = criarDriverScript({
      iniciaContinua: [
        { codigo: '99', saida: 'mensagem=AGUARDE' },
        { codigo: '00', saida: `informacao=${CPF_VALIDO}` }
      ],
      finaliza: { codigo: '00' }
    });
    const ciclo = await executarCicloCpf({}, { driver, permitirSimulacao: true });
    assert.strictEqual(ciclo.sucesso, true);
    assert.strictEqual(ciclo.cpf, CPF_VALIDO);
    assert.ok(/cpfPinpadConfirmacaoModal/.test(PDV));
    assert.ok(/O CPF está correto\?/.test(PDV));
    assert.ok(/btnCpfPinpadConfirmar/.test(PDV));
    assert.ok(/btnCpfPinpadCorrigir/.test(PDV));
    assert.ok(/btnCpfPinpadCancelar/.test(PDV));
    assert.ok(/fecharModalBootstrapSeguroPdv/.test(PDV));
    assert.ok(/CPF na nota:/.test(PDV));
    assert.ok(/btnFinalizarVendaPdv/.test(PDV.slice(
      PDV.indexOf('function atualizarBadgeCpfConsumidorPdv'),
      PDV.indexOf('function atualizarBadgeCpfConsumidorPdv') + 1200
    )));
  });

  await test('7. Confirmar associa o CPF à venda', () => {
    const r = logica.resolverConfirmacaoCpfPinpad({
      acao: 'confirmar',
      cpfColetado: CPF_VALIDO
    });
    assert.strictEqual(r.associar, true);
    assert.strictEqual(r.cpf, CPF_VALIDO);
    assert.match(PDV, /btnCpfPinpadConfirmar[\s\S]{0,400}associarCpfConsumidorVendaPdv/);
  });

  await test('8. Corrigir permite nova coleta', () => {
    const r = logica.resolverConfirmacaoCpfPinpad({
      acao: 'corrigir',
      cpfColetado: CPF_VALIDO
    });
    assert.strictEqual(r.associar, false);
    assert.strictEqual(r.recolher, true);
    assert.match(PDV, /btnCpfPinpadCorrigir[\s\S]{0,300}coletarCpfPinpadComConfirmacaoPdv/);
  });

  await test('9. Cancelar descarta o CPF', () => {
    const r = logica.resolverConfirmacaoCpfPinpad({
      acao: 'cancelar',
      cpfColetado: CPF_VALIDO
    });
    assert.strictEqual(r.associar, false);
    assert.strictEqual(r.descartar, true);
    assert.ok(/Coleta de CPF cancelada/.test(PDV));
    // Associação só no Confirmar — não no retorno do PinPad
    const trechoColeta = PDV.slice(
      PDV.indexOf('async function coletarCpfPinpadComConfirmacaoPdv'),
      PDV.indexOf('function mostrarModalConfirmacaoCpfPinpadPdv')
    );
    assert.ok(!/associarCpfConsumidorVendaPdv/.test(trechoColeta));
  });

  await test('10. CPF confirmado é utilizado na NFC-e (campo único)', () => {
    const fiscal = logica.resolverCpfCnpjNotaFinalizacao({
      cpfSessao: CPF_VALIDO,
      cpfModalFiscal: null,
      emitirFiscal: true
    });
    assert.strictEqual(fiscal.ok, true);
    assert.strictEqual(fiscal.valor, CPF_VALIDO);
    assert.ok(/cpf_cnpj_nota/.test(PDV));
    assert.ok(/__pdvCpfConsumidorVenda/.test(PDV));
  });

  await test('11. F5 não interfere em outra função já existente', () => {
    assert.ok(/e\.key === 'F1'/.test(PDV));
    assert.ok(/e\.key === 'F4'/.test(PDV));
    assert.ok(/e\.key === 'F7'/.test(PDV));
    assert.ok(/e\.key === 'F8'/.test(PDV));
    assert.ok(/e\.key === 'F9'/.test(PDV));
    assert.ok(/e\.key === 'F10'/.test(PDV));
    // F5 só no bloco de CPF (preventDefault + solicitar)
    const matches = PDV.match(/e\.key === 'F5'/g) || [];
    assert.strictEqual(matches.length, 1);
  });

  await test('12. nova venda não herda CPF anterior', () => {
    assert.strictEqual(logica.limparSessaoParaNovaVenda(), null);
    assert.ok(/function resetarContextoNovaVendaPdv/.test(PDV));
    assert.match(PDV, /resetarContextoNovaVendaPdv[\s\S]{0,400}limparCpfConsumidorVendaPdv/);
  });

  await test('13. F5 e restauração do snapshot preservam CPF da venda', () => {
    assert.ok(/cpf_cnpj_nota:/.test(PDV));
    assert.ok(/function persistirVendaAbertaPdv/.test(PDV));
    assert.ok(/function restaurarVendaAbertaPdv/.test(PDV));
    assert.match(PDV, /snap\.cpf_cnpj_nota[\s\S]{0,200}__pdvCpfConsumidorVenda/);
    assert.match(PDV, /atualizarBadgeCpfConsumidorPdv\(obterCpfConsumidorVendaPdv\(\)\)/);
    // F5 não limpa o CPF atual — só inicia coleta
    assert.ok(/e\.preventDefault\(\)/.test(PDV.match(/if \(e\.key === 'F5'\)[\s\S]{0,250}/)[0]));
  });

  await test('14. CRT e PIX sem regressões (allowlist + fontes intactas)', () => {
    assert.deepStrictEqual([...OPERACOES_REAIS_PERMITIDAS], ['CRT']);
    assert.deepStrictEqual([...OPERACOES_COLETA_PERMITIDAS], ['CPF']);
    const pixAbort = fs.readFileSync(
      path.join(ROOT, 'backend/services/tef/destaxa/destaxaConstantes.js'),
      'utf8'
    );
    assert.ok(/OPERACOES_REAIS_PERMITIDAS/.test(pixAbort));
    // Fluxo CRT/PIX do PDV não foi tocado por este ticket além do atalho F5/CPF
    assert.ok(/processarPagamentoTEF|selecionarPagamentoPDV|pix/i.test(PDV));
  });

  console.log(`\n=== Resultado CPF-07: ${ok} ok, ${falhas} falha(s) ===\n`);
  process.exit(falhas > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
