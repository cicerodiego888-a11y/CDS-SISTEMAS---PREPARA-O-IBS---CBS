'use strict';

/**
 * DESTAXA-CPF-02 — ciclo CPF Novo Fluxo (mock; sem DLL real).
 */

const assert = require('assert');

const {
  OPERACOES,
  OPERACOES_REAIS_PERMITIDAS,
  OPERACOES_COLETA_PERMITIDAS,
  operacaoDllPermitidaNoGate
} = require('../../backend/services/tef/destaxa/destaxaConstantes');

const {
  CONTRATO_CPF_DESTAXA,
  ESTADOS_CPF,
  montarEntradaCpfNovoFluxo,
  validarCpfInformacaoDll
} = require('../../backend/services/tef/destaxa/destaxaCpfContrato');

const {
  CICLO_CPF_ERROS,
  executarCicloCpf
} = require('../../backend/services/tef/destaxa/destaxaCpfCicloOrquestracao');

const { buildTransactionInput } = require('../../backend/services/tef/destaxa/destaxaProtocolo');

function criarDriverScript(script) {
  const fila = [...script.iniciaContinua];
  let finalizaResp = script.finaliza;
  const log = { inicia: [], continua: [], finaliza: [] };
  return {
    log,
    async iniciaTransacaoDestaxa(args) {
      log.inicia.push(args);
      const step = fila.shift();
      if (!step) throw new Error('script inicia/continua esgotado');
      return step;
    },
    async continuaTransacaoDestaxa(args) {
      log.continua.push(args);
      const step = fila.shift();
      if (!step) throw new Error('script continua esgotado');
      return step;
    },
    async finalizaTransacaoDestaxa(args) {
      log.finaliza.push(args);
      if (finalizaResp == null) throw new Error('script finaliza ausente');
      const r = finalizaResp;
      finalizaResp = null;
      return r;
    }
  };
}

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

async function main() {
  console.log('\n=== DESTAXA-CPF-02 — Ciclo CPF PinPad (mock) ===\n');

  await test('contrato: operação CPF + coleta_pinpad_formato=1 sem CPFC+', () => {
    assert.strictEqual(CONTRATO_CPF_DESTAXA.operacao, 'CPF');
    assert.strictEqual(CONTRATO_CPF_DESTAXA.usaCpfcPlus, false);
    assert.strictEqual(CONTRATO_CPF_DESTAXA.geraNsuFinanceiro, false);
    assert.strictEqual(CONTRATO_CPF_DESTAXA.geraPagamento, false);
    const entrada = montarEntradaCpfNovoFluxo();
    assert.deepStrictEqual(entrada, { coleta_pinpad_formato: '1' });
    const built = buildTransactionInput(entrada);
    assert.strictEqual(built.texto, 'coleta_pinpad_formato=1');
  });

  await test('allowlist: financeira CRT intacta; coleta CPF autorizada', () => {
    assert.deepStrictEqual([...OPERACOES_REAIS_PERMITIDAS], ['CRT']);
    assert.deepStrictEqual([...OPERACOES_COLETA_PERMITIDAS], ['CPF']);
    assert.strictEqual(operacaoDllPermitidaNoGate('CRT'), true);
    assert.strictEqual(operacaoDllPermitidaNoGate('CPF'), true);
    assert.strictEqual(operacaoDllPermitidaNoGate('PIX'), false);
    assert.strictEqual(OPERACOES.CPF, 'CPF');
  });

  await test('validação: 11 dígitos ok; vazio e inválido falham', () => {
    assert.strictEqual(validarCpfInformacaoDll('53926584125').ok, true);
    assert.strictEqual(validarCpfInformacaoDll('').codigo, 'CPF_VAZIO');
    assert.strictEqual(validarCpfInformacaoDll('123').codigo, 'CPF_INVALIDO');
  });

  await test('fluxo feliz: 99 → 00 com 11 dígitos → finaliza(0)', async () => {
    const driver = criarDriverScript({
      iniciaContinua: [
        { codigo: '99', saida: 'mensagem=AGUARDE DIGITACAO NO PINPAD' },
        { codigo: '00', saida: 'informacao=53926584125' }
      ],
      finaliza: { codigo: '00', saida: '' }
    });
    const r = await executarCicloCpf({}, { driver, permitirSimulacao: true });
    assert.strictEqual(r.sucesso, true);
    assert.strictEqual(r.cpf, '53926584125');
    assert.strictEqual(r.estado, ESTADOS_CPF.COLETADO);
    assert.strictEqual(r.finalizaChamado, true);
    assert.strictEqual(r.geraNsuFinanceiro, false);
    assert.strictEqual(r.geraPagamento, false);
    assert.strictEqual(r.nsu, null);
    assert.strictEqual(r.pagamentoCriado, false);
    assert.strictEqual(driver.log.inicia[0].operacao, 'CPF');
    assert.match(driver.log.inicia[0].entrada, /coleta_pinpad_formato=1/);
    assert.strictEqual(driver.log.continua[0].entrada, '');
    assert.strictEqual(driver.log.finaliza[0].confirmacao, 0);
    assert.ok(!JSON.stringify(driver.log).includes('CPFC+'));
  });

  await test('retorno 99 tratado no loop (dois 99 antes do 00)', async () => {
    const driver = criarDriverScript({
      iniciaContinua: [
        { codigo: '99', saida: 'mensagem=AGUARDE' },
        { codigo: '99', saida: 'mensagem=AGUARDE DIGITACAO NO PINPAD' },
        { codigo: '00', saida: 'informacao=12345678901' }
      ],
      finaliza: { codigo: '00' }
    });
    const r = await executarCicloCpf({}, { driver, permitirSimulacao: true });
    assert.strictEqual(r.sucesso, true);
    assert.strictEqual(r.cpf, '12345678901');
    assert.strictEqual(driver.log.continua.length, 2);
  });

  await test('codigoDestaxa=99 (sem campo codigo) continua o ciclo — forma do orquestrador/Host', async () => {
    const log = { continua: 0, finaliza: 0 };
    const driver = {
      async iniciaTransacaoDestaxa() {
        return {
          sucesso: false,
          codigoDestaxa: '99',
          requerContinuacao: true,
          saida: 'mensagem=DIGITE CPF'
        };
      },
      async continuaTransacaoDestaxa() {
        log.continua += 1;
        return { sucesso: true, codigoDestaxa: '00', saida: 'informacao=53926584125' };
      },
      async finalizaTransacaoDestaxa() {
        log.finaliza += 1;
        return { sucesso: true, codigoDestaxa: '00', saida: '' };
      }
    };
    const r = await executarCicloCpf({}, { driver, permitirSimulacao: true });
    assert.strictEqual(r.sucesso, true);
    assert.strictEqual(r.cpf, '53926584125');
    assert.strictEqual(log.continua, 1, 'deve TX_CONTINUE após 99 em codigoDestaxa');
    assert.strictEqual(log.finaliza, 1);
  });

  await test('retorno vazio após 00', async () => {
    const driver = criarDriverScript({
      iniciaContinua: [
        { codigo: '99', saida: 'mensagem=AGUARDE' },
        { codigo: '00', saida: '' }
      ],
      finaliza: { codigo: '00' }
    });
    const r = await executarCicloCpf({}, { driver, permitirSimulacao: true });
    assert.strictEqual(r.sucesso, false);
    assert.strictEqual(r.codigo, CICLO_CPF_ERROS.VAZIO);
    assert.strictEqual(r.finalizaChamado, true);
    assert.strictEqual(r.cpf, null);
  });

  await test('CPF inválido (tamanho) após 00', async () => {
    const driver = criarDriverScript({
      iniciaContinua: [
        { codigo: '00', saida: 'informacao=12345' }
      ],
      finaliza: { codigo: '00' }
    });
    const r = await executarCicloCpf({}, { driver, permitirSimulacao: true });
    assert.strictEqual(r.sucesso, false);
    assert.strictEqual(r.codigo, CICLO_CPF_ERROS.INVALIDO);
    assert.strictEqual(r.finalizaChamado, true);
  });

  await test('cancelamento 03/04/09 sem inventar finaliza', async () => {
    for (const codigo of ['03', '04', '09']) {
      const driver = criarDriverScript({
        iniciaContinua: [{ codigo, saida: 'mensagem=Cancelado' }],
        finaliza: { codigo: '00' }
      });
      const r = await executarCicloCpf({}, { driver, permitirSimulacao: true });
      assert.strictEqual(r.sucesso, false);
      assert.strictEqual(r.codigo, CICLO_CPF_ERROS.CANCELADO);
      assert.strictEqual(r.finalizaChamado, false);
      assert.strictEqual(driver.log.finaliza.length, 0);
      assert.strictEqual(r.comportamentoObservado.pendenteConfirmacaoDestaxa, true);
    }
  });

  await test('timeout 08 sem inventar finaliza', async () => {
    const driver = criarDriverScript({
      iniciaContinua: [{ codigo: '08', saida: 'mensagem=Timeout' }],
      finaliza: { codigo: '00' }
    });
    const r = await executarCicloCpf({}, { driver, permitirSimulacao: true });
    assert.strictEqual(r.sucesso, false);
    assert.strictEqual(r.codigo, CICLO_CPF_ERROS.TIMEOUT);
    assert.strictEqual(r.finalizaChamado, false);
    assert.strictEqual(driver.log.finaliza.length, 0);
  });

  await test('erro comunicação F1 sem inventar finaliza', async () => {
    const driver = criarDriverScript({
      iniciaContinua: [{ codigo: 'F1', saida: '' }],
      finaliza: { codigo: '00' }
    });
    const r = await executarCicloCpf({}, { driver, permitirSimulacao: true });
    assert.strictEqual(r.sucesso, false);
    assert.strictEqual(r.codigo, CICLO_CPF_ERROS.COMUNICACAO);
    assert.strictEqual(r.finalizaChamado, false);
  });

  await test('CPFC+ legado recusado', async () => {
    const driver = criarDriverScript({
      iniciaContinua: [{ codigo: '00', saida: 'informacao=53926584125' }],
      finaliza: { codigo: '00' }
    });
    const r = await executarCicloCpf({ usarCpfcPlus: true }, { driver, permitirSimulacao: true });
    assert.strictEqual(r.sucesso, false);
    assert.strictEqual(r.codigo, CICLO_CPF_ERROS.OPERACAO_NAO_PERMITIDA);
    assert.strictEqual(driver.log.inicia.length, 0);
  });

  await test('sem simulação e gate OFF: não chama DLL', async () => {
    const driver = criarDriverScript({
      iniciaContinua: [{ codigo: '00', saida: 'informacao=53926584125' }],
      finaliza: { codigo: '00' }
    });
    const r = await executarCicloCpf({}, { driver, permitirSimulacao: false, permitirExecucaoReal: false });
    assert.strictEqual(r.sucesso, false);
    assert.strictEqual(r.codigo, CICLO_CPF_ERROS.EXECUCAO_DESABILITADA);
    assert.strictEqual(driver.log.inicia.length, 0);
  });

  await test('associação venda / limpeza (estado em memória)', () => {
    const estado = { cpf: null };
    const associar = (c) => {
      const d = String(c || '').replace(/\D/g, '');
      if (d.length !== 11) return false;
      estado.cpf = d;
      return true;
    };
    const limpar = () => { estado.cpf = null; };
    assert.strictEqual(associar('53926584125'), true);
    assert.strictEqual(estado.cpf, '53926584125');
    limpar();
    assert.strictEqual(estado.cpf, null);
    // venda sem CPF
    assert.strictEqual(estado.cpf, null);
  });

  await test('regressão: allowlist financeira permanece só CRT (PIX fora)', () => {
    assert.deepStrictEqual([...OPERACOES_REAIS_PERMITIDAS], ['CRT']);
    assert.ok(!OPERACOES_REAIS_PERMITIDAS.includes('PIX'));
    assert.ok(!OPERACOES_REAIS_PERMITIDAS.includes('CPF'));
  });

  await test('nenhum NSU/pagamento no sucesso', async () => {
    const driver = criarDriverScript({
      iniciaContinua: [
        { codigo: '99', saida: 'mensagem=AGUARDE' },
        { codigo: '00', saida: 'informacao=53926584125' }
      ],
      finaliza: { codigo: '00' }
    });
    const r = await executarCicloCpf({}, { driver, permitirSimulacao: true });
    assert.strictEqual(r.sucesso, true);
    assert.strictEqual(r.nsu, null);
    assert.strictEqual(r.pagamentoCriado, false);
    assert.strictEqual(r.financialState, 'UNCHANGED');
    assert.ok(!Object.prototype.hasOwnProperty.call(r, 'transacao_nsu') || r.transacao_nsu == null);
  });

  console.log(`\n=== Resultado: ${ok} ok, ${falhas} falha(s) ===\n`);
  process.exit(falhas > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
