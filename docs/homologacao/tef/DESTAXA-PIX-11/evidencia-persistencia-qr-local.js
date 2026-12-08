'use strict';

/**
 * DESTAXA-PIX-11 — evidência de persistência pixQrLocalExibicao (JSON avançadas).
 * Não inicia PIX, não chama DLL, não altera banco oficial.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const outDir = __dirname;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pix11-evid-'));
process.env.DB_DIR = path.join(tmp, 'dados');
fs.mkdirSync(path.join(process.env.DB_DIR, 'config'), { recursive: true });

const {
  CHAVE,
  PADRAO,
  normalizarLocalExibicaoQrPix,
  lerPreferencia,
  gravarPreferencia
} = require('../../../../backend/services/tef/pixQrLocalExibicaoPreferencia');
const configService = require('../../../../backend/services/configuracaoService');

const passos = [];

function registrar(nome, ok, detalhe) {
  passos.push({ nome, ok: !!ok, detalhe });
  console.log(`${ok ? 'OK' : 'FAIL'} — ${nome}`, detalhe || '');
}

registrar('padrao', PADRAO === 'PINPAD', { PADRAO });
registrar('ausente→PINPAD', normalizarLocalExibicaoQrPix(undefined) === 'PINPAD');
registrar('invalido→PINPAD', normalizarLocalExibicaoQrPix('XYZ') === 'PINPAD');

const t1 = gravarPreferencia('TELA_DO_COMPUTADOR');
registrar('gravar TELA', t1 === 'TELA_DO_COMPUTADOR', { t1 });
registrar('relê TELA', lerPreferencia() === 'TELA_DO_COMPUTADOR');

const jsonPath = configService.getConfigPath();
const json1 = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
registrar('JSON contém chave', json1[CHAVE] === 'TELA_DO_COMPUTADOR', { jsonPath, valor: json1[CHAVE] });

const t2 = gravarPreferencia('PINPAD');
registrar('troca→PINPAD', t2 === 'PINPAD' && lerPreferencia() === 'PINPAD');

const t3 = gravarPreferencia('lixo');
registrar('inválido grava PINPAD', t3 === 'PINPAD' && JSON.parse(fs.readFileSync(jsonPath, 'utf8'))[CHAVE] === 'PINPAD');

const evidencia = {
  geradoEm: new Date().toISOString(),
  sprint: 'DESTAXA-PIX-11',
  chave: CHAVE,
  padrao: PADRAO,
  caminhoJsonSandbox: jsonPath,
  passos,
  ok: passos.every((p) => p.ok),
  limitacaoDestaxa:
    'CDS controla apenas abertura do QR na tela do computador. Exclusividade no PinPad depende de mecanismo oficial do Client Destaxa (não implementado / não inventado).'
};

const dest = path.join(outDir, 'EVIDENCIA-QR-LOCAL-EXIBICAO.json');
fs.writeFileSync(dest, `${JSON.stringify(evidencia, null, 2)}\n`, 'utf8');
console.log('\nEvidência gravada em', dest);

try {
  fs.rmSync(tmp, { recursive: true, force: true });
} catch (_) { /* ignore */ }

process.exit(evidencia.ok ? 0 : 1);
