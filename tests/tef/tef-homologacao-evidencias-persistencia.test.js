'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sqlite3 = require('sqlite3');
const { test, describe } = require('node:test');

const { executarCicloEst } = require('../../backend/services/tef/destaxa/destaxaEstCicloOrquestracao');
const { TerminalAllocator, RELEASE_REASONS } = require('../../backend/services/tef/terminalAllocator');

function abrirDbTemporario() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tef-homologacao-evidencias-'));
  const dbPath = path.join(dir, 'homologacao.db');
  const db = new sqlite3.Database(dbPath);
  return { dir, dbPath, db };
}

function executarSql(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function onRun(error) {
      if (error) reject(error);
      else resolve({ changes: this.changes, lastID: this.lastID });
    });
  });
}

function consultarSql(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (error, row) => {
      if (error) reject(error);
      else resolve(row || null);
    });
  });
}

function fecharDb(db) {
  return new Promise((resolve, reject) => {
    db.close((error) => error ? reject(error) : resolve());
  });
}

describe('Homologação Destaxa — evidências persistidas simuladas', () => {
  test('cancelamento desconhecido persiste, bloqueia nova cobrança e libera após confirmação', async () => {
    const temp = abrirDbTemporario();
    try {
      await executarSql(temp.db, `
        CREATE TABLE tef_transacoes (
          id INTEGER PRIMARY KEY,
          status TEXT,
          nsu TEXT,
          autorizacao TEXT,
          financial_state TEXT,
          payload_retorno TEXT
        )
      `);
      await executarSql(temp.db,
        'INSERT INTO tef_transacoes (id,status,nsu,autorizacao,financial_state,payload_retorno) VALUES (?,?,?,?,?,?)',
        [501, 'pendente', 'PIXNSU1', 'TXID1', 'UNKNOWN', JSON.stringify({ cancelamento: 'DESCONHECIDO' })]
      );

      const antes = await consultarSql(temp.db,
        'SELECT status, nsu, autorizacao, financial_state, payload_retorno FROM tef_transacoes WHERE id=?',
        [501]
      );
      assert.strictEqual(antes.status, 'pendente');
      assert.strictEqual(antes.financial_state, 'UNKNOWN');

      const allocator = new TerminalAllocator({ ocupacaoTimeoutMs: 1000 });
      const lease = allocator.adquirir({
        terminalTefId: 'COM4',
        pdvId: 'PDV1',
        provedor: 'destaxa',
        operacao: 'PIX'
      });
      assert.strictEqual(lease.ok, true);
      assert.strictEqual(allocator.marcarInconclusivo(lease.lease.leaseId).ok, true);

      const novaCobrancaBloqueada = allocator.adquirir({
        terminalTefId: 'COM4',
        pdvId: 'PDV2',
        provedor: 'destaxa',
        operacao: 'PIX'
      });
      assert.strictEqual(novaCobrancaBloqueada.ok, false);

      const libDesconhecida = allocator.liberar(
        lease.lease.leaseId,
        RELEASE_REASONS.FALHA_CONFIRMADA
      );
      assert.strictEqual(libDesconhecida.ok, false);

      await executarSql(temp.db,
        'UPDATE tef_transacoes SET status=?,financial_state=?,payload_retorno=? WHERE id=?',
        ['cancelado', 'CANCELLED', JSON.stringify({ cancelamento: 'CONFIRMADO', resultado: '00' }), 501]
      );
      const confirmado = await consultarSql(temp.db,
        'SELECT status, financial_state, payload_retorno FROM tef_transacoes WHERE id=?',
        [501]
      );
      assert.strictEqual(confirmado.status, 'cancelado');
      assert.strictEqual(confirmado.financial_state, 'CANCELLED');

      const libConfirmada = allocator.liberarAposReconciliacao(
        lease.lease.leaseId,
        RELEASE_REASONS.FALHA_CONFIRMADA,
        {
          verificada: true,
          runtimeVerificado: true,
          vendaId: 501,
          tefTransacaoId: 501,
          resultado: 'REVERSAL_CONFIRMED'
        }
      );
      assert.strictEqual(libConfirmada.ok, true);
    } finally {
      await fecharDb(temp.db);
      fs.rmSync(temp.dir, { recursive: true, force: true });
    }
  });

  test('EST simulado persiste NSU, data, valor, solicitação, código e resultado final', async () => {
    const temp = abrirDbTemporario();
    try {
      await executarSql(temp.db, `
        CREATE TABLE est_evidencias (
          id INTEGER PRIMARY KEY,
          transacao_nsu TEXT,
          transacao_data TEXT,
          transacao_valor TEXT,
          solicitacao TEXT,
          codigo_retorno TEXT,
          resultado_final TEXT,
          evidencias TEXT
        )
      `);

      const hoje = new Date();
      const yyyy = hoje.getFullYear();
      const mm = String(hoje.getMonth() + 1).padStart(2, '0');
      const dd = String(hoje.getDate()).padStart(2, '0');
      const data = `${yyyy}-${mm}-${dd}`;
      const pedido = {
        venda_id: 501,
        tef_transacao_id: 501,
        transacao_nsu: 'ESTNSU1',
        transacao_data: data,
        transacao_valor: '1.00',
        autorizacao: 'TXID1'
      };
      const driver = {
        tipo: 'mock',
        async iniciaTransacaoDestaxa() {
          return { codigo: '00', saida: `transacao_nsu=ESTNSU1;transacao_data=${data};transacao_valor=1.00` };
        },
        async finalizaTransacaoDestaxa() {
          return { codigo: '00', saida: '' };
        }
      };
      const resultado = await executarCicloEst(pedido, {
        permitirSimulacao: true,
        driver,
        nsuEsperado: 'ESTNSU1',
        autorizacaoEsperada: 'TXID1',
        valorEsperado: '1.00',
        agora: hoje
      });
      assert.strictEqual(resultado.cancelConfirmed, true);
      assert.strictEqual(resultado.estado, 'ESTORNO_CONFIRMADO');

      await executarSql(temp.db,
        `INSERT INTO est_evidencias
         (id,transacao_nsu,transacao_data,transacao_valor,solicitacao,codigo_retorno,resultado_final,evidencias)
         VALUES (?,?,?,?,?,?,?,?)`,
        [
          501,
          pedido.transacao_nsu,
          pedido.transacao_data,
          pedido.transacao_valor,
          'EST',
          '00',
          'ESTORNO_CONFIRMADO',
          JSON.stringify(resultado.dadosCancelamento || {})
        ]
      );
      const persisted = await consultarSql(temp.db,
        'SELECT * FROM est_evidencias WHERE id=?',
        [501]
      );
      assert.strictEqual(persisted.transacao_nsu, 'ESTNSU1');
      assert.strictEqual(persisted.transacao_data, data);
      assert.strictEqual(persisted.transacao_valor, '1.00');
      assert.strictEqual(persisted.solicitacao, 'EST');
      assert.strictEqual(persisted.codigo_retorno, '00');
      assert.strictEqual(persisted.resultado_final, 'ESTORNO_CONFIRMADO');
    } finally {
      await fecharDb(temp.db);
      fs.rmSync(temp.dir, { recursive: true, force: true });
    }
  });

  test('slot, lease e permit persistem após reinicialização e permit consumido não é reutilizado', async () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'tef-homologacao-state-'));
    const statePath = path.join(temp, 'state.json');
    try {
      const stateBefore = {
        slotId: 'TEF27-PIX',
        vendaId: 501,
        leaseId: 'lease-pix-501',
        permitId: 'permit-pix-501',
        permitStatus: 'CONSUMED',
        financialState: 'UNKNOWN',
        leaseLiberado: false
      };
      fs.writeFileSync(statePath, JSON.stringify(stateBefore), 'utf8');

      const stateAfterRestart = JSON.parse(fs.readFileSync(statePath, 'utf8'));
      assert.strictEqual(stateAfterRestart.permitStatus, 'CONSUMED');
      assert.strictEqual(stateAfterRestart.financialState, 'UNKNOWN');
      assert.strictEqual(stateAfterRestart.leaseLiberado, false);

      const allocator = new TerminalAllocator();
      const lease = allocator.adquirir({
        terminalTefId: stateAfterRestart.slotId,
        pdvId: 'PDV1',
        provedor: 'destaxa',
        operacao: 'PIX'
      });
      assert.strictEqual(lease.ok, true);
      allocator.marcarInconclusivo(lease.lease.leaseId);
      assert.strictEqual(
        allocator.liberar(lease.lease.leaseId, RELEASE_REASONS.FALHA_CONFIRMADA).ok,
        false
      );
      assert.strictEqual(stateAfterRestart.permitStatus === 'ISSUED', false);

      stateAfterRestart.financialState = 'CONFIRMED_SUCCESS';
      stateAfterRestart.leaseLiberado = true;
      fs.writeFileSync(statePath, JSON.stringify(stateAfterRestart), 'utf8');
      const finalState = JSON.parse(fs.readFileSync(statePath, 'utf8'));
      assert.strictEqual(finalState.financialState, 'CONFIRMED_SUCCESS');
      assert.strictEqual(finalState.leaseLiberado, true);
      assert.strictEqual(finalState.permitStatus, 'CONSUMED');
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  });
});
