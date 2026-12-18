'use strict';

/**
 * Persistência comercial antes da autorização TEF.
 * Não inicia autorização financeira (sem NativeHost / pinpad / TX_*).
 * Estoque só na confirmação.
 */

const db = require('../../database');
const crypto = require('crypto');
const { resolverIdempotenciaVenda } = require('./vendaIdempotencia');
const { createLegacyTxAwareHelpers } = require('../../lib/sqliteTxCompat');
const moment = require('moment');
const tefFluxoPagamento = require('../tef/tefFluxoPagamento');
const tefVinculoVendaService = require('../tef/tefVinculoVendaService');
const { gravarAuditoria } = require('../auditoria');
const { agoraLocalBrasil } = require('./VendaFinanceiroService');
const { normalizarTipoVendaItem } = require('../vendaUnidadeHelpers');
const {
  resolverParcelasMotorItemPersistencia,
  assertPersistenciaItensAlinhadaAoCabecalho,
  aplicarDistribuicaoNosItensComerciais
} = require('../fiscal/segregarItensFiscaisDocumento');
const {
  CONTRATO_RECEBIMENTO_SEQUENCIAL,
  CODIGO_BLOQUEIO_FINALIZACAO,
  ehContratoPersistenciaSequencial,
  lerStampComposicaoSequencial,
  aplicarStampComposicaoSequencial,
  mesclarPreservandoStamp,
  encerrarProtecaoComposicaoSequencial,
  deveBloquearFinalizacaoUnitaria
} = require('./composicaoSequencialStamp');
const {
  calcularDistribuicaoFiscalOficial
} = require('./calcularDistribuicaoFiscalOficial');
const {
  normalizarCpfCnpjNotaPersistencia,
  decidirSincronizacaoCpfAntesEmissao
} = require('../pdv/pdvCpfConsumidorLogica');

const STATUS_AGUARDANDO = 'aguardando_pagamento';

/**
 * DESTAXA-CPF-12 — grava CPF/CNPJ na venda pendente antes da NFC-e (sem sobrescrever outro doc).
 */
async function sincronizarCpfConsumidorAntesEmissao({
  vendaId,
  body,
  vendaRow,
  runAsyncFn
}) {
  const decisao = decidirSincronizacaoCpfAntesEmissao({
    cpfAtualVenda: vendaRow && vendaRow.cpf_cnpj_nota,
    cpfBody: body && body.cpf_cnpj_nota
  });
  if (!decisao.aplicar || !decisao.valor) {
    return vendaRow;
  }
  await runAsyncFn(
    `UPDATE vendas
     SET cpf_cnpj_nota = ?
     WHERE id = ?
       AND (cpf_cnpj_nota IS NULL OR trim(cpf_cnpj_nota) = '')`,
    [decisao.valor, vendaId]
  );
  return { ...vendaRow, cpf_cnpj_nota: decisao.valor };
}

function flagVerdadeira(valor) {
  if (valor === true || valor === 1) return true;
  const t = String(valor == null ? '' : valor).toLowerCase().trim();
  return t === '1' || t === 'true' || t === 'sim' || t === 'fiscal';
}

/**
 * Intenção de emitir NFC-e após TEF.
 * Prioridade: body emitir_fiscal → fluxo_venda → intenção persistida na resposta pendente.
 * Não dispara emissão na persistência aguardando TEF.
 */
function resolverIntencaoEmitirFiscal({ body = {}, pendente = null } = {}) {
  if (body && body.emitir_fiscal !== undefined && body.emitir_fiscal !== null && body.emitir_fiscal !== '') {
    return flagVerdadeira(body.emitir_fiscal);
  }
  const fluxo = String(body.fluxo_venda || body.fluxoVenda || '').toLowerCase().trim();
  if (fluxo === 'fiscal') return true;
  if (fluxo === 'nao_fiscal' || fluxo === 'nao-fiscal' || fluxo === 'b') return false;
  if (pendente && pendente.emitir_fiscal !== undefined && pendente.emitir_fiscal !== null) {
    return flagVerdadeira(pendente.emitir_fiscal);
  }
  return false;
}

function parseRespostaIdempotente(raw) {
  if (!raw) return null;
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(String(raw));
  } catch (_) {
    return null;
  }
}

/**
 * Núcleo fiscal pós-confirmação TEF (mesmo emitirFiscalSeSolicitado do dinheiro).
 * Não cobra CRT; só emite se intenção fiscal e valor_fiscal > 0.
 * Idempotência de NFC-e fica a cargo do emissor (reused).
 */
async function aplicarEmissaoFiscalAposConfirmacaoTef({
  vendaId,
  emitirFiscal,
  venda,
  resposta,
  emitirFiscalSeSolicitado
} = {}) {
  const base = {
    ...(resposta || {}),
    emitir_fiscal: emitirFiscal === true
  };
  if (emitirFiscal !== true || Number(venda?.valor_fiscal || 0) <= 0) {
    return { ...base, fiscal: base.fiscal != null ? base.fiscal : null };
  }
  if (typeof emitirFiscalSeSolicitado !== 'function') {
    throw new Error('emitirFiscalSeSolicitado obrigatório para emissão pós-TEF.');
  }
  const fiscal = await emitirFiscalSeSolicitado(vendaId, true, venda);
  return { ...base, fiscal: fiscal || null };
}

const {
  get: getAsync,
  all: allAsync,
  run: runAsync,
  exec: execAsync
} = createLegacyTxAwareHelpers(db);

/**
 * COR-06-R2 — BEGIN via helpers cientes de TX (sem restore manual de ALS).
 */
async function beginImmediateSafe() {
  await execAsync('BEGIN IMMEDIATE');
}

function restaurarContextoTxChamador() {
  // no-op: propriedade mantida pelo sqliteTxCompat
}

/**
 * Compat: COR-05 exportava mutex local. COR-06 delega à autoridade global (ou no-op).
 */
function withSharedSqliteConnLock(fn) {
  if (typeof db.withSqliteConnectionLock === 'function') {
    return db.withSqliteConnectionLock(fn);
  }
  return Promise.resolve().then(fn);
}

function paraCentavos(valor) {
  const numero = Number(valor);
  if (!Number.isFinite(numero)) return null;
  return Math.round(numero * 100);
}

function flagAguardar(body = {}) {
  return body.aguardar_autorizacao_tef === true
    || body.aguardar_autorizacao_tef === 1
    || String(body.aguardar_autorizacao_tef || '').toLowerCase() === 'true';
}

function montarRespostaPendente(venda, extras = {}) {
  const emitirFiscal = extras.emitir_fiscal != null
    ? flagVerdadeira(extras.emitir_fiscal)
    : flagVerdadeira(venda.emitir_fiscal);
  let resposta = {
    sucesso: true,
    id: venda.id,
    venda_id: venda.id,
    codigo: venda.codigo,
    status: STATUS_AGUARDANDO,
    status_pagamento: STATUS_AGUARDANDO,
    aguardando_autorizacao_tef: true,
    valor_fiscal: Number(venda.valor_fiscal || 0),
    valor_nao_fiscal: Number(venda.valor_nao_fiscal || 0),
    total: Number(venda.total || 0),
    tef_transacao_id: null,
    emitir_fiscal: emitirFiscal,
    fluxo_venda: emitirFiscal ? 'fiscal' : (extras.fluxo_venda || venda.fluxo_venda || 'nao_fiscal'),
    fiscal: null,
    message: 'Venda persistida aguardando autorização TEF.'
  };
  // COR-04: stamp só com autorização interna do handler dedicado (não body/booleano).
  if (extras.autorizar_stamp_sequencial === true) {
    resposta = aplicarStampComposicaoSequencial(resposta);
  }
  return resposta;
}

/**
 * COR-04 — intenção sequencial só com flag interna do endpoint dedicado.
 * Contrato no body sozinho NÃO autoriza stamp.
 */
function stampSequencialAutorizadoNaRequisicao(req = {}) {
  return req && req.__seq02StampAutorizado === true;
}

/**
 * Resolve resposta após UNIQUE / reconsulta canônica.
 * Regra: nunca devolver composicao_sequencial sem stamp persistido no banco.
 * Nunca promover unitário→sequencial (nem o inverso) por colisão de chave.
 */
function resolverRespostaAposConflitoIdempotencia({
  existente,
  solicitacaoSequencial,
  fingerprintSolicitacao = null
} = {}) {
  if (!existente) {
    return {
      ok: false,
      status: 409,
      body: {
        sucesso: false,
        codigo: 'IDEMPOTENCIA_VENDA_NAO_LOCALIZADA',
        error: 'Conflito de idempotência sem venda canônica.'
      }
    };
  }

  if (fingerprintSolicitacao
    && existente.idempotency_fingerprint
    && existente.idempotency_fingerprint !== fingerprintSolicitacao) {
    return {
      ok: false,
      status: 409,
      body: {
        sucesso: false,
        codigo: 'CHAVE_IDEMPOTENCIA_VENDA_REUTILIZADA',
        error: 'A chave já foi usada por outra solicitação de venda.',
        venda_id: existente.id
      }
    };
  }

  const stampDb = lerStampComposicaoSequencial(existente.idempotency_response_json);
  const stampedDb = stampDb.composicao_sequencial === true;

  if (solicitacaoSequencial === true && !stampedDb) {
    return {
      ok: false,
      status: 409,
      body: {
        sucesso: false,
        codigo: 'IDEMPOTENCIA_CONFLITO_MODO_RECEBIMENTO',
        error: 'Chave de idempotência associada a venda unitária; não promove a sequencial.',
        venda_id: existente.id,
        composicao_sequencial: false
      }
    };
  }

  if (solicitacaoSequencial !== true && stampedDb) {
    return {
      ok: false,
      status: 409,
      body: {
        sucesso: false,
        codigo: 'IDEMPOTENCIA_CONFLITO_MODO_RECEBIMENTO',
        error: 'Chave de idempotência associada a composição sequencial; fluxo unitário rejeitado.',
        venda_id: existente.id,
        composicao_sequencial: true
      }
    };
  }

  const pendente = String(existente.status) === STATUS_AGUARDANDO
    || String(existente.status_pagamento) === STATUS_AGUARDANDO;
  if (!pendente) {
    if (existente.idempotency_response_json) {
      const cached = parseRespostaIdempotente(existente.idempotency_response_json);
      if (cached) {
        return { ok: true, status: 200, body: cached, venda: existente };
      }
    }
    return {
      ok: false,
      status: 409,
      body: {
        sucesso: false,
        codigo: 'VENDA_JA_FINALIZADA',
        error: 'Já existe venda com esta chave de idempotência.',
        venda_id: existente.id,
        status: existente.status
      }
    };
  }

  const cached = parseRespostaIdempotente(existente.idempotency_response_json);
  if (cached && typeof cached === 'object') {
    // Resposta canônica = o que está no banco (mesclar só para preservar stamp já persistido).
    const canonica = mesclarPreservandoStamp({ ...cached }, existente.idempotency_response_json);
    if (stampedDb) {
      if (canonica.composicao_sequencial !== true) {
        return {
          ok: false,
          status: 500,
          body: {
            sucesso: false,
            codigo: 'STAMP_INCONSISTENTE',
            error: 'Stamp persistido inconsistente na resposta canônica.'
          }
        };
      }
    } else if (canonica.composicao_sequencial === true) {
      delete canonica.composicao_sequencial;
      delete canonica.contrato_recebimento;
      delete canonica.composicao_sequencial_stamp_em;
    }
    return { ok: true, status: 200, body: canonica, venda: existente };
  }

  const fallback = montarRespostaPendente(existente, {
    emitir_fiscal: resolverIntencaoEmitirFiscal({ pendente: null }),
    autorizar_stamp_sequencial: false
  });
  return { ok: true, status: 200, body: fallback, venda: existente };
}

/**
 * Entrada explícita SEQ-02: autoriza stamp via contexto interno e delega.
 * Preserva endpoint unitário (POST /vendas com aguardar sem flag interna).
 */
/**
 * COR-07 — aplica composição fiscal oficial (Motor) ao payload sequencial.
 * Não promove total operacional a valor_fiscal.
 */
async function aplicarComposicaoFiscalOficialNoBody(body = {}) {
  const itens = Array.isArray(body.itens) ? body.itens : [];
  const total = Math.round(Number(body.total || 0) * 100) / 100;
  const dist = await calcularDistribuicaoFiscalOficial(db, {
    itens,
    emitir_fiscal: body.emitir_fiscal,
    venda_fiscal: body.venda_fiscal,
    fluxo_venda: body.fluxo_venda,
    desconto: body.desconto,
    acrescimo: body.acrescimo,
    pagamentos: Array.isArray(body.pagamentos) ? body.pagamentos : []
  });
  if (!dist.sucesso) {
    const err = new Error(dist.error || 'Falha ao calcular distribuição fiscal.');
    err.statusCode = 400;
    err.codigo = dist.codigo || 'DISTRIBUICAO_FISCAL_FALHOU';
    throw err;
  }

  const valorFiscal = Math.round(Number(dist.valor_fiscal || 0) * 100) / 100;
  const valorNaoFiscal = Math.round(Number(dist.valor_nao_fiscal || 0) * 100) / 100;
  if (paraCentavos(valorFiscal) + paraCentavos(valorNaoFiscal) !== paraCentavos(total)) {
    const err = new Error('Distribuição fiscal oficial diverge do total operacional da venda.');
    err.statusCode = 400;
    err.codigo = 'VENDA_DISTRIBUICAO_DIVERGENTE';
    err.detalhe = { valorFiscal, valorNaoFiscal, total };
    throw err;
  }

  const itensComParcelas = Array.isArray(dist.itens_com_parcelas) && dist.itens_com_parcelas.length
    ? dist.itens_com_parcelas
    : aplicarDistribuicaoNosItensComerciais(itens, dist.itens || []);

  return {
    ...body,
    valor_fiscal: valorFiscal,
    valor_nao_fiscal: valorNaoFiscal,
    itens: itensComParcelas,
    __composicao_fiscal_oficial: true,
    __composicao_fiscal_origem: 'motor_unitario_cor07'
  };
}

function normalizarRecebimentosDinheiro(recebimentos = [], totalVenda) {
  if (!Array.isArray(recebimentos)) {
    const error = new Error('Recebimentos sequenciais devem ser uma lista.');
    error.statusCode = 400;
    error.codigo = 'RECEBIMENTOS_SEQUENCIAIS_INVALIDOS';
    throw error;
  }
  const normalizados = [];
  const chaves = new Set();
  for (const recebimento of recebimentos) {
    const forma = String(recebimento && recebimento.forma_pagamento || '').toLowerCase().trim();
    const valorCentavos = paraCentavos(recebimento && recebimento.valor);
    const chave = String(recebimento && recebimento.idempotency_key || '').trim();
    if (!['dinheiro', 'especie', 'cash'].includes(forma)
      || valorCentavos == null || valorCentavos <= 0
      || !chave || chave.length > 200 || chaves.has(chave)) {
      const error = new Error('Recebimento em dinheiro inválido ou duplicado.');
      error.statusCode = 400;
      error.codigo = 'RECEBIMENTO_DINHEIRO_INVALIDO';
      throw error;
    }
    chaves.add(chave);
    normalizados.push({
      forma_pagamento: 'dinheiro',
      valor: valorCentavos / 100,
      parcelas: 1,
      idempotency_key: chave,
      status: 'confirmado_servidor',
      origem: 'PDV_SEQUENCIAL'
    });
  }
  const somaCentavos = normalizados.reduce((sum, item) => sum + paraCentavos(item.valor), 0);
  if (somaCentavos > paraCentavos(totalVenda)) {
    const error = new Error('Recebimentos em dinheiro excedem o total operacional.');
    error.statusCode = 409;
    error.codigo = 'RECEBIMENTOS_EXCEDEM_TOTAL';
    throw error;
  }
  return normalizados;
}

function historicoRecebimentosDinheiro(cached = {}) {
  const historico = {};
  if (cached.composicao_sequencial_recebimentos_dinheiro_historico
    && typeof cached.composicao_sequencial_recebimentos_dinheiro_historico === 'object') {
    for (const [chave, valor] of Object.entries(
      cached.composicao_sequencial_recebimentos_dinheiro_historico
    )) {
      const centavos = paraCentavos(valor);
      if (chave && centavos != null) historico[String(chave)] = centavos / 100;
    }
  }
  return historico;
}

function dividirRecebimentoDinheiroPorAB(recebimentos, valorFiscal, valorNaoFiscal) {
  const totalDinheiro = recebimentos.reduce(
    (sum, item) => sum + paraCentavos(item.valor),
    0
  );
  if (!totalDinheiro) return [];
  const totalFiscal = paraCentavos(valorFiscal) || 0;
  const totalNaoFiscal = paraCentavos(valorNaoFiscal) || 0;
  const totalComposicao = totalFiscal + totalNaoFiscal;
  const valorA = totalComposicao > 0
    ? Math.round(totalDinheiro * totalFiscal / totalComposicao)
    : 0;
  const linhas = [];
  if (valorA > 0) linhas.push({ tipo_recebimento: 'fiscal', valor: valorA / 100 });
  if (totalDinheiro - valorA > 0) {
    linhas.push({ tipo_recebimento: 'nao_fiscal', valor: (totalDinheiro - valorA) / 100 });
  }
  return linhas;
}

async function substituirRecebimentosDinheiroPersistidos(vendaId, recebimentos, valorFiscal, valorNaoFiscal, operadorId = null) {
  await runAsync(
    `DELETE FROM venda_recebimentos
     WHERE venda_id = ?
       AND tef_transacao_id IS NULL
       AND LOWER(TRIM(COALESCE(forma_pagamento, ''))) IN ('dinheiro','especie','cash')`,
    [vendaId]
  );
  await runAsync(
    `DELETE FROM venda_pagamentos
     WHERE venda_id = ?
       AND tef_transacao_id IS NULL
       AND LOWER(TRIM(COALESCE(forma_pagamento, ''))) IN ('dinheiro','especie','cash')`,
    [vendaId]
  );
  const linhas = dividirRecebimentoDinheiroPorAB(recebimentos, valorFiscal, valorNaoFiscal);
  for (const linha of linhas) {
    await runAsync(
      `INSERT INTO venda_recebimentos
       (venda_id, tipo_recebimento, forma_pagamento, valor, tef_transacao_id, nsu, autorizacao, status)
       VALUES (?, ?, 'dinheiro', ?, NULL, NULL, NULL, 'aprovado')`,
      [vendaId, linha.tipo_recebimento, linha.valor]
    );
    const pagamentosCols = await allAsync('PRAGMA table_info(venda_pagamentos)', []);
    const nomesPagamentos = new Set(pagamentosCols.map((col) => String(col.name)));
    if (nomesPagamentos.has('confirmacao_modalidade')
      && nomesPagamentos.has('confirmacao_manual')
      && nomesPagamentos.has('operador_id')
      && nomesPagamentos.has('confirmado_em')) {
      await runAsync(
        `INSERT INTO venda_pagamentos
         (venda_id, forma_pagamento, valor, tipo_recebimento,
          tef_transacao_id, tef_nsu, tef_autorizacao, tef_bandeira, tef_adquirente,
          tef_comprovante_cliente, tef_comprovante_estabelecimento,
          confirmacao_modalidade, confirmacao_manual, operador_id, confirmado_em)
         VALUES (?, 'dinheiro', ?, ?, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
                 'confirmado_servidor', 1, ?, CURRENT_TIMESTAMP)`,
        [vendaId, linha.valor, linha.tipo_recebimento, operadorId]
      );
    } else {
      await runAsync(
        `INSERT INTO venda_pagamentos
         (venda_id, forma_pagamento, valor, tipo_recebimento,
          tef_transacao_id, tef_nsu, tef_autorizacao, tef_bandeira, tef_adquirente,
          tef_comprovante_cliente, tef_comprovante_estabelecimento)
         VALUES (?, 'dinheiro', ?, ?, NULL, NULL, NULL, NULL, NULL, NULL, NULL)`,
        [vendaId, linha.valor, linha.tipo_recebimento]
      );
    }
  }
}

async function sincronizarPagamentosEletronicosSequenciaisPersistidos(
  vendaId,
  recebimentosDinheiro,
  transacoesAprovadas,
  valorFiscal,
  valorNaoFiscal
) {
  const linhasDinheiro = dividirRecebimentoDinheiroPorAB(
    recebimentosDinheiro,
    valorFiscal,
    valorNaoFiscal
  );
  let fiscalRestante = paraCentavos(valorFiscal)
    - linhasDinheiro
      .filter((linha) => linha.tipo_recebimento === 'fiscal')
      .reduce((soma, linha) => soma + paraCentavos(linha.valor), 0);
  if (fiscalRestante < 0) fiscalRestante = 0;

  for (const tef of transacoesAprovadas || []) {
    const tefId = Number(tef.id);
    if (!Number.isInteger(tefId) || tefId <= 0) continue;
    const valorTef = paraCentavos(tef.valor);
    if (valorTef == null || valorTef <= 0) continue;

    const tipoRecebimento = fiscalRestante >= valorTef
      ? 'fiscal'
      : 'nao_fiscal';
    if (tipoRecebimento === 'fiscal') {
      fiscalRestante -= valorTef;
    }

    const existentesRecebimento = await allAsync(
      `SELECT id, tipo_recebimento, forma_pagamento, valor, nsu, autorizacao, status
       FROM venda_recebimentos
       WHERE venda_id = ? AND tef_transacao_id = ?`,
      [vendaId, tefId]
    );
    if (existentesRecebimento.length > 1) {
      throw Object.assign(
        new Error('Duplicidade existente em venda_recebimentos para a mesma transação TEF.'),
        { codigo: 'SEQ_RECEBIMENTO_TEF_DUPLICADO', statusCode: 409 }
      );
    }
    if (existentesRecebimento.length === 0) {
      await runAsync(
        `INSERT INTO venda_recebimentos
         (venda_id, tipo_recebimento, forma_pagamento, valor, tef_transacao_id, nsu, autorizacao, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'aprovado')`,
        [
          vendaId,
          tipoRecebimento,
          tef.tipo || 'cartao_debito',
          valorTef / 100,
          tefId,
          tef.nsu || null,
          tef.autorizacao || null
        ]
      );
    } else {
      const atual = existentesRecebimento[0];
      if (paraCentavos(atual.valor) !== valorTef
        || String(atual.tipo_recebimento || '').toLowerCase() !== tipoRecebimento
        || String(atual.forma_pagamento || '').toLowerCase() !== String(tef.tipo || 'cartao_debito').toLowerCase()) {
        throw Object.assign(
          new Error('Recebimento TEF existente diverge da transação aprovada persistida.'),
          { codigo: 'SEQ_RECEBIMENTO_TEF_DIVERGENTE', statusCode: 409 }
        );
      }
      await runAsync(
        `UPDATE venda_recebimentos
         SET nsu = ?, autorizacao = ?, status = 'aprovado'
         WHERE id = ? AND venda_id = ? AND tef_transacao_id = ?`,
        [tef.nsu || null, tef.autorizacao || null, atual.id, vendaId, tefId]
      );
    }

    const existentesPagamento = await allAsync(
      `SELECT id, forma_pagamento, valor, tipo_recebimento,
              tef_nsu, tef_autorizacao, tef_bandeira, tef_adquirente
       FROM venda_pagamentos
       WHERE venda_id = ? AND tef_transacao_id = ?`,
      [vendaId, tefId]
    );
    if (existentesPagamento.length > 1) {
      throw Object.assign(
        new Error('Duplicidade existente em venda_pagamentos para a mesma transação TEF.'),
        { codigo: 'SEQ_PAGAMENTO_TEF_DUPLICADO', statusCode: 409 }
      );
    }
    if (existentesPagamento.length === 0) {
      await runAsync(
        `INSERT INTO venda_pagamentos
         (venda_id, forma_pagamento, valor, tipo_recebimento,
          tef_transacao_id, tef_nsu, tef_autorizacao, tef_bandeira, tef_adquirente,
          tef_comprovante_cliente, tef_comprovante_estabelecimento)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          vendaId,
          tef.tipo || 'cartao_debito',
          valorTef / 100,
          tipoRecebimento,
          tefId,
          tef.nsu || null,
          tef.autorizacao || null,
          tef.bandeira || null,
          tef.adquirente || null,
          tef.comprovante_cliente || null,
          tef.comprovante_estabelecimento || null
        ]
      );
    } else {
      const atual = existentesPagamento[0];
      if (paraCentavos(atual.valor) !== valorTef
        || String(atual.tipo_recebimento || '').toLowerCase() !== tipoRecebimento
        || String(atual.forma_pagamento || '').toLowerCase() !== String(tef.tipo || 'cartao_debito').toLowerCase()) {
        throw Object.assign(
          new Error('Pagamento TEF existente diverge da transação aprovada persistida.'),
          { codigo: 'SEQ_PAGAMENTO_TEF_DIVERGENTE', statusCode: 409 }
        );
      }
      await runAsync(
        `UPDATE venda_pagamentos
         SET tef_nsu = ?, tef_autorizacao = ?, tef_bandeira = ?,
             tef_adquirente = ?, tef_comprovante_cliente = ?,
             tef_comprovante_estabelecimento = ?
         WHERE id = ? AND venda_id = ? AND tef_transacao_id = ?`,
        [
          tef.nsu || null,
          tef.autorizacao || null,
          tef.bandeira || null,
          tef.adquirente || null,
          tef.comprovante_cliente || null,
          tef.comprovante_estabelecimento || null,
          atual.id,
          vendaId,
          tefId
        ]
      );
    }
  }
}

function hashComposicaoSequencial(recebimentos, transacoes, total, chavesInconclusivas = []) {
  const snapshot = {
    total_centavos: paraCentavos(total),
    dinheiro: recebimentos.map((item) => [item.idempotency_key, paraCentavos(item.valor)]),
    tef: transacoes.map((item) => [
      Number(item.id),
      String(item.status || ''),
      String(item.tipo || ''),
      paraCentavos(item.valor),
      Number(item.parcelas || 1),
      String(item.idempotency_key || '')
    ]).sort((a, b) => a[0] - b[0]),
    tef_inconclusivo: [...chavesInconclusivas].sort()
  };
  return crypto.createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
}

function validarEscopoComposicaoSequencial(req, venda) {
  const campos = [
    ['caixa_sessao_id', req.caixaSessaoId],
    ['caixa_id', req.caixaId],
    ['terminal_id', req.terminalId],
    ['operador_id', req.operadorId]
  ];
  let escopoCorrespondente = false;
  for (const [campo, valorRequisicao] of campos) {
    const valorVenda = venda[campo];
    if (valorVenda == null || valorRequisicao == null) continue;
    if (Number(valorVenda) !== Number(valorRequisicao)) return false;
    escopoCorrespondente = true;
  }
  return escopoCorrespondente;
}

function classificarEstadoTransacaoSequencial(statusOuTransacao) {
  const { decidirResultado, RESULTADOS } = require('./vendaReconciliacaoInterrompida');
  const transacao = statusOuTransacao && typeof statusOuTransacao === 'object'
    ? statusOuTransacao
    : null;
  if (!transacao) {
    const normalizado = String(statusOuTransacao || '').toLowerCase().trim();
    if (normalizado === 'aprovado') return 'aprovado';
    if (['negado', 'recusado', 'reprovado', 'cancelado'].includes(normalizado)) return 'recusado';
    if (['erro', 'nao_realizada', 'não_realizada', 'inexistente'].includes(normalizado)) return 'sem_efeito';
    return 'inconclusivo';
  }
  const resultado = decidirResultado({
    ...transacao,
    financialState: transacao.financialState || transacao.estado_financeiro
  });
  if (resultado === RESULTADOS.APROVADO_CONFIRMADO) return 'aprovado';
  if (resultado === RESULTADOS.RECUSADO_CONFIRMADO) return 'recusado';
  if (resultado === RESULTADOS.NAO_REALIZADO_CONFIRMADO) return 'sem_efeito';
  return 'inconclusivo';
}

async function confirmarFechamentoMultiTefSequencial(req, res, deps = {}) {
  const vendaId = Number(req.params && req.params.id);
  const depsSeguros = deps && typeof deps === 'object' ? deps : {};
  const emitirFiscalSeSolicitado = depsSeguros.emitirFiscalSeSolicitado
    || require('./VendaFiscalService').emitirFiscalSeSolicitado;

  if (!Number.isInteger(vendaId) || vendaId <= 0) {
    return res.status(400).json({ sucesso: false, codigo: 'VENDA_ID_INVALIDO', error: 'venda_id inválido.' });
  }

  try {
    const venda = await getAsync(
      `SELECT id, codigo, total, desconto, status, status_pagamento, valor_fiscal,
              valor_nao_fiscal, forma_pagamento, tef_transacao_id, cpf_cnpj_nota,
              idempotency_response_json, caixa_sessao_id, caixa_id, terminal_id, operador_id
       FROM vendas WHERE id = ?`,
      [vendaId]
    );
    if (!venda) {
      return res.status(404).json({ sucesso: false, codigo: 'VENDA_INEXISTENTE', error: 'Venda não encontrada.' });
    }
    if (!validarEscopoComposicaoSequencial(req, venda)) {
      return res.status(403).json({
        sucesso: false,
        codigo: 'ESCOPO_VENDA_SEQUENCIAL_DIVERGENTE',
        error: 'O caixa, terminal ou operador não corresponde à venda pendente.'
      });
    }

    const cached = parseRespostaIdempotente(venda.idempotency_response_json) || {};
    const stamp = lerStampComposicaoSequencial(cached);
    if (!stamp.protecao_ativa) {
      return res.status(409).json({
        sucesso: false,
        codigo: 'COMPOSICAO_SEQUENCIAL_INATIVA',
        error: 'A venda não possui composição sequencial ativa.'
      });
    }

    const jaConcluida = String(venda.status || '').toLowerCase() === 'concluida'
      && String(venda.status_pagamento || '').toLowerCase() === 'quitada';
    if (jaConcluida && cached.composicao_sequencial_confirmada === true) {
      return res.status(200).json({
        ...cached,
        sucesso: true,
        ja_confirmada: true,
        venda_id: vendaId,
        composicao_sequencial: true,
        codigo: cached.codigo || 'SEQ_FECHAMENTO_IDEMPOTENTE'
      });
    }

    const pendente = String(venda.status || '').toLowerCase() === STATUS_AGUARDANDO
      || String(venda.status_pagamento || '').toLowerCase() === STATUS_AGUARDANDO;
    if (!pendente) {
      return res.status(409).json({
        sucesso: false,
        codigo: 'VENDA_NAO_AGUARDA_TEF',
        error: 'Venda não está aguardando composição sequencial.'
      });
    }

    await beginImmediateSafe();
    restaurarContextoTxChamador();
    try {
      let vendaAtual = await getAsync(
        `SELECT id, codigo, total, desconto, status, status_pagamento, valor_fiscal,
                valor_nao_fiscal, forma_pagamento, tef_transacao_id, cpf_cnpj_nota,
                idempotency_response_json
         FROM vendas WHERE id = ?`,
        [vendaId]
      );
      if (String(vendaAtual.status || '').toLowerCase() === 'concluida'
        && String(vendaAtual.status_pagamento || '').toLowerCase() === 'quitada') {
        const cachedConcluido = parseRespostaIdempotente(vendaAtual.idempotency_response_json) || {};
        if (cachedConcluido.composicao_sequencial_confirmada === true) {
          await execAsync('ROLLBACK');
          return res.status(200).json({
            ...cachedConcluido,
            sucesso: true,
            ja_confirmada: true,
            venda_id: vendaId,
            composicao_sequencial: true
          });
        }
      }
      if (!vendaAtual
        || (String(vendaAtual.status || '').toLowerCase() !== STATUS_AGUARDANDO
          && String(vendaAtual.status_pagamento || '').toLowerCase() !== STATUS_AGUARDANDO)) {
        throw Object.assign(new Error('A venda deixou de estar aguardando composição sequencial.'), {
          code: 'VENDA_CONFIRMAR_RACE',
          statusCode: 409
        });
      }
      // DESTAXA-CPF-12 — CPF da confirmação entra na venda antes da NFC-e.
      vendaAtual = await sincronizarCpfConsumidorAntesEmissao({
        vendaId,
        body: req.body || {},
        vendaRow: vendaAtual,
        runAsyncFn: runAsync
      });
      const cachedAtual = parseRespostaIdempotente(vendaAtual.idempotency_response_json) || {};
      const stampAtual = lerStampComposicaoSequencial(cachedAtual);
      if (!stampAtual.protecao_ativa || cachedAtual.composicao_sequencial_valida !== true) {
        throw Object.assign(new Error('A composição fiscal sequencial não está válida.'), {
          code: 'SEQ_COMPOSICAO_FISCAL_INVALIDA',
          statusCode: 409
        });
      }

      const transacoes = await allAsync(
        `SELECT id, status, tipo, valor, parcelas, idempotency_key, nsu, autorizacao,
                bandeira, adquirente, comprovante_cliente, comprovante_estabelecimento,
                CASE WHEN json_valid(payload_retorno) THEN json_extract(payload_retorno, '$.financialState') ELSE NULL END AS estado_financeiro
         FROM tef_transacoes
         WHERE venda_id = ?
         ORDER BY id`,
        [vendaId]
      );
      const inconclusivas = transacoes.filter(
        (item) => classificarEstadoTransacaoSequencial(item) === 'inconclusivo'
      );
      const aprovadas = transacoes.filter(
        (item) => classificarEstadoTransacaoSequencial(item) === 'aprovado'
      );
      // `sem_efeito` e `recusado`/`negado` (tentativa abandonada sem captura) NÃO travam
      // o fechamento: o operador pode trocar de forma (ex.: PIX negado → débito+crédito).
      // Só pendências inconclusivas (ainda podem liquidar) bloqueiam S3.
      if (inconclusivas.length) {
        throw Object.assign(new Error('Existem operações eletrônicas inconclusivas na composição.'), {
          code: 'SEQ_TEF_INCONCLUSIVO',
          statusCode: 409,
          detalhes: {
            inconclusivas: inconclusivas.map((item) => Number(item.id))
          }
        });
      }

      const recebimentosDinheiro = Array.isArray(
        cachedAtual.composicao_sequencial_recebimentos_dinheiro
      ) ? cachedAtual.composicao_sequencial_recebimentos_dinheiro : [];
      const dinheiroCentavos = recebimentosDinheiro.reduce(
        (soma, item) => soma + paraCentavos(item.valor),
        0
      );
      const tefCentavos = aprovadas.reduce(
        (soma, item) => soma + paraCentavos(item.valor),
        0
      );
      const totalCentavos = paraCentavos(vendaAtual.total);
      if (dinheiroCentavos + tefCentavos !== totalCentavos) {
        throw Object.assign(new Error('Saldo da composição não está zerado ou diverge do total da venda.'), {
          code: 'SEQ_COMPOSICAO_SALDO_PENDENTE',
          statusCode: 409,
          detalhes: {
            dinheiro_centavos: dinheiroCentavos,
            tef_centavos: tefCentavos,
            total_centavos: totalCentavos
          }
        });
      }

      await substituirRecebimentosDinheiroPersistidos(
        vendaId,
        recebimentosDinheiro,
        Number(vendaAtual.valor_fiscal || 0),
        Number(vendaAtual.valor_nao_fiscal || 0),
        req.operadorId || null
      );

      const totalFiscal = paraCentavos(vendaAtual.valor_fiscal || 0);
      const totalNaoFiscal = paraCentavos(vendaAtual.valor_nao_fiscal || 0);
      const linhasDinheiro = dividirRecebimentoDinheiroPorAB(
        recebimentosDinheiro,
        totalFiscal / 100,
        totalNaoFiscal / 100
      );
      const dinheiroFiscalCentavos = linhasDinheiro
        .filter((linha) => linha.tipo_recebimento === 'fiscal')
        .reduce((soma, linha) => soma + paraCentavos(linha.valor), 0);
      let fiscalEletronicoRestante = totalFiscal - dinheiroFiscalCentavos;

      for (const tef of aprovadas) {
        const existentesRecebimento = await getAsync(
          `SELECT id FROM venda_recebimentos
           WHERE venda_id = ? AND tef_transacao_id = ? LIMIT 1`,
          [vendaId, tef.id]
        );
        const existentesPagamento = await getAsync(
          `SELECT id FROM venda_pagamentos
           WHERE venda_id = ? AND tef_transacao_id = ? LIMIT 1`,
          [vendaId, tef.id]
        );
        const valorTef = paraCentavos(tef.valor);
        const tipoRecebimento = fiscalEletronicoRestante >= valorTef
          ? 'fiscal'
          : 'nao_fiscal';
        if (tipoRecebimento === 'fiscal') fiscalEletronicoRestante -= valorTef;

        if (!existentesRecebimento) {
          await runAsync(
            `INSERT INTO venda_recebimentos
             (venda_id, tipo_recebimento, forma_pagamento, valor, tef_transacao_id, nsu, autorizacao, status)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'aprovado')`,
            [
              vendaId,
              tipoRecebimento,
              tef.tipo || 'cartao_debito',
              valorTef / 100,
              tef.id,
              tef.nsu || null,
              tef.autorizacao || null
            ]
          );
        }
        if (!existentesPagamento) {
          await runAsync(
            `INSERT INTO venda_pagamentos
             (venda_id, forma_pagamento, valor, tipo_recebimento,
              tef_transacao_id, tef_nsu, tef_autorizacao, tef_bandeira, tef_adquirente,
              tef_comprovante_cliente, tef_comprovante_estabelecimento)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              vendaId,
              tef.tipo || 'cartao_debito',
              valorTef / 100,
              tipoRecebimento,
              tef.id,
              tef.nsu || null,
              tef.autorizacao || null,
              tef.bandeira || null,
              tef.adquirente || null,
              tef.comprovante_cliente || null,
              tef.comprovante_estabelecimento || null
            ]
          );
        }
      }

      await runAsync(
        `UPDATE vendas
         SET status = 'concluida',
             status_pagamento = 'quitada',
             tef_transacao_id = ?,
             forma_pagamento = 'misto'
         WHERE id = ?
           AND (status = ? OR status_pagamento = ?)`,
        [
          aprovadas.length ? aprovadas[aprovadas.length - 1].id : vendaAtual.tef_transacao_id,
          vendaId,
          STATUS_AGUARDANDO,
          STATUS_AGUARDANDO
        ]
      );

      const itens = await allAsync(
        `SELECT id, produto_id, quantidade_fiscal, quantidade_nao_fiscal, quantidade
         FROM vendas_itens WHERE venda_id = ?`,
        [vendaId]
      );
      for (const item of itens) {
        const qFiscal = Number(item.quantidade_fiscal || 0);
        const qNao = Number(item.quantidade_nao_fiscal || 0);
        const qTotal = qFiscal + qNao > 0 ? qFiscal + qNao : Number(item.quantidade || 0);
        if (qTotal <= 0) continue;
        await runAsync(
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

      const emitirFiscal = resolverIntencaoEmitirFiscal({ body: req.body, pendente: cachedAtual });
      const resposta = {
        sucesso: true,
        id: vendaId,
        venda_id: vendaId,
        codigo: vendaAtual.codigo,
        status: 'concluida',
        status_pagamento: 'quitada',
        tef_transacao_id: aprovadas.length ? aprovadas[aprovadas.length - 1].id : null,
        total: Number(vendaAtual.total),
        valor_fiscal: Number(vendaAtual.valor_fiscal || 0),
        valor_nao_fiscal: Number(vendaAtual.valor_nao_fiscal || 0),
        emitir_fiscal: emitirFiscal,
        fluxo_venda: emitirFiscal ? 'fiscal' : 'nao_fiscal',
        fiscal: null,
        composicao_sequencial: true,
        composicao_sequencial_confirmada: true,
        composicao_sequencial_hash: cachedAtual.composicao_sequencial_hash,
        operacoes_eletronicas: aprovadas.map((item) => Number(item.id)),
        message: 'Venda sequencial concluída uma única vez com todas as operações confirmadas.',
        ja_confirmada: false
      };
      const respostaComStamp = mesclarPreservandoStamp(resposta, vendaAtual.idempotency_response_json);
      await runAsync(
        'UPDATE vendas SET idempotency_response_json = ? WHERE id = ?',
        [JSON.stringify(respostaComStamp), vendaId]
      );

      await execAsync('COMMIT');

      let respostaComFiscal = respostaComStamp;
      if (emitirFiscal && Number(vendaAtual.valor_fiscal || 0) > 0) {
        respostaComFiscal = await aplicarEmissaoFiscalAposConfirmacaoTef({
          vendaId,
          emitirFiscal: true,
          venda: {
            ...vendaAtual,
            status: 'concluida',
            status_pagamento: 'quitada'
          },
          resposta: respostaComStamp,
          emitirFiscalSeSolicitado
        });
        respostaComFiscal.composicao_sequencial_confirmada = true;
        const fiscalComStamp = mesclarPreservandoStamp(
          respostaComFiscal,
          vendaAtual.idempotency_response_json
        );
        await runAsync(
          'UPDATE vendas SET idempotency_response_json = ? WHERE id = ?',
          [JSON.stringify(fiscalComStamp), vendaId]
        );
        respostaComFiscal = fiscalComStamp;
      }

      return res.status(200).json(respostaComFiscal);
    } catch (error) {
      try { await execAsync('ROLLBACK'); } catch (_) { /* ignore */ }
      throw error;
    }
  } catch (error) {
    console.error('confirmarFechamentoMultiTefSequencial:', error);
    const status = error.statusCode || (error.code === 'VENDA_CONFIRMAR_RACE' ? 409 : 500);
    return res.status(status).json({
      sucesso: false,
      codigo: error.code || 'SEQ_FECHAMENTO_FALHOU',
      error: error.message || 'Falha ao confirmar fechamento sequencial multi-TEF.',
      detalhes: error.detalhes || null
    });
  }
}

async function recomporComposicaoFiscalSequencial(req, res) {
  const vendaId = Number(req.params && req.params.id);
  if (!Number.isInteger(vendaId) || vendaId <= 0) {
    return res.status(400).json({ sucesso: false, codigo: 'VENDA_ID_INVALIDO' });
  }

  try {
    const venda = await getAsync(
      `SELECT id, total, desconto, valor_fiscal, valor_nao_fiscal,
              status, status_pagamento, caixa_sessao_id, caixa_id, terminal_id,
              operador_id, idempotency_response_json
       FROM vendas WHERE id = ?`,
      [vendaId]
    );
    if (!venda) {
      return res.status(404).json({ sucesso: false, codigo: 'VENDA_INEXISTENTE' });
    }
    const pendente = String(venda.status) === STATUS_AGUARDANDO
      || String(venda.status_pagamento) === STATUS_AGUARDANDO;
    const cached = parseRespostaIdempotente(venda.idempotency_response_json) || {};
    const stamp = lerStampComposicaoSequencial(cached);
    if (!pendente || !stamp.protecao_ativa) {
      return res.status(409).json({
        sucesso: false,
        codigo: 'COMPOSICAO_SEQUENCIAL_FORA_DE_ESTADO',
        error: 'A venda não está pendente com a proteção sequencial ativa.'
      });
    }
    if (!validarEscopoComposicaoSequencial(req, venda)) {
      return res.status(403).json({
        sucesso: false,
        codigo: 'ESCOPO_VENDA_SEQUENCIAL_DIVERGENTE',
        error: 'O caixa, terminal ou operador não corresponde à venda pendente.'
      });
    }

    const anteriores = Array.isArray(cached.composicao_sequencial_recebimentos_dinheiro)
      ? cached.composicao_sequencial_recebimentos_dinheiro
      : [];
    const chavesPendentesSalvas = Array.isArray(cached.composicao_sequencial_tef_inconclusivo_chaves)
      ? cached.composicao_sequencial_tef_inconclusivo_chaves.map(String)
      : [];
    const novos = normalizarRecebimentosDinheiro(
      req.body && req.body.recebimentos_dinheiro || [],
      venda.total
    );
    const historico = historicoRecebimentosDinheiro(cached);
    for (const item of anteriores) {
      const chave = String(item.idempotency_key || '').trim();
      if (chave && historico[chave] == null) {
        historico[chave] = Number(item.valor);
      }
    }
    for (const item of novos) {
      const anterior = historico[item.idempotency_key];
      if (anterior != null && paraCentavos(anterior) !== paraCentavos(item.valor)) {
        return res.status(409).json({
          sucesso: false,
          codigo: 'RECEBIMENTO_DINHEIRO_IDEMPOTENCIA_CONFLITO',
          error: 'Uma chave de recebimento em dinheiro foi reutilizada com outro valor.'
        });
      }
      historico[item.idempotency_key] = Number(item.valor);
    }
    const dinheiro = novos;
    if (dinheiro.reduce((sum, item) => sum + paraCentavos(item.valor), 0) > paraCentavos(venda.total)) {
      return res.status(409).json({
        sucesso: false,
        codigo: 'RECEBIMENTOS_EXCEDEM_TOTAL',
        error: 'Recebimentos em dinheiro excedem o total operacional.'
      });
    }

    const transacoes = await allAsync(
      `SELECT id, status, tipo, valor, parcelas, idempotency_key,
              nsu, autorizacao, bandeira, adquirente,
              comprovante_cliente, comprovante_estabelecimento,
              CASE WHEN json_valid(payload_retorno) THEN json_extract(payload_retorno, '$.financialState') ELSE NULL END AS estado_financeiro
       FROM tef_transacoes WHERE venda_id = ? ORDER BY id`,
      [vendaId]
    );
    const snapshotTransacoes = JSON.stringify(transacoes.map((item) => [
      Number(item.id), String(item.status || ''), String(item.tipo || ''),
      paraCentavos(item.valor), Number(item.parcelas || 1), String(item.idempotency_key || '')
    ]));
    const snapshotDinheiroAnterior = JSON.stringify(anteriores);
    const snapshotHistoricoAnterior = JSON.stringify(
      historicoRecebimentosDinheiro(cached)
    );
    const snapshotChavesPendentes = JSON.stringify(chavesPendentesSalvas);
    async function iniciarTransacaoSeSnapshotIntacto() {
      await beginImmediateSafe();
      const vendaAtual = await getAsync(
        `SELECT total, status, status_pagamento, caixa_sessao_id, caixa_id,
                terminal_id, operador_id, idempotency_response_json
         FROM vendas WHERE id = ?`,
        [vendaId]
      );
      const cachedAtual = parseRespostaIdempotente(vendaAtual && vendaAtual.idempotency_response_json) || {};
      const transacoesAtuais = await allAsync(
        `SELECT id, status, tipo, valor, parcelas, idempotency_key
         FROM tef_transacoes WHERE venda_id = ? ORDER BY id`,
        [vendaId]
      );
      const snapshotAtual = JSON.stringify(transacoesAtuais.map((item) => [
        Number(item.id), String(item.status || ''), String(item.tipo || ''),
        paraCentavos(item.valor), Number(item.parcelas || 1), String(item.idempotency_key || '')
      ]));
      const statusPendente = vendaAtual
        && (String(vendaAtual.status) === STATUS_AGUARDANDO
          || String(vendaAtual.status_pagamento) === STATUS_AGUARDANDO);
      const escopoIntacto = vendaAtual && validarEscopoComposicaoSequencial(req, vendaAtual);
      const stampAtual = lerStampComposicaoSequencial(vendaAtual && vendaAtual.idempotency_response_json);
      const cashIntacto = JSON.stringify(
        Array.isArray(cachedAtual.composicao_sequencial_recebimentos_dinheiro)
          ? cachedAtual.composicao_sequencial_recebimentos_dinheiro
          : []
      ) === snapshotDinheiroAnterior;
      const chavesIntactas = JSON.stringify(
        Array.isArray(cachedAtual.composicao_sequencial_tef_inconclusivo_chaves)
          ? cachedAtual.composicao_sequencial_tef_inconclusivo_chaves.map(String)
          : []
      ) === snapshotChavesPendentes;
      const historicoIntacto = JSON.stringify(
        historicoRecebimentosDinheiro(cachedAtual)
      ) === snapshotHistoricoAnterior;
      if (!statusPendente || !escopoIntacto || !stampAtual.protecao_ativa || !cashIntacto
        || !chavesIntactas || !historicoIntacto || snapshotAtual !== snapshotTransacoes
        || paraCentavos(vendaAtual.total) !== paraCentavos(venda.total)) {
        await execAsync('ROLLBACK');
        return false;
      }
      return true;
    }
    const transacoesInconclusivas = transacoes.filter(
      (item) => classificarEstadoTransacaoSequencial(item) === 'inconclusivo'
    );
    const aprovadas = transacoes.filter(
      (item) => classificarEstadoTransacaoSequencial(item) === 'aprovado'
    );
    const chaveInconclusivaRecebida = String(
      req.body && req.body.operacao_inconclusiva_idempotency_key || ''
    ).trim();
    const chavesInconclusivas = Array.from(new Set([
      ...chavesPendentesSalvas,
      ...(chaveInconclusivaRecebida ? [chaveInconclusivaRecebida] : [])
    ])).filter((chave) => {
      const transacao = transacoes.find((item) => String(item.idempotency_key || '') === chave);
      if (transacao) {
        return classificarEstadoTransacaoSequencial(transacao) === 'inconclusivo';
      }
      // Chave desta chamada pode chegar antes da linha. Chave antiga sem transação
      // (timeout/fetch sem NSU) não pode travar a venda para sempre.
      return Boolean(chaveInconclusivaRecebida) && chave === chaveInconclusivaRecebida;
    });
    const inconclusivas = transacoesInconclusivas.length || chavesInconclusivas.length;
    const dinheiroCentavos = dinheiro.reduce((sum, item) => sum + paraCentavos(item.valor), 0);
    const tefCentavos = aprovadas.reduce((sum, item) => sum + paraCentavos(item.valor), 0);
    const chaveSnapshot = hashComposicaoSequencial(dinheiro, aprovadas, venda.total, chavesInconclusivas);
    const atualizarResposta = async (novosCampos) => {
      const resposta = mesclarPreservandoStamp({
        ...cached,
        composicao_sequencial_recebimentos_dinheiro: dinheiro,
        composicao_sequencial_recebimentos_dinheiro_historico: historico,
        composicao_sequencial_tef_inconclusivo_chaves: chavesInconclusivas,
        composicao_sequencial_transacoes_tef: aprovadas.map((item) => ({
          id: Number(item.id),
          valor: Number(item.valor),
          tipo: item.tipo,
          parcelas: Number(item.parcelas || 1),
          status: item.status,
          idempotency_key: item.idempotency_key || null
        })),
        composicao_sequencial_hash: chaveSnapshot,
        ...novosCampos
      }, venda.idempotency_response_json);
      await runAsync(
        'UPDATE vendas SET idempotency_response_json = ? WHERE id = ?',
        [JSON.stringify(resposta), vendaId]
      );
      return resposta;
    };

    if (inconclusivas) {
      if (!await iniciarTransacaoSeSnapshotIntacto()) {
        return res.status(409).json({
          sucesso: false,
          codigo: 'COMPOSICAO_SEQUENCIAL_ALTERADA',
          error: 'Recebimentos ou transações TEF mudaram durante a recomposição.'
        });
      }
      await substituirRecebimentosDinheiroPersistidos(
        vendaId, dinheiro, venda.valor_fiscal, venda.valor_nao_fiscal, req.operadorId
      );
      const resposta = await atualizarResposta({
        composicao_sequencial_valida: false,
        composicao_sequencial_motivo: 'TEF_INCONCLUSIVO'
      });
      await execAsync('COMMIT');
      return res.status(200).json({
        sucesso: true,
        composicao_fiscal_valida: false,
        codigo: 'TEF_INCONCLUSIVO',
        tef_pendentes: transacoesInconclusivas.map((item) => Number(item.id)),
        valor_fiscal: Number(venda.valor_fiscal || 0),
        valor_nao_fiscal: Number(venda.valor_nao_fiscal || 0),
        total: Number(venda.total),
        composicao_sequencial_hash: resposta.composicao_sequencial_hash
      });
    }

    if (dinheiroCentavos + tefCentavos > paraCentavos(venda.total)) {
      if (!await iniciarTransacaoSeSnapshotIntacto()) {
        return res.status(409).json({
          sucesso: false,
          codigo: 'COMPOSICAO_SEQUENCIAL_ALTERADA',
          error: 'Recebimentos ou transações TEF mudaram durante a recomposição.'
        });
      }
      await substituirRecebimentosDinheiroPersistidos(
        vendaId, dinheiro, venda.valor_fiscal, venda.valor_nao_fiscal, req.operadorId
      );
      const resposta = await atualizarResposta({
        composicao_sequencial_valida: false,
        composicao_sequencial_motivo: 'RECEBIMENTOS_EXCEDEM_TOTAL'
      });
      await execAsync('COMMIT');
      return res.status(200).json({
        sucesso: true,
        composicao_fiscal_valida: false,
        codigo: 'RECEBIMENTOS_EXCEDEM_TOTAL',
        valor_fiscal: Number(venda.valor_fiscal || 0),
        valor_nao_fiscal: Number(venda.valor_nao_fiscal || 0),
        total: Number(venda.total),
        composicao_sequencial_hash: resposta.composicao_sequencial_hash
      });
    }

    const itensBase = Array.isArray(cached.composicao_sequencial_itens_base)
      ? cached.composicao_sequencial_itens_base
      : await allAsync(
        `SELECT produto_id, quantidade, preco_unitario, subtotal, desconto_percentual,
                desconto_valor, desconto_manual, promocao_id, desconto_atacado,
                tipo_preco, tipo_venda, modo_venda, item_fiscal
         FROM vendas_itens WHERE venda_id = ? ORDER BY id`,
        [vendaId]
      );
    const dist = await calcularDistribuicaoFiscalOficial(db, {
      itens: itensBase,
      emitir_fiscal: cached.emitir_fiscal,
      fluxo_venda: cached.fluxo_venda,
      desconto: venda.desconto,
      acrescimo: Number(cached.composicao_sequencial_acrescimo || 0),
      pagamentos: [
        ...dinheiro,
        ...aprovadas.map((item) => ({
          forma_pagamento: item.tipo,
          valor: Number(item.valor),
          parcelas: Number(item.parcelas || 1)
        }))
      ]
    });
    if (!dist.sucesso) {
      if (!await iniciarTransacaoSeSnapshotIntacto()) {
        return res.status(409).json({
          sucesso: false,
          codigo: 'COMPOSICAO_SEQUENCIAL_ALTERADA',
          error: 'Recebimentos ou transações TEF mudaram durante a recomposição.'
        });
      }
      const resposta = await atualizarResposta({
        composicao_sequencial_valida: false,
        composicao_sequencial_motivo: dist.codigo || 'DISTRIBUICAO_FISCAL_FALHOU'
      });
      await execAsync('COMMIT');
      return res.status(409).json({
        sucesso: false,
        composicao_fiscal_valida: false,
        codigo: dist.codigo || 'DISTRIBUICAO_FISCAL_FALHOU',
        error: dist.error,
        composicao_sequencial_hash: resposta.composicao_sequencial_hash
      });
    }

    const valorFiscal = Number(dist.valor_fiscal || 0);
    const valorNaoFiscal = Number(dist.valor_nao_fiscal || 0);
    if (paraCentavos(valorFiscal) + paraCentavos(valorNaoFiscal) !== paraCentavos(venda.total)
      || !Array.isArray(dist.itens_com_parcelas)
      || dist.itens_com_parcelas.length !== itensBase.length) {
      throw new Error('Recomposição fiscal sequencial divergente dos itens ou total.');
    }
    if (!await iniciarTransacaoSeSnapshotIntacto()) {
      return res.status(409).json({
        sucesso: false,
        codigo: 'COMPOSICAO_SEQUENCIAL_ALTERADA',
        error: 'Recebimentos ou transações TEF mudaram durante a recomposição.'
      });
    }
    const itensPersistidos = await allAsync(
      'SELECT id FROM vendas_itens WHERE venda_id = ? ORDER BY id',
      [vendaId]
    );
    for (let index = 0; index < itensPersistidos.length; index += 1) {
      const parcelas = resolverParcelasMotorItemPersistencia(dist.itens_com_parcelas[index]);
      await runAsync(
        `UPDATE vendas_itens
         SET item_fiscal = ?, quantidade_fiscal = ?, quantidade_nao_fiscal = ?,
             valor_fiscal = ?, valor_nao_fiscal = ?
         WHERE id = ? AND venda_id = ?`,
        [
          Number(parcelas.quantidade_fiscal || 0) > 0 && Number(parcelas.valor_fiscal || 0) > 0 ? 1 : 0,
          Number(parcelas.quantidade_fiscal || 0),
          Number(parcelas.quantidade_nao_fiscal || 0),
          Number(parcelas.valor_fiscal || 0),
          Number(parcelas.valor_nao_fiscal || 0),
          itensPersistidos[index].id,
          vendaId
        ]
      );
    }
    await substituirRecebimentosDinheiroPersistidos(
      vendaId, dinheiro, valorFiscal, valorNaoFiscal, req.operadorId
    );
    await sincronizarPagamentosEletronicosSequenciaisPersistidos(
      vendaId,
      dinheiro,
      aprovadas,
      valorFiscal,
      valorNaoFiscal
    );
    await runAsync(
      'UPDATE vendas SET valor_fiscal = ?, valor_nao_fiscal = ? WHERE id = ?',
      [valorFiscal, valorNaoFiscal, vendaId]
    );
    const resposta = await atualizarResposta({
      valor_fiscal: valorFiscal,
      valor_nao_fiscal: valorNaoFiscal,
      total: Number(venda.total),
      composicao_sequencial_valida: true,
      composicao_sequencial_motivo: null,
      emitir_fiscal: cached.emitir_fiscal === true
    });
    await execAsync('COMMIT');
    return res.status(200).json({
      sucesso: true,
      composicao_fiscal_valida: true,
      valor_fiscal: valorFiscal,
      valor_nao_fiscal: valorNaoFiscal,
      total: Number(venda.total),
      composicao_sequencial_hash: resposta.composicao_sequencial_hash
    });
  } catch (error) {
    try { await execAsync('ROLLBACK'); } catch (_) { /* rollback after failed transaction */ }
    console.error('recomporComposicaoFiscalSequencial:', error);
    return res.status(error.statusCode || 500).json({
      sucesso: false,
      codigo: error.codigo || 'RECOMPOSICAO_SEQUENCIAL_FALHOU',
      error: error.message || 'Falha ao recompor composição fiscal sequencial.'
    });
  }
}

async function persistirAguardandoTefSequencial(req, res) {
  const bodyOriginal = req.body || {};
  let body = { ...bodyOriginal };
  body.aguardar_autorizacao_tef = true;
  body.contrato_recebimento = CONTRATO_RECEBIMENTO_SEQUENCIAL;
  if (!String(body.forma_pagamento || '').trim()) {
    body.forma_pagamento = 'misto';
  }

  if (!ehContratoPersistenciaSequencial(body)) {
    return res.status(400).json({
      sucesso: false,
      codigo: 'CONTRATO_SEQUENCIAL_AUSENTE',
      error: 'Persistência sequencial exige contrato SEQ_02_PAGAMENTO_SEQUENCIAL_PDV.'
    });
  }

  const idempotencia = req.__vendaIdempotencia || resolverIdempotenciaVenda(bodyOriginal);
  if (idempotencia && idempotencia.erro) {
    return res.status(idempotencia.erro.status || 400).json({
      sucesso: false,
      codigo: 'CHAVE_IDEMPOTENCIA_VENDA_INVALIDA',
      error: idempotencia.erro.message
    });
  }
  if (!idempotencia) {
    return res.status(400).json({
      sucesso: false,
      codigo: 'CHAVE_IDEMPOTENCIA_VENDA_OBRIGATORIA',
      error: 'A persistência sequencial do PDV exige uma chave de idempotência da venda.'
    });
  }

  req.__vendaIdempotencia = idempotencia;

  try {
    const recebimentosDinheiro = normalizarRecebimentosDinheiro(
      Array.isArray(body.pagamentos) ? body.pagamentos : [],
      body.total
    );
    body.pagamentos = recebimentosDinheiro;
    const itensBase = Array.isArray(body.itens) ? body.itens.map((item) => ({ ...item })) : [];
    // COR-07: fonte oficial = Motor (mesmo do unitário / pre-calcular-distribuicao).
    // Remove fallback legado valor_fiscal = total.
    body = await aplicarComposicaoFiscalOficialNoBody(body);
    body.__composicao_sequencial_itens_base = itensBase;
    req.__seq02RecebimentosDinheiro = recebimentosDinheiro;
  } catch (compErr) {
    return res.status(compErr.statusCode || 400).json({
      sucesso: false,
      codigo: compErr.codigo || 'DISTRIBUICAO_FISCAL_FALHOU',
      error: compErr.message,
      detalhe: compErr.detalhe || undefined
    });
  }

  req.body = body;
  // COR-04: única origem autorizada a gravar stamp.
  req.__seq02StampAutorizado = true;
  req.__seq02ComposicaoOficial = true;
  return persistirAguardandoTef(req, res);
}

async function buscarPendentePorIdempotencia(chave) {
  if (!chave) return null;
  return getAsync(
    `SELECT id, codigo, total, desconto, status, status_pagamento,
            valor_fiscal, valor_nao_fiscal, tef_transacao_id,
            idempotency_key, idempotency_fingerprint, idempotency_response_json
     FROM vendas WHERE idempotency_key = ?`,
    [chave]
  );
}

/**
 * Persiste venda comercial sem autorização TEF e sem baixa de estoque.
 */
async function persistirAguardandoTef(req, res) {
  try {
    const body = req.body || {};
    // COR-04: contrato no body da rota legada NÃO autoriza stamp.
    if (!stampSequencialAutorizadoNaRequisicao(req) && ehContratoPersistenciaSequencial(body)) {
      return res.status(400).json({
        sucesso: false,
        codigo: 'CONTRATO_SEQUENCIAL_ROTA_INVALIDA',
        error: 'Contrato SEQ_02_PAGAMENTO_SEQUENCIAL_PDV só é aceito em POST /vendas/aguardando-tef-sequencial.'
      });
    }
    const sequencialAutorizado = stampSequencialAutorizadoNaRequisicao(req)
      && ehContratoPersistenciaSequencial(body);
    const itens = Array.isArray(body.itens) ? body.itens : [];
    const total = Math.round(Number(body.total || 0) * 100) / 100;
    const desconto = Math.round(Number(body.desconto || 0) * 100) / 100;
    const valorFiscal = Math.round(Number(body.valor_fiscal || 0) * 100) / 100;
    const valorNaoFiscal = Math.round(Number(body.valor_nao_fiscal || 0) * 100) / 100;
    const formaPagamento = String(body.forma_pagamento || '').trim() || 'cartao_debito';

    if (!itens.length) {
      return res.status(400).json({
        sucesso: false,
        codigo: 'VENDA_SEM_ITENS',
        error: 'Informe os itens da venda antes da autorização TEF.'
      });
    }
    if (!(total > 0) || paraCentavos(total) == null) {
      return res.status(400).json({
        sucesso: false,
        codigo: 'VENDA_TOTAL_INVALIDO',
        error: 'O total da venda é inválido.'
      });
    }
    // COR-07: sequencial oficial pode ser 100% gerencial (valor_fiscal = 0).
    // Unitário aguardando TEF mantém exigência de valor_fiscal > 0.
    const composicaoSequencialOficial = sequencialAutorizado === true
      && (req.__seq02ComposicaoOficial === true || body.__composicao_fiscal_oficial === true);
    if (composicaoSequencialOficial) {
      if (paraCentavos(valorFiscal) == null || valorFiscal < 0
        || paraCentavos(valorNaoFiscal || 0) == null || valorNaoFiscal < 0) {
        return res.status(400).json({
          sucesso: false,
          codigo: 'VENDA_DISTRIBUICAO_INVALIDA',
          error: 'Composição fiscal/gerencial inválida.'
        });
      }
    } else if (!(valorFiscal > 0) || paraCentavos(valorFiscal) == null) {
      return res.status(400).json({
        sucesso: false,
        codigo: 'VENDA_SEM_VALOR_FISCAL',
        error: 'A autorização TEF exige valor fiscal positivo persistido.'
      });
    }
    if (paraCentavos(valorFiscal) + paraCentavos(valorNaoFiscal || 0) !== paraCentavos(total)) {
      return res.status(400).json({
        sucesso: false,
        codigo: 'VENDA_DISTRIBUICAO_DIVERGENTE',
        error: 'Distribuição fiscal diverge do total da venda.'
      });
    }

    // TEF-MIXED-02: nunca promover comercial→fiscal; parcelas do Motor obrigatórias.
    try {
      assertPersistenciaItensAlinhadaAoCabecalho(itens, valorFiscal);
    } catch (isoErr) {
      return res.status(400).json({
        sucesso: false,
        codigo: isoErr.codigo || isoErr.code || 'FISCAL_ITENS_DIVERGEM_CABECALHO',
        error: isoErr.message
      });
    }

    const idem = req.__vendaIdempotencia || null;
    const emitirFiscalIntent = resolverIntencaoEmitirFiscal({ body });
    // DESTAXA-CPF-12 / CPF-04 — persiste CPF quando informado (NFC-e usa no fluxo fiscal).
    const cpfCnpjNota = normalizarCpfCnpjNotaPersistencia(body.cpf_cnpj_nota);

    // COR-06: serialização pela autoridade da conexão singleton (não mutex local).
    {
      if (idem?.chave) {
        const existente = await buscarPendentePorIdempotencia(idem.chave);
        if (existente) {
          if (idem.fingerprint && existente.idempotency_fingerprint
            && existente.idempotency_fingerprint !== idem.fingerprint) {
            return res.status(409).json({
              sucesso: false,
              codigo: 'CHAVE_IDEMPOTENCIA_VENDA_REUTILIZADA',
              error: 'A chave já foi usada por outra solicitação de venda.'
            });
          }
          if (String(existente.status) === STATUS_AGUARDANDO
            || String(existente.status_pagamento) === STATUS_AGUARDANDO) {
            // COR-04: resposta = estado persistido; sem upgrade unitário↔sequencial.
            const resolvido = resolverRespostaAposConflitoIdempotencia({
              existente,
              solicitacaoSequencial: sequencialAutorizado,
              fingerprintSolicitacao: idem.fingerprint || null
            });
            if (!resolvido.ok) {
              return res.status(resolvido.status).json(resolvido.body);
            }
            return res.status(resolvido.status).json(resolvido.body);
          }
          if (existente.idempotency_response_json) {
            try {
              return res.status(200).json(JSON.parse(existente.idempotency_response_json));
            } catch (_) { /* fallthrough */ }
          }
          return res.status(409).json({
            sucesso: false,
            codigo: 'VENDA_JA_FINALIZADA',
            error: 'Já existe venda com esta chave de idempotência.',
            venda_id: existente.id,
            status: existente.status
          });
        }
      }

      const agora = agoraLocalBrasil ? agoraLocalBrasil() : moment().format('YYYY-MM-DD HH:mm:ss');
      const dataVenda = moment().format('YYYY-MM-DD');
      const codigo = `VND-AGT-${moment().format('YYYYMMDDHHmmss')}-${Math.floor(Math.random() * 900 + 100)}`;

      await beginImmediateSafe();
      restaurarContextoTxChamador();
      let vendaId;
      try {
        const insert = await runAsync(
          `INSERT INTO vendas (
            codigo, data_venda, cliente_id, total, desconto, forma_pagamento, status,
            caixa_sessao_id, caixa_id, terminal_id, operador_id,
            valor_fiscal, valor_nao_fiscal, status_pagamento, tef_transacao_id,
            tipo_venda, origem, cpf_cnpj_nota,
            idempotency_key, idempotency_fingerprint, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)`,
          [
            codigo,
            dataVenda,
            body.cliente_id || null,
            total,
            desconto,
            formaPagamento,
            STATUS_AGUARDANDO,
            req.caixaSessaoId || null,
            req.caixaId || null,
            req.terminalId || null,
            req.operadorId || null,
            valorFiscal,
            valorNaoFiscal,
            STATUS_AGUARDANDO,
            String(body.tipo_venda || 'BALCAO').toUpperCase(),
            String(req.vendaContext?.origem || body.origem || 'PDV').toUpperCase(),
            cpfCnpjNota,
            idem?.chave || null,
            idem?.fingerprint || null,
            agora
          ]
        );
        vendaId = Number(insert.lastID);

        for (const item of itens) {
          const qtd = Number(item.quantidade || 0);
          const preco = Number(item.preco_unitario || 0);
          const subtotal = Number(item.subtotal != null ? item.subtotal : (qtd * preco));
          const parcelas = resolverParcelasMotorItemPersistencia(item);
          const qFiscal = Number(parcelas.quantidade_fiscal || 0);
          const qNaoFiscal = Number(parcelas.quantidade_nao_fiscal || 0);
          const vFiscal = Number(parcelas.valor_fiscal || 0);
          const vNaoFiscal = Number(parcelas.valor_nao_fiscal || 0);
          const tipoVenda = normalizarTipoVendaItem(item);
          await runAsync(
            `INSERT INTO vendas_itens (
              venda_id, produto_id, quantidade, preco_unitario, preco_unitario_interno,
              desconto_percentual, desconto_valor, desconto_manual, promocao_id,
              desconto_atacado, tipo_preco, subtotal, item_fiscal,
              quantidade_fiscal, quantidade_nao_fiscal, valor_fiscal, valor_nao_fiscal,
              tipo_venda, modo_venda
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              vendaId,
              Number(item.produto_id),
              qtd,
              preco,
              item.preco_unitario_interno != null ? Number(item.preco_unitario_interno) : preco,
              Number(item.desconto_percentual || 0),
              Number(item.desconto_valor || 0),
              Number(item.desconto_manual || 0) === 1 ? 1 : 0,
              item.promocao_id || null,
              Number(item.desconto_atacado || 0),
              item.tipo_preco || 'varejo',
              subtotal,
              qFiscal > 0 && vFiscal > 0 ? 1 : 0,
              qFiscal,
              qNaoFiscal,
              vFiscal,
              vNaoFiscal,
              tipoVenda,
              item.modo_venda || 'peso'
            ]
          );
        }

        if (sequencialAutorizado) {
          await substituirRecebimentosDinheiroPersistidos(
            vendaId,
            req.__seq02RecebimentosDinheiro || [],
            valorFiscal,
            valorNaoFiscal,
            req.operadorId
          );
        }

        let resposta = montarRespostaPendente({
          id: vendaId,
          codigo,
          total,
          valor_fiscal: valorFiscal,
          valor_nao_fiscal: valorNaoFiscal,
          emitir_fiscal: emitirFiscalIntent
        }, {
          emitir_fiscal: emitirFiscalIntent,
          autorizar_stamp_sequencial: sequencialAutorizado === true
        });
        if (sequencialAutorizado) {
          const recebimentosDinheiro = req.__seq02RecebimentosDinheiro || [];
          resposta = {
            ...resposta,
            composicao_sequencial_recebimentos_dinheiro: recebimentosDinheiro,
            composicao_sequencial_recebimentos_dinheiro_historico: Object.fromEntries(
              recebimentosDinheiro.map((item) => [item.idempotency_key, Number(item.valor)])
            ),
            composicao_sequencial_transacoes_tef: [],
            composicao_sequencial_itens_base: req.body.__composicao_sequencial_itens_base || [],
            composicao_sequencial_acrescimo: Number(req.body.acrescimo || 0),
            composicao_sequencial_hash: hashComposicaoSequencial(recebimentosDinheiro, [], total),
            composicao_sequencial_valida: true,
            composicao_sequencial_motivo: null
          };
        }

        await runAsync(
          `UPDATE vendas SET idempotency_response_json = ? WHERE id = ?`,
          [JSON.stringify(resposta), vendaId]
        );

        // COR-04: confirmar stamp no banco antes de responder stamped.
        if (sequencialAutorizado) {
          const rowConfirm = await getAsync(
            'SELECT idempotency_response_json FROM vendas WHERE id = ?',
            [vendaId]
          );
          const stampConfirm = lerStampComposicaoSequencial(rowConfirm && rowConfirm.idempotency_response_json);
          if (stampConfirm.composicao_sequencial !== true) {
            throw new Error('Falha ao confirmar stamp sequencial persistido.');
          }
        }

        await execAsync('COMMIT');
        return res.status(200).json(resposta);
      } catch (err) {
        try { await execAsync('ROLLBACK'); } catch (_) { /* ignore */ }
        if (/UNIQUE constraint failed: vendas\.idempotency_key/i.test(String(err.message || ''))) {
          // COR-04: releitura canônica; HTTP ≡ banco; sem stamp inventado.
          const existente = await buscarPendentePorIdempotencia(idem?.chave);
          const resolvido = resolverRespostaAposConflitoIdempotencia({
            existente,
            solicitacaoSequencial: sequencialAutorizado,
            fingerprintSolicitacao: idem?.fingerprint || null
          });
          return res.status(resolvido.status).json(resolvido.body);
        }
        throw err;
      }
    }
  } catch (error) {
    console.error('persistirAguardandoTef:', error);
    return res.status(500).json({
      sucesso: false,
      codigo: 'VENDA_AGUARDANDO_TEF_FALHA',
      error: error.message || 'Falha ao persistir venda aguardando TEF.'
    });
  }
}

async function reconciliarSlotDestaxaDaVenda(vendaId, tefTransacaoId, origem) {
  try {
    const { obterDestaxaSlotRecoveryService } = require('../tef/destaxa/destaxaSlotRecoveryService');
    const resultado = await obterDestaxaSlotRecoveryService()
      .reconciliarVenda(vendaId, tefTransacaoId);
    if (resultado.status !== 'NOOP') {
      require('../tef/tefRepository').registrarLog(
        tefTransacaoId || null,
        'TEF28_SLOT_RECOVERY',
        `Reconciliação automática após ${origem}: ${resultado.status || 'AVALIADA'}`,
        { vendaId, tefTransacaoId: tefTransacaoId || null, resultado }
      );
    }
    return resultado;
  } catch (error) {
    require('../tef/tefRepository').registrarLog(
      tefTransacaoId || null,
      'TEF28_SLOT_RECOVERY_ERRO',
      error.message || 'Falha ao reconciliar slot após evento da venda.',
      { origem, vendaId, codigo: error.codigo || error.code || null }
    );
    console.error('Falha explícita na reconciliação do slot TEF-28:', error);
    return { status: 'ERROR', codigo: error.codigo || error.code || 'TEF28_SLOT_RECOVERY_ERRO' };
  }
}

async function confirmarPagamentoTef(req, res, deps = {}) {
  const vendaId = Number(req.params.id);
  const body = req.body || {};
  const tefTransacaoId = Number(
    body.tef_transacao_id || body.transacao_id || body.tef?.transacao_id || 0
  );
  // Express passa `next` como 3º arg; só aceitar deps explícitas de teste.
  const depsSeguros = deps && typeof deps === 'object' && typeof deps.emitirFiscalSeSolicitado === 'function'
    ? deps
    : {};
  const emitirFiscalSeSolicitado = depsSeguros.emitirFiscalSeSolicitado
    || require('./VendaFiscalService').emitirFiscalSeSolicitado;

  if (!Number.isInteger(vendaId) || vendaId <= 0) {
    return res.status(400).json({ sucesso: false, codigo: 'VENDA_ID_INVALIDO', error: 'venda_id inválido.' });
  }
  if (!Number.isInteger(tefTransacaoId) || tefTransacaoId <= 0) {
    return res.status(400).json({
      sucesso: false,
      codigo: 'TEF_TRANSACAO_ID_INVALIDO',
      error: 'tef_transacao_id obrigatório para confirmar a venda.'
    });
  }

  try {
    let venda = await getAsync(
      `SELECT id, codigo, total, desconto, status, status_pagamento, valor_fiscal,
              valor_nao_fiscal, forma_pagamento, tef_transacao_id, cpf_cnpj_nota,
              idempotency_response_json
       FROM vendas WHERE id = ?`,
      [vendaId]
    );
    if (!venda) {
      return res.status(404).json({ sucesso: false, codigo: 'VENDA_INEXISTENTE', error: 'Venda não encontrada.' });
    }

    const pendenteCached = parseRespostaIdempotente(venda.idempotency_response_json);
    if (body.sequencial === true
      || body.confirmacao_multi_tef === true) {
      return confirmarFechamentoMultiTefSequencial(req, res, deps);
    }
    const emitirFiscal = resolverIntencaoEmitirFiscal({ body, pendente: pendenteCached });

    // TEF-MIXED-03: Recebimento A já confirmado, B pendente — idempotente, sem nova cobrança.
    if (String(venda.status) === 'concluida'
      && String(venda.status_pagamento) === 'aguardando_nao_fiscal'
      && Number(venda.tef_transacao_id) === tefTransacaoId) {
      const respostaPendB = pendenteCached && pendenteCached.sucesso === true
        ? { ...pendenteCached, ja_confirmada: true, status_pagamento: 'aguardando_nao_fiscal' }
        : {
          sucesso: true,
          id: venda.id,
          venda_id: venda.id,
          codigo: venda.codigo,
          status: 'concluida',
          status_pagamento: 'aguardando_nao_fiscal',
          tef_transacao_id: tefTransacaoId,
          valor_fiscal: Number(venda.valor_fiscal || 0),
          valor_nao_fiscal: Number(venda.valor_nao_fiscal || 0),
          total: Number(venda.total || 0),
          emitir_fiscal: emitirFiscal,
          fiscal: null,
          message: 'Recebimento A confirmado; aguardando recebimento B.',
          ja_confirmada: true
        };
      return res.status(200).json(respostaPendB);
    }

    if (String(venda.status) === 'concluida' && String(venda.status_pagamento) === 'quitada'
      && Number(venda.tef_transacao_id) === tefTransacaoId) {
      let respostaJa = pendenteCached && pendenteCached.sucesso === true
        ? { ...pendenteCached, ja_confirmada: true }
        : {
          sucesso: true,
          id: venda.id,
          venda_id: venda.id,
          codigo: venda.codigo,
          status: 'concluida',
          status_pagamento: 'quitada',
          tef_transacao_id: tefTransacaoId,
          valor_fiscal: Number(venda.valor_fiscal || 0),
          valor_nao_fiscal: Number(venda.valor_nao_fiscal || 0),
          total: Number(venda.total || 0),
          emitir_fiscal: emitirFiscal,
          fiscal: null,
          message: 'Venda já confirmada com este TEF.',
          ja_confirmada: true
        };

      // Idempotência fiscal: reutiliza NFC-e já autorizada; não reemite do zero.
      if (emitirFiscal && Number(venda.valor_fiscal || 0) > 0
        && (!respostaJa.fiscal || respostaJa.fiscal.success !== true)) {
        respostaJa = await aplicarEmissaoFiscalAposConfirmacaoTef({
          vendaId,
          emitirFiscal: true,
          venda,
          resposta: {
            ...respostaJa,
            message: respostaJa.message || 'Venda já confirmada com este TEF.'
          },
          emitirFiscalSeSolicitado
        });
        respostaJa.ja_confirmada = true;
        const jsonJa = mesclarPreservandoStamp(respostaJa, venda.idempotency_response_json);
        await runAsync(
          `UPDATE vendas SET idempotency_response_json = ? WHERE id = ?`,
          [JSON.stringify(jsonJa), vendaId]
        );
      }

      return res.status(200).json(respostaJa);
    }

    if (String(venda.status) !== STATUS_AGUARDANDO
      && String(venda.status_pagamento) !== STATUS_AGUARDANDO) {
      return res.status(409).json({
        sucesso: false,
        codigo: 'VENDA_NAO_AGUARDA_TEF',
        error: 'Venda não está aguardando autorização TEF.',
        status: venda.status,
        status_pagamento: venda.status_pagamento
      });
    }

    // Recebimento sequencial persiste a venda ao abrir a tela. PIX/débito/crédito
    // integral reutiliza essa mesma linha: ainda não há split, então o fechamento
    // unitário encerra a proteção sequencial em vez de exigir outra venda.
    if (lerStampComposicaoSequencial(venda.idempotency_response_json).protecao_ativa) {
      const tefIntegral = await getAsync(
        `SELECT id, valor, venda_id, status
         FROM tef_transacoes WHERE id = ?`,
        [tefTransacaoId]
      );
      const valorIntegral = paraCentavos(
        venda.valor_fiscal > 0 ? venda.valor_fiscal : venda.total
      );
      const cobreValorFiscal = tefIntegral
        && Number(tefIntegral.venda_id) === vendaId
        && String(tefIntegral.status || '').toLowerCase() === 'aprovado'
        && paraCentavos(tefIntegral.valor) === valorIntegral
        && valorIntegral > 0;
      const outrosAprovados = await getAsync(
        `SELECT COUNT(*) AS c FROM tef_transacoes
         WHERE venda_id = ? AND id <> ? AND lower(COALESCE(status, '')) = 'aprovado'`,
        [vendaId, tefTransacaoId]
      );
      const recebimentos = await getAsync(
        'SELECT COUNT(*) AS c FROM venda_recebimentos WHERE venda_id = ?',
        [vendaId]
      );
      const pagamentos = await getAsync(
        'SELECT COUNT(*) AS c FROM venda_pagamentos WHERE venda_id = ?',
        [vendaId]
      );
      const semSplit = Number(outrosAprovados && outrosAprovados.c) === 0
        && Number(recebimentos && recebimentos.c) === 0
        && Number(pagamentos && pagamentos.c) === 0;
      if (cobreValorFiscal && semSplit) {
        const encerrada = encerrarProtecaoComposicaoSequencial(
          venda.idempotency_response_json,
          'pagamento_unitario_integral'
        );
        const jsonEncerrado = JSON.stringify(encerrada);
        await runAsync(
          'UPDATE vendas SET idempotency_response_json = ? WHERE id = ?',
          [jsonEncerrado, vendaId]
        );
        venda.idempotency_response_json = jsonEncerrado;
      }
    }

    // COR-03: composição sequencial — bloqueia confirmação unitária enquanto proteção ativa (S3).
    const stampSeq = lerStampComposicaoSequencial(venda.idempotency_response_json);
    if (stampSeq.protecao_ativa
      && (!pendenteCached || pendenteCached.composicao_sequencial_valida !== true)) {
      return res.status(409).json({
        sucesso: false,
        codigo: 'SEQ_COMPOSICAO_FISCAL_INVALIDA',
        error: 'A composição fiscal sequencial está desatualizada ou não foi validada no servidor.',
        venda_id: vendaId,
        composicao_sequencial: true
      });
    }

    const bloqueioSeq = deveBloquearFinalizacaoUnitaria(venda.idempotency_response_json);
    if (bloqueioSeq.bloqueado) {
      return res.status(409).json({
        sucesso: false,
        codigo: bloqueioSeq.codigo || CODIGO_BLOQUEIO_FINALIZACAO,
        error: bloqueioSeq.mensagem,
        venda_id: vendaId,
        composicao_sequencial: true
      });
    }

    const tef = await getAsync(
      `SELECT id, status, valor, tipo, nsu, autorizacao, bandeira, adquirente,
              comprovante_cliente, comprovante_estabelecimento, venda_id, idempotency_key,
              parcelas
       FROM tef_transacoes WHERE id = ?`,
      [tefTransacaoId]
    );
    if (!tef) {
      return res.status(404).json({
        sucesso: false,
        codigo: 'TEF_TRANSACAO_AUSENTE',
        error: 'Transação TEF não encontrada.'
      });
    }
    if (String(tef.status || '').toLowerCase() !== 'aprovado') {
      return res.status(409).json({
        sucesso: false,
        codigo: 'TEF_NAO_APROVADO',
        error: 'Só é possível confirmar venda com TEF aprovado.',
        status_tef: tef.status
      });
    }
    if (paraCentavos(tef.valor) !== paraCentavos(venda.valor_fiscal)) {
      return res.status(409).json({
        sucesso: false,
        codigo: 'TEF_VALOR_DIVERGENTE',
        error: 'Valor do TEF diverge do valor fiscal da venda.'
      });
    }
    if (tef.venda_id != null && Number(tef.venda_id) !== vendaId) {
      return res.status(409).json({
        sucesso: false,
        codigo: 'TEF_VINCULO_CONFLITO',
        error: `TEF já vinculado à venda ${tef.venda_id}.`
      });
    }

    const vinculo = await tefVinculoVendaService.vincularTransacaoAVenda(tefTransacaoId, vendaId);
    if (!vinculo.sucesso) {
      return res.status(409).json({
        sucesso: false,
        codigo: vinculo.codigo || 'TEF_VINCULO_FALHA',
        error: vinculo.mensagem || 'Falha ao vincular TEF à venda.'
      });
    }

    const forma = tefFluxoPagamento.formaPagamentoGravacaoFiscal
      ? tefFluxoPagamento.formaPagamentoGravacaoFiscal(tef.tipo || venda.forma_pagamento)
      : (tef.tipo || venda.forma_pagamento || 'cartao_debito');

    // TEF-MIXED-03/05: após A, nunca quitar se ainda houver parcela não fiscal.
    // Usa o maior entre header, soma dos itens e (total - fiscal) — evita quitada
    // precoce quando o header veio 0 mas o carrinho misto tinha NF.
    const somaItensNf = await getAsync(
      `SELECT COALESCE(SUM(COALESCE(valor_nao_fiscal, 0)), 0) AS total_nf
       FROM vendas_itens WHERE venda_id = ?`,
      [vendaId]
    );
    const nfHeader = Math.round(Number(venda.valor_nao_fiscal || 0) * 100) / 100;
    const nfItens = Math.round(Number(somaItensNf && somaItensNf.total_nf || 0) * 100) / 100;
    const nfPorTotal = Math.round(
      (Number(venda.total || 0) - Number(venda.valor_fiscal || 0)) * 100
    ) / 100;
    const valorNaoFiscalVenda = Math.max(nfHeader, nfItens, nfPorTotal > 0 ? nfPorTotal : 0);
    const statusPagamentoPosA = valorNaoFiscalVenda > 0
      ? 'aguardando_nao_fiscal'
      : 'quitada';

    // COR-06: TX sob autoridade da conexão singleton.
    await beginImmediateSafe();
    restaurarContextoTxChamador();
    try {
      // DESTAXA-CPF-12 — CPF da confirmação entra na venda antes da NFC-e.
      venda = await sincronizarCpfConsumidorAntesEmissao({
        vendaId,
        body,
        vendaRow: venda,
        runAsyncFn: runAsync
      });

      const upd = await runAsync(
        `UPDATE vendas
         SET status = 'concluida',
             status_pagamento = ?,
             valor_nao_fiscal = CASE
               WHEN ? > COALESCE(valor_nao_fiscal, 0) THEN ?
               ELSE valor_nao_fiscal
             END,
             tef_transacao_id = ?,
             forma_pagamento = COALESCE(?, forma_pagamento)
         WHERE id = ?
           AND (status = ? OR status_pagamento = ?)`,
        [
          statusPagamentoPosA,
          valorNaoFiscalVenda,
          valorNaoFiscalVenda,
          tefTransacaoId,
          forma,
          vendaId,
          STATUS_AGUARDANDO,
          STATUS_AGUARDANDO
        ]
      );
      if (Number(upd.changes) !== 1) {
        throw Object.assign(new Error('Não foi possível concluir a venda aguardando TEF.'), {
          code: 'VENDA_CONFIRMAR_RACE'
        });
      }

      await runAsync(
        `INSERT INTO venda_recebimentos
          (venda_id, tipo_recebimento, forma_pagamento, valor, tef_transacao_id, nsu, autorizacao, status)
         VALUES (?, 'fiscal', ?, ?, ?, ?, ?, 'aprovado')`,
        [
          vendaId,
          forma,
          Number(venda.valor_fiscal || 0),
          tefTransacaoId,
          tef.nsu || body.nsu || null,
          tef.autorizacao || body.autorizacao || null
        ]
      );

      await runAsync(
        `INSERT INTO venda_pagamentos
          (venda_id, forma_pagamento, valor, tipo_recebimento,
           tef_transacao_id, tef_nsu, tef_autorizacao, tef_bandeira, tef_adquirente,
           tef_comprovante_cliente, tef_comprovante_estabelecimento)
         VALUES (?, ?, ?, 'A', ?, ?, ?, ?, ?, ?, ?)`,
        [
          vendaId,
          forma,
          Number(venda.valor_fiscal || 0),
          tefTransacaoId,
          tef.nsu || body.nsu || null,
          tef.autorizacao || body.autorizacao || null,
          tef.bandeira || body.bandeira || null,
          tef.adquirente || body.adquirente || null,
          tef.comprovante_cliente || null,
          tef.comprovante_estabelecimento || null
        ]
      );

      // Baixa de estoque simplificada na confirmação (saldo_fiscal / estoque_atual).
      const itens = await allAsync(
        `SELECT id, produto_id, quantidade_fiscal, quantidade_nao_fiscal, quantidade
         FROM vendas_itens WHERE venda_id = ?`,
        [vendaId]
      );
      for (const item of itens) {
        const qFiscal = Number(item.quantidade_fiscal || 0);
        const qNao = Number(item.quantidade_nao_fiscal || 0);
        const qTotal = qFiscal + qNao > 0 ? qFiscal + qNao : Number(item.quantidade || 0);
        if (qTotal <= 0) continue;
        await runAsync(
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

      // TEF-CREDITO-CUPOM-01 — espelha parcelas já gravadas no authorize (tef_transacoes)
      // na resposta idempotente da venda (sem migration / sem alterar a TX TEF).
      const parcelasTef = (() => {
        const n = Math.trunc(Number(
          tef.parcelas != null ? tef.parcelas : (body.parcelas != null ? body.parcelas : 1)
        ));
        return Number.isInteger(n) && n >= 1 && n <= 12 ? n : 1;
      })();

      const resposta = {
        sucesso: true,
        id: vendaId,
        venda_id: vendaId,
        codigo: venda.codigo,
        status: 'concluida',
        status_pagamento: statusPagamentoPosA,
        tef_transacao_id: tefTransacaoId,
        nsu: tef.nsu || null,
        autorizacao: tef.autorizacao || null,
        parcelas: parcelasTef,
        valor_fiscal: Number(venda.valor_fiscal || 0),
        valor_nao_fiscal: valorNaoFiscalVenda,
        total: Number(venda.total || 0),
        emitir_fiscal: emitirFiscal,
        fluxo_venda: emitirFiscal ? 'fiscal' : 'nao_fiscal',
        fiscal: null,
        message: statusPagamentoPosA === 'aguardando_nao_fiscal'
          ? 'Recebimento A (TEF) confirmado; aguardando Recebimento B (não fiscal).'
          : 'Venda confirmada com TEF aprovado.'
      };

      const respostaComStamp = mesclarPreservandoStamp(resposta, venda.idempotency_response_json);
      await runAsync(
        `UPDATE vendas SET idempotency_response_json = ? WHERE id = ?`,
        [JSON.stringify(respostaComStamp), vendaId]
      );

      await execAsync('COMMIT');

      // Emissão oficial somente após COMMIT comercial (mesmo núcleo do dinheiro).
      // NFC-e só com venda quitada (emissor exige quitada). Com B pendente, emite após B.
      let respostaComFiscal = respostaComStamp;
      if (statusPagamentoPosA === 'quitada') {
        respostaComFiscal = await aplicarEmissaoFiscalAposConfirmacaoTef({
          vendaId,
          emitirFiscal,
          venda: {
            ...venda,
            status: 'concluida',
            status_pagamento: 'quitada',
            tef_transacao_id: tefTransacaoId
          },
          resposta: respostaComStamp,
          emitirFiscalSeSolicitado
        });
        if (respostaComFiscal.fiscal != null || emitirFiscal) {
          const fiscalComStamp = mesclarPreservandoStamp(
            respostaComFiscal,
            venda.idempotency_response_json
          );
          await runAsync(
            `UPDATE vendas SET idempotency_response_json = ? WHERE id = ?`,
            [JSON.stringify(fiscalComStamp), vendaId]
          );
          respostaComFiscal = fiscalComStamp;
        }
      }

      await reconciliarSlotDestaxaDaVenda(vendaId, tefTransacaoId, 'confirmacao_comercial');

      // Loop homologação PIX: somente após quitação integral (não com B pendente).
      if (statusPagamentoPosA === 'quitada') {
        try {
          const tipoTef = String(tef.tipo || forma || '').toLowerCase();
          if (tipoTef.includes('pix')) {
            const pixLoop = require('../tef/destaxa/destaxaPixLoopHomologacao');
            if (typeof pixLoop.aposPixQuitadoPrepararProxima === 'function'
              && pixLoop.loopAtivo() === true) {
              setImmediate(() => {
                pixLoop.aposPixQuitadoPrepararProxima({
                  vendaId,
                  tefTransacaoId
                }).then((prep) => {
                  if (prep && prep.skipped === true) {
                    console.log('[DESTAXA-PIX-LOOP] pós-quitação: estorno preservado', prep.codigo || null);
                  } else if (prep && prep.ok === true) {
                    console.log('[DESTAXA-PIX-LOOP] próxima tentativa pronta', prep.alvo || null);
                  } else {
                    console.warn('[DESTAXA-PIX-LOOP] prep pós-quitação', prep && prep.codigo);
                  }
                }).catch((errPrep) => {
                  console.error('[DESTAXA-PIX-LOOP] falha pós-quitação', errPrep);
                });
              });
            }
          }
        } catch (errLoop) {
          console.error('[DESTAXA-PIX-LOOP] hook indisponível', errLoop);
        }
      }

      return res.status(200).json(respostaComFiscal);
    } catch (err) {
      try { await execAsync('ROLLBACK'); } catch (_) { /* ignore */ }
      throw err;
    }
  } catch (error) {
    console.error('confirmarPagamentoTef:', error);
    return res.status(error.code === 'VENDA_CONFIRMAR_RACE' ? 409 : 500).json({
      sucesso: false,
      codigo: error.code || 'VENDA_CONFIRMAR_TEF_FALHA',
      error: error.message || 'Falha ao confirmar venda com TEF.'
    });
  }
}

/**
 * Libera somente a forma/tentativa de pagamento TEF, preservando a venda e evidências.
 * Só permite nova cobrança se a tentativa estiver NOT_STARTED / cancelada / recusada.
 */
async function liberarFormaPagamentoTef(req, res) {
  const vendaId = Number(req.params.id);
  const body = req.body || {};
  const tefTransacaoId = body.tef_transacao_id != null
    ? Number(body.tef_transacao_id)
    : null;
  const forcarCancelarVenda = body.cancelar_venda === true;

  if (!Number.isInteger(vendaId) || vendaId <= 0) {
    return res.status(400).json({ sucesso: false, error: 'venda_id inválido.' });
  }

  try {
    const venda = await getAsync(
      `SELECT id, codigo, status, status_pagamento, total, desconto, tef_transacao_id
       FROM vendas WHERE id = ?`,
      [vendaId]
    );
    if (!venda) {
      return res.status(404).json({ sucesso: false, error: 'Venda não encontrada.' });
    }
    if (String(venda.status) !== STATUS_AGUARDANDO
      && String(venda.status_pagamento) !== STATUS_AGUARDANDO) {
      return res.status(409).json({
        sucesso: false,
        codigo: 'VENDA_NAO_AGUARDA_TEF',
        error: 'Somente venda aguardando pagamento permite liberar forma TEF.'
      });
    }

    let tef = null;
    if (Number.isInteger(tefTransacaoId) && tefTransacaoId > 0) {
      tef = await getAsync(
        `SELECT id, status, nsu, autorizacao, idempotency_key, valor, tipo, venda_id
         FROM tef_transacoes WHERE id = ?`,
        [tefTransacaoId]
      );
    } else {
      tef = await getAsync(
        `SELECT id, status, nsu, autorizacao, idempotency_key, valor, tipo, venda_id
         FROM tef_transacoes
         WHERE venda_id = ?
         ORDER BY id DESC LIMIT 1`,
        [vendaId]
      );
    }

    if (tef) {
      const status = String(tef.status || '').toLowerCase();
      if (status === 'aprovado') {
        return res.status(409).json({
          sucesso: false,
          codigo: 'TEF_APROVADO_EXIGE_ESTORNO',
          error: 'Pagamento aprovado exige procedimento oficial de estorno/cancelamento financeiro.',
          tef_transacao_id: tef.id,
          podeNovaCobranca: false
        });
      }
      const semEvidenciaFinanceira = !String(tef.nsu || '').trim()
        && !String(tef.autorizacao || '').trim();
      if (status === 'pendente' || status === 'erro') {
        // Cancelou / timeout / abandono sem NSU: encerra sem efeito e libera.
        if (semEvidenciaFinanceira) {
          await runAsync(
            `UPDATE tef_transacoes
             SET status = 'nao_realizada',
                 mensagem_resposta = COALESCE(mensagem_resposta, ?),
                 atualizado_em = CURRENT_TIMESTAMP
             WHERE id = ? AND venda_id = ? AND status IN ('pendente', 'erro')`,
            [
              'Tentativa cancelada/abandonada sem NSU — liberada para nova cobrança',
              tef.id,
              vendaId
            ]
          );
          tef = {
            ...tef,
            status: 'nao_realizada',
            mensagem_resposta: 'Tentativa cancelada/abandonada sem NSU — liberada para nova cobrança'
          };
        } else if (status === 'pendente') {
          return res.status(409).json({
            sucesso: false,
            codigo: 'TEF_RESULTADO_DESCONHECIDO',
            error: 'Resultado desconhecido — não é seguro cobrar novamente; verifique a operação.',
            tef_transacao_id: tef.id,
            estado: 'UNKNOWN',
            podeNovaCobranca: false
          });
        }
      }
      const statusApos = String(tef.status || '').toLowerCase();
      if (statusApos !== 'negado'
        && statusApos !== 'cancelado'
        && statusApos !== 'erro'
        && statusApos !== 'nao_realizada'
        && statusApos !== 'não_realizada') {
        return res.status(409).json({
          sucesso: false,
          codigo: 'TEF_ESTADO_NAO_LIBERA',
          error: 'Estado da tentativa não libera nova cobrança automaticamente.',
          status_tef: tef.status,
          podeNovaCobranca: false
        });
      }
    }

    if (forcarCancelarVenda) {
      return cancelarAguardandoPorRecusa(req, res);
    }

    // Preserva venda e itens; não apaga TEF/NSU/comprovantes.
    await runAsync(
      `INSERT INTO tef_logs (transacao_id, tipo, mensagem, payload, criado_em, hash_integridade)
       VALUES (?, 'TEF_FORMA_PAGAMENTO_LIBERADA', ?, ?, datetime('now'), ?)`,
      [
        tef ? tef.id : null,
        'Forma de pagamento liberada; venda preservada para nova tentativa',
        JSON.stringify({
          vendaId,
          tef_transacao_id: tef ? tef.id : null,
          status_tef: tef ? tef.status : null,
          nsu: tef ? tef.nsu : null,
          autorizacao: tef ? tef.autorizacao : null,
          novaCobranca: true
        }),
        require('crypto')
          .createHash('sha256')
          .update(`liberar-forma-${vendaId}-${tef ? tef.id : 0}-${Date.now()}`)
          .digest('hex')
      ]
    );

    let travaTef = null;
    if (tef && tef.id) {
      try {
        const tefManager = require('../tef/TefManager');
        if (tefManager && typeof tefManager.liberarTravaAposTentativaSemEfeito === 'function') {
          travaTef = await tefManager.liberarTravaAposTentativaSemEfeito(tef.id);
        }
      } catch (errTrava) {
        travaTef = {
          ok: false,
          codigo: 'TEF_TRAVA_LIBERACAO_FALHOU',
          mensagem: errTrava && errTrava.message
        };
      }
    }

    return res.status(200).json({
      sucesso: true,
      venda_id: vendaId,
      codigo: venda.codigo,
      status: venda.status,
      status_pagamento: venda.status_pagamento,
      total: Number(venda.total || 0),
      desconto: Number(venda.desconto || 0),
      tef_transacao_id: tef ? tef.id : null,
      status_tef: tef ? tef.status : null,
      podeNovaCobranca: true,
      trava_tef: travaTef,
      itens_preservados: true,
      evidencias_preservadas: true,
      message: 'Forma de pagamento liberada. Escolha outra modalidade ou nova tentativa TEF.'
    });
  } catch (error) {
    console.error('liberarFormaPagamentoTef:', error);
    return res.status(500).json({ sucesso: false, error: error.message });
  }
}

/**
 * Cancela venda em aguardando_pagamento sem alterar TEF existente.
 * Usado por HTTP cancelar-aguardando-tef e por TEF-57 (sem TX financeira).
 *
 * @param {object} opcoes
 * @param {number} opcoes.vendaId
 * @param {boolean} [opcoes.exigirSemTefNemPagamento=false] — TEF-57: bloqueia se houver TEF/pagamento
 * @param {string} [opcoes.motivo]
 * @param {string} [opcoes.operador]
 */
async function cancelarVendaAguardandoTefInterno(opcoes = {}) {
  const vendaId = Number(opcoes.vendaId);
  if (!Number.isInteger(vendaId) || vendaId <= 0) {
    const err = new Error('venda_id inválido.');
    err.code = 'VENDA_ID_INVALIDO';
    err.statusCode = 400;
    throw err;
  }

  const persistirAuditoria = opcoes.persistirAuditoria === true;
  const exigirSemTefNemPagamento = opcoes.exigirSemTefNemPagamento === true;
  const encerramentoAdministrativo = opcoes.contexto === 'encerramento_administrativo';
  // COR-06: TX sob autoridade da conexão singleton.
  await beginImmediateSafe();
  restaurarContextoTxChamador();
  try {
    const venda = await getAsync(
      `SELECT id, status, status_pagamento, status_venda, cancelada, tef_transacao_id, total,
              forma_pagamento, idempotency_response_json
       FROM vendas WHERE id = ?`,
      [vendaId]
    );
    if (!venda) {
      const err = new Error('Venda não encontrada.');
      err.code = 'VENDA_INEXISTENTE';
      err.statusCode = 404;
      throw err;
    }

    const jaCancelada = Number(venda.cancelada) === 1
      || String(venda.status || '').toLowerCase() === 'cancelada'
      || String(venda.status_pagamento || '').toLowerCase() === 'cancelada';
    if (jaCancelada) {
      const registroAuditoria = persistirAuditoria
        ? await getAsync(
          `SELECT COUNT(*) AS c FROM auditoria
           WHERE referencia_tipo = 'venda'
             AND referencia_id = ?
             AND acao = 'cancelar_venda_pendente_tef'`,
          [vendaId]
        )
        : null;
      await execAsync('COMMIT');
      await reconciliarSlotDestaxaDaVenda(
        vendaId,
        venda.tef_transacao_id || null,
        'cancelamento_idempotente'
      );
      return {
        ok: true,
        idempotente: true,
        alterado: false,
        venda_id: vendaId,
        status: 'cancelada',
        status_pagamento: 'cancelada',
        auditoria_persistida: Boolean(
          persistirAuditoria && Number(registroAuditoria && registroAuditoria.c) > 0
        ),
        message: 'Venda já estava cancelada.'
      };
    }

    if (String(venda.status) !== STATUS_AGUARDANDO
      && String(venda.status_pagamento) !== STATUS_AGUARDANDO) {
      const err = new Error('Somente venda aguardando TEF pode ser cancelada por este fluxo.');
      err.code = 'VENDA_NAO_AGUARDA_TEF';
      err.statusCode = 409;
      err.detalhes = { status: venda.status, status_pagamento: venda.status_pagamento };
      throw err;
    }

    if (exigirSemTefNemPagamento) {
      if (venda.tef_transacao_id != null && Number(venda.tef_transacao_id) > 0) {
        const err = new Error('Venda possui tef_transacao_id — encerramento administrativo bloqueado.');
        err.code = encerramentoAdministrativo ? 'VENDA_PENDENTE_COM_TEF' : 'TEF57_VENDA_COM_TEF';
        err.statusCode = 409;
        throw err;
      }

      const tefs = await getAsync(
        'SELECT COUNT(*) AS c FROM tef_transacoes WHERE venda_id = ?',
        [vendaId]
      );
      if (Number(tefs && tefs.c) > 0) {
        const err = new Error('Existem transações TEF para a venda — encerramento administrativo bloqueado.');
        err.code = encerramentoAdministrativo ? 'VENDA_PENDENTE_COM_TEF' : 'TEF57_VENDA_COM_TEF';
        err.statusCode = 409;
        throw err;
      }

      const pagamentos = await getAsync(
        'SELECT COUNT(*) AS c FROM venda_pagamentos WHERE venda_id = ?',
        [vendaId]
      );
      const recebimentos = await getAsync(
        'SELECT COUNT(*) AS c FROM venda_recebimentos WHERE venda_id = ?',
        [vendaId]
      );
      if (Number(pagamentos && pagamentos.c) > 0 || Number(recebimentos && recebimentos.c) > 0) {
        const err = new Error('Venda possui pagamento ou recebimento registrado — encerramento administrativo bloqueado.');
        err.code = encerramentoAdministrativo
          ? 'VENDA_PENDENTE_COM_PAGAMENTO'
          : 'TEF57_VENDA_COM_PAGAMENTO';
        err.statusCode = 409;
        throw err;
      }
    }

    const upd = exigirSemTefNemPagamento
      ? await runAsync(
        `UPDATE vendas
         SET status = 'cancelada',
             status_pagamento = 'cancelada',
             cancelada = 1,
             data_cancelamento = CURRENT_TIMESTAMP
         WHERE id = ?
           AND cancelada = 0
           AND (status = ? OR status_pagamento = ?)
           AND (tef_transacao_id IS NULL OR tef_transacao_id = 0)`,
        [vendaId, STATUS_AGUARDANDO, STATUS_AGUARDANDO]
      )
      : await runAsync(
        `UPDATE vendas
         SET status = 'cancelada',
             status_pagamento = 'cancelada',
             cancelada = 1,
             data_cancelamento = CURRENT_TIMESTAMP
         WHERE id = ?
           AND cancelada = 0
           AND (status = ? OR status_pagamento = ?)`,
        [vendaId, STATUS_AGUARDANDO, STATUS_AGUARDANDO]
      );

    if (!upd || Number(upd.changes) !== 1) {
      const err = new Error('Cancelamento não afetou exatamente 1 linha (concorrência ou precondição).');
      err.code = exigirSemTefNemPagamento && !encerramentoAdministrativo
        ? 'TEF57_CANCELAMENTO_CONFLITO'
        : 'VENDA_CANCELAMENTO_CONFLITO';
      err.statusCode = 409;
      err.detalhes = { changes: upd ? upd.changes : null };
      throw err;
    }

    if (persistirAuditoria) {
      const motivo = opcoes.motivo || null;
      await runAsync(
        `INSERT INTO vendas_canceladas (venda_id, motivo, usuario_id)
         VALUES (?, ?, ?)`,
        [vendaId, motivo, opcoes.usuarioId || null]
      );
      await gravarAuditoria({
        usuario_id: opcoes.usuarioId || null,
        usuario_nome: opcoes.usuarioNome || opcoes.operador || null,
        modulo: 'vendas',
        acao: 'cancelar_venda_pendente_tef',
        referencia_tipo: 'venda',
        referencia_id: vendaId,
        detalhes: {
          motivo_cancelamento: motivo,
          status_anterior: STATUS_AGUARDANDO,
          status_final: 'cancelada',
          tef_transacao_id: venda.tef_transacao_id || null,
          sessao_id: opcoes.sessaoId || null
        },
        ip_requisicao: opcoes.ipRequisicao || null
      });
    }

    // COR-03: após cancelamento confirmado, encerra proteção mantendo histórico do stamp.
    const stampAntes = lerStampComposicaoSequencial(venda.idempotency_response_json);
    if (stampAntes.composicao_sequencial) {
      const jsonEncerrado = encerrarProtecaoComposicaoSequencial(
        venda.idempotency_response_json,
        opcoes.motivo || 'cancelamento_aguardando_tef'
      );
      await runAsync(
        `UPDATE vendas SET idempotency_response_json = ? WHERE id = ?`,
        [JSON.stringify(jsonEncerrado), vendaId]
      );
    }

    await execAsync('COMMIT');
    await reconciliarSlotDestaxaDaVenda(
      vendaId,
      venda.tef_transacao_id || null,
      'cancelamento_venda'
    );
    return {
      ok: true,
      idempotente: false,
      alterado: true,
      venda_id: vendaId,
      status: 'cancelada',
      status_pagamento: 'cancelada',
      composicao_sequencial: stampAntes.composicao_sequencial === true,
      protecao_encerrada: stampAntes.composicao_sequencial === true,
      cancelada: 1,
      motivo: opcoes.motivo || null,
      operador: opcoes.operador || null,
      auditoria_persistida: persistirAuditoria,
      dll_chamada: false,
      sefaz_acionada: false,
      message: 'Venda pendente cancelada. Sem evento fiscal/SEFAZ. Evidências TEF preservadas se existirem.'
    };
  } catch (error) {
    try {
      await execAsync('ROLLBACK');
    } catch (rollbackError) {
      console.error('Falha ao reverter cancelamento de venda pendente:', rollbackError.message);
    }
    throw error;
  }
}

/**
 * Cancela venda pendente sem apagar o histórico TEF.
 */
async function cancelarAguardandoPorRecusa(req, res) {
  const vendaId = Number(req.params.id);
  if (!Number.isInteger(vendaId) || vendaId <= 0) {
    return res.status(400).json({ sucesso: false, error: 'venda_id inválido.' });
  }
  try {
    const out = await cancelarVendaAguardandoTefInterno({
      vendaId,
      exigirSemTefNemPagamento: req.body?.exigirSemTefNemPagamento === true,
      persistirAuditoria: true,
      contexto: req.body?.exigirSemTefNemPagamento === true ? 'encerramento_administrativo' : null,
      motivo: req.body?.motivo || 'cancelar-aguardando-tef',
      operador: req.user?.username || req.user?.nome || null,
      usuarioId: req.operadorId || req.user?.id || null,
      usuarioNome: req.user?.username || req.user?.nome || null,
      ipRequisicao: req.ip || null,
      sessaoId: req.caixaSessaoId || null
    });
    return res.status(200).json({
      sucesso: true,
      ...out
    });
  } catch (error) {
    const status = error.statusCode || 500;
    return res.status(status).json({
      sucesso: false,
      codigo: error.code || null,
      error: error.message,
      detalhes: error.detalhes || null
    });
  }
}

module.exports = {
  STATUS_AGUARDANDO,
  CONTRATO_RECEBIMENTO_SEQUENCIAL,
  CODIGO_BLOQUEIO_FINALIZACAO,
  flagAguardar,
  flagVerdadeira,
  resolverIntencaoEmitirFiscal,
  parseRespostaIdempotente,
  aplicarEmissaoFiscalAposConfirmacaoTef,
  sincronizarCpfConsumidorAntesEmissao,
  ehContratoPersistenciaSequencial,
  lerStampComposicaoSequencial,
  mesclarPreservandoStamp,
  deveBloquearFinalizacaoUnitaria,
  stampSequencialAutorizadoNaRequisicao,
  resolverRespostaAposConflitoIdempotencia,
  classificarEstadoTransacaoSequencial,
  withSharedSqliteConnLock,
  persistirAguardandoTef,
  persistirAguardandoTefSequencial,
  recomporComposicaoFiscalSequencial,
  aplicarComposicaoFiscalOficialNoBody,
  confirmarPagamentoTef,
  confirmarFechamentoMultiTefSequencial,
  cancelarAguardandoPorRecusa,
  cancelarVendaAguardandoTefInterno,
  liberarFormaPagamentoTef,
  montarRespostaPendente
};
