'use strict';
process.chdir(__dirname);
process.env.CDS_TEST_ISOLAR_BANCO = '1';

const DestaxaRealAdapter = require('./backend/services/tef/adapters/DestaxaRealAdapter');
const { ERROS } = require('./backend/services/tef/destaxa/destaxaConstantes');

function criarDetectorFake(pinpad = {}) {
  return {
    detectarVsPagueClient() {
      return { encontrado: true, executando: true, responding: true, pid: '1', _cache: true };
    },
    detectarGertecPPC930() {
      return {
        detectado: true,
        estado: 'DETECTADO',
        porta: 'COM3',
        modelo: 'Gertec PPC930',
        usb: true,
        ...pinpad
      };
    },
    verificarPortaComPresente(porta) {
      return {
        presente: String(porta || '').toUpperCase() === 'COM3',
        origem: 'teste',
        portas: [{ porta: 'COM3' }]
      };
    }
  };
}

async function run(nome, pinpad) {
  const adapter = new DestaxaRealAdapter({
    modo: 'real',
    config: { provedor: 'destaxa', ambiente: 'homologacao' }
  });
  adapter._sdkDetectorInjetado = criarDetectorFake(pinpad);
  adapter._configServiceInjetado = {
    obterConfiguracao: async () => ({
      tefProvedor: 'destaxa',
      pinpadHabilitado: true,
      portaCom: 'COM3'
    }),
    validarConfiguracao: () => ({ valida: true, pendencias: [] })
  };
  adapter.bridge = {
    isLoaded: async () => true,
    load: async () => ({ sucesso: true }),
    getDiagnostics: async () => ({
      dllLoaded: true,
      exportsValid: true,
      exports: {
        iniciaClientDestaxa: true,
        iniciaTransacaoDestaxa: true,
        continuaTransacaoDestaxa: true,
        finalizaTransacaoDestaxa: true
      },
      clientInitialized: true,
      clientResultCode: '00',
      estado: 'CLIENT_INITIALIZED',
      dllPath: 'x'
    }),
    iniciarClient: async () => ({ sucesso: true }),
    client: { getEstado: () => ({ estado: 'READY', pid: 1 }) }
  };
  Object.setPrototypeOf(adapter.bridge, require('./backend/services/tef/destaxa/DestaxaHostBridge').prototype);
  // Avoid instanceof DestaxaHostBridge issues — force path without host checks if needed
  const r = await adapter.prepararAutorizacao({ tipo: 'debito', valor: 1 });
  console.log(JSON.stringify({
    nome,
    pronto: r.pronto,
    codigo: r.resposta?.codigo || null,
    mensagem: r.resposta?.mensagem || null,
    esperadoAusente: ERROS.DESTAXA_PINPAD_NAO_DETECTADO
  }));
}

(async () => {
  await run('ausente', { detectado: false, porta: null });
  await run('divergente', { detectado: true, porta: 'COM4' });
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
