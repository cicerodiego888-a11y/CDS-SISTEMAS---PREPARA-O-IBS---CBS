'use strict';

/**
 * Execução TEF-57 — cancela venda 99 via cancelarVendaAguardandoTefInterno
 * e libera ledger via liberarCreditoSemTxTef57.
 */
process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';
delete process.env.CDS_TEST_ISOLAR_BANCO;
delete process.env.NODE_ENV;

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const tef28 = require('./backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
tef28.limparCaminhoLedgerDeTeste();

const {
  cancelarVendaAguardandoTefInterno
} = require('./backend/services/vendas/VendaAguardandoTefService');
const {
  executarEncerramentoTef57,
  FRASE_LIBERACAO,
  PERMIT_ALVO
} = require('./backend/services/tef/destaxa/destaxaHomologacaoTef57Encerramento');

const dbPath = path.join('C:/ProgramData/MercantilFiscal/dados', 'mercadao.db');

async function main() {
  const preSnap = tef28.inspecionarSessaoTef28();
  const preCredito = preSnap.sessao.slots['TEF27-CREDITO'];
  const db = new DatabaseSync(dbPath, { readOnly: true });
  const preVenda = db.prepare(`
    SELECT id, status, status_pagamento, cancelada, tef_transacao_id FROM vendas WHERE id = 99
  `).get();
  db.close();

  console.log('PRE', JSON.stringify({
    dbPath,
    preVenda,
    credito: {
      estado: preCredito.estado,
      vendaId: preCredito.vendaId,
      permitId: preCredito.fases.PAGAMENTO.permitId,
      permitStatus: preCredito.fases.PAGAMENTO.status
    }
  }, null, 2));

  const out = await executarEncerramentoTef57({
    venda_id: 99,
    confirmacao_liberacao: FRASE_LIBERACAO,
    confirmacao_explicita_operador: true,
    evidencia_sem_tx_financeira: true,
    operador: 'Operador Homologação CDS — TEF-57',
    motivo: 'TEF-57: abandonar venda 99 sem TX; revogar permit ISSUED; liberar slot crédito',
    permit_id: PERMIT_ALVO
  }, {
    cancelarVenda: cancelarVendaAguardandoTefInterno
  });

  const db2 = new DatabaseSync(dbPath, { readOnly: true });
  const posVenda = db2.prepare(`
    SELECT id, status, status_pagamento, cancelada, tef_transacao_id, data_cancelamento
    FROM vendas WHERE id = 99
  `).get();
  const tefs = db2.prepare(`SELECT id FROM tef_transacoes WHERE venda_id = 99`).all();
  db2.close();

  const posSnap = tef28.inspecionarSessaoTef28();
  const relatorio = {
    geradoEm: new Date().toISOString(),
    sprint: 'TEF-57',
    gate: process.env.DESTAXA_REAL_TRANSACTION_ENABLED,
    resultado: out,
    pos: {
      venda99: posVenda,
      tefs99: tefs,
      sessao: { id: posSnap.sessao.id, status: posSnap.sessao.status },
      credito: posSnap.sessao.slots['TEF27-CREDITO'],
      debito: {
        estado: posSnap.sessao.slots['TEF27-DEBITO'].estado,
        vendaId: posSnap.sessao.slots['TEF27-DEBITO'].vendaId
      },
      pix: {
        estado: posSnap.sessao.slots['TEF27-PIX'].estado,
        vendaId: posSnap.sessao.slots['TEF27-PIX'].vendaId
      }
    }
  };

  const dir = path.join(__dirname, 'docs', 'homologacao', 'tef', 'SPRINT-TEF-57');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'EXEC-LIBERACAO-VENDA99.json');
  fs.writeFileSync(file, JSON.stringify(relatorio, null, 2), 'utf8');
  console.log(JSON.stringify(relatorio, null, 2));
  console.log('GRAVADO', file);
  if (!out.ok) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
