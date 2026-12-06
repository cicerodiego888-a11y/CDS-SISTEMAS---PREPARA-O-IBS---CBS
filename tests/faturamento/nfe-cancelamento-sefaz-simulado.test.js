'use strict';

const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');
const { describe, it } = require('node:test');

const moduloAlvo = path.resolve(__dirname, '../../backend/services/fiscal/cancelarNfe.js');

function carregarCancelador({ status = 'autorizada', resposta, envioPendente } = {}) {
  const atualizacoes = [];
  let transmissoes = 0;
  let assinaturas = 0;
  let requisicaoTransmitida = null;
  let statusPersistido = status;
  const db = {
    get(sql, parametros, callback) {
      if (sql.includes("AND status = 'autorizada'") && status !== 'autorizada') {
        callback(null, null);
        return;
      }
      callback(null, {
        id: parametros[0],
        status,
        chave_acesso: '1'.repeat(44),
        protocolo: '135260000000001',
        xml_retorno: ''
      });
    },
    run(sql, parametros, callback) {
      atualizacoes.push({ sql, parametros });
      if (parametros[0] === 1) statusPersistido = 'cancelada';
      callback(null);
    }
  };
  const dependencias = {
    '../../database': db,
    './configService': {
      getFiscalConfig: async () => ({
        codigoUf: 35,
        ambiente: 2,
        cnpj: '12345678000199',
        certificadoPath: 'mock.pfx',
        certificadoSenha: 'mock'
      })
    },
    './signer': {
      assinarEvento: (xml) => {
        assinaturas += 1;
        return { xmlAssinado: `<Assinado>${xml}</Assinado>` };
      }
    },
    './certificateService': {
      carregarCertificadoPfx: () => ({ privateKeyPem: 'mock-key', certPem: 'mock-cert' })
    },
    './utils': {
      compactarXml: (xml) => xml,
      extrairChaveEProtocoloAutorizados: () => null
    },
    '../validacao/validarMotivoTexto': {
      validarMotivoTexto: (texto) => ({
        valido: String(texto || '').trim().length >= 15,
        erro: 'Justificativa inválida'
      })
    },
    './cancelamentoRuntime': {
      enviarCancelamento: async (requisicao) => {
        transmissoes += 1;
        requisicaoTransmitida = requisicao;
        if (envioPendente) return envioPendente;
        return { success: true, body: resposta, source: 'mock-sefaz' };
      }
    },
    './core/ModelType': { ModelType: { NFE: '55' } }
  };

  const originalLoad = Module._load;
  Module._load = function carregarDependencia(request, parent, isMain) {
    if (parent && parent.filename === moduloAlvo && Object.prototype.hasOwnProperty.call(dependencias, request)) {
      return dependencias[request];
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  delete require.cache[moduloAlvo];
  let cancelador;
  try {
    cancelador = require(moduloAlvo);
  } finally {
    Module._load = originalLoad;
  }

  return {
    cancelarNfe: cancelador.cancelarNfe,
    atualizacoes,
    get transmissoes() { return transmissoes; },
    get assinaturas() { return assinaturas; },
    get statusPersistido() { return statusPersistido; },
    get requisicaoTransmitida() { return requisicaoTransmitida; }
  };
}

function xmlRetorno(cStat, motivo = 'Evento registrado', protocolo = '135260000000099') {
  return `<retEvento><infEvento><tpEvento>110111</tpEvento><cStat>${cStat}</cStat>`
    + `<xMotivo>${motivo}</xMotivo><nProt>${protocolo}</nProt>`
    + '<dhRegEvento>2026-11-23T17:00:00-03:00</dhRegEvento></infEvento></retEvento>';
}

describe('serviço de cancelamento NF-e com retorno SEFAZ simulado', () => {
  it('impede transmissão de NF-e rejeitada, denegada ou com cancelamento rejeitado', async () => {
    for (const status of ['rejeitada', 'denegada', 'cancelamento_rejeitado']) {
      const fixture = carregarCancelador({ status, resposta: xmlRetorno('135') });
      await assert.rejects(
        fixture.cancelarNfe(41, 'Motivo de cancelamento adequado'),
        /Nenhuma NF-e autorizada/
      );
      assert.equal(fixture.transmissoes, 0);
      assert.equal(fixture.atualizacoes.length, 0);
    }
  });

  it('assina e transmite evento 110111 e só marca CANCELADA após confirmação SEFAZ', async () => {
    const fixture = carregarCancelador({ resposta: xmlRetorno('135') });
    const resultado = await fixture.cancelarNfe(41, 'Motivo de cancelamento adequado');

    assert.equal(fixture.transmissoes, 1);
    assert.equal(fixture.assinaturas, 1);
    assert.equal(fixture.requisicaoTransmitida.modelo, '55');
    assert.match(fixture.requisicaoTransmitida.envelope, /<Assinado>\s*<evento/);
    assert.match(fixture.requisicaoTransmitida.envelope, /<tpEvento>110111<\/tpEvento>/);
    assert.match(fixture.requisicaoTransmitida.envelope, /<nProt>135260000000001<\/nProt>/);
    assert.match(fixture.requisicaoTransmitida.envelope, /<xJust>Motivo de cancelamento adequado<\/xJust>/);
    assert.equal(resultado.success, true);
    assert.equal(resultado.status, 'cancelada');
    assert.equal(fixture.statusPersistido, 'cancelada');
    assert.equal(resultado.protocoloCancelamento, '135260000000099');
    assert.equal(resultado.cStat, '135');
    assert.equal(fixture.atualizacoes.length, 1);
    assert.match(fixture.atualizacoes[0].sql, /CASE WHEN \? = 1 THEN 'cancelada' ELSE status END/);
    assert.equal(fixture.atualizacoes[0].parametros[0], 1);
  });

  it('registra retorno rejeitado sem alterar a NF-e para CANCELADA', async () => {
    const fixture = carregarCancelador({ resposta: xmlRetorno('301', 'Uso Denegado') });
    const resultado = await fixture.cancelarNfe(41, 'Motivo de cancelamento adequado');

    assert.equal(resultado.success, false);
    assert.equal(resultado.status, 'autorizada');
    assert.equal(fixture.statusPersistido, 'autorizada');
    assert.equal(resultado.eventoStatus, 'cancelamento_rejeitado');
    assert.equal(resultado.protocoloCancelamento, null);
    assert.equal(resultado.cStat, '301');
    assert.equal(resultado.xMotivo, 'Uso Denegado');
    assert.equal(resultado.dataEventoSefaz, '2026-11-23T17:00:00-03:00');
    assert.equal(fixture.atualizacoes.length, 1);
    assert.equal(fixture.atualizacoes[0].parametros[0], 0);
    assert.equal(fixture.atualizacoes[0].parametros[1], 0);
    assert.equal(fixture.atualizacoes[0].parametros[3], xmlRetorno('301', 'Uso Denegado'));
  });

  it('bloqueia solicitações simultâneas da mesma NF-e', async () => {
    let liberarEnvio;
    const envioPendente = new Promise((resolve) => {
      liberarEnvio = resolve;
    });
    const fixture = carregarCancelador({ envioPendente });
    const primeira = fixture.cancelarNfe(41, 'Motivo de cancelamento adequado');

    await assert.rejects(
      fixture.cancelarNfe(41, 'Motivo de cancelamento adequado'),
      /em andamento/
    );
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(fixture.transmissoes, 1);

    liberarEnvio({ success: true, body: xmlRetorno('135'), source: 'mock-sefaz' });
    await primeira;
    assert.equal(fixture.transmissoes, 1);
  });
});
