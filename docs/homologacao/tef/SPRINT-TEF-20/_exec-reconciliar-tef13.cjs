'use strict';

/**
 * GO homologação: reconciliação oficial TEF-13.
 * Mesmo caminho de POST /api/tef/transacao/13/reconciliar
 * → tefPendenciasService.reconciliarExplicita
 *
 * financialState = INEXISTENT (NÃO COBRADA / não houve cobrança).
 * Não inventa CANCELLED. Não faz UPDATE direto.
 */

const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = path.resolve(__dirname, '../../../..');
process.chdir(ROOT);
delete process.env.CDS_TEST_ISOLAR_BANCO;
delete process.env.NODE_ENV;

const outDir = path.join(ROOT, 'docs/homologacao/tef/SPRINT-TEF-20');
const OBSERVACAO = [
  'GO autorizado homologação: classificação NÃO COBRADA / NÃO HOUVE COBRANÇA',
  'confirmada pelo responsável pela homologação.',
  'TEF-13 / venda 83 cancelada; R$ 1,00 débito 2026-12-01 ~11:58-12:01 BRT;',
  'Client 78; sem NSU/autorização local; financialState=INEXISTENT.',
  'Sem nova cobrança. Sprint TEF-20.'
].join(' ');

async function snapshotReadonly() {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync('C:/ProgramData/MercantilFiscal/dados/mercadao.db', { readOnly: true });
  const tef = db.prepare(`
    SELECT id, venda_id, status, nsu, autorizacao,
           length(idempotency_key) AS idem_len, length(payload_retorno) AS payload_len
    FROM tef_transacoes WHERE id = 13
  `).get();
  const pend = db.prepare(
    `SELECT id, status FROM tef_transacoes WHERE lower(status)='pendente'`
  ).all();
  const venda = db.prepare(
    `SELECT id, status, status_pagamento, cancelada FROM vendas WHERE id = 83`
  ).get();
  db.close();
  return { tef, pend, venda, bloqueio: pend.length > 0 };
}

async function main() {
  const antes = await snapshotReadonly();

  const contrato = {
    endpoint: 'POST /api/tef/transacao/13/reconciliar',
    payload: {
      financialState: 'INEXISTENT',
      confirmacao_explicita: true,
      observacao: OBSERVACAO
    },
    usuarioSimulado: 'homologacao-po',
    nota: [
      'INEXISTENT = NÃO COBRADA no contrato FINANCIAL_STATES / ESTADOS_FINANCEIROS_RECONCILIACAO.',
      'STATUS_POR_RECONCILIACAO do reconciliarResultadoTardio: só SUCCESS/DENIED/CANCELLED.',
      'Path admin INEXISTENT (51.27) é só id=1 — não aplicável.',
      'API HTTP local indisponível; invocação = mesmo serviço do endpoint.'
    ]
  };

  let resultado = null;
  let erro = null;

  try {
    const tefManager = require(path.join(ROOT, 'backend/services/tef/TefManager'));
    const tefPendenciasService = require(path.join(ROOT, 'backend/services/tef/tefPendenciasService'));

    if (typeof tefManager.recarregarPendencias === 'function') {
      await tefManager.recarregarPendencias();
    } else if (typeof tefManager.garantirRecuperacao === 'function') {
      await tefManager.garantirRecuperacao();
    }

    const trava = typeof tefManager.listarTravasPendencias === 'function'
      ? tefManager.listarTravasPendencias()
      : null;

    resultado = {
      travaAntes: trava,
      resposta: await tefPendenciasService.reconciliarExplicita({
        transacaoId: 13,
        financialState: 'INEXISTENT',
        usuario: 'homologacao-po',
        observacao: OBSERVACAO,
        confirmacao_explicita: true
      })
    };
  } catch (e) {
    erro = {
      code: e.code || e.codigo || null,
      message: e.message || String(e),
      stack: String(e.stack || '').split('\n').slice(0, 8)
    };
  }

  const depois = await snapshotReadonly();

  const liberado = depois.bloqueio === false
    && depois.tef
    && String(depois.tef.status).toLowerCase() !== 'pendente';

  const out = {
    geradoEm: new Date().toISOString(),
    contrato,
    antes,
    resultado,
    erro,
    depois,
    veredito: liberado ? 'LIBERADO PARA NOVA CRT MANUAL' : 'AINDA BLOQUEADO',
    motivo: liberado
      ? 'TEF-13 saiu de pendente; exclusividade liberada; venda 83 permanece cancelada.'
      : (erro
        ? `Reconciliação oficial recusada: ${erro.code || 'SEM_CODIGO'} — ${erro.message}`
        : 'TEF-13 ainda pendente após tentativa.')
  };

  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, 'EXEC-RECONCILIAR-TEF13.json');
  fs.writeFileSync(outPath, JSON.stringify(out, null, 2), 'utf8');
  console.log(JSON.stringify({
    out: outPath,
    veredito: out.veredito,
    motivo: out.motivo,
    erro: out.erro,
    tefDepois: out.depois.tef,
    pendentes: out.depois.pend
  }, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
