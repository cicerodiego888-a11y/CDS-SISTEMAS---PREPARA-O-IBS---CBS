'use strict';

process.env.CDS_TEST_ISOLAR_BANCO = '1';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3');
const { CODIGOS_RESULTADO } = require('../../backend/services/tef/destaxa/destaxaConstantes');
const {
  avaliarLiberacaoNovaTentativa,
  planejarNovaTentativa,
  vendaComercialPermiteNovaTentativa,
  reterTravaReconciliacao,
  RESULTADOS
} = require('../../backend/services/vendas/vendaReconciliacaoInterrompida');
const tefTentativa = require('../../frontend/shared/js/tefTentativaEstado');
const tefIdempotencia = require('../../frontend/shared/js/tefIdempotencia');

const MENSAGEM = 'Pagamento não realizado. Nenhuma cobrança foi confirmada. A venda foi preservada e você pode tentar novamente.';

function corpo176() {
  return {
    id: 176,
    venda_id: 220,
    tipo: 'pix_tef',
    status: 'nao_realizada',
    valor: 8,
    nsu: null,
    autorizacao: null,
    codigo: '09',
    financialState: 'TIMEOUT',
    inconclusivo: false,
    sucesso: false,
    mensagem: 'Tempo esgotado na leitura do QR Code. Transação finalizada sem cobrança.',
    pix_copia_cola: 'qr-anterior-nao-reutilizar'
  };
}

function resposta422(resultado) {
  const liberacao = avaliarLiberacaoNovaTentativa(resultado);
  return {
    ...resultado,
    httpStatus: 422,
    resultado_financeiro: liberacao.resultado_financeiro,
    permite_nova_tentativa: liberacao.permite_nova_tentativa === true,
    dispara_automatico: false
  };
}

describe('TEF-RETRY-01 nova tentativa na mesma venda', () => {
  it('código 09 oficial é cancelamento pelo Client, não aprovação', () => {
    assert.equal(CODIGOS_RESULTADO['09'].sucesso, false);
    assert.equal(CODIGOS_RESULTADO['09'].descricao, 'Transação cancelada pelo Client.');
  });

  it('09 com nao_realizada e sem captura libera nova tentativa', () => {
    const liberacao = avaliarLiberacaoNovaTentativa(corpo176());
    assert.equal(liberacao.resultado_financeiro, RESULTADOS.NAO_REALIZADO_CONFIRMADO);
    assert.equal(liberacao.permite_nova_tentativa, true);
    assert.equal(liberacao.dispara_automatico, false);
  });

  it('HTTP 422 preserva o resultado financeiro estruturado', () => {
    const resposta = resposta422(corpo176());
    assert.equal(resposta.httpStatus, 422);
    assert.equal(resposta.status, 'nao_realizada');
    assert.equal(resposta.codigo, '09');
    assert.equal(resposta.nsu, null);
    assert.equal(resposta.autorizacao, null);
    assert.equal(resposta.permite_nova_tentativa, true);
    assert.equal(resposta.venda_id, 220);
    assert.equal(resposta.id, 176);
  });

  it('422 genérico sem prova financeira não vira não realizado', () => {
    const resposta = resposta422({
      sucesso: false,
      codigo: 'TEF_ERRO',
      status: 'erro',
      financialState: 'UNKNOWN',
      mensagem: 'falha técnica'
    });
    assert.equal(resposta.permite_nova_tentativa, false);
    assert.notEqual(resposta.resultado_financeiro, RESULTADOS.NAO_REALIZADO_CONFIRMADO);
  });

  it('frontend trata 176 como não realizado e não como desconhecido', () => {
    const classe = tefTentativa.classificarTentativa(resposta422(corpo176()), { httpStatus: 422 });
    assert.equal(classe.mensagemChave, 'NAO_REALIZADO');
    assert.equal(classe.podeNovaCobranca, true);
    assert.equal(tefTentativa.mensagemOperador(classe), MENSAGEM);
  });

  it('nova tentativa usa a mesma venda e outra identidade, sem QR antigo', () => {
    const plano = planejarNovaTentativa(corpo176(), {
      status_venda: 'aguardando_pagamento',
      confirmado_operador: true
    });
    assert.equal(plano.permite, true);
    assert.equal(plano.venda_id, 220);
    assert.equal(plano.transacao_anterior_id, 176);
    assert.equal(plano.transacao_anterior_preservada, true);
    assert.equal(plano.nova_identidade, true);
    assert.equal(plano.reutiliza_qr, false);
    assert.equal(plano.reutiliza_idempotencia, false);
    assert.equal(plano.pix_copia_cola, null);
    assert.equal(plano.nsu, null);
    assert.equal(plano.dispara_automatico, false);
    assert.equal(plano.produtos_preservados, true);
    assert.equal(plano.venda_cancelada, false);
  });

  it('sem confirmação do operador não dispara a nova tentativa', () => {
    const plano = planejarNovaTentativa(corpo176(), {
      status_venda: 'aguardando_pagamento',
      confirmado_operador: false
    });
    assert.equal(plano.permite, false);
    assert.equal(plano.motivo, 'AGUARDA_CONFIRMACAO');
    assert.equal(plano.dispara_automatico, false);
  });

  it('UNKNOWN, pendente, timeout inconclusivo e aprovado bloqueiam', () => {
    assert.equal(avaliarLiberacaoNovaTentativa({
      status: 'pendente', financialState: 'UNKNOWN', codigo: '09', nsu: null, autorizacao: null
    }).permite_nova_tentativa, false);
    assert.equal(avaliarLiberacaoNovaTentativa({
      status: 'pendente', financialState: 'TIMEOUT', codigo: 'TIMEOUT', nsu: null, autorizacao: null
    }).permite_nova_tentativa, false);
    assert.equal(avaliarLiberacaoNovaTentativa({
      status: 'aprovado', financialState: 'CONFIRMED_SUCCESS', nsu: '1', autorizacao: '2'
    }).permite_nova_tentativa, false);
    const desconhecido = tefTentativa.classificarTentativa({
      status: 'pendente', financialState: 'UNKNOWN', codigo: '09'
    });
    assert.equal(desconhecido.podeNovaCobranca, false);
    assert.notEqual(desconhecido.mensagemChave, 'NAO_REALIZADO');
  });

  it('código 09 sem status nao_realizada não libera', () => {
    const liberacao = avaliarLiberacaoNovaTentativa({
      status: 'negado',
      codigo: '09',
      financialState: 'DENIED',
      nsu: null,
      autorizacao: null
    });
    assert.equal(liberacao.permite_nova_tentativa, false);
  });

  it('venda concluída ou cancelada não é retomada', () => {
    assert.equal(vendaComercialPermiteNovaTentativa('concluida'), false);
    assert.equal(vendaComercialPermiteNovaTentativa('cancelada'), false);
    assert.equal(vendaComercialPermiteNovaTentativa('aguardando_pagamento'), true);
    const plano = planejarNovaTentativa(corpo176(), {
      status_venda: 'cancelada',
      confirmado_operador: true
    });
    assert.equal(plano.permite, false);
    assert.equal(plano.motivo, 'VENDA_COMERCIAL_ENCERRADA');
  });

  it('trava impede duas reconciliações concorrentes da mesma tentativa', () => {
    const primeira = reterTravaReconciliacao(220, 176);
    const segunda = reterTravaReconciliacao(220, 176);
    assert.equal(primeira.ok, true);
    assert.equal(segunda.ok, false);
    assert.equal(segunda.conflito, 'RECONCILIACAO_EM_CURSO');
    primeira.liberar();
  });

  it('não realizada gera nova chave; inconclusivo reutiliza a mesma solicitação', () => {
    const idem = tefIdempotencia.criarGerenciador({
      gerarId: (() => {
        let n = 0;
        return () => `id-${++n}`;
      })()
    });
    const op = { venda_id: 220, tipo: 'pix_tef', valor: 8, parcelas: 1 };
    const primeira = idem.obterOuCriarChave(op);
    idem.marcarEnviado(primeira.chave);
    idem.registrarResultado(primeira.chave, corpo176());
    const segunda = idem.obterOuCriarChave(op);
    assert.equal(segunda.reutilizada, false);
    assert.notEqual(segunda.chave, primeira.chave);

    const travada = idem.obterOuCriarChave(op);
    idem.marcarEnviado(travada.chave);
    idem.registrarResultado(travada.chave, {
      status: 'pendente',
      financialState: 'UNKNOWN',
      codigo: 'TIMEOUT'
    });
    const repetida = idem.obterOuCriarChave(op);
    assert.equal(repetida.reutilizada, true);
    assert.equal(repetida.chave, travada.chave);
  });

  it('histórico da tentativa e os produtos permanecem no banco isolado', async () => {
    const db = new sqlite3.Database(':memory:');
    const run = (sql, params = []) => new Promise((resolve, reject) => {
      db.run(sql, params, function onRun(err) {
        if (err) reject(err);
        else resolve(this);
      });
    });
    const all = (sql, params = []) => new Promise((resolve, reject) => {
      db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows)));
    });
    await run(`CREATE TABLE vendas (id INTEGER PRIMARY KEY, total REAL, status TEXT)`);
    await run(`CREATE TABLE vendas_itens (id INTEGER PRIMARY KEY, venda_id INTEGER, produto TEXT, quantidade REAL, total REAL)`);
    await run(`CREATE TABLE tef_transacoes (
      id INTEGER PRIMARY KEY, venda_id INTEGER, status TEXT, valor REAL, nsu TEXT,
      autorizacao TEXT, idempotency_key TEXT, pix_copia_cola TEXT
    )`);
    await run(`INSERT INTO vendas (id, total, status) VALUES (220, 8, 'aguardando_pagamento')`);
    await run(`INSERT INTO vendas_itens (id, venda_id, produto, quantidade, total) VALUES (1, 220, 'DISCO', 1, 8)`);
    await run(`INSERT INTO tef_transacoes (id, venda_id, status, valor, nsu, autorizacao, idempotency_key, pix_copia_cola)
      VALUES (176, 220, 'nao_realizada', 8, NULL, NULL, 'pdv-op-antiga', 'qr-anterior')`);

    const plano = planejarNovaTentativa(corpo176(), {
      status_venda: 'aguardando_pagamento',
      confirmado_operador: true
    });
    assert.equal(plano.permite, true);
    await run(`INSERT INTO tef_transacoes (id, venda_id, status, valor, nsu, autorizacao, idempotency_key, pix_copia_cola)
      VALUES (177, ?, 'pendente', 8, NULL, NULL, 'pdv-op-nova', ?)`,
      [plano.venda_id, plano.pix_copia_cola]);

    const tefs = await all(`SELECT * FROM tef_transacoes ORDER BY id`);
    const itens = await all(`SELECT * FROM vendas_itens WHERE venda_id = 220`);
    const venda = await all(`SELECT * FROM vendas WHERE id = 220`);
    assert.equal(tefs.length, 2);
    assert.equal(tefs[0].id, 176);
    assert.equal(tefs[0].status, 'nao_realizada');
    assert.equal(tefs[0].idempotency_key, 'pdv-op-antiga');
    assert.equal(tefs[0].pix_copia_cola, 'qr-anterior');
    assert.equal(tefs[1].id, 177);
    assert.equal(tefs[1].venda_id, 220);
    assert.equal(tefs[1].pix_copia_cola, null);
    assert.notEqual(tefs[1].idempotency_key, tefs[0].idempotency_key);
    assert.equal(itens[0].produto, 'DISCO');
    assert.equal(itens[0].total, 8);
    assert.equal(venda[0].status, 'aguardando_pagamento');
    db.close();
  });

  it('a tela não cobra ao oferecer a nova tentativa', () => {
    const pdv = fs.readFileSync(path.join(__dirname, '../../frontend/pdv/js/pdv.js'), 'utf8');
    const inicio = pdv.indexOf('function oferecerNovaTentativaPagamentoPdv');
    const fim = pdv.indexOf('window.__pdvCancelarTentativaTef', inicio);
    const trecho = pdv.slice(inicio, fim);
    assert.match(trecho, /Tentar pagamento novamente/);
    assert.match(trecho, /window\.confirm\(/);
    assert.doesNotMatch(trecho, /\/tef\/pagar/);
    assert.match(trecho, /abrirTelaPagamento\(/);
  });
});
