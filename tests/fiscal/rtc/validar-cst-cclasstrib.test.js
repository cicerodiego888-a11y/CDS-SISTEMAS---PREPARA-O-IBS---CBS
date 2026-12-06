/**
 * RTC-03B — validador puro CST IBS/CBS + cClassTrib (catálogo RTC-03A).
 *
 * Executar: node --test tests/fiscal/rtc/validar-cst-cclasstrib.test.js
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const {
  VERSAO_MODULO,
  CAMINHO_CATALOGO_PADRAO,
  ErroValidacaoRtc,
  carregarCatalogo,
  validarCstCClassTrib
} = require('../../../backend/services/fiscal/rtc/validarCstCClassTrib');

const CATALOGO_DIR = path.join(__dirname, '../../../backend/services/fiscal/rtc/catalogo');
const EXTRACAO_PATH = path.join(CATALOGO_DIR, 'extracao-cst-cclasstrib-v1.71.json');

function assertErro(fn, codigo) {
  assert.throws(fn, (erro) => {
    assert.ok(erro instanceof ErroValidacaoRtc, `esperado ErroValidacaoRtc, veio ${erro && erro.name}`);
    assert.equal(erro.codigo, codigo);
    return true;
  });
}

describe('RTC-03B — validarCstCClassTrib', () => {
  it('aceita par CST/cClassTrib válido do catálogo oficial', () => {
    const resultado = validarCstCClassTrib({ cstIbsCbs: '000', cClassTrib: '000001' });
    assert.equal(resultado.ok, true);
    assert.equal(resultado.versaoModulo, VERSAO_MODULO);
    assert.equal(resultado.cstIbsCbs, '000');
    assert.equal(resultado.cClassTrib, '000001');
    assert.equal(resultado.catalogo.informeTecnico, 'IT 2025.002');
    assert.equal(resultado.catalogo.versao, '1.71');
    assert.match(String(resultado.descricaoCst || ''), /Tributação integral/i);
  });

  it('rejeita CST inexistente', () => {
    assertErro(
      () => validarCstCClassTrib({ cstIbsCbs: '999', cClassTrib: '000001' }),
      'CST_INEXISTENTE'
    );
  });

  it('rejeita cClassTrib inexistente', () => {
    assertErro(
      () => validarCstCClassTrib({ cstIbsCbs: '000', cClassTrib: '000999' }),
      'CCLASSTRIB_INEXISTENTE'
    );
  });

  it('rejeita par incompatível quando ambos existem no catálogo', () => {
    assertErro(
      () => validarCstCClassTrib({ cstIbsCbs: '000', cClassTrib: '200001' }),
      'PAR_INCOMPATIVEL'
    );
  });

  it('rejeita catálogo ausente', () => {
    const ausente = path.join(os.tmpdir(), `rtc-03b-ausente-${process.pid}-${Date.now()}.json`);
    assert.equal(fs.existsSync(ausente), false);
    assertErro(
      () =>
        validarCstCClassTrib(
          { cstIbsCbs: '000', cClassTrib: '000001' },
          { caminhoCatalogo: ausente }
        ),
      'CATALOGO_AUSENTE'
    );
  });

  it('rejeita catálogo inválido', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rtc-03b-'));
    const invalido = path.join(dir, 'catalogo-invalido.json');
    fs.writeFileSync(invalido, '{ "cst": [], "cClassTrib": [] }', 'utf8');
    assertErro(
      () =>
        validarCstCClassTrib(
          { cstIbsCbs: '000', cClassTrib: '000001' },
          { caminhoCatalogo: invalido }
        ),
      'CATALOGO_INVALIDO'
    );

    assertErro(
      () =>
        validarCstCClassTrib(
          { cstIbsCbs: '000', cClassTrib: '000001' },
          { catalogo: { cst: [{ cstIbsCbs: '000' }], cClassTrib: [] } }
        ),
      'CATALOGO_INVALIDO'
    );
  });

  it('rejeita entrada malformada', () => {
    assertErro(() => validarCstCClassTrib(null), 'ENTRADA_INVALIDA');
    assertErro(() => validarCstCClassTrib({ cstIbsCbs: 0, cClassTrib: '000001' }), 'ENTRADA_INVALIDA');
    assertErro(() => validarCstCClassTrib({ cstIbsCbs: '00', cClassTrib: '000001' }), 'ENTRADA_INVALIDA');
    assertErro(() => validarCstCClassTrib({ cstIbsCbs: '000', cClassTrib: '00001' }), 'ENTRADA_INVALIDA');
    assertErro(() => validarCstCClassTrib({ cstIbsCbs: '000A', cClassTrib: '000001' }), 'ENTRADA_INVALIDA');
  });

  it('não classifica produto automaticamente e ignora campos fora do escopo', () => {
    const fonte = fs.readFileSync(
      path.join(__dirname, '../../../backend/services/fiscal/rtc/validarCstCClassTrib.js'),
      'utf8'
    );
    assert.doesNotMatch(fonte, /classificarProduto|atribuirCClassTrib|inferirCst|gravarProduto/i);
    assert.doesNotMatch(fonte, /require\(['"][^'"]*produtos/i);
    assert.doesNotMatch(fonte, /entrada\.(cstIs|cClassTribIs|cCredPres)\b/);

    assert.throws(
      () => validarCstCClassTrib({ produtoId: 1, ncm: '12345678' }),
      (erro) => erro instanceof ErroValidacaoRtc && erro.codigo === 'ENTRADA_INVALIDA'
    );

    const comCamposForaEscopo = validarCstCClassTrib({
      cstIbsCbs: '000',
      cClassTrib: '000001',
      cstIs: '000',
      cClassTribIs: '000001',
      cCredPres: '1'
    });
    assert.equal(comCamposForaEscopo.ok, true);
    assert.equal(comCamposForaEscopo.cstIbsCbs, '000');
    assert.equal(comCamposForaEscopo.cClassTrib, '000001');
    assert.equal(Object.prototype.hasOwnProperty.call(comCamposForaEscopo, 'cstIs'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(comCamposForaEscopo, 'cCredPres'), false);
  });

  it('carrega o catálogo RTC-03A de forma determinística, sem inventar pares', () => {
    assert.equal(path.normalize(CAMINHO_CATALOGO_PADRAO), path.normalize(EXTRACAO_PATH));
    assert.ok(fs.existsSync(CAMINHO_CATALOGO_PADRAO));

    const a = carregarCatalogo();
    const b = carregarCatalogo({ caminhoCatalogo: EXTRACAO_PATH });
    assert.equal(a.versao, '1.71');
    assert.equal(b.versao, '1.71');
    assert.equal(a.cstPorCodigo.size, 18);
    assert.equal(a.cClassPorCodigo.size, 173);
    assert.equal(a.pares.size, 173);
    assert.ok(a.pares.has('000|000001'));
    assert.equal(a.pares.has('000|200001'), false);

    const extracao = JSON.parse(fs.readFileSync(EXTRACAO_PATH, 'utf8'));
    for (const item of extracao.cClassTrib) {
      assert.ok(a.pares.has(`${item.cstIbsCbs}|${item.cClassTrib}`));
    }
  });

  it('não altera RTC-02, database.js nem migrations oficiais', () => {
    const raiz = path.join(__dirname, '../../..');
    const pers = fs.readFileSync(path.join(raiz, 'backend/services/fiscal/rtc/persistirTributosRtc.js'), 'utf8');
    const databaseJs = fs.readFileSync(path.join(raiz, 'backend/database.js'), 'utf8');

    assert.doesNotMatch(pers, /validarCstCClassTrib/);
    assert.doesNotMatch(databaseJs, /validarCstCClassTrib|extracao-cst-cclasstrib/);

    const migrationsDir = path.join(raiz, 'backend/migrations');
    if (fs.existsSync(migrationsDir)) {
      for (const nome of fs.readdirSync(migrationsDir)) {
        const conteudo = fs.readFileSync(path.join(migrationsDir, nome), 'utf8');
        assert.doesNotMatch(conteudo, /validarCstCClassTrib|extracao-cst-cclasstrib/);
      }
    }
  });
});
