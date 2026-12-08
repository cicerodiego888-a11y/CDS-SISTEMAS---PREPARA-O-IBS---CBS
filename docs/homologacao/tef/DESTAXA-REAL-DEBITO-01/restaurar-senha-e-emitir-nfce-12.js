'use strict';

/**
 * DESTAXA-REAL-DEBITO-01 — corrige só NFC-e da venda #12.
 * 1) Restaura fiscal_certificado_senha a partir de backup que abre o PFX oficial
 * 2) Reemite NFC-e via emitirPorVendaId(12)
 * Não altera TEF/venda comercial. Não imprime a senha.
 */
const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3').verbose();
const forge = require('node-forge');

process.env.DESTAXA_REAL_TRANSACTION_ENABLED =
  process.env.DESTAXA_REAL_TRANSACTION_ENABLED || '1';

const DB_OFICIAL = 'C:\\ProgramData\\MercantilFiscal\\dados\\mercadao.db';
const PFX = 'C:\\ProgramData\\MercantilFiscal\\dados\\fiscal\\certificados\\certificado.pfx';
const FONTE_SENHA = 'C:\\ProgramData\\MercantilFiscal\\dados-SARMENTO27-010\\mercadao.db';
const OUT = path.join(__dirname, 'EVIDENCIA-NFCE-12-CORRIGIDA.json');
const ROOT = path.join(__dirname, '..', '..', '..', '..');

function openDb(dbPath, mode) {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(dbPath, mode, (err) => (err ? reject(err) : resolve(db)));
  });
}

function getAsync(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row || null)));
  });
}

function runAsync(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function onRun(err) {
      if (err) reject(err);
      else resolve({ changes: this.changes });
    });
  });
}

function closeAsync(db) {
  return new Promise((resolve, reject) => {
    db.close((err) => (err ? reject(err) : resolve()));
  });
}

function probePfx(senha) {
  const buf = fs.readFileSync(PFX);
  const der = forge.util.createBuffer(buf.toString('binary'));
  forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(der), false, senha || '');
}

(async () => {
  const evidencia = {
    registradoEm: new Date().toISOString(),
    sprint: 'DESTAXA-REAL-DEBITO-01',
    escopo: 'NFC-e venda #12 apenas',
    dllTef: false,
    fonteSenha: FONTE_SENHA
  };

  const fonte = await openDb(FONTE_SENHA, sqlite3.OPEN_READONLY);
  let senha;
  try {
    const row = await getAsync(
      fonte,
      `SELECT valor FROM configuracoes WHERE chave = 'fiscal_certificado_senha'`
    );
    senha = row && row.valor != null ? String(row.valor) : '';
  } finally {
    await closeAsync(fonte);
  }

  if (!senha) {
    evidencia.ok = false;
    evidencia.codigo = 'SENHA_FONTE_VAZIA';
    fs.writeFileSync(OUT, JSON.stringify(evidencia, null, 2));
    console.log(JSON.stringify(evidencia, null, 2));
    process.exit(2);
  }

  try {
    probePfx(senha);
    evidencia.probePfxOficial = { ok: true, senhaLen: senha.length };
  } catch (e) {
    evidencia.ok = false;
    evidencia.codigo = 'SENHA_NAO_ABRE_PFX';
    evidencia.probePfxOficial = { ok: false, message: String(e.message || e).slice(0, 120) };
    fs.writeFileSync(OUT, JSON.stringify(evidencia, null, 2));
    console.log(JSON.stringify(evidencia, null, 2));
    process.exit(3);
  }

  const oficial = await openDb(DB_OFICIAL, sqlite3.OPEN_READWRITE);
  try {
    const antes = await getAsync(
      oficial,
      `SELECT length(COALESCE(valor,'')) AS len FROM configuracoes WHERE chave = 'fiscal_certificado_senha'`
    );
    evidencia.senhaAntesLen = antes ? antes.len : null;

    await runAsync(
      oficial,
      `INSERT INTO configuracoes (chave, valor, tipo, descricao, updated_at)
       VALUES ('fiscal_certificado_senha', ?, 'string', 'Senha do certificado A1/PFX', CURRENT_TIMESTAMP)
       ON CONFLICT(chave) DO UPDATE SET
         valor = excluded.valor,
         tipo = excluded.tipo,
         descricao = excluded.descricao,
         updated_at = CURRENT_TIMESTAMP`,
      [senha]
    );

    const depois = await getAsync(
      oficial,
      `SELECT length(COALESCE(valor,'')) AS len FROM configuracoes WHERE chave = 'fiscal_certificado_senha'`
    );
    evidencia.senhaDepoisLen = depois ? depois.len : null;
    evidencia.senhaRestaurada = evidencia.senhaDepoisLen > 0;

    const notaAntes = await getAsync(
      oficial,
      `SELECT id, venda_id, numero, serie, status, chave_acesso,
              substr(COALESCE(xml_retorno,''),1,120) AS retorno
       FROM nfce_notas WHERE venda_id = 12 ORDER BY id DESC LIMIT 1`
    );
    evidencia.notaAntes = notaAntes;
  } finally {
    await closeAsync(oficial);
  }

  // Emite usando o mesmo database.js do app (caminho oficial).
  process.chdir(ROOT);
  // Garante DB_DIR se o app usa env
  if (!process.env.DB_DIR) {
    process.env.DB_DIR = 'C:\\ProgramData\\MercantilFiscal\\dados';
  }

  const { emitirPorVendaId } = require(path.join(ROOT, 'backend/services/fiscal/emissor'));
  let resultado;
  try {
    resultado = await emitirPorVendaId(12);
    evidencia.emissao = {
      success: resultado && resultado.success === true,
      status: resultado && resultado.status,
      message: resultado && (resultado.message || resultado.mensagem || null),
      notaId: resultado && (resultado.notaId || resultado.id || null),
      numero: resultado && resultado.numero,
      chave: resultado && (resultado.chave || resultado.chave_acesso || null),
      protocolo: resultado && resultado.protocolo
    };
  } catch (e) {
    evidencia.emissao = {
      success: false,
      error: String(e.message || e).slice(0, 300)
    };
  }

  const check = await openDb(DB_OFICIAL, sqlite3.OPEN_READONLY);
  try {
    evidencia.notaDepois = await getAsync(
      check,
      `SELECT id, venda_id, numero, serie, status, chave_acesso,
              substr(COALESCE(xml_retorno,''),1,180) AS retorno,
              updated_at
       FROM nfce_notas WHERE venda_id = 12 ORDER BY id DESC LIMIT 1`
    );
  } finally {
    await closeAsync(check);
  }

  evidencia.ok = evidencia.senhaRestaurada === true
    && evidencia.emissao
    && evidencia.emissao.success === true;

  fs.writeFileSync(OUT, JSON.stringify(evidencia, null, 2));
  console.log(JSON.stringify(evidencia, null, 2));
  process.exit(evidencia.ok ? 0 : 4);
})().catch((e) => {
  console.error(e.stack || e.message);
  process.exit(1);
});
