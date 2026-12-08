'use strict';

const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3').verbose();

const DB = 'C:\\ProgramData\\MercantilFiscal\\dados\\mercadao.db';
const OUT = path.join(__dirname, 'EVIDENCIA-VENDA12-NFCE-RO.json');

function all(db, sql, p = []) {
  return new Promise((res, rej) => db.all(sql, p, (e, r) => (e ? rej(e) : res(r || []))));
}

function openRo() {
  return new Promise((res, rej) => {
    const db = new sqlite3.Database(DB, sqlite3.OPEN_READONLY, (e) => (e ? rej(e) : res(db)));
  });
}

function clip(v, n = 400) {
  if (v == null) return null;
  const s = String(v);
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

(async () => {
  const db = await openRo();
  try {
    const tables = await all(db, `
      SELECT name FROM sqlite_master
      WHERE type='table' AND (
        name LIKE '%venda%' OR name LIKE '%nfce%' OR name LIKE '%nfe%'
        OR name LIKE '%fiscal%' OR name LIKE '%nota%' OR name LIKE '%tef%'
        OR name LIKE '%cert%'
      )
      ORDER BY name
    `);

    const vendaCols = (await all(db, 'PRAGMA table_info(vendas)')).map((c) => c.name);
    const pick = (...names) => names.filter((n) => vendaCols.includes(n)).join(', ');
    const vendaSelect = pick(
      'id', 'status', 'total', 'forma_pagamento', 'tef_transacao_id', 'cancelada',
      'status_pagamento', 'data_venda', 'numero_nfce', 'chave_acesso', 'protocolo',
      'status_nfce', 'xml_path', 'ambiente', 'serie', 'modelo'
    ) || 'id, status, total';

    const venda12 = await all(db, `SELECT ${vendaSelect} FROM vendas WHERE id = 12`);
    const vendasRecentes = await all(db, `
      SELECT ${vendaSelect} FROM vendas ORDER BY id DESC LIMIT 15
    `);

    const tef = await all(db, `
      SELECT id, status, tipo, valor, provedor, venda_id, nsu, autorizacao,
             criado_em, atualizado_em
      FROM tef_transacoes
      WHERE venda_id = 12 OR id IN (
        SELECT tef_transacao_id FROM vendas WHERE id = 12 AND tef_transacao_id IS NOT NULL
      )
      ORDER BY id
    `).catch(() => []);

    const tefPorAuth = await all(db, `
      SELECT id, status, tipo, valor, venda_id, nsu, autorizacao, criado_em
      FROM tef_transacoes
      WHERE autorizacao = '211139' OR nsu = '3088'
      ORDER BY id
    `).catch(() => []);

    async function tryTable(name, sql) {
      try {
        return { ok: true, rows: await all(db, sql) };
      } catch (e) {
        return { ok: false, erro: e.message };
      }
    }

    const candidatos = [
      'notas_fiscais', 'nfce', 'nfces', 'nfe', 'nfes', 'documentos_fiscais',
      'vendas_nfce', 'fiscal_documentos', 'notas', 'nfce_documentos',
      'emissoes_fiscais', 'documentos_eletronicos'
    ];

    const fiscais = {};
    for (const t of candidatos) {
      const exists = tables.some((x) => x.name === t);
      if (!exists) continue;
      const cols = (await all(db, `PRAGMA table_info(${t})`)).map((c) => c.name);
      fiscais[t] = { cols };
      const whereParts = [];
      if (cols.includes('venda_id')) whereParts.push('venda_id = 12');
      if (cols.includes('id_venda')) whereParts.push('id_venda = 12');
      if (cols.includes('numero') || cols.includes('n_nf') || cols.includes('numero_nf')) {
        // also search by chave from XML
      }
      const chaveCols = cols.filter((c) => /chave/i.test(c));
      const numCols = cols.filter((c) => /^(numero|n_nf|nnf|numero_nfce|numero_nfe)$/i.test(c));
      let sql = `SELECT * FROM ${t} WHERE 1=0`;
      const ors = [];
      if (cols.includes('venda_id')) ors.push('venda_id = 12');
      if (cols.includes('id_venda')) ors.push('id_venda = 12');
      for (const c of chaveCols) {
        ors.push(`${c} LIKE '%23261247627408000151650010000000041015203843%'`);
        ors.push(`${c} LIKE '%23240647627408000151650010000000041496827511%'`);
      }
      for (const c of numCols) ors.push(`${c} IN (4,12)`);
      if (ors.length) {
        sql = `SELECT * FROM ${t} WHERE ${ors.join(' OR ')} ORDER BY 1 DESC LIMIT 20`;
      } else {
        sql = `SELECT * FROM ${t} ORDER BY 1 DESC LIMIT 5`;
      }
      const rows = await all(db, sql).catch((e) => [{ erro: e.message }]);
      fiscais[t].rows = rows.map((r) => {
        const o = {};
        for (const [k, v] of Object.entries(r)) {
          if (/xml|senha|password|pfx|cert/i.test(k) && typeof v === 'string' && v.length > 80) {
            o[k] = clip(v, 120);
          } else if (typeof v === 'string' && v.length > 500) {
            o[k] = clip(v, 300);
          } else {
            o[k] = v;
          }
        }
        return o;
      });
    }

    // generic search across likely fiscal tables for chave / venda 12
    const allFiscalish = tables.map((t) => t.name).filter((n) =>
      /nfce|nfe|nota|fiscal|documento/i.test(n) && !/^idx_|sqlite_/i.test(n)
    );

    const extras = {};
    for (const t of allFiscalish) {
      if (fiscais[t]) continue;
      const cols = (await all(db, `PRAGMA table_info(${t})`)).map((c) => c.name);
      const ors = [];
      if (cols.includes('venda_id')) ors.push('venda_id = 12');
      if (cols.includes('id_venda')) ors.push('id_venda = 12');
      for (const c of cols.filter((x) => /chave/i.test(x))) {
        ors.push(`${c} LIKE '%000000004%'`);
      }
      if (!ors.length) continue;
      extras[t] = await tryTable(t, `SELECT * FROM ${t} WHERE ${ors.join(' OR ')} LIMIT 20`);
      if (extras[t].ok) {
        extras[t].rows = extras[t].rows.map((r) => {
          const o = {};
          for (const [k, v] of Object.entries(r)) {
            o[k] = typeof v === 'string' && v.length > 300 ? clip(v, 300) : v;
          }
          return o;
        });
      }
    }

    const out = {
      lidoEm: new Date().toISOString(),
      dbPath: DB,
      readOnly: true,
      xmlInformado: {
        chave: '23261247627408000151650010000000041015203843',
        nNF: 4,
        serie: 1,
        dhEmi: '2026-12-07T20:56:13-03:00',
        vNF: 1.0,
        cAut: '211139',
        sefaz: {
          cStatLote: 104,
          cStatProt: 539,
          xMotivo: 'Duplicidade de NF-e, com diferença na Chave de Acesso',
          chaveDuplicadaRef: '23240647627408000151650010000000041496827511'
        }
      },
      ui: {
        venda: 12,
        erro: 'PKCS#12 MAC could not be verified. Invalid password?'
      },
      tables: tables.map((t) => t.name),
      vendaCols,
      venda12,
      vendasRecentes,
      tefVenda12: tef,
      tefAuth211139: tefPorAuth,
      fiscais,
      extras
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
