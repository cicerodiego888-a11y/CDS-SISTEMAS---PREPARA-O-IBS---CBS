'use strict';
const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3').verbose();
const tef28 = require('./backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');

const TERM = path.join(
  process.env.USERPROFILE || '',
  '.cursor/projects/e-PROJETOS-CDS-CDS-SISTEMAS-OFICIAL-IBS-E-CBS-TEF/terminals/957144.txt'
);
const SINCE = process.env.PIX_WATCH_SINCE || '2026-12-08T19:56:00.000Z';
const VENDA = Number(process.env.PIX_WATCH_VENDA || 30);

function snapshot() {
  let ledger = null;
  try {
    const L = tef28.lerLedgerSnapshotReadOnly();
    const s = L.sessao && L.sessao.slots && L.sessao.slots['TEF27-PIX'];
    const p = s && s.fases && s.fases.PAGAMENTO;
    ledger = {
      sessao: L.sessao && L.sessao.id,
      status: L.sessao && L.sessao.status,
      slot: s && s.estado,
      vendaId: s && s.vendaId,
      permit: p && p.status,
      permitId: p && p.permitId
    };
  } catch (e) {
    ledger = { erro: e.message };
  }

  return new Promise((resolve) => {
    const db = new sqlite3.Database(
      'C:\\ProgramData\\MercantilFiscal\\dados\\mercadao.db',
      sqlite3.OPEN_READONLY
    );
    db.all(
      `SELECT id, venda_id, tipo, status, nsu, atualizado_em
       FROM tef_transacoes
       WHERE id > 12 OR venda_id = ?
       ORDER BY id DESC LIMIT 8`,
      [VENDA],
      (e, tefs) => {
        db.all(
          `SELECT id, transacao_id, tipo, substr(mensagem,1,120) AS m, criado_em
           FROM tef_logs
           WHERE id > 195 OR (transacao_id IS NOT NULL AND transacao_id > 12)
           ORDER BY id DESC LIMIT 10`,
          [],
          (e2, logs) => {
            let terminalHot = [];
            let event = 'IDLE';
            try {
              const lines = fs.readFileSync(TERM, 'utf8').split(/\r?\n/);
              terminalHot = lines.filter((l) => {
                const m = l.match(/registradoEm":"([^"]+)"/) || l.match(/"em":"([^"]+)"/) || l.match(/ts":"([^"]+)"/);
                if (m && m[1] < SINCE) return false;
                return /functionName":"iniciaTransacaoDestaxa"|operation":"TX_START"|operation":"TX_CONTINUE"|operation":"TX_FINALIZE"|QRCODE|permit.*CONSUMED|"CONSUMED"|DASHBOARD ALERT|Timeout de \d+|TIMEOUT_ANTES_DO_ENVIO|ERRO_TIMEOUT|pix_tef|TEF FALHA|status": "aprovado"|EVENT_LOOP_HIGH|SQLITE_BUSY|SNAPSHOT DEFERRED/i.test(l);
              }).slice(-20);

              if (terminalHot.some((l) => /functionName":"iniciaTransacaoDestaxa"|operation":"TX_START"/i.test(l))) event = 'TX_START';
              else if (terminalHot.some((l) => /QRCODE|operation":"TX_CONTINUE"/i.test(l))) event = 'CONTINUIDADE_QR';
              else if (terminalHot.some((l) => /Timeout de \d+|TIMEOUT_ANTES|DASHBOARD ALERT|TEF FALHA|EVENT_LOOP_HIGH|SQLITE_BUSY/i.test(l))) event = 'TIMEOUT_OU_ALERTA';
            } catch (_) { /* ignore */ }

            if ((tefs || []).some((t) => Number(t.venda_id) === VENDA)) event = 'TEF_VENDA_' + VENDA;
            if (ledger && ledger.permit === 'CONSUMED') event = 'PERMIT_CONSUMED';
            if ((tefs || []).some((t) => Number(t.venda_id) === VENDA && t.status === 'aprovado')) event = 'APROVADO';

            console.log(JSON.stringify({
              em: new Date().toISOString(),
              event,
              ledger,
              tefsNovos: tefs || e,
              logsNovos: logs || e2,
              terminalHot
            }, null, 2));
            db.close();
            resolve(event);
          }
        );
      }
    );
  });
}

snapshot().catch((err) => {
  console.error(err);
  process.exit(1);
});
