/**
 * RTC-06B — parser de entrada: leitura e preservação RTC.
 *
 * Executar:
 *   node --test tests/fiscal/rtc/parser-entrada-rtc.test.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const NFeParserService = require('../../../backend/shared/nfe/NFeParserService');
const { extrairTributosRtcItemNfe } = require('../../../backend/shared/nfe/mappers/extrairTributosRtcItemNfe');
const { extrairTotaisRtcNfe } = require('../../../backend/shared/nfe/mappers/extrairTotaisRtcNfe');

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

describe('RTC-06B — extratores RTC isolados', () => {
  it('retorna null quando imposto/total não têm grupos RTC', () => {
    assert.equal(extrairTributosRtcItemNfe({ ICMS: { ICMSSN102: { CSOSN: '102' } } }), null);
    assert.equal(extrairTotaisRtcNfe({ ICMSTot: { vNF: '100.00' } }), null);
  });

  it('lê IS e IBSCBS sem misturar CST IBS/CBS com CST ICMS', () => {
    const rtc = extrairTributosRtcItemNfe({
      ICMS: { ICMSSN102: { CST: '00', CSOSN: '102' } },
      IBSCBS: {
        CST: '000',
        cClassTrib: '000001',
        gIBSCBS: {
          vBC: '100.00',
          gIBSUF: { pIBSUF: '0.1000', vIBSUF: '0.10' },
          gIBSMun: { pIBSMun: '0.0500', vIBSMun: '0.05' },
          vIBS: '0.15',
          gCBS: { pCBS: '0.9000', vCBS: '0.90' }
        }
      },
      IS: {
        CSTIS: '000',
        cClassTribIS: '000001',
        vBCIS: '80.00',
        pIS: '2.0000',
        vIS: '1.60'
      }
    });
    assert.equal(rtc.ibscbs.cst_ibs_cbs, '000');
    assert.equal(rtc.ibscbs.c_class_trib, '000001');
    assert.equal(rtc.is.cst_is, '000');
    assert.equal(rtc.is.v_is, 1.6);
    assert.equal(Object.prototype.hasOwnProperty.call(rtc.ibscbs, 'cst'), false);
  });
});

describe('RTC-06B — parse de entrada com RTC', () => {
  it('XML com RTC: preserva grupos no DTO/parse_json sem recalcular', async () => {
    const parsed = await NFeParserService.parse(ler('nfe-entrada-com-rtc-sample.xml'));

    assert.equal(parsed.valor_total_nota, 100);
    assert.ok(parsed.rtc);
    assert.equal(parsed.rtc.v_nf_tot, 102.65);
    assert.equal(parsed.rtc.is_tot.v_is, 1.6);
    assert.equal(parsed.rtc.ibscbs_tot.v_bc_ibscbs, 100);
    assert.equal(parsed.rtc.ibscbs_tot.v_ibs_uf, 0.1);
    assert.equal(parsed.rtc.ibscbs_tot.v_ibs_mun, 0.05);
    assert.equal(parsed.rtc.ibscbs_tot.v_ibs, 0.15);
    assert.equal(parsed.rtc.ibscbs_tot.v_cbs, 0.9);

    const item = parsed.itens[0];
    assert.equal(item.cst, '');
    assert.equal(item.csosn, '102');
    assert.ok(item.rtc);
    assert.equal(item.rtc.ibscbs.cst_ibs_cbs, '000');
    assert.equal(item.rtc.ibscbs.c_class_trib, '000001');
    assert.equal(item.rtc.ibscbs.g_ibscbs.v_bc, 100);
    assert.equal(item.rtc.ibscbs.g_ibscbs.v_ibs_uf, 0.1);
    assert.equal(item.rtc.ibscbs.g_ibscbs.v_cbs, 0.9);
    assert.equal(item.rtc.is.cst_is, '000');
    assert.equal(item.rtc.is.v_is, 1.6);

    assert.notEqual(parsed.valor_total_nota, parsed.rtc.v_nf_tot);
    assert.notEqual(item.cst, item.rtc.ibscbs.cst_ibs_cbs);
  });

  it('XML sem RTC: estrutura legada sem bloco rtc', async () => {
    const parsed = await NFeParserService.parse(ler('nfe-direta-sample.xml'));
    assert.equal(Object.prototype.hasOwnProperty.call(parsed, 'rtc'), false);
    assert.equal(parsed.valor_total_nota, 450);
    assert.equal(parsed.itens.length, 1);
    assert.equal(Object.prototype.hasOwnProperty.call(parsed.itens[0], 'rtc'), false);
    assert.equal(parsed.itens[0].produto_nome, 'Arroz Tipo 1 5kg');
  });

  it('nfeProc legado continua parseável e sem RTC inventado', async () => {
    const parsed = await NFeParserService.parse(ler('nfe-proc-sample.xml'));
    assert.equal(parsed.numero_nf, '1001');
    assert.equal(parsed.valor_total_nota, 122.5);
    assert.equal(Object.prototype.hasOwnProperty.call(parsed, 'rtc'), false);
    for (const item of parsed.itens) {
      assert.equal(Object.prototype.hasOwnProperty.call(item, 'rtc'), false);
    }
  });

  it('ImportacaoFinanceiraNfe.js permanece sem alteração nesta sprint', () => {
    assert.equal(sha256Arquivo(IMPORTACAO_FINANCEIRA), HASH_IMPORTACAO_FINANCEIRA_BASELINE);
    const fonte = fs.readFileSync(IMPORTACAO_FINANCEIRA, 'utf8');
    assert.doesNotMatch(fonte, /IBSCBS|ISTot|vNFTot|cClassTrib|extrairTotaisRtcNfe/);
  });

  it('mapper não passa vNFTot ao financeiro legado', () => {
    const mapper = fs.readFileSync(
      path.join(__dirname, '../../../backend/shared/nfe/mappers/nfeXmlMapper.js'),
      'utf8'
    );
    assert.match(mapper, /montarImportacaoFinanceiraNfe\(\{[\s\S]*icmsTot:\s*total/);
    assert.doesNotMatch(mapper, /montarImportacaoFinanceiraNfe\([^)]*vNFTot/);
    assert.match(mapper, /extrairTributosRtcItemNfe/);
    assert.match(mapper, /extrairTotaisRtcNfe/);
  });
});
