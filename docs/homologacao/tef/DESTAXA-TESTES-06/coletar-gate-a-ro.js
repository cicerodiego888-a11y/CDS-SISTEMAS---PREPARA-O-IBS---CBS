'use strict';

/**
 * DESTAXA-TESTES-06 Gate A — READ-ONLY.
 * Espelha listarOperacoesExternasParaRecuperacao + pendentes + TEF 19/20.
 */

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const OUT_DIR = __dirname;
const DB_PATH = path.join('C:/ProgramData/MercantilFiscal/dados', 'mercadao.db');

function main() {
  const db = new DatabaseSync(DB_PATH, { readOnly: true });
  try {
    const pendentes = db.prepare(`
      SELECT id, status, provedor, tipo, valor, venda_id, idempotency_key,
             codigo_transacao, length(coalesce(payload_retorno,'')) AS payload_len,
             nsu, autorizacao, criado_em, atualizado_em
      FROM tef_transacoes
      WHERE status = 'pendente'
      ORDER BY id ASC
    `).all();

    // Espelho de tefRepository.listarOperacoesExternasParaRecuperacao
    // (confirmar SQL exato no código — aqui coletar candidatas típicas)
    const externasSqlRepo = db.prepare(`
      SELECT id, status, provedor, tipo, valor, venda_id, idempotency_key,
             codigo_transacao, payload_retorno, criado_em, atualizado_em,
             nsu, autorizacao
      FROM tef_transacoes
      WHERE status = 'pendente'
         OR (status = 'aprovado' AND venda_id IS NULL)
      ORDER BY id ASC
    `).all().map((row) => ({
      ...row,
      payload_len: row.payload_retorno ? String(row.payload_retorno).length : 0,
      payload_retorno: undefined
    }));

    const tef19 = db.prepare(`
      SELECT id, status, tipo, valor, venda_id, nsu, autorizacao, provedor,
             idempotency_key, codigo_transacao,
             substr(coalesce(mensagem_resposta,''),1,200) AS mensagem_resposta,
             length(coalesce(payload_retorno,'')) AS payload_len,
             criado_em, atualizado_em
      FROM tef_transacoes WHERE id = 19
    `).get();

    const tef20 = db.prepare(`
      SELECT id, status, tipo, valor, venda_id, nsu, autorizacao, provedor,
             idempotency_key, codigo_transacao,
             substr(coalesce(mensagem_resposta,''),1,200) AS mensagem_resposta,
             length(coalesce(payload_retorno,'')) AS payload_len,
             criado_em, atualizado_em
      FROM tef_transacoes WHERE id = 20
    `).get();

    const logs19 = db.prepare(`
      SELECT id, tipo, substr(mensagem,1,160) AS mensagem, criado_em
      FROM tef_logs WHERE transacao_id = 19 ORDER BY id
    `).all();

    let venda105 = null;
    try {
      venda105 = db.prepare(`SELECT id, status, total FROM vendas WHERE id = 105`).get();
    } catch (error) {
      venda105 = { erro: error.message };
    }

    const porStatus = db.prepare(`
      SELECT status, COUNT(*) AS n FROM tef_transacoes GROUP BY status ORDER BY status
    `).all();

    const pinpad = db.prepare(`
      SELECT id, fabricante, modelo, codigo, porta_com, habilitado, ativo, status, ultima_conexao
      FROM tef_pinpads WHERE id = 1
    `).get();

    const blockedIdentitiesDiagnostico = pendentes.map((l) => ({
      transactionId: String(l.id),
      operation_id: l.codigo_transacao || null,
      idempotency_key: l.idempotency_key || null,
      status: 'pendente'
    }));

    // id=19 erro: NÃO é "resolvida" só por status erro — classificar risco residual
    const analiseTef19 = {
      status: tef19 && tef19.status,
      entraEmListarPendentes: false,
      entraEmExternasPendentesOuAprovadoOrfao: false,
      nsu: tef19 && tef19.nsu,
      autorizacao: tef19 && tef19.autorizacao,
      riscoFinanceiroResidual:
        tef19 && tef19.nsu == null && tef19.autorizacao == null
          ? 'SEM_NSU_SEM_AUTH_NO_CDS — não prova ausência de cobrança na Destaxa; status erro ≠ reconciliado'
          : 'COM_IDENTIFICADOR — exige análise',
      bloqueiaBootstrapClassico: false
    };

    const out = {
      geradoEm: new Date().toISOString(),
      sprint: 'DESTAXA-TESTES-06',
      etapa: 'GATE_A',
      readOnly: true,
      dbPath: DB_PATH,
      pendentes,
      externasEspelhoPendentesOuAprovadoOrfao: externasSqlRepo,
      blockedIdentitiesDiagnostico,
      securityStateDiagnostico: blockedIdentitiesDiagnostico.length ? 'BLOCKED' : 'VALIDATED',
      tef19,
      analiseTef19,
      logs19Count: logs19.length,
      logs19Tipos: logs19.map((l) => l.tipo),
      tef20,
      venda105,
      porStatus,
      pinpad
    };

    fs.writeFileSync(
      path.join(OUT_DIR, 'EVIDENCIA-GATE-A-BASE.json'),
      JSON.stringify(out, null, 2),
      'utf8'
    );
    console.log(JSON.stringify(out, null, 2));
  } finally {
    db.close();
  }
}

main();
