'use strict';

/**
 * DESTAXA-CPF-09 — permit não financeiro para coleta CPF.
 * Isolado: sem DLL real, sem banco oficial, sem TX financeira.
 */

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');
const {
  INTENT_PURPOSE_CPF_COLETA,
  OPERACOES_TX_CPF,
  mintIdentidadeCpfColeta,
  ehIdentidadeCpfColeta,
  intentCpfColetaValido,
  permitCpfExpirado,
  avaliarAutorizacaoCpfColeta,
  operacaoCompativelComIdentidadeCpf,
  CPF_COLETA_PERMIT_TTL_MS
} = require('../../backend/services/tef/tefNativeHostIntentCpf');
const {
  OPERACOES_REAIS_PERMITIDAS,
  OPERACOES_COLETA_PERMITIDAS
} = require('../../backend/services/tef/destaxa/destaxaConstantes');
const { DestaxaNativeHostRuntime } = require('../../backend/services/tef/destaxa/DestaxaNativeHost');
const {
  OPERACOES_HOST,
  ESTADOS_BOOTSTRAP,
  ERROS_HOST
} = require('../../backend/services/tef/destaxa/destaxaNativeHostProtocolo');
const { executarCicloCpf } = require('../../backend/services/tef/destaxa/destaxaCpfCicloOrquestracao');
const { validarCpf } = require('../../backend/services/cadastro/documentoCpfCnpj');

const CPF_VALIDO = '52998224725';
assert.ok(validarCpf(CPF_VALIDO));

const PDV = fs.readFileSync(path.join(ROOT, 'frontend/pdv/js/pdv.js'), 'utf8');
const TEF_MANAGER = fs.readFileSync(path.join(ROOT, 'backend/services/tef/TefManager.js'), 'utf8');
const HOST_SRC = fs.readFileSync(path.join(ROOT, 'backend/services/tef/destaxa/DestaxaNativeHost.js'), 'utf8');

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

function novoHost() {
  const driverCalls = { inicia: 0, continua: 0, finaliza: 0, ops: [] };
  const bridge = {
    getTransacaoContexto: () => null,
    getOrquestradorTransacao: () => ({ reconciliarTransacao: () => ({ sucesso: false }) }),
    iniciarTransacaoDestaxa: (op) => {
      driverCalls.inicia += 1;
      driverCalls.ops.push(['START', op]);
      return { codigo: '00', saida: `informacao=${CPF_VALIDO}` };
    },
    continuarTransacaoDestaxa: () => {
      driverCalls.continua += 1;
      return { codigo: '00', saida: `informacao=${CPF_VALIDO}` };
    },
    finalizarTransacaoDestaxa: () => {
      driverCalls.finaliza += 1;
      return { codigo: '00', saida: '' };
    },
    isLoaded: () => false,
    getDiagnostics: () => ({ dllLoaded: false }),
    unload: () => {}
  };
  const host = new DestaxaNativeHostRuntime({
    bridge,
    modoTeste: true,
    reconciliationPublicKey: crypto.generateKeyPairSync('ed25519').publicKey
      .export({ format: 'der', type: 'spki' }).toString('base64'),
    hostSessionId: 'sessao-cpf09',
    encerrarProcesso: () => {}
  });
  return { host, driverCalls };
}

function autorizar(host, { operation, transactionId, operacao, permitId }) {
  host._securityBootstrapState = ESTADOS_BOOTSTRAP.VALIDATED;
  host._securityBootstrapIssuedAt = Date.now();
  host._securityPermit = {
    permitId: permitId || `p-${operation}-${transactionId}`,
    operation,
    transactionId
  };
  host._autorizarOperacaoTransacional({
    operation,
    transactionId,
    payload: operacao ? { operacao } : {}
  });
}

async function main() {
  console.log('\n=== DESTAXA-CPF-09 — permit não financeiro CPF ===\n');

  await test('1. CPF autorizado com Host limpo (avaliar + Host TX_START)', () => {
    const id = mintIdentidadeCpfColeta();
    const intent = {
      transactionId: id,
      purpose: INTENT_PURPOSE_CPF_COLETA,
      allowedOperations: [...OPERACOES_TX_CPF]
    };
    const av = avaliarAutorizacaoCpfColeta({
      intent,
      emExecucao: true,
      transactionId: id,
      operation: 'TX_START',
      pendenciasFinanceiras: []
    });
    assert.strictEqual(av.autorizavel, true);

    const { host, driverCalls } = novoHost();
    host._blockedFinancialIdentities = new Map();
    autorizar(host, {
      operation: OPERACOES_HOST.TX_START,
      transactionId: id,
      operacao: 'CPF'
    });
    assert.strictEqual(host._securityPermit, null);
    assert.strictEqual(driverCalls.inicia, 0); // só autorizou; DLL não chamada neste helper
  });

  await test('2. CPF bloqueado quando houver blockedIdentities', () => {
    const id = mintIdentidadeCpfColeta();
    const av = avaliarAutorizacaoCpfColeta({
      intent: {
        transactionId: id,
        purpose: INTENT_PURPOSE_CPF_COLETA,
        allowedOperations: [...OPERACOES_TX_CPF]
      },
      emExecucao: true,
      transactionId: id,
      operation: 'TX_START',
      pendenciasFinanceiras: [{ id: '20' }]
    });
    assert.strictEqual(av.autorizavel, false);

    const { host } = novoHost();
    host._securityBootstrapState = ESTADOS_BOOTSTRAP.BLOCKED;
    host._blockedFinancialIdentities = new Map([['20', { transactionId: '20', status: 'pendente' }]]);
    host._securityPermit = {
      permitId: 'p-cpf',
      operation: OPERACOES_HOST.TX_START,
      transactionId: id
    };
    assert.throws(
      () => host._autorizarOperacaoTransacional({
        operation: OPERACOES_HOST.TX_START,
        transactionId: id,
        payload: { operacao: 'CPF' }
      }),
      (e) => e.code === ERROS_HOST.HOST_SECURITY_OPERATION_BLOCKED
    );
  });

  await test('3. CRT continua exigindo identidade financeira e permit próprio', () => {
    assert.ok(TEF_MANAGER.includes('linhaAtiva'));
    assert.ok(TEF_MANAGER.includes("operation === 'TX_START'"));
    assert.ok(!OPERACOES_REAIS_PERMITIDAS.includes('CPF'));
    assert.deepStrictEqual([...OPERACOES_REAIS_PERMITIDAS], ['CRT']);
    const { host } = novoHost();
    host._securityBootstrapState = ESTADOS_BOOTSTRAP.VALIDATED;
    host._securityPermit = null;
    assert.throws(
      () => host._autorizarOperacaoTransacional({
        operation: OPERACOES_HOST.TX_START,
        transactionId: '99',
        payload: { operacao: 'CRT' }
      }),
      (e) => e.code === ERROS_HOST.HOST_SECURITY_OPERATION_BLOCKED
    );
  });

  await test('4. PIX permanece inalterado (allowlist + fora da coleta)', () => {
    assert.ok(!OPERACOES_REAIS_PERMITIDAS.includes('PIX'));
    assert.ok(!OPERACOES_COLETA_PERMITIDAS.includes('PIX'));
    assert.deepStrictEqual([...OPERACOES_COLETA_PERMITIDAS], ['CPF']);
  });

  await test('5. Permit CPF não autoriza CRT', () => {
    const id = mintIdentidadeCpfColeta();
    const compat = operacaoCompativelComIdentidadeCpf({
      transactionId: id,
      operacaoDestaxa: 'CRT'
    });
    assert.strictEqual(compat.ok, false);
    const { host } = novoHost();
    host._securityBootstrapState = ESTADOS_BOOTSTRAP.VALIDATED;
    host._securityBootstrapIssuedAt = Date.now();
    host._securityPermit = {
      permitId: 'p1',
      operation: OPERACOES_HOST.TX_START,
      transactionId: id
    };
    assert.throws(
      () => host._autorizarOperacaoTransacional({
        operation: OPERACOES_HOST.TX_START,
        transactionId: id,
        payload: { operacao: 'CRT' }
      }),
      (e) => e.code === ERROS_HOST.HOST_SECURITY_OPERATION_BLOCKED
    );
  });

  await test('6. Permit CRT não autoriza CPF', () => {
    const compat = operacaoCompativelComIdentidadeCpf({
      transactionId: '42',
      operacaoDestaxa: 'CPF'
    });
    assert.strictEqual(compat.ok, false);
    const { host } = novoHost();
    host._securityBootstrapState = ESTADOS_BOOTSTRAP.VALIDATED;
    host._securityBootstrapIssuedAt = Date.now();
    host._securityPermit = {
      permitId: 'p-crt',
      operation: OPERACOES_HOST.TX_START,
      transactionId: '42'
    };
    assert.throws(
      () => host._autorizarOperacaoTransacional({
        operation: OPERACOES_HOST.TX_START,
        transactionId: '42',
        payload: { operacao: 'CPF' }
      }),
      (e) => e.code === ERROS_HOST.HOST_SECURITY_OPERATION_BLOCKED
    );
  });

  await test('7. Permit expirado é recusado', () => {
    assert.strictEqual(permitCpfExpirado({
      issuedAt: Date.now() - CPF_COLETA_PERMIT_TTL_MS - 1000
    }), true);
    const id = mintIdentidadeCpfColeta();
    const { host } = novoHost();
    host._securityBootstrapState = ESTADOS_BOOTSTRAP.VALIDATED;
    host._securityBootstrapIssuedAt = Date.now() - CPF_COLETA_PERMIT_TTL_MS - 5000;
    host._securityPermit = {
      permitId: 'p-exp',
      operation: OPERACOES_HOST.TX_START,
      transactionId: id
    };
    assert.throws(
      () => host._autorizarOperacaoTransacional({
        operation: OPERACOES_HOST.TX_START,
        transactionId: id,
        payload: { operacao: 'CPF' }
      }),
      (e) => e.code === ERROS_HOST.HOST_SECURITY_OPERATION_BLOCKED
        && /expirado/i.test(e.message)
    );
  });

  await test('8. Permit consumido não pode ser reutilizado', () => {
    const id = mintIdentidadeCpfColeta();
    const { host } = novoHost();
    autorizar(host, {
      operation: OPERACOES_HOST.TX_START,
      transactionId: id,
      operacao: 'CPF',
      permitId: 'p-once'
    });
    host._securityPermit = {
      permitId: 'p-once',
      operation: OPERACOES_HOST.TX_START,
      transactionId: id
    };
    assert.throws(
      () => host._autorizarOperacaoTransacional({
        operation: OPERACOES_HOST.TX_START,
        transactionId: id,
        payload: { operacao: 'CPF' }
      }),
      (e) => e.code === ERROS_HOST.HOST_SECURITY_OPERATION_BLOCKED
    );
  });

  await test('9. Identidade de CPF não pode iniciar outra operação', () => {
    assert.strictEqual(intentCpfColetaValido({
      purpose: INTENT_PURPOSE_CPF_COLETA,
      transactionId: mintIdentidadeCpfColeta(),
      allowedOperations: ['TX_START']
    }, mintIdentidadeCpfColeta()), false);
    const id = mintIdentidadeCpfColeta();
    assert.strictEqual(operacaoCompativelComIdentidadeCpf({
      transactionId: id,
      operacaoDestaxa: 'PIX'
    }).ok, false);
  });

  await test('10. Falha no START limpa envelope (fonte + ALS finally)', () => {
    assert.ok(TEF_MANAGER.includes('runWithNativeHostIntent'));
    assert.ok(TEF_MANAGER.includes('INTENT_PURPOSE_CPF_COLETA'));
    assert.match(TEF_MANAGER, /coletarCpfPinpad[\s\S]{0,800}runWithNativeHostIntent/);
    assert.match(TEF_MANAGER, /finally \{\s*this\._emExecucao\.delete/);
  });

  await test('11. Retorno 99 mantém continuidade legítima (ciclo + CONTINUE)', async () => {
    const passos = [];
    const driver = {
      async iniciaTransacaoDestaxa() {
        passos.push('START');
        return { codigo: '99', saida: 'mensagem=AGUARDE' };
      },
      async continuaTransacaoDestaxa() {
        passos.push('CONTINUE');
        return { codigo: '00', saida: `informacao=${CPF_VALIDO}` };
      },
      async finalizaTransacaoDestaxa() {
        passos.push('FINALIZE');
        return { codigo: '00' };
      }
    };
    const r = await executarCicloCpf({}, {
      driver,
      permitirSimulacao: true,
      permitirExecucaoReal: true
    });
    assert.strictEqual(r.sucesso, true);
    assert.deepStrictEqual(passos, ['START', 'CONTINUE', 'FINALIZE']);
    assert.ok(TEF_MANAGER.includes('execucaoAutorizadaCpf'));
  });

  await test('12. Retorno 00 finaliza corretamente', async () => {
    const driver = {
      async iniciaTransacaoDestaxa() {
        return { codigo: '00', saida: `informacao=${CPF_VALIDO}` };
      },
      async continuaTransacaoDestaxa() {
        throw new Error('não deve continuar');
      },
      async finalizaTransacaoDestaxa({ confirmacao }) {
        assert.strictEqual(Number(confirmacao), 0);
        return { codigo: '00' };
      }
    };
    const r = await executarCicloCpf({}, { driver, permitirSimulacao: true });
    assert.strictEqual(r.sucesso, true);
    assert.strictEqual(r.cpf, CPF_VALIDO);
    assert.strictEqual(r.finalizaChamado, true);
  });

  await test('13. Cancelamento limpa a identidade (envelope finally + PDV)', () => {
    assert.ok(PDV.includes('btnCpfPinpadCancelar'));
    assert.ok(TEF_MANAGER.includes('_emExecucao.delete(transactionId)'));
    assert.ok(ehIdentidadeCpfColeta(mintIdentidadeCpfColeta()));
  });

  await test('14. Exceção/timeout não deixa execução órfã (finally _emExecucao)', () => {
    const idx = TEF_MANAGER.indexOf('async runWithNativeHostIntent');
    assert.ok(idx > 0);
    const trecho = TEF_MANAGER.slice(idx, idx + 2500);
    assert.ok(/finally\s*\{\s*this\._emExecucao\.delete\(transactionId\)/.test(trecho));
  });

  await test('15. Execuções concorrentes não compartilham identidade', () => {
    const a = mintIdentidadeCpfColeta();
    const b = mintIdentidadeCpfColeta();
    assert.notStrictEqual(a, b);
    assert.ok(ehIdentidadeCpfColeta(a) && ehIdentidadeCpfColeta(b));
  });

  await test('16. Nenhuma chamada CPF cria tef_transacoes', () => {
    assert.ok(TEF_MANAGER.includes('coletarCpfPinpad'));
    const trecho = TEF_MANAGER.slice(
      TEF_MANAGER.indexOf('async coletarCpfPinpad'),
      TEF_MANAGER.indexOf('async coletarCpfPinpad') + 2200
    );
    assert.ok(!/criarTransacao|insert.*tef_transacoes|INSERT INTO tef_transacoes/i.test(trecho));
    assert.ok(trecho.includes('INTENT_PURPOSE_CPF_COLETA'));
  });

  await test('17. Nenhum caminho CPF executa CRT ou PIX', () => {
    assert.ok(HOST_SRC.includes('operacaoCompativelComIdentidadeCpf'));
    assert.ok(HOST_SRC.includes('Permit/identidade CPF não autoriza')
      || HOST_SRC.includes('tefNativeHostIntentCpf'));
    assert.deepStrictEqual([...OPERACOES_REAIS_PERMITIDAS], ['CRT']);
    assert.ok(!OPERACOES_REAIS_PERMITIDAS.includes('CPF'));
  });

  await test('18. Contrato Novo Fluxo + F5 preservados (fonte)', () => {
    assert.ok(PDV.includes('solicitarCpfConsumidorManualPdv'));
    assert.ok(PDV.includes("e.key === 'F5'"));
    assert.ok(PDV.includes('/tef/cpf/coletar-pinpad'));
    assert.ok(PDV.includes('cpfPinpadConfirmacaoModal'));
    assert.ok(fs.existsSync(path.join(ROOT, 'tests/tef/destaxa-cpf02-ciclo-pinpad.test.js')));
    assert.ok(fs.existsSync(path.join(ROOT, 'tests/tef/destaxa-cpf07-solicitacao-operador.test.js')));
  });

  console.log(`\n=== Resultado CPF-09: ${ok} ok, ${falhas} falha(s) ===\n`);
  process.exit(falhas > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
