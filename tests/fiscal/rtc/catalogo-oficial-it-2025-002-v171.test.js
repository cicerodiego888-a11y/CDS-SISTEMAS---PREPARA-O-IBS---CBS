/**
 * RTC-03A — catálogo oficial IT 2025.002 v1.71 (CST IBS/CBS e cClassTrib).
 * Não valida classificação de produto. Não altera RTC-01/RTC-02.
 *
 * Executar: node --test tests/fiscal/rtc/catalogo-oficial-it-2025-002-v171.test.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const XLSX = require('xlsx');

const CATALOGO_DIR = path.join(
  __dirname,
  '../../../backend/services/fiscal/rtc/catalogo'
);
const META_PATH = path.join(CATALOGO_DIR, 'metadados-it-2025.002-v1.71.json');
const EXTRACAO_PATH = path.join(CATALOGO_DIR, 'extracao-cst-cclasstrib-v1.71.json');

function sha256Arquivo(caminho) {
  return crypto.createHash('sha256').update(fs.readFileSync(caminho)).digest('hex');
}

describe('RTC-03A — catálogo oficial IT 2025.002 v1.71', () => {
  it('arquivo original presente, íntegro e com hash conferível', () => {
    assert.ok(fs.existsSync(META_PATH), 'metadados ausentes');
    const meta = JSON.parse(fs.readFileSync(META_PATH, 'utf8'));
    assert.equal(meta.informeTecnico, 'IT 2025.002');
    assert.equal(meta.versaoInforme, '1.71');
    assert.equal(meta.dataPublicacao, '2026-10-30');
    assert.match(meta.origemOficial.paginaDocumentos, /dfe-portal\.svrs\.rs\.gov\.br/i);
    assert.ok(Array.isArray(meta.arquivosOriginais));
    assert.ok(meta.arquivosOriginais.length >= 1);

    const xlsxMeta = meta.arquivosOriginais.find((a) => String(a.caminho).endsWith('.xlsx'));
    assert.ok(xlsxMeta, 'metadado do xlsx ausente');
    const xlsxPath = path.join(CATALOGO_DIR, xlsxMeta.caminho);
    assert.ok(fs.existsSync(xlsxPath), 'xlsx original ausente');
    assert.equal(sha256Arquivo(xlsxPath), xlsxMeta.sha256);
    assert.equal(fs.statSync(xlsxPath).size, xlsxMeta.bytes);

    const pdfMeta = meta.arquivosOriginais.find((a) => String(a.caminho).endsWith('.pdf'));
    assert.ok(pdfMeta, 'metadado do pdf ausente');
    const pdfPath = path.join(CATALOGO_DIR, pdfMeta.caminho);
    assert.ok(fs.existsSync(pdfPath), 'pdf original ausente');
    assert.equal(sha256Arquivo(pdfPath), pdfMeta.sha256);
    assert.equal(fs.readFileSync(pdfPath).subarray(0, 4).toString('ascii'), '%PDF');
  });

  it('extrai CST e cClassTrib sem alterar códigos do original', () => {
    const meta = JSON.parse(fs.readFileSync(META_PATH, 'utf8'));
    const extracao = JSON.parse(fs.readFileSync(EXTRACAO_PATH, 'utf8'));
    const xlsxPath = path.join(CATALOGO_DIR, meta.arquivosOriginais.find((a) => a.caminho.endsWith('.xlsx')).caminho);
    const wb = XLSX.readFile(xlsxPath, { raw: false, cellText: true });
    const cclassRows = XLSX.utils.sheet_to_json(wb.Sheets['cClass 2026-09-01'], { defval: null, raw: false });
    const cstRows = XLSX.utils.sheet_to_json(wb.Sheets['CST 2026-09-01'], { defval: null, raw: false });

    const cstOriginal = cstRows
      .map((r) => String(r['CST-IBS/CBS'] || '').trim())
      .filter((c) => /^\d{3}$/.test(c));
    const cClassOriginal = cclassRows
      .map((r) => String(r['cClassTrib'] || '').trim())
      .filter((c) => /^\d{6}$/.test(c));

    assert.deepEqual(
      extracao.cst.map((r) => r.cstIbsCbs),
      cstOriginal
    );
    assert.deepEqual(
      extracao.cClassTrib.map((r) => r.cClassTrib),
      cClassOriginal
    );
    assert.equal(extracao.totais.cst, 18);
    assert.equal(extracao.totais.cClassTrib, 173);
    assert.ok(extracao.cst.some((r) => r.cstIbsCbs === '000'));
    assert.ok(extracao.cClassTrib.some((r) => r.cClassTrib === '000001'));
  });

  it('cClassTrib tem 6 dígitos e os 3 primeiros coincidem com o CST', () => {
    const extracao = JSON.parse(fs.readFileSync(EXTRACAO_PATH, 'utf8'));
    for (const item of extracao.cClassTrib) {
      assert.match(item.cClassTrib, /^\d{6}$/);
      assert.match(item.cstIbsCbs, /^\d{3}$/);
      assert.equal(item.cClassTrib.slice(0, 3), item.cstIbsCbs);
    }
    for (const item of extracao.cst) {
      assert.match(item.cstIbsCbs, /^\d{3}$/);
    }
  });

  it('registra lacunas sem inventar códigos e não classifica produto', () => {
    const meta = JSON.parse(fs.readFileSync(META_PATH, 'utf8'));
    const extracao = JSON.parse(fs.readFileSync(EXTRACAO_PATH, 'utf8'));
    assert.equal(meta.politica.validacaoAutomatica, false);
    assert.equal(meta.politica.classificacaoProduto, false);
    assert.equal(meta.politica.alteracaoCodigos, false);

    const lacunaIs = extracao.lacunas.find((l) => /Imposto Seletivo/i.test(l.dominio));
    assert.ok(lacunaIs);
    assert.equal(lacunaIs.status, 'AUSENTE_NESTA_TABELA');

    const gerador = fs.readFileSync(path.join(CATALOGO_DIR, 'gerar-extracao-do-original.js'), 'utf8');
    assert.doesNotMatch(gerador, /classificarProduto|atribuirCClassTrib|inferirCst/i);
    assert.doesNotMatch(gerador, /UPDATE\s+produtos\b|gravarProduto\b|require\(['"][^'"]*produtos/i);
    assert.match(meta.politica.observacao, /Não implementa validação RTC-03 nem classifica produtos/i);
  });

  it('não altera RTC-01, RTC-02, database.js nem migrations oficiais', () => {
    const databaseJs = fs.readFileSync(path.join(__dirname, '../../../backend/database.js'), 'utf8');
    assert.doesNotMatch(databaseJs, /catalogo\/original|extracao-cst-cclasstrib|IT 2025\.002/);

    const calc = fs.readFileSync(
      path.join(__dirname, '../../../backend/services/fiscal/rtc/calcularTributosRtc.js'),
      'utf8'
    );
    const pers = fs.readFileSync(
      path.join(__dirname, '../../../backend/services/fiscal/rtc/persistirTributosRtc.js'),
      'utf8'
    );
    assert.doesNotMatch(calc, /catalogo\/original|extracao-cst-cclasstrib/);
    assert.doesNotMatch(pers, /catalogo\/original|extracao-cst-cclasstrib/);
  });
});
