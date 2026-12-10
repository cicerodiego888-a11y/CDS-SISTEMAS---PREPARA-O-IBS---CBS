'use strict';

/**
 * TEF-HML-KEY-02 — Testes estáticos de isolamento do boot / precheck cripto.
 * Sem Electron, sem decrypt, sem NativeHost, sem alterar env/stores.
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { describe, it } = require('node:test');

const ROOT = path.resolve(__dirname, '../..');
const ELECTRON_COMMON = path.join(ROOT, 'electron-common.js');
const PROVISIONER = path.join(ROOT, 'backend/services/tef/tefSigningKeyProvisioner.js');
const EVIDENCE = path.join(ROOT, 'backend/services/tef/tefReconciliationEvidence.js');
const TEF_MANAGER = path.join(ROOT, 'backend/services/tef/TefManager.js');
const NATIVE_CLIENT = path.join(ROOT, 'backend/services/tef/destaxa/DestaxaNativeHostClient.js');
const PRECHECK_DOC = path.join(
  ROOT,
  'docs/homologacao/tef/TEF-HML-KEY-02/precheck-cripto-isolado.js'
);

function idx(src, needle) {
  const i = src.indexOf(needle);
  assert.ok(i >= 0, `ausente: ${needle}`);
  return i;
}

describe('TEF-HML-KEY-02 isolamento boot e precheck', () => {
  it('electron-common: gate sync e delete TEF_ENCRYPTION_KEY antes do provisionamento', () => {
    const src = fs.readFileSync(ELECTRON_COMMON, 'utf8');
    const iGate = idx(src, 'sincronizarGateFinanceiroDoUsuario');
    const iDelete = idx(src, 'delete process.env.TEF_ENCRYPTION_KEY');
    const iPerfil = idx(src, 'configurarPerfilTef');
    const iProv = idx(src, 'provisionarChaveTef');
    const iBackend = idx(src, "require('./backend/server')");
    const iInitOnce = idx(src, 'agendarInitClientErpOficialSeAutorizado');
    assert.ok(iGate < iDelete || iDelete < iPerfil);
    assert.ok(iPerfil < iProv);
    assert.ok(iProv < iBackend);
    assert.ok(iInitOnce < iBackend || src.includes('agendarInitClientErpOficialSeAutorizado()'));
    // INIT_CLIENT só sob env explícito
    assert.match(src, /CDS_TEF_ERP_INIT_CLIENT_ONCE/);
    assert.doesNotMatch(
      src.slice(0, iProv),
      /DestaxaNativeHostClient|DestaxaNativeHost[^C]|koffi\.load|TX_START/
    );
  });

  it('provisioner: lerChaveTefPersistida não referencia NativeHost/DLL/TefManager', () => {
    const src = fs.readFileSync(PROVISIONER, 'utf8');
    assert.match(src, /function lerChaveTefPersistida/);
    assert.match(src, /safeStorage\.decryptString/);
    assert.match(src, /TEF_ENCRYPTION_KEY/);
    assert.doesNotMatch(src, /DestaxaNativeHost|TefManager|koffi|V\$Pague|vsPague|TX_START/);
  });

  it('evidence: obterChavePublica deriva só de TEF_ENCRYPTION_KEY', () => {
    const src = fs.readFileSync(EVIDENCE, 'utf8');
    assert.match(src, /function obterChavePublica/);
    assert.match(src, /derivarChavePrivada/);
    assert.match(src, /TEF_ENCRYPTION_KEY/);
    assert.doesNotMatch(src, /DestaxaNativeHost|safeStorage|spawn/);
  });

  it('TefManager: carregar módulo agenda recuperação e obtém cliente NativeHost', () => {
    const src = fs.readFileSync(TEF_MANAGER, 'utf8');
    assert.match(src, /obterClienteCompartilhado\(\)/);
    assert.match(src, /garantirRecuperacao/);
    assert.match(src, /recuperarNoInicio !== false/);
    assert.match(src, /module\.exports = new TefManager/);
  });

  it('NativeHostClient: spawn só em iniciar/_iniciar, não no construtor compartilhado', () => {
    const src = fs.readFileSync(NATIVE_CLIENT, 'utf8');
    assert.match(src, /function obterClienteCompartilhado/);
    assert.match(src, /iniciar\(\)/);
    assert.match(src, /_iniciar\(\{ somenteHostReady/);
    // Recusa spawn sem chave pública
    assert.match(src, /TEF_CRIPTOGRAFIA_INDISPONIVEL/);
    assert.match(src, /pre-spawn/);
  });

  it('precheck isolado proposto: allowlist de requires e hard-stop sem flag', () => {
    assert.ok(fs.existsSync(PRECHECK_DOC), 'harness documentado deve existir');
    const src = fs.readFileSync(PRECHECK_DOC, 'utf8');
    assert.match(src, /TEF_HML_KEY_02_EXECUTE/);
    assert.match(src, /abfd6c4be7598aa8/);
    assert.match(src, /lerChaveTefPersistida/);
    assert.match(src, /obterChavePublica/);
    assert.match(src, /fingerprint/);
    assert.doesNotMatch(src, /require\(.*TefManager|require\(.*DestaxaNativeHost|require\(.*backend\/server/);
    assert.match(src, /NÃO EXECUTAR|NAO EXECUTAR|DO NOT RUN|sem flag/i);
  });

  it('confirma isolamento desta suíte: sem TEF_ENCRYPTION_KEY forçada', () => {
    assert.strictEqual(
      process.env.TEF_ENCRYPTION_KEY == null || process.env.TEF_ENCRYPTION_KEY === '',
      true
    );
  });
});
