/**
 * TEF — cancelamento de forma de pagamento e nova tentativa segura.
 * Sem CRT, TX_START/CONTINUE/FINALIZE, NativeHost ou pinpad.
 *
 * Executar: node tests/tef/tef-cancelar-tentativa-pagamento.test.js
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const Idem = require('../../frontend/shared/js/tefIdempotencia.js');
const Tent = require('../../frontend/shared/js/tefTentativaEstado.js');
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

function ler(rel) {
  return fs.readFileSync(path.join(__dirname, '../..', rel), 'utf8');
}

console.log('\n=== TEF — cancelar tentativa / nova forma ===\n');

test('erro antes da autorização = NOT_STARTED e libera nova forma', () => {
  const c = Tent.classificarTentativa({ autorizacaoIniciada: false }, { falhaAntesEnvio: true });
  assert.strictEqual(c.estado, Tent.ESTADOS.NOT_STARTED);
  assert.strictEqual(c.podeNovaCobranca, true);
  assert.match(Tent.mensagemOperador(c), /não iniciado/i);
});

test('cancelamento confirmado libera nova tentativa', () => {
  const c = Tent.classificarTentativa({
    status: 'cancelado',
    mensagem: 'Transação cancelada pelo operador.',
    retryAllowed: false,
    codigo: '03'
  });
  assert.strictEqual(c.estado, Tent.ESTADOS.CONFIRMED_CANCELLED);
  assert.strictEqual(c.podeNovaCobranca, true);
  assert.match(Tent.mensagemOperador(c), /cancelado/i);
});

test('mensagem "cancelada pelo Client" sem evidência de operador não é cancelamento do cliente', () => {
  const c = Tent.classificarTentativa({
    status: 'negado',
    mensagem: 'Transação cancelada pelo Client.',
    financialState: 'CONFIRMED_DENIED',
    retryAllowed: false,
    codigo: '09'
  });
  assert.notStrictEqual(c.estado, Tent.ESTADOS.CONFIRMED_CANCELLED);
  assert.strictEqual(c.estado, Tent.ESTADOS.CONFIRMED_DECLINED);
});

test('recusa confirmada libera nova tentativa', () => {
  const c = Tent.classificarTentativa({
    status: 'negado',
    financialState: 'CONFIRMED_DENIED',
    codigo: '05',
    retryAllowed: false
  });
  assert.strictEqual(c.estado, Tent.ESTADOS.CONFIRMED_DECLINED);
  assert.strictEqual(c.podeNovaCobranca, true);
});

test('retryAllowed=false em cancelamento NÃO vira inconclusivo na idempotência', () => {
  const c = Idem.classificarResposta({
    status: 'cancelado',
    mensagem: 'Transação cancelada pelo operador.',
    retryAllowed: false,
    codigo: '03'
  });
  assert.strictEqual(c.estado, Idem.ESTADOS.NEGADO);
  assert.strictEqual(c.inconclusivo, false);
  assert.strictEqual(c.negado, true);
  assert.strictEqual(c.cancelado, true);
});

test('09 "pelo Client" com timeout 078 fica inconclusivo (não cancelamento)', () => {
  const c = Idem.classificarResposta({
    status: 'negado',
    mensagem: 'Tempo de resposta foi excedido. Isso pode ser momentaneo. Tente novamente',
    financialState: 'UNKNOWN',
    retryAllowed: false,
    codigo: '09'
  });
  assert.strictEqual(c.inconclusivo, true);
  assert.strictEqual(c.negado, false);
  assert.strictEqual(c.cancelado, undefined);
});

test('nova tentativa após cancelamento usa nova idempotency key', () => {
  let n = 0;
  const g = Idem.criarGerenciador({ gerarId: () => `c-${++n}` });
  const a = g.obterOuCriarChave({ tipo: 'cartao_debito', valor: 1, venda_id: 72 });
  g.marcarEnviado(a.chave);
  g.registrarResultado(a.chave, {
    status: 'cancelado',
    mensagem: 'Transação cancelada pelo operador.',
    codigo: '03',
    retryAllowed: false
  });
  assert.strictEqual(g.snapshot().estado, Idem.ESTADOS.NEGADO);
  const b = g.obterOuCriarChave({ tipo: 'cartao_debito', valor: 1, venda_id: 72 });
  assert.notStrictEqual(a.chave, b.chave);
  assert.strictEqual(b.reutilizada, false);
});

test('UNKNOWN não libera nova cobrança e reutiliza chave', () => {
  let n = 0;
  const g = Idem.criarGerenciador({ gerarId: () => `u-${++n}` });
  const a = g.obterOuCriarChave({ tipo: 'cartao_debito', valor: 1, venda_id: 72 });
  g.marcarEnviado(a.chave);
  g.registrarResultado(a.chave, {
    status: 'pendente',
    codigo: 'TIMEOUT',
    financialState: 'UNKNOWN',
    retryAllowed: false
  });
  assert.strictEqual(g.snapshot().estado, Idem.ESTADOS.INCONCLUSIVO);
  const b = g.obterOuCriarChave({ tipo: 'cartao_debito', valor: 1, venda_id: 72 });
  assert.strictEqual(a.chave, b.chave);
  const t = Tent.classificarTentativa({
    status: 'pendente',
    financialState: 'UNKNOWN',
    inconclusivo: true
  });
  assert.strictEqual(t.podeNovaCobranca, false);
});

test('aprovação tardia / success não libera nova cobrança', () => {
  const t = Tent.classificarTentativa({
    status: 'aprovado',
    financialState: 'CONFIRMED_SUCCESS',
    aprovado: true
  });
  assert.strictEqual(t.estado, Tent.ESTADOS.CONFIRMED_SUCCESS);
  assert.strictEqual(t.podeNovaCobranca, false);
});

test('modal: cancelado permite nova tentativa e encerra', () => {
  const sessao = criarSessao({ valor: 1 });
  aplicarEvento(sessao, { tipo: 'ENVIANDO', fonte: 'local' });
  aplicarEvento(sessao, { tipo: 'VINCULO_IDENTIDADE', transacaoId: '9', fonte: 'local' });
  const snap = aplicarEvento(sessao, {
    tipo: 'CANCELADO',
    financialState: 'CONFIRMED_CANCELLED',
    transacaoId: '9',
    fonte: 'local'
  });
  assert.strictEqual(snap.mensagem, MENSAGENS.CANCELADO);
  assert.strictEqual(snap.permitirNovaTentativa, true);
  assert.strictEqual(snap.encerrarStream, true);
  assert.notStrictEqual(snap.mensagem, MENSAGENS.VERIFICANDO);
});

test('modal: UNKNOWN não diz pagamento não aprovado', () => {
  const sessao = criarSessao({ valor: 1 });
  aplicarEvento(sessao, { tipo: 'ENVIANDO', fonte: 'local' });
  aplicarEvento(sessao, { tipo: 'VINCULO_IDENTIDADE', transacaoId: '9', fonte: 'local' });
  const snap = aplicarEvento(sessao, {
    tipo: 'TIMEOUT',
    financialState: 'UNKNOWN',
    inconclusivo: true,
    transacaoId: '9',
    fonte: 'local'
  });
  assert.strictEqual(snap.verificando, true);
  assert.match(snap.mensagem, /não tente cobrar novamente/i);
  assert.ok(!/não aprovado/i.test(snap.mensagem));
});

test('botão cancelar: callback registrado e executa BLOQUEIO_UNKNOWN_FINAL sem identidade', () => {
  const modal = ler('frontend/pdv/js/pdvTefProcessamentoModal.js');
  assert.ok(modal.includes('__pdvCancelarTentativaTef'));
  assert.ok(modal.includes('tef-proc-cancelar-tentativa'));
  const sessao = criarSessao({ valor: 1 });
  aplicarEvento(sessao, { tipo: 'ENVIANDO', fonte: 'local' });
  aplicarEvento(sessao, { tipo: 'AGUARDANDO_COMUNICACAO', fonte: 'sse' });
  // Sem vínculo: TIMEOUT antigo era ignorado; controle operador deve aplicar.
  const snap = aplicarEvento(sessao, {
    tipo: 'BLOQUEIO_UNKNOWN_FINAL',
    financialState: 'UNKNOWN',
    forcarOperador: true,
    fonte: 'local'
  });
  assert.strictEqual(snap.mensagem, MENSAGENS.BLOQUEIO_UNKNOWN_FINAL);
  assert.strictEqual(snap.bloqueioRecuperacao, true);
  assert.strictEqual(snap.encerrarStream, true);
  assert.strictEqual(snap.permitirCancelarTentativa, false);
  assert.strictEqual(snap.permitirNovaTentativa, false);
});

test('cancelamento confirmado fecha fluxo e libera forma (visual)', () => {
  const sessao = criarSessao({ valor: 1 });
  aplicarEvento(sessao, { tipo: 'ENVIANDO', fonte: 'local' });
  const snap = aplicarEvento(sessao, {
    tipo: 'CANCELAR_TENTATIVA',
    financialState: 'CONFIRMED_CANCELLED',
    forcarOperador: true,
    fonte: 'local'
  });
  assert.strictEqual(snap.resultadoFinanceiro, 'CONFIRMED_CANCELLED');
  assert.strictEqual(snap.permitirNovaTentativa, true);
  assert.strictEqual(snap.encerrarStream, true);
  assert.strictEqual(snap.permitirCancelarTentativa, false);
});

test('recusa confirmada libera forma (visual)', () => {
  const sessao = criarSessao({ valor: 1 });
  aplicarEvento(sessao, { tipo: 'ENVIANDO', fonte: 'local' });
  aplicarEvento(sessao, { tipo: 'VINCULO_IDENTIDADE', transacaoId: '9', fonte: 'local' });
  aplicarEvento(sessao, {
    tipo: 'TIMEOUT',
    financialState: 'UNKNOWN',
    inconclusivo: true,
    transacaoId: '9',
    fonte: 'local'
  });
  const snap = aplicarEvento(sessao, {
    tipo: 'NEGADO',
    financialState: 'CONFIRMED_DENIED',
    forcarOperador: true,
    fonte: 'local'
  });
  assert.strictEqual(snap.resultadoFinanceiro, 'CONFIRMED_DENIED');
  assert.strictEqual(snap.permitirNovaTentativa, true);
  assert.strictEqual(snap.verificando, false);
});

test('Fechar não altera estado financeiro (contrato PDV)', () => {
  const pdv = ler('frontend/pdv/js/pdv.js');
  const modal = ler('frontend/pdv/js/pdvTefProcessamentoModal.js');
  assert.ok(modal.includes('// Fechar = apenas visual; não altera estado financeiro.'));
  assert.ok(!pdv.includes("tef-proc-fechar'));\n        liberarFormaPagamento"));
});

test('pagamento aprovado não é removido pelo cancelar tentativa (contrato)', () => {
  const pdv = ler('frontend/pdv/js/pdv.js');
  assert.ok(pdv.includes('TEF_APROVADO_EXIGE_ESTORNO'));
  assert.ok(pdv.includes('aprovado_exige_estorno'));
  const t = Tent.classificarTentativa({
    status: 'aprovado',
    financialState: 'CONFIRMED_SUCCESS',
    aprovado: true
  });
  assert.strictEqual(t.podeNovaCobranca, false);
});

test('UNKNOWN após cancelar mantém bloqueio financeiro e não fica presa em processamento', () => {
  const sessao = criarSessao({ valor: 1 });
  aplicarEvento(sessao, { tipo: 'ENVIANDO', fonte: 'local' });
  aplicarEvento(sessao, { tipo: 'AGUARDANDO_COMUNICACAO', fonte: 'sse' });
  const snap = aplicarEvento(sessao, {
    tipo: 'BLOQUEIO_UNKNOWN_FINAL',
    codigo: 'TEF_RESULTADO_DESCONHECIDO',
    fonte: 'local'
  });
  assert.strictEqual(snap.resultadoFinanceiro, 'UNKNOWN');
  assert.strictEqual(snap.bloqueioRecuperacao, true);
  assert.strictEqual(snap.indeterminado, false);
  assert.strictEqual(snap.encerrarStream, true);
  assert.match(snap.mensagem, /permanece bloqueada/i);
});

test('PDV: libera forma sem cancelar venda e tem Cancelar tentativa', () => {
  const pdv = ler('frontend/pdv/js/pdv.js');
  assert.ok(pdv.includes('liberarFormaPagamentoTefPdv'));
  assert.ok(pdv.includes('liberarFormaPagamentoLocalPdv'));
  assert.ok(pdv.includes('__pdvCancelarTentativaTef'));
  assert.ok(pdv.includes('/liberar-forma-tef'));
  assert.ok(pdv.includes('BLOQUEIO_UNKNOWN_FINAL'));
  assert.ok(pdv.includes('logCancelarTentativaTefPdv'));
  assert.ok(pdv.includes('TEF_APROVADO_EXIGE_ESTORNO'));
  assert.ok(!pdv.includes("await cancelarVendaAguardandoTefPdv(vendaAguardandoTefId);\n                    showNotification(\n                        (retornoTef && (retornoTef.mensagem || retornoTef.error))\n                            || 'Pagamento recusado.'"));
  assert.ok(pdv.includes('podeNovaCobranca'));
  const modal = ler('frontend/pdv/js/pdvTefProcessamentoModal.js');
  assert.ok(modal.includes('tef-proc-cancelar-tentativa'));
  assert.ok(modal.includes('Cancelar tentativa'));
  // Fechar não chama liberar/cancelar financeiro
  assert.ok(modal.includes('fechar(true)'));
  assert.ok(!/tef-proc-fechar[\s\S]{0,200}liberar-forma-tef/.test(modal));
});

test('rota liberar-forma-tef e serviço preservam evidências', () => {
  const rotas = ler('backend/rotas/vendas.js');
  assert.ok(rotas.includes("router.post('/:id/liberar-forma-tef'"));
  const svc = ler('backend/services/vendas/VendaAguardandoTefService.js');
  assert.ok(svc.includes('liberarFormaPagamentoTef'));
  assert.ok(svc.includes('TEF_FORMA_PAGAMENTO_LIBERADA'));
  assert.ok(svc.includes('TEF_APROVADO_EXIGE_ESTORNO'));
  assert.ok(svc.includes('TEF_RESULTADO_DESCONHECIDO'));
  assert.ok(!/TX_START|TX_CONTINUE|TX_FINALIZE/.test(svc));
});

test('index carrega tefTentativaEstado', () => {
  const html = ler('frontend/pdv/index.html');
  assert.ok(html.includes('tefTentativaEstado.js'));
});

test('TEF 7 não é referenciado nesta correção', () => {
  const svc = ler('backend/services/vendas/VendaAguardandoTefService.js');
  assert.ok(!/\b2897\b|\b211139\b/.test(svc));
});

console.log(`\n${passou} ok, ${falhou} falha(s)`);
if (falhou > 0) process.exitCode = 1;
