const assert = require('node:assert/strict');
const { test } = require('node:test');
const repository = require('../../backend/services/tef/tefRepository');

function sqliteError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function criarConexaoFalsa(opcoes = {}) {
  const comandos = [];
  let logId = 0;
  const conexao = {
    comandos,
    run(sql, parametros, callback) {
      if (typeof parametros === 'function') {
        callback = parametros;
        parametros = [];
      }
      const comando = sql.trim().split(/\s+/, 1)[0].toUpperCase();
      comandos.push({ comando, sql, parametros });
      let error = null;
      let changes = 0;
      let lastID;

      if (comando === 'BEGIN' && opcoes.beginError) error = opcoes.beginError;
      else if (comando === 'COMMIT' && opcoes.commitError) error = opcoes.commitError;
      else if (comando === 'ROLLBACK' && opcoes.rollbackError) error = opcoes.rollbackError;
      else if (comando === 'UPDATE') {
        error = opcoes.updateError || null;
        changes = opcoes.updateChanges == null ? 1 : opcoes.updateChanges;
      } else if (comando === 'INSERT' && /INSERT INTO tef_transacoes/i.test(sql)) {
        changes = opcoes.insertChanges == null ? 1 : opcoes.insertChanges;
        lastID = changes ? 42 : undefined;
      } else if (comando === 'INSERT') {
        error = opcoes.logError || null;
        changes = error ? 0 : 1;
        lastID = changes ? ++logId : undefined;
      }

      setImmediate(() => {
        if (error) return callback(error);
        callback.call({ changes, lastID }, null);
      });
    },
    close(callback) {
      comandos.push({ comando: 'CLOSE' });
      setImmediate(() => callback(opcoes.closeError || null));
    }
  };
  return conexao;
}

const evento = {
  tipo: 'TESTE_ATOMICO',
  mensagem: 'Teste de atomicidade',
  payload: { origem: 'unit-test' }
};

test('atualiza o estado e grava a auditoria na mesma transação com CAS', async () => {
  const conexao = criarConexaoFalsa();
  const resultado = await repository.executarTransacaoNaConexao(
    conexao,
    (dbExec) => repository.atualizarTransacaoComLogNaConexao(
      dbExec,
      42,
      { status: 'aprovado' },
      { statusEsperado: 'pendente', payloadEsperado: 'payload-anterior' },
      [evento]
    ),
    { logger() {} }
  );

  assert.deepEqual(conexao.comandos.map((item) => item.comando), [
    'BEGIN', 'UPDATE', 'INSERT', 'COMMIT', 'CLOSE'
  ]);
  assert.match(conexao.comandos[1].sql, /WHERE id = \? AND status = \? AND payload_retorno IS \?/);
  assert.deepEqual(resultado, { changes: 1, logIds: [1] });
});

test('a criação exclusiva e o evento inicial compartilham a transação', async () => {
  const conexao = criarConexaoFalsa();
  const id = await repository.executarTransacaoNaConexao(
    conexao,
    (dbExec) => repository.criarTransacaoExclusivaComLogNaConexao(
      dbExec,
      { tipo: 'credito', valor: 100, payload_retorno: null },
      evento
    ),
    { logger() {} }
  );

  assert.equal(id, 42);
  assert.deepEqual(conexao.comandos.map((item) => item.comando), [
    'BEGIN', 'INSERT', 'INSERT', 'COMMIT', 'CLOSE'
  ]);
});

test('a criação exclusiva duplicada não grava evento inicial', async () => {
  const conexao = criarConexaoFalsa({ insertChanges: 0 });
  const id = await repository.executarTransacaoNaConexao(
    conexao,
    (dbExec) => repository.criarTransacaoExclusivaComLogNaConexao(
      dbExec,
      { tipo: 'credito', valor: 100, payload_retorno: null },
      evento
    ),
    { logger() {} }
  );

  assert.equal(id, null);
  assert.deepEqual(conexao.comandos.map((item) => item.comando), [
    'BEGIN', 'INSERT', 'COMMIT', 'CLOSE'
  ]);
});

test('conflito compare-and-swap reverte sem gravar auditoria', async () => {
  const conexao = criarConexaoFalsa({ updateChanges: 0 });

  await assert.rejects(
    repository.executarTransacaoNaConexao(
      conexao,
      (dbExec) => repository.atualizarTransacaoComLogNaConexao(
        dbExec,
        42,
        { status: 'aprovado' },
        { statusEsperado: 'pendente' },
        [evento]
      ),
      { logger() {} }
    ),
    (error) => error.code === 'TEF_TRANSACAO_CONCORRENTE'
      && error.tefTransactionPhase === 'WORK'
      && error.tefRollbackConfirmed === true
  );

  assert.deepEqual(conexao.comandos.map((item) => item.comando), [
    'BEGIN', 'UPDATE', 'ROLLBACK', 'CLOSE'
  ]);
});

test('falha no COMMIT tenta ROLLBACK e permanece marcada como outcome desconhecido', async () => {
  const conexao = criarConexaoFalsa({
    commitError: sqliteError('commit failed', 'SQLITE_BUSY')
  });

  await assert.rejects(
    repository.executarTransacaoNaConexao(conexao, async () => 'feito', { logger() {} }),
    (error) => error.tefTransactionPhase === 'COMMIT'
      && error.tefTransactionOutcomeUnknown === true
      && error.tefRollbackConfirmed === true
      && error.tefRetryAllowed === false
      && error.tefSqliteContention === 'SQLITE_BUSY'
  );
  assert.deepEqual(conexao.comandos.map((item) => item.comando), [
    'BEGIN', 'COMMIT', 'ROLLBACK', 'CLOSE'
  ]);
});

test('falha ao fechar a conexão não oculta que o COMMIT foi confirmado', async () => {
  const conexao = criarConexaoFalsa({
    closeError: sqliteError('close failed', 'SQLITE_IOERR')
  });

  await assert.rejects(
    repository.executarTransacaoNaConexao(conexao, async () => 'feito', { logger() {} }),
    (error) => error.tefTransactionPhase === 'CLOSE'
      && error.tefCommitConfirmed === true
      && error.tefTransactionOutcomeUnknown === false
      && error.tefRetryAllowed === false
  );
  assert.deepEqual(conexao.comandos.map((item) => item.comando), [
    'BEGIN', 'COMMIT', 'CLOSE'
  ]);
});

test('falha no ROLLBACK é registrada e mantém o resultado desconhecido', async () => {
  const logs = [];
  const conexao = criarConexaoFalsa({
    rollbackError: sqliteError('rollback failed', 'SQLITE_LOCKED')
  });

  await assert.rejects(
    repository.executarTransacaoNaConexao(
      conexao,
      async () => {
        throw new Error('work failed');
      },
      { logger: (...args) => logs.push(args) }
    ),
    (error) => error.tefTransactionOutcomeUnknown === true
      && error.tefRollbackError.code === 'SQLITE_LOCKED'
      && error.tefRetryAllowed === false
  );
  assert.equal(logs.some(([message]) => message.includes('(ROLLBACK)')), true);
});

test('SQLITE_BUSY no BEGIN é propagado sem retry ou ROLLBACK', async () => {
  const conexao = criarConexaoFalsa({
    beginError: sqliteError('database busy', 'SQLITE_BUSY')
  });
  let executado = false;

  await assert.rejects(
    repository.executarTransacaoNaConexao(
      conexao,
      async () => {
        executado = true;
      },
      { logger() {} }
    ),
    (error) => error.tefTransactionPhase === 'BEGIN'
      && error.tefSqliteContention === 'SQLITE_BUSY'
      && error.tefRetryAllowed === false
  );
  assert.equal(executado, false);
  assert.deepEqual(conexao.comandos.map((item) => item.comando), ['BEGIN', 'CLOSE']);
});

test('SQLITE_LOCKED na unidade SQL é propagado sem retry após rollback confirmado', async () => {
  const conexao = criarConexaoFalsa();

  await assert.rejects(
    repository.executarTransacaoNaConexao(
      conexao,
      async () => {
        throw sqliteError('table locked', 'SQLITE_LOCKED');
      },
      { logger() {} }
    ),
    (error) => error.tefTransactionPhase === 'WORK'
      && error.tefSqliteContention === 'SQLITE_LOCKED'
      && error.tefRollbackConfirmed === true
      && error.tefRetryAllowed === false
  );
  assert.deepEqual(conexao.comandos.map((item) => item.comando), [
    'BEGIN', 'ROLLBACK', 'CLOSE'
  ]);
});

test('falha ao gravar auditoria reverte a atualização de estado', async () => {
  const conexao = criarConexaoFalsa({ logError: sqliteError('audit failed', 'SQLITE_IOERR') });

  await assert.rejects(
    repository.executarTransacaoNaConexao(
      conexao,
      (dbExec) => repository.atualizarTransacaoComLogNaConexao(
        dbExec,
        42,
        { status: 'aprovado' },
        { statusEsperado: 'pendente' },
        [evento]
      ),
      { logger() {} }
    ),
    (error) => error.tefTransactionPhase === 'WORK'
      && error.tefRollbackConfirmed === true
  );
  assert.deepEqual(conexao.comandos.map((item) => item.comando), [
    'BEGIN', 'UPDATE', 'INSERT', 'ROLLBACK', 'CLOSE'
  ]);
});

test('falha de auditoria reverte a criação da transação exclusiva', async () => {
  const conexao = criarConexaoFalsa({ logError: sqliteError('audit failed', 'SQLITE_IOERR') });

  await assert.rejects(
    repository.executarTransacaoNaConexao(
      conexao,
      (dbExec) => repository.criarTransacaoExclusivaComLogNaConexao(
        dbExec,
        { tipo: 'credito', valor: 100, payload_retorno: null },
        evento
      ),
      { logger() {} }
    ),
    (error) => error.tefTransactionPhase === 'WORK'
      && error.tefRollbackConfirmed === true
  );
  assert.deepEqual(conexao.comandos.map((item) => item.comando), [
    'BEGIN', 'INSERT', 'INSERT', 'ROLLBACK', 'CLOSE'
  ]);
});
