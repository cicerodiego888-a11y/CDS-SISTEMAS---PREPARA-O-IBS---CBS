/**
 * TEF-UX-02 — identidade SSE e progresso visual.
 * Executar: node tests/tef/pdv-tef-progresso-visual.test.js
 */
'use strict';

const assert = require('assert');
const {
  criarSessao,
  aplicarEvento,
  MENSAGENS
} = require('../../frontend/pdv/js/pdvTefProgressoVisual.js');

let passou = 0;
let falhou = 0;

function test(nome, fn) {
  try {
    fn();
    passou += 1;
    console.log(`  OK  ${nome}`);
  } catch (error) {
    falhou += 1;
    console.error(`  FALHOU  ${nome}`);
    console.error(`         ${error && error.stack ? error.stack : error}`);
  }
}

test('1) SSE sem identidade antes do vínculo: financeiro ignorado', () => {
  const sessao = criarSessao({ valor: 1 });
  aplicarEvento(sessao, { tipo: 'ENVIANDO', fonte: 'local' });
  const snap = aplicarEvento(sessao, {
    tipo: 'APROVADO',
    financialState: 'CONFIRMED_SUCCESS',
    fonte: 'sse'
  });
  assert.strictEqual(snap.resultadoFinanceiro, null);
  assert.strictEqual(snap.concluido, false);
  assert.ok(snap.eventosIgnorados >= 1);
  assert.ok(snap.bufferPendentes === 0 || snap.bufferPendentes >= 0);
});

test('2) SSE sem identidade depois do vínculo: ignorado', () => {
  const sessao = criarSessao({ valor: 1 });
  aplicarEvento(sessao, { tipo: 'ENVIANDO', fonte: 'local' });
  const aposVinculo = aplicarEvento(sessao, { tipo: 'VINCULO_IDENTIDADE', transacaoId: '6', fonte: 'local' });
  const antes = aposVinculo.mensagem;
  const snap = aplicarEvento(sessao, { tipo: 'APROVADO', financialState: 'CONFIRMED_SUCCESS', fonte: 'sse' });
  assert.strictEqual(snap.resultadoFinanceiro, null);
  assert.strictEqual(snap.mensagem, antes);
  assert.ok(snap.eventosIgnorados >= 1);
});

test('3) evento com identidade diferente: ignorado', () => {
  const sessao = criarSessao({ valor: 1 });
  aplicarEvento(sessao, { tipo: 'ENVIANDO', fonte: 'local' });
  aplicarEvento(sessao, { tipo: 'VINCULO_IDENTIDADE', transacaoId: '6', fonte: 'local' });
  aplicarEvento(sessao, { tipo: 'PROCESSANDO', transacaoId: '6', fonte: 'sse' });
  const snap = aplicarEvento(sessao, {
    tipo: 'APROVADO',
    transacaoId: '99',
    financialState: 'CONFIRMED_SUCCESS',
    fonte: 'sse'
  });
  assert.strictEqual(snap.etapa, 'PROCESSANDO');
  assert.strictEqual(snap.resultadoFinanceiro, null);
});

test('4) evento local de início: aceito somente pelo fluxo atual', () => {
  const sessao = criarSessao({ valor: 1 });
  const local = aplicarEvento(sessao, { tipo: 'ENVIANDO', fonte: 'local' });
  assert.strictEqual(local.etapa, 'ENVIANDO');
  const sse = aplicarEvento(criarSessao({ valor: 1 }), { tipo: 'ENVIANDO', fonte: 'sse' });
  assert.notStrictEqual(sse.etapa, 'ENVIANDO');
  assert.ok(sse.eventosIgnorados >= 1);
});

test('5) evento correto após vínculo atualiza a etapa', () => {
  const sessao = criarSessao({ valor: 1 });
  aplicarEvento(sessao, { tipo: 'ENVIANDO', fonte: 'local' });
  aplicarEvento(sessao, { tipo: 'VINCULO_IDENTIDADE', transacaoId: '6', fonte: 'local' });
  const snap = aplicarEvento(sessao, { tipo: 'INSIRA_CARTAO', transacaoId: '6', fonte: 'sse' });
  assert.strictEqual(snap.etapa, 'AGUARDANDO_CARTAO');
  assert.strictEqual(snap.mensagem, MENSAGENS.AGUARDANDO_CARTAO);
});

test('6) evento atrasado não retrocede', () => {
  const sessao = criarSessao({ valor: 1 });
  aplicarEvento(sessao, { tipo: 'ENVIANDO', fonte: 'local' });
  aplicarEvento(sessao, { tipo: 'VINCULO_IDENTIDADE', transacaoId: '6', fonte: 'local' });
  aplicarEvento(sessao, { tipo: 'PROCESSANDO', transacaoId: '6', fonte: 'sse' });
  const snap = aplicarEvento(sessao, { tipo: 'INSIRA_CARTAO', transacaoId: '6', fonte: 'sse' });
  assert.strictEqual(snap.etapa, 'PROCESSANDO');
  assert.strictEqual(snap.mensagem, MENSAGENS.PROCESSANDO);
});

test('7) evento duplicado não duplica avanço', () => {
  const sessao = criarSessao({ valor: 1 });
  aplicarEvento(sessao, { tipo: 'ENVIANDO', fonte: 'local' });
  aplicarEvento(sessao, { tipo: 'VINCULO_IDENTIDADE', transacaoId: '6', fonte: 'local' });
  aplicarEvento(sessao, { tipo: 'APROVADO', financialState: 'CONFIRMED_SUCCESS', transacaoId: '6', fonte: 'sse' });
  const snap = aplicarEvento(sessao, {
    tipo: 'APROVADO',
    financialState: 'CONFIRMED_SUCCESS',
    transacaoId: '6',
    fonte: 'sse'
  });
  assert.strictEqual(snap.etapa, 'RESULTADO_RECEBIDO');
  assert.strictEqual(snap.concluido, false);
});

test('8) reconexão SSE mantém estado e identidade', () => {
  const sessao = criarSessao({ valor: 1 });
  aplicarEvento(sessao, { tipo: 'ENVIANDO', fonte: 'local' });
  aplicarEvento(sessao, { tipo: 'VINCULO_IDENTIDADE', transacaoId: '6', fonte: 'local' });
  aplicarEvento(sessao, { tipo: 'PROCESSANDO', transacaoId: '6', fonte: 'sse' });
  const snap = aplicarEvento(sessao, { tipo: 'CONECTADO', fonte: 'sse' });
  assert.strictEqual(snap.transacaoId, '6');
  assert.strictEqual(snap.etapa, 'PROCESSANDO');
  assert.strictEqual(snap.mensagem, MENSAGENS.PROCESSANDO);
  assert.strictEqual(snap.concluido, false);
});

test('9) aprovado sem venda persistida não conclui visualmente', () => {
  const sessao = criarSessao({ valor: 1 });
  aplicarEvento(sessao, { tipo: 'ENVIANDO', fonte: 'local' });
  aplicarEvento(sessao, { tipo: 'VINCULO_IDENTIDADE', transacaoId: '6', fonte: 'local' });
  aplicarEvento(sessao, { tipo: 'APROVADO', financialState: 'CONFIRMED_SUCCESS', transacaoId: '6', fonte: 'local' });
  const snap = aplicarEvento(sessao, { tipo: 'VENDA_CONCLUIDA', vendaId: 70, tefVinculada: false, fonte: 'local' });
  assert.strictEqual(snap.concluido, false);
});

test('10) venda persistida e TEF vinculado permite conclusão visual', () => {
  const sessao = criarSessao({ valor: 1 });
  aplicarEvento(sessao, { tipo: 'ENVIANDO', fonte: 'local' });
  aplicarEvento(sessao, { tipo: 'VINCULO_IDENTIDADE', transacaoId: '6', fonte: 'local' });
  aplicarEvento(sessao, { tipo: 'APROVADO', financialState: 'CONFIRMED_SUCCESS', transacaoId: '6', fonte: 'local' });
  aplicarEvento(sessao, { tipo: 'PERSISTINDO_VENDA', fonte: 'local' });
  aplicarEvento(sessao, { tipo: 'TEF_VINCULADO', vendaId: 70, tefVinculada: true, fonte: 'local' });
  const snap = aplicarEvento(sessao, {
    tipo: 'VENDA_CONCLUIDA',
    vendaId: 70,
    tefVinculada: true,
    fonte: 'local'
  });
  assert.strictEqual(snap.concluido, true);
  assert.strictEqual(snap.mensagem, MENSAGENS.CONCLUIDO);
});

test('buffer: financeiro com id antes do vínculo aplica após VINCULO_IDENTIDADE', () => {
  const sessao = criarSessao({ valor: 1 });
  aplicarEvento(sessao, { tipo: 'ENVIANDO', fonte: 'local' });
  aplicarEvento(sessao, { tipo: 'INSIRA_CARTAO', transacaoId: '6', fonte: 'sse' });
  assert.strictEqual(sessao.etapa, 'ENVIANDO');
  assert.ok(sessao.bufferPendentes.length >= 1);
  const snap = aplicarEvento(sessao, { tipo: 'VINCULO_IDENTIDADE', transacaoId: '6', fonte: 'local' });
  assert.strictEqual(snap.transacaoId, '6');
  assert.strictEqual(snap.etapa, 'AGUARDANDO_CARTAO');
  assert.strictEqual(snap.bufferPendentes, 0);
});

test('timeout/UNKNOWN permanece em verificação', () => {
  const sessao = criarSessao({ valor: 1 });
  aplicarEvento(sessao, { tipo: 'ENVIANDO', fonte: 'local' });
  aplicarEvento(sessao, { tipo: 'VINCULO_IDENTIDADE', transacaoId: '6', fonte: 'local' });
  const snap = aplicarEvento(sessao, {
    tipo: 'ERRO_COMUNICACAO',
    codigo: 'TIMEOUT',
    financialState: 'UNKNOWN',
    transacaoId: '6',
    fonte: 'sse'
  });
  assert.strictEqual(snap.verificando, true);
  assert.strictEqual(snap.resultadoFinanceiro, 'UNKNOWN');
  assert.notStrictEqual(snap.mensagem, MENSAGENS.NEGADO);
  assert.strictEqual(snap.mensagem, MENSAGENS.VERIFICANDO);
  assert.strictEqual(snap.encerrarStream, true);
});

test('AUTORIZACAO_NAO_INICIADA encerra sem recusa financeira', () => {
  const sessao = criarSessao({ valor: 1 });
  aplicarEvento(sessao, { tipo: 'ENVIANDO', fonte: 'local' });
  const snap = aplicarEvento(sessao, {
    tipo: 'AUTORIZACAO_NAO_INICIADA',
    codigo: 'TEF_CONTEXTO_FISCAL_AUSENTE',
    fonte: 'local'
  });
  assert.strictEqual(snap.mensagem, MENSAGENS.AUTORIZACAO_NAO_INICIADA);
  assert.strictEqual(snap.resultadoFinanceiro, null);
  assert.strictEqual(snap.encerrarStream, true);
});

test('NEGADO exibe Pagamento recusado com escolha de forma', () => {
  const sessao = criarSessao({ valor: 1 });
  aplicarEvento(sessao, { tipo: 'ENVIANDO', fonte: 'local' });
  aplicarEvento(sessao, { tipo: 'VINCULO_IDENTIDADE', transacaoId: '6', fonte: 'local' });
  const snap = aplicarEvento(sessao, {
    tipo: 'NEGADO',
    financialState: 'CONFIRMED_DENIED',
    transacaoId: '6',
    fonte: 'local'
  });
  assert.strictEqual(snap.mensagem, MENSAGENS.NEGADO);
  assert.match(snap.mensagem, /recusado/i);
});

console.log(`\n${passou} ok, ${falhou} falha(s)`);
if (falhou > 0) process.exitCode = 1;
