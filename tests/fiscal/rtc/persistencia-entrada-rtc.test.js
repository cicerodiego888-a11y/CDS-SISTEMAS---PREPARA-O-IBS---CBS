/**
 * RTC-06D — round-trip RTC na Central e backfill mínimo no bridge.
 *
 * Executar:
 *   node --test tests/fiscal/rtc/persistencia-entrada-rtc.test.js
 *   node tests/compras/rc4314-fluxo-financeiro-central.test.js
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const sqlite3 = require('sqlite3').verbose();
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

const NFeParserService = require('../../../backend/shared/nfe/NFeParserService');
const CentralDocumentosRepository = require(
  '../../../backend/motores/central-entradas/repositories/CentralDocumentosRepository'
);
const CentralComprasBridgeService = require(
  '../../../backend/motores/central-entradas/services/CentralComprasBridgeService'
);
const { DocumentoFiscalStatus } = require(
  '../../../backend/motores/central-entradas/core/DocumentoFiscalStatus'
);

const FIXTURES = path.join(__dirname, '../../shared/nfe/fixtures');
const IMPORTACAO_FINANCEIRA = path.join(
  __dirname,
  '../../../backend/services/compras/ImportacaoFinanceiraNfe.js'
);
const HASH_IMPORTACAO_FINANCEIRA_BASELINE =
  '8fc1467bc35d0debc694d51521eb37d26b4aa586cd24cb2432c8378be180b612';

function ler(nome) {
  return fs.readFileSync(path.join(FIXTURES, nome), 'utf8');
}

function sha256Arquivo(caminho) {
  return crypto.createHash('sha256').update(fs.readFileSync(caminho)).digest('hex');
}

function run(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function cb(err) {
      if (err) return reject(err);
      resolve({ lastID: this.lastID, changes: this.changes });
    });
  });
}

async function criarSchemaMinimo(db) {
  await run(db, `
    CREATE TABLE IF NOT EXISTS compras (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tipo_entrada TEXT,
      tipo_entrada_sugerido TEXT,
      tipo_entrada_confianca REAL,
      tipo_entrada_motivo TEXT,
      tipo_entrada_alterado INTEGER
    )
  `);
  await run(db, `
    CREATE TABLE IF NOT EXISTS central_entradas_documentos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chave TEXT NOT NULL UNIQUE,
      numero TEXT,
      serie TEXT,
      modelo TEXT DEFAULT '55',
      fornecedor TEXT,
      cnpj_fornecedor TEXT,
      data_emissao TEXT,
      data_entrada TEXT,
      valor_total REAL,
      xml TEXT,
      nsu TEXT,
      origem TEXT DEFAULT 'dfe',
      status TEXT NOT NULL,
      status_detalhe TEXT,
      tipo_documento TEXT,
      parse_json TEXT,
      miip_sessao_id TEXT,
      miip_resumo_json TEXT,
      compra_id INTEGER,
      usuario_id INTEGER,
      processado_em DATETIME,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);
}

function abrirDbTemp() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cds-rtc-06d-'));
  process.env.DB_DIR = tmpDir;
  const dbPath = path.join(tmpDir, 'mercadao.db');
  const db = new sqlite3.Database(dbPath);
  db.whenReady = (cb) => {
    if (typeof cb === 'function') cb(null);
  };
  db.isReady = () => true;
  return { db, tmpDir };
}

function fecharDb(db) {
  return new Promise((resolve) => {
    db.close(() => resolve());
  });
}

function omitirRtcDoParse(parsed) {
  const clone = JSON.parse(JSON.stringify(parsed));
  delete clone.rtc;
  if (Array.isArray(clone.itens)) {
    clone.itens = clone.itens.map((item) => {
      if (!item || typeof item !== 'object') return item;
      const semRtc = { ...item };
      delete semRtc.rtc;
      return semRtc;
    });
  }
  return clone;
}

function completarFinanceiro(parse) {
  const clone = JSON.parse(JSON.stringify(parse));
  clone.valor_icms_st = clone.valor_icms_st ?? 0;
  clone.forma_pagamento = clone.forma_pagamento || '01';
  clone.condicao_pagamento = clone.condicao_pagamento || 'avista';
  clone.pagamentos = clone.pagamentos?.length
    ? clone.pagamentos
    : [{ tPag: '01', vPag: clone.valor_total_nota || 0 }];
  if (clone.valor_total_nota == null) clone.valor_total_nota = 100;
  return clone;
}

function snapshotFinanceiro(parse) {
  return {
    valor_total_nota: parse.valor_total_nota,
    forma_pagamento: parse.forma_pagamento,
    condicao_pagamento: parse.condicao_pagamento,
    valor_icms_st: parse.valor_icms_st,
    valor_ipi: parse.valor_ipi,
    valor_seguro: parse.valor_seguro,
    pagamentos: JSON.parse(JSON.stringify(parse.pagamentos || []))
  };
}

function blocoIbscbsItem({ cClassTrib, vIbsUf, vIbsMun, vIbs, vCbs }) {
  return `
        <IBSCBS>
          <CST>000</CST>
          <cClassTrib>${cClassTrib}</cClassTrib>
          <gIBSCBS>
            <vBC>100.00</vBC>
            <gIBSUF><pIBSUF>0.1000</pIBSUF><vIBSUF>${vIbsUf}</vIBSUF></gIBSUF>
            <gIBSMun><pIBSMun>0.0500</pIBSMun><vIBSMun>${vIbsMun}</vIBSMun></gIBSMun>
            <vIBS>${vIbs}</vIBS>
            <gCBS><pCBS>0.9000</pCBS><vCBS>${vCbs}</vCBS></gCBS>
          </gIBSCBS>
        </IBSCBS>`;
}

function xmlDoisItensRtc() {
  return `<?xml version="1.0" encoding="UTF-8"?>
<NFe xmlns="http://www.portalfiscal.inf.br/nfe">
  <infNFe Id="NFe35260112345678000199550010000000992000000092" versao="4.00">
    <ide>
      <nNF>9992</nNF>
      <serie>1</serie>
      <mod>55</mod>
      <dhEmi>2026-10-15T10:00:00-03:00</dhEmi>
    </ide>
    <emit>
      <CNPJ>12345678000199</CNPJ>
      <xNome>Fornecedor RTC 2 Itens</xNome>
    </emit>
    <det nItem="1">
      <prod>
        <cProd>A1</cProd><cEAN>SEM GTIN</cEAN><xProd>Item A</xProd>
        <NCM>10063021</NCM><CFOP>5102</CFOP><uCom>UN</uCom>
        <qCom>1.0000</qCom><vUnCom>100.00</vUnCom><vProd>100.00</vProd>
      </prod>
      <imposto>
        <ICMS><ICMSSN102><orig>0</orig><CSOSN>102</CSOSN></ICMSSN102></ICMS>
        ${blocoIbscbsItem({ cClassTrib: '000001', vIbsUf: '0.10', vIbsMun: '0.05', vIbs: '0.15', vCbs: '0.90' })}
        <IS><CSTIS>000</CSTIS><cClassTribIS>000001</cClassTribIS><vBCIS>80.00</vBCIS><pIS>2.0000</pIS><vIS>1.60</vIS></IS>
      </imposto>
    </det>
    <det nItem="2">
      <prod>
        <cProd>B2</cProd><cEAN>SEM GTIN</cEAN><xProd>Item B</xProd>
        <NCM>10063021</NCM><CFOP>5102</CFOP><uCom>UN</uCom>
        <qCom>1.0000</qCom><vUnCom>100.00</vUnCom><vProd>100.00</vProd>
      </prod>
      <imposto>
        <ICMS><ICMSSN102><orig>0</orig><CSOSN>102</CSOSN></ICMSSN102></ICMS>
        ${blocoIbscbsItem({ cClassTrib: '000002', vIbsUf: '0.20', vIbsMun: '0.10', vIbs: '0.30', vCbs: '1.80' })}
        <IS><CSTIS>000</CSTIS><cClassTribIS>000002</cClassTribIS><vBCIS>80.00</vBCIS><pIS>3.0000</pIS><vIS>2.40</vIS></IS>
      </imposto>
    </det>
    <total>
      <ICMSTot>
        <vBC>0.00</vBC><vICMS>0.00</vICMS><vProd>200.00</vProd><vDesc>0.00</vDesc>
        <vFrete>0.00</vFrete><vOutro>0.00</vOutro><vIPI>0.00</vIPI>
        <vPIS>0.00</vPIS><vCOFINS>0.00</vCOFINS><vNF>200.00</vNF>
      </ICMSTot>
      <ISTot><vIS>4.00</vIS></ISTot>
      <IBSCBSTot>
        <vBCIBSCBS>200.00</vBCIBSCBS>
        <gIBS>
          <gIBSUF><vDif>0.00</vDif><vDevTrib>0.00</vDevTrib><vIBSUF>0.30</vIBSUF></gIBSUF>
          <gIBSMun><vDif>0.00</vDif><vDevTrib>0.00</vDevTrib><vIBSMun>0.15</vIBSMun></gIBSMun>
          <vIBS>0.45</vIBS><vCredPres>0.00</vCredPres><vCredPresCondSus>0.00</vCredPresCondSus>
        </gIBS>
        <gCBS>
          <vDif>0.00</vDif><vDevTrib>0.00</vDevTrib><vCBS>2.70</vCBS>
          <vCredPres>0.00</vCredPres><vCredPresCondSus>0.00</vCredPresCondSus>
        </gCBS>
      </IBSCBSTot>
      <vNFTot>207.15</vNFTot>
    </total>
  </infNFe>
</NFe>`;
}

function repoMemoria(documento) {
  return {
    async buscarPorId(id) {
      if (Number(id) !== Number(documento.id)) return null;
      return JSON.parse(JSON.stringify(documento));
    }
  };
}

describe('RTC-06D — persistência Central atualizar → buscarPorId', () => {
  let db;
  let tmpDir;
  let repo;

  before(async () => {
    ({ db, tmpDir } = abrirDbTemp());
    await criarSchemaMinimo(db);
    repo = new CentralDocumentosRepository({ db });
  });

  after(async () => {
    if (db) await fecharDb(db);
    if (tmpDir) {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
  });

  it('preserva rtc de cabeçalho e itens após atualizar/buscarPorId', async () => {
    const xml = ler('nfe-entrada-com-rtc-sample.xml');
    const parsed = await NFeParserService.parse(xml);

    const inserido = await repo.inserir({
      chave: '35260112345678000199550010000000991000000099',
      numero: '9991',
      serie: '1',
      fornecedor: 'Fornecedor RTC Ltda',
      valorTotal: parsed.valor_total_nota,
      xml,
      origem: 'teste-rtc-06d',
      status: DocumentoFiscalStatus.SINCRONIZADA
    });

    await repo.atualizar(inserido.id, { parseJson: parsed });
    const lido = await repo.buscarPorId(inserido.id);

    assert.ok(lido.parseJson);
    assert.ok(lido.parseJson.rtc);
    assert.equal(lido.parseJson.rtc.v_nf_tot, 102.65);
    assert.equal(lido.parseJson.rtc.is_tot.v_is, 1.6);
    assert.equal(lido.parseJson.rtc.ibscbs_tot.v_cbs, 0.9);
    assert.ok(lido.parseJson.itens[0].rtc);
    assert.equal(lido.parseJson.itens[0].rtc.ibscbs.cst_ibs_cbs, '000');
    assert.equal(lido.parseJson.itens[0].rtc.is.v_is, 1.6);
    assert.equal(lido.parseJson.valor_total_nota, 100);
    assert.notEqual(lido.parseJson.valor_total_nota, lido.parseJson.rtc.v_nf_tot);
  });

  it('XML sem RTC: bloco rtc permanece omitido após persistência', async () => {
    const xml = ler('nfe-direta-sample.xml');
    const parsed = await NFeParserService.parse(xml);

    const inserido = await repo.inserir({
      chave: `3526011234567800019955001000000${String(Date.now()).slice(-6)}1000000001`,
      numero: '4501',
      serie: '1',
      fornecedor: 'Fornecedor Sem RTC',
      valorTotal: parsed.valor_total_nota,
      xml,
      origem: 'teste-rtc-06d',
      status: DocumentoFiscalStatus.SINCRONIZADA,
      parseJson: parsed
    });

    const lido = await repo.buscarPorId(inserido.id);
    assert.equal(Object.prototype.hasOwnProperty.call(lido.parseJson, 'rtc'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(lido.parseJson.itens[0], 'rtc'), false);
    assert.equal(lido.parseJson.valor_total_nota, 450);
  });
});

describe('RTC-06D — montarPayloadAbrirCompra e separação financeira', () => {
  it('propaga rtc de cabeçalho e itens no dadosCompra', async () => {
    const xml = ler('nfe-entrada-com-rtc-sample.xml');
    const parsed = await NFeParserService.parse(xml);
    const documento = {
      id: 601,
      chave: '35260112345678000199550010000000991000000099',
      status: DocumentoFiscalStatus.PRONTA_IMPORTACAO,
      xml,
      parseJson: parsed
    };
    const bridge = new CentralComprasBridgeService({
      documentosRepository: repoMemoria(documento),
      transitionService: {},
      revisaoPersistenteService: {}
    });

    const { dadosCompra } = await bridge.montarPayloadAbrirCompra(601);
    assert.ok(dadosCompra.rtc);
    assert.equal(dadosCompra.rtc.v_nf_tot, 102.65);
    assert.ok(dadosCompra.itens[0].rtc);
    assert.equal(dadosCompra.itens[0].rtc.ibscbs.c_class_trib, '000001');
    assert.equal(dadosCompra.valor_total_nota, 100);
    assert.notEqual(dadosCompra.valor_total_nota, dadosCompra.rtc.v_nf_tot);
  });

  it('valor_total_nota permanece ICMSTot.vNF e distinto de rtc.v_nf_tot', async () => {
    const xml = ler('nfe-entrada-com-rtc-sample.xml');
    const parsed = await NFeParserService.parse(xml);
    assert.equal(parsed.valor_total_nota, 100);
    assert.equal(parsed.rtc.v_nf_tot, 102.65);
    assert.notEqual(parsed.valor_total_nota, parsed.rtc.v_nf_tot);

    const bridge = new CentralComprasBridgeService({
      documentosRepository: repoMemoria({
        id: 602,
        chave: 'chave-602',
        status: DocumentoFiscalStatus.PRONTA_IMPORTACAO,
        xml,
        parseJson: parsed
      }),
      transitionService: {},
      revisaoPersistenteService: {}
    });
    const { dadosCompra } = await bridge.montarPayloadAbrirCompra(602);
    assert.equal(dadosCompra.valor_total_nota, 100);
    assert.equal(dadosCompra.rtc.v_nf_tot, 102.65);
  });

  it('backfill: parse sem rtc + XML com rtc copia cabeçalho/itens sem alterar financeiro', async () => {
    const xml = ler('nfe-entrada-com-rtc-sample.xml');
    const parsedCompleto = await NFeParserService.parse(xml);
    const parseAntigo = completarFinanceiro(omitirRtcDoParse(parsedCompleto));
    const financeiroAntes = snapshotFinanceiro(parseAntigo);

    assert.equal(Object.prototype.hasOwnProperty.call(parseAntigo, 'rtc'), false);

    const bridge = new CentralComprasBridgeService({
      documentosRepository: repoMemoria({
        id: 603,
        chave: 'chave-603',
        status: DocumentoFiscalStatus.PRONTA_IMPORTACAO,
        xml,
        parseJson: parseAntigo
      }),
      transitionService: {},
      revisaoPersistenteService: {}
    });

    const { dadosCompra } = await bridge.montarPayloadAbrirCompra(603);
    assert.ok(dadosCompra.rtc);
    assert.equal(dadosCompra.rtc.v_nf_tot, 102.65);
    assert.ok(dadosCompra.itens[0].rtc);
    assert.equal(dadosCompra.itens[0].rtc.is.v_is, 1.6);
    assert.equal(dadosCompra.valor_total_nota, financeiroAntes.valor_total_nota);
    assert.equal(dadosCompra.forma_pagamento, financeiroAntes.forma_pagamento);
    assert.equal(dadosCompra.condicao_pagamento, financeiroAntes.condicao_pagamento);
    assert.equal(dadosCompra.valor_icms_st, financeiroAntes.valor_icms_st);
    assert.deepEqual(dadosCompra.pagamentos, financeiroAntes.pagamentos);
    assert.notEqual(dadosCompra.valor_total_nota, dadosCompra.rtc.v_nf_tot);
  });

  it('RTC-06D.1 — cabeçalho com rtc e item sem rtc: backfill só do item', async () => {
    const xml = ler('nfe-entrada-com-rtc-sample.xml');
    const parsed = await NFeParserService.parse(xml);
    const rtcCabecalhoOriginal = JSON.parse(JSON.stringify(parsed.rtc));
    const parseParcial = completarFinanceiro(JSON.parse(JSON.stringify(parsed)));
    delete parseParcial.itens[0].rtc;
    const financeiroAntes = snapshotFinanceiro(parseParcial);

    assert.ok(parseParcial.rtc);
    assert.equal(Object.prototype.hasOwnProperty.call(parseParcial.itens[0], 'rtc'), false);

    const bridge = new CentralComprasBridgeService({
      documentosRepository: repoMemoria({
        id: 604,
        chave: 'chave-604',
        status: DocumentoFiscalStatus.PRONTA_IMPORTACAO,
        xml,
        parseJson: parseParcial
      }),
      transitionService: {},
      revisaoPersistenteService: {}
    });

    const { dadosCompra } = await bridge.montarPayloadAbrirCompra(604);
    assert.deepEqual(dadosCompra.rtc, rtcCabecalhoOriginal);
    assert.ok(dadosCompra.itens[0].rtc);
    assert.equal(dadosCompra.itens[0].rtc.ibscbs.cst_ibs_cbs, '000');
    assert.equal(dadosCompra.itens[0].rtc.is.v_is, 1.6);
    assert.equal(dadosCompra.valor_total_nota, financeiroAntes.valor_total_nota);
    assert.equal(dadosCompra.forma_pagamento, financeiroAntes.forma_pagamento);
    assert.deepEqual(dadosCompra.pagamentos, financeiroAntes.pagamentos);
  });

  it('RTC-06D.1 — associação por nItem quando ordem dos itens diverge', async () => {
    const xml = xmlDoisItensRtc();
    const parsedXml = await NFeParserService.parse(xml);
    assert.equal(parsedXml.itens.length, 2);
    assert.equal(parsedXml.itens[0].rtc.ibscbs.c_class_trib, '000001');
    assert.equal(parsedXml.itens[1].rtc.ibscbs.c_class_trib, '000002');

    // Ordem invertida no parse persistido; nItem aponta para o item XML correto.
    const parsePersistido = completarFinanceiro({
      ...omitirRtcDoParse(parsedXml),
      rtc: parsedXml.rtc,
      valor_total_nota: parsedXml.valor_total_nota,
      itens: [
        {
          ...omitirRtcDoParse({ itens: [parsedXml.itens[1]] }).itens[0],
          nItem: 2,
          produto_nome: 'Item B persistido'
        },
        {
          ...omitirRtcDoParse({ itens: [parsedXml.itens[0]] }).itens[0],
          nItem: 1,
          produto_nome: 'Item A persistido'
        }
      ]
    });
    const financeiroAntes = snapshotFinanceiro(parsePersistido);
    const rtcCabecalhoAntes = JSON.parse(JSON.stringify(parsePersistido.rtc));

    assert.ok(parsePersistido.rtc);
    assert.equal(Object.prototype.hasOwnProperty.call(parsePersistido.itens[0], 'rtc'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(parsePersistido.itens[1], 'rtc'), false);

    const bridge = new CentralComprasBridgeService({
      documentosRepository: repoMemoria({
        id: 605,
        chave: 'chave-605',
        status: DocumentoFiscalStatus.PRONTA_IMPORTACAO,
        xml,
        parseJson: parsePersistido
      }),
      transitionService: {},
      revisaoPersistenteService: {}
    });

    const { dadosCompra } = await bridge.montarPayloadAbrirCompra(605);
    assert.deepEqual(dadosCompra.rtc, rtcCabecalhoAntes);
    assert.equal(dadosCompra.itens[0].nItem, 2);
    assert.equal(dadosCompra.itens[0].rtc.ibscbs.c_class_trib, '000002');
    assert.equal(dadosCompra.itens[0].rtc.is.v_is, 2.4);
    assert.equal(dadosCompra.itens[1].nItem, 1);
    assert.equal(dadosCompra.itens[1].rtc.ibscbs.c_class_trib, '000001');
    assert.equal(dadosCompra.itens[1].rtc.is.v_is, 1.6);
    assert.equal(dadosCompra.valor_total_nota, financeiroAntes.valor_total_nota);
    assert.equal(dadosCompra.forma_pagamento, financeiroAntes.forma_pagamento);
    assert.deepEqual(dadosCompra.pagamentos, financeiroAntes.pagamentos);
  });

  it('RTC-06D.1 — nItem inexistente no XML não recebe RTC do índice coincidente', async () => {
    const xml = xmlDoisItensRtc();
    const parsedXml = await NFeParserService.parse(xml);
    const parsePersistido = completarFinanceiro({
      ...omitirRtcDoParse(parsedXml),
      rtc: parsedXml.rtc,
      valor_total_nota: parsedXml.valor_total_nota,
      itens: [
        {
          // nItem 99 não existe no XML; índice 0 coincidiria com item A (000001) se houvesse fallback.
          ...omitirRtcDoParse({ itens: [parsedXml.itens[0]] }).itens[0],
          nItem: 99,
          produto_nome: 'Item órfão nItem 99'
        },
        {
          ...omitirRtcDoParse({ itens: [parsedXml.itens[1]] }).itens[0],
          nItem: 2,
          produto_nome: 'Item B'
        }
      ]
    });
    const financeiroAntes = snapshotFinanceiro(parsePersistido);

    const bridge = new CentralComprasBridgeService({
      documentosRepository: repoMemoria({
        id: 607,
        chave: 'chave-607',
        status: DocumentoFiscalStatus.PRONTA_IMPORTACAO,
        xml,
        parseJson: parsePersistido
      }),
      transitionService: {},
      revisaoPersistenteService: {}
    });

    const { dadosCompra } = await bridge.montarPayloadAbrirCompra(607);
    assert.equal(dadosCompra.itens[0].nItem, 99);
    assert.equal(Object.prototype.hasOwnProperty.call(dadosCompra.itens[0], 'rtc'), false);
    assert.equal(dadosCompra.itens[1].nItem, 2);
    assert.ok(dadosCompra.itens[1].rtc);
    assert.equal(dadosCompra.itens[1].rtc.ibscbs.c_class_trib, '000002');
    assert.equal(dadosCompra.valor_total_nota, financeiroAntes.valor_total_nota);
    assert.deepEqual(dadosCompra.pagamentos, financeiroAntes.pagamentos);
  });

  it('RTC-06D.1 — nunca sobrescreve rtc existente nem financeiro', async () => {
    const xml = ler('nfe-entrada-com-rtc-sample.xml');
    const parsed = await NFeParserService.parse(xml);
    const parseComRtcManual = completarFinanceiro(JSON.parse(JSON.stringify(parsed)));
    parseComRtcManual.rtc = { ...parseComRtcManual.rtc, v_nf_tot: 999.99, marcador: 'CABECALHO_PRESERVADO' };
    parseComRtcManual.itens[0].rtc = {
      ...parseComRtcManual.itens[0].rtc,
      marcador: 'ITEM_PRESERVADO',
      is: { ...parseComRtcManual.itens[0].rtc.is, v_is: 77.77 }
    };
    const financeiroAntes = snapshotFinanceiro(parseComRtcManual);
    const rtcCabecalhoAntes = JSON.parse(JSON.stringify(parseComRtcManual.rtc));
    const rtcItemAntes = JSON.parse(JSON.stringify(parseComRtcManual.itens[0].rtc));

    const bridge = new CentralComprasBridgeService({
      documentosRepository: repoMemoria({
        id: 606,
        chave: 'chave-606',
        status: DocumentoFiscalStatus.PRONTA_IMPORTACAO,
        xml,
        parseJson: parseComRtcManual
      }),
      transitionService: {},
      revisaoPersistenteService: {}
    });

    const { dadosCompra } = await bridge.montarPayloadAbrirCompra(606);
    assert.deepEqual(dadosCompra.rtc, rtcCabecalhoAntes);
    assert.deepEqual(dadosCompra.itens[0].rtc, rtcItemAntes);
    assert.equal(dadosCompra.valor_total_nota, financeiroAntes.valor_total_nota);
    assert.equal(dadosCompra.forma_pagamento, financeiroAntes.forma_pagamento);
    assert.equal(dadosCompra.condicao_pagamento, financeiroAntes.condicao_pagamento);
    assert.deepEqual(dadosCompra.pagamentos, financeiroAntes.pagamentos);
  });

  it('ImportacaoFinanceiraNfe.js permanece intacto', () => {
    assert.equal(sha256Arquivo(IMPORTACAO_FINANCEIRA), HASH_IMPORTACAO_FINANCEIRA_BASELINE);
  });
});
