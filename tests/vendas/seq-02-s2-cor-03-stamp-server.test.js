'use strict';

/**
 * SEQ-02-S2-COR-03 — stamp server-side (isolado, sem banco oficial / TX real).
 */

const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { describe, it } = require('node:test');

const ROOT = path.join(__dirname, '../..');
const STAMP = require(path.join(ROOT, 'backend/services/vendas/composicaoSequencialStamp.js'));
const {
  montarRespostaPendente,
  STATUS_AGUARDANDO
} = require(path.join(ROOT, 'backend/services/vendas/VendaAguardandoTefService.js'));

const PDV = fs.readFileSync(path.join(ROOT, 'frontend/pdv/js/pdv.js'), 'utf8');
const VENDAS_ROTAS = fs.readFileSync(path.join(ROOT, 'backend/rotas/vendas.js'), 'utf8');
const TEF_ROTAS = fs.readFileSync(path.join(ROOT, 'backend/rotas/tef.js'), 'utf8');
const SVC = fs.readFileSync(
  path.join(ROOT, 'backend/services/vendas/VendaAguardandoTefService.js'),
  'utf8'
);

describe('SEQ-02-S2-COR-03 — stamp server-side', () => {
  it('1 — entrada sequencial grava stamp', () => {
    const body = {
      aguardar_autorizacao_tef: true,
      contrato_recebimento: STAMP.CONTRATO_RECEBIMENTO_SEQUENCIAL
    };
    assert.equal(STAMP.ehContratoPersistenciaSequencial(body), true);
    const r = montarRespostaPendente({
      id: 10, codigo: 'V', total: 100, valor_fiscal: 100, valor_nao_fiscal: 0
    }, { emitir_fiscal: false, autorizar_stamp_sequencial: true });
    assert.equal(r.status, STATUS_AGUARDANDO);
    assert.equal(r.composicao_sequencial, true);
    assert.equal(r.contrato_recebimento, STAMP.CONTRATO_RECEBIMENTO_SEQUENCIAL);
    assert.ok(r.composicao_sequencial_stamp_em);
    assert.match(VENDAS_ROTAS, /\/aguardando-tef-sequencial/);
    assert.match(PDV, /persistirVendaAguardandoTefSequencialPdv/);
  });

  it('2 — entrada unitária não grava stamp', () => {
    assert.equal(STAMP.ehContratoPersistenciaSequencial({
      aguardar_autorizacao_tef: true,
      composicao_sequencial: true
    }), false);
    const r = montarRespostaPendente({
      id: 11, codigo: 'U', total: 50, valor_fiscal: 50, valor_nao_fiscal: 0
    }, { emitir_fiscal: true });
    assert.equal(r.composicao_sequencial, undefined);
    assert.equal(STAMP.lerStampComposicaoSequencial(r).composicao_sequencial, false);
  });

  it('3 — stamp preservado após atualização do JSON', () => {
    const original = STAMP.aplicarStampComposicaoSequencial({
      sucesso: true,
      aguardando_autorizacao_tef: true,
      emitir_fiscal: true
    });
    const atualizado = {
      sucesso: true,
      status: 'concluida',
      status_pagamento: 'quitada',
      message: 'falso update unitário'
    };
    const merged = STAMP.mesclarPreservandoStamp(atualizado, JSON.stringify(original));
    assert.equal(merged.composicao_sequencial, true);
    assert.equal(merged.contrato_recebimento, STAMP.CONTRATO_RECEBIMENTO_SEQUENCIAL);
    assert.equal(merged.composicao_sequencial_stamp_em, original.composicao_sequencial_stamp_em);
    assert.equal(merged.status, 'concluida');
  });

  it('4 — stamp preservado após reload e nova consulta (contrato GET)', () => {
    assert.match(TEF_ROTAS, /composicao_sequencial/);
    assert.match(TEF_ROTAS, /protecao_ativa/);
    assert.match(TEF_ROTAS, /estado_confirmacao/);
    assert.match(TEF_ROTAS, /soma_aprovados/);
    assert.match(TEF_ROTAS, /lerStampComposicaoSequencial/);
    // Contagem permanece informativa
    assert.match(TEF_ROTAS, /eh_multi_tef_aprovado/);
    assert.match(TEF_ROTAS, /NÃO substitui o stamp|não substitui o stamp/i);
  });

  it('5 — confirmação unitária bloqueada para venda sequencial', () => {
    const json = JSON.stringify(STAMP.aplicarStampComposicaoSequencial({
      sucesso: true,
      aguardando_autorizacao_tef: true
    }));
    const bloq = STAMP.deveBloquearFinalizacaoUnitaria(json);
    assert.equal(bloq.bloqueado, true);
    assert.equal(bloq.codigo, STAMP.CODIGO_BLOQUEIO_FINALIZACAO);
    assert.match(SVC, /deveBloquearFinalizacaoUnitaria/);
    assert.match(SVC, /SEQ_AGUARDA_CONFIRMACAO_MULTI_TEF|CODIGO_BLOQUEIO_FINALIZACAO/);
  });

  it('6 — confirmação unitária permitida para venda unitária válida', () => {
    const jsonUnit = JSON.stringify({
      sucesso: true,
      aguardando_autorizacao_tef: true,
      emitir_fiscal: true
    });
    assert.equal(STAMP.deveBloquearFinalizacaoUnitaria(jsonUnit).bloqueado, false);
    assert.equal(STAMP.deveBloquearFinalizacaoUnitaria(null).bloqueado, false);
  });

  it('7 — uma única transação parcial sequencial identificada pelo stamp', () => {
    const stamp = STAMP.aplicarStampComposicaoSequencial({ sucesso: true });
    const cons = STAMP.resumirConsistenciaTef([{ status: 'aprovado', valor: 40 }], 100);
    assert.equal(stamp.composicao_sequencial, true);
    assert.equal(cons.quantidade_aprovados, 1);
    assert.equal(cons.eh_multi_tef_aprovado, false);
    assert.equal(cons.soma_coincide_valor_fiscal, false);
    // Identidade vem do stamp, não do COUNT
    assert.equal(STAMP.deveBloquearFinalizacaoUnitaria(stamp).bloqueado, true);
  });

  it('8 — duas ou mais transações sequenciais (stamp + consistência)', () => {
    const stamp = STAMP.aplicarStampComposicaoSequencial({ sucesso: true });
    const cons = STAMP.resumirConsistenciaTef([
      { status: 'aprovado', valor: 40 },
      { status: 'aprovado', valor: 60 }
    ], 100);
    assert.equal(cons.quantidade_aprovados, 2);
    assert.equal(cons.eh_multi_tef_aprovado, true);
    assert.equal(cons.soma_coincide_valor_fiscal, true);
    assert.equal(STAMP.lerStampComposicaoSequencial(stamp).protecao_ativa, true);
  });

  it('9 — COUNT não utilizado como autoridade', () => {
    // COUNT>=2 sem stamp → não bloqueia
    const semStamp = { sucesso: true };
    assert.equal(STAMP.deveBloquearFinalizacaoUnitaria(semStamp).bloqueado, false);
    const cons = STAMP.resumirConsistenciaTef([
      { valor: 1 }, { valor: 1 }
    ], 2);
    assert.equal(cons.eh_multi_tef_aprovado, true);
    // Boolean genérico sem contrato não autentica entrada
    assert.equal(STAMP.ehContratoPersistenciaSequencial({
      aguardar_autorizacao_tef: true,
      composicao_sequencial: true
    }), false);
  });

  it('10 — soma inconsistente não remove o stamp', () => {
    const original = STAMP.aplicarStampComposicaoSequencial({
      sucesso: true,
      aguardando_autorizacao_tef: true
    });
    const cons = STAMP.resumirConsistenciaTef([{ valor: 10 }], 100);
    assert.equal(cons.soma_coincide_valor_fiscal, false);
    const merged = STAMP.mesclarPreservandoStamp({
      sucesso: true,
      message: 'update com soma inconsistente'
    }, JSON.stringify(original));
    assert.equal(merged.composicao_sequencial, true);
    assert.equal(STAMP.deveBloquearFinalizacaoUnitaria(merged).bloqueado, true);
  });

  it('11 — cancelamento legítimo preserva histórico e encerra proteção', () => {
    const original = STAMP.aplicarStampComposicaoSequencial({
      sucesso: true,
      aguardando_autorizacao_tef: true
    });
    const enc = STAMP.encerrarProtecaoComposicaoSequencial(
      JSON.stringify(original),
      'cancelamento_aguardando_tef'
    );
    assert.equal(enc.composicao_sequencial, true);
    assert.equal(enc.protecao_encerrada, true);
    assert.equal(enc.protecao_encerrada_motivo, 'cancelamento_aguardando_tef');
    assert.ok(enc.protecao_encerrada_em);
    assert.equal(STAMP.deveBloquearFinalizacaoUnitaria(enc).bloqueado, false);
    assert.equal(STAMP.lerStampComposicaoSequencial(enc).protecao_ativa, false);
    assert.match(SVC, /encerrarProtecaoComposicaoSequencial/);
  });

  it('12 — recuperação inconclusiva preserva identidade e idempotência (contrato)', () => {
    assert.match(PDV, /prepararRecuperacaoInconclusiva|recuperarInconclusivoSequencialPdv/);
    assert.match(PDV, /idempotency_key/);
    assert.match(TEF_ROTAS, /idempotency_key/);
    // Stamp não depende de limpar carrinho
    const s = STAMP.aplicarStampComposicaoSequencial({ sucesso: true });
    const aposLimpezaCarrinho = STAMP.mesclarPreservandoStamp({
      sucesso: true,
      message: 'carrinho limpo não deve apagar stamp'
    }, JSON.stringify(s));
    assert.equal(aposLimpezaCarrinho.composicao_sequencial, true);
  });

  it('13 — finalizadores alternativos respeitam o stamp', () => {
    assert.match(VENDAS_ROTAS, /pagamento-nao-fiscal/);
    assert.match(VENDAS_ROTAS, /deveBloquearFinalizacaoUnitaria/);
    assert.match(VENDAS_ROTAS, /SEQ_AGUARDA_CONFIRMACAO_MULTI_TEF|CODIGO_BLOQUEIO_FINALIZACAO/);
    assert.match(SVC, /async function confirmarPagamentoTef/);
    // Unitário legado preservado
    assert.match(PDV, /async function persistirVendaAguardandoTefPdv/);
    assert.match(PDV, /fetch\(`\$\{API_URL\}\/vendas`/);
  });
});
