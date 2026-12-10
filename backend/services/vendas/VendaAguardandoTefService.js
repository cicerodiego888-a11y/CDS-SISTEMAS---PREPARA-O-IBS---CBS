'use strict';

/**
 * Persistência comercial antes da autorização TEF.
 * Não inicia autorização financeira (sem NativeHost / pinpad / TX_*).
 * Estoque só na confirmação.
 */

const db = require('../../database');
const moment = require('moment');
const tefFluxoPagamento = require('../tef/tefFluxoPagamento');
const tefVinculoVendaService = require('../tef/tefVinculoVendaService');
const { gravarAuditoria } = require('../auditoria');
const { agoraLocalBrasil } = require('./VendaFinanceiroService');
const { normalizarTipoVendaItem } = require('../vendaUnidadeHelpers');
const {
  resolverParcelasMotorItemPersistencia,
  assertPersistenciaItensAlinhadaAoCabecalho
} = require('../fiscal/segregarItensFiscaisDocumento');

const STATUS_AGUARDANDO = 'aguardando_pagamento';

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

function getAsync(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row || null)));
  });
}

function allAsync(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])));
  });
}

function runAsync(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function onRun(err) {
      if (err) return reject(err);
      resolve({ lastID: this.lastID, changes: this.changes });
    });
  });
}

function execAsync(sql) {
  return new Promise((resolve, reject) => {
    db.run(sql, (err) => (err ? reject(err) : resolve()));
  });
}

const RE_TX_JA_ATIVA = /cannot start a transaction within a transaction/i;

/**
 * Abre BEGIN IMMEDIATE; se houver TX órfã na conexão compartilhada, faz ROLLBACK
 * e tenta de novo (evita toast SQLITE_ERROR em segunda cobrança TEF).
 */
async function beginImmediateSafe() {
  try {
    await execAsync('BEGIN IMMEDIATE');
  } catch (err) {
    if (!RE_TX_JA_ATIVA.test(String(err && err.message || ''))) throw err;
    try { await execAsync('ROLLBACK'); } catch (_) { /* ignore */ }
    await execAsync('BEGIN IMMEDIATE');
  }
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
  return {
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
    if (!(valorFiscal > 0) || paraCentavos(valorFiscal) == null) {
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
          const pendenteCached = parseRespostaIdempotente(existente.idempotency_response_json);
          const resposta = pendenteCached && pendenteCached.aguardando_autorizacao_tef
            ? pendenteCached
            : montarRespostaPendente(existente, {
              emitir_fiscal: pendenteCached?.emitir_fiscal ?? resolverIntencaoEmitirFiscal({ body })
            });
          if (!existente.idempotency_response_json) {
            await runAsync(
              `UPDATE vendas SET idempotency_response_json = ? WHERE id = ?`,
              [JSON.stringify(resposta), existente.id]
            );
          }
          return res.status(200).json(resposta);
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
    const emitirFiscalIntent = resolverIntencaoEmitirFiscal({ body });
    const cpfCnpjNota = emitirFiscalIntent
      ? String(body.cpf_cnpj_nota || '').replace(/\D/g, '') || null
      : null;

    await beginImmediateSafe();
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

      const resposta = montarRespostaPendente({
        id: vendaId,
        codigo,
        total,
        valor_fiscal: valorFiscal,
        valor_nao_fiscal: valorNaoFiscal,
        emitir_fiscal: emitirFiscalIntent
      }, { emitir_fiscal: emitirFiscalIntent });

      await runAsync(
        `UPDATE vendas SET idempotency_response_json = ? WHERE id = ?`,
        [JSON.stringify(resposta), vendaId]
      );

      await execAsync('COMMIT');
      return res.status(200).json(resposta);
    } catch (err) {
      try { await execAsync('ROLLBACK'); } catch (_) { /* ignore */ }
      if (/UNIQUE constraint failed: vendas\.idempotency_key/i.test(String(err.message || ''))) {
        const existente = await buscarPendentePorIdempotencia(idem?.chave);
        if (existente) {
          const pendenteCached = parseRespostaIdempotente(existente.idempotency_response_json);
          return res.status(200).json(montarRespostaPendente(existente, {
            emitir_fiscal: pendenteCached?.emitir_fiscal ?? emitirFiscalIntent
          }));
        }
      }
      throw err;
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
    const venda = await getAsync(
      `SELECT id, codigo, total, desconto, status, status_pagamento, valor_fiscal,
              valor_nao_fiscal, forma_pagamento, tef_transacao_id, idempotency_response_json
       FROM vendas WHERE id = ?`,
      [vendaId]
    );
    if (!venda) {
      return res.status(404).json({ sucesso: false, codigo: 'VENDA_INEXISTENTE', error: 'Venda não encontrada.' });
    }

    const pendenteCached = parseRespostaIdempotente(venda.idempotency_response_json);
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
        await runAsync(
          `UPDATE vendas SET idempotency_response_json = ? WHERE id = ?`,
          [JSON.stringify(respostaJa), vendaId]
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

    await beginImmediateSafe();
    try {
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

      await runAsync(
        `UPDATE vendas SET idempotency_response_json = ? WHERE id = ?`,
        [JSON.stringify(resposta), vendaId]
      );

      await execAsync('COMMIT');

      // Emissão oficial somente após COMMIT comercial (mesmo núcleo do dinheiro).
      // NFC-e só com venda quitada (emissor exige quitada). Com B pendente, emite após B.
      let respostaComFiscal = resposta;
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
          resposta,
          emitirFiscalSeSolicitado
        });
        if (respostaComFiscal.fiscal != null || emitirFiscal) {
          await runAsync(
            `UPDATE vendas SET idempotency_response_json = ? WHERE id = ?`,
            [JSON.stringify(respostaComFiscal), vendaId]
          );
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
      if (status === 'pendente') {
        return res.status(409).json({
          sucesso: false,
          codigo: 'TEF_RESULTADO_DESCONHECIDO',
          error: 'Resultado desconhecido — não é seguro cobrar novamente; verifique a operação.',
          tef_transacao_id: tef.id,
          estado: 'UNKNOWN',
          podeNovaCobranca: false
        });
      }
      if (status !== 'negado' && status !== 'cancelado' && status !== 'erro') {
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
  await beginImmediateSafe();
  try {
    const venda = await getAsync(
      `SELECT id, status, status_pagamento, status_venda, cancelada, tef_transacao_id, total, forma_pagamento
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
  flagAguardar,
  flagVerdadeira,
  resolverIntencaoEmitirFiscal,
  parseRespostaIdempotente,
  aplicarEmissaoFiscalAposConfirmacaoTef,
  persistirAguardandoTef,
  confirmarPagamentoTef,
  cancelarAguardandoPorRecusa,
  cancelarVendaAguardandoTefInterno,
  liberarFormaPagamentoTef,
  montarRespostaPendente
};
