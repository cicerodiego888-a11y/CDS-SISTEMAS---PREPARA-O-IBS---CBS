/**
 * TEF — venda persistida antes da autorização.
 * Sem NativeHost, DLL, PinPad, CRT/TX_* reais.
 *
 * Executar: node tests/tef/tef-venda-antes-autorizacao.test.js
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const {
  criarSessao,
  aplicarEvento,
  MENSAGENS,
  EVENTOS_LOCAIS
} = require('../../frontend/pdv/js/pdvTefProgressoVisual.js');
const {
  flagAguardar,
  montarRespostaPendente,
  STATUS_AGUARDANDO
} = require('../../backend/services/vendas/VendaAguardandoTefService');
const {
  validarContextoFiscalVenda,
  paraCentavos
} = require('../../backend/services/tef/tefFiscalContextService');

let passou = 0;
let falhou = 0;

async function test(nome, fn) {
  try {
    await fn();
    passou += 1;
    console.log(`  OK  ${nome}`);
  } catch (error) {
    falhou += 1;
    console.error(`  FALHOU  ${nome}`);
    console.error(`         ${error && error.stack ? error.stack : error}`);
  }
}

function lerSrc(rel) {
  return fs.readFileSync(path.join(__dirname, '../..', rel), 'utf8');
}

async function main() {
  console.log('\n=== TEF — venda antes da autorização ===\n');

  await test('flag aguardar_autorizacao_tef reconhecida', () => {
    assert.strictEqual(flagAguardar({ aguardar_autorizacao_tef: true }), true);
    assert.strictEqual(flagAguardar({}), false);
    assert.strictEqual(flagAguardar({ aguardar_autorizacao_tef: 'true' }), true);
  });

  await test('resposta pendente explícita sem TEF', () => {
    const r = montarRespostaPendente({
      id: 99,
      codigo: 'VND-AGT-X',
      total: 1,
      valor_fiscal: 1,
      valor_nao_fiscal: 0
    });
    assert.strictEqual(r.status, STATUS_AGUARDANDO);
    assert.strictEqual(r.status_pagamento, STATUS_AGUARDANDO);
    assert.strictEqual(r.tef_transacao_id, null);
    assert.strictEqual(r.aguardando_autorizacao_tef, true);
    assert.strictEqual(r.venda_id, 99);
  });

  await test('contexto fiscal: venda ausente / valor inválido', async () => {
    const ausente = await validarContextoFiscalVenda({
      vendaId: null,
      valor: 1,
      tipo: 'cartao_debito',
      db: { get: (_s, _p, cb) => cb(null, null) }
    });
    assert.strictEqual(ausente.ok, false);
    assert.strictEqual(ausente.codigo, 'TEF_CONTEXTO_FISCAL_AUSENTE');

    const valorZero = await validarContextoFiscalVenda({
      vendaId: 10,
      valor: 0,
      tipo: 'cartao_debito',
      db: { get: (_s, _p, cb) => cb(null, { id: 10, valor_fiscal: 1 }) }
    });
    assert.strictEqual(valorZero.ok, false);
    assert.strictEqual(valorZero.codigo, 'TEF_CONTEXTO_FISCAL_AUSENTE');
  });

  await test('contexto fiscal: valor válido com venda persistida', async () => {
    const calls = [];
    const db = {
      get: (sql, params, cb) => {
        calls.push({ sql, params });
        if (/FROM vendas/i.test(sql)) {
          return cb(null, { id: 10, valor_fiscal: 1 });
        }
        if (/venda_recebimentos/i.test(sql) || /tef_transacoes/i.test(sql)) {
          return cb(null, { total: 0 });
        }
        return cb(null, null);
      }
    };
    const ok = await validarContextoFiscalVenda({
      vendaId: 10,
      valor: 1,
      tipo: 'cartao_debito',
      db
    });
    assert.strictEqual(ok.ok, true);
    assert.strictEqual(ok.venda_id, 10);
    assert.strictEqual(paraCentavos(1), 100);
  });

  await test('PDV: ordem persistir → TEF com venda_id → confirmar', () => {
    const src = lerSrc('frontend/pdv/js/pdv.js');
    const iPersist = src.indexOf('persistirVendaAguardandoTefSequencialPdv');
    const iTef = src.indexOf('executarEletronicoParcialSequencialPdv');
    const iConf = src.indexOf('confirmarVendaComTefPdv');
    assert.ok(iPersist > 0);
    assert.ok(iTef > iPersist, 'orquestração eletrônica deve ocorrer após o handoff de persistência');
    assert.ok(iConf > 0, 'confirmação unitária permanece disponível no fluxo legado');
    assert.ok(src.includes('ehBloqueioPreAutorizacaoTef'));
    assert.ok(src.includes("codigo: 'TEF_CONTEXTO_FISCAL_AUSENTE'"));
    assert.ok(src.includes('autorizacaoIniciada: false'));
    assert.ok(src.includes('podeNovaCobranca'));
    assert.ok(!/await processarPagamentoTEF\(tipoTef, fluxoAB\.valorA, 1\);/.test(src));
  });

  await test('rotas confirmar-tef e cancelar-aguardando-tef registradas', () => {
    const src = lerSrc('backend/rotas/vendas.js');
    assert.ok(src.includes("router.post('/:id/confirmar-tef'"));
    assert.ok(src.includes("router.post('/:id/cancelar-aguardando-tef'"));
    assert.ok(src.includes('confirmarPagamentoTef'));
  });

  await test('criarVenda desvia para persistirAguardandoTef com flag', () => {
    const src = lerSrc('backend/services/vendas/VendaPagamentoService.js');
    assert.ok(src.includes('flagAguardar'));
    assert.ok(src.includes('persistirAguardandoTef(req, res)'));
  });

  await test('Orquestrador não inicia TEF quando aguardarAutorizacaoTef', () => {
    const src = lerSrc('backend/services/OrquestradorPagamento.js');
    assert.ok(src.includes('aguardarAutorizacaoTef'));
    assert.ok(src.includes("statusPagamento: 'aguardando_pagamento'"));
    assert.ok(src.includes("'aguardando_tef_pdv'"));
  });

  await test('POST /tef/pagar ainda responde 403 de contexto fiscal', () => {
    const src = lerSrc('backend/rotas/tef.js');
    assert.ok(src.includes('autorizarPagamentoFiscal'));
    assert.ok(src.includes('res.status(403).json'));
    assert.ok(src.includes('autorizacaoFiscal.codigo'));
  });

  await test('modal: bloqueio pré-auth não é recusa financeira', () => {
    const sessao = criarSessao({ valor: 1 });
    aplicarEvento(sessao, { tipo: 'ENVIANDO', fonte: 'local' });
    const snap = aplicarEvento(sessao, {
      tipo: 'AUTORIZACAO_NAO_INICIADA',
      codigo: 'TEF_CONTEXTO_FISCAL_AUSENTE',
      fonte: 'local'
    });
    assert.strictEqual(snap.mensagem, MENSAGENS.AUTORIZACAO_NAO_INICIADA);
    assert.strictEqual(snap.resultadoFinanceiro, null);
    assert.notStrictEqual(snap.mensagem, MENSAGENS.NEGADO);
    assert.strictEqual(snap.encerrarStream, true);
    assert.strictEqual(snap.permitirNovaTentativa, true);
    assert.ok(EVENTOS_LOCAIS.AUTORIZACAO_NAO_INICIADA);
  });

  await test('modal: recusa real = Pagamento recusado', () => {
    const sessao = criarSessao({ valor: 1 });
    aplicarEvento(sessao, { tipo: 'ENVIANDO', fonte: 'local' });
    aplicarEvento(sessao, { tipo: 'VINCULO_IDENTIDADE', transacaoId: '8', fonte: 'local' });
    const snap = aplicarEvento(sessao, {
      tipo: 'NEGADO',
      financialState: 'CONFIRMED_DENIED',
      transacaoId: '8',
      fonte: 'local'
    });
    assert.strictEqual(snap.mensagem, MENSAGENS.NEGADO);
    assert.match(snap.mensagem, /não aprovado/i);
    assert.strictEqual(snap.resultadoFinanceiro, 'CONFIRMED_DENIED');
    assert.strictEqual(snap.encerrarStream, true);
  });

  await test('modal: UNKNOWN sem retry e mensagem de verificação', () => {
    const sessao = criarSessao({ valor: 1 });
    aplicarEvento(sessao, { tipo: 'ENVIANDO', fonte: 'local' });
    aplicarEvento(sessao, { tipo: 'VINCULO_IDENTIDADE', transacaoId: '8', fonte: 'local' });
    const snap = aplicarEvento(sessao, {
      tipo: 'TIMEOUT',
      financialState: 'UNKNOWN',
      inconclusivo: true,
      finalizarConsulta: true,
      transacaoId: '8',
      fonte: 'local'
    });
    assert.strictEqual(snap.verificando, true);
    assert.strictEqual(snap.resultadoFinanceiro, 'UNKNOWN');
    assert.strictEqual(snap.mensagem, MENSAGENS.BLOQUEIO_UNKNOWN_FINAL);
    assert.strictEqual(snap.bloqueioRecuperacao, true);
    assert.ok(/aguarde antes de tentar novamente/i.test(snap.mensagem));
    assert.strictEqual(snap.encerrarStream, true);
  });

  await test('modal: aprovação + vínculo conclui', () => {
    const sessao = criarSessao({ valor: 1 });
    aplicarEvento(sessao, { tipo: 'ENVIANDO', fonte: 'local' });
    aplicarEvento(sessao, { tipo: 'VINCULO_IDENTIDADE', transacaoId: '8', fonte: 'local' });
    aplicarEvento(sessao, {
      tipo: 'APROVADO',
      financialState: 'CONFIRMED_SUCCESS',
      transacaoId: '8',
      fonte: 'local'
    });
    aplicarEvento(sessao, { tipo: 'PERSISTINDO_VENDA', fonte: 'local' });
    aplicarEvento(sessao, {
      tipo: 'TEF_VINCULADO',
      vendaId: 71,
      tefVinculada: true,
      fonte: 'local'
    });
    const snap = aplicarEvento(sessao, {
      tipo: 'VENDA_CONCLUIDA',
      vendaId: 71,
      tefVinculada: true,
      fonte: 'local'
    });
    assert.strictEqual(snap.concluido, true);
    assert.strictEqual(snap.mensagem, MENSAGENS.CONCLUIDO);
  });

  await test('serviço aguardando TEF não chama autorizar/CRT', () => {
    const src = lerSrc('backend/services/vendas/VendaAguardandoTefService.js');
    assert.ok(!/require\(['\"]\.\.\/tef\/TefManager['\"]\)/.test(src));
    assert.ok(!/TefManager\.autorizar/.test(src));
    assert.ok(!/TX_START|TX_CONTINUE|TX_FINALIZE/.test(src));
    assert.ok(src.includes("STATUS_AGUARDANDO = 'aguardando_pagamento'"));
    assert.ok(src.includes('vincularTransacaoAVenda'));
  });

  await test('TEF 7 não é alterado pelo serviço de aguardo', () => {
    const src = lerSrc('backend/services/vendas/VendaAguardandoTefService.js');
    assert.ok(!/\btef.?7\b|2897|211139/i.test(src));
  });

  console.log(`\n${passou} ok, ${falhou} falha(s)`);
  if (falhou > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
