const sqlite3 = require('sqlite3').verbose();
const cryptoService = require('../crypto/cryptoService');
const { gravarAuditoria } = require('../auditoria');
const {
  OPERATION_BY_EVENT,
  construirRelatorioOperacoesExternas
} = require('./tefExternalOperationRecovery');
const {
  montarLinhaPayloadIndecifravel,
  ESTADO_INTEGRIDADE
} = require('./tefPayloadIntegridade');
const SQLITE_BUSY_TIMEOUT_MS = 30000;

function obterDb() {
  return require('../../database');
}

function criptografarDadosTransacao(dados) {
  return {
    comprovanteClienteCriptografado: dados.comprovante_cliente
      ? cryptoService.criptografar(dados.comprovante_cliente)
      : null,
    comprovanteEstabelecimentoCriptografado: dados.comprovante_estabelecimento
      ? cryptoService.criptografar(dados.comprovante_estabelecimento)
      : null,
    payloadRetornoCriptografado: dados.payload_retorno
      ? cryptoService.criptografarObjeto(dados.payload_retorno)
      : null
  };
}

function criarTransacao(dados, callback) {
  const db = obterDb();
  let camposCriptografados;
  try {
    camposCriptografados = criptografarDadosTransacao(dados);
  } catch (error) {
    return callback(error, null);
  }

  db.run(`
    INSERT INTO tef_transacoes (
      venda_id,
      tipo,
      valor,
      parcelas,
      status,
      provedor,
      adquirente,
      bandeira,
      nsu,
      autorizacao,
      codigo_transacao,
      idempotency_key,
      comprovante_cliente,
      comprovante_estabelecimento,
      payload_retorno,
      criado_em,
      atualizado_em
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now','localtime'), datetime('now','localtime'))
  `, [
    dados.venda_id || null,
    dados.tipo,
    dados.valor,
    dados.parcelas || 1,
    dados.status || 'pendente',
    dados.provedor || 'SITEF',
    dados.adquirente || null,
    dados.bandeira || null,
    dados.nsu || null,
    dados.autorizacao || null,
    dados.codigo_transacao || null,
    dados.idempotency_key || null,
    camposCriptografados.comprovanteClienteCriptografado,
    camposCriptografados.comprovanteEstabelecimentoCriptografado,
    camposCriptografados.payloadRetornoCriptografado
  ], function (err) {
    callback(err, this ? this.lastID : null);
  });
}

/**
 * Cria a linha somente se não houver nenhuma transação TEF `pendente`
 * (operação sem desfecho seguro). A verificação e o INSERT são um único
 * comando SQLite: atômico também entre processos. callback(err, id|null).
 */
function criarTransacaoExclusiva(dados, callback) {
  const db = obterDb();
  let payloadRetornoCriptografado;
  try {
    payloadRetornoCriptografado = dados.payload_retorno
      ? cryptoService.criptografarObjeto(dados.payload_retorno)
      : null;
  } catch (error) {
    return callback(error, null);
  }

  db.run(`
    INSERT INTO tef_transacoes (
      venda_id,
      tipo,
      valor,
      parcelas,
      status,
      provedor,
      idempotency_key,
      codigo_transacao,
      payload_retorno,
      criado_em,
      atualizado_em
    )
    SELECT ?, ?, ?, ?, 'pendente', ?, ?, ?, ?, datetime('now','localtime'), datetime('now','localtime')
    WHERE NOT EXISTS (SELECT 1 FROM tef_transacoes WHERE status = 'pendente')
  `, [
    dados.venda_id || null,
    dados.tipo,
    dados.valor,
    dados.parcelas || 1,
    dados.provedor || 'SITEF',
    dados.idempotency_key || null,
    dados.codigo_transacao || dados.operation_id || null,
    payloadRetornoCriptografado
  ], function (err) {
    if (err) return callback(err, null);
    callback(null, this && this.changes > 0 ? this.lastID : null);
  });
}

function listarTransacoesComBloqueioFinanceiro(callback) {
  const db = obterDb();
  const consultar = () => db.all(`
    SELECT id, status, provedor, venda_id, tipo
    FROM tef_transacoes
    WHERE status = 'pendente'
       OR (status = 'aprovado' AND venda_id IS NULL)
    ORDER BY id ASC
  `, [], (err, rows) => {
    if (err) return callback(err, []);
    callback(null, rows || []);
  });
  if (typeof db.whenReady === 'function') {
    return db.whenReady((erro) => (erro ? callback(erro, []) : consultar()));
  }
  return consultar();
}

/** Transações TEF sem desfecho seguro (status `pendente`), mais antigas primeiro. */
function listarTransacoesPendentes(callback) {
  const db = obterDb();
  if (typeof db.whenReady === 'function') {
    return db.whenReady((erro) => (erro ? callback(erro, []) : consultarPendentes(callback)));
  }
  return consultarPendentes(callback);
}

function listarTransacoesFinalizadas(callback) {
  const db = obterDb();
  const consultar = () => db.all(`
    SELECT id, status, provedor, tipo, valor, venda_id, idempotency_key,
           codigo_transacao, payload_retorno, criado_em, atualizado_em
    FROM tef_transacoes
    WHERE status IN ('aprovado', 'negado', 'cancelado', 'nao_realizada')
    ORDER BY id ASC
  `, [], (err, rows) => {
    if (err) return callback(err, []);
    decodificarPayloadsTransacao(rows || [], callback, 'listarTransacoesFinalizadas');
  });
  if (typeof db.whenReady === 'function') {
    return db.whenReady((erro) => (erro ? callback(erro, []) : consultar()));
  }
  return consultar();
}

/**
 * DESTAXA-PIX-18 — uma página SELECT (cursor id ASC). Somente leitura.
 */
function listarTransacoesPixPaginaParaRecuperacaoCiclo(opcoes, callback) {
  const cb = typeof opcoes === 'function' ? opcoes : callback;
  const opts = typeof opcoes === 'function' ? {} : (opcoes || {});
  if (typeof cb !== 'function') {
    throw new TypeError('callback obrigatório');
  }
  const {
    montarSqlPaginaPix
  } = require('./destaxa/destaxaPixRecuperacaoConsulta');
  const { sql, params } = montarSqlPaginaPix({
    escopo: opts.escopo || 'todas',
    afterId: opts.afterId,
    pageSize: opts.pageSize
  });
  const db = obterDb();
  const consultar = () => db.all(sql, params, (err, rows) => {
    if (err) return cb(err, []);
    return cb(null, rows || []);
  });
  if (typeof db.whenReady === 'function') {
    return db.whenReady((erro) => (erro ? cb(erro, []) : consultar()));
  }
  return consultar();
}

/**
 * DESTAXA-PIX-18 — SELECT completo paginado (abertas + resolvidas).
 * Substitui LIMIT 200 DESC que omitia pendentes antigas.
 * Somente leitura (sem mutação no banco oficial).
 */
function listarTransacoesPixParaRecuperacaoCiclo(callback, opcoes = {}) {
  if (typeof callback !== 'function') {
    throw new TypeError('callback obrigatório');
  }
  const {
    coletarTodasPaginasPix,
    PAGE_SIZE_PADRAO
  } = require('./destaxa/destaxaPixRecuperacaoConsulta');

  const pageSize = opcoes.pageSize || PAGE_SIZE_PADRAO;
  const maxPaginas = opcoes.maxPaginas;
  const escopos = opcoes.escopos || ['abertas', 'resolvidas'];

  const fnPagina = ({ afterId, pageSize: size, escopo }) => new Promise((resolve, reject) => {
    listarTransacoesPixPaginaParaRecuperacaoCiclo({
      afterId,
      pageSize: size,
      escopo
    }, (err, rows) => (err ? reject(err) : resolve(rows || [])));
  });

  Promise.resolve()
    .then(() => coletarTodasPaginasPix({
      fnPagina,
      escopos,
      pageSize,
      maxPaginas
    }))
    .then((resultado) => {
      const linhas = resultado.linhas || [];
      linhas._metaConsultaPix = resultado.meta;
      return callback(null, linhas);
    })
    .catch((err) => callback(err, []));
}

function listarIdsTransacoesComTentativaReconciliacao(callback) {
  const db = obterDb();
  const consultar = () => db.all(`
    SELECT DISTINCT transacao_id
    FROM tef_logs
    WHERE tipo = 'RECONCILIACAO_RESULTADO_TARDIO'
      AND transacao_id IS NOT NULL
    ORDER BY transacao_id ASC
  `, [], (err, rows) => {
    if (err) return callback(err, []);
    callback(null, (rows || []).map((row) => String(row.transacao_id)));
  });
  if (typeof db.whenReady === 'function') {
    return db.whenReady((erro) => (erro ? callback(erro, []) : consultar()));
  }
  return consultar();
}

function listarEvidenciasReconciliacao(callback) {
  const db = obterDb();
  const consultar = () => db.all(`
    SELECT id, transacao_id, tipo, payload, criado_em
    FROM tef_logs
    WHERE tipo IN ('TEF_RECONCILIACAO_LIBERADA', 'TEF_RECONCILIACAO_COMMIT_CONFIRMADO')
    ORDER BY id ASC
  `, [], (err, rows) => {
    if (err) return callback(err, []);
    callback(null, rows || []);
  });
  if (typeof db.whenReady === 'function') {
    return db.whenReady((erro) => (erro ? callback(erro, []) : consultar()));
  }
  return consultar();
}

function listarEventosOperacaoExterna(transacaoId, callback) {
  const db = obterDb();
  const tipos = [
    'CANCELAMENTO_INICIO',
    'CANCELAMENTO_NAO_CONFIRMADO',
    'CANCELAMENTO_ERRO',
    'CANCELAMENTO_RETORNO',
    'REVERSAO_INICIO',
    'REVERSAO_NAO_CONFIRMADA',
    'REVERSAO_ERRO',
    'REVERSAO_SUCESSO',
    'TEF_RECONCILIACAO_RELEASE_INICIADO',
    'TEF_RECONCILIACAO_RELEASE_UNKNOWN',
    'TEF_RECONCILIACAO_LIBERADA',
    'TEF_RECONCILIACAO_COMMIT_CONFIRMADO'
  ];
  const consultar = () => db.all(`
      SELECT id, tipo, payload
      FROM tef_logs
      WHERE transacao_id = ?
        AND tipo IN (${tipos.map(() => '?').join(', ')})
      ORDER BY id ASC
    `, [transacaoId, ...tipos], (error, rows) => {
    if (error) return callback(error, []);
    callback(null, rows || []);
  });
  if (typeof db.whenReady === 'function') {
    return db.whenReady((error) => (error ? callback(error, []) : consultar()));
  }
  return consultar();
}

function listarOperacoesExternasParaRecuperacao(callback) {
  const db = obterDb();
  const consultar = () => db.all(`
    SELECT id, status, provedor, tipo, venda_id, reversao_executada, payload_retorno
    FROM tef_transacoes
    ORDER BY id ASC
  `, [], (error, rows) => {
    if (error) {
      error.tefExternalOperationRecoveryError = 'TRANSACTION_QUERY_FAILED';
      return callback(error);
    }
    const transacoes = (rows || []).map((row) => {
      if (!row.payload_retorno) {
        return {
          ...row,
          payload_retorno: null,
          integridadePayload: ESTADO_INTEGRIDADE.AUSENTE
        };
      }
      try {
        return {
          ...row,
          payload_retorno: cryptoService.descriptografarObjeto(row.payload_retorno),
          integridadePayload: ESTADO_INTEGRIDADE.LEGIVEL
        };
      } catch (payloadError) {
        const linha = montarLinhaPayloadIndecifravel(
          row,
          payloadError,
          'listarOperacoesExternasParaRecuperacao'
        );
        // Recovery externa exige _payloadError + payload null (contrato pré-existente).
        return linha;
      }
    });
    const tipos = Object.keys(OPERATION_BY_EVENT);
    db.all(`
      SELECT id, transacao_id, tipo, payload, criado_em
      FROM tef_logs
      WHERE tipo IN (${tipos.map(() => '?').join(', ')})
      ORDER BY id ASC
    `, tipos, (eventError, eventos) => {
      if (eventError) {
        eventError.tefExternalOperationRecoveryError = 'HISTORY_QUERY_FAILED';
        return callback(eventError);
      }
      callback(null, construirRelatorioOperacoesExternas(transacoes, eventos || []));
    });
  });
  if (typeof db.whenReady === 'function') {
    return db.whenReady((error) => {
      if (!error) return consultar();
      error.tefExternalOperationRecoveryError = 'DATABASE_NOT_READY';
      return callback(error);
    });
  }
  return consultar();
}

function consultarPendentes(callback) {
  const db = obterDb();
  db.all(`
    SELECT id, status, provedor, tipo, valor, venda_id, idempotency_key,
           codigo_transacao, nsu, autorizacao, payload_retorno, criado_em, atualizado_em
    FROM tef_transacoes
    WHERE status = 'pendente'
    ORDER BY id ASC
  `, [], (err, rows) => {
    if (err) return callback(err, []);
    decodificarPayloadsTransacao(rows || [], callback, 'listarTransacoesPendentes');
  });
}

function decodificarPayloadsTransacao(rows, callback, origemConsulta = 'decodificarPayloadsTransacao') {
  const recuperadas = [];
  for (const row of rows) {
    let payload = null;
    try {
      payload = row.payload_retorno ? cryptoService.descriptografarObjeto(row.payload_retorno) : null;
    } catch (error) {
      // Soft-fail de listagem: integridade INDECIFRAVEL — não é payload financeiro.
      // Bootstrap continua fail-closed via linha pendente + recovery externa.
      recuperadas.push(montarLinhaPayloadIndecifravel(row, error, origemConsulta));
      continue;
    }
    recuperadas.push({
      ...row,
      payload_retorno: payload,
      integridadePayload: payload == null
        ? ESTADO_INTEGRIDADE.AUSENTE
        : ESTADO_INTEGRIDADE.LEGIVEL
    });
  }
  callback(null, recuperadas);
}

function obterTransacaoPorId(id, callback) {
  const db = obterDb();
  db.get(`
    SELECT id, status, provedor, tipo, valor, venda_id, idempotency_key,
           codigo_transacao, adquirente, bandeira, nsu, autorizacao,
           comprovante_cliente, comprovante_estabelecimento, payload_retorno,
           criado_em, atualizado_em
    FROM tef_transacoes
    WHERE id = ?
  `, [id], (err, row) => {
    if (err || !row) return callback(err, row || null);
    try {
      const payload = row.payload_retorno
        ? cryptoService.descriptografarObjeto(row.payload_retorno)
        : null;
      callback(null, {
        ...row,
        payload_retorno_criptografado: row.payload_retorno,
        payload_retorno: payload,
        integridadePayload: payload == null
          ? ESTADO_INTEGRIDADE.AUSENTE
          : ESTADO_INTEGRIDADE.LEGIVEL
      });
    } catch (error) {
      callback(null, montarLinhaPayloadIndecifravel(row, error, 'obterTransacaoPorId'));
    }
  });
}

function executarSql(dbExec, sql, parametros = []) {
  return new Promise((resolve, reject) => {
    dbExec.run(sql, parametros, function (error) {
      if (error) return reject(error);
      resolve({ changes: this && this.changes, lastID: this && this.lastID });
    });
  });
}

function fecharConexao(dbExec) {
  return new Promise((resolve, reject) => {
    dbExec.close((error) => (error ? reject(error) : resolve()));
  });
}

function erroTransacao(error, fase, outcomeUnknown = false) {
  const resultado = error instanceof Error ? error : new Error(String(error));
  const codigo = String(resultado.code || '');
  resultado.tefTransactionPhase = fase;
  resultado.tefTransactionOutcomeUnknown = outcomeUnknown;
  resultado.tefRetryAllowed = false;
  if (/SQLITE_BUSY/.test(codigo)) resultado.tefSqliteContention = 'SQLITE_BUSY';
  if (/SQLITE_LOCKED/.test(codigo)) resultado.tefSqliteContention = 'SQLITE_LOCKED';
  return resultado;
}

function registrarFalhaTransacao(logger, fase, error) {
  try {
    logger(`Falha na transação SQLite TEF (${fase})`, {
      code: error.code || null,
      message: error.message,
      outcomeUnknown: error.tefTransactionOutcomeUnknown === true,
      commitConfirmed: error.tefCommitConfirmed === true,
      rollbackConfirmed: error.tefRollbackConfirmed === true
    });
  } catch (_) {
    // O erro original da transação deve permanecer sendo o erro propagado.
  }
}

/**
 * SQLITE_BUSY aguarda busy_timeout; SQLITE_LOCKED é propagado sem retry.
 * Um retry da unidade SQL não deve repetir a chamada financeira que a precedeu.
 * Falha no COMMIT é sempre tratada como resultado potencialmente desconhecido.
 */
async function executarTransacaoNaConexao(dbExec, trabalho, opcoes = {}) {
  const logger = opcoes.logger || console.error;
  let fase = 'BEGIN';
  let transacaoAberta = false;
  let commitConfirmado = false;
  let resultado;
  let falha;

  try {
    await executarSql(dbExec, 'BEGIN IMMEDIATE');
    transacaoAberta = true;
    fase = 'WORK';
    resultado = await trabalho(dbExec);
    fase = 'COMMIT';
    await executarSql(dbExec, 'COMMIT');
    transacaoAberta = false;
    commitConfirmado = true;
  } catch (error) {
    falha = erroTransacao(error, fase, fase === 'COMMIT');
    if (transacaoAberta) {
      try {
        await executarSql(dbExec, 'ROLLBACK');
        transacaoAberta = false;
        falha.tefRollbackConfirmed = true;
      } catch (rollbackError) {
        falha.tefTransactionOutcomeUnknown = true;
        falha.tefRollbackError = rollbackError;
        registrarFalhaTransacao(logger, 'ROLLBACK', erroTransacao(rollbackError, 'ROLLBACK', true));
      }
    }
    registrarFalhaTransacao(logger, fase, falha);
  }

  try {
    await fecharConexao(dbExec);
  } catch (closeError) {
    const falhaFechamento = erroTransacao(closeError, 'CLOSE', falha
      ? falha.tefTransactionOutcomeUnknown === true
      : false);
    falhaFechamento.tefRetryAllowed = false;
    falhaFechamento.tefCommitConfirmed = commitConfirmado;
    registrarFalhaTransacao(logger, 'CLOSE', falhaFechamento);
    if (falha) {
      falha.tefConnectionCloseError = closeError;
      falha.tefCommitConfirmed = commitConfirmado;
    } else {
      falha = falhaFechamento;
    }
  }

  if (falha) throw falha;
  return resultado;
}

async function abrirConexaoTransacional() {
  let conexao;
  let conexaoTentativa;
  try {
    const db = obterDb();
    if (typeof db.whenReady === 'function') {
      await new Promise((resolve, reject) => db.whenReady((error) => (error ? reject(error) : resolve())));
    }
    if (!db.dbPath) {
      const error = new Error('Caminho do banco SQLite TEF não foi disponibilizado pela conexão oficial.');
      error.code = 'TEF_SQLITE_PATH_UNAVAILABLE';
      throw error;
    }
    conexao = await new Promise((resolve, reject) => {
      conexaoTentativa = new sqlite3.Database(
        db.dbPath,
        sqlite3.OPEN_READWRITE,
        (error) => (error ? reject(error) : resolve(conexaoTentativa))
      );
    });
    await executarSql(conexao, `PRAGMA busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS}`);
    await executarSql(conexao, 'PRAGMA foreign_keys = ON');
    return conexao;
  } catch (error) {
    const conexaoParaFechar = conexao || conexaoTentativa;
    if (conexaoParaFechar) {
      try {
        await fecharConexao(conexaoParaFechar);
      } catch (closeError) {
        error.tefConnectionCloseError = closeError;
      }
    }
    throw erroTransacao(error, 'OPEN');
  }
}

async function comTransacao(trabalho) {
  const conexao = await abrirConexaoTransacional();
  return executarTransacaoNaConexao(conexao, trabalho);
}

function atualizarTransacao(id, dados, callback, condicoes = {}) {
  return atualizarTransacaoNaConexao(obterDb(), id, dados, callback, condicoes);
}

const CAMPOS_PRESERVADOS = Object.freeze([
  'adquirente',
  'bandeira',
  'nsu',
  'autorizacao',
  'codigo_transacao',
  'reversao_executada',
  'reversao_motivo',
  'reversao_data'
]);

function limpezaExplicitaAutorizada(dados, campo) {
  return Array.isArray(dados && dados.limparCampos) && dados.limparCampos.includes(campo);
}

function atualizarTransacaoNaConexao(dbExec, id, dados, callback, condicoes = {}) {
  let camposCriptografados;
  try {
    camposCriptografados = criptografarDadosTransacao(dados);
  } catch (error) {
    return callback(error, null);
  }

  const where = ['id = ?'];
  const parametrosWhere = [id];
  if (Object.prototype.hasOwnProperty.call(condicoes, 'statusEsperado')) {
    where.push('status = ?');
    parametrosWhere.push(condicoes.statusEsperado);
  }
  if (Object.prototype.hasOwnProperty.call(condicoes, 'payloadEsperado')) {
    where.push('payload_retorno IS ?');
    parametrosWhere.push(condicoes.payloadEsperado);
  }

  const atribuicoes = ['venda_id = COALESCE(?, venda_id)'];
  const parametros = [dados.venda_id || null];
  if (typeof dados.status === 'string' && dados.status) {
    atribuicoes.push('status = ?');
    parametros.push(dados.status);
  }
  for (const campo of CAMPOS_PRESERVADOS) {
    if (!Object.prototype.hasOwnProperty.call(dados, campo)) continue;
    const valor = dados[campo];
    const limpar = valor == null || valor === '';
    if (limpar && !limpezaExplicitaAutorizada(dados, campo)) continue;
    atribuicoes.push(`${campo} = ?`);
    parametros.push(limpar ? null : valor);
  }
  if (dados.mensagem_resposta) {
    atribuicoes.push('mensagem_resposta = COALESCE(mensagem_resposta, ?)');
    parametros.push(String(dados.mensagem_resposta));
  }
  atribuicoes.push(
    'comprovante_cliente = COALESCE(?, comprovante_cliente)',
    'comprovante_estabelecimento = COALESCE(?, comprovante_estabelecimento)',
    'payload_retorno = COALESCE(?, payload_retorno)',
    "atualizado_em = datetime('now','localtime')"
  );
  parametros.push(
    camposCriptografados.comprovanteClienteCriptografado,
    camposCriptografados.comprovanteEstabelecimentoCriptografado,
    camposCriptografados.payloadRetornoCriptografado,
    ...parametrosWhere
  );

  dbExec.run(`
    UPDATE tef_transacoes
    SET
      ${atribuicoes.join(',\n      ')}
    WHERE ${where.join(' AND ')}
  `, parametros, function (err) {
    if (err) return callback(err);
    if (condicoes.exigirUmaLinha === true && this.changes !== 1) {
      const conflito = new Error(`Atualização TEF concorrente ou registro ausente: ${id}`);
      conflito.code = 'TEF_TRANSACAO_CONCORRENTE';
      return callback(conflito, { changes: this.changes });
    }
    callback.call(this, null, { changes: this.changes });
  });
}

function atualizarTransacaoNaConexaoPromise(dbExec, id, dados, condicoes = {}) {
  return new Promise((resolve, reject) => {
    atualizarTransacaoNaConexao(
      dbExec,
      id,
      dados,
      (error, resultado) => (error ? reject(error) : resolve(resultado)),
      condicoes
    );
  });
}

function registrarLogNaConexao(dbExec, transacaoId, tipo, mensagem, payload, callback) {
  const dadosParaHash = {
    transacao_id: transacaoId,
    tipo,
    mensagem,
    payload,
    timestamp: Date.now()
  };
  const hashIntegridade = cryptoService.gerarHash(JSON.stringify(dadosParaHash));

  dbExec.run(`
    INSERT INTO tef_logs (
      transacao_id,
      tipo,
      mensagem,
      payload,
      hash_integridade,
      criado_em
    ) VALUES (?, ?, ?, ?, ?, datetime('now','localtime'))
  `, [
    transacaoId || null,
    tipo,
    mensagem,
    JSON.stringify(payload || {}),
    hashIntegridade
  ], function onLogPersistido(error) {
    if (typeof callback === 'function') callback(error || null, this ? this.lastID : null);
  });
}

function registrarLogNaConexaoPromise(dbExec, transacaoId, evento) {
  return new Promise((resolve, reject) => {
    registrarLogNaConexao(
      dbExec,
      transacaoId,
      evento.tipo,
      evento.mensagem,
      evento.payload,
      (error, logId) => (error ? reject(error) : resolve(logId))
    );
  });
}

async function atualizarTransacaoComLogNaConexao(dbExec, id, dados, condicoes, eventos) {
  const resultado = await atualizarTransacaoNaConexaoPromise(
    dbExec,
    id,
    dados,
    { ...condicoes, exigirUmaLinha: true }
  );
  const logIds = [];
  for (const evento of eventos || []) {
    logIds.push(await registrarLogNaConexaoPromise(dbExec, id, evento));
  }
  return { ...resultado, logIds };
}

function atualizarTransacaoComLog(id, dados, condicoes, eventos, callback) {
  const operacao = comTransacao((dbExec) =>
    atualizarTransacaoComLogNaConexao(dbExec, id, dados, condicoes, eventos));
  if (typeof callback === 'function') {
    operacao.then((resultado) => callback(null, resultado), callback);
  }
  return operacao;
}

async function criarTransacaoExclusivaComLogNaConexao(dbExec, dados, evento) {
  const payloadRetornoCriptografado = dados.payload_retorno
    ? cryptoService.criptografarObjeto(dados.payload_retorno)
    : null;
  const insercao = await executarSql(dbExec, `
    INSERT INTO tef_transacoes (
      venda_id,
      tipo,
      valor,
      parcelas,
      status,
      provedor,
      idempotency_key,
      codigo_transacao,
      payload_retorno,
      criado_em,
      atualizado_em
    )
    SELECT ?, ?, ?, ?, 'pendente', ?, ?, ?, ?, datetime('now','localtime'), datetime('now','localtime')
    WHERE NOT EXISTS (SELECT 1 FROM tef_transacoes WHERE status = 'pendente')
  `, [
    dados.venda_id || null,
    dados.tipo,
    dados.valor,
    dados.parcelas || 1,
    dados.provedor || 'SITEF',
    dados.idempotency_key || null,
    dados.codigo_transacao || dados.operation_id || null,
    payloadRetornoCriptografado
  ]);
  if (insercao.changes === 0) return null;
  if (insercao.changes !== 1) {
    const error = new Error('Inserção TEF exclusiva alterou quantidade inesperada de registros.');
    error.code = 'TEF_TRANSACAO_CONCORRENTE';
    throw error;
  }
  await registrarLogNaConexaoPromise(dbExec, insercao.lastID, evento);
  return insercao.lastID;
}

function criarTransacaoExclusivaComLog(dados, evento, callback) {
  const operacao = comTransacao((dbExec) =>
    criarTransacaoExclusivaComLogNaConexao(dbExec, dados, evento));
  if (typeof callback === 'function') {
    operacao.then((id) => callback(null, id), (error) => callback(error, null));
  }
  return operacao;
}

function registrarLog(transacaoId, tipo, mensagem, payload, callback) {
  return registrarLogNaConexao(obterDb(), transacaoId, tipo, mensagem, payload, callback);
}

/**
 * DESTAXA-TESTES-13A/13C — dedup persistente via tef_logs (sem migration).
 * Procura log TEF_PAYLOAD_INDECIFRAVEL com mesma origem/código.
 * Erro de infra → callback(error, { disponivel:false }) — não confundir com ausência.
 */
function consultarAuditoriaPayloadIndecifravel(transacaoId, codigoFalha, origemConsulta, callback) {
  const db = obterDb();
  const tipo = 'TEF_PAYLOAD_INDECIFRAVEL';
  const indisponivel = (erro) => callback(erro || new Error('CONSULTA_INDISPONIVEL'), {
    disponivel: false,
    existe: false,
    codigoOperacional: 'CONSULTA_INDISPONIVEL'
  });
  const consultar = () => db.all(`
    SELECT id, payload, criado_em
    FROM tef_logs
    WHERE transacao_id = ?
      AND tipo = ?
    ORDER BY id DESC
    LIMIT 40
  `, [transacaoId, tipo], (err, rows) => {
    if (err) return indisponivel(err);
    const origem = String(origemConsulta || '');
    const codigo = String(codigoFalha || '');
    for (const row of rows || []) {
      let parsed = null;
      try {
        parsed = row.payload ? JSON.parse(row.payload) : null;
      } catch (_) {
        continue;
      }
      if (!parsed || typeof parsed !== 'object') continue;
      if (String(parsed.origemConsulta || '') !== origem) continue;
      if (codigo && String(parsed.codigoFalha || '') !== codigo) continue;
      return callback(null, {
        disponivel: true,
        existe: true,
        correlacaoId: parsed.correlacaoId || null,
        logId: row.id,
        criado_em: row.criado_em || null
      });
    }
    return callback(null, { disponivel: true, existe: false });
  });
  if (typeof db.whenReady === 'function') {
    return db.whenReady((erro) => (erro ? indisponivel(erro) : consultar()));
  }
  return consultar();
}

module.exports = {
  criarTransacao,
  criarTransacaoExclusiva,
  listarTransacoesPendentes,
  listarTransacoesComBloqueioFinanceiro,
  listarTransacoesFinalizadas,
  listarTransacoesPixParaRecuperacaoCiclo,
  listarTransacoesPixPaginaParaRecuperacaoCiclo,
  listarIdsTransacoesComTentativaReconciliacao,
  listarEvidenciasReconciliacao,
  listarEventosOperacaoExterna,
  listarOperacoesExternasParaRecuperacao,
  obterTransacaoPorId,
  atualizarTransacao,
  atualizarTransacaoNaConexao,
  atualizarTransacaoComLog,
  atualizarTransacaoComLogNaConexao,
  comTransacao,
  executarTransacaoNaConexao,
  criarTransacaoExclusivaComLogNaConexao,
  criarTransacaoExclusivaComLog,
  registrarLog,
  consultarAuditoriaPayloadIndecifravel,
  registrarAcesso
};

function registrarAcesso(transacaoId, dadosAcesso) {
  const db = obterDb();
  const {
    usuario_id,
    usuario_nome,
    tipo_acesso,
    ip_address,
    user_agent,
    dados_acesso
  } = dadosAcesso;

  db.run(`
    INSERT INTO tef_auditoria_acesso (
      transacao_id,
      usuario_id,
      usuario_nome,
      tipo_acesso,
      ip_address,
      user_agent,
      dados_acesso,
      criado_em
    ) VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now','localtime'))
  `, [
    transacaoId,
    usuario_id || null,
    usuario_nome || null,
    tipo_acesso,
    ip_address || null,
    user_agent || null,
    JSON.stringify(dados_acesso || {})
  ], (err) => {
    if (err) {
      console.error('Erro ao registrar acesso TEF:', err);
    }
  });

  gravarAuditoria({
    usuario_id: usuario_id || null,
    usuario_nome: usuario_nome || null,
    modulo: 'tef',
    acao: 'acesso_dados_sensiveis',
    referencia_tipo: 'tef_transacao',
    referencia_id: transacaoId,
    detalhes: {
      tipo_acesso,
      user_agent: user_agent || null,
      dados_acesso: dados_acesso || {}
    },
    ip_requisicao: ip_address || null
  }).catch((auditErr) => console.error('Erro ao gravar auditoria de acesso TEF:', auditErr));
}