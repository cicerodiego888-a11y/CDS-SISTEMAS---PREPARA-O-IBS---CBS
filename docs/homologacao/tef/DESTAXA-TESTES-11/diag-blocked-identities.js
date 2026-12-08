'use strict';

const fs = require('fs');
const path = require('path');
const { app, safeStorage } = require('electron');

const ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const OUT = __dirname;
const DB_DIR = path.join(process.env.ProgramData || 'C:\\ProgramData', 'MercantilFiscal', 'dados');
process.env.DB_DIR = DB_DIR;
process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';
delete process.env.TEF_ENCRYPTION_KEY;

const {
  selecionarPerfilTefExistente
} = require(path.join(ROOT, 'backend', 'services', 'tef', 'tefCryptoProfileProvisioner'));
selecionarPerfilTefExistente({ app, modulo: 'erp' });

app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-gpu');

app.whenReady().then(async () => {
  const out = { ok: false };
  try {
    const { lerChaveTefPersistida } = require(path.join(
      ROOT, 'backend', 'services', 'tef', 'tefSigningKeyProvisioner'
    ));
    process.env.TEF_ENCRYPTION_KEY = lerChaveTefPersistida({ safeStorage, dbDir: DB_DIR });
    const tefManager = require(path.join(ROOT, 'backend', 'services', 'tef', 'TefManager'));
    const repository = require(path.join(ROOT, 'backend', 'services', 'tef', 'tefRepository'));

    const pendentes = await new Promise((resolve, reject) => {
      repository.listarTransacoesPendentes((e, rows) => (e ? reject(e) : resolve(rows || [])));
    });
    const externas = await new Promise((resolve, reject) => {
      repository.listarOperacoesExternasParaRecuperacao((e, r) => (e ? reject(e) : resolve(r)));
    });
    await tefManager.garantirRecuperacao();
    await tefManager.recarregarPendencias();
    const travas = typeof tefManager.listarTravasPendencias === 'function'
      ? tefManager.listarTravasPendencias()
      : [];
    const auth = await tefManager._criarBootstrapSeguranca({
      hostSessionId: 'diag-blocked',
      revision: 1,
      operation: null,
      transactionId: null
    });
    out.pendentes = pendentes.map((r) => ({
      id: r.id,
      status: r.status,
      payloadIndecifravel: r.payloadIndecifravel === true,
      _payloadError: r._payloadError || null,
      financialState: r.payload_retorno?.financialState || null
    }));
    out.externas = {
      inconsistencias: (externas.inconsistencias || []).map((i) => ({
        codigo: i.codigo || i.code,
        transacaoId: i.transacaoId || i.transacao_id || i.id,
        mensagem: i.mensagem || i.message
      })),
      pendenciasCount: (externas.pendencias || []).length,
      marcadoresCount: (externas.marcadores || []).length,
      legadosCount: (externas.legados || []).length
    };
    out.travas = travas;
    out.claims = {
      securityState: auth?.claims?.securityState,
      blockedIdentities: auth?.claims?.blockedIdentities || []
    };
    out.ok = true;
  } catch (error) {
    out.message = error.message;
    out.code = error.code;
    out.stack = String(error.stack || '').split('\n').slice(0, 12);
  }
  try {
    const db = require(path.join(ROOT, 'backend', 'database'));
    if (typeof db.closeDatabaseAfterStartupFailure === 'function') {
      await db.closeDatabaseAfterStartupFailure({ motivo: 'diag-blocked' });
    }
  } catch (_) { /* ignore */ }
  fs.writeFileSync(path.join(OUT, 'EVIDENCIA-BLOCKED.json'), `${JSON.stringify(out, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify({
    ok: out.ok,
    securityState: out.claims?.securityState,
    blocked: out.claims?.blockedIdentities,
    inconsistencias: out.externas?.inconsistencias,
    travas: Array.isArray(out.travas) ? out.travas.length : null
  }, null, 2)}\n`);
  app.exit(out.ok ? 0 : 1);
}).catch((error) => {
  fs.writeFileSync(path.join(OUT, 'EVIDENCIA-BLOCKED.json'), `${JSON.stringify({ ok: false, message: error.message }, null, 2)}\n`);
  app.exit(1);
});
