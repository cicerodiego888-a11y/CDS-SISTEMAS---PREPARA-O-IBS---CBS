/**
 * RTC-02 — persistência estruturada RTC em banco temporário.
 * Não aplica migration no banco oficial. Não toca XML/PDV/SEFAZ.
 *
 * Executar: node --test tests/fiscal/rtc/persistir-tributos-rtc.test.js
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { Worker } = require('worker_threads');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');

const SERVICO_RTC_ABS = require.resolve(
  '../../../backend/services/fiscal/rtc/persistirTributosRtc'
);

const {
  aplicarSchemaRtc,
  gravarDocumentoRtc,
  consultarDocumentoRtc,
  ErroPersistenciaRtc,
  NATUREZA_CALCULADO,
  TABELAS_RTC,
  _paraCentavos,
  _deCentavos,
  _paraEscala4,
  _deEscala4,
  _ehErroUnicidadeSqlite,
  _reutilizarSeCompativel
} = require(SERVICO_RTC_ABS);

const { calcularTributosRtc } = require('../../../backend/services/fiscal/rtc/calcularTributosRtc');

const COLUNAS_PROIBIDAS = [
  'valor_pago',
  'valor_recolhido',
  'valor_segregado',
  'data_recolhimento',
  'recolhido_em',
  'pago_em',
  'status_pagamento',
  'pagamento_id',
  'segregacao',
  'split_payment',
  'protocolo_sefaz',
  'xml_enviado'
];

function removerComentariosSql(sql) {
  return String(sql || '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/--.*$/gm, '');
}

/** Proxy: anula SELECT em rtc_documentos até o INSERT falhar (força caminho UNIQUE). */
function dbComLookupsAnuladosAteConflito(dbBase) {
  let anularLookups = true;
  return {
    exec: (sql) => dbBase.exec(sql),
    prepare: (sql) => {
      const stmt = dbBase.prepare(sql);
      const texto = String(sql);
      const isDocLookup = /^\s*SELECT\b/i.test(texto) && /FROM\s+rtc_documentos\b/i.test(texto);
      const isInsertDoc = /^\s*INSERT\b/i.test(texto) && /INTO\s+rtc_documentos\b/i.test(texto);
      if (isDocLookup) {
        return {
          get: (...args) => (anularLookups ? null : stmt.get(...args)),
          all: (...args) => stmt.all(...args),
          run: (...args) => stmt.run(...args)
        };
      }
      if (isInsertDoc) {
        return {
          run: (...args) => {
            try {
              return stmt.run(...args);
            } catch (erro) {
              anularLookups = false;
              throw erro;
            }
          },
          get: (...args) => stmt.get(...args),
          all: (...args) => stmt.all(...args)
        };
      }
      return stmt;
    }
  };
}

function criarArquivoRtcTemporario() {
  const arquivo = path.join(
    os.tmpdir(),
    `rtc02-corr-b-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.sqlite`
  );
  const bootstrap = new DatabaseSync(arquivo);
  bootstrap.exec('PRAGMA journal_mode = WAL;');
  bootstrap.exec('PRAGMA busy_timeout = 8000;');
  aplicarSchemaRtc(bootstrap);
  bootstrap.close();
  return arquivo;
}

function abrirVerificacaoArquivo(arquivo) {
  let ultimoErro = null;
  for (let tentativa = 0; tentativa < 20; tentativa += 1) {
    try {
      const db = new DatabaseSync(arquivo);
      db.exec('PRAGMA busy_timeout = 8000;');
      try { db.exec('PRAGMA wal_checkpoint(TRUNCATE);'); } catch (_) { /* ignore */ }
      return db;
    } catch (erro) {
      ultimoErro = erro;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
  throw ultimoErro || new Error('falha ao abrir banco temporário para verificação');
}

function gravarEmWorker(arquivo, payload) {
  return new Promise((resolve, reject) => {
    let finalizado = false;
    const worker = new Worker(
      `
      const { parentPort, workerData } = require('worker_threads');
      const { DatabaseSync } = require('node:sqlite');
      const { gravarDocumentoRtc } = require(workerData.servicoPath);
      const db = new DatabaseSync(workerData.arquivo);
      db.exec('PRAGMA busy_timeout = 8000;');
      db.exec('PRAGMA foreign_keys = ON');
      try {
        const resultado = gravarDocumentoRtc(db, workerData.payload);
        parentPort.postMessage({
          ok: true,
          criado: resultado.criado === true,
          reutilizado: resultado.reutilizado === true,
          id: resultado.documento && resultado.documento.id,
          documentoRefId: resultado.documento && resultado.documento.documentoRefId,
          idempotencyKey: resultado.documento && resultado.documento.idempotencyKey
        });
      } catch (erro) {
        parentPort.postMessage({
          ok: false,
          codigo: erro && erro.codigo,
          message: erro && erro.message
        });
      } finally {
        try { db.close(); } catch (_) {}
      }
      `,
      {
        eval: true,
        workerData: {
          arquivo,
          payload,
          servicoPath: SERVICO_RTC_ABS
        }
      }
    );
    let mensagem = null;
    let erroWorker = null;
    worker.on('message', (msg) => {
      mensagem = msg;
    });
    worker.on('error', (erro) => {
      erroWorker = erro;
    });
    worker.on('exit', (code) => {
      if (finalizado) return;
      finalizado = true;
      if (erroWorker) {
        reject(erroWorker);
        return;
      }
      if (code !== 0) {
        reject(new Error(`worker saiu com código ${code}`));
        return;
      }
      if (!mensagem) {
        reject(new Error('worker encerrou sem resposta'));
        return;
      }
      resolve(mensagem);
    });
  });
}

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
    COLUNAS_PROIBIDAS.forEach((col) => {
      assert.ok(!colsDoc.includes(col), `rtc_documentos.${col}`);
      assert.ok(!colsItem.includes(col), `rtc_itens.${col}`);
    });
    assert.ok(colsDoc.includes('natureza'));

    const sql = fs.readFileSync(
      path.join(__dirname, '../../../docs/build/rtc-02-migration-proposta.sql'),
      'utf8'
    );
    assert.match(sql, /natureza TEXT NOT NULL DEFAULT 'CALCULADO'/);
    const ddlSemComentarios = removerComentariosSql(sql);
    COLUNAS_PROIBIDAS.forEach((col) => {
      const re = new RegExp(`\\b${col}\\b`, 'i');
      assert.doesNotMatch(ddlSemComentarios, re);
    });
  });

  it('ehErroUnicidadeSqlite distingue UNIQUE de CHECK/NOT NULL/FK', () => {
    assert.equal(
      _ehErroUnicidadeSqlite({ message: 'UNIQUE constraint failed: rtc_documentos.idempotency_key', errcode: 2067 }),
      true
    );
    assert.equal(
      _ehErroUnicidadeSqlite({ message: 'UNIQUE constraint failed: p.id', errcode: 1555 }),
      true
    );
    assert.equal(
      _ehErroUnicidadeSqlite({ message: 'CHECK constraint failed: n>=0', errcode: 275, code: 'ERR_SQLITE_ERROR' }),
      false
    );
    assert.equal(
      _ehErroUnicidadeSqlite({ message: 'NOT NULL constraint failed: t.k', errcode: 1299 }),
      false
    );
    assert.equal(
      _ehErroUnicidadeSqlite({ message: 'FOREIGN KEY constraint failed', errcode: 787 }),
      false
    );
    // Não mascarar SQLITE_CONSTRAINT genérico sem evidência de UNIQUE.
    assert.equal(
      _ehErroUnicidadeSqlite({ message: 'constraint failed', code: 'SQLITE_CONSTRAINT', errcode: 19 }),
      false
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

  it('paraEscala4 rejeita mais de 4 casas sem arredondar', () => {
    assert.equal(_paraEscala4(0.1234, 'aliquotaIbsUf'), 1234);
    assert.equal(_paraEscala4(0.1, 'aliquotaIbsUf'), 1000);
    assert.equal(_paraEscala4(100, 'aliquotaCbs'), 1000000);

    const erroCincoCasas = mensagem(() => _paraEscala4(0.12345, 'aliquotaIbsUf'));
    assert.ok(erroCincoCasas instanceof ErroPersistenciaRtc);
    assert.equal(erroCincoCasas.codigo, 'PARAMETRO_INVALIDO');
    assert.match(erroCincoCasas.message, /4 casas|arredondamento silencioso/i);

    const erroExtra = mensagem(() => _paraEscala4(1.00001, 'aliquotaCbs'));
    assert.equal(erroExtra.codigo, 'PARAMETRO_INVALIDO');

    const db = bancoTemporario();
    const erroGravacao = mensagem(() => gravarDocumentoRtc(db, payloadBase({
      idempotencyKey: 'rtc-escala4-12345',
      itens: [
        itemBase({ aliquotaIbsUf: 0.12345 }),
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
      ]
    })));
    assert.equal(erroGravacao.codigo, 'PARAMETRO_INVALIDO');
    assert.match(erroGravacao.message, /aliquotaIbsUf|4 casas|arredondamento silencioso/i);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM rtc_documentos').get().n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM rtc_itens').get().n, 0);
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

  it('concorrência real: duas conexões no mesmo arquivo serializam e não duplicam', async () => {
    const arquivo = criarArquivoRtcTemporario();
    try {
      const payload = payloadBase({ idempotencyKey: 'rtc-dual-conn-01' });
      const [a, b] = await Promise.all([
        gravarEmWorker(arquivo, payload),
        gravarEmWorker(arquivo, payload)
      ]);

      assert.equal(a.ok, true, a.message || 'worker A falhou');
      assert.equal(b.ok, true, b.message || 'worker B falhou');
      assert.equal([a, b].filter((r) => r.criado).length, 1);
      assert.equal([a, b].filter((r) => r.reutilizado).length, 1);
      assert.equal(a.id, b.id);
      assert.equal(a.documentoRefId, 10);
      assert.equal(b.documentoRefId, 10);

      const verify = abrirVerificacaoArquivo(arquivo);
      try {
        assert.equal(verify.prepare('SELECT COUNT(*) AS n FROM rtc_documentos').get().n, 1);
        assert.equal(verify.prepare('SELECT COUNT(*) AS n FROM rtc_itens').get().n, 2);
        assert.equal(
          verify.prepare('SELECT idempotency_key AS k FROM rtc_documentos').get().k,
          'rtc-dual-conn-01'
        );
      } finally {
        verify.close();
      }

      // Nota de auditoria: com BEGIN IMMEDIATE + rechecagem na TX, a segunda conexão
      // tipicamente reutiliza por leitura serializada, sem necessariamente disparar UNIQUE.
      // O caminho UNIQUE do catch é exercitado no teste dedicado via gravarDocumentoRtc().
    } finally {
      try { fs.unlinkSync(arquivo); } catch (_) { /* ignore */ }
      try { fs.unlinkSync(`${arquivo}-wal`); } catch (_) { /* ignore */ }
      try { fs.unlinkSync(`${arquivo}-shm`); } catch (_) { /* ignore */ }
    }
  });

  it('concorrência real: mesma chave para documentos diferentes é rejeitada', async () => {
    const arquivo = criarArquivoRtcTemporario();
    try {
      const payloadA = payloadBase({
        idempotencyKey: 'rtc-dual-conflito-key',
        documentoRefId: 10,
        vendaId: 10
      });
      const payloadB = payloadBase({
        idempotencyKey: 'rtc-dual-conflito-key',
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
      });

      const primeiro = await gravarEmWorker(arquivo, payloadA);
      assert.equal(primeiro.ok, true, primeiro.message);
      assert.equal(primeiro.criado, true);

      const segundo = await gravarEmWorker(arquivo, payloadB);
      assert.equal(segundo.ok, false);
      assert.equal(segundo.codigo, 'IDEMPOTENCY_CONFLITO_DOCUMENTO');

      const verify = abrirVerificacaoArquivo(arquivo);
      try {
        assert.equal(verify.prepare('SELECT COUNT(*) AS n FROM rtc_documentos').get().n, 1);
        assert.equal(verify.prepare('SELECT documento_ref_id AS r FROM rtc_documentos').get().r, 10);
      } finally {
        verify.close();
      }
    } finally {
      try { fs.unlinkSync(arquivo); } catch (_) { /* ignore */ }
      try { fs.unlinkSync(`${arquivo}-wal`); } catch (_) { /* ignore */ }
      try { fs.unlinkSync(`${arquivo}-shm`); } catch (_) { /* ignore */ }
    }
  });

  it('caminho UNIQUE real passa por gravarDocumentoRtc e reutiliza o mesmo documento', () => {
    const db = bancoTemporario();
    const payload = payloadBase({ idempotencyKey: 'rtc-unique-path-01' });
    const primeiro = gravarDocumentoRtc(db, payload);
    assert.equal(primeiro.criado, true);

    // Força o INSERT a colidir: lookups anulados até o UNIQUE; depois o catch reutiliza.
    const dbForcandoUnique = dbComLookupsAnuladosAteConflito(db);
    const segundo = gravarDocumentoRtc(dbForcandoUnique, payload);
    assert.equal(segundo.criado, false);
    assert.equal(segundo.reutilizado, true);
    assert.equal(segundo.documento.id, primeiro.documento.id);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM rtc_documentos').get().n, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM rtc_itens').get().n, 2);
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

describe('RTC-02 — precisão numérica da persistência (sem banco)', () => {
  it('paraCentavos aceita ruído binário e rejeita terceira casa real', () => {
    assert.equal(_paraCentavos(0.1 + 0.2, 'totais.ibsUf'), 30);
    assert.equal(_paraCentavos(1.23, 'totais.cbs'), 123);
    assert.equal(_paraCentavos(0, 'totais.cbs'), 0);
    assert.equal(_paraCentavos(-0, 'totais.cbs'), 0);

    const meio = mensagem(() => _paraCentavos(1.005, 'totais.ibsUf'));
    assert.equal(meio.codigo, 'PARAMETRO_INVALIDO');
    assert.match(meio.message, /2 casas|arredondamento silencioso/i);

    const tresCasas = mensagem(() => _paraCentavos(1.239, 'totais.ibsUf'));
    assert.equal(tresCasas.codigo, 'PARAMETRO_INVALIDO');

    const negativo = mensagem(() => _paraCentavos(-0.01, 'totais.ibsUf'));
    assert.equal(negativo.codigo, 'PARAMETRO_INVALIDO');
  });

  it('paraEscala4 rejeita quinta casa real e aceita escala RTC-01', () => {
    assert.equal(_paraEscala4(0.1234, 'aliquotaIbsUf'), 1234);
    assert.equal(_paraEscala4(12.3456, 'aliquotaIbsUf'), 123456);
    assert.equal(_paraEscala4(0.1 * 0.1, 'aliquotaIbsUf'), 100);
    assert.equal(_paraEscala4(0.0001, 'aliquotaIbsMun'), 1);
    assert.equal(_paraEscala4(99.9999, 'aliquotaCbs'), 999999);
    assert.equal(_paraEscala4(100, 'aliquotaCbs'), 1000000);
    assert.equal(_paraEscala4(-0, 'aliquotaCbs'), 0);

    const quinta = mensagem(() => _paraEscala4(0.12345, 'aliquotaIbsUf'));
    assert.equal(quinta.codigo, 'PARAMETRO_INVALIDO');
    assert.match(quinta.message, /4 casas|arredondamento silencioso/i);

    const cinco = mensagem(() => _paraEscala4(12.34565, 'aliquotaIbsUf'));
    assert.equal(cinco.codigo, 'PARAMETRO_INVALIDO');

    const acima = mensagem(() => _paraEscala4(100.0001, 'aliquotaCbs'));
    assert.equal(acima.codigo, 'PARAMETRO_INVALIDO');
  });

  it('deCentavos/deEscala4 reconstruem sem divisão float e aceitam BigInt', () => {
    assert.equal(_deCentavos(101), 1.01);
    assert.equal(_deCentavos(999999999999), 9999999999.99);
    assert.equal(_deCentavos(123456000000), 1234560000);
    assert.equal(_deCentavos(0n), 0);
    assert.equal(_deCentavos(101n), 1.01);
    assert.equal(_deEscala4(123456), 12.3456);
    assert.equal(_deEscala4(1), 0.0001);
    assert.equal(_deEscala4(1000000n), 100);
    assert.equal(_deEscala4(null), null);
    assert.equal(_deCentavos(null), null);
  });

  it('round-trip com saída de calcularTributosRtc (RTC-01) sem perda', () => {
    const saida = calcularTributosRtc({
      cstIbsCbs: '000',
      cClassTrib: '000001',
      baseCalculo: 9999999999.99,
      aliquotaIbsUf: 12.3456,
      aliquotaIbsMun: 0.0001,
      aliquotaCbs: 0.1,
      reducaoBasePercentual: 0.0001,
      parametrosVersao: 'rtc-02-compat-01',
      modalidade: 'ad_valorem',
      is: {
        aplicavel: true,
        modalidade: 'ad_valorem',
        cstIs: '000',
        cClassTribIs: '000001',
        baseCalculo: 80.05,
        aliquota: 2.5
      }
    });

    const monetarios = [
      ['baseCalculoUtilizada', saida.baseCalculoUtilizada],
      ['ibsUf', saida.ibsUf],
      ['ibsMunicipio', saida.ibsMunicipio],
      ['ibsTotal', saida.ibsTotal],
      ['cbs', saida.cbs],
      ['totalRtc', saida.totalRtc],
      ['is.valor', saida.is.valor]
    ];
    monetarios.forEach(([nome, valor]) => {
      const centavos = _paraCentavos(valor, nome);
      assert.equal(Number.isSafeInteger(centavos), true, nome);
      assert.equal(_deCentavos(centavos), valor, nome);
    });

    const aliquotas = [
      ['aliquotaIbsUf', saida.aliquotaIbsUf],
      ['aliquotaIbsMun', saida.aliquotaIbsMun],
      ['aliquotaCbs', saida.aliquotaCbs],
      ['reducaoBasePercentual', saida.reducaoBasePercentual],
      ['is.aliquota', saida.is.aliquota]
    ];
    aliquotas.forEach(([nome, valor]) => {
      const escala = _paraEscala4(valor, nome);
      assert.equal(Number.isSafeInteger(escala), true, nome);
      assert.equal(_deEscala4(escala), valor, nome);
    });

    // Evidência: base reduzida 9999989999.99 × 12.3456% → 1234558765.44
    assert.equal(saida.baseCalculoUtilizada, 9999989999.99);
    assert.equal(saida.ibsUf, 1234558765.44);
    assert.equal(_paraCentavos(saida.ibsUf, 'ibsUf'), 123455876544);
    assert.equal(Number.isSafeInteger(123455876544), true);
  });

  it('fonte da persistência não usa EPSILON nem toFixed na conversão', () => {
    const fonte = fs.readFileSync(SERVICO_RTC_ABS, 'utf8');
    assert.doesNotMatch(fonte, /Number\.EPSILON/);
    assert.doesNotMatch(fonte, /\.toFixed\s*\(/);
    assert.match(fonte, /1e-8/);
    assert.match(fonte, /BigInt/);
    assert.match(fonte, /Number\.isSafeInteger/);
  });
});
