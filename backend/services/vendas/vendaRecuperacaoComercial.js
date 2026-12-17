'use strict';

/**
 * REC-03A — finalização comercial de venda interrompida.
 *
 * A DLL Destaxa 1.83 não consulta resultado anterior. Esta rotina não inicia
 * transação na DLL, não cria cobrança e não emite NFC-e.
 * Só conclui a venda quando a REC-02 devolve APROVADO_CONFIRMADO.
 * Repetir a chamada não gera outro recebimento nem outra baixa de estoque.
 */

const { reconciliarTentativa, RESULTADOS } = require('./vendaReconciliacaoInterrompida');

const filasPorBanco = new WeakMap();

function emFila(database, trabalho) {
  const previa = filasPorBanco.get(database) || Promise.resolve();
  const corrente = previa.then(trabalho, trabalho);
  filasPorBanco.set(database, corrente.then(() => {}, () => {}));
  return corrente;
}

function centavos(valor) {
  const n = Number(valor);
  if (!Number.isFinite(n)) return null;
  return Math.round(n * 100);
}

function getAsync(database, sql, params) {
  return new Promise((resolve, reject) => {
    database.get(sql, params || [], (err, row) => (err ? reject(err) : resolve(row || null)));
  });
}

function allAsync(database, sql, params) {
  return new Promise((resolve, reject) => {
    database.all(sql, params || [], (err, rows) => (err ? reject(err) : resolve(rows || [])));
  });
}

function runAsync(database, sql, params) {
  return new Promise((resolve, reject) => {
    database.run(sql, params || [], function onRun(err) {
      if (err) reject(err);
      else resolve({ changes: Number(this && this.changes) || 0 });
    });
  });
}

function execAsync(database, sql) {
  return new Promise((resolve, reject) => {
    if (typeof database.exec === 'function') {
      database.exec(sql, (err) => (err ? reject(err) : resolve()));
      return;
    }
    database.run(sql, [], (err) => (err ? reject(err) : resolve()));
  });
}

function valorCoberto(venda, tef) {
  const base = Number(venda.valor_fiscal) > 0 ? Number(venda.valor_fiscal) : Number(venda.total);
  return centavos(base) != null && centavos(base) > 0 && centavos(tef.valor) === centavos(base);
}

function respostaJaConfirmada(venda, tefId) {
  return {
    statusHttp: 200,
    sucesso: true,
    ja_confirmada: true,
    venda_id: Number(venda.id),
    tef_transacao_id: tefId,
    status: venda.status,
    status_pagamento: venda.status_pagamento,
    nova_cobranca: false,
    fiscal_executada: false,
    fiscal_pendente: Number(venda.valor_fiscal || 0) > 0,
    estoque_alterado: false,
    recebimento_novo: false,
    message: 'Venda já confirmada com este TEF. Nenhuma baixa ou nota nova.'
  };
}

async function finalizarRecuperacaoComercial(database, opcoes = {}) {
  return emFila(database, () => finalizarRecuperacaoComercialNaFila(database, opcoes));
}

async function finalizarRecuperacaoComercialNaFila(database, opcoes = {}) {
  const vendaId = Number(opcoes.vendaId);
  if (!Number.isInteger(vendaId) || vendaId <= 0) {
    return { statusHttp: 400, sucesso: false, codigo: 'VENDA_ID_INVALIDO', nova_cobranca: false };
  }

  const venda = await getAsync(
    database,
    `SELECT id, codigo, total, desconto, valor_fiscal, valor_nao_fiscal, status, status_pagamento,
            forma_pagamento, tef_transacao_id, operador_id
     FROM vendas WHERE id = ?`,
    [vendaId]
  );
  if (!venda) {
    return { statusHttp: 404, sucesso: false, codigo: 'VENDA_NAO_ENCONTRADA', nova_cobranca: false };
  }
  const operador = Number(opcoes.operadorId || 0);
  if (operador > 0 && Number(venda.operador_id) > 0 && Number(venda.operador_id) !== operador) {
    return { statusHttp: 403, sucesso: false, codigo: 'VENDA_ESCOPO_NEGADO', nova_cobranca: false };
  }

  const tentativas = await allAsync(
    database,
    `SELECT id, venda_id, status, tipo, valor, nsu, autorizacao, bandeira, adquirente,
            CASE WHEN json_valid(payload_retorno) THEN json_extract(payload_retorno, '$.financialState') ELSE NULL END AS estado_financeiro,
            CASE WHEN json_valid(payload_retorno) THEN json_extract(payload_retorno, '$.parametros') ELSE NULL END AS parametros_json,
            CASE WHEN json_valid(payload_retorno) THEN json_extract(payload_retorno, '$.codigoDestaxa') ELSE NULL END AS codigo_destaxa
     FROM tef_transacoes WHERE venda_id = ? ORDER BY id ASC`,
    [vendaId]
  );
  const recebimentos = await getAsync(
    database,
    'SELECT COUNT(*) AS c FROM venda_recebimentos WHERE venda_id = ?',
    [vendaId]
  );
  const pagamentos = await getAsync(
    database,
    'SELECT COUNT(*) AS c FROM venda_pagamentos WHERE venda_id = ?',
    [vendaId]
  );

  const decisoes = tentativas.map((linha) => {
    let parametros = {};
    try {
      parametros = linha.parametros_json ? JSON.parse(linha.parametros_json) : {};
    } catch (_) {
      parametros = {};
    }
    return {
      linha,
      decisao: reconciliarTentativa({
        venda_id: vendaId,
        transacao: {
          ...linha,
          financialState: linha.estado_financeiro,
          codigoDestaxa: linha.codigo_destaxa,
          parametros
        },
        tentativas
      })
    };
  });

  const aprovadas = decisoes.filter((item) => item.decisao.resultado === RESULTADOS.APROVADO_CONFIRMADO);
  const bloqueada = decisoes.some((item) => (
    item.decisao.resultado === RESULTADOS.INCONCLUSIVO
    || item.decisao.resultado === RESULTADOS.AGUARDANDO_CONSULTA
    || item.decisao.bloqueia_pinpad === true
  ));

  if (String(venda.status) === 'concluida' && aprovadas.length === 1
    && Number(venda.tef_transacao_id) === Number(aprovadas[0].linha.id)) {
    return respostaJaConfirmada(venda, Number(aprovadas[0].linha.id));
  }

  if (String(venda.status) !== 'aguardando_pagamento'
    && String(venda.status_pagamento) !== 'aguardando_pagamento') {
    return {
      statusHttp: 409,
      sucesso: false,
      codigo: 'VENDA_NAO_AGUARDA_TEF',
      nova_cobranca: false,
      fiscal_executada: false
    };
  }
  if (!tentativas.length) {
    return { statusHttp: 409, sucesso: false, codigo: 'SEM_PAGAMENTO', nova_cobranca: false, fiscal_executada: false };
  }
  if (bloqueada || aprovadas.length !== 1) {
    const motivo = decisoes.find((item) => item.decisao.resultado !== RESULTADOS.RECUSADO_CONFIRMADO
      && item.decisao.resultado !== RESULTADOS.NAO_REALIZADO_CONFIRMADO
      && item.decisao.resultado !== RESULTADOS.APROVADO_CONFIRMADO);
    return {
      statusHttp: 409,
      sucesso: false,
      codigo: motivo ? motivo.decisao.resultado : 'COMPROVACAO_AUSENTE',
      nova_cobranca: false,
      fiscal_executada: false,
      bloqueia_pinpad: bloqueada
    };
  }

  const tef = aprovadas[0].linha;
  if (!valorCoberto(venda, tef)) {
    return {
      statusHttp: 409,
      sucesso: false,
      codigo: 'PAGAMENTO_PARCIAL',
      nova_cobranca: false,
      fiscal_executada: false
    };
  }
  if (tef.venda_id != null && Number(tef.venda_id) !== vendaId) {
    return { statusHttp: 409, sucesso: false, codigo: 'TEF_VINCULO_CONFLITO', nova_cobranca: false };
  }
  if (Number(recebimentos && recebimentos.c) > 0 || Number(pagamentos && pagamentos.c) > 0) {
    return {
      statusHttp: 409,
      sucesso: false,
      codigo: 'PAGAMENTO_PARCIAL',
      nova_cobranca: false,
      fiscal_executada: false
    };
  }

  const forma = tef.tipo || venda.forma_pagamento || 'cartao_debito';
  await execAsync(database, 'BEGIN IMMEDIATE');
  try {
    const atual = await getAsync(
      database,
      'SELECT id, status, status_pagamento, tef_transacao_id, valor_fiscal FROM vendas WHERE id = ?',
      [vendaId]
    );
    if (atual && String(atual.status) === 'concluida' && Number(atual.tef_transacao_id) === Number(tef.id)) {
      await execAsync(database, 'ROLLBACK');
      return respostaJaConfirmada(atual, Number(tef.id));
    }

    const upd = await runAsync(
      database,
      `UPDATE vendas
       SET status = 'concluida', status_pagamento = 'quitada', tef_transacao_id = ?, forma_pagamento = ?
       WHERE id = ? AND (status = 'aguardando_pagamento' OR status_pagamento = 'aguardando_pagamento')`,
      [tef.id, forma, vendaId]
    );
    if (upd.changes !== 1) {
      await execAsync(database, 'ROLLBACK');
      const deNovo = await getAsync(database, 'SELECT * FROM vendas WHERE id = ?', [vendaId]);
      if (deNovo && String(deNovo.status) === 'concluida') return respostaJaConfirmada(deNovo, Number(tef.id));
      return { statusHttp: 409, sucesso: false, codigo: 'VENDA_CONFIRMAR_RACE', nova_cobranca: false, fiscal_executada: false };
    }

    await runAsync(
      database,
      `INSERT INTO venda_recebimentos
        (venda_id, tipo_recebimento, forma_pagamento, valor, tef_transacao_id, nsu, autorizacao, status)
       VALUES (?, 'fiscal', ?, ?, ?, ?, ?, 'aprovado')`,
      [vendaId, forma, Number(venda.valor_fiscal || venda.total || 0), tef.id, tef.nsu || null, tef.autorizacao || null]
    );
    await runAsync(
      database,
      `INSERT INTO venda_pagamentos
        (venda_id, forma_pagamento, valor, tipo_recebimento, tef_transacao_id, tef_nsu, tef_autorizacao, tef_bandeira, tef_adquirente)
       VALUES (?, ?, ?, 'A', ?, ?, ?, ?, ?)`,
      [vendaId, forma, Number(venda.valor_fiscal || venda.total || 0), tef.id, tef.nsu || null, tef.autorizacao || null, tef.bandeira || null, tef.adquirente || null]
    );

    const itens = await allAsync(
      database,
      `SELECT produto_id, quantidade_fiscal, quantidade_nao_fiscal, quantidade
       FROM vendas_itens WHERE venda_id = ?`,
      [vendaId]
    );
    for (const item of itens) {
      const qFiscal = Number(item.quantidade_fiscal || 0);
      const qNao = Number(item.quantidade_nao_fiscal || 0);
      const qTotal = qFiscal + qNao > 0 ? qFiscal + qNao : Number(item.quantidade || 0);
      if (qTotal <= 0) continue;
      await runAsync(
        database,
        `UPDATE produtos
         SET saldo_fiscal = CASE
               WHEN COALESCE(controla_estoque, 1) = 0 THEN saldo_fiscal
               ELSE MAX(0, COALESCE(saldo_fiscal, 0) - ?)
             END,
             estoque_atual = CASE
               WHEN COALESCE(controla_estoque, 1) = 0 THEN estoque_atual
               ELSE MAX(0, COALESCE(estoque_atual, 0) - ?)
             END
         WHERE id = ?`,
        [qFiscal > 0 ? qFiscal : qTotal, qTotal, item.produto_id]
      );
    }

    if (typeof opcoes.falharAntesDoCommit === 'function') {
      opcoes.falharAntesDoCommit();
    }
    await execAsync(database, 'COMMIT');
  } catch (error) {
    try { await execAsync(database, 'ROLLBACK'); } catch (_) { /* já encerrada */ }
    return {
      statusHttp: 500,
      sucesso: false,
      codigo: 'FINALIZACAO_REVERTIDA',
      nova_cobranca: false,
      fiscal_executada: false,
      estoque_alterado: false,
      message: error.message
    };
  }

  return {
    statusHttp: 200,
    sucesso: true,
    ja_confirmada: false,
    venda_id: vendaId,
    tef_transacao_id: Number(tef.id),
    nsu: tef.nsu || null,
    autorizacao: tef.autorizacao || null,
    nova_cobranca: false,
    fiscal_executada: false,
    fiscal_pendente: Number(venda.valor_fiscal || 0) > 0,
    recebimento_novo: true,
    estoque_alterado: true,
    tentativas_preservadas: tentativas.map((linha) => linha.id),
    message: 'Venda regularizada comercialmente. NFC-e não foi emitida.'
  };
}

function avaliacaoComercial(venda, tefs, recebimentos, pagamentos) {
  const linhas = Array.isArray(tefs) ? tefs : [];
  const decisoes = linhas.map((linha) => reconciliarTentativa({
    venda_id: venda.id,
    transacao: {
      ...linha,
      financialState: linha.financialState || linha.estado_financeiro
    },
    tentativas: linhas
  }));
  const aprovadas = decisoes.filter((item) => item.resultado === RESULTADOS.APROVADO_CONFIRMADO);
  const bloqueada = decisoes.some((item) => (
    item.resultado === RESULTADOS.INCONCLUSIVO
    || item.resultado === RESULTADOS.AGUARDANDO_CONSULTA
    || item.bloqueia_pinpad === true
  ));
  const tef = aprovadas.length === 1 ? linhas.find((linha) => Number(linha.id) === Number(aprovadas[0].transacao_original_id)) : null;
  const semParcial = Number(recebimentos || 0) === 0 && Number(pagamentos || 0) === 0;
  return Boolean(
    tef
    && !bloqueada
    && semParcial
    && valorCoberto(venda, tef)
    && String(venda.status) === 'aguardando_pagamento'
  );
}

function cancelamentoSemCapturaPermitido(venda, tefs, recebimentos, pagamentos) {
  const status = String(venda && venda.status || '').toLowerCase();
  const statusPagamento = String(venda && venda.status_pagamento || '').toLowerCase();
  if (status !== 'aguardando_pagamento' && statusPagamento !== 'aguardando_pagamento') return false;
  if (Number(recebimentos || 0) > 0 || Number(pagamentos || 0) > 0) return false;
  if (avaliacaoComercial(venda, tefs, recebimentos, pagamentos)) return false;
  return (Array.isArray(tefs) ? tefs : []).every((linha) => {
    const nsu = String(linha && linha.nsu || '').trim();
    const autorizacao = String(linha && linha.autorizacao || '').trim();
    const situacao = String(linha && linha.status || '').toLowerCase();
    return !nsu && !autorizacao && situacao !== 'aprovado';
  });
}

async function cancelarVendaInterrompidaSemCaptura(database, opcoes = {}) {
  const vendaId = Number(opcoes.vendaId);
  if (!Number.isInteger(vendaId) || vendaId <= 0) {
    return { statusHttp: 400, sucesso: false, codigo: 'VENDA_ID_INVALIDO', nova_cobranca: false };
  }
  const venda = await getAsync(
    database,
    `SELECT id, status, status_pagamento, cancelada, operador_id, tef_transacao_id
     FROM vendas WHERE id = ?`,
    [vendaId]
  );
  if (!venda) {
    return { statusHttp: 404, sucesso: false, codigo: 'VENDA_NAO_ENCONTRADA', nova_cobranca: false };
  }
  const operador = Number(opcoes.operadorId || 0);
  if (operador > 0 && Number(venda.operador_id) > 0 && Number(venda.operador_id) !== operador) {
    return { statusHttp: 403, sucesso: false, codigo: 'VENDA_ESCOPO_NEGADO', nova_cobranca: false };
  }
  if (String(venda.status || '').toLowerCase() === 'cancelada' || Number(venda.cancelada) === 1) {
    return {
      statusHttp: 200,
      sucesso: true,
      ja_cancelada: true,
      venda_id: vendaId,
      nova_cobranca: false,
      message: 'Venda já estava cancelada.'
    };
  }

  const tentativas = await allAsync(
    database,
    `SELECT id, venda_id, status, nsu, autorizacao, valor
     FROM tef_transacoes WHERE venda_id = ? ORDER BY id ASC`,
    [vendaId]
  );
  const recebimentos = await getAsync(
    database,
    'SELECT COUNT(*) AS c FROM venda_recebimentos WHERE venda_id = ?',
    [vendaId]
  );
  const pagamentos = await getAsync(
    database,
    'SELECT COUNT(*) AS c FROM venda_pagamentos WHERE venda_id = ?',
    [vendaId]
  );
  if (!cancelamentoSemCapturaPermitido(
    venda,
    tentativas,
    recebimentos && recebimentos.c,
    pagamentos && pagamentos.c
  )) {
    return {
      statusHttp: 409,
      sucesso: false,
      codigo: 'CANCELAMENTO_BLOQUEADO_CAPTURA',
      nova_cobranca: false,
      message: 'Há NSU, autorização ou pagamento aprovado. Cancele pelo estorno, não por este caminho.'
    };
  }

  try {
    if (tentativas.length) {
      await runAsync(
        database,
        `UPDATE tef_transacoes
         SET status = 'nao_realizada'
         WHERE venda_id = ?
           AND status IN ('pendente', 'erro')
           AND TRIM(COALESCE(nsu, '')) = ''
           AND TRIM(COALESCE(autorizacao, '')) = ''`,
        [vendaId]
      );
    }
    const upd = await runAsync(
      database,
      `UPDATE vendas
       SET status = 'cancelada', status_pagamento = 'cancelada', cancelada = 1,
           data_cancelamento = CURRENT_TIMESTAMP
       WHERE id = ? AND cancelada = 0
         AND (status = 'aguardando_pagamento' OR status_pagamento = 'aguardando_pagamento')`,
      [vendaId]
    );
    if (upd.changes !== 1) {
      return { statusHttp: 409, sucesso: false, codigo: 'VENDA_CANCELAMENTO_CONFLITO', nova_cobranca: false };
    }
  } catch (error) {
    return { statusHttp: 500, sucesso: false, codigo: 'CANCELAMENTO_REVERTIDO', nova_cobranca: false, message: error.message };
  }

  const travas = [];
  if (typeof opcoes.liberarTrava === 'function') {
    for (const linha of tentativas) {
      try {
        travas.push(await opcoes.liberarTrava(linha.id));
      } catch (errTrava) {
        travas.push({ ok: false, id: linha.id, message: errTrava.message });
      }
    }
  }

  return {
    statusHttp: 200,
    sucesso: true,
    ja_cancelada: false,
    venda_id: vendaId,
    nova_cobranca: false,
    fiscal_executada: false,
    tentativas_preservadas: tentativas.map((linha) => linha.id),
    travas,
    message: 'Venda interrompida cancelada. Nenhum pagamento foi capturado.'
  };
}

module.exports = {
  finalizarRecuperacaoComercial,
  avaliacaoComercial,
  cancelamentoSemCapturaPermitido,
  cancelarVendaInterrompidaSemCaptura
};
