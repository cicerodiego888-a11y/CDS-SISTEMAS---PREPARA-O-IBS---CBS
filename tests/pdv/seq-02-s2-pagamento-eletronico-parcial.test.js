'use strict';

/**
 * SEQ-02-S2 — testes isolados de pagamentos eletrônicos parciais.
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
const INDEX = fs.readFileSync(path.join(ROOT, 'frontend/pdv/index.html'), 'utf8');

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
      c.tefCalls.push({ tipo, valor, parcelas, opcoes });
      if (typeof c.responderTef === 'function') {
        return c.responderTef(tipo, valor, parcelas, opcoes, c.tefCalls.length);
      }
      return {
        aprovado: true,
        sucesso: true,
        status: 'aprovado',
        transacao_id: 5000 + c.tefCalls.length,
        nsu: `NSU${c.tefCalls.length}`,
        autorizacao: `AUT${c.tefCalls.length}`,
        idempotency_key: (opcoes && opcoes.idempotency_key) || `pdv-op-mock-${c.tefCalls.length}`,
        bandeira: 'VISA'
      };
    },
    normalizarTipoTef: (t) => {
      const f = String(t || '').toLowerCase();
      if (f === 'pix') return 'pix_tef';
      return f;
    }
  };
}

describe('SEQ-02-S2 — eletrônico parcial', () => {
  let seq;
  let ctrl;
  let deps;

  beforeEach(() => {
    seq = criarSessao(100);
    ctrl = { persistCalls: [], tefCalls: [], vendaSeq: 200 };
    deps = mockDeps(ctrl);
  });

  it('1 — dois débitos consecutivos na mesma venda', async () => {
    seq.escolherForma('cartao_debito');
    let prep = seq.informarValor(40);
    assert.equal(prep.autorizarEletronico, true);
    let r1 = await ORQ.executarParcial(seq, {
      forma: prep.forma, valor: prep.valor, parcelas: 1, novaOperacao: prep.novaOperacao
    }, deps);
    assert.equal(r1.ok, true);
    assert.equal(r1.vendaId, 201);
    assert.equal(r1.persistiuAgora, true);

    seq.escolherForma('cartao_debito');
    prep = seq.informarValor(60);
    let r2 = await ORQ.executarParcial(seq, {
      forma: prep.forma, valor: prep.valor, parcelas: 1, novaOperacao: true
    }, deps);
    assert.equal(r2.ok, true);
    assert.equal(r2.vendaId, 201);
    assert.equal(r2.persistiuAgora, false);
    assert.equal(ctrl.persistCalls.length, 1);
    assert.equal(ctrl.tefCalls.length, 2);
    assert.equal(ctrl.tefCalls[0].valor, 40);
    assert.equal(ctrl.tefCalls[1].valor, 60);
    assert.equal(ctrl.tefCalls[0].opcoes.venda_id, 201);
    assert.equal(ctrl.tefCalls[1].opcoes.venda_id, 201);
    assert.equal(seq.valorEmAberto(), 0);
    assert.equal(seq.temEletronicoConfirmado(), true);
    assert.equal(seq.podeFinalizar(), false);
    assert.equal(r2.aguardandoConfirmacaoMultiTef, true);
    assert.equal(r2.confirmacaoMultiTefExecutada, false);
  });

  it('2 — débito seguido de PIX TEF', async () => {
    seq.escolherForma('cartao_debito');
    let prep = seq.informarValor(25);
    await ORQ.executarParcial(seq, {
      forma: prep.forma, valor: prep.valor, parcelas: 1, novaOperacao: false
    }, deps);
    seq.escolherForma('pix_tef');
    prep = seq.informarValor(75);
    const r = await ORQ.executarParcial(seq, {
      forma: prep.forma, valor: prep.valor, parcelas: 1, novaOperacao: true
    }, deps);
    assert.equal(r.ok, true);
    assert.equal(ctrl.tefCalls[1].tipo, 'pix_tef');
    assert.equal(seq.obterVendaId(), ctrl.tefCalls[0].opcoes.venda_id);
    assert.equal(ctrl.persistCalls.length, 1);
  });

  it('3 — primeira aprovada e segunda recusada', async () => {
    ctrl.responderTef = (_t, _v, _p, _o, n) => {
      if (n === 1) {
        return {
          aprovado: true, status: 'aprovado', transacao_id: 1, nsu: 'A',
          autorizacao: 'A', idempotency_key: 'k1'
        };
      }
      return {
        aprovado: false, sucesso: false, status: 'negado', codigo: '51',
        idempotency_key: 'k2'
      };
    };
    seq.escolherForma('cartao_debito');
    let prep = seq.informarValor(30);
    await ORQ.executarParcial(seq, { forma: prep.forma, valor: 30, parcelas: 1 }, deps);
    assert.equal(seq.totalConfirmado(), 30);
    seq.escolherForma('cartao_debito');
    prep = seq.informarValor(20);
    const r2 = await ORQ.executarParcial(seq, {
      forma: prep.forma, valor: 20, parcelas: 1, novaOperacao: true
    }, deps);
    assert.equal(r2.ok, false);
    assert.equal(r2.recusado, true);
    assert.equal(seq.totalConfirmado(), 30);
    assert.equal(seq.valorEmAberto(), 70);
  });

  it('4 — primeira aprovada e segunda inconclusiva (timeout)', async () => {
    ctrl.responderTef = (_t, _v, _p, _o, n) => {
      if (n === 1) {
        return {
          aprovado: true, status: 'aprovado', transacao_id: 11, nsu: 'N1',
          autorizacao: 'X1', idempotency_key: 'idemp-ok'
        };
      }
      return {
        aprovado: false, inconclusivo: true, status: 'pendente', codigo: 'TIMEOUT',
        idempotency_key: 'idemp-timeout', retryAllowed: false
      };
    };
    seq.escolherForma('cartao_debito');
    await ORQ.executarParcial(seq, { forma: 'cartao_debito', valor: 40, parcelas: 1 }, deps);
    seq.escolherForma('pix_tef');
    seq.informarValor(30);
    const r2 = await ORQ.executarParcial(seq, {
      forma: 'pix_tef', valor: 30, parcelas: 1, novaOperacao: true
    }, deps);
    assert.equal(r2.inconclusivo, true);
    assert.equal(r2.operacao.idempotency_key, 'idemp-timeout');
    assert.equal(seq.totalConfirmado(), 40);
    assert.equal(seq.valorEmAberto(), 60);
  });

  it('5 — preservação do primeiro após falha do segundo', async () => {
    ctrl.responderTef = (_t, _v, _p, _o, n) => (n === 1
      ? { aprovado: true, status: 'aprovado', transacao_id: 7, nsu: 'S', autorizacao: 'A', idempotency_key: 'k-a' }
      : { aprovado: false, status: 'negado', codigo: '05', idempotency_key: 'k-b' });
    seq.escolherForma('cartao_debito');
    seq.informarValor(15);
    await ORQ.executarParcial(seq, { forma: 'cartao_debito', valor: 15, parcelas: 1 }, deps);
    const primeiro = seq.exportarPagamentosConfirmados()[0];
    seq.escolherForma('cartao_credito');
    seq.informarValor(10);
    await ORQ.executarParcial(seq, {
      forma: 'cartao_credito', valor: 10, parcelas: 2, novaOperacao: true
    }, deps);
    const conf = seq.exportarPagamentosConfirmados();
    assert.equal(conf.length, 1);
    assert.equal(conf[0].tef_transacao_id, primeiro.tef_transacao_id);
    assert.equal(conf[0].nsu, 'S');
  });

  it('6 — novaOperacao true após aprovação prévia', async () => {
    seq.escolherForma('cartao_debito');
    seq.informarValor(20);
    await ORQ.executarParcial(seq, { forma: 'cartao_debito', valor: 20, parcelas: 1 }, deps);
    seq.escolherForma('cartao_debito');
    const prep = seq.informarValor(20);
    assert.equal(prep.novaOperacao, true);
    await ORQ.executarParcial(seq, {
      forma: 'cartao_debito', valor: 20, parcelas: 1, novaOperacao: true
    }, deps);
    assert.equal(ctrl.tefCalls[1].opcoes.novaOperacao, true);
  });

  it('7 — reutilização de chave em operação inconclusiva', async () => {
    ctrl.responderTef = () => ({
      aprovado: false, inconclusivo: true, codigo: 'TIMEOUT',
      idempotency_key: 'mesma-chave-xyz', retryAllowed: false
    });
    seq.escolherForma('pix_tef');
    seq.informarValor(50);
    const r1 = await ORQ.executarParcial(seq, { forma: 'pix_tef', valor: 50, parcelas: 1 }, deps);
    assert.equal(r1.inconclusivo, true);
    const chave = r1.operacao.idempotency_key;
    assert.equal(chave, 'mesma-chave-xyz');
    // Recuperação explícita (COR-01): prepararRecuperacao → mesma chave, sem novaOperacao
    const bloq = seq.escolherForma('pix_tef');
    assert.equal(bloq.ok, false);
    assert.equal(bloq.codigo, 'RECUPERACAO_OBRIGATORIA');
    const prep = seq.prepararRecuperacaoInconclusiva();
    assert.equal(prep.ok, true);
    assert.equal(prep.idempotency_key, 'mesma-chave-xyz');
    assert.equal(prep.novaOperacao, false);
    ctrl.responderTef = (_t, _v, _p, op) => {
      assert.equal(op.idempotency_key, 'mesma-chave-xyz');
      assert.equal(op.novaOperacao, false);
      return {
        aprovado: true, status: 'aprovado', transacao_id: 99,
        nsu: 'R', autorizacao: 'R', idempotency_key: op.idempotency_key
      };
    };
    const r2 = await ORQ.executarParcial(seq, {
      forma: prep.forma,
      valor: prep.valor,
      parcelas: prep.parcelas,
      idempotency_key: prep.idempotency_key,
      recuperacao: true,
      novaOperacao: false
    }, deps);
    assert.equal(r2.ok, true);
    assert.equal(ctrl.tefCalls[1].opcoes.idempotency_key, 'mesma-chave-xyz');
    assert.equal(ctrl.tefCalls[1].opcoes.novaOperacao, false);
  });

  it('8 — rearme TEF-28 permanece no prep de processarPagamentoTEF (contrato)', () => {
    assert.match(PDV, /prepararPagamentoHomologacaoTef28/);
    assert.match(PDV, /processarPagamentoTEF/);
    assert.match(PDV, /novaOperacao/);
    const homolog = fs.readFileSync(
      path.join(ROOT, 'frontend/pdv/js/pdvTef28Homologacao.js'),
      'utf8'
    );
    assert.match(homolog, /rearmarCobrancaSlotTef28/);
  });

  it('8b — após parcial aprovada com saldo, encerra modal TEF antes da 2ª cobrança (contrato)', () => {
    const inicio = PDV.indexOf('async function executarEletronicoParcialSequencialPdv');
    const fim = PDV.indexOf('async function recuperarInconclusivoSequencialPdv');
    assert.ok(inicio >= 0 && fim > inicio, 'função sequencial parcial presente');
    const trecho = PDV.slice(inicio, fim);
    assert.match(trecho, /tipo: 'TEF_VINCULADO'/);
    assert.match(trecho, /encerrarModalTefParcial/);
    assert.match(trecho, /ModalTef\.encerrar|ModalTef\.fechar\(true\)/);
    assert.match(trecho, /Continue o recebimento do saldo/);
    // Não pode ficar só no vínculo sem liberar a UI quando ainda há saldo.
    assert.match(
      trecho,
      /Há saldo: fecha o modal da 1ª cobrança|encerrarModalTefParcial\(\);\s*\n\s*if \(typeof showNotification/
    );
  });

  it('8c — retomada de venda sequencial pendente (mesma venda_id, sem nova persistência)', () => {
    assert.match(PDV, /async function retomarPagamentoSequencialVendaPdv/);
    assert.match(PDV, /window\.retomarPagamentoSequencialVendaPdv\s*=\s*retomarPagamentoSequencialVendaPdv/);
    const inicio = PDV.indexOf('async function retomarPagamentoSequencialVendaPdv');
    const fim = PDV.indexOf('window.retomarPagamentoSequencialVendaPdv');
    assert.ok(inicio >= 0 && fim > inicio);
    const trecho = PDV.slice(inicio, fim);
    assert.match(trecho, /consultarEstadoTefVendaSequencialPdv/);
    assert.match(trecho, /definirVendaId/);
    assert.match(trecho, /registrarEletronicoAprovado/);
    assert.doesNotMatch(trecho, /persistirVendaAguardandoTefSequencialPdv|aguardando-tef-sequencial/);
  });

  it('8d — abertura sequencial retoma venda pendente automaticamente (produção)', () => {
    const inicio = PDV.indexOf('async function abrirTelaPagamentoSequencialPdv');
    const fim = PDV.indexOf('function fecharModalPagamentoPdvSeAberto');
    assert.ok(inicio >= 0 && fim > inicio);
    const trecho = PDV.slice(inicio, fim);
    assert.match(trecho, /retomarPagamentoSequencialVendaPdv/);
    assert.match(trecho, /quantidade_aprovados/);
    assert.match(trecho, /soma_aprovados/);
  });

  it('8e — sequencial herda intenção fiscal do F12 (não grava sempre nao_fiscal)', () => {
    assert.match(PDV, /function aplicarIntencaoFiscalPagamentoSequencialPdv/);
    assert.match(PDV, /aplicarIntencaoFiscalPagamentoSequencialPdv\(\)/);
    const montarInicio = PDV.indexOf('async function montarPayloadVendaAguardandoTefSequencialPdv');
    const montarFim = PDV.indexOf('async function confirmarValorPagamentoSequencialPdv');
    assert.ok(montarInicio >= 0 && montarFim > montarInicio);
    const montar = PDV.slice(montarInicio, montarFim);
    assert.match(montar, /pdvEmitirFiscalNaVenda === true/);
    assert.match(montar, /emitir_fiscal:\s*emitirFiscal === true/);
    assert.match(montar, /fluxo_venda:\s*emitirFiscal \? 'fiscal' : 'nao_fiscal'/);
    const execInicio = PDV.indexOf('async function executarEletronicoParcialSequencialPdv');
    const execFim = PDV.indexOf('async function recuperarInconclusivoSequencialPdv');
    const exec = PDV.slice(execInicio, execFim);
    assert.match(exec, /emitir_fiscal:\s*pdvEmitirFiscalNaVenda === true/);
  });

  it('9 — mesma venda_id em todas as operações', async () => {
    seq.escolherForma('cartao_debito');
    seq.informarValor(10);
    await ORQ.executarParcial(seq, { forma: 'cartao_debito', valor: 10, parcelas: 1 }, deps);
    seq.escolherForma('pix_tef');
    seq.informarValor(10);
    await ORQ.executarParcial(seq, { forma: 'pix_tef', valor: 10, parcelas: 1, novaOperacao: true }, deps);
    const ids = ctrl.tefCalls.map((c) => c.opcoes.venda_id);
    assert.deepEqual(ids, [201, 201]);
    assert.equal(seq.obterVendaId(), 201);
  });

  it('10 — uma única persistência inicial da venda', async () => {
    for (const v of [10, 20, 30]) {
      seq.escolherForma('cartao_debito');
      seq.informarValor(v);
      await ORQ.executarParcial(seq, {
        forma: 'cartao_debito', valor: v, parcelas: 1, novaOperacao: v > 10
      }, deps);
    }
    assert.equal(ctrl.persistCalls.length, 1);
    assert.equal(seq.obterContagemPersistenciasVenda(), 1);
  });

  it('11 — nenhuma confirmação final multi-TEF', async () => {
    assert.match(PDV, /Sprint S3/);
    assert.match(PDV, /aguardandoConfirmacaoMultiTef|confirmacaoMultiTefExecutada|Sprint S3/);
    assert.match(PDV, /executarEletronicoParcialSequencialPdv/);
    // Unitário (= total) ainda delega — não entra no orquestrador multi.
    seq.escolherForma('cartao_debito');
    const unit = seq.informarValor(100);
    assert.equal(unit.delegarUnitario, true);

    const seq2 = criarSessao(100);
    seq2.escolherForma('cartao_debito');
    let prep = seq2.informarValor(50);
    const r = await ORQ.executarParcial(seq2, {
      forma: prep.forma, valor: 50, parcelas: 1
    }, deps);
    assert.equal(r.confirmacaoMultiTefExecutada, false);
    seq2.escolherForma('cartao_debito');
    prep = seq2.informarValor(50);
    const r2 = await ORQ.executarParcial(seq2, {
      forma: prep.forma, valor: 50, parcelas: 1, novaOperacao: true
    }, deps);
    assert.equal(r2.confirmacaoMultiTefExecutada, false);
    assert.equal(seq2.podeFinalizar(), false);
  });

  it('12 — saldo em aberto calculado corretamente', async () => {
    seq.escolherForma('cartao_debito');
    seq.informarValor(33.33);
    await ORQ.executarParcial(seq, { forma: 'cartao_debito', valor: 33.33, parcelas: 1 }, deps);
    assert.equal(seq.valorEmAberto(), 66.67);
  });

  it('13 — recusa não reduz saldo', async () => {
    ctrl.responderTef = () => ({ aprovado: false, status: 'negado', codigo: '51' });
    seq.escolherForma('cartao_debito');
    seq.informarValor(40);
    await ORQ.executarParcial(seq, { forma: 'cartao_debito', valor: 40, parcelas: 1 }, deps);
    assert.equal(seq.valorEmAberto(), 100);
    assert.equal(seq.totalConfirmado(), 0);
  });

  it('14 — flag OFF preserva legado (estrutural)', () => {
    assert.match(PDV, /abrirTelaPagamentoBalcaoLegado/);
    assert.match(PDV, /Pagamento Misto/);
    assert.match(PDV, /pagamento_sequencial_pdv/);
    assert.match(INDEX, /pdvPagamentoSequencialEletronico\.js/);
  });
});

describe('SEQ-02-S2 — regressão S1', () => {
  it('15 — regressão integral S1 (contratos e máquina)', () => {
    const seq = criarSessao(80);
    assert.equal(seq.valorEmAberto(), 80);
    seq.escolherForma('dinheiro');
    seq.informarValor(30);
    assert.equal(seq.valorEmAberto(), 50);
    seq.escolherForma('dinheiro');
    seq.informarValor(50);
    assert.equal(seq.podeFinalizar(), true);
    // Unitário legado
    const seqU = criarSessao(50);
    seqU.escolherForma('pix_tef');
    const unit = seqU.informarValor(50);
    assert.equal(unit.delegarUnitario, true);
    // Flag / legado estrutural
    assert.match(PDV, /abrirTelaPagamentoBalcaoLegado/);
    assert.match(PDV, /Pagamento Misto/);
    assert.match(PDV, /finalizarComposicaoSequencialDinheiroPdv/);
    assert.match(INDEX, /pdvPagamentoSequencial\.js/);
  });

  it('dinheiro parcial + eletrônico: podeFinalizar false até S3', async () => {
    const seq = criarSessao(100);
    const ctrl = {};
    const deps = mockDeps(ctrl);
    seq.escolherForma('dinheiro');
    seq.informarValor(40);
    seq.escolherForma('cartao_debito');
    seq.informarValor(60);
    const r = await ORQ.executarParcial(seq, {
      forma: 'cartao_debito', valor: 60, parcelas: 1, novaOperacao: true
    }, deps);
    assert.equal(r.ok, true);
    assert.equal(seq.valorEmAberto(), 0);
    assert.equal(seq.podeFinalizar(), false);
    assert.equal(seq.aguardandoConfirmacaoMultiTef(), true);
  });
});
