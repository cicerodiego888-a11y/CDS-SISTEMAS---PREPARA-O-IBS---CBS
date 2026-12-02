'use strict';

/**
 * PIX-TEF-01 — PIX Destaxa (DLL operação PIX) com permit TEF-28 tipado.
 * Sem TX_START real, sem gate ON, sem cobrança, sem alterar ledger oficial.
 */

const assert = require('assert');
const { describe, it, before } = require('node:test');

const DestaxaRealAdapter = require('../../backend/services/tef/adapters/DestaxaRealAdapter');
const {
  OPERACOES,
  OPERACOES_REAIS_PERMITIDAS,
  OPERACOES_REAIS_SUPORTADAS,
  BUFFER_SAIDA_BYTES_SUGERIDO,
  REAL_TRANSACTION_ENV,
  ERROS,
  transacaoRealHabilitada
} = require('../../backend/services/tef/destaxa/destaxaConstantes');
const {
  buildPixInput,
  buildCrtInput,
  extrairQrPixDaAcao,
  ehExibicaoQrPix,
  parseAcaoSolicitada
} = require('../../backend/services/tef/destaxa/destaxaProtocolo');
const {
  resolverRespostaContinuidade
} = require('../../backend/services/tef/destaxa/destaxaCrtCicloOrquestracao');
const { DestaxaNativeBridge } = (() => {
  try {
    return { DestaxaNativeBridge: require('../../backend/services/tef/destaxa/DestaxaNativeBridge') };
  } catch (_) {
    return { DestaxaNativeBridge: null };
  }
})();

function criarBridgeArmadilha() {
  const chamadas = [];
  const proxy = new Proxy({}, {
    get(_t, prop) {
      if (prop === 'then') return undefined;
      return (...args) => {
        chamadas.push({ metodo: String(prop), args });
        throw new Error(`bridge.${String(prop)} não deve ser chamado neste teste`);
      };
    }
  });
  return { proxy, chamadas };
}

describe('PIX-TEF-01 Destaxa', () => {
  let adapter;
  let armadilha;

  before(() => {
    process.env[REAL_TRANSACTION_ENV] = '0';
    armadilha = criarBridgeArmadilha();
    adapter = new DestaxaRealAdapter(
      { provedor: 'destaxa', ambiente: 'homologacao' },
      {
        bridge: armadilha.proxy,
        sdkDetector: new Proxy({}, {
          get: () => () => {
            throw new Error('sdkDetector não deve ser chamado neste bloqueio');
          }
        }),
        configService: {
          obterConfiguracao: async () => {
            throw new Error('obterConfiguracao não deve rodar após rejeição PIX');
          },
          validarConfiguracao: () => {
            throw new Error('validarConfiguracao não deve rodar após rejeição PIX');
          }
        }
      }
    );
  });

  it('PIX mapeia para OPERACOES.PIX e nunca CRT', () => {
    assert.strictEqual(adapter._resolverOperacao({ tipo: 'pix_tef' }), OPERACOES.PIX);
    assert.strictEqual(adapter._resolverOperacao({ tipo: 'pix' }), OPERACOES.PIX);
    assert.notStrictEqual(adapter._resolverOperacao({ tipo: 'pix_tef' }), OPERACOES.CRT);
    assert.strictEqual(adapter._resolverOperacao({ tipo: 'debito' }), OPERACOES.CRT);
    assert.strictEqual(adapter._resolverOperacao({ tipo: 'credito' }), OPERACOES.CRT);
  });

  it('OPERACOES_REAIS_SUPORTADAS inclui PIX; allowlist global permanece CRT', () => {
    assert.deepStrictEqual([...OPERACOES_REAIS_PERMITIDAS], ['CRT']);
    assert.ok(OPERACOES_REAIS_SUPORTADAS.includes('PIX'));
    assert.ok(OPERACOES_REAIS_SUPORTADAS.includes('CRT'));
  });

  it('buildPixInput usa somente transacao_valor (sem campos de cartão)', () => {
    const pix = buildPixInput({ valorCentavos: 100 });
    assert.strictEqual(pix.campos.transacao_valor, '1.00');
    assert.ok(!Object.prototype.hasOwnProperty.call(pix.campos, 'transacao_tipo_cartao'));
    assert.ok(!Object.prototype.hasOwnProperty.call(pix.campos, 'transacao_pagamento'));
    const crt = buildCrtInput({ valorCentavos: 100, tipoPdv: 'debito' });
    assert.strictEqual(crt.campos.transacao_tipo_cartao, 'Debito');
  });

  it('buffer de saída sugerido é 99000 bytes (QR Code)', () => {
    assert.strictEqual(BUFFER_SAIDA_BYTES_SUGERIDO, 99000);
    if (DestaxaNativeBridge) {
      const src = require('fs').readFileSync(
        require('path').join(__dirname, '../../backend/services/tef/destaxa/DestaxaNativeBridge.js'),
        'utf8'
      );
      assert.match(src, /BUFFER_SAIDA_BYTES_SUGERIDO/);
      assert.match(src, /capacidadeSaida/);
    }
  });

  it('permit PIX ausente bloqueia antes de TX_START / bridge', async () => {
    armadilha.chamadas.length = 0;
    const prep = await adapter.prepararAutorizacao({
      tipo: 'pix_tef',
      valor: 1,
      venda_id: 999001
    });
    assert.strictEqual(prep.pronto, false);
    assert.strictEqual(prep.resposta.codigo, ERROS.DESTAXA_OPERACAO_NAO_PERMITIDA);
    assert.match(prep.resposta.mensagem, /PIX não permitida; somente CRT/);
    assert.strictEqual(prep.resposta.transactionAttempted, false);
    assert.strictEqual(prep.resposta.autorizacaoIniciada, false);
    assert.strictEqual(prep.resposta.transacaoId, null);
    assert.deepStrictEqual(armadilha.chamadas, []);
  });

  it('gate global OFF continua bloqueando operação financeira real', () => {
    assert.strictEqual(String(process.env[REAL_TRANSACTION_ENV] || '').trim(), '0');
    assert.strictEqual(transacaoRealHabilitada(), false);
  });

  it('extrai QR TXT (RTF §3) de mensagem sem truncar payload grande', () => {
    const payload = `00020126580014BR.GOV.BCB.PIX0136${'a'.repeat(8000)}5204000053039865802BR5913EMPRESA TESTE6009SAO PAULO62070503***6304ABCD`;
    const saida = `mensagem=${payload};tipo=TXT;timeout=120`;
    const acao = parseAcaoSolicitada(saida);
    assert.strictEqual(acao.tipo, 'COLETA');
    assert.strictEqual(acao.tipoDado, 'TXT');
    const qr = extrairQrPixDaAcao(acao);
    assert.strictEqual(qr.exibirQrTela, true);
    assert.strictEqual(qr.pixCopiaCola, payload);
    assert.ok(qr.pixCopiaCola.length > 8000);
    assert.ok(ehExibicaoQrPix(acao));
  });

  it('extrai QR PNG (base64) de tipo=PNG', () => {
    const b64 = Buffer.alloc(1200, 1).toString('base64');
    const acao = parseAcaoSolicitada(`mensagem=${b64};tipo=PNG;timeout=90`);
    const qr = extrairQrPixDaAcao(acao);
    assert.strictEqual(qr.tipoQr, 'PNG');
    assert.strictEqual(qr.pixQrPngBase64, b64);
    assert.strictEqual(qr.exibirQrTela, true);
  });

  it('retorno 99 QR exige ack PDV (não aprova venda)', () => {
    const acao = parseAcaoSolicitada('mensagem=00020126580014BR.GOV.BCB.PIX;tipo=TXT');
    const semFila = resolverRespostaContinuidade(acao, []);
    assert.strictEqual(semFila.ok, false);
    assert.match(semFila.codigo || '', /CONTINUIDADE_SEM_RESPOSTA/);
    const comAck = resolverRespostaContinuidade(acao, [{ displayAck: true }]);
    assert.strictEqual(comAck.ok, true);
    assert.strictEqual(comAck.resposta.displayAck, true);
  });

  it('mapeamento 00 PIX registra txid em autorizacao e não marca sucesso sem SUCCESS', () => {
    const mapeadoNegado = adapter._mapearResultadoCrt({
      sucesso: false,
      codigoDestaxa: '05',
      classificacao: 'DENIED',
      saida: 'mensagem=NEGADA',
      acao: null
    }, { operacao: OPERACOES.PIX });
    assert.strictEqual(mapeadoNegado.sucesso, false);
    assert.notStrictEqual(mapeadoNegado.status, 'aprovado');

    const mapeadoOk = adapter._mapearResultadoCrt({
      sucesso: true,
      codigoDestaxa: '00',
      classificacao: 'SUCCESS',
      saida: 'transacao_nsu=PIXNSU1;transacao_autorizacao=TXIDPIX123;transacao_comprovante_1via=VIA1;transacao_comprovante_2via=VIA2',
      evidencias: {
        nsu: 'PIXNSU1',
        autorizacao: 'TXIDPIX123',
        transacao_nsu: 'PIXNSU1',
        transacao_autorizacao: 'TXIDPIX123',
        comprovanteCliente: 'VIA1',
        comprovanteLoja: 'VIA2',
        parametros: {
          transacao_nsu: 'PIXNSU1',
          transacao_autorizacao: 'TXIDPIX123'
        }
      }
    }, { operacao: OPERACOES.PIX });
    assert.strictEqual(mapeadoOk.sucesso, true);
    assert.strictEqual(mapeadoOk.autorizacao, 'TXIDPIX123');
    assert.strictEqual(mapeadoOk.txid, 'TXIDPIX123');
    assert.strictEqual(mapeadoOk.payloadRetorno.operacao, OPERACOES.PIX);
    assert.notStrictEqual(mapeadoOk.payloadRetorno.operacao, OPERACOES.CRT);
  });

  it('autorizarPagamento PIX sem permit não chama iniciaTransacaoDestaxa', async () => {
    armadilha.chamadas.length = 0;
    const retorno = await adapter.autorizarPagamento({ tipo: 'pix_tef', valor: 1, parcelas: 1 });
    assert.strictEqual(retorno.sucesso, false);
    assert.strictEqual(retorno.codigo, ERROS.DESTAXA_OPERACAO_NAO_PERMITIDA);
    assert.strictEqual(retorno.transactionAttempted, false);
    assert.deepStrictEqual(armadilha.chamadas, []);
  });
});
