'use strict';

const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DestaxaRealAdapter = require('../../backend/services/tef/adapters/DestaxaRealAdapter');
const tef28 = require('../../backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
const { OPERACOES, REAL_TRANSACTION_ENV } = require('../../backend/services/tef/destaxa/destaxaConstantes');
const { CAMINHOS } = require('../../backend/services/tef/tefPersistenciaObrigatoria');

const ledgerPath = path.join(os.tmpdir(), `tef-debito-venda-divergente-${process.pid}.json`);
const saleBoundToSlot = 900107;
const requestedSale = 900108;

function writeLedger() {
  fs.writeFileSync(ledgerPath, JSON.stringify({
    versao: 1,
    sessao: {
      id: 'debit-mismatch-session',
      status: 'ATIVA',
      expiraEmMs: Date.now() + 60_000,
      slots: {
        'TEF27-DEBITO': {
          slotId: 'TEF27-DEBITO',
          estado: 'PRONTO_PAGAMENTO',
          vendaId: saleBoundToSlot,
          valorCentavos: 100,
          modalidade: 'cartao_debito',
          fases: {
            PAGAMENTO: {
              permitId: 'synthetic-debit-permit',
              status: 'ISSUED',
              operacao: OPERACOES.CRT,
              consumidoEm: null,
              resultado: null
            }
          }
        }
      }
    },
    eventos: []
  }), 'utf8');
}

async function main() {
  const previousGate = process.env[REAL_TRANSACTION_ENV];
  process.env[REAL_TRANSACTION_ENV] = '0';
  tef28.configurarCaminhoLedgerParaTeste(ledgerPath);

  let enableCalls = 0;
  let startCalls = 0;

  try {
    writeLedger();
    const adapter = new DestaxaRealAdapter(
      { provedor: 'destaxa', ambiente: 'homologacao' },
      {
        executionMode: 'in-process',
        bridge: {
          async habilitarTransacaoReal() {
            enableCalls += 1;
            return { sucesso: true };
          },
          async iniciarTransacaoDestaxa() {
            startCalls += 1;
            return { sucesso: true };
          }
        }
      }
    );

    const resultado = await adapter.autorizarPagamento({
      tipo: 'cartao_debito',
      valor: 1,
      venda_id: requestedSale,
      slot_id: 'TEF27-DEBITO',
      confirmacao_manual_operador: true
    }, {
      pronto: true,
      transactionId: 'synthetic-debit-transaction',
      persistenciaConfirmada: true,
      caminho: CAMINHOS.PRODUCAO_TEF_MANAGER,
      contexto: {
        operacao: OPERACOES.CRT,
        camposEntrada: { transacao_valor: '1.00' },
        valorCentavos: 100,
        tipoPdv: 'cartao_debito',
        tef28: {
          slotId: 'TEF27-DEBITO',
          fase: 'PAGAMENTO',
          modalidade: 'cartao_debito',
          vendaId: requestedSale,
          operacao: OPERACOES.CRT,
          valorCentavos: 100
        },
        checks: {}
      }
    });

    assert.equal(resultado.codigo, 'TEF28_VENDA_DIVERGENTE');
    assert.equal(enableCalls, 0);
    assert.equal(startCalls, 0);

    const ledger = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
    const slot = ledger.sessao.slots['TEF27-DEBITO'];
    assert.equal(slot.vendaId, saleBoundToSlot);
    assert.equal(slot.estado, 'PRONTO_PAGAMENTO');
    assert.equal(slot.fases.PAGAMENTO.status, 'ISSUED');
    assert.equal(slot.fases.PAGAMENTO.consumidoEm, null);

    console.log('OK — venda divergente bloqueada antes do bridge; permit preservado.');
  } finally {
    tef28.limparCaminhoLedgerDeTeste();
    if (previousGate == null) delete process.env[REAL_TRANSACTION_ENV];
    else process.env[REAL_TRANSACTION_ENV] = previousGate;
    for (const file of [ledgerPath, `${ledgerPath}.lock`]) {
      if (fs.existsSync(file)) fs.unlinkSync(file);
    }
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
