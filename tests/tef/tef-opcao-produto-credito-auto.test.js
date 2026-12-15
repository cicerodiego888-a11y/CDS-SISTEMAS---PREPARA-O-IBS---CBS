'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const vm = require('vm');

function carregarContinuidade() {
  const arquivo = path.join(
    __dirname,
    '..',
    '..',
    'frontend',
    'pdv',
    'js',
    'pdvTefContinuidade.js'
  );
  const codigo = fs.readFileSync(arquivo, 'utf8');
  const sandbox = { console, setTimeout, clearTimeout };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(codigo, sandbox, { filename: 'pdvTefContinuidade.js' });
  return sandbox.PdvTefContinuidade;
}

describe('TEF OPCAO produto crédito — auto seleção', () => {
  it('escolhe Credito-Userede para cartao_credito e ignora Private Label', () => {
    const Cont = carregarContinuidade();
    const escolhida = Cont.resolverOpcaoProdutoAutomatica({
      tipo: 'OPCAO',
      chave: 'transacao_produto',
      opcoes: ['Credito-Userede', 'Private Label-Userede'],
      timeout: '120'
    }, { modalidade: 'cartao_credito' });
    assert.equal(escolhida, 'Credito-Userede');
  });

  it('escolhe Debito-Userede para cartao_debito', () => {
    const Cont = carregarContinuidade();
    const escolhida = Cont.resolverOpcaoProdutoAutomatica({
      tipo: 'OPCAO',
      chave: 'transacao_produto',
      opcoes: ['Debito-Userede', 'Private Label-Userede']
    }, { tipo: 'cartao_debito' });
    assert.equal(escolhida, 'Debito-Userede');
  });

  it('sem modalidade ainda escolhe Credito-Userede (caixa não vê Private Label)', () => {
    const Cont = carregarContinuidade();
    const escolhida = Cont.resolverOpcaoProdutoAutomatica({
      tipo: 'OPCAO',
      chave: 'transacao_produto',
      mensagem: 'Produto',
      opcoes: ['Credito-Userede', 'Private Label-Userede']
    }, {});
    assert.equal(escolhida, 'Credito-Userede');
  });

  it('solicitarRespostaOperador não abre modal para produto Userede', async () => {
    const Cont = carregarContinuidade();
    const r = await Cont.solicitarRespostaOperador({
      tipo: 'OPCAO',
      chave: 'transacao_produto',
      mensagem: 'Produto',
      opcoes: ['Credito-Userede', 'Private Label-Userede']
    }, { modalidade: 'cartao_credito' });
    assert.equal(r.ok, true);
    assert.equal(r.automatico, true);
    assert.equal(r.resposta.informacao, 'Credito-Userede');
  });

  it('não auto-escolhe OPCAO genérica Credito/Debito/Voucher sem produto', () => {
    const Cont = carregarContinuidade();
    const escolhida = Cont.resolverOpcaoProdutoAutomatica({
      tipo: 'OPCAO',
      chave: 'transacao_tipo',
      opcoes: ['Credito', 'Debito', 'Voucher']
    }, { modalidade: 'cartao_credito' });
    assert.equal(escolhida, null);
  });
});
