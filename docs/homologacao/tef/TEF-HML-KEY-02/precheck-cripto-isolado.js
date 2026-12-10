'use strict';

/**
 * TEF-HML-KEY-02/03 — Harness de precheck criptográfico ISOLADO.
 *
 * Execução autorizada apenas com:
 *   TEF_HML_KEY_02_EXECUTE=1  ou  TEF_HML_KEY_03_EXECUTE=1
 *
 * Escopo permitido:
 *   Electron mínimo + userData cds-sistemas-erp + safeStorage
 *   + lerChaveTefPersistida + obterChavePublica + fingerprint
 *   + assinar/validar evidência sintética em memória
 *
 * Escopo PROIBIDO:
 *   TefManager, DestaxaNativeHost*, backend/server, DLL, V$Pague,
 *   gates/permits/leases/sessões, TX, banco write, regravação de store.
 */

const EXPECT_FP = 'abfd6c4be7598aa8';
const EXPECT_STORE_SHA_PREFIX = 'f7565c7f';
const EXPECT_STORE_SHA256 =
  'f7565c7feae1254238c8b78fcc2c45656e1b5d122dd1df1badf16b3a1f8b6060';

const executeFlag = String(
  process.env.TEF_HML_KEY_03_EXECUTE || process.env.TEF_HML_KEY_02_EXECUTE || ''
).trim();
if (executeFlag !== '1') {
  process.stderr.write(
    '[TEF-HML-KEY-03] Harness bloqueado (sem TEF_HML_KEY_03_EXECUTE=1 / KEY_02). '
      + 'Não executar sem autorização de sprint.\n'
  );
  process.exit(2);
}

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { app, safeStorage } = require('electron');

const ROOT = path.resolve(__dirname, '../../../..');
const DB_DIR = path.join(
  process.env.ProgramData || 'C:\\ProgramData',
  'MercantilFiscal',
  'dados'
);
const STORE_PATH = path.join(DB_DIR, '.tef-signing-key.v1');
const USER_DATA = path.join(
  process.env.APPDATA || '',
  'cds-sistemas-erp'
);

function fingerprint(segredo) {
  return crypto.createHash('sha256')
    .update(Buffer.from(segredo, 'hex'))
    .digest('hex')
    .slice(0, 16);
}

function abortar(out, code, message) {
  out.ok = false;
  out.code = code;
  out.message = message;
  delete process.env.TEF_ENCRYPTION_KEY;
  process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
  app.exit(1);
}

app.setPath('userData', USER_DATA);
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-gpu');

app.whenReady().then(() => {
  const out = {
    sprint: 'TEF-HML-KEY-03',
    ok: false,
    expectFingerprint: EXPECT_FP,
    expectStoreSha256: EXPECT_STORE_SHA256,
    userDataPath: app.getPath('userData'),
    storePath: STORE_PATH,
    safeStorageAvailable: false,
    operationalComponents: {
      npmStart: false,
      electronErpPdv: false,
      backendServer: false,
      tefManager: false,
      nativeHost: false,
      vsPagueClient: false,
      dllDestaxa: false,
      gatesPermitsLeasesSessions: false,
      transacoesEstornos: false
    },
    secretExported: false
  };

  try {
    out.safeStorageAvailable = safeStorage.isEncryptionAvailable() === true;
    if (!out.safeStorageAvailable) {
      return abortar(out, 'SAFE_STORAGE', 'safeStorage indisponível');
    }

    const storeSha = crypto.createHash('sha256')
      .update(fs.readFileSync(STORE_PATH))
      .digest('hex')
      .toLowerCase();
    out.storeSha256 = storeSha;
    out.storeShaPrefixOk = storeSha.startsWith(EXPECT_STORE_SHA_PREFIX);
    out.storeShaExactOk = storeSha === EXPECT_STORE_SHA256;
    if (!out.storeShaPrefixOk || !out.storeShaExactOk) {
      return abortar(
        out,
        'STORE_SHA_DIVERGENTE',
        `SHA do store diverge do documentado (prefixo ${EXPECT_STORE_SHA_PREFIX})`
      );
    }

    const { lerChaveTefPersistida } = require(path.join(
      ROOT, 'backend', 'services', 'tef', 'tefSigningKeyProvisioner'
    ));
    const segredo = lerChaveTefPersistida({ safeStorage, dbDir: DB_DIR });
    process.env.TEF_ENCRYPTION_KEY = segredo;

    const {
      criarClaimsEvidencia,
      assinarEvidencia,
      validarEvidencia,
      obterChavePublica,
      EVENTO_LIBERACAO
    } = require(path.join(
      ROOT, 'backend', 'services', 'tef', 'tefReconciliationEvidence'
    ));

    const fp = fingerprint(segredo);
    const pub = obterChavePublica();
    out.fingerprintSha16 = fp;
    out.fingerprintMatch = fp === EXPECT_FP;
    out.publicKeyPrefix = String(pub || '').slice(0, 32);
    out.publicKeyLen = String(pub || '').length;

    if (!out.fingerprintMatch) {
      return abortar(
        out,
        'FINGERPRINT_DIVERGENTE',
        `Fingerprint ${fp} ≠ esperado ${EXPECT_FP}`
      );
    }
    if (!pub) {
      return abortar(out, 'CHAVE_PUBLICA_AUSENTE', 'obterChavePublica() vazio');
    }

    const claims = criarClaimsEvidencia({
      eventType: EVENTO_LIBERACAO,
      identidade: {
        transactionId: 'key03-synthetic-no-persist',
        operation_id: 'KEY03_PRECHECK',
        idempotency_key: 'key03-precheck-idem',
        fingerprint: 'key03-synthetic-fp'
      },
      financialState: 'INEXISTENT',
      resultStatus: 'nao_realizada',
      usuario: 'tef-hml-key-03-precheck'
    });
    const assinada = assinarEvidencia(claims);
    const validada = validarEvidencia(assinada, EVENTO_LIBERACAO, pub);
    const validacaoOk = validada != null;
    out.synthetic = {
      signed: Boolean(assinada && assinada.signature),
      validated: validacaoOk,
      persisted: false,
      eventType: claims.eventType,
      financialState: claims.financialState,
      resultStatus: claims.resultStatus
    };
    if (!out.synthetic.signed || !validacaoOk) {
      return abortar(
        out,
        'ASSINATURA_VALIDACAO_FALHOU',
        'Falha ao assinar/validar payload sintético em memória'
      );
    }

    out.ok = true;
    out.code = 'PRECHECK_CRIPTO_OK';
    out.encerradoImediatamente = true;
    delete process.env.TEF_ENCRYPTION_KEY;
  } catch (error) {
    delete process.env.TEF_ENCRYPTION_KEY;
    out.ok = false;
    out.code = error.code || 'PRECHECK_ERRO';
    out.message = error.message;
  }

  process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
  app.exit(out.ok ? 0 : 1);
}).catch((error) => {
  delete process.env.TEF_ENCRYPTION_KEY;
  process.stderr.write(`${error && error.stack ? error.stack : error}\n`);
  app.exit(1);
});
