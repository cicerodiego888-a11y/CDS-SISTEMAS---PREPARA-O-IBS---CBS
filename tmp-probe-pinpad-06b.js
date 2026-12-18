'use strict';
process.chdir(__dirname);
process.env.CDS_TEST_ISOLAR_BANCO = '1';

const assert = require('node:assert/strict');
const DestaxaRealAdapter = require('./backend/services/tef/adapters/DestaxaRealAdapter');
const DestaxaNativeBridge = require('./backend/services/tef/destaxa/DestaxaNativeBridge');
const { ERROS } = require('./backend/services/tef/destaxa/destaxaConstantes');
const { EXPORTS_OBRIGATORIOS } = require('./backend/services/tef/destaxa/destaxaConstantes');

function criarLoaderFake() {
  const contadores = { inicia: 0, continua: 0, finaliza: 0, client: 0 };
  return {
    contadores,
    carregar() {
      return {
        sucesso: true,
        path: 'fake.dll',
        exports: Object.fromEntries(EXPORTS_OBRIGATORIOS.map((n) => [n, true]))
      };
    },
    getExports() {
      return Object.fromEntries(EXPORTS_OBRIGATORIOS.map((n) => [n, () => {}]));
    },
    isLoaded() { return true; }
  };
}

function criarConfigServiceFake() {
  return {
    async obterConfiguracao() {
      return { tefProvedor: 'destaxa', pinpadHabilitado: 'true', portaCom: 'COM3' };
    },
    validarConfiguracao() { return { valida: true, pendencias: [] }; }
  };
}

function criarDetectorFake(pinpad = {}) {
  return {
    detectarVsPagueClient() {
      return { detectado: true, executando: true, responding: true, pid: 1234, _cache: true };
    },
    detectarGertecPPC930() {
      return {
        detectado: true, estado: 'DETECTADO', porta: 'COM3',
        modelo: 'Gertec PPC930', usb: true, ...pinpad
      };
    },
    verificarPortaComPresente() {
      return { presente: true, origem: 'teste', portas: [{ porta: 'COM3' }] };
    }
  };
}

async function main() {
  const cases = [
    ['ausente', { pinpad: { detectado: false, porta: null } }],
    ['divergente', { pinpad: { porta: 'COM4' } }]
  ];
  for (const [nome, det] of cases) {
    const adapter = new DestaxaRealAdapter(
      { provedor: 'destaxa', ambiente: 'homologacao' },
      {
        nativeLoader: criarLoaderFake(),
        resolver: { resolverDll: () => ({ sucesso: true, dllPath: 'x' }) },
        configService: criarConfigServiceFake(),
        sdkDetector: criarDetectorFake(det.pinpad),
        executionMode: 'in-process'
      }
    );
    const r = await adapter.autorizarPagamento({ tipo: 'cartao_debito', valor: 1 });
    console.log(nome, {
      codigo: r.codigo,
      mensagem: r.mensagem,
      transactionAttempted: r.transactionAttempted,
      match: r.codigo === ERROS.DESTAXA_PINPAD_NAO_DETECTADO
    });
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
