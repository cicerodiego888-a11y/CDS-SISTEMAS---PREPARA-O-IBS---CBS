'use strict';

/**
 * RO: localiza fontes com fiscal_certificado_senha não vazia.
 * NÃO imprime a senha — só metadados (path, len, se abre o PFX oficial).
 */
const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3').verbose();
const forge = require('node-forge');

const PFX_OFICIAL = 'C:\\ProgramData\\MercantilFiscal\\dados\\fiscal\\certificados\\certificado.pfx';
const OUT = path.join(__dirname, 'EVIDENCIA-NFCE-SENHA-FONTES-RO.json');

const CANDIDATOS = [
  'C:\\ProgramData\\MercantilFiscal\\dados\\mercadao.db',
  'C:\\ProgramData\\MercantilFiscal\\dados - Copia merc. bezerra\\mercadao.db',
  'C:\\ProgramData\\MercantilFiscal\\dados-SARMENTO\\mercadao.db',
  'C:\\ProgramData\\MercantilFiscal\\dados-SARMENTO27-010\\mercadao.db',
  'C:\\ProgramData\\MercantilFiscal\\dados-joão\\mercadao.db',
  'C:\\ProgramData\\MercantilFiscal\\dados-LEO CONSTRUÇÃO\\mercadao.db',
  'C:\\ProgramData\\MercantilFiscal\\dados-MERCANTIL MENEZES\\mercadao.db',
  'C:\\ProgramData\\MercantilFiscal\\dados-nando\\mercadao.db',
  'C:\\ProgramData\\MercantilFiscal\\dados-CREMOLICIA\\mercadao.db'
];

function probePfx(senha) {
  try {
    const buf = fs.readFileSync(PFX_OFICIAL);
    const der = forge.util.createBuffer(buf.toString('binary'));
    forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(der), false, senha || '');
    return true;
  } catch (_) {
    return false;
  }
}

function getSenha(dbPath) {
  return new Promise((resolve) => {
    if (!fs.existsSync(dbPath)) return resolve({ exists: false });
    const db = new sqlite3.Database(dbPath, sqlite3.OPEN_READONLY, (err) => {
      if (err) return resolve({ exists: true, erro: err.message });
      db.get(
        `SELECT length(COALESCE(valor,'')) AS len, valor
         FROM configuracoes WHERE chave = 'fiscal_certificado_senha'`,
        [],
        (e, row) => {
          db.close();
          if (e) return resolve({ exists: true, erro: e.message });
          if (!row) return resolve({ exists: true, temChave: false });
          const senha = row.valor || '';
          resolve({
            exists: true,
            temChave: true,
            len: row.len,
            vazio: !senha,
            abrePfxOficial: senha ? probePfx(senha) : false
          });
        }
      );
    });
  });
}

(async () => {
  // também varrer pastas dados* por mercadao.db
  const base = 'C:\\ProgramData\\MercantilFiscal';
  const extras = [];
  try {
    for (const ent of fs.readdirSync(base, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      const p = path.join(base, ent.name, 'mercadao.db');
      if (fs.existsSync(p) && !CANDIDATOS.includes(p)) extras.push(p);
    }
  } catch (_) { /* ignore */ }

  const lista = [...new Set([...CANDIDATOS, ...extras])];
  const fontes = [];
  for (const dbPath of lista) {
    const info = await getSenha(dbPath);
    fontes.push({ dbPath, ...info });
  }

  const uteis = fontes.filter((f) => f.abrePfxOficial === true);
  const out = {
    lidoEm: new Date().toISOString(),
    pfxOficial: PFX_OFICIAL,
    totalFontes: fontes.length,
    comSenhaNaoVazia: fontes.filter((f) => f.temChave && !f.vazio).length,
    queAbremPfxOficial: uteis.map((f) => ({ dbPath: f.dbPath, len: f.len })),
    fontes: fontes.map((f) => ({
      dbPath: f.dbPath,
      exists: f.exists,
      temChave: f.temChave,
      len: f.len,
      vazio: f.vazio,
      abrePfxOficial: f.abrePfxOficial,
      erro: f.erro || null
    }))
  };
  fs.writeFileSync(OUT, JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
