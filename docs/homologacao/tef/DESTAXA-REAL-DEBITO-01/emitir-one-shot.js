'use strict';

/**
 * DESTAXA-REAL-DEBITO-01 — emite autorização excepcional one-shot.
 * Gate global permanece OFF. Não executa venda/CRT/DLL.
 */
const fs = require('fs');
const path = require('path');
const {
  emitirAutorizacaoExcepcional,
  descreverPolitica,
  obterCaminhoLedger
} = require('../../../../backend/services/tef/destaxa/destaxaAutorizacaoExcepcional');
const { transacaoRealHabilitada, inspecionarGateFinanceiro } = require('../../../../backend/services/tef/destaxa/destaxaConstantes');

if (transacaoRealHabilitada()) {
  console.error(JSON.stringify({
    ok: false,
    codigo: 'GATE_GLOBAL_ON',
    mensagem: 'Gate global ON — emissão excepcional recusada pela política 51.51'
  }, null, 2));
  process.exitCode = 1;
  process.exit();
}

const out = emitirAutorizacaoExcepcional({
  motivo: 'DESTAXA-REAL-DEBITO-01 PO debito CRT R$1,00 uso unico',
  emitidoPor: 'cursor-homologacao',
  ttlMs: 30 * 60 * 1000
});

const evidencia = {
  registradoEm: new Date().toISOString(),
  sprint: 'DESTAXA-REAL-DEBITO-01',
  gateGlobal: inspecionarGateFinanceiro(),
  politica: descreverPolitica(),
  ledgerPath: obterCaminhoLedger(),
  emissao: out,
  vendaExecutada: false,
  dllChamada: false,
  observacao: 'Gate financeiro efetivo via one-shot excepcional; DESTAXA_REAL_TRANSACTION_ENABLED permanece OFF'
};

const dest = path.join(__dirname, 'EVIDENCIA-GATE-ONE-SHOT-EMITIDO.json');
fs.writeFileSync(dest, JSON.stringify(evidencia, null, 2), 'utf8');
process.stdout.write(JSON.stringify(evidencia, null, 2) + '\n');
