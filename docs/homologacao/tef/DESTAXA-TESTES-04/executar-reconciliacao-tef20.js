'use strict';

/**
 * DESTAXA-TESTES-04 — execução controlada no banco oficial.
 * Somente id=20. Sem Host/DLL/PIX/débito/crédito/EST/FINALIZE/permits.
 *
 * node docs/homologacao/tef/DESTAXA-TESTES-04/executar-reconciliacao-tef20.js
 */

process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';
delete process.env.CDS_TEST_ISOLAR_BANCO;

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const {
  OPERACAO_AUTORIZADA_TEF20,
  FRASE_RECONCILIACAO,
  RELATORIO_TESTES_03,
  reconciliarAdministrativamenteTef20Inexistente,
  persistirTef20SqliteSync,
  TIPO_LOG
} = require('../../../../backend/services/tef/tefReconciliacaoAdministrativaTef20');

const DB_PATH = path.join('C:/ProgramData/MercantilFiscal/dados', 'mercadao.db');
const OUT_DIR = __dirname;

function snapshotReadonly() {
  const db = new DatabaseSync(DB_PATH, { readOnly: true });
  try {
    const tef20 = db.prepare(`
      SELECT id, status, tipo, valor, venda_id, nsu, autorizacao, provedor,
             codigo_transacao, idempotency_key, codigo_resposta, mensagem_resposta,
             length(coalesce(comprovante_cliente,'')) AS via1_len,
             length(coalesce(comprovante_estabelecimento,'')) AS via2_len,
             length(coalesce(payload_retorno,'')) AS payload_len,
             criado_em, atualizado_em
      FROM tef_transacoes WHERE id = 20
    `).get();
    const pendentes = db.prepare(`
      SELECT id, status, tipo FROM tef_transacoes WHERE status = 'pendente' ORDER BY id
    `).all();
    const logs20 = db.prepare(`
      SELECT id, tipo, mensagem, criado_em,
             substr(coalesce(payload,''),1,400) AS payload_head
      FROM tef_logs WHERE transacao_id = 20 ORDER BY id
    `).all();
    const tef19 = db.prepare(`
      SELECT id, status, venda_id FROM tef_transacoes WHERE id = 19
    `).get();
    return { tef20, pendentes, logs20, tef19 };
  } finally {
    db.close();
  }
}

function main() {
  const pre = snapshotReadonly();
  fs.writeFileSync(
    path.join(OUT_DIR, 'EVIDENCIA-PRE.json'),
    JSON.stringify({ geradoEm: new Date().toISOString(), pre }, null, 2),
    'utf8'
  );

  if (!pre.tef20) {
    throw new Error('TEF 20 ausente no banco oficial');
  }
  if (pre.tef20.status === 'nao_realizada') {
    const pos = snapshotReadonly();
    const out = {
      ok: true,
      idempotente: true,
      mensagem: 'TEF 20 já estava nao_realizada — nenhuma escrita nesta execução',
      pre,
      pos
    };
    fs.writeFileSync(path.join(OUT_DIR, 'EVIDENCIA-POS.json'), JSON.stringify(out, null, 2), 'utf8');
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  const db = new DatabaseSync(DB_PATH);
  let resultado;
  try {
    const linha = db.prepare(`
      SELECT id, venda_id, tipo, valor, status, nsu, autorizacao, provedor,
             idempotency_key, codigo_transacao, mensagem_resposta, codigo_resposta,
             comprovante_cliente, comprovante_estabelecimento,
             criado_em, atualizado_em
      FROM tef_transacoes WHERE id = ?
    `).get(OPERACAO_AUTORIZADA_TEF20.id);

    resultado = reconciliarAdministrativamenteTef20Inexistente({
      linha,
      pedido: {
        transacaoId: 20,
        operador: 'Product Owner — CDS (DESTAXA-TESTES-04)',
        observacao:
          'Reconciliação administrativa exclusiva TEF 20: smoke1 órfã sem NSU/autorização/vias; '
          + 'classificação INEXISTENT conforme DESTAXA-TESTES-03; fail-closed preservado; '
          + 'sem Host/DLL/permits/slots; vendas e ledger TEF-28 intocados.',
        confirmacaoExplicitaPo: true,
        confirmacao_reconciliacao: FRASE_RECONCILIACAO,
        referenciaRelatorioTestes03: RELATORIO_TESTES_03
      },
      persistir: (ctx) => persistirTef20SqliteSync(db, ctx)
    });
  } finally {
    try { db.close(); } catch (_) { /* ignore */ }
  }

  const pos = snapshotReadonly();
  const evidencia = {
    geradoEm: new Date().toISOString(),
    sprint: 'DESTAXA-TESTES-04',
    dbPath: DB_PATH,
    frase: FRASE_RECONCILIACAO,
    dll_chamada: false,
    transactionAttempted: false,
    hostIniciado: false,
    permitsLiberados: false,
    resultado,
    pre,
    pos,
    posCondicoes: {
      statusNaoRealizada: pos.tef20 && pos.tef20.status === 'nao_realizada',
      auditoriaPresente: (pos.logs20 || []).some((l) => l.tipo === TIPO_LOG),
      pendentesSem20: !(pos.pendentes || []).some((p) => Number(p.id) === 20),
      tef19Intocado: pos.tef19 && pos.tef19.status === pre.tef19.status,
      nsuNull: pos.tef20 && pos.tef20.nsu == null,
      autorizacaoNull: pos.tef20 && pos.tef20.autorizacao == null
    }
  };

  fs.writeFileSync(
    path.join(OUT_DIR, 'EVIDENCIA-POS.json'),
    JSON.stringify(evidencia, null, 2),
    'utf8'
  );
  console.log(JSON.stringify(evidencia, null, 2));

  if (!evidencia.posCondicoes.statusNaoRealizada
      || !evidencia.posCondicoes.auditoriaPresente
      || !evidencia.posCondicoes.pendentesSem20) {
    process.exitCode = 2;
  }
}

main();
