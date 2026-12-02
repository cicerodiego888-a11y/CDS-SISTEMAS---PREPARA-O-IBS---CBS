'use strict';

process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';
delete process.env.CDS_TEST_ISOLAR_BANCO;

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const tef28 = require('./backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
tef28.limparCaminhoLedgerDeTeste();

const {
  reativarSessaoHomologacaoTef58
} = require('./backend/services/tef/destaxa/destaxaHomologacaoTef58Reativacao');

const dbPath = path.join('C:/ProgramData/MercantilFiscal/dados', 'mercadao.db');

const preSnap = tef28.inspecionarSessaoTef28();
const db = new DatabaseSync(dbPath, { readOnly: true });
const venda99 = db.prepare(`
  SELECT id, status, status_pagamento, cancelada, tef_transacao_id FROM vendas WHERE id = 99
`).get();
db.close();

const out = reativarSessaoHomologacaoTef58({
  confirmacao_operador: true,
  frase_confirmacao: tef28.FRASE_CONFIRMACAO_ATIVACAO,
  encerrar_sessao_anterior: true,
  motivo_encerramento: 'TEF58_REATIVACAO_CREDITO_POS_TEF57',
  usuarioNome: 'homologacao-tef58',
  operador: 'Operador Homologação CDS — TEF-58'
});

const posSnap = tef28.inspecionarSessaoTef28();
const credito = posSnap.sessao.slots['TEF27-CREDITO'];

const relatorio = {
  geradoEm: new Date().toISOString(),
  sprint: 'TEF-58',
  gate: process.env.DESTAXA_REAL_TRANSACTION_ENABLED,
  pre: {
    sessaoId: preSnap.sessao && preSnap.sessao.id,
    sessaoStatus: preSnap.sessao && preSnap.sessao.status,
    credito: preSnap.sessao && preSnap.sessao.slots && {
      estado: preSnap.sessao.slots['TEF27-CREDITO'].estado,
      vendaId: preSnap.sessao.slots['TEF27-CREDITO'].vendaId,
      permit: preSnap.sessao.slots['TEF27-CREDITO'].fases.PAGAMENTO
    },
    venda99
  },
  resultado: out,
  pos: {
    sessao: { id: posSnap.sessao.id, status: posSnap.sessao.status },
    credito: {
      estado: credito.estado,
      vendaId: credito.vendaId,
      permitId: credito.fases.PAGAMENTO.permitId,
      permitStatus: credito.fases.PAGAMENTO.status
    },
    debito: {
      estado: posSnap.sessao.slots['TEF27-DEBITO'].estado,
      vendaId: posSnap.sessao.slots['TEF27-DEBITO'].vendaId,
      permitStatus: posSnap.sessao.slots['TEF27-DEBITO'].fases.PAGAMENTO.status
    },
    pix: {
      estado: posSnap.sessao.slots['TEF27-PIX'].estado,
      permitStatus: posSnap.sessao.slots['TEF27-PIX'].fases.PAGAMENTO.status
    },
    idsProibidos: tef28.IDS_PROIBIDOS
  },
  transactionAttempted: false,
  vendaCriada: false
};

const dir = path.join(__dirname, 'docs', 'homologacao', 'tef', 'SPRINT-TEF-58');
fs.mkdirSync(dir, { recursive: true });
const file = path.join(dir, 'EXEC-REATIVACAO-SESSAO.json');
fs.writeFileSync(file, JSON.stringify(relatorio, null, 2), 'utf8');
console.log(JSON.stringify(relatorio, null, 2));
console.log('GRAVADO', file);
if (!out.ok) process.exit(1);
