'use strict';

/**
 * DESTAXA-PIX-07 — Recuperação restrita da venda 14 (PIX TEF-28 homologação).
 *
 * Não cria venda nova. Não consome permit.
 * Não chama DLL, TX_START, TX_CONTINUE, TX_FINALIZE nem QR Code.
 * Não altera CRT/débito/crédito. Gate global permanece OFF.
 */

const db = require('../../../database');
const {
  REAL_TRANSACTION_ENV,
  OPERACOES_REAIS_PERMITIDAS,
  inspecionarGateFinanceiro,
  VALOR_HOMOLOGACAO_CENTAVOS
} = require('./destaxaConstantes');
const tef28 = require('./destaxaHomologacaoTef28Ativacao');

const ALVO = Object.freeze({
  vendaId: 31,
  codigo: 'VND-PIXLOOP-20261208195842',
  sessaoId: 'sessao_bf125bd9462d996a4808641b',
  permitId: 'permit_bb8132d379b6c56ed8c35bac',
  slotId: 'TEF27-PIX',
  fase: 'PAGAMENTO',
  operacao: 'PIX',
  valorCentavos: VALOR_HOMOLOGACAO_CENTAVOS,
  produtoHomologacaoId: 230
});

const STATUS_AGUARDANDO = 'aguardando_pagamento';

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

function falha(codigo, mensagem, extra = {}) {
  return {
    ok: false,
    codigo,
    mensagem,
    dll_chamada: false,
    tx_start: false,
    permit_consumido: false,
    cobranca_iniciada: false,
    venda_nova_criada: false,
    ...extra
  };
}

function lerLedgerRo(deps = {}) {
  if (typeof deps.lerLedger === 'function') return deps.lerLedger();
  return tef28.lerLedgerSnapshotReadOnly
    ? tef28.lerLedgerSnapshotReadOnly()
    : JSON.parse(require('fs').readFileSync(tef28.obterCaminhoLedger(), 'utf8'));
}

function validarLedgerPix07(ledger) {
  const sessao = ledger && ledger.sessao;
  if (!sessao) {
    return falha('PIX07_SESSAO_AUSENTE', 'Ledger TEF-28 sem sessão.');
  }
  if (String(sessao.id) !== ALVO.sessaoId) {
    return falha('PIX07_SESSAO_DIVERGENTE', 'Sessão TEF-28 divergente do alvo PIX-07.', {
      recebido: sessao.id,
      esperado: ALVO.sessaoId
    });
  }
  if (String(sessao.status) !== 'ATIVA') {
    return falha('PIX07_SESSAO_INATIVA', `Sessão não está ATIVA (status=${sessao.status}).`);
  }
  if (!(Number(sessao.expiraEmMs) > Date.now())) {
    return falha('PIX07_SESSAO_EXPIRADA', 'TTL da sessão TEF-28 expirou.');
  }

  const slot = sessao.slots && sessao.slots[ALVO.slotId];
  if (!slot) {
    return falha('PIX07_SLOT_AUSENTE', `Slot ${ALVO.slotId} ausente.`);
  }
  if (String(slot.estado) !== 'PRONTO_PAGAMENTO') {
    return falha('PIX07_SLOT_ESTADO', `Slot ${ALVO.slotId} em estado ${slot.estado}.`);
  }
  if (Number(slot.vendaId) !== ALVO.vendaId) {
    return falha('PIX07_VENDA_SLOT_DIVERGENTE', `Slot PIX não está vinculado à venda ${ALVO.vendaId}.`, {
      vendaIdSlot: slot.vendaId
    });
  }

  const pag = slot.fases && slot.fases[ALVO.fase];
  if (!pag) {
    return falha('PIX07_PERMIT_AUSENTE', 'Fase PAGAMENTO ausente no slot PIX.');
  }
  if (String(pag.permitId) !== ALVO.permitId) {
    return falha('PIX07_PERMIT_DIVERGENTE', 'Permit PIX divergente do alvo PIX-07.', {
      recebido: pag.permitId,
      esperado: ALVO.permitId
    });
  }
  if (String(pag.status) !== 'ISSUED') {
    return falha('PIX07_PERMIT_NAO_ISSUED', `Permit não está ISSUED (status=${pag.status}).`);
  }
  if (pag.consumidoEm != null) {
    return falha('PIX07_PERMIT_CONSUMIDO', 'Permit já possui consumidoEm.');
  }
  if (String(pag.operacao || '').toUpperCase() !== ALVO.operacao) {
    return falha('PIX07_OPERACAO_DIVERGENTE', `Operação do permit é ${pag.operacao}, esperado PIX.`);
  }
  if (Number(pag.valorCentavos) !== ALVO.valorCentavos) {
    return falha('PIX07_VALOR_DIVERGENTE', 'Valor do permit diverge de R$ 1,00.');
  }

  return {
    ok: true,
    sessao: {
      id: sessao.id,
      status: sessao.status,
      expiraEm: sessao.expiraEm,
      expiraEmMs: sessao.expiraEmMs
    },
    slot: {
      slotId: ALVO.slotId,
      estado: slot.estado,
      vendaId: slot.vendaId
    },
    permit: {
      permitId: pag.permitId,
      status: pag.status,
      operacao: pag.operacao,
      fase: ALVO.fase,
      valorCentavos: pag.valorCentavos,
      consumidoEm: null
    }
  };
}

function validarPedidoRecuperacao(body = {}) {
  const vendaId = Number(body.venda_id != null ? body.venda_id : body.vendaId);
  const codigo = String(body.codigo || body.identificador || '').trim();
  const slotId = String(body.slot_id || body.slotId || ALVO.slotId).trim().toUpperCase();
  const valorCentavos = body.valor_centavos != null
    ? Number(body.valor_centavos)
    : (body.valor != null ? Math.round(Number(body.valor) * 100) : ALVO.valorCentavos);

  if (vendaId !== ALVO.vendaId) {
    return falha('PIX07_VENDA_NAO_PERMITIDA', `Somente a venda ${ALVO.vendaId} pode ser recuperada neste fluxo.`, {
      vendaId
    });
  }
  if (codigo && codigo !== ALVO.codigo) {
    return falha('PIX07_CODIGO_DIVERGENTE', `Identificador da venda diverge de ${ALVO.codigo}.`, {
      codigoRecebido: codigo,
      codigoEsperado: ALVO.codigo
    });
  }
  if (slotId !== ALVO.slotId) {
    return falha('PIX07_SLOT_NAO_PERMITIDO', 'Somente o slot TEF27-PIX é aceito.', { slotId });
  }
  if (valorCentavos !== ALVO.valorCentavos) {
    return falha('PIX07_VALOR_NAO_PERMITIDO', 'Somente R$ 1,00 (100 centavos) é aceito.', {
      valorCentavos
    });
  }
  if (body.permit_id && String(body.permit_id) !== ALVO.permitId) {
    return falha('PIX07_PERMIT_PEDIDO_DIVERGENTE', 'permit_id informado diverge do alvo.');
  }
  if (body.sessao_id && String(body.sessao_id) !== ALVO.sessaoId) {
    return falha('PIX07_SESSAO_PEDIDO_DIVERGENTE', 'sessao_id informado diverge do alvo.');
  }
  return { ok: true, vendaId, codigo: codigo || ALVO.codigo, slotId, valorCentavos };
}

async function garantirItemHomologacao(vendaId, deps = {}) {
  const all = deps.allAsync || allAsync;
  const get = deps.getAsync || getAsync;
  const run = deps.runAsync || runAsync;
  const itens = await all('SELECT id, produto_id, quantidade, preco_unitario, subtotal FROM vendas_itens WHERE venda_id = ?', [vendaId]);
  if (itens.length > 0) {
    return { criado: false, itens };
  }
  const produto = await get(
    'SELECT id, nome, codigo_barras, preco_venda, item_fiscal FROM produtos WHERE id = ?',
    [ALVO.produtoHomologacaoId]
  );
  if (!produto) {
    throw Object.assign(new Error('Produto de homologação 230 ausente.'), { codigo: 'PIX07_PRODUTO_AUSENTE' });
  }
  await run(
    `INSERT INTO vendas_itens (
       venda_id, produto_id, quantidade, preco_unitario, desconto_percentual, desconto_atacado,
       tipo_preco, subtotal, item_fiscal, quantidade_fiscal, quantidade_nao_fiscal,
       valor_fiscal, valor_nao_fiscal, modo_venda, tipo_venda, preco_unitario_interno,
       desconto_valor, desconto_manual, quantidade_baixa_fiscal, quantidade_baixa_nao_fiscal
     ) VALUES (?, ?, 1, 1, 0, 0, 'varejo', 1, 1, 1, 0, 1, 0, 'unidade', 'UNIDADE', 1, 0, 0, 0, 0)`,
    [vendaId, produto.id]
  );
  const itensPos = await all(
    'SELECT id, produto_id, quantidade, preco_unitario, subtotal FROM vendas_itens WHERE venda_id = ?',
    [vendaId]
  );
  return { criado: true, itens: itensPos, produto };
}

async function alinharStatusAguardando(venda, deps = {}) {
  const run = deps.runAsync || runAsync;
  const status = String(venda.status || '');
  const statusPag = String(venda.status_pagamento || '');
  if (status === STATUS_AGUARDANDO && statusPag === STATUS_AGUARDANDO) {
    return { alterado: false };
  }
  if (status === 'concluida' || statusPag === 'quitada' || Number(venda.cancelada) === 1) {
    throw Object.assign(
      new Error('Venda 14 não está elegível para recuperação (concluída/cancelada).'),
      { codigo: 'PIX07_VENDA_NAO_ELEGIVEL' }
    );
  }
  await run(
    `UPDATE vendas
     SET status = ?, status_pagamento = ?, forma_pagamento = 'pix_tef', status_venda = 'ABERTA'
     WHERE id = ? AND codigo = ? AND cancelada = 0`,
    [STATUS_AGUARDANDO, STATUS_AGUARDANDO, ALVO.vendaId, ALVO.codigo]
  );
  return { alterado: true };
}

function montarCarrinhoPdv(itensDb, produtoMap) {
  return (itensDb || []).map((item, idx) => {
    const prod = produtoMap[item.produto_id] || {};
    const qtd = Number(item.quantidade || 1);
    const preco = Number(item.preco_unitario || 1);
    return {
      linha_id: `PIX07_L${item.id || idx}`,
      id: Number(item.produto_id),
      nome: prod.nome || 'ITEM HOMOLOG PIX',
      codigo_barras: prod.codigo_barras || null,
      quantidade: qtd,
      preco_unitario: preco,
      preco_base: preco,
      desconto_percentual: 0,
      desconto_valor: 0,
      desconto_manual: 0,
      desconto_atacado: 0,
      tipo_preco: 'varejo',
      subtotal: Number(item.subtotal != null ? item.subtotal : (qtd * preco)),
      item_fiscal: Number(item.item_fiscal != null ? item.item_fiscal : 1),
      tipo_venda: 'UNIDADE',
      homologacao_pix07: true
    };
  });
}

/**
 * Recupera a venda 14 para o PDV sem criar venda nova e sem TX financeira.
 */
async function recuperarVenda14PixHomologacao(pedido = {}, deps = {}) {
  const gate = (deps.inspecionarGate || inspecionarGateFinanceiro)();
  if (gate.habilitado === true) {
    return falha('PIX07_GATE_GLOBAL_ON', `${REAL_TRANSACTION_ENV}=1 — recuperação PIX-07 exige gate OFF.`);
  }
  if (!Array.isArray(OPERACOES_REAIS_PERMITIDAS)
    || OPERACOES_REAIS_PERMITIDAS.length !== 1
    || OPERACOES_REAIS_PERMITIDAS[0] !== 'CRT') {
    return falha('PIX07_ALLOWLIST_ALTERADA', 'Allowlist global divergente (esperado somente CRT).');
  }
  if (pedido.confirmacao_manual_operador !== true) {
    return falha('PIX07_CONFIRMACAO_OBRIGATORIA', 'confirmacao_manual_operador=true é obrigatória.');
  }

  const pedidoOk = validarPedidoRecuperacao(pedido);
  if (!pedidoOk.ok) return pedidoOk;

  let ledger;
  try {
    ledger = lerLedgerRo(deps);
  } catch (error) {
    return falha('PIX07_LEDGER_INDISPONIVEL', error.message || 'Falha ao ler ledger TEF-28.');
  }
  const ledgerOk = validarLedgerPix07(ledger);
  if (!ledgerOk.ok) return ledgerOk;

  const get = deps.getAsync || getAsync;
  const all = deps.allAsync || allAsync;
  const venda = await get(
    `SELECT id, codigo, total, status, status_pagamento, status_venda, forma_pagamento,
            cancelada, tef_transacao_id, valor_fiscal, valor_nao_fiscal, observacao
     FROM vendas WHERE id = ?`,
    [ALVO.vendaId]
  );
  if (!venda) {
    return falha('PIX07_VENDA_NAO_ENCONTRADA', `Venda ${ALVO.vendaId} não encontrada.`);
  }
  if (String(venda.codigo) !== ALVO.codigo) {
    return falha('PIX07_CODIGO_DIVERGENTE', `Código da venda ${ALVO.vendaId} diverge do esperado.`, {
      codigoRecebido: venda.codigo,
      codigoEsperado: ALVO.codigo
    });
  }
  if (Number(venda.cancelada) === 1) {
    return falha('PIX07_VENDA_CANCELADA', `Venda ${ALVO.vendaId} está cancelada.`);
  }
  if (Number(venda.total) !== 1) {
    return falha('PIX07_TOTAL_DIVERGENTE', `Total da venda ${ALVO.vendaId} não é R$ 1,00.`);
  }
  if (venda.tef_transacao_id != null) {
    return falha('PIX07_TEF_JA_VINCULADA', `Venda ${ALVO.vendaId} já possui tef_transacao_id.`);
  }

  let itemInfo;
  let statusInfo;
  try {
    itemInfo = await garantirItemHomologacao(ALVO.vendaId, deps);
    statusInfo = await alinharStatusAguardando(venda, deps);
  } catch (error) {
    return falha(error.codigo || 'PIX07_PREPARO_VENDA_FALHOU', error.message);
  }

  const vendaPos = await get(
    `SELECT id, codigo, total, status, status_pagamento, status_venda, forma_pagamento,
            cancelada, tef_transacao_id, valor_fiscal, valor_nao_fiscal
     FROM vendas WHERE id = ?`,
    [ALVO.vendaId]
  );
  const itensPos = await all(
    `SELECT vi.*, p.nome AS produto_nome, p.codigo_barras
     FROM vendas_itens vi
     LEFT JOIN produtos p ON p.id = vi.produto_id
     WHERE vi.venda_id = ?`,
    [ALVO.vendaId]
  );
  const produtoMap = {};
  for (const it of itensPos) {
    produtoMap[it.produto_id] = {
      nome: it.produto_nome,
      codigo_barras: it.codigo_barras
    };
  }

  return {
    ok: true,
    codigo: null,
    mensagem: `Venda ${ALVO.vendaId} recuperada para homologação PIX TEF-28. Sem cobrança/TX/consumo de permit.`,
    dll_chamada: false,
    tx_start: false,
    permit_consumido: false,
    cobranca_iniciada: false,
    venda_nova_criada: false,
    gate: {
      habilitado: false,
      allowlist: OPERACOES_REAIS_PERMITIDAS.slice()
    },
    tef28: {
      sessao: ledgerOk.sessao,
      slot: ledgerOk.slot,
      permit: ledgerOk.permit
    },
    venda: {
      id: Number(vendaPos.id),
      codigo: vendaPos.codigo,
      total: Number(vendaPos.total),
      status: vendaPos.status,
      status_pagamento: vendaPos.status_pagamento,
      status_venda: vendaPos.status_venda,
      forma_pagamento: 'pix_tef',
      valor_fiscal: Number(vendaPos.valor_fiscal || 1),
      valor_nao_fiscal: Number(vendaPos.valor_nao_fiscal || 0),
      tef_transacao_id: vendaPos.tef_transacao_id
    },
    itens: itensPos.map((it) => ({
      id: it.id,
      produto_id: it.produto_id,
      nome: it.produto_nome,
      quantidade: Number(it.quantidade),
      preco_unitario: Number(it.preco_unitario),
      subtotal: Number(it.subtotal)
    })),
    carrinho_pdv: montarCarrinhoPdv(itensPos, produtoMap),
    preparo: {
      itemGarantido: itemInfo.criado === true,
      statusAlinhado: statusInfo.alterado === true
    },
    instrucoes_pdv: {
      forma_pagamento: 'pix_tef',
      usar_venda_existente: true,
      nao_criar_venda_nova: true,
      confirmações_tef53_obrigatorias: true
    }
  };
}

module.exports = {
  ALVO,
  STATUS_AGUARDANDO,
  validarPedidoRecuperacao,
  validarLedgerPix07,
  montarCarrinhoPdv,
  recuperarVenda14PixHomologacao
};
