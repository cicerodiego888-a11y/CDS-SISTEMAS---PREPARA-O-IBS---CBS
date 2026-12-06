'use strict';

const assert = require('assert');
const { test, describe } = require('node:test');

const DestaxaRealAdapter = require('../../backend/services/tef/adapters/DestaxaRealAdapter');
const {
  buildPixInput,
  extrairQrPixDaAcao,
  parseAcaoSolicitada,
  extrairEvidenciasRetorno00,
  evidenciarAbortoTimeoutDestaxa
} = require('../../backend/services/tef/destaxa/destaxaProtocolo');
const {
  validarEvidenciasPixParaFinalize,
  resolverRespostaContinuidade
} = require('../../backend/services/tef/destaxa/destaxaCrtCicloOrquestracao');
const { OPERACOES, REAL_TRANSACTION_ENV } = require('../../backend/services/tef/destaxa/destaxaConstantes');
const { classificarIdempotencia } = require('../../backend/services/tef/tefPersistenciaObrigatoria');
const cancelamento = require('../../backend/services/tef/destaxa/destaxaCancelamentoPolitica');

function criarAdapterComArmadilha() {
  const chamadas = [];
  const bridge = new Proxy({}, {
    get(_target, prop) {
      if (prop === 'then') return undefined;
      return (...args) => {
        chamadas.push({ metodo: String(prop), args });
        throw new Error(`bridge.${String(prop)} não deve ser chamado neste teste`);
      };
    }
  });
  return {
    chamadas,
    adapter: new DestaxaRealAdapter(
      { provedor: 'destaxa', ambiente: 'homologacao' },
      { bridge, executionMode: 'in-process' }
    )
  };
}

describe('PIX Destaxa — fluxo completo simulável', () => {
  test('constrói solicitação PIX oficial com apenas transacao_valor', () => {
    const entrada = buildPixInput({ valorCentavos: 100 });
    assert.deepStrictEqual(entrada.campos, { transacao_valor: '1.00' });
  });

  test('extrai QR TXT e PNG sem truncar payload', () => {
    const payload = `00020126580014BR.GOV.BCB.PIX0136${'x'.repeat(8000)}5204000053039865802BR5913EMPRESA6009SAO PAULO62070503***6304ABCD`;
    const txt = extrairQrPixDaAcao(parseAcaoSolicitada(`mensagem=${payload};tipo=TXT;timeout=120`));
    assert.strictEqual(txt.exibirQrTela, true);
    assert.strictEqual(txt.pixCopiaCola, payload);

    const png = extrairQrPixDaAcao(parseAcaoSolicitada(`mensagem=${Buffer.alloc(64, 1).toString('base64')};tipo=PNG;timeout=120`));
    assert.strictEqual(png.exibirQrTela, true);
    assert.strictEqual(png.tipoQr, 'PNG');
  });

  test('QR exige ack de continuidade e não aprova automaticamente', () => {
    const acao = parseAcaoSolicitada('mensagem=00020126580014BR.GOV.BCB.PIX;tipo=TXT');
    const semAck = resolverRespostaContinuidade(acao, []);
    assert.strictEqual(semAck.ok, false);
    assert.strictEqual(semAck.codigo, 'DESTAXA_CICLO_CONTINUIDADE_SEM_RESPOSTA');

    const comAck = resolverRespostaContinuidade(acao, [{ displayAck: true }]);
    assert.strictEqual(comAck.ok, true);
    assert.deepStrictEqual(comAck.resposta, { displayAck: true });
  });

  test('PIX confirmado exige NSU e TXID antes de FINALIZE(0)', () => {
    const nsuSomente = extrairEvidenciasRetorno00({
      saida: 'transacao_nsu=PIXNSU1'
    });
    assert.strictEqual(validarEvidenciasPixParaFinalize(nsuSomente, OPERACOES.PIX).ok, false);

    const completo = extrairEvidenciasRetorno00({
      saida: 'transacao_nsu=PIXNSU1;transacao_autorizacao=TXIDPIX123'
    });
    assert.strictEqual(validarEvidenciasPixParaFinalize(completo, OPERACOES.PIX).ok, true);
  });

  test('timeout é inconclusivo e nunca confirmado como aprovado', () => {
    const timeout = { saida: 'transacao_codigo=09;mensagem=timeout', codigoDestaxa: '09' };
    assert.strictEqual(evidenciarAbortoTimeoutDestaxa({ mensagem: 'timeout' }, '09'), true);
    assert.strictEqual(validarEvidenciasPixParaFinalize(
      extrairEvidenciasRetorno00(timeout),
      OPERACOES.PIX
    ).ok, false);
  });

  test('recusa preserva estado negado sem TXID falso', () => {
    const { adapter, chamadas } = criarAdapterComArmadilha();
    const mapeado = adapter._mapearResultadoCrt({
      sucesso: false,
      codigoDestaxa: '05',
      classificacao: 'DENIED',
      saida: 'mensagem=PIX NEGADO',
      acao: null
    }, { operacao: OPERACOES.PIX });
    assert.strictEqual(mapeado.sucesso, false);
    assert.notStrictEqual(mapeado.status, 'aprovado');
    assert.strictEqual(mapeado.txid, null);
    assert.deepStrictEqual(chamadas, []);
  });

  test('cancelamento de PIX não é promovido por timeout', () => {
    const timeout = cancelamento.mapearResultadoProvedor({
      classificacao: 'TIMEOUT',
      codigoDestaxa: '08'
    });
    assert.strictEqual(timeout.cancelConfirmed, false);
    assert.strictEqual(timeout.financialState, 'UNCHANGED');
  });

  test('persistência aprovada bloqueia novo envio e reenvio é proibido', () => {
    const approved = classificarIdempotencia({
      status: 'aprovado',
      payload_retorno: { financialState: 'CONFIRMED_SUCCESS' }
    });
    assert.strictEqual(approved.acao, 'PRESERVAR_APROVACAO');
    assert.strictEqual(approved.bloquearEnvio, true);

    const pending = classificarIdempotencia({
      status: 'pendente',
      payload_retorno: { financialState: 'UNKNOWN' }
    });
    assert.strictEqual(pending.bloquearEnvio, true);
  });

  test('gate real permanece OFF e PIX sem permit bloqueia antes da DLL', async () => {
    process.env[REAL_TRANSACTION_ENV] = '0';
    const { adapter, chamadas } = criarAdapterComArmadilha();
    const retorno = await adapter.autorizarPagamento({
      tipo: 'pix_tef',
      valor: 1,
      venda_id: 999001
    });
    assert.strictEqual(retorno.sucesso, false);
    assert.strictEqual(retorno.transactionAttempted, false);
    assert.deepStrictEqual(chamadas, []);
  });

  test('integração de venda conserva operação PIX e IDs separados', () => {
    const mapped = criarAdapterComArmadilha().adapter._mapearResultadoCrt({
      sucesso: true,
      codigoDestaxa: '00',
      classificacao: 'SUCCESS',
      saida: 'transacao_nsu=PIXNSU1;transacao_autorizacao=TXIDPIX123',
      evidencias: {
        nsu: 'PIXNSU1',
        autorizacao: 'TXIDPIX123',
        transacao_nsu: 'PIXNSU1',
        transacao_autorizacao: 'TXIDPIX123'
      }
    }, {
      operacao: OPERACOES.PIX,
      vendaId: 501
    });
    assert.strictEqual(mapped.nsu, 'PIXNSU1');
    assert.strictEqual(mapped.txid, 'TXIDPIX123');
    assert.strictEqual(mapped.payloadRetorno.operacao, OPERACOES.PIX);
    assert.strictEqual(mapped.payloadRetorno.txid, 'TXIDPIX123');
  });
});
