'use strict';

/**
 * Cancela com urgência a NFC-e autorizada da venda #12 (nfce_notas id=6).
 */
const fs = require('fs');
const path = require('path');
const { app, safeStorage } = require('electron');

const ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const OUT = path.join(__dirname, 'EVIDENCIA-NFCE-12-CANCELADA.json');
const DB_DIR = path.join(process.env.ProgramData || 'C:\\ProgramData', 'MercantilFiscal', 'dados');
const NFCE_ID = 6;
const VENDA_ID = 12;
const JUSTIFICATIVA =
  'Cancelamento urgente por erro operacional na emissao de teste de homologacao.';

process.env.DB_DIR = DB_DIR;
process.env.DESTAXA_REAL_TRANSACTION_ENABLED =
  process.env.DESTAXA_REAL_TRANSACTION_ENABLED || '1';
delete process.env.TEF_ENCRYPTION_KEY;

const {
  selecionarPerfilTefExistente
} = require(path.join(ROOT, 'backend/services/tef/tefCryptoProfileProvisioner'));
selecionarPerfilTefExistente({ app, modulo: 'erp' });

app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-gpu');

function getNota() {
  const sqlite3 = require('sqlite3').verbose();
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(path.join(DB_DIR, 'mercadao.db'), sqlite3.OPEN_READONLY, (e) => {
      if (e) return reject(e);
      db.get(
        `SELECT id, venda_id, numero, serie, status, chave_acesso, protocolo, updated_at
         FROM nfce_notas WHERE id = ?`,
        [NFCE_ID],
        (err, row) => {
          db.close();
          if (err) reject(err);
          else resolve(row || null);
        }
      );
    });
  });
}

app.whenReady().then(async () => {
  const evidencia = {
    registradoEm: new Date().toISOString(),
    sprint: 'DESTAXA-REAL-DEBITO-01',
    escopo: 'cancelar NFC-e venda #12',
    nfceId: NFCE_ID,
    vendaId: VENDA_ID,
    ok: false
  };

  try {
    if (!safeStorage.isEncryptionAvailable()) {
      throw Object.assign(new Error('safeStorage indisponível'), { code: 'SAFE_STORAGE' });
    }

    // Chave TEF: não necessária ao cancelamento puro, mas alinha o runtime Electron.
    try {
      const { lerChaveTefPersistida } = require(path.join(
        ROOT, 'backend/services/tef/tefSigningKeyProvisioner'
      ));
      process.env.TEF_ENCRYPTION_KEY = lerChaveTefPersistida({ safeStorage, dbDir: DB_DIR });
    } catch (_) {
      // cancelamento fiscal usa só certificado A1
    }

    require(path.join(ROOT, 'backend/database'));
    await new Promise((r) => setTimeout(r, 1500));

    evidencia.notaAntes = await getNota();
    if (!evidencia.notaAntes || String(evidencia.notaAntes.status) !== 'autorizada') {
      throw Object.assign(
        new Error(`NFC-e #${NFCE_ID} não está autorizada (status=${evidencia.notaAntes && evidencia.notaAntes.status})`),
        { code: 'STATUS_INVALIDO' }
      );
    }

    const { cancelarNfceAutorizadaVenda } = require(path.join(
      ROOT, 'backend/services/vendas/VendaFiscalService'
    ));

    const resultado = await cancelarNfceAutorizadaVenda(VENDA_ID, JUSTIFICATIVA, NFCE_ID);
    evidencia.cancelamento = {
      cStatLote: resultado && resultado.cStatLote,
      cStatEvento: resultado && resultado.cStatEvento,
      xMotivoEvento: resultado && resultado.xMotivoEvento,
      protocoloCancelamento: resultado && resultado.protocoloCancelamento,
      dataCancelamento: resultado && resultado.dataCancelamento
    };

    evidencia.notaDepois = await getNota();
    evidencia.ok = evidencia.notaDepois
      && String(evidencia.notaDepois.status).toLowerCase() === 'cancelada';

    fs.writeFileSync(OUT, JSON.stringify(evidencia, null, 2));
    console.log(JSON.stringify(evidencia, null, 2));
    app.exit(evidencia.ok ? 0 : 4);
  } catch (e) {
    evidencia.error = {
      code: e.code || e.statusCode || null,
      message: String(e.message || e).slice(0, 500),
      sefaz: e.sefaz || null
    };
    try {
      evidencia.notaDepois = await getNota();
    } catch (_) { /* ignore */ }
    fs.writeFileSync(OUT, JSON.stringify(evidencia, null, 2));
    console.log(JSON.stringify(evidencia, null, 2));
    app.exit(1);
  }
}).catch((e) => {
  console.error(e);
  app.exit(1);
});
