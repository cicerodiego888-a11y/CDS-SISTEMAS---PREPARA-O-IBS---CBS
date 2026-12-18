'use strict';

/**
 * DESTAXA-CPF-11 — armamento isolado do driver nativo para coleta CPF.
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
  mintCapabilityIdCpfColeta,
  montarCapabilityCpfColeta,
  capabilityCpfColetaAutoriza,
  operacaoCompativelComIdentidadeCpf
} = require('../../backend/services/tef/tefNativeHostIntentCpf');

const {
  ERROS,
  OPERACOES_REAIS_PERMITIDAS,
  OPERACOES_COLETA_PERMITIDAS,
  FINALIZACAO_CONFIRMAR,
  FINALIZACAO_CANCELAR
} = require('../../backend/services/tef/destaxa/destaxaConstantes');

const DestaxaTransacaoOrquestrador = require('../../backend/services/tef/destaxa/destaxaTransacaoOrquestrador');
const DestaxaNativeBridge = require('../../backend/services/tef/destaxa/DestaxaNativeBridge');
const { DestaxaNativeHostRuntime } = require('../../backend/services/tef/destaxa/DestaxaNativeHost');
const {
  OPERACOES_HOST,
  ESTADOS_BOOTSTRAP,
  ERROS_HOST
} = require('../../backend/services/tef/destaxa/destaxaNativeHostProtocolo');

const TEF_MANAGER = fs.readFileSync(path.join(ROOT, 'backend/services/tef/TefManager.js'), 'utf8');
const ADAPTER_SRC = fs.readFileSync(
  path.join(ROOT, 'backend/services/tef/adapters/DestaxaRealAdapter.js'),
  'utf8'
);
const ORQ_SRC = fs.readFileSync(
  path.join(ROOT, 'backend/services/tef/destaxa/destaxaTransacaoOrquestrador.js'),
  'utf8'
);
const BRIDGE_SRC = fs.readFileSync(
  path.join(ROOT, 'backend/services/tef/destaxa/DestaxaNativeBridge.js'),
  'utf8'
);
const HOST_SRC = fs.readFileSync(
  path.join(ROOT, 'backend/services/tef/destaxa/DestaxaNativeHost.js'),
  'utf8'
);
const PROTO_SRC = fs.readFileSync(
  path.join(ROOT, 'backend/services/tef/destaxa/destaxaNativeHostProtocolo.js'),
  'utf8'
);

const CPF_SAIDA = 'informacao=52998224725';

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

function driverNativoFake(passos = {}) {
  const fila = Array.isArray(passos.iniciaContinua) ? [...passos.iniciaContinua] : [
    { codigo: '00', saida: CPF_SAIDA }
  ];
  let finaliza = passos.finaliza || { codigo: '00', saida: '' };
  return {
    nome: 'native',
    iniciaTransacaoDestaxa() {
      const s = fila.shift() || { codigo: 'FF', saida: '' };
      return s;
    },
    continuaTransacaoDestaxa() {
      const s = fila.shift() || { codigo: 'FF', saida: '' };
      return s;
    },
    finalizaTransacaoDestaxa() {
      return finaliza;
    }
  };
}

function orquestradorComCpfArmado(transactionId) {
  const orq = new DestaxaTransacaoOrquestrador({
    driver: driverNativoFake(),
    permitirTransacaoReal: false
  });
  const cap = orq.definirCapabilityCpfColeta({
    transactionId,
    capabilityId: mintCapabilityIdCpfColeta()
  });
  assert.strictEqual(cap.ok, true);
  return orq;
}

function novoHostComBridgeOrq() {
  const orq = new DestaxaTransacaoOrquestrador({
    driver: null,
    permitirTransacaoReal: false
  });
  const bridge = {
    getTransacaoContexto: () => orq.getContexto(),
    getOrquestradorTransacao: () => orq,
    habilitarColetaCpfAdministrativa: (op) => {
      const id = op.transactionId;
      if (!ehIdentidadeCpfColeta(id)) {
        return { sucesso: false, codigo: 'DESTAXA_CPF_IDENTIDADE_INVALIDA' };
      }
      orq.definirDriver(driverNativoFake());
      const inst = orq.definirCapabilityCpfColeta({
        transactionId: id,
        capabilityId: op.capabilityId || mintCapabilityIdCpfColeta()
      });
      if (!inst.ok) return { sucesso: false, codigo: inst.codigo, mensagem: inst.mensagem };
      return {
        sucesso: true,
        modo: 'cpf_coleta',
        transactionId: id,
        capabilityId: inst.capability.capabilityId,
        permitirTransacaoReal: false
      };
    },
    desarmarColetaCpfAdministrativa: (op) => {
      const cap = orq.obterCapabilityCpfColeta();
      if (!cap) return { sucesso: true, jaLimpo: true };
      if (op.transactionId && String(cap.transactionId) !== String(op.transactionId)) {
        return { sucesso: false, codigo: 'DESTAXA_CPF_CAPABILITY_MISMATCH' };
      }
      orq.limparCapabilityCpfColeta();
      if (!orq.temPermissaoTransacaoReal()) orq.definirDriver(null);
      return { sucesso: true };
    },
    habilitarTransacaoReal: () => {
      orq.definirDriver(driverNativoFake());
      orq.definirPermissaoTransacaoReal(true);
      return { sucesso: true };
    },
    iniciarTransacaoDestaxa: (op, campos, opts) => orq.iniciarTransacao(op, campos || {}, opts || {}),
    continuarTransacaoDestaxa: (r) => orq.continuarTransacao(r || {}),
    finalizarTransacaoDestaxa: (c) => orq.finalizarTransacao(c),
    isLoaded: () => true,
    getDiagnostics: () => ({ dllLoaded: true }),
    unload: () => {
      orq.limparCapabilityCpfColeta();
      orq.definirPermissaoTransacaoReal(false);
      orq.definirDriver(null);
    }
  };
  const host = new DestaxaNativeHostRuntime({
    bridge,
    modoTeste: true,
    reconciliationPublicKey: crypto.generateKeyPairSync('ed25519').publicKey
      .export({ format: 'der', type: 'spki' }).toString('base64'),
    hostSessionId: 'sessao-cpf11',
    encerrarProcesso: () => {}
  });
  return { host, orq, bridge };
}

async function main() {
  console.log('\n=== DESTAXA-CPF-11 — armamento isolado coleta CPF ===\n');

  await test('1. CPF com permit/capability válida arma driver de coleta', () => {
    const id = mintIdentidadeCpfColeta();
    const { host, orq } = novoHostComBridgeOrq();
    host._securityBootstrapState = ESTADOS_BOOTSTRAP.VALIDATED;
    host._securityBootstrapIssuedAt = Date.now();
    host._blockedFinancialIdentities = new Map();

    const arm = host._executarNativa({
      operation: OPERACOES_HOST.ENABLE_CPF_COLETA,
      transactionId: id,
      payload: { transactionId: id, capabilityId: mintCapabilityIdCpfColeta() },
      requestId: 'r1'
    });
    assert.strictEqual(arm.sucesso, true);
    assert.strictEqual(arm.modo, 'cpf_coleta');
    assert.ok(orq.obterCapabilityCpfColeta());
    assert.strictEqual(orq.temPermissaoTransacaoReal(), false);

    host._securityPermit = {
      permitId: 'p-cpf-1',
      operation: OPERACOES_HOST.TX_START,
      transactionId: id
    };
    host._autorizarOperacaoTransacional({
      operation: OPERACOES_HOST.TX_START,
      transactionId: id,
      payload: { operacao: 'CPF' }
    });
    assert.strictEqual(host._securityPermit, null);

    const r = orq.iniciarTransacao('CPF', { coleta_pinpad_formato: '1' }, { transactionId: id });
    assert.notStrictEqual(r.codigo, ERROS.DESTAXA_TRANSACAO_REAL_BLOQUEADA);
    assert.ok(r.sucesso === true || r.codigo === '00' || r.requerContinuacao);
  });

  await test('2. CPF sem capability continua bloqueado (sem ENABLE_CPF_COLETA)', () => {
    const id = mintIdentidadeCpfColeta();
    const orq = new DestaxaTransacaoOrquestrador({
      driver: driverNativoFake(),
      permitirTransacaoReal: false
    });
    const r = orq.iniciarTransacao('CPF', { coleta_pinpad_formato: '1' }, { transactionId: id });
    assert.strictEqual(r.sucesso, false);
    assert.strictEqual(r.codigo, ERROS.DESTAXA_TRANSACAO_REAL_BLOQUEADA);
  });

  await test('3. CPF com identidade incorreta é bloqueado', () => {
    const orq = orquestradorComCpfArmado(mintIdentidadeCpfColeta());
    const r = orq.iniciarTransacao('CPF', {}, { transactionId: 'tx-financeira-xyz' });
    assert.strictEqual(r.sucesso, false);
    assert.strictEqual(r.codigo, ERROS.DESTAXA_TRANSACAO_REAL_BLOQUEADA);

    const av = capabilityCpfColetaAutoriza({
      capability: orq.obterCapabilityCpfColeta(),
      transactionId: 'tx-financeira-xyz',
      operacao: 'CPF'
    });
    assert.strictEqual(av.ok, false);
  });

  await test('4. CPF com opcode diferente é bloqueado pela capability', () => {
    const id = mintIdentidadeCpfColeta();
    const orq = orquestradorComCpfArmado(id);
    const crt = orq.iniciarTransacao('CRT', { valor: '1,00' }, { transactionId: id });
    assert.strictEqual(crt.sucesso, false);
    // Sem ENABLE_REAL: bloqueio por permissão financeira, não por capability CPF
    assert.ok(
      crt.codigo === ERROS.DESTAXA_TRANSACAO_REAL_BLOQUEADA
      || crt.codigo === ERROS.DESTAXA_REAL_TRANSACTION_DISABLED
      || crt.codigo === ERROS.DESTAXA_OPERACAO_NAO_PERMITIDA
    );
    const iso = operacaoCompativelComIdentidadeCpf({
      transactionId: id,
      operacaoDestaxa: 'CRT',
      purpose: INTENT_PURPOSE_CPF_COLETA
    });
    assert.strictEqual(iso.ok, false);
  });

  await test('5. CPF com blockedIdentities permanece bloqueado no Host', () => {
    const id = mintIdentidadeCpfColeta();
    const { host } = novoHostComBridgeOrq();
    host._securityBootstrapState = ESTADOS_BOOTSTRAP.VALIDATED;
    host._blockedFinancialIdentities = new Map([['pendente-fin', { id: 'pendente-fin' }]]);
    host._securityPermit = {
      permitId: 'p-cpf-block',
      operation: OPERACOES_HOST.TX_START,
      transactionId: id
    };
    let erro = null;
    try {
      host._autorizarOperacaoTransacional({
        operation: OPERACOES_HOST.TX_START,
        transactionId: id,
        payload: { operacao: 'CPF' }
      });
    } catch (e) {
      erro = e;
    }
    assert.ok(erro);
    assert.strictEqual(
      erro.code || erro.codigo,
      ERROS_HOST.HOST_SECURITY_OPERATION_BLOCKED
    );
  });

  await test('6. Capability CPF não autoriza CRT', () => {
    const id = mintIdentidadeCpfColeta();
    const orq = orquestradorComCpfArmado(id);
    // Mesmo com gate ON simulado via permitirTransacaoReal sem gate env — CRT ainda exige gate
    orq.definirPermissaoTransacaoReal(true);
    const r = orq.iniciarTransacao('CRT', { valor: '10,00' }, { transactionId: id });
    // Capability CPF não entra no ramo financeiro; gate env tipicamente OFF → DISABLED ou BLOQUEADA
    assert.strictEqual(r.sucesso, false);
    assert.notStrictEqual(r.codigo, '00');
    assert.strictEqual(
      capabilityCpfColetaAutoriza({
        capability: orq.obterCapabilityCpfColeta(),
        transactionId: id,
        operacao: 'CRT'
      }).ok,
      false
    );
  });

  await test('7. Capability CPF não autoriza PIX', () => {
    const id = mintIdentidadeCpfColeta();
    const orq = orquestradorComCpfArmado(id);
    const r = orq.iniciarTransacao('PIX', { valor: '1,00' }, { transactionId: id });
    assert.strictEqual(r.sucesso, false);
    assert.strictEqual(
      capabilityCpfColetaAutoriza({
        capability: orq.obterCapabilityCpfColeta(),
        transactionId: id,
        operacao: 'PIX'
      }).ok,
      false
    );
  });

  await test('8. CRT autorizado continua usando ENABLE_REAL normal', () => {
    assert.ok(BRIDGE_SRC.includes('habilitarTransacaoReal'));
    assert.ok(BRIDGE_SRC.includes('definirPermissaoTransacaoReal(true)'));
    assert.ok(BRIDGE_SRC.includes('habilitarColetaCpfAdministrativa'));
    assert.ok(!BRIDGE_SRC.includes('definirPermissaoTransacaoReal(true);\n    this._orquestrador.definirCapabilityCpfColeta'));

    const orq = new DestaxaTransacaoOrquestrador({
      driver: driverNativoFake({
        iniciaContinua: [{ codigo: '00', saida: 'transacao_nsu=1' }],
        finaliza: { codigo: '00', saida: '' }
      }),
      permitirTransacaoReal: true
    });
    // Sem capability CPF: CRT segue caminho financeiro (gate pode bloquear — não usa capability)
    assert.strictEqual(orq.obterCapabilityCpfColeta(), null);
    assert.strictEqual(orq.temPermissaoTransacaoReal(), true);
    assert.ok(PROTO_SRC.includes('ENABLE_REAL'));
    assert.ok(PROTO_SRC.includes('ENABLE_CPF_COLETA'));
    assert.notStrictEqual(OPERACOES_HOST.ENABLE_REAL, OPERACOES_HOST.ENABLE_CPF_COLETA);
  });

  await test('9. Finalização limpa capability CPF', () => {
    const id = mintIdentidadeCpfColeta();
    const orq = orquestradorComCpfArmado(id);
    const ini = orq.iniciarTransacao('CPF', { coleta_pinpad_formato: '1' }, { transactionId: id });
    assert.ok(ini.sucesso !== false || ini.codigo === '00');
    const fin = orq.finalizarTransacao(FINALIZACAO_CONFIRMAR);
    assert.ok(fin);
    assert.strictEqual(orq.obterCapabilityCpfColeta(), null);
  });

  await test('10. Cancelamento limpa capability CPF', () => {
    const id = mintIdentidadeCpfColeta();
    const orq = orquestradorComCpfArmado(id);
    orq.iniciarTransacao('CPF', { coleta_pinpad_formato: '1' }, { transactionId: id });
    orq.finalizarTransacao(FINALIZACAO_CANCELAR);
    assert.strictEqual(orq.obterCapabilityCpfColeta(), null);
  });

  await test('11. Timeout / disarm explícito limpa capability CPF', () => {
    const id = mintIdentidadeCpfColeta();
    const { bridge, orq } = novoHostComBridgeOrq();
    bridge.habilitarColetaCpfAdministrativa({
      transactionId: id,
      capabilityId: mintCapabilityIdCpfColeta()
    });
    assert.ok(orq.obterCapabilityCpfColeta());
    // Simula finally do adapter após timeout
    bridge.desarmarColetaCpfAdministrativa({ transactionId: id });
    assert.strictEqual(orq.obterCapabilityCpfColeta(), null);
    assert.ok(ADAPTER_SRC.includes('desarmarColetaCpfAdministrativa'));
    assert.ok(/finally\s*\{[\s\S]*desarmarColetaCpfAdministrativa/.test(ADAPTER_SRC));
  });

  await test('12. Exceção limpa capability CPF (finalize catch + adapter finally)', () => {
    const id = mintIdentidadeCpfColeta();
    const orq = new DestaxaTransacaoOrquestrador({
      driver: {
        nome: 'native',
        iniciaTransacaoDestaxa: () => ({ codigo: '00', saida: CPF_SAIDA }),
        continuaTransacaoDestaxa: () => ({ codigo: '00', saida: '' }),
        finalizaTransacaoDestaxa: () => {
          throw new Error('falha-simulada-finalize');
        }
      },
      permitirTransacaoReal: false
    });
    orq.definirCapabilityCpfColeta({
      transactionId: id,
      capabilityId: mintCapabilityIdCpfColeta()
    });
    orq.iniciarTransacao('CPF', { coleta_pinpad_formato: '1' }, { transactionId: id });
    orq.finalizarTransacao(FINALIZACAO_CONFIRMAR);
    assert.strictEqual(orq.obterCapabilityCpfColeta(), null);
    assert.ok(ORQ_SRC.includes('_limparCapabilityCpfSeContexto'));
  });

  await test('13. Concorrência não compartilha capability', () => {
    const a = mintIdentidadeCpfColeta();
    const b = mintIdentidadeCpfColeta();
    const orq = new DestaxaTransacaoOrquestrador({ driver: driverNativoFake() });
    assert.strictEqual(orq.definirCapabilityCpfColeta({ transactionId: a }).ok, true);
    const segunda = orq.definirCapabilityCpfColeta({ transactionId: b });
    assert.strictEqual(segunda.ok, false);
    assert.strictEqual(segunda.codigo, 'DESTAXA_CPF_CAPABILITY_EM_USO');
    assert.strictEqual(orq.obterCapabilityCpfColeta().transactionId, a);
  });

  await test('14. Nenhuma linha financeira é criada para CPF', () => {
    assert.ok(!OPERACOES_REAIS_PERMITIDAS.includes('CPF'));
    assert.deepStrictEqual([...OPERACOES_COLETA_PERMITIDAS], ['CPF']);
    assert.ok(ADAPTER_SRC.includes('geraNsuFinanceiro: false'));
    assert.ok(ADAPTER_SRC.includes('geraPagamento: false'));
    assert.ok(ADAPTER_SRC.includes('pagamentoCriado: false'));
    const trecho = ADAPTER_SRC.slice(
      ADAPTER_SRC.indexOf('async coletarCpfPinpad'),
      ADAPTER_SRC.indexOf('async coletarCpfPinpad') + 4500
    );
    assert.ok(!/INSERT INTO tef_transacoes|criarTransacao\(/i.test(trecho));
    assert.ok(trecho.includes('habilitarColetaCpfAdministrativa'));
  });

  await test('15. Nenhuma regressão estrutural CPF-02…10 (fontes)', () => {
    assert.ok(fs.existsSync(path.join(ROOT, 'tests/tef/destaxa-cpf02-ciclo-pinpad.test.js')));
    assert.ok(fs.existsSync(path.join(ROOT, 'tests/tef/destaxa-cpf04-consumidor-config-fiscal.test.js')));
    assert.ok(fs.existsSync(path.join(ROOT, 'tests/tef/destaxa-cpf07-solicitacao-operador.test.js')));
    assert.ok(fs.existsSync(path.join(ROOT, 'tests/tef/destaxa-cpf09-permit-nao-financeiro.test.js')));
    assert.ok(fs.existsSync(path.join(ROOT, 'docs/homologacao/tef/DESTAXA-CPF-10/RELATORIO-DIAGNOSTICO.md')));
    assert.ok(TEF_MANAGER.includes('INTENT_PURPOSE_CPF_COLETA'));
    assert.ok(TEF_MANAGER.includes('runWithNativeHostIntent'));
    assert.ok(HOST_SRC.includes('ENABLE_CPF_COLETA'));
    assert.ok(HOST_SRC.includes('DISARM_CPF_COLETA'));
  });

  await test('16. Nenhuma regressão 51.19/51.20 (atalhos bootstrap preservados)', () => {
    assert.ok(TEF_MANAGER.includes('TEF-DESTAXA-51.20'));
    assert.ok(TEF_MANAGER.includes('TEF-DESTAXA-51.41'));
    assert.ok(TEF_MANAGER.includes('intentCicloAutomaticoContinue'));
    assert.ok(TEF_MANAGER.includes('intentCicloAutomaticoFinalize'));
    assert.ok(fs.existsSync(path.join(ROOT, 'tests/tef/tef-destaxa-51-19-host-security-continue.test.js')));
  });

  await test('extra. Bridge in-process não seta ENABLE_REAL no armamento CPF', () => {
    const bridge = new DestaxaNativeBridge({});
    const id = mintIdentidadeCpfColeta();
    bridge._orquestrador.definirDriver(driverNativoFake());
    const arm = bridge.habilitarColetaCpfAdministrativa({
      transactionId: id,
      capabilityId: mintCapabilityIdCpfColeta(),
      permitirDriverExistente: true
    });
    assert.strictEqual(arm.sucesso, true);
    assert.strictEqual(bridge.getOrquestradorTransacao().temPermissaoTransacaoReal(), false);
    const disarm = bridge.desarmarColetaCpfAdministrativa({ transactionId: id });
    assert.strictEqual(disarm.sucesso, true);
    assert.strictEqual(bridge.getOrquestradorTransacao().obterCapabilityCpfColeta(), null);

    const cap = montarCapabilityCpfColeta({ transactionId: id });
    assert.ok(cap);
    assert.strictEqual(cap.purpose, INTENT_PURPOSE_CPF_COLETA);
    assert.deepStrictEqual([...OPERACOES_TX_CPF], ['TX_START', 'TX_CONTINUE', 'TX_FINALIZE']);
  });

  await test('extra. Adapter garante LOAD+INIT_CLIENT antes do armamento CPF', () => {
    assert.ok(ADAPTER_SRC.includes('_garantirDllEClientParaColetaCpf'));
    assert.ok(ADAPTER_SRC.includes('iniciarClient(this.config)'));
    const trecho = ADAPTER_SRC.slice(
      ADAPTER_SRC.indexOf('async coletarCpfPinpad'),
      ADAPTER_SRC.indexOf('async coletarCpfPinpad') + 5500
    );
    assert.ok(trecho.includes('_garantirDllEClientParaColetaCpf'));
    assert.ok(trecho.indexOf('_garantirDllEClientParaColetaCpf')
      < trecho.indexOf('habilitarColetaCpfAdministrativa({'));
  });

  console.log(`\n=== Resultado CPF-11: ${ok} ok, ${falhas} falha(s) ===\n`);
  process.exit(falhas > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
