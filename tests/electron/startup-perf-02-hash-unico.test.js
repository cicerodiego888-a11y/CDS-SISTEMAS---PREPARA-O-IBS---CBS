/**
 * CDS-STARTUP-PERF-02 — uma única varredura SHA-256 no boot Electron.
 * Estático: não sobe Electron, não acessa banco, não limpa cache.
 *
 * Executar: node --test tests/electron/startup-perf-02-hash-unico.test.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const ROOT = path.join(__dirname, '../..');
const COMMON = path.join(ROOT, 'electron-common.js');
const DIAG = path.join(ROOT, 'electron-diagnostico.js');

describe('CDS-STARTUP-PERF-02 — hash único no startup', () => {
  it('electron-common reutiliza integridade.diagnostico sem segunda coleta', () => {
    const fonte = fs.readFileSync(COMMON, 'utf8');

    assert.match(fonte, /garantirIntegridadeOuAbortar\(\s*\{\s*modulo:\s*appModuloAtual\s*\}\s*\)/);
    assert.match(fonte, /diagnostico-resumo['"]\s*,\s*integridade\.diagnostico/);
    assert.doesNotMatch(fonte, /diagnostico-resumo['"]\s*,\s*coletarDiagnostico\s*\(/);
    assert.doesNotMatch(fonte, /require\(['"]\.\/electron-diagnostico['"]\)[\s\S]*coletarDiagnostico/);

    const trechoGate = fonte.slice(
      fonte.indexOf('garantirIntegridadeOuAbortar'),
      fonte.indexOf('carregarConfiguracaoServidor')
    );
    const coletasNoTrecho = (trechoGate.match(/coletarDiagnostico\s*\(/g) || []).length;
    assert.equal(coletasNoTrecho, 0, 'trecho do gate não deve chamar coletarDiagnostico');
  });

  it('gate de integridade em produção/ASAR permanece no diagnóstico', () => {
    const diag = fs.readFileSync(DIAG, 'utf8');
    assert.match(diag, /function garantirIntegridadeOuAbortar/);
    assert.match(diag, /coletarDiagnostico\(extra\)/);
    assert.match(diag, /rodandoDeAsar\(\)/);
    assert.match(diag, /dialog\.showErrorBox\(['"]Pacote Electron inconsistente['"]/);
    assert.match(diag, /return \{\s*ok:\s*true,\s*diagnostico:\s*diag/);
  });

  it('não remove arquivos do manifesto nem altera política ASAR no common', () => {
    const fonte = fs.readFileSync(COMMON, 'utf8');
    assert.match(fonte, /garantirIntegridadeOuAbortar/);
    assert.doesNotMatch(fonte, /skipFullScan|dispensarFullScan|pularIntegridade/i);
    assert.match(fonte, /auditoria\.meta\.rodandoDeAsar/);
  });
});
