'use strict';

/**
 * DESTAXA-PIX-13 — diagnóstico somente leitura (banco oficial + config JSON).
 * Sem TX/DLL/permit/sessão/escrita.
 */
const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3').verbose();

const DB = process.env.CDS_DB_PATH || 'C:\\ProgramData\\MercantilFiscal\\dados\\mercadao.db';
process.env.DB_DIR = process.env.DB_DIR || 'C:\\ProgramData\\MercantilFiscal\\dados';

const out = {
  geradoEm: new Date().toISOString(),
  sprint: 'DESTAXA-PIX-13',
  somenteLeitura: true,
  db: DB
};

function openRo() {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(DB, sqlite3.OPEN_READONLY, (err) => (err ? reject(err) : resolve(db)));
  });
}
function all(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])));
  });
}
function close(db) {
  return new Promise((resolve) => db.close(() => resolve()));
}

(async () => {
  const pref = require('../../../../backend/services/tef/pixQrLocalExibicaoPreferencia');
  const cfgPath = require('../../../../backend/services/configuracaoService').getConfigPath();
  let jsonBruto = null;
  try {
    jsonBruto = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  } catch (e) {
    jsonBruto = { erro: String(e.message || e) };
  }
  out.config = {
    path: cfgPath,
    pixQrLocalExibicaoJson: jsonBruto.pixQrLocalExibicao,
    lerPreferencia: pref.lerPreferencia(),
    normalizaUiPinpadComputador: pref.normalizarLocalExibicaoQrPix('PINPAD + COMPUTADOR')
  };

  const { extrairQrPixDaAcao } = require('../../../../backend/services/tef/destaxa/destaxaProtocolo');
  out.parser = {
    emvTxt: extrairQrPixDaAcao({
      tipoDado: 'TXT',
      mensagem: '00020126580014br.gov.bcb.pix0136123e4567-e12b-12d1-a456-426614174000'
    }),
    literalRtfDestaxa: extrairQrPixDaAcao({
      tipoDado: 'TXT;PNG;TXT',
      mensagem: 'QRCODE;89504E470D0A1A0A0000000D49484452000000010000000108060000001F15C489;tipo=TXT;PNG;TXT'
    }),
    saidaRtfString: extrairQrPixDaAcao(
      'mensagem=QRCODE;89504E470D0A1A0A;tipo=TXT;PNG;TXT'
    )
  };

  const db = await openRo();
  try {
    const cols = await all(db, `PRAGMA table_info(tef_transacoes)`);
    out.tef_transacoes_cols = cols.map((c) => c.name);
    const colSet = new Set(out.tef_transacoes_cols);
    const msgCol = colSet.has('mensagem') ? 'mensagem' : (colSet.has('mensagem_retorno') ? 'mensagem_retorno' : "''");
    const retCol = colSet.has('retorno') ? 'retorno' : (colSet.has('retorno_bruto') ? 'retorno_bruto' : "''");
    const recent = await all(
      db,
      `SELECT id, venda_id, status, tipo, nsu,
              substr(coalesce(${msgCol},''),1,120) AS mensagem,
              substr(coalesce(${retCol},''),1,220) AS retorno,
              ${colSet.has('created_at') ? 'created_at' : (colSet.has('criado_em') ? 'criado_em' : 'id')} AS criado_em
         FROM tef_transacoes
        ORDER BY id DESC LIMIT 12`
    );
    out.tef_transacoes_recentes = recent;

    let logs = [];
    try {
      logs = await all(
        db,
        `SELECT id, evento, substr(coalesce(detalhe,''),1,220) AS detalhe, criado_em
           FROM tef_logs
          WHERE lower(coalesce(evento,'')) LIKE '%cancel%'
             OR lower(coalesce(evento,'')) LIKE '%pix%'
             OR lower(coalesce(detalhe,'')) LIKE '%qr%'
             OR lower(coalesce(detalhe,'')) LIKE '%displayack%'
             OR lower(coalesce(detalhe,'')) LIKE '%qrcode%'
          ORDER BY id DESC LIMIT 20`
      );
    } catch (e) {
      logs = [{ erro: String(e.message || e) }];
    }
    out.tef_logs_relevantes = logs;
  } finally {
    await close(db);
  }

  const dest = path.join(__dirname, 'EVIDENCIA-READONLY.json');
  fs.writeFileSync(dest, `${JSON.stringify(out, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({
    ok: true,
    dest,
    pixQr: out.config,
    parserExibirRtf: out.parser.literalRtfDestaxa.exibirQrTela,
    parserExibirEmv: out.parser.emvTxt.exibirQrTela,
    tefs: (out.tef_transacoes_recentes || []).map((r) => ({
      id: r.id, venda: r.venda_id, status: r.status, tipo: r.tipo, nsu: r.nsu
    }))
  }, null, 2));
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
