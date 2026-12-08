'use strict';
const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3').verbose();
const forge = require('node-forge');

const DB = 'C:\\ProgramData\\MercantilFiscal\\dados\\mercadao.db';
const OUT = path.join(__dirname, 'EVIDENCIA-NFCE-CONFIG-KEYS-RO.json');
const PFX = 'C:\\ProgramData\\MercantilFiscal\\dados\\fiscal\\certificados\\certificado.pfx';

function all(db, sql, p = []) {
  return new Promise((res, rej) => db.all(sql, p, (e, r) => (e ? rej(e) : res(r || []))));
}

function probePfx(senha) {
  try {
    const pfxBuffer = fs.readFileSync(PFX);
    const p12Der = forge.util.createBuffer(pfxBuffer.toString('binary'));
    const p12Asn1 = forge.asn1.fromDer(p12Der);
    forge.pkcs12.pkcs12FromAsn1(p12Asn1, false, senha || '');
    return { ok: true };
  } catch (e) {
    return { ok: false, message: String(e.message || e).slice(0, 120) };
  }
}

(async () => {
  const db = await new Promise((res, rej) => {
    const d = new sqlite3.Database(DB, sqlite3.OPEN_READONLY, (e) => (e ? rej(e) : res(d)));
  });
  try {
    const rows = await all(db, `
      SELECT chave,
             length(COALESCE(valor,'')) AS len,
             CASE WHEN valor IS NULL OR valor = '' THEN 1 ELSE 0 END AS vazio,
             substr(COALESCE(valor,''), 1, 12) AS prefixo_nao_secreto
      FROM configuracoes
      WHERE chave LIKE '%fiscal%' OR chave LIKE '%cert%' OR chave LIKE '%csc%' OR chave LIKE '%empresa%' OR chave IN ('cnpj','nome_empresa')
      ORDER BY chave
    `);

    const pathRow = rows.find((r) => r.chave === 'fiscal_certificado_path');
    const senhaRow = rows.find((r) => r.chave === 'fiscal_certificado_senha');

    // NÃO imprime senha. Só testa se a senha persistida abre o PFX.
    let senhaPersistedOpens = null;
    let senhaVaziaOpens = probePfx('');
    if (senhaRow && !senhaRow.vazio) {
      const full = await all(db, `SELECT valor FROM configuracoes WHERE chave = 'fiscal_certificado_senha'`);
      const senha = full[0] ? full[0].valor : '';
      senhaPersistedOpens = probePfx(senha);
    }

    const out = {
      lidoEm: new Date().toISOString(),
      pfx: {
        path: PFX,
        exists: fs.existsSync(PFX),
        bytes: fs.existsSync(PFX) ? fs.statSync(PFX).size : null,
        mtime: fs.existsSync(PFX) ? fs.statSync(PFX).mtime.toISOString() : null
      },
      configKeys: rows.map((r) => ({
        chave: r.chave,
        len: r.len,
        vazio: r.vazio === 1,
        // só prefixo seguro para paths/não-senha
        prefixo: /senha|csc|token|secret/i.test(r.chave) ? '[REDACTED]' : r.prefixo_nao_secreto
      })),
      certificadoPathLen: pathRow ? pathRow.len : null,
      certificadoSenhaVazia: senhaRow ? senhaRow.vazio === 1 : null,
      certificadoSenhaLen: senhaRow ? senhaRow.len : null,
      probe: {
        senhaVaziaOpensPfx: senhaVaziaOpens,
        senhaPersistidaOpensPfx: senhaPersistedOpens
      }
    };
    fs.writeFileSync(OUT, JSON.stringify(out, null, 2));
    console.log(JSON.stringify(out, null, 2));
  } finally {
    db.close();
  }
})().catch((e) => {
  console.error(e.stack || e.message);
  process.exit(1);
});
