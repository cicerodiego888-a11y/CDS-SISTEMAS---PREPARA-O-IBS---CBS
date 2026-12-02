'use strict';

/**
 * Execução administrativa TEF-54 (autorizada pelo operador).
 * Sem TX_START / pagamento / EST / SEFAZ / gate ON.
 */
process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';

const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const fs = require('fs');

const {
  executarEncerramentoAdministrativoTef54,
  OPERACAO_AUTORIZADA_TEF54,
  FRASE_ENCERRAMENTO
} = require('./backend/services/tef/destaxa/destaxaHomologacaoTef54Encerramento');
const {
  persistirTef54SqliteSync
} = require('./backend/services/tef/tefReconciliacaoAdministrativaTef54');
const tef28 = require('./backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');

const dbPath = process.env.CDS_DB_PATH
  || path.join('C:/ProgramData/MercantilFiscal/dados', 'mercadao.db');

const pedido = {
  transacaoId: 17,
  operador: 'Operador Homologação CDS — autorização explícita TEF-54',
  observacao:
    'TEF-54: encerrar tentativa crédito TEF-17 / venda 97. Evidência V$PagueClient Destaxa: '
    + 'timeout aguardando resposta da aplicação comercial; mensagem '
    + '"Transação cancelada pela Aplicação Comercial"; resposta 78; sem senha/NSU/autorização. '
    + 'Classificar INEXISTENT/nao_realizada e liberar homologação com permit crédito novo.',
  confirmacao_encerramento: FRASE_ENCERRAMENTO,
  confirmacao_explicita_operador: true,
  evidencia_destaxa_78: true,
  evidencia_sem_autorizacao_financeira: true,
  referencia_log_destaxa:
    'V$PagueClient Destaxa — crédito R$1,00: Timeout aguardando resposta da aplicação comercial; '
    + 'Transação cancelada pela Aplicação Comercial; resposta 78; sem senha/NSU/autorização.',
  reemitir_permit_credito: true
};

const db = new DatabaseSync(dbPath);
try {
  const linha = db.prepare(`
    SELECT id, venda_id, tipo, valor, status, nsu, autorizacao, provedor,
           idempotency_key, codigo_transacao, mensagem_resposta,
           criado_em, atualizado_em
    FROM tef_transacoes WHERE id = ?
  `).get(OPERACAO_AUTORIZADA_TEF54.id);
  const venda97 = db.prepare(`
    SELECT id, status, status_pagamento, tef_transacao_id, total
    FROM vendas WHERE id = ?
  `).get(OPERACAO_AUTORIZADA_TEF54.vendaId);

  console.log('PRE', JSON.stringify({ linha, venda97, ledger: tef28.obterCaminhoLedger() }, null, 2));

  const out = executarEncerramentoAdministrativoTef54(pedido, {
    linhaTef17: linha,
    venda97,
    persistirTef: (args) => persistirTef54SqliteSync(db, args)
  });

  const linhaPos = db.prepare(`
    SELECT id, venda_id, status, nsu, autorizacao, codigo_resposta, mensagem_resposta
    FROM tef_transacoes WHERE id = 17
  `).get();
  const vendaPos = db.prepare(`
    SELECT id, status, status_pagamento, tef_transacao_id FROM vendas WHERE id = 97
  `).get();
  const logsNovos = db.prepare(`
    SELECT id, tipo, mensagem, criado_em FROM tef_logs
    WHERE transacao_id = 17 ORDER BY id DESC LIMIT 5
  `).all();
  const snap = tef28.inspecionarSessaoTef28();
  const credito = snap.sessao && snap.sessao.slots
    ? snap.sessao.slots['TEF27-CREDITO']
    : null;

  const relatorio = {
    geradoEm: new Date().toISOString(),
    sprint: 'TEF-54',
    resultado: out,
    pos: { tef17: linhaPos, venda97: vendaPos, logsRecentes: logsNovos, credito },
    gate: process.env.DESTAXA_REAL_TRANSACTION_ENABLED,
    transactionAttempted: false
  };

  const outPath = path.join(__dirname, 'docs', 'homologacao', 'tef', 'SPRINT-TEF-54');
  fs.mkdirSync(outPath, { recursive: true });
  const file = path.join(outPath, 'EXEC-ENCERRAMENTO-TEF17.json');
  fs.writeFileSync(file, JSON.stringify(relatorio, null, 2), 'utf8');
  console.log('RESULTADO', JSON.stringify(relatorio, null, 2));
  console.log('GRAVADO', file);
} finally {
  db.close();
}
