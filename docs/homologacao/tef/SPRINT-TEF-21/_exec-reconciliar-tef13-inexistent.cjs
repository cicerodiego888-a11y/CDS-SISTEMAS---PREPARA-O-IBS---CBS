'use strict';

/**
 * SPRINT-TEF-21 — Execução oficial TEF-13 como INEXISTENT.
 *
 * Mesmo caminho de POST /api/tef/transacao/13/reconciliar
 * → tefPendenciasService.reconciliarExplicita
 *
 * REGRA: não executar sem TEF_ENCRYPTION_KEY (PDV/Electron).
 * Não faz UPDATE direto. Não usa path admin id=1.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../../../..');
process.chdir(ROOT);
delete process.env.CDS_TEST_ISOLAR_BANCO;
delete process.env.NODE_ENV;

const outDir = path.join(ROOT, 'docs/homologacao/tef/SPRINT-TEF-21');
const OBSERVACAO = [
  'GO autorizado homologação (TEF-21): classificação NÃO COBRADA / NÃO HOUVE COBRANÇA',
  'confirmada pelo responsável pela homologação.',
  'TEF-13 / venda 83 cancelada; R$ 1,00 débito 2026-12-01 ~11:58-12:01 BRT;',
  'Client 78; sem NSU/autorização local; financialState=INEXISTENT → status nao_realizada.',
  'Sem nova cobrança. Sem path admin 51.27.'
].join(' ');

function snapshotReadonly() {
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
  const logs = db.prepare(`
    SELECT id, tipo, substr(mensagem,1,120) AS msg
    FROM tef_logs WHERE transacao_id = 13
    ORDER BY id DESC LIMIT 8
  `).all();
  db.close();
  return { tef, pend, venda, logs, bloqueio: pend.length > 0 };
}

async function main() {
  const antes = snapshotReadonly();

  const contrato = {
    endpoint: 'POST /api/tef/transacao/13/reconciliar',
    payload: {
      financialState: 'INEXISTENT',
      confirmacao_explicita: true,
      observacao: OBSERVACAO
    },
    nota: [
      'INEXISTENT → status operacional nao_realizada (STATUS_POR_RECONCILIACAO TEF-21).',
      'Distinto de CANCELLED / CONFIRMED_DENIED / CONFIRMED_SUCCESS.',
      'Exige TEF_ENCRYPTION_KEY provisionada pelo PDV/Electron.',
      'Não usar tefReconciliacaoAdministrativaInexistente (só id=1).'
    ]
  };

  let resultado = null;
  let erro = null;

  if (!process.env.TEF_ENCRYPTION_KEY || !String(process.env.TEF_ENCRYPTION_KEY).trim()) {
    erro = {
      code: 'TEF_CRYPTO_KEY_UNAVAILABLE',
      message: 'Chave TEF indisponível. Execute este fluxo no PDV/Electron autenticado (POST /api/tef/transacao/13/reconciliar).'
    };
  } else {
    try {
      const tefManager = require(path.join(ROOT, 'backend/services/tef/TefManager'));
      const tefPendenciasService = require(path.join(ROOT, 'backend/services/tef/tefPendenciasService'));

      if (typeof tefManager.recarregarPendencias === 'function') {
        await tefManager.recarregarPendencias();
      } else if (typeof tefManager.garantirRecuperacao === 'function') {
        await tefManager.garantirRecuperacao();
      }

      resultado = await tefPendenciasService.reconciliarExplicita({
        transacaoId: 13,
        financialState: 'INEXISTENT',
        usuario: process.env.TEF21_OPERADOR || 'homologacao-po',
        observacao: OBSERVACAO,
        confirmacao_explicita: true
      });
    } catch (e) {
      erro = {
        code: e.code || e.codigo || null,
        message: e.message || String(e),
        stack: String(e.stack || '').split('\n').slice(0, 8)
      };
    }
  }

  const depois = snapshotReadonly();
  const liberado = depois.tef
    && depois.tef.status === 'nao_realizada'
    && depois.bloqueio === false;

  const out = {
    geradoEm: new Date().toISOString(),
    sprint: 'TEF-21',
    contrato,
    chavePresente: Boolean(process.env.TEF_ENCRYPTION_KEY),
    antes,
    resultado,
    erro,
    depois,
    veredito: liberado ? 'LIBERADO PARA NOVA CRT MANUAL' : 'AINDA BLOQUEADO',
    motivo: liberado
      ? 'TEF-13 terminal nao_realizada (INEXISTENT); exclusividade liberada; venda 83 preservada.'
      : (erro
        ? `Reconciliação não concluída: ${erro.code} — ${erro.message}`
        : 'TEF-13 ainda não está em estado terminal nao_realizada.')
  };

  fs.mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, 'EXEC-RECONCILIAR-TEF13-INEXISTENT.json');
  fs.writeFileSync(outFile, JSON.stringify(out, null, 2), 'utf8');
  console.log(JSON.stringify({
    veredito: out.veredito,
    motivo: out.motivo,
    chavePresente: out.chavePresente,
    tef13depois: depois.tef && { id: depois.tef.id, status: depois.tef.status },
    bloqueio: depois.bloqueio,
    outFile
  }, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
