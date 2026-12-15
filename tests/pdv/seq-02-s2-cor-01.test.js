'use strict';

/**
 * SEQ-02-S2-COR-01 — correções pós-auditoria.
 * Sem NativeHost, DLL, TEF/PIX real, banco oficial ou SEFAZ.
 */

const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { describe, it, beforeEach } = require('node:test');

const ROOT = path.join(__dirname, '../..');
const SEQ = require(path.join(ROOT, 'frontend/pdv/js/pdvPagamentoSequencial.js'));
const ORQ = require(path.join(ROOT, 'frontend/pdv/js/pdvPagamentoSequencialEletronico.js'));
const PDV = fs.readFileSync(path.join(ROOT, 'frontend/pdv/js/pdv.js'), 'utf8');
const UI = fs.readFileSync(path.join(ROOT, 'frontend/pdv/js/pdvRecebimentoSequencialUi.js'), 'utf8');
const INDEX = fs.readFileSync(path.join(ROOT, 'frontend/pdv/index.html'), 'utf8');

// Carrega UI no escopo global para helpers exportados no browser.
require(path.join(ROOT, 'frontend/pdv/js/pdvRecebimentoSequencialUi.js'));
const UiApi = globalThis.PdvRecebimentoSequencialUi;

function criarSessao(total) {
  const seq = SEQ.criar({ totalVenda: total });
  seq.iniciar();
  return seq;
}

function mockDeps(controle) {
  const c = controle || {};
  c.persistCalls = c.persistCalls || [];
  c.tefCalls = c.tefCalls || [];
  c.vendaSeq = c.vendaSeq || 100;
  c.prepTef28 = c.prepTef28 || [];
  c.rearmeTef28 = c.rearmeTef28 || [];
  return {
    persistirVendaAguardandoTef: async (payload) => {
      c.persistCalls.push(payload);
      c.vendaSeq += 1;
      return { venda_id: c.vendaSeq, id: c.vendaSeq };
    },
    recomporComposicaoFiscal: async () => ({
      sucesso: true,
      composicao_fiscal_valida: true
    }),
    montarPayloadVenda: () => ({ total: 100, itens: [{ produto_id: 1, quantidade: 1 }] }),
    processarPagamentoTEF: async (tipo, valor, parcelas, opcoes) => {
      // Simula o caminho real: prep TEF-28 antes da autorização (sem NativeHost).
      c.prepTef28.push({
        tipo,
        valor,
        vendaId: opcoes && opcoes.venda_id,
        novaOperacao: opcoes && opcoes.novaOperacao === true,
        recuperacao: opcoes && opcoes.recuperacao === true
      });
      if (opcoes && opcoes.novaOperacao === true) {
        c.rearmeTef28.push({ slot: `slot-${tipo}`, vendaId: opcoes.venda_id });
      }
      c.tefCalls.push({ tipo, valor, parcelas, opcoes });
      if (typeof c.responderTef === 'function') {
        return c.responderTef(tipo, valor, parcelas, opcoes, c.tefCalls.length);
      }
      return {
        aprovado: true,
        status: 'aprovado',
        transacao_id: 7000 + c.tefCalls.length,
        nsu: `NSU${c.tefCalls.length}`,
        autorizacao: `AUT${c.tefCalls.length}`,
        idempotency_key: (opcoes && opcoes.idempotency_key) || `pdv-op-cor-${c.tefCalls.length}`
      };
    },
    normalizarTipoTef: (t) => String(t || '').toLowerCase()
  };
}

describe('SEQ-02-S2-COR-01 — PIX provedor', () => {
  it('1 — PIX Mercado Pago parcial indisponível', () => {
    const disp = ORQ.resolverDisponibilidadePixSequencial({ tefHabilitado: true });
    assert.equal(disp.mercadoPago.disponivel, false);
    assert.match(disp.mercadoPago.motivo, /Mercado Pago/i);

    const seq = criarSessao(100);
    const r = seq.escolherForma('pix');
    assert.equal(r.ok, false);
    assert.equal(r.codigo, 'PIX_MP_PARCIAL_INDISPONIVEL');

    const html = UiApi.montarHtmlModalRecebimento(seq.visao(), { pix: disp });
    assert.match(html, /PIX Mercado Pago/);
    assert.match(html, /data-seq-provedor="mercado_pago"/);
    assert.match(html, /data-seq-bloqueado="1"/);
    assert.match(html, /Parcial indisponível/);
  });

  it('2 — PIX TEF disponível somente quando TEF habilitado', () => {
    const off = ORQ.resolverDisponibilidadePixSequencial({ tefHabilitado: false });
    assert.equal(off.pixTef.disponivel, false);
    assert.match(off.pixTef.motivo, /TEF não habilitado/i);

    const on = ORQ.resolverDisponibilidadePixSequencial({ tefHabilitado: true });
    assert.equal(on.pixTef.disponivel, true);
    assert.equal(on.pixTef.forma, 'pix_tef');
    assert.equal(on.pixTef.provedor, 'destaxa_tef');

    const seq = criarSessao(80);
    assert.equal(seq.escolherForma('pix_tef').ok, true);
    const htmlOn = UiApi.montarHtmlModalRecebimento(seq.visao(), { pix: on });
    assert.match(htmlOn, /data-seq-forma="pix_tef"/);
    assert.match(htmlOn, /Provedor: Destaxa TEF/);
    assert.doesNotMatch(htmlOn, /data-seq-forma="pix_tef"[^>]*data-seq-bloqueado="1"/);

    const htmlOff = UiApi.montarHtmlModalRecebimento(seq.visao(), { pix: off });
    assert.match(htmlOff, /PIX TEF indisponível|TEF não habilitado/);
  });

  it('3 — ausência de encaminhamento silencioso pix → pix_tef', async () => {
    const seq = criarSessao(100);
    const ctrl = {};
    const deps = mockDeps(ctrl);
    seq.escolherForma('cartao_debito');
    seq.liberarProcessamentoSemRegistrar && seq.liberarProcessamentoSemRegistrar();
    // Força pedido com forma genérica "pix" (como se UI antiga enviasse).
    const r = await ORQ.executarParcial(seq, { forma: 'pix', valor: 40, parcelas: 1 }, deps);
    assert.equal(r.ok, false);
    assert.equal(r.codigo, 'PIX_PROVEDOR_NAO_IDENTIFICADO');
    assert.equal(ctrl.tefCalls.length, 0);
    assert.equal(ctrl.persistCalls.length, 0);

    const norm = ORQ.normalizarFormaTef('pix', deps);
    assert.equal(norm.ok, false);
    assert.equal(norm.codigo, 'PIX_PROVEDOR_NAO_IDENTIFICADO');
  });

  it('4 — flag OFF preserva fluxo legado (estrutural)', () => {
    assert.match(PDV, /function abrirTelaPagamentoBalcaoLegado/);
    assert.match(PDV, /obterPagamentoSequencialPdvAtivo/);
    assert.match(PDV, /pixAutomaticoHabilitado/);
    assert.match(PDV, /iniciarPixAutomaticoPDV/);
    assert.match(PDV, /formaPagamentoSelecionadaPDV = 'pix_tef'/);
    assert.match(PDV, /Pagamento Misto/);
    assert.doesNotMatch(PDV, /async function confirmarPagamentoTef\b/);
  });
});

describe('SEQ-02-COR-07-AUD — proteção de venda sequencial pendente', () => {
  it('não delega ao legado quando uma venda pendente já tem dinheiro suficiente', () => {
    const seq = criarSessao(40);
    seq.escolherForma('dinheiro');
    assert.equal(seq.informarValor(10).codigo, 'DINHEIRO_CONFIRMADO');
    assert.equal(seq.definirVendaId(987).ok, true);
    seq.escolherForma('dinheiro');
    assert.equal(seq.informarValor(30).codigo, 'DINHEIRO_QUITACAO');
    assert.equal(seq.valorEmAberto(), 0);
    assert.equal(seq.podeFinalizar(), true);
    assert.equal(seq.podeFinalizarDinheiroNoLegado(), false);
  });

  it('preserva a delegação ao legado para dinheiro sem venda sequencial persistida', () => {
    const seq = criarSessao(40);
    seq.escolherForma('dinheiro');
    assert.equal(seq.informarValor(10).codigo, 'DINHEIRO_CONFIRMADO');
    seq.escolherForma('dinheiro');
    assert.equal(seq.informarValor(30).codigo, 'DINHEIRO_QUITACAO');
    assert.equal(seq.podeFinalizar(), true);
    assert.equal(seq.podeFinalizarDinheiroNoLegado(), true);
  });
});

describe('SEQ-02-S2-COR-01 — recuperação explícita', () => {
  let seq;
  let ctrl;
  let deps;

  beforeEach(() => {
    seq = criarSessao(100);
    ctrl = { persistCalls: [], tefCalls: [], vendaSeq: 300, prepTef28: [], rearmeTef28: [] };
    deps = mockDeps(ctrl);
  });

  async function forcarInconclusivo(valor, chave) {
    ctrl.responderTef = () => ({
      aprovado: false,
      inconclusivo: true,
      codigo: 'TIMEOUT',
      idempotency_key: chave,
      retryAllowed: false
    });
    seq.escolherForma('pix_tef');
    seq.informarValor(valor);
    return ORQ.executarParcial(seq, { forma: 'pix_tef', valor, parcelas: 1 }, deps);
  }

  it('1 — recuperação pela interface com a mesma chave', async () => {
    await forcarInconclusivo(50, 'chave-ui-rec');
    assert.equal(seq.exigeRecuperacaoInconclusiva(), true);
    const prep = seq.prepararRecuperacaoInconclusiva();
    assert.equal(prep.ok, true);
    assert.equal(prep.recuperarInconclusivo, true);
    assert.equal(prep.idempotency_key, 'chave-ui-rec');
    assert.equal(prep.novaOperacao, false);

    // Simula handoff pdv.js → executarEletronicoParcialSequencialPdv(prep)
    assert.match(PDV, /function recuperarInconclusivoSequencialPdv/);
    assert.match(PDV, /prepararRecuperacaoInconclusiva/);
    assert.match(PDV, /pedido\.idempotency_key/);
    assert.match(UI, /recuperarInconclusivo\(\)/);

    ctrl.responderTef = (_t, _v, _p, op) => {
      assert.equal(op.idempotency_key, 'chave-ui-rec');
      assert.equal(op.novaOperacao, false);
      assert.equal(op.recuperacao, true);
      return {
        aprovado: true, status: 'aprovado', transacao_id: 1,
        nsu: 'N', autorizacao: 'A', idempotency_key: op.idempotency_key
      };
    };
    const r = await ORQ.executarParcial(seq, {
      forma: prep.forma,
      valor: prep.valor,
      parcelas: prep.parcelas,
      idempotency_key: prep.idempotency_key,
      recuperacao: true,
      novaOperacao: false
    }, deps);
    assert.equal(r.ok, true);
    assert.equal(r.recuperacao, true);
  });

  it('2 — mesma venda e mesmo valor na recuperação', async () => {
    await forcarInconclusivo(45.5, 'k-valor');
    const vendaAntes = seq.obterVendaId();
    const prep = seq.prepararRecuperacaoInconclusiva();
    assert.equal(prep.valor, 45.5);
    assert.equal(prep.vendaId, vendaAntes);
    ctrl.responderTef = () => ({
      aprovado: true, status: 'aprovado', transacao_id: 2,
      nsu: 'X', autorizacao: 'Y', idempotency_key: 'k-valor'
    });
    const r = await ORQ.executarParcial(seq, {
      forma: prep.forma, valor: prep.valor, parcelas: 1,
      idempotency_key: prep.idempotency_key, recuperacao: true
    }, deps);
    assert.equal(r.vendaId, vendaAntes);
    assert.equal(ctrl.tefCalls[1].valor, 45.5);
    assert.equal(ctrl.tefCalls[1].opcoes.venda_id, vendaAntes);
  });

  it('3 — nenhuma nova persistência na recuperação', async () => {
    await forcarInconclusivo(30, 'k-persist');
    assert.equal(ctrl.persistCalls.length, 1);
    const prep = seq.prepararRecuperacaoInconclusiva();
    ctrl.responderTef = () => ({
      aprovado: true, status: 'aprovado', transacao_id: 3,
      idempotency_key: 'k-persist'
    });
    const r = await ORQ.executarParcial(seq, {
      forma: prep.forma, valor: prep.valor, parcelas: 1,
      idempotency_key: prep.idempotency_key, recuperacao: true
    }, deps);
    assert.equal(r.persistiuAgora, false);
    assert.equal(ctrl.persistCalls.length, 1);
    assert.equal(seq.obterContagemPersistenciasVenda(), 1);
  });

  it('4 — nenhuma geração de nova chave', async () => {
    await forcarInconclusivo(20, 'chave-fix');
    const prep = seq.prepararRecuperacaoInconclusiva();
    ctrl.responderTef = (_t, _v, _p, op) => ({
      aprovado: true, status: 'aprovado', transacao_id: 4,
      idempotency_key: op.idempotency_key
    });
    await ORQ.executarParcial(seq, {
      forma: prep.forma, valor: prep.valor, parcelas: 1,
      idempotency_key: prep.idempotency_key, recuperacao: true, novaOperacao: true
    }, deps);
    // mesmo com novaOperacao true no pedido, chave presente força false
    assert.equal(ctrl.tefCalls[1].opcoes.novaOperacao, false);
    assert.equal(ctrl.tefCalls[1].opcoes.idempotency_key, 'chave-fix');
    assert.equal(ctrl.rearmeTef28.length, 0);
  });

  it('5 — nenhuma cobrança automática pós-timeout', async () => {
    const r = await forcarInconclusivo(25, 'k-auto');
    assert.equal(r.inconclusivo, true);
    assert.equal(ctrl.tefCalls.length, 1);
    // Orquestrador não reencadeia sozinho
    assert.equal(seq.exigeRecuperacaoInconclusiva(), true);
    assert.equal(ctrl.tefCalls.length, 1);
  });

  it('6 — recuperação preserva pagamentos anteriores', async () => {
    ctrl.responderTef = () => ({
      aprovado: true, status: 'aprovado', transacao_id: 10,
      nsu: 'OK1', autorizacao: 'A1', idempotency_key: 'k-ok'
    });
    seq.escolherForma('cartao_debito');
    seq.informarValor(40);
    await ORQ.executarParcial(seq, { forma: 'cartao_debito', valor: 40, parcelas: 1 }, deps);
    assert.equal(seq.totalConfirmado(), 40);

    ctrl.responderTef = () => ({
      aprovado: false, inconclusivo: true, codigo: 'TIMEOUT',
      idempotency_key: 'k-inc-2', retryAllowed: false
    });
    seq.escolherForma('pix_tef');
    seq.informarValor(30);
    await ORQ.executarParcial(seq, {
      forma: 'pix_tef', valor: 30, parcelas: 1, novaOperacao: true
    }, deps);
    assert.equal(seq.totalConfirmado(), 40);

    const prep = seq.prepararRecuperacaoInconclusiva();
    ctrl.responderTef = () => ({
      aprovado: true, status: 'aprovado', transacao_id: 11,
      nsu: 'OK2', autorizacao: 'A2', idempotency_key: 'k-inc-2'
    });
    await ORQ.executarParcial(seq, {
      forma: prep.forma, valor: prep.valor, parcelas: 1,
      idempotency_key: prep.idempotency_key, recuperacao: true
    }, deps);
    const conf = seq.exportarPagamentosConfirmados();
    assert.equal(conf.length, 2);
    assert.equal(conf[0].nsu, 'OK1');
    assert.equal(conf[0].valor, 40);
    assert.equal(conf[1].idempotency_key, 'k-inc-2');
  });

  it('7 — nova operação somente após resultado conclusivo', async () => {
    await forcarInconclusivo(50, 'k-gate');
    const bloqueio = seq.escolherForma('cartao_debito');
    assert.equal(bloqueio.ok, false);
    assert.equal(bloqueio.codigo, 'RECUPERACAO_OBRIGATORIA');

    // Dinheiro ainda pode (não eletrônico)
    assert.equal(seq.escolherForma('dinheiro').ok, true);
    seq.cancelarTentativa();

    const prep = seq.prepararRecuperacaoInconclusiva();
    ctrl.responderTef = () => ({
      aprovado: false, status: 'negado', codigo: '51',
      idempotency_key: 'k-gate'
    });
    await ORQ.executarParcial(seq, {
      forma: prep.forma, valor: prep.valor, parcelas: 1,
      idempotency_key: prep.idempotency_key, recuperacao: true
    }, deps);
    // Após recusa conclusiva, nova operação eletrônica liberada
    assert.equal(seq.exigeRecuperacaoInconclusiva(), false);
    assert.equal(seq.escolherForma('cartao_debito').ok, true);
  });

  it('chave ausente mantém bloqueio e informa recuperação', () => {
    seq.registrarInconclusivo({ forma: 'pix_tef', valor: 10, idempotency_key: null });
    assert.equal(seq.exigeRecuperacaoInconclusiva(), true);
    const prep = seq.prepararRecuperacaoInconclusiva();
    assert.equal(prep.ok, false);
    assert.equal(prep.codigo, 'CHAVE_INCONCLUSIVA_AUSENTE');
    const ele = seq.escolherForma('pix_tef');
    assert.equal(ele.ok, false);
    assert.equal(ele.codigo, 'RECUPERACAO_OBRIGATORIA');
  });
});

describe('SEQ-02-S2-COR-01 — isolamento fluxos', () => {
  it('bloqueio de confirmarVendaComTefPdv para composição sequencial', () => {
    assert.match(PDV, /function obterBloqueioConfirmacaoLegadoSequencialPdv/);
    assert.match(PDV, /function marcarComposicaoSequencialEletronicaPendentePdv/);
    assert.match(PDV, /__pdvSeqAguardaConfirmacaoMultiTef/);
    assert.match(PDV, /SEQ_AGUARDA_CONFIRMACAO_MULTI_TEF/);
    // Guard no início de confirmarVendaComTefPdv
    const idxConf = PDV.indexOf('async function confirmarVendaComTefPdv');
    const idxGuard = PDV.indexOf('obterBloqueioConfirmacaoLegadoSequencialPdv', idxConf);
    assert.ok(idxConf >= 0 && idxGuard > idxConf);
    assert.ok(idxGuard - idxConf < 400);
  });

  it('abandono de sessão preserva marca se houver eletrônico', () => {
    assert.match(PDV, /limparSessaoPagamentoSequencialPdv/);
    assert.match(PDV, /temEletronicoConfirmado\(\)/);
    assert.match(PDV, /marcarComposicaoSequencialEletronicaPendentePdv\(vid\)/);
  });

  it('máquina: podeFinalizar false com eletrônico (sem S3)', async () => {
    const seq = criarSessao(100);
    const ctrl = {};
    const deps = mockDeps(ctrl);
    seq.escolherForma('cartao_debito');
    seq.informarValor(100);
    // unitário delega — usar parcial 50+50
    const seq2 = criarSessao(100);
    seq2.escolherForma('cartao_debito');
    seq2.informarValor(50);
    await ORQ.executarParcial(seq2, { forma: 'cartao_debito', valor: 50, parcelas: 1 }, deps);
    seq2.escolherForma('cartao_debito');
    seq2.informarValor(50);
    await ORQ.executarParcial(seq2, {
      forma: 'cartao_debito', valor: 50, parcelas: 1, novaOperacao: true
    }, deps);
    assert.equal(seq2.valorEmAberto(), 0);
    assert.equal(seq2.podeFinalizar(), false);
    assert.equal(seq2.aguardandoConfirmacaoMultiTef(), true);
  });
});

describe('SEQ-02-S2-COR-01 — TEF-28 integração isolada (simulada)', () => {
  it('orquestrador aciona prep TEF-28 via processarPagamentoTEF simulado', async () => {
    const seq = criarSessao(100);
    const ctrl = { prepTef28: [], rearmeTef28: [] };
    const deps = mockDeps(ctrl);
    seq.escolherForma('cartao_debito');
    seq.informarValor(40);
    await ORQ.executarParcial(seq, { forma: 'cartao_debito', valor: 40, parcelas: 1 }, deps);
    assert.equal(ctrl.prepTef28.length, 1);
    assert.equal(ctrl.prepTef28[0].vendaId, 101);
    assert.equal(ctrl.prepTef28[0].novaOperacao, false);

    seq.escolherForma('cartao_debito');
    seq.informarValor(20);
    await ORQ.executarParcial(seq, {
      forma: 'cartao_debito', valor: 20, parcelas: 1, novaOperacao: true
    }, deps);
    assert.equal(ctrl.prepTef28.length, 2);
    assert.equal(ctrl.prepTef28[1].novaOperacao, true);
    assert.equal(ctrl.rearmeTef28.length, 1);
    assert.equal(ctrl.persistCalls.length, 1);
  });

  it('contrato: pdv.js mantém prepararPagamentoHomologacaoTef28 / rearme (não é HML real)', () => {
    assert.match(PDV, /prepararPagamentoHomologacaoTef28/);
    assert.match(PDV, /processarPagamentoTEF/);
    const homolog = fs.readFileSync(
      path.join(ROOT, 'frontend/pdv/js/pdvTef28Homologacao.js'),
      'utf8'
    );
    assert.match(homolog, /rearmarCobrancaSlotTef28/);
    // Explicitamente: este arquivo de teste não inicia NativeHost/DLL.
    assert.ok(true, 'integração simulada — não homologação operacional');
  });
});

describe('SEQ-02-S2-COR-01 — regressão estrutural', () => {
  it('scripts e handoff UI presentes', () => {
    assert.match(INDEX, /pdvPagamentoSequencialEletronico\.js/);
    assert.match(PDV, /recuperarInconclusivoSequencialPdv/);
    assert.match(PDV, /obterDisponibilidadePixSequencialPdv/);
    assert.match(UI, /montarBotaoPixTef/);
    assert.match(UI, /montarBotaoPixMercadoPago/);
  });
});
