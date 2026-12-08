'use strict';

const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3').verbose();

const DB = 'C:\\ProgramData\\MercantilFiscal\\dados\\mercadao.db';
const OUT = path.join(__dirname, 'EVIDENCIA-NFCE-CERT-RO.json');

function all(db, sql, p = []) {
  return new Promise((res, rej) => db.all(sql, p, (e, r) => (e ? rej(e) : res(r || []))));
}

function redacted(rows) {
  return (rows || []).map((r) => {
    const o = {};
    for (const [k, v] of Object.entries(r)) {
      if (/senha|password|pfx|certificado|secret|token|chave_csc|csc/i.test(k) && v != null && v !== '') {
        o[k] = typeof v === 'string'
          ? `[REDACTED len=${v.length} empty=${v.trim() === ''}]`
          : '[REDACTED]';
      } else {
        o[k] = v;
      }
    }
    return o;
  });
}

(async () => {
  const db = await new Promise((res, rej) => {
    const d = new sqlite3.Database(DB, sqlite3.OPEN_READONLY, (e) => (e ? rej(e) : res(d)));
  });
  try {
    const cfg = await all(db, `
      SELECT chave, tipo,
             CASE
               WHEN chave LIKE '%senha%' OR chave LIKE '%csc%' OR chave LIKE '%cert%'
                 THEN '[REDACTED len=' || length(COALESCE(valor,'')) || ']'
               ELSE valor
             END AS valor,
             length(COALESCE(valor,'')) AS valor_len,
             atualizado_em
      FROM configuracoes
      WHERE chave LIKE 'fiscal_%'
      ORDER BY chave
    `).catch(() => []);

    const num = await all(db, 'SELECT * FROM fiscal_numeracao');
    const notas = await all(db, `
      SELECT id, venda_id, numero, serie, status, chave_acesso,
             substr(COALESCE(xml_retorno,''),1,120) AS retorno,
             created_at
      FROM nfce_notas
      WHERE venda_id IN (8,11,12)
      ORDER BY id
    `);

    const pastaCandidates = [
      path.join(process.env.APPDATA || '', 'cds-sistemas-erp', 'certificados'),
      path.join(process.env.LOCALAPPDATA || '', 'CDS-SISTEMAS', 'certificados'),
      path.join('C:\\ProgramData\\MercantilFiscal', 'certificados'),
      path.join('E:\\PROJETOS CDS\\CDS-SISTEMAS-OFICIAL-IBS E CBS - TEF', 'certificados'),
      path.join('E:\\PROJETOS CDS\\CDS-SISTEMAS-OFICIAL-IBS E CBS - TEF', 'backend', 'certificados')
    ];

    const pfx = [];
    for (const pasta of pastaCandidates) {
      const file = path.join(pasta, 'certificado.pfx');
      pfx.push({
        pasta,
        existsDir: fs.existsSync(pasta),
        pfxExists: fs.existsSync(file),
        pfxBytes: fs.existsSync(file) ? fs.statSync(file).size : null,
        pfxMtime: fs.existsSync(file) ? fs.statSync(file).mtime.toISOString() : null
      });
    }

    const pathCfg = cfg.find((c) => c.chave === 'fiscal_certificado_path' || c.chave === 'fiscal_certificado');
    const out = {
      lidoEm: new Date().toISOString(),
      readOnly: true,
      fiscalConfig: cfg,
      pathHint: pathCfg || null,
      numeracao: num,
      notas8_11_12: notas,
      pfxProbe: pfx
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
