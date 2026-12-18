'use strict';

/**
 * TEF-IMPRESSÃO-01 — fila serializada lojista → portador → DANFE (mocks, sem impressora real).
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const { criarFilaImpressaoCupom } = require('../../backend/services/impressao/filaImpressaoCupom');
const { montarHtmlViaTef } = require('../../backend/services/impressao/htmlViaTef');

const ROOT = path.resolve(__dirname, '../..');
const PDV = fs.readFileSync(path.join(ROOT, 'frontend/pdv/js/pdv.js'), 'utf8');
const FISCAL = fs.readFileSync(path.join(ROOT, 'frontend/shared/js/fiscalImpressao.js'), 'utf8');
const CONT = fs.readFileSync(path.join(ROOT, 'frontend/shared/js/impressaoContinuaTefDanfe.js'), 'utf8');
const IMP = fs.readFileSync(path.join(ROOT, 'backend/rotas/impressao.js'), 'utf8');
const CFG = fs.readFileSync(path.join(ROOT, 'frontend/erp/js/configuracao_tef.js'), 'utf8');
const INDEX = fs.readFileSync(path.join(ROOT, 'frontend/pdv/index.html'), 'utf8');

const VIA_LOJA = 'DESTAXA\nVIA ESTABELECIMENTO\nNSU: 1001\nVALOR: 25.00';
const VIA_CLI = 'DESTAXA\nVIA PORTADOR\nNSU: 1001\nVALOR: 25.00';
const DANFE = '<html><body>DANFE NFC-e FIXTURE</body></html>';

let ok = 0;
let falhas = 0;

function test(nome, fn) {
  return Promise.resolve()
    .then(() => fn())
    .then(() => {
      ok += 1;
      console.log(`  OK  ${nome}`);
    })
    .catch((err) => {
      falhas += 1;
      console.error(`  FAIL  ${nome}`);
      console.error(`        ${err && err.stack ? err.stack : err}`);
    });
}

async function main() {
  console.log('\n=== TEF-IMPRESSÃO-01 — impressão contínua ===\n');

  await test('HTML da via preserva texto original', () => {
    const html = montarHtmlViaTef({ titulo: 'VIA ESTABELECIMENTO', texto: VIA_LOJA });
    assert.match(html, /VIA ESTABELECIMENTO/);
    assert.match(html, /NSU: 1001/);
    assert.match(html, /CDS SISTEMAS/);
    assert.ok(html.includes('VIA ESTABELECIMENTO\nNSU: 1001'.split('\n')[0]) || html.includes('NSU: 1001'));
  });

  await test('fila: ordem loja → cliente → danfe', async () => {
    const fila = criarFilaImpressaoCupom();
    const ordem = [];
    const r = await fila.enfileirarSequencia({
      jobId: 'job-ordem',
      deviceName: 'MOCK-PRINTER',
      etapas: [
        { id: 'loja', html: montarHtmlViaTef({ titulo: 'VIA ESTABELECIMENTO', texto: VIA_LOJA }) },
        { id: 'cliente', html: montarHtmlViaTef({ titulo: 'VIA PORTADOR', texto: VIA_CLI }) },
        { id: 'danfe', html: DANFE }
      ],
      imprimirHtml: async (html) => {
        if (html.includes('VIA ESTABELECIMENTO')) ordem.push('loja');
        else if (html.includes('VIA PORTADOR')) ordem.push('cliente');
        else if (html.includes('DANFE')) ordem.push('danfe');
        else ordem.push('outro');
        return { sucesso: true };
      }
    });
    assert.strictEqual(r.ok, true);
    assert.deepStrictEqual(ordem, ['loja', 'cliente', 'danfe']);
  });

  await test('fila: falha não reinicia nem duplica concluídas', async () => {
    const fila = criarFilaImpressaoCupom();
    let tentativas = 0;
    const r1 = await fila.enfileirarSequencia({
      jobId: 'job-falha',
      deviceName: 'MOCK-PRINTER',
      etapas: [
        { id: 'loja', html: 'LOJA' },
        { id: 'cliente', html: 'CLI' },
        { id: 'danfe', html: 'DANFE' }
      ],
      imprimirHtml: async (html) => {
        tentativas += 1;
        if (html === 'LOJA') return { sucesso: true };
        return { sucesso: false, motivo: 'papel' };
      }
    });
    assert.strictEqual(r1.ok, false);
    assert.deepStrictEqual(r1.concluidas, ['loja']);
    assert.ok(r1.etapas.some((e) => e.id === 'cliente' && e.status === 'falha'));
    assert.ok(r1.etapas.some((e) => e.id === 'danfe' && e.status === 'adiada'));

    const impressas = [];
    const r2 = await fila.enfileirarSequencia({
      jobId: 'job-falha-retry',
      deviceName: 'MOCK-PRINTER',
      concluidas: r1.concluidas,
      etapas: [
        { id: 'loja', html: 'LOJA' },
        { id: 'cliente', html: 'CLI' },
        { id: 'danfe', html: 'DANFE' }
      ],
      imprimirHtml: async (html) => {
        impressas.push(html);
        return { sucesso: true };
      }
    });
    assert.strictEqual(r2.ok, true);
    assert.deepStrictEqual(impressas, ['CLI', 'DANFE']);
    assert.ok(!impressas.includes('LOJA'));
  });

  await test('fila: duas vendas na mesma impressora não intercalam', async () => {
    const fila = criarFilaImpressaoCupom();
    const log = [];
    const mk = (jobId, tag) => fila.enfileirarSequencia({
      jobId,
      deviceName: 'SHARED',
      etapas: [
        { id: 'loja', html: `${tag}-L` },
        { id: 'cliente', html: `${tag}-C` }
      ],
      imprimirHtml: async (html) => {
        log.push(html);
        await new Promise((r) => setTimeout(r, 5));
        return { sucesso: true };
      }
    });
    await Promise.all([mk('v1', 'A'), mk('v2', 'B')]);
    const idx = (s) => log.indexOf(s);
    assert.ok(idx('A-L') < idx('A-C'));
    assert.ok(idx('B-L') < idx('B-C'));
    // Sem intercalação A-L, B-L, A-C...
    const blocoA = log.slice(idx('A-L'), idx('A-C') + 1);
    assert.deepStrictEqual(blocoA, ['A-L', 'A-C']);
  });

  await test('PDV arma sequência contínua (não ESC/POS direto)', () => {
    assert.match(PDV, /ImpressaoContinuaTefDanfe/);
    assert.match(PDV, /armarAposTef/);
    assert.doesNotMatch(
      PDV.slice(PDV.indexOf('PIX TEF aprovado'), PDV.indexOf('PIX TEF aprovado') + 1200),
      /escpos/
    );
  });

  await test('DANFE automático entra na sequência quando sessão pendente', () => {
    assert.match(FISCAL, /temSessaoPendenteDanfe/);
    assert.match(FISCAL, /aposNfceAutorizada/);
  });

  await test('NFC-e rejeitada dispara só vias', () => {
    assert.match(PDV, /aposSemDanfeAutorizado/);
  });

  await test('script contínuo carregado no PDV', () => {
    assert.match(INDEX, /impressaoContinuaTefDanfe\.js/);
    assert.match(CONT, /VIA ESTABELECIMENTO/);
    assert.match(CONT, /VIA PORTADOR/);
  });

  await test('rota /impressao/tef usa cupom Electron (não escpos-usb)', () => {
    assert.match(IMP, /imprimirHtmlCupomElectron/);
    assert.match(IMP, /impressora_cupom/);
    assert.doesNotMatch(IMP, /escpos-usb/);
    assert.doesNotMatch(IMP, /require\('escpos'\)/);
  });

  await test('REPRINT físico preserva /impressao/tef', () => {
    assert.match(CFG, /impressao\/tef/);
    assert.match(CFG, /imprimirDANFESilencioso/);
  });

  await test('sem DANFE na sequência quando html ausente (NFC-e rejeitada simulada)', async () => {
    const fila = criarFilaImpressaoCupom();
    const ordem = [];
    const r = await fila.enfileirarSequencia({
      jobId: 'sem-danfe',
      deviceName: 'MOCK',
      etapas: [
        { id: 'loja', html: 'L' },
        { id: 'cliente', html: 'C' }
      ],
      imprimirHtml: async (html) => {
        ordem.push(html);
        return { sucesso: true };
      }
    });
    assert.strictEqual(r.ok, true);
    assert.deepStrictEqual(ordem, ['L', 'C']);
  });

  // Evidência visual (HTML concatenado da sequência — fixture)
  const dir = path.join(ROOT, 'docs/homologacao/tef/IMPRESSAO-CONTINUA-01/evidencias');
  fs.mkdirSync(dir, { recursive: true });
  const seqHtml = [
    montarHtmlViaTef({ titulo: 'VIA ESTABELECIMENTO', texto: VIA_LOJA }),
    montarHtmlViaTef({ titulo: 'VIA PORTADOR', texto: VIA_CLI }),
    `<!DOCTYPE html><html><body style="font-family:sans-serif;width:72mm;margin:0;padding:4px">
      <div style="text-align:center;font-weight:800">DANFE NFC-e (fixture)</div>
      <div style="text-align:center">NFC-e nº 12001 | Série 1</div>
      <div style="text-align:center;margin-top:8px">CDS SISTEMAS</div>
    </body></html>`
  ].join('\n<!-- CORTE -->\n');
  fs.writeFileSync(path.join(dir, 'sequencia-loja-cliente-danfe.html'), seqHtml, 'utf8');
  fs.writeFileSync(
    path.join(dir, 'ordem.txt'),
    '1. VIA ESTABELECIMENTO\n2. VIA PORTADOR\n3. DANFE NFC-e\nImpressora: impressora_cupom (PDV/Electron)\n',
    'utf8'
  );

  console.log(`\nResultado: ${ok} ok, ${falhas} falha(s)\n`);
  if (falhas > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
