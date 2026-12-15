'use strict';
/**
 * Auditoria estática: corridas de overlay pós-venda no PDV.
 * Exit 1 se achar padrão perigoso residual.
 */
const fs = require('fs');
const path = require('path');

const root = __dirname;
const alvos = [
  'frontend/pdv/js/pdv.js',
  'frontend/pdv/js/pdvTefProcessamentoModal.js',
  'frontend/shared/js/core.js'
].map((p) => path.join(root, p));

const falhas = [];

function ler(p) {
  return fs.readFileSync(p, 'utf8');
}

for (const arquivo of alvos) {
  const nome = path.relative(root, arquivo);
  const src = ler(arquivo);

  // Delay + limparModaisTravados(true) mata modal aberto depois (NFC-e erro, Recebimento).
  const reDelayForcar = /setTimeout\s*\(\s*(?:\(\)\s*=>\s*)?limparModaisTravados\s*\(\s*true\s*\)/g;
  let m;
  while ((m = reDelayForcar.exec(src))) {
    const linha = src.slice(0, m.index).split(/\n/).length;
    falhas.push(`${nome}:${linha} setTimeout(() => limparModaisTravados(true)) — mata modal futuro`);
  }

  // processarFiscal imediatamente antes de finalizarPosVenda no mesmo bloco (ordem errada).
  const reOrdem = /processarFiscalPosPagamentoPosVenda\s*\([^;]+;\s*\n\s*finalizarPosVenda\s*\(/g;
  while ((m = reOrdem.exec(src))) {
    const linha = src.slice(0, m.index).split(/\n/).length;
    falhas.push(`${nome}:${linha} processarFiscal antes de finalizarPosVenda (corrida NFC-e)`);
  }
}

const pdv = ler(path.join(root, 'frontend/pdv/js/pdv.js'));
const checks = [
  {
    ok: /function pdvForcarUiClicavelSeOrfao/.test(pdv),
    msg: 'pdvForcarUiClicavelSeOrfao ausente'
  },
  {
    ok: /function pdvInstalarGuardaUiClicavel/.test(pdv),
    msg: 'pdvInstalarGuardaUiClicavel ausente'
  },
  {
    ok: /pdvInstalarGuardaUiClicavel\s*\(/.test(pdv),
    msg: 'guarda UI não instalada no boot PDV'
  },
  {
    ok: /finalizarPosVenda\(\);\s*\n\s*if \(dados && dados\.emitir_fiscal\)/.test(pdv)
      || /finalizarPosVenda\(\);\s*\n[\s\S]{0,80}processarFiscalPosPagamentoPosVenda/.test(pdv),
    msg: 'continuarApos TEF: ordem finalizar→fiscal não encontrada'
  },
  {
    ok: /finalizarPosVenda\(\);\s*\n\s*if \(emitirFiscalMulti/.test(pdv)
      || /finalizarPosVenda\(\);[\s\S]{0,120}emitirFiscalMulti/.test(pdv),
    msg: 'multi-TEF: ordem finalizar→fiscal não encontrada'
  },
  {
    ok: /encerrarPosVendaUmaVez\(\);\s*\n\s*if \(vendaQuitadaCompletamente && dados\.emitir_fiscal\)/.test(pdv),
    msg: 'enviarVenda: ordem encerrar→fiscal não encontrada'
  }
];

for (const c of checks) {
  if (!c.ok) falhas.push(`pdv.js: ${c.msg}`);
}

const html = ler(path.join(root, 'frontend/pdv/index.html'));
if (!/pdv\.js\?v=posvenda-overlay-hard-0[45]/.test(html) && !/pdv\.js\?v=/.test(html)) {
  falhas.push('index.html: pdv.js sem cache-bust');
}

console.log(JSON.stringify({
  ok: falhas.length === 0,
  falhas,
  checks: checks.map((c) => ({ ok: c.ok, msg: c.msg }))
}, null, 2));

process.exit(falhas.length ? 1 : 0);