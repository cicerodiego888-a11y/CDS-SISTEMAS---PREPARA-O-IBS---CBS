'use strict';

/**
 * Emite NFC-e da venda #12 com chave TEF provisionada via Electron safeStorage.
 * Senha do PFX já deve estar restaurada em configuracoes.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { app, safeStorage } = require('electron');

const ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const OUT = path.join(__dirname, 'EVIDENCIA-NFCE-12-EMITIDA.json');
const DB_DIR = path.join(process.env.ProgramData || 'C:\\ProgramData', 'MercantilFiscal', 'dados');
const EXPECT_FP = 'abfd6c4be7598aa8';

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

app.whenReady().then(async () => {
  const evidencia = {
    registradoEm: new Date().toISOString(),
    sprint: 'DESTAXA-REAL-DEBITO-01',
    escopo: 'emitir NFC-e venda #12',
    dllTef: false,
    ok: false
  };

  try {
    if (!safeStorage.isEncryptionAvailable()) {
      throw Object.assign(new Error('safeStorage indisponível'), { code: 'SAFE_STORAGE' });
    }

    const { lerChaveTefPersistida } = require(path.join(
      ROOT, 'backend/services/tef/tefSigningKeyProvisioner'
    ));
    const segredo = lerChaveTefPersistida({ safeStorage, dbDir: DB_DIR });
    process.env.TEF_ENCRYPTION_KEY = segredo;
    const fp = crypto.createHash('sha256').update(Buffer.from(segredo, 'hex')).digest('hex').slice(0, 16);
    evidencia.chaveFp = fp;
    evidencia.chaveMatch = fp === EXPECT_FP;
    if (!evidencia.chaveMatch) {
      throw Object.assign(new Error(`Fingerprint diverge: ${fp}`), { code: 'FP_DIVERGENTE' });
    }

    // Aguarda database.js conectar
    require(path.join(ROOT, 'backend/database'));
    await new Promise((r) => setTimeout(r, 1500));

    const sqlite3 = require('sqlite3').verbose();
    const senhaLen = await new Promise((resolve, reject) => {
      const db = new sqlite3.Database(path.join(DB_DIR, 'mercadao.db'), sqlite3.OPEN_READONLY, (e) => {
        if (e) return reject(e);
        db.get(
          `SELECT length(COALESCE(valor,'')) AS len FROM configuracoes WHERE chave='fiscal_certificado_senha'`,
          [],
          (err, row) => {
            db.close();
            if (err) reject(err);
            else resolve(row ? row.len : 0);
          }
        );
      });
    });
    evidencia.senhaCertLen = senhaLen;
    if (!senhaLen) {
      throw Object.assign(new Error('Senha do certificado ainda vazia'), { code: 'SENHA_VAZIA' });
    }

    const { emitirPorVendaId } = require(path.join(ROOT, 'backend/services/fiscal/emissor'));
    const resultado = await emitirPorVendaId(12);
    evidencia.emissao = {
      success: resultado && resultado.success === true,
      status: resultado && resultado.status,
      message: resultado && (resultado.message || resultado.mensagem || null),
      notaId: resultado && (resultado.notaId || resultado.id || null),
      numero: resultado && resultado.numero,
      chave: resultado && (resultado.chave || resultado.chave_acesso || null),
      protocolo: resultado && resultado.protocolo,
      cStat: resultado && (resultado.cStat || resultado.cstat || null)
    };

    const nota = await new Promise((resolve, reject) => {
      const db = new sqlite3.Database(path.join(DB_DIR, 'mercadao.db'), sqlite3.OPEN_READONLY, (e) => {
        if (e) return reject(e);
        db.get(
          `SELECT id, venda_id, numero, serie, status, chave_acesso, protocolo,
                  substr(COALESCE(xml_retorno,''),1,220) AS retorno, updated_at
           FROM nfce_notas WHERE venda_id=12 ORDER BY id DESC LIMIT 1`,
          [],
          (err, row) => {
            db.close();
            if (err) reject(err);
            else resolve(row || null);
          }
        );
      });
    });
    evidencia.nota = nota;
    evidencia.ok = evidencia.emissao.success === true
      && nota
      && String(nota.status).toLowerCase() === 'autorizada';

    fs.writeFileSync(OUT, JSON.stringify(evidencia, null, 2));
    console.log(JSON.stringify(evidencia, null, 2));
    app.exit(evidencia.ok ? 0 : 4);
  } catch (e) {
    evidencia.error = { code: e.code || null, message: String(e.message || e).slice(0, 400) };
    fs.writeFileSync(OUT, JSON.stringify(evidencia, null, 2));
    console.log(JSON.stringify(evidencia, null, 2));
    app.exit(1);
  }
}).catch((e) => {
  console.error(e);
  app.exit(1);
});
