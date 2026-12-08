'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const sqlite3 = require('sqlite3').verbose();

const {
  REAL_TRANSACTION_ENV,
  OPERACOES_REAIS_PERMITIDAS,
  inspecionarGateFinanceiro
} = require('../../../../backend/services/tef/destaxa/destaxaConstantes');
const tef28 = require('../../../../backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');

const ESPERADO = Object.freeze({
  sessaoId: 'sessao_b46236e883e3e212924b6bbe',
  permitId: 'permit_54becc9ca690ac3c9888d19c',
  slotId: 'TEF27-PIX',
  vendaId: 14,
  valorCentavos: 100
});

function getUserEnv(nome) {
  try {
    return execFileSync(
      'powershell.exe',
      [
        '-NoProfile', '-NonInteractive', '-Command',
        `$v=[Environment]::GetEnvironmentVariable('${nome}','User'); if ($null -eq $v) { '' } else { $v }`
      ],
      { encoding: 'utf8', windowsHide: true, timeout: 8000 }
    ).trim();
  } catch (_) {
    return null;
  }
}

function dbGet(sql, params = []) {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(
      'C:\\ProgramData\\MercantilFiscal\\dados\\mercadao.db',
      sqlite3.OPEN_READONLY,
      (err) => {
        if (err) return reject(err);
        db.get(sql, params, (e2, row) => {
          db.close(() => (e2 ? reject(e2) : resolve(row || null)));
        });
      }
    );
  });
}

function dbAll(sql, params = []) {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(
      'C:\\ProgramData\\MercantilFiscal\\dados\\mercadao.db',
      sqlite3.OPEN_READONLY,
      (err) => {
        if (err) return reject(err);
        db.all(sql, params, (e2, rows) => {
          db.close(() => (e2 ? reject(e2) : resolve(rows || [])));
        });
      }
    );
  });
}

async function main() {
  const ledgerPath = tef28.obterCaminhoLedger();
  const ledger = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
  const sessao = ledger.sessao || {};
  const pix = (sessao.slots || {})[ESPERADO.slotId] || null;
  const pag = pix && pix.fases ? pix.fases.PAGAMENTO : null;

  const confs = [];
  try {
    const root = 'C:\\VBI\\V$Pague';
    const walk = (dir) => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) walk(full);
        else if (ent.name.toLowerCase().endsWith('.conf')) confs.push(full);
      }
    };
    if (fs.existsSync(root)) walk(root);
  } catch (_) { /* ignore */ }

  const dllCandidates = [
    'C:\\VBI\\V$Pague\\Client\\libdll-integracao-tef.dll',
    path.join(process.cwd(), 'native', 'destaxa', 'libdll-integracao-tef.dll')
  ];
  const dlls = dllCandidates
    .filter((p) => fs.existsSync(p))
    .map((p) => ({ path: p, size: fs.statSync(p).size }));

  let pinpadDb = null;
  try {
    pinpadDb = await dbAll(
      `SELECT id, porta, fabricante, modelo, ativo, nome
       FROM tef_pinpads
       ORDER BY id DESC LIMIT 10`
    );
  } catch (error) {
    pinpadDb = { erro: error.message };
  }

  const venda = await dbGet(
    `SELECT id, codigo, total, status, status_pagamento, status_venda,
            forma_pagamento, cancelada, tef_transacao_id
     FROM vendas WHERE id = ?`,
    [ESPERADO.vendaId]
  );
  const pendentes = await dbAll(
    `SELECT id, tipo, status, valor, venda_id FROM tef_transacoes WHERE status = 'pendente' LIMIT 20`
  );

  const gateProcess = inspecionarGateFinanceiro();
  const gateUser = getUserEnv(REAL_TRANSACTION_ENV);

  const agora = Date.now();
  const checks = {
    sessaoIdOk: sessao.id === ESPERADO.sessaoId,
    sessaoAtiva: sessao.status === 'ATIVA',
    ttlOk: Number(sessao.expiraEmMs) > agora,
    permitIdOk: pag && pag.permitId === ESPERADO.permitId,
    permitIssued: pag && pag.status === 'ISSUED',
    operacaoPix: pag && pag.operacao === 'PIX',
    valorOk: pag && Number(pag.valorCentavos) === ESPERADO.valorCentavos,
    consumidoNull: pag && pag.consumidoEm == null,
    vendaVinculada14: pix && Number(pix.vendaId) === ESPERADO.vendaId,
    slotPronto: pix && pix.estado === 'PRONTO_PAGAMENTO',
    gateOff: gateProcess.habilitado !== true && String(gateUser || '') !== '1',
    allowlistSomenteCrt:
      Array.isArray(OPERACOES_REAIS_PERMITIDAS)
      && OPERACOES_REAIS_PERMITIDAS.length === 1
      && OPERACOES_REAIS_PERMITIDAS[0] === 'CRT',
    vendaAberta: Boolean(
      venda
      && Number(venda.total) === 1
      && Number(venda.cancelada) === 0
      && venda.tef_transacao_id == null
    ),
    semPendentesTef: Array.isArray(pendentes) && pendentes.length === 0
  };

  const out = {
    registradoEm: new Date().toISOString(),
    sprint: 'DESTAXA-PIX-06',
    ledgerPath,
    esperado: ESPERADO,
    sessao: {
      id: sessao.id,
      status: sessao.status,
      ativadoEm: sessao.ativadoEm,
      expiraEm: sessao.expiraEm,
      expiraEmMs: sessao.expiraEmMs
    },
    permit: pag ? {
      permitId: pag.permitId,
      status: pag.status,
      operacao: pag.operacao,
      valorCentavos: pag.valorCentavos,
      consumidoEm: pag.consumidoEm || null
    } : null,
    slot: pix ? {
      slotId: ESPERADO.slotId,
      estado: pix.estado,
      vendaId: pix.vendaId
    } : null,
    gate: { process: gateProcess, user: gateUser, allowlist: OPERACOES_REAIS_PERMITIDAS.slice() },
    componentes: {
      vspagueClient: null,
      confs,
      dlls,
      pinpadDb
    },
    venda,
    pendentes,
    checks,
    prontoParaPoManual: Object.values(checks).every(Boolean),
    cobrancaIniciadaPeloCursor: false,
    txStart: false
  };

  fs.writeFileSync(path.join(__dirname, 'EVIDENCIA-PRECHECK.json'), JSON.stringify(out, null, 2));
  console.log(JSON.stringify({
    prontoParaPoManual: out.prontoParaPoManual,
    checks,
    sessaoId: out.sessao.id,
    permitId: out.permit && out.permit.permitId,
    consumidoEm: out.permit && out.permit.consumidoEm,
    gateOff: checks.gateOff
  }, null, 2));
}

main().catch((error) => {
  console.error(JSON.stringify({ ok: false, erro: String(error && error.message || error) }, null, 2));
  process.exit(1);
});
