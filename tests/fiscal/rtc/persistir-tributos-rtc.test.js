/**
 * RTC-02 — persistência estruturada RTC em banco temporário.
 * Não aplica migration no banco oficial. Não toca XML/PDV/SEFAZ.
 *
 * Executar: node --test tests/fiscal/rtc/persistir-tributos-rtc.test.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');

const {
  aplicarSchemaRtc,
  gravarDocumentoRtc,
  consultarDocumentoRtc,
  ErroPersistenciaRtc,
  NATUREZA_CALCULADO,
  TABELAS_RTC,
  _paraCentavos,
  _ehErroUnicidadeSqlite,
  _reutilizarSeCompativel
} = require('../../../backend/services/fiscal/rtc/persistirTributosRtc');

function bancoTemporario() {
  const db = new DatabaseSync(':memory:');
  // Stub mínimo: comprova que tabelas fiscais/pagamento existentes não são alteradas.
  db.exec(`
    CREATE TABLE vendas (
      id INTEGER PRIMARY KEY,
      total REAL,
      status TEXT
    );
    CREATE TABLE vendas_itens (
      id INTEGER PRIMARY KEY,
      venda_id INTEGER,
      subtotal REAL
    );
    CREATE TABLE venda_pagamentos (
      id INTEGER PRIMARY KEY,
      venda_id INTEGER,
      valor REAL
    );
    CREATE TABLE nfce_notas (
      id INTEGER PRIMARY KEY,
      venda_id INTEGER,
      status TEXT
    );
    INSERT INTO vendas (id, total, status) VALUES (10, 100, 'concluida'), (11, 100, 'concluida');
    INSERT INTO vendas_itens (id, venda_id, subtotal) VALUES
      (101, 10, 60), (102, 10, 40), (201, 11, 60), (202, 11, 40);
    INSERT INTO venda_pagamentos (id, venda_id, valor) VALUES (1, 10, 100), (2, 11, 100);
    INSERT INTO nfce_notas (id, venda_id, status) VALUES (5, 10, 'autorizada');
  `);
  aplicarSchemaRtc(db);
  return db;
}

function itemBase(parcial = {}) {
  return {
    itemRefId: 101,
    itemOrdem: 0,
    cstIbsCbs: '000',
    cClassTrib: '000001',
    baseCalculoInformada: 60,
    reducaoBasePercentual: null,
    baseCalculoUtilizada: 60,
    aliquotaIbsUf: 0.1,
    aliquotaIbsMun: 0.05,
    aliquotaCbs: 0.9,
    ibsUf: 0.06,
    ibsMunicipio: 0.03,
    ibsTotal: 0.09,
    cbs: 0.54,
    is: { aplicavel: false },
    parametrosVersao: 'parametros-teste-01',
    versaoModulo: 'RTC-01',
    ...parcial
  };
}

function payloadBase(parcial = {}, itens) {
  const lista = itens || [
    itemBase(),
    itemBase({
      itemRefId: 102,
      itemOrdem: 1,
      baseCalculoInformada: 40,
      baseCalculoUtilizada: 40,
      ibsUf: 0.04,
      ibsMunicipio: 0.02,
      ibsTotal: 0.06,
      cbs: 0.36
    })
  ];
  return {
    idempotencyKey: 'rtc-doc-venda-10-v1',
    documentoTipo: 'VENDA',
    documentoRefId: 10,
    vendaId: 10,
    parametrosVersao: 'parametros-teste-01',
    versaoModulo: 'RTC-01',
    modalidade: 'ad_valorem',
    totais: {
      baseCalculo: 100,
      ibsUf: 0.1,
      ibsMunicipio: 0.05,
      ibsTotal: 0.15,
      cbs: 0.9,
      isAplicavel: false,
      is: null,
      totalRtc: 1.05
    },
    itens: lista,
    ...parcial
  };
}

function mensagem(fn) {
  try {
    fn();
  } catch (erro) {
    return erro;
  }
  return null;
}

describe('RTC-02 — persistirTributosRtc', () => {
  it('persiste IBS UF, IBS município, IBS total, CBS e IS separados', () => {
    const db = bancoTemporario();
    const itens = [
      itemBase({
        ibsUf: 0.06,
        ibsMunicipio: 0.03,
        ibsTotal: 0.09,
        cbs: 0.54,
        is: {
          aplicavel: true,
          cstIs: '000',
          cClassTribIs: '000001',
          baseCalculoInformada: 60,
          reducaoBasePercentual: null,
          baseCalculoUtilizada: 60,
          aliquota: 2,
          valor: 1.2
        }
      }),
      itemBase({
        itemRefId: 102,
        itemOrdem: 1,
        baseCalculoInformada: 40,
        baseCalculoUtilizada: 40,
        ibsUf: 0.04,
        ibsMunicipio: 0.02,
        ibsTotal: 0.06,
        cbs: 0.36,
        is: {
          aplicavel: true,
          cstIs: '000',
          cClassTribIs: '000001',
          baseCalculoInformada: 40,
          baseCalculoUtilizada: 40,
          aliquota: 2,
          valor: 0.8
        }
      })
    ];
    const resultado = gravarDocumentoRtc(db, payloadBase({
      idempotencyKey: 'rtc-com-is-01',
      totais: {
        baseCalculo: 100,
        ibsUf: 0.1,
        ibsMunicipio: 0.05,
        ibsTotal: 0.15,
        cbs: 0.9,
        isAplicavel: true,
        is: 2,
        totalRtc: 3.05
      }
    }, itens));

    assert.equal(resultado.criado, true);
    const doc = resultado.documento;
    assert.equal(doc.totais.ibsUf, 0.1);
    assert.equal(doc.totais.ibsMunicipio, 0.05);
    assert.equal(doc.totais.ibsTotal, 0.15);
    assert.equal(doc.totais.cbs, 0.9);
    assert.equal(doc.totais.is, 2);
    assert.equal(doc.totais.totalRtc, 3.05);
    assert.equal(doc.itens[0].ibsUf, 0.06);
    assert.equal(doc.itens[0].is.valor, 1.2);
    assert.equal(doc.natureza, NATUREZA_CALCULADO);

    const linha = db.prepare('SELECT typeof(ibs_uf_total_centavos) AS t, ibs_uf_total_centavos FROM rtc_documentos').get();
    assert.equal(linha.t, 'integer');
    assert.equal(linha.ibs_uf_total_centavos, 10);
  });

  it('persiste IS não aplicável sem inventar valor', () => {
    const db = bancoTemporario();
    const doc = gravarDocumentoRtc(db, payloadBase()).documento;
    assert.equal(doc.totais.isAplicavel, false);
    assert.equal(doc.totais.is, null);
    assert.equal(doc.itens[0].is.aplicavel, false);
    assert.equal(doc.itens[0].is.valor, null);
    const row = db.prepare('SELECT is_aplicavel, is_total_centavos FROM rtc_documentos').get();
    assert.equal(row.is_aplicavel, 0);
    assert.equal(row.is_total_centavos, null);
  });

  it('preserva versão dos parâmetros e do módulo', () => {
    const db = bancoTemporario();
    const doc = gravarDocumentoRtc(db, payloadBase({
      parametrosVersao: 'tabela-legal-2026-q1',
      versaoModulo: 'RTC-01'
    })).documento;
    assert.equal(doc.parametrosVersao, 'tabela-legal-2026-q1');
    assert.equal(doc.versaoModulo, 'RTC-01');
    assert.equal(doc.itens[0].parametrosVersao, 'parametros-teste-01');
    assert.equal(doc.itens[0].versaoModulo, 'RTC-01');
  });

  it('mantém consistência entre itens e totais do documento', () => {
    const db = bancoTemporario();
    const erroValores = mensagem(() => gravarDocumentoRtc(db, payloadBase({
      idempotencyKey: 'rtc-inconsistente',
      totais: {
        baseCalculo: 100,
        ibsUf: 0.5,
        ibsMunicipio: 0.05,
        ibsTotal: 0.55,
        cbs: 0.9,
        isAplicavel: false,
        is: null,
        totalRtc: 1.45
      }
    })));
    assert.ok(erroValores instanceof ErroPersistenciaRtc);
    assert.equal(erroValores.codigo, 'INTEGRIDADE_ITENS_DOCUMENTO');

    const erroBase = mensagem(() => gravarDocumentoRtc(db, payloadBase({
      idempotencyKey: 'rtc-base-inconsistente',
      totais: {
        baseCalculo: 90,
        ibsUf: 0.1,
        ibsMunicipio: 0.05,
        ibsTotal: 0.15,
        cbs: 0.9,
        isAplicavel: false,
        is: null,
        totalRtc: 1.05
      }
    })));
    assert.equal(erroBase.codigo, 'INTEGRIDADE_ITENS_DOCUMENTO');
  });

  it('não registra recolhimento, segregação ou pagamento', () => {
    const db = bancoTemporario();
    const doc = gravarDocumentoRtc(db, payloadBase({ idempotencyKey: 'rtc-natureza-calc' })).documento;
    assert.equal(doc.natureza, NATUREZA_CALCULADO);

    const colsDoc = db.prepare('PRAGMA table_info(rtc_documentos)').all().map((c) => c.name);
    const colsItem = db.prepare('PRAGMA table_info(rtc_itens)').all().map((c) => c.name);
    const proibidas = [
      'valor_recolhido', 'recolhido_em', 'pago_em', 'pagamento_id',
      'segregacao', 'segregacao_valor', 'split_payment', 'split_payment_id',
      'protocolo_sefaz', 'xml_enviado', 'banco_id', 'adquirente_id'
    ];
    proibidas.forEach((col) => {
      assert.ok(!colsDoc.includes(col), `rtc_documentos.${col}`);
      assert.ok(!colsItem.includes(col), `rtc_itens.${col}`);
    });
    assert.ok(colsDoc.includes('natureza'));

    const sql = fs.readFileSync(
      path.join(__dirname, '../../../docs/build/rtc-02-migration-proposta.sql'),
      'utf8'
    );
    assert.match(sql, /natureza TEXT NOT NULL DEFAULT 'CALCULADO'/);
    // Remove comentários SQL (-- e /* */) antes da inspeção do DDL.
    const ddlSemComentarios = sql
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/--.*$/gm, '');
    assert.doesNotMatch(
      ddlSemComentarios,
      /\b(valor_recolhido|pago_em|recolhido_em|pagamento_id|segregacao|split_payment|protocolo_sefaz|xml_enviado|RECOLHIDO)\b/i
    );
  });

  it('paraCentavos rejeita mais de 2 casas sem arredondar (ex.: 1.239)', () => {
    const erroDireto = mensagem(() => _paraCentavos(1.239, 'totais.ibsUf'));
    assert.ok(erroDireto instanceof ErroPersistenciaRtc);
    assert.equal(erroDireto.codigo, 'PARAMETRO_INVALIDO');
    assert.match(erroDireto.message, /2 casas|arredondamento silencioso/i);
    assert.equal(_paraCentavos(1.23, 'totais.ibsUf'), 123);
    assert.equal(_paraCentavos(1.2, 'totais.cbs'), 120);

    const db = bancoTemporario();
    const erroGravacao = mensagem(() => gravarDocumentoRtc(db, payloadBase({
      idempotencyKey: 'rtc-centavos-1239',
      totais: {
        baseCalculo: 100,
        ibsUf: 1.239,
        ibsMunicipio: 0,
        ibsTotal: 1.239,
        cbs: 0,
        isAplicavel: false,
        is: null,
        totalRtc: 1.239
      }
    })));
    assert.equal(erroGravacao.codigo, 'PARAMETRO_INVALIDO');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM rtc_documentos').get().n, 0);
  });

  it('idempotencyKey de outro documento é rejeitada', () => {
    const db = bancoTemporario();
    gravarDocumentoRtc(db, payloadBase({
      idempotencyKey: 'rtc-chave-compartilhada',
      documentoRefId: 10,
      vendaId: 10
    }));
    const erro = mensagem(() => gravarDocumentoRtc(db, payloadBase({
      idempotencyKey: 'rtc-chave-compartilhada',
      documentoRefId: 11,
      vendaId: 11,
      itens: [
        itemBase({ itemRefId: 201 }),
        itemBase({
          itemRefId: 202,
          itemOrdem: 1,
          baseCalculoInformada: 40,
          baseCalculoUtilizada: 40,
          ibsUf: 0.04,
          ibsMunicipio: 0.02,
          ibsTotal: 0.06,
          cbs: 0.36
        })
      ]
    })));
    assert.ok(erro instanceof ErroPersistenciaRtc);
    assert.equal(erro.codigo, 'IDEMPOTENCY_CONFLITO_DOCUMENTO');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM rtc_documentos').get().n, 1);
    assert.equal(
      db.prepare('SELECT documento_ref_id AS r FROM rtc_documentos').get().r,
      10
    );
  });

  it('repetição concorrente trata UNIQUE e reutiliza o mesmo documento', () => {
    const db = bancoTemporario();
    const payload = payloadBase({ idempotencyKey: 'rtc-concorrente-01' });
    const primeiro = gravarDocumentoRtc(db, payload);
    const segundo = gravarDocumentoRtc(db, payload);
    const terceiro = gravarDocumentoRtc(db, payload);

    assert.equal(primeiro.criado, true);
    assert.equal(segundo.reutilizado, true);
    assert.equal(terceiro.reutilizado, true);
    assert.equal(segundo.documento.id, primeiro.documento.id);
    assert.equal(terceiro.documento.id, primeiro.documento.id);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM rtc_documentos').get().n, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM rtc_itens').get().n, 2);

    assert.equal(
      _ehErroUnicidadeSqlite(new Error('UNIQUE constraint failed: rtc_documentos.idempotency_key')),
      true
    );

    // Simula perdedor da corrida após UNIQUE: recupera somente o registro do mesmo documento.
    const recuperado = _reutilizarSeCompativel(db, 'rtc-concorrente-01', 'VENDA', 10);
    assert.equal(recuperado.id, primeiro.documento.id);

    let conflitoInsert = null;
    try {
      db.prepare(`
        INSERT INTO rtc_documentos (
          documento_tipo, documento_ref_id, idempotency_key, parametros_versao, versao_modulo,
          base_calculo_total_centavos, ibs_uf_total_centavos, ibs_municipio_total_centavos,
          ibs_total_centavos, cbs_total_centavos, is_aplicavel, total_rtc_centavos, natureza
        ) VALUES ('VENDA', 10, 'rtc-concorrente-01', 'x', 'RTC-01', 0, 0, 0, 0, 0, 0, 0, 'CALCULADO')
      `).run();
    } catch (erro) {
      conflitoInsert = erro;
    }
    assert.ok(_ehErroUnicidadeSqlite(conflitoInsert));
    const aposConflito = _reutilizarSeCompativel(db, 'rtc-concorrente-01', 'VENDA', 10);
    assert.equal(aposConflito.id, primeiro.documento.id);
    assert.equal(
      mensagem(() => _reutilizarSeCompativel(db, 'rtc-concorrente-01', 'VENDA', 11)).codigo,
      'IDEMPOTENCY_CONFLITO_DOCUMENTO'
    );
  });

  it('rejeita dados incompletos ou inválidos', () => {
    const db = bancoTemporario();
    const casos = [
      [payloadBase({ idempotencyKey: 'x' }), 'PARAMETRO_INVALIDO'],
      [payloadBase({ idempotencyKey: 'rtc-sem-itens', itens: [] }), 'PARAMETRO_AUSENTE'],
      [payloadBase({
        idempotencyKey: 'rtc-total-errado',
        totais: {
          baseCalculo: 100,
          ibsUf: 0.1,
          ibsMunicipio: 0.05,
          ibsTotal: 0.2,
          cbs: 0.9,
          isAplicavel: false,
          is: null,
          totalRtc: 1.1
        }
      }), 'INTEGRIDADE_DOCUMENTO'],
      [payloadBase({
        idempotencyKey: 'rtc-is-invalido',
        totais: {
          baseCalculo: 100,
          ibsUf: 0.1,
          ibsMunicipio: 0.05,
          ibsTotal: 0.15,
          cbs: 0.9,
          isAplicavel: false,
          is: 1,
          totalRtc: 1.05
        }
      }), 'PARAMETRO_INVALIDO']
    ];
    casos.forEach(([dados, codigo]) => {
      const erro = mensagem(() => gravarDocumentoRtc(db, dados));
      assert.ok(erro instanceof ErroPersistenciaRtc, codigo);
      assert.equal(erro.codigo, codigo);
    });
  });

  it('repetição com mesma idempotency_key reutiliza sem sobrescrever', () => {
    const db = bancoTemporario();
    const primeiro = gravarDocumentoRtc(db, payloadBase());
    const segundo = gravarDocumentoRtc(db, payloadBase({
      totais: {
        baseCalculo: 100,
        ibsUf: 9.99,
        ibsMunicipio: 0,
        ibsTotal: 9.99,
        cbs: 0,
        isAplicavel: false,
        is: null,
        totalRtc: 9.99
      }
    }));
    assert.equal(primeiro.criado, true);
    assert.equal(segundo.criado, false);
    assert.equal(segundo.reutilizado, true);
    assert.equal(segundo.documento.totais.ibsUf, 0.1);
    const qtd = db.prepare('SELECT COUNT(*) AS n FROM rtc_documentos').get().n;
    assert.equal(qtd, 1);
  });

  it('repetição no mesmo documento com outra chave é rejeitada', () => {
    const db = bancoTemporario();
    gravarDocumentoRtc(db, payloadBase());
    const erro = mensagem(() => gravarDocumentoRtc(db, payloadBase({
      idempotencyKey: 'rtc-doc-venda-10-v2'
    })));
    assert.equal(erro.codigo, 'DOCUMENTO_JA_PERSISTIDO');
  });

  it('consulta devolve valores persistidos sem recalcular', () => {
    const db = bancoTemporario();
    gravarDocumentoRtc(db, payloadBase());
    const fonte = fs.readFileSync(
      path.join(__dirname, '../../../backend/services/fiscal/rtc/persistirTributosRtc.js'),
      'utf8'
    );
    assert.doesNotMatch(fonte, /calcularTributosRtc\s*\(/);
    const doc = consultarDocumentoRtc(db, { documentoTipo: 'VENDA', documentoRefId: 10 });
    assert.equal(doc.totais.totalRtc, 1.05);
    assert.equal(doc.itens.length, 2);
  });

  it('isola banco temporário e não altera documentos fiscais ou pagamentos', () => {
    const db = bancoTemporario();
    gravarDocumentoRtc(db, payloadBase());

    const venda = db.prepare('SELECT * FROM vendas WHERE id = 10').get();
    const pag = db.prepare('SELECT * FROM venda_pagamentos WHERE id = 1').get();
    const nfce = db.prepare('SELECT * FROM nfce_notas WHERE id = 5').get();
    assert.equal(venda.total, 100);
    assert.equal(venda.status, 'concluida');
    assert.equal(pag.valor, 100);
    assert.equal(nfce.status, 'autorizada');

    const tabelas = db.prepare(
      `SELECT name FROM sqlite_master WHERE type='table' ORDER BY name`
    ).all().map((r) => r.name);
    TABELAS_RTC.forEach((nome) => assert.ok(tabelas.includes(nome)));
    assert.ok(tabelas.includes('vendas'));
    assert.ok(tabelas.includes('venda_pagamentos'));
    assert.ok(tabelas.includes('nfce_notas'));

    // Colunas originais intactas
    const colsVenda = db.prepare('PRAGMA table_info(vendas)').all().map((c) => c.name);
    assert.deepEqual(colsVenda, ['id', 'total', 'status']);
  });

  it('migration proposta existe e não é aplicada pelo bootstrap oficial', () => {
    const sqlPath = path.join(__dirname, '../../../docs/build/rtc-02-migration-proposta.sql');
    const sql = fs.readFileSync(sqlPath, 'utf8');
    assert.match(sql, /CREATE TABLE IF NOT EXISTS rtc_documentos/);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS rtc_itens/);
    assert.match(sql, /NÃO aplicar ao banco oficial/i);
    assert.match(sql, /INTEGER/);

    const databaseJs = fs.readFileSync(
      path.join(__dirname, '../../../backend/database.js'),
      'utf8'
    );
    assert.doesNotMatch(databaseJs, /rtc_documentos|rtc_itens|persistirTributosRtc|rtcPersistenciaSchema/);

    const builders = [
      'backend/services/fiscal/xmlBuilder.js',
      'backend/services/fiscal/xmlBuilderNfeVenda.js',
      'backend/services/fiscal/modeloTotais.js'
    ];
    builders.forEach((rel) => {
      const abs = path.join(__dirname, '../../..', rel);
      assert.ok(fs.existsSync(abs));
    });
  });
});
