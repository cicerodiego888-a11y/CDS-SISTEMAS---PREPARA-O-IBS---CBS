/**
 * Diagnóstico somente leitura da TEF 6.
 * Executar: node tests/tef/tef6-diagnostico-leitura.test.js
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const {
  lerDiagnosticoTef6,
  responderDiagnosticoLeitura
} = require('../../backend/services/tef/tefDiagnosticoLeituraTef6');

let passou = 0;
let falhou = 0;

function test(nome, fn) {
  return Promise.resolve()
    .then(() => fn())
    .then(() => {
      passou += 1;
      console.log(`  OK  ${nome}`);
    })
    .catch((error) => {
      falhou += 1;
      console.error(`  FALHOU  ${nome}`);
      console.error(`         ${error && error.stack ? error.stack : error}`);
    });
}

function repositorioQueFalhaSeEscrever(linha) {
  const chamadas = [];
  return {
    chamadas,
    obterTransacaoPorId(id, callback) {
      chamadas.push(['obterTransacaoPorId', id]);
      callback(null, linha);
    },
    atualizarTransacao() {
      throw new Error('escrita proibida');
    },
    registrarLog() {
      throw new Error('log proibido');
    }
  };
}

function respostaFalsa() {
  return {
    statusCode: 0,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    }
  };
}

async function main() {
  await test('leitura da TEF 6 devolve só os cinco campos do payload', async () => {
    const repository = repositorioQueFalhaSeEscrever({
      id: 6,
      nsu: null,
      autorizacao: null,
      bandeira: null,
      adquirente: null,
      codigo_transacao: null,
      comprovante_cliente: 'NAO-RETORNAR-CLIENTE',
      comprovante_estabelecimento: 'NAO-RETORNAR-LOJA',
      payload_retorno: {
        comprovante_cliente: 'NAO-RETORNAR-PAYLOAD',
        nsu: '2889',
        autorizacao: '211139',
        bandeira: 'Visa',
        adquirente: 'Userede',
        codigo_transacao: '6',
        chave: 'NAO-RETORNAR-CHAVE'
      }
    });
    const resultado = await lerDiagnosticoTef6({ transacaoId: 6, repository });
    assert.deepStrictEqual(resultado, {
      sucesso: true,
      transacaoId: 6,
      nsu: '2889',
      autorizacao: '211139',
      bandeira: 'Visa',
      adquirente: 'Userede',
      codigo_transacao: '6',
      conflitos: []
    });
    assert.deepStrictEqual(repository.chamadas, [['obterTransacaoPorId', 6]]);
    assert.strictEqual(JSON.stringify(resultado).includes('NAO-RETORNAR'), false);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(resultado, 'payload_retorno'), false);
  });

  await test('outro id é recusado sem consultar o repositório', async () => {
    const repository = repositorioQueFalhaSeEscrever(null);
    await assert.rejects(
      () => lerDiagnosticoTef6({ transacaoId: 7, repository }),
      (error) => error.code === 'TEF6_DIAGNOSTICO_RESTRITO'
    );
    assert.strictEqual(repository.chamadas.length, 0);
  });

  await test('operador ausente recebe 401 e não lê a transação', async () => {
    const repository = repositorioQueFalhaSeEscrever(null);
    const res = respostaFalsa();
    await responderDiagnosticoLeitura({ params: { id: '6' }, user: null }, res, { repository });
    assert.strictEqual(res.statusCode, 401);
    assert.strictEqual(res.body.codigo, 'TEF6_DIAGNOSTICO_OPERADOR_NAO_AUTENTICADO');
    assert.strictEqual(repository.chamadas.length, 0);
  });

  await test('operador autenticado lê somente a TEF 6', async () => {
    const repository = repositorioQueFalhaSeEscrever({
      id: 6,
      nsu: '2889',
      autorizacao: '211139',
      bandeira: 'Visa',
      adquirente: 'Userede',
      codigo_transacao: '6',
      payload_retorno: null
    });
    const res = respostaFalsa();
    await responderDiagnosticoLeitura(
      { params: { id: '6' }, user: { id: 1, username: 'Diego' } },
      res,
      { repository }
    );
    assert.strictEqual(res.body.nsu, '2889');
    assert.strictEqual(res.body.codigo_transacao, '6');
    const negada = respostaFalsa();
    await responderDiagnosticoLeitura(
      { params: { id: '5' }, user: { id: 1, username: 'Diego' } },
      negada,
      { repository }
    );
    assert.strictEqual(negada.statusCode, 403);
  });

  await test('o módulo não referencia escrita, reconciliação, lease ou NativeHost', () => {
    const fonte = fs.readFileSync(
      path.join(__dirname, '../../backend/services/tef/tefDiagnosticoLeituraTef6.js'),
      'utf8'
    );
    const proibidos = [
      'atualizarTransacao',
      'registrarLog',
      'reconciliar',
      'garantirRecuperacao',
      'liberarAlocacao',
      'TX_START',
      'TX_CONTINUE',
      'TX_FINALIZE',
      'NativeHost',
      'Destaxa'
    ];
    for (const termo of proibidos) {
      assert.strictEqual(fonte.includes(termo), false, termo);
    }
  });

  console.log(`\n${passou} ok, ${falhou} falha(s)`);
  if (falhou > 0) process.exitCode = 1;
}

main();
