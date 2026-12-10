'use strict';

/**
 * TEF-28 — fluxo PDV → /tef/pagar → adapter com gate OFF.
 * Garante: flags de confirmação/slot não são descartados; sessão inativa
 * não cai no gate genérico; permits tipados por modalidade.
 * Sem DLL financeira.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { describe, it, before, after, beforeEach } = require('node:test');

const DestaxaRealAdapter = require('../../backend/services/tef/adapters/DestaxaRealAdapter');
const {
  OPERACOES,
  ERROS,
  REAL_TRANSACTION_ENV,
  EXPORTS_OBRIGATORIOS,
  ESTADOS,
  transacaoRealHabilitada
} = require('../../backend/services/tef/destaxa/destaxaConstantes');
const tef28 = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');

const ROOT = path.resolve(__dirname, '../..');
const ROTA_TEF = path.join(ROOT, 'backend/rotas/tef.js');
const PDV_JS = path.join(ROOT, 'frontend/pdv/js/pdv.js');
const PDV_TEF28 = path.join(ROOT, 'frontend/pdv/js/pdvTef28Homologacao.js');

const LEDGER_TESTE = path.join(
  os.tmpdir(),
  `cds-tef28-fluxo-pdv-${process.pid}-${Date.now()}.json`
);

function criarBridgeArmadilha() {
  const chamadas = [];
  const exportsDll = Object.fromEntries(EXPORTS_OBRIGATORIOS.map((n) => [n, true]));
  const proxy = new Proxy({}, {
    get(_t, prop) {
      if (prop === 'then') return undefined;
      if (prop === 'isLoaded') return async () => true;
      if (prop === 'load') return async () => ({ sucesso: true });
      if (prop === 'getDiagnostics') {
        return async () => ({
          dllLoaded: true,
          exportsValid: true,
          exports: exportsDll,
          dllPath: 'memoria://libdll-integracao-tef.dll',
          clientInitialized: true,
          estado: ESTADOS.CLIENT_INITIALIZED,
          clientResultCode: '00'
        });
      }
      return (...args) => {
        chamadas.push({ metodo: String(prop), args });
        throw new Error(`bridge.${String(prop)} não deve ser chamado`);
      };
    }
  });
  return { proxy, chamadas };
}

function criarAdapter() {
  const armadilha = criarBridgeArmadilha();
  const adapter = new DestaxaRealAdapter(
    { provedor: 'destaxa', ambiente: 'homologacao' },
    {
      bridge: armadilha.proxy,
      sdkDetector: {
        detectarVsPagueClient: () => ({ detectado: true, executando: true, responding: true, pid: 1 }),
        detectarGertecPPC930: () => ({ detectado: true, porta: 'COM3', modelo: 'PPC930' })
      },
      configService: {
        obterConfiguracao: async () => ({
          tefProvedor: 'destaxa',
          portaCom: 'COM3',
          pinpadHabilitado: true,
          pinpadCodigo: 'PPC930'
        }),
        validarConfiguracao: () => ({ valida: true, pendencias: [] })
      }
    }
  );
  return { adapter, armadilha };
}

describe('TEF-28 fluxo ativação/vínculo — evidência estática PDV/rota', () => {
  it('POST /tef/pagar encaminha confirmacao_manual_operador e slot_id ao iniciarPagamento', () => {
    const fonte = fs.readFileSync(ROTA_TEF, 'utf8');
    assert.match(fonte, /confirmacao_manual_operador/);
    assert.match(fonte, /slot_id/);
    assert.match(fonte, /tef28_slot_id/);
    assert.match(
      fonte,
      /confirmacao_manual_operador:\s*confirmacao_manual_operador\s*===\s*true/
    );
    assert.match(fonte, /slot_id:\s*slot_id\s*\|\|\s*tef28_slot_id/);
    // Não descartar silenciosamente os campos do body
    const trechoPagar = fonte.slice(
      fonte.indexOf("router.post('/pagar'"),
      fonte.indexOf("router.post('/continuar'")
    );
    assert.match(trechoPagar, /confirmacao_manual_operador/);
    assert.match(trechoPagar, /iniciarPagamento\(\{/);
  });

  it('PDV propaga flags TEF-28 no body de /tef/pagar e bloqueia sessão inativa', () => {
    const pdv = fs.readFileSync(PDV_JS, 'utf8');
    const helper = fs.readFileSync(PDV_TEF28, 'utf8');

    assert.match(pdv, /prepararPagamentoHomologacaoTef28/);
    assert.match(pdv, /\.\.\.flagsTef28/);
    assert.match(pdv, /confirmacao_manual_operador:\s*true/);
    assert.match(pdv, /tef28_slot_id:\s*prep28\.slot_id/);

    assert.match(helper, /TEF28_SESSAO_INATIVA/);
    assert.match(helper, /TEF27-DEBITO/);
    assert.match(helper, /TEF27-CREDITO/);
    assert.match(helper, /TEF27-PIX/);
    assert.match(helper, /vincular-venda/);
    assert.match(helper, /confirmacao_manual_operador:\s*true/);
    // Gate OFF + R$1 sem sessão ativa: não silenciar com usarTef28:false
    assert.match(helper, /Sessão TEF-28 inativa\/expirada/);
  });

  it('PDV confirma TEF-28 antes de abrir modal/SSE e marcarEnviado', () => {
    const pdv = fs.readFileSync(PDV_JS, 'utf8');
    const trecho = pdv.slice(
      pdv.indexOf('async function processarPagamentoTEF'),
      pdv.indexOf('envioIniciado = true')
    );
    const idxPrep = trecho.indexOf('prepararPagamentoHomologacaoTef28');
    const idxModal = trecho.indexOf('ModalTef.iniciar');
    const idxMarcar = trecho.indexOf('marcarEnviado');
    assert.ok(idxPrep >= 0 && idxModal >= 0 && idxMarcar >= 0);
    assert.ok(idxPrep < idxModal, 'confirmação TEF-28 deve preceder ModalTef.iniciar');
    assert.ok(idxPrep < idxMarcar, 'confirmação TEF-28 deve preceder marcarEnviado');
  });
});

describe('TEF-28 fluxo — três meios com gate OFF e vínculo correto', () => {
  const frase = tef28.FRASE_CONFIRMACAO_ATIVACAO;

  before(() => {
    process.env[REAL_TRANSACTION_ENV] = '0';
    tef28.configurarCaminhoLedgerParaTeste(LEDGER_TESTE);
  });

  after(() => {
    tef28.limparCaminhoLedgerDeTeste();
    try { fs.unlinkSync(LEDGER_TESTE); } catch (_) { /* ignore */ }
    try { fs.unlinkSync(`${LEDGER_TESTE}.lock`); } catch (_) { /* ignore */ }
  });

  beforeEach(() => {
    try { fs.unlinkSync(LEDGER_TESTE); } catch (_) { /* ignore */ }
    try { fs.unlinkSync(`${LEDGER_TESTE}.lock`); } catch (_) { /* ignore */ }
    process.env[REAL_TRANSACTION_ENV] = '0';
    // Fail-closed: ledger ausente exige inicialização legítima (não só ativar).
    const auth = tef28.emitirAutorizacaoInternaInicializacaoLedgerTef28();
    const ini = tef28.inicializarLedgerTef28Legitimo({
      autorizacaoInterna: auth,
      confirmacao_operador: true,
      frase_confirmacao: frase,
      usuarioId: 1,
      usuarioNome: 'tester-fluxo-pdv'
    });
    assert.strictEqual(ini.ok, true, ini.mensagem || ini.codigo);
  });

  function vincular(slotId, vendaId) {
    const out = tef28.vincularVendaAoSlotTef28({
      slot_id: slotId,
      venda_id: vendaId,
      confirmacao_manual_operador: true
    });
    assert.strictEqual(out.ok, true, out.mensagem || out.codigo);
    assert.strictEqual(out.slot.estado, 'PRONTO_PAGAMENTO');
    assert.strictEqual(out.slot.fases.PAGAMENTO.status, 'ISSUED');
  }

  const casos = [
    {
      nome: 'débito',
      tipo: 'debito',
      slot: 'TEF27-DEBITO',
      venda: 9501,
      operacao: OPERACOES.CRT,
      modalidade: 'cartao_debito'
    },
    {
      nome: 'crédito',
      tipo: 'credito',
      slot: 'TEF27-CREDITO',
      venda: 9502,
      operacao: OPERACOES.CRT,
      modalidade: 'cartao_credito'
    },
    {
      nome: 'PIX',
      tipo: 'pix_tef',
      slot: 'TEF27-PIX',
      venda: 9503,
      operacao: OPERACOES.PIX,
      modalidade: 'pix'
    }
  ];

  for (const c of casos) {
    it(`${c.nome}: sessão+slot+permit ISSUED+venda+confirmação → pronto sem gate ON`, async () => {
      assert.strictEqual(transacaoRealHabilitada(), false);
      vincular(c.slot, c.venda);

      const { adapter, armadilha } = criarAdapter();

      // Sem confirmação: bloqueia mesmo com permit ISSUED
      const semConf = await adapter.prepararAutorizacao({
        tipo: c.tipo,
        valor: 1,
        venda_id: c.venda,
        slot_id: c.slot
      });
      assert.strictEqual(semConf.pronto, false);
      assert.strictEqual(semConf.resposta.codigo, 'TEF28_CONFIRMACAO_MANUAL_OBRIGATORIA');

      // Com flags que a rota agora encaminha
      const ok = await adapter.prepararAutorizacao({
        tipo: c.tipo,
        valor: 1,
        venda_id: c.venda,
        slot_id: c.slot,
        tef28_slot_id: c.slot,
        confirmacao_manual_operador: true
      });
      assert.strictEqual(ok.pronto, true, ok.resposta && ok.resposta.mensagem);
      assert.strictEqual(ok.tef28.slotId, c.slot);
      assert.strictEqual(ok.tef28.vendaId, c.venda);
      assert.strictEqual(ok.tef28.operacao, c.operacao);
      assert.strictEqual(ok.tef28.modalidade, c.modalidade);
      assert.strictEqual(ok.contexto.operacao, c.operacao);
      assert.ok(!armadilha.chamadas.some((x) => /iniciarTransacao|habilitarTransacao/i.test(x.metodo)));
    });
  }

  it('sem vínculo (AGUARDANDO) não libera mesmo com confirmação — evita falso “caminho pronto”', async () => {
    const { adapter } = criarAdapter();
    const prep = await adapter.prepararAutorizacao({
      tipo: 'debito',
      valor: 1,
      venda_id: 9601,
      slot_id: 'TEF27-DEBITO',
      confirmacao_manual_operador: true
    });
    assert.strictEqual(prep.pronto, false);
    assert.notStrictEqual(prep.resposta.codigo, undefined);
    // Sem permit tipado: gate message ou TEF28_PERMIT_AUSENTE — nunca “pronto”
    assert.ok(
      prep.resposta.codigo === 'TEF28_PERMIT_AUSENTE'
      || prep.resposta.codigo === ERROS.DESTAXA_REAL_TRANSACTION_DISABLED
    );
  });

  it('reativação após EXPIRADA recria 3 slots ISSUED AGUARDANDO_VINCULO', () => {
    tef28.encerrarSessaoTef28({ confirmacao_operador: true });
    // Força expiração simulada: encerrar já revoga; reativar cria novos
    const ativ = tef28.ativarSessaoTef28({
      confirmacao_operador: true,
      frase_confirmacao: frase
    });
    assert.strictEqual(ativ.ok, true);
    const snap = tef28.inspecionarSessaoTef28();
    assert.strictEqual(snap.sessao.ativa, true);
    for (const id of ['TEF27-DEBITO', 'TEF27-CREDITO', 'TEF27-PIX']) {
      const s = snap.sessao.slots[id];
      assert.ok(s, id);
      assert.strictEqual(s.estado, 'AGUARDANDO_VINCULO');
      assert.strictEqual(s.fases.PAGAMENTO.status, 'ISSUED');
      assert.strictEqual(s.vendaId, null);
    }
    assert.strictEqual(snap.sessao.slots['TEF27-PIX'].fases.PAGAMENTO.operacao, OPERACOES.PIX);
    assert.strictEqual(snap.sessao.slots['TEF27-DEBITO'].fases.PAGAMENTO.operacao, OPERACOES.CRT);
    assert.strictEqual(snap.sessao.slots['TEF27-CREDITO'].fases.PAGAMENTO.operacao, OPERACOES.CRT);
  });
});
