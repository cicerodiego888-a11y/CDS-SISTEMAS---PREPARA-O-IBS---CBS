'use strict';

/**
 * DESTAXA-17H-01 — regressões fail-closed independentes da chave histórica:
 * 1) soft-fail FIRST_INSTALL não mascara store órfão;
 * 2) Native Host não faz spawn sem chave pública.
 */

const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  avaliarSoftFailFirstInstallSemTef
} = require('../../backend/services/tef/tefSigningKeyProvisioner');
const {
  DestaxaNativeHostClient,
  ESTADOS_CLIENTE
} = require('../../backend/services/tef/destaxa/DestaxaNativeHostClient');

test('17H-01: FIRST_INSTALL soft-continua quando store ausente', () => {
  const r = avaliarSoftFailFirstInstallSemTef({
    firstInstall: true,
    codigo: 'TEF_CHAVE_AUSENTE_SEM_FALLBACK',
    storeExiste: false
  });
  assert.equal(r.soft, true);
  assert.equal(r.motivo, 'first-install-sem-chave');
});

test('17H-01: store presente + DESCRIPTOGRAFIA_FALHOU → hard-fail (não soft)', () => {
  const r = avaliarSoftFailFirstInstallSemTef({
    firstInstall: true,
    codigo: 'TEF_CHAVE_DESCRIPTOGRAFIA_FALHOU',
    storeExiste: true
  });
  assert.equal(r.soft, false);
  assert.equal(r.motivo, 'store-presente-irrecuperavel');
});

test('17H-01: store presente + VERIFICACAO_FALHOU → hard-fail', () => {
  const r = avaliarSoftFailFirstInstallSemTef({
    firstInstall: true,
    codigo: 'TEF_CHAVE_VERIFICACAO_FALHOU',
    storeExiste: true
  });
  assert.equal(r.soft, false);
  assert.equal(r.motivo, 'store-presente-irrecuperavel');
});

test('17H-01: DESCRIPTOGRAFIA sem store ainda pode soft em FIRST_INSTALL', () => {
  const r = avaliarSoftFailFirstInstallSemTef({
    firstInstall: true,
    codigo: 'TEF_CHAVE_DESCRIPTOGRAFIA_FALHOU',
    storeExiste: false
  });
  assert.equal(r.soft, true);
});

test('17H-01: fora de FIRST_INSTALL nunca soft', () => {
  const r = avaliarSoftFailFirstInstallSemTef({
    firstInstall: false,
    codigo: 'TEF_CHAVE_AUSENTE_SEM_FALLBACK',
    storeExiste: false
  });
  assert.equal(r.soft, false);
});

test('17H-01: Native Host recusa spawn sem reconciliationPublicKey', async () => {
  let spawnChamado = false;
  const client = new DestaxaNativeHostClient({
    reconciliationPublicKey: null,
    spawner: () => {
      spawnChamado = true;
      throw new Error('spawn não deveria ocorrer');
    },
    timeoutInicioMs: 200
  });
  const ok = await client.iniciar();
  assert.equal(ok, false);
  assert.equal(spawnChamado, false);
  const estado = client.getEstado();
  assert.equal(estado.estado, ESTADOS_CLIENTE.CRASHED);
  assert.equal(estado.securityBootstrapState, 'SECURITY_BOOTSTRAP_FAILED');
  assert.match(String(client._ultimaSaida?.motivo || ''), /TEF_CRIPTOGRAFIA_INDISPONIVEL/);
});
