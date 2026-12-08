'use strict';

/**
 * DESTAXA-TESTES-04 — pós-check READ-ONLY (sem Host / sem TX).
 * Replica a query de listarTransacoesPendentes e o critério de blockedIdentities
 * (linhas pendentes → identidades bloqueadas no bootstrap).
 */

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const DB_PATH = path.join('C:/ProgramData/MercantilFiscal/dados', 'mercadao.db');
const OUT = path.join(__dirname, 'EVIDENCIA-POSCHECK.json');

function main() {
  const db = new DatabaseSync(DB_PATH, { readOnly: true });
  try {
    const tef20 = db.prepare(`
      SELECT id, status, tipo, valor, venda_id, nsu, autorizacao, provedor,
             codigo_transacao, idempotency_key,
             length(coalesce(comprovante_cliente,'')) AS via1_len,
             length(coalesce(comprovante_estabelecimento,'')) AS via2_len,
             length(coalesce(payload_retorno,'')) AS payload_len,
             mensagem_resposta, criado_em, atualizado_em
      FROM tef_transacoes WHERE id = 20
    `).get();

    // Espelho de tefRepository.consultarPendentes / listarTransacoesPendentes
    const listarTransacoesPendentes = db.prepare(`
      SELECT id, status, provedor, tipo, valor, venda_id, idempotency_key,
             codigo_transacao, criado_em, atualizado_em
      FROM tef_transacoes
      WHERE status = 'pendente'
      ORDER BY id ASC
    `).all();

    // Critério diagnóstico de blockedIdentities (TefManager bootstrap):
    // identidades bloqueadas = linhas pendentes elegíveis a bloqueio.
    // Sem Host: se não há pendentes, id=20 não integra blockedIdentities.
    const blockedIdentitiesDiagnostico = listarTransacoesPendentes.map((linha) => ({
      transactionId: String(linha.id),
      operation_id: linha.codigo_transacao || null,
      idempotency_key: linha.idempotency_key || null,
      status: 'pendente',
      financialState: 'UNKNOWN'
    }));

    const logAuditoria = db.prepare(`
      SELECT id, tipo, mensagem, hash_integridade, criado_em, payload
      FROM tef_logs
      WHERE transacao_id = 20
        AND tipo = 'RECONCILIACAO_ADMINISTRATIVA_INEXISTENTE'
      ORDER BY id DESC
      LIMIT 1
    `).get();

    const tef19 = db.prepare(`
      SELECT id, status, venda_id FROM tef_transacoes WHERE id = 19
    `).get();

    const contagens = {
      pendentes: listarTransacoesPendentes.length,
      totalTef: db.prepare('SELECT COUNT(*) AS n FROM tef_transacoes').get().n,
      logs20: db.prepare('SELECT COUNT(*) AS n FROM tef_logs WHERE transacao_id = 20').get().n
    };

    const out = {
      geradoEm: new Date().toISOString(),
      sprint: 'DESTAXA-TESTES-04',
      readOnly: true,
      hostIniciado: false,
      dllChamada: false,
      dbPath: DB_PATH,
      tef20,
      listarTransacoesPendentes,
      blockedIdentitiesDiagnostico,
      logAuditoria: logAuditoria
        ? {
            id: logAuditoria.id,
            tipo: logAuditoria.tipo,
            mensagem: logAuditoria.mensagem,
            hash_integridade: logAuditoria.hash_integridade,
            criado_em: logAuditoria.criado_em,
            payload: JSON.parse(logAuditoria.payload)
          }
        : null,
      tef19,
      contagens,
      verificacoes: {
        statusNaoRealizada: tef20 && tef20.status === 'nao_realizada',
        nsuAusente: tef20 && tef20.nsu == null,
        autorizacaoAusente: tef20 && tef20.autorizacao == null,
        viasAusentes: tef20 && tef20.via1_len === 0 && tef20.via2_len === 0,
        listarPendentesSem20: !listarTransacoesPendentes.some((r) => Number(r.id) === 20),
        blockedIdentitiesSem20: !blockedIdentitiesDiagnostico.some(
          (i) => String(i.transactionId) === '20'
        ),
        auditoriaPresente: Boolean(logAuditoria),
        tef19Intocado: tef19 && tef19.status === 'erro' && Number(tef19.venda_id) === 105,
        financialStateInexistent:
          logAuditoria
          && JSON.parse(logAuditoria.payload).financialState === 'INEXISTENT'
      }
    };

    fs.writeFileSync(OUT, JSON.stringify(out, null, 2), 'utf8');
    console.log(JSON.stringify(out, null, 2));

    const falhas = Object.entries(out.verificacoes).filter(([, v]) => v !== true);
    if (falhas.length) {
      console.error('FALHAS:', falhas.map(([k]) => k).join(', '));
      process.exitCode = 2;
    }
  } finally {
    db.close();
  }
}

main();
