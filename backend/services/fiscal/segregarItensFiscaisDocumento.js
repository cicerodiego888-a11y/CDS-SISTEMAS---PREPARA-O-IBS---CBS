'use strict';

/**
 * TEF-MIXED-PAYMENT-02 — Isolamento absoluto de itens não fiscais
 * do conjunto enviado à SEFAZ (NFC-e / NF-e).
 *
 * Autoridade da parcela: Motor Fiscal (quantidade_fiscal + valor_fiscal).
 * Catálogo produto_item_fiscal === 0 é veto absoluto (fail-closed).
 */

const EPS_CENTAVO = 0.009;

function round2(valor) {
  return Math.round((Number(valor || 0) + Number.EPSILON) * 100) / 100;
}

function criarErroIsolamento(codigo, message, extras = {}) {
  const err = new Error(message);
  err.code = codigo;
  err.codigo = codigo;
  Object.assign(err, extras);
  return err;
}

/** Parcela fiscal do Motor: ambas as dimensões positivas. */
function itemPossuiParcelaFiscalMotor(item = {}) {
  return Number(item.quantidade_fiscal || 0) > 0
    && Number(item.valor_fiscal || 0) > 0;
}

/**
 * Catálogo marca produto como não fiscal (veto).
 * Usa apenas aliases do JOIN produtos — nunca vi.item_fiscal da linha.
 */
function catalogoProdutoNaoFiscal(item = {}) {
  if (item.produto_item_fiscal != null) {
    return Number(item.produto_item_fiscal) === 0;
  }
  if (item.catalogo_item_fiscal != null) {
    return Number(item.catalogo_item_fiscal) === 0;
  }
  return false;
}

/** Item exclusivamente não fiscal (sem parcela Motor). */
function itemExclusivamenteNaoFiscal(item = {}) {
  if (catalogoProdutoNaoFiscal(item)) return true;
  if (itemPossuiParcelaFiscalMotor(item)) return false;
  const qNf = Number(item.quantidade_nao_fiscal || 0);
  const vNf = Number(item.valor_nao_fiscal || 0);
  const qCom = Number(item.quantidade || 0);
  const vCom = Number(item.subtotal != null ? item.subtotal : 0);
  return qNf > 0 || vNf > 0 || qCom > 0 || vCom > 0;
}

function itemEntraNaDocumentoFiscal(item = {}) {
  if (catalogoProdutoNaoFiscal(item)) return false;
  return itemPossuiParcelaFiscalMotor(item);
}

function somarValorFiscalItens(itens = []) {
  return round2(
    (itens || []).reduce((soma, item) => soma + Number(item.valor_fiscal || 0), 0)
  );
}

/**
 * Aplica parcelas do Motor (pré-cálculo / distribuição) sobre os itens comerciais.
 * Emparelha por produto_id na ordem (suporta linhas repetidas do mesmo produto).
 */
function aplicarDistribuicaoNosItensComerciais(itensComerciais = [], distribuicaoItens = []) {
  const fila = new Map();
  for (const d of distribuicaoItens || []) {
    const id = Number(d.produto_id);
    if (!Number.isFinite(id)) continue;
    if (!fila.has(id)) fila.set(id, []);
    fila.get(id).push(d);
  }

  return (itensComerciais || []).map((item) => {
    const id = Number(item.produto_id != null ? item.produto_id : item.id);
    const lista = fila.get(id) || [];
    const d = lista.shift();
    if (!d) {
      return { ...item };
    }
    const qf = Number(d.quantidade_fiscal || 0);
    const qnf = Number(d.quantidade_nao_fiscal || 0);
    const vf = round2(d.valor_fiscal || 0);
    const vnf = round2(d.valor_nao_fiscal || 0);
    return {
      ...item,
      quantidade_fiscal: qf,
      quantidade_nao_fiscal: qnf,
      valor_fiscal: vf,
      valor_nao_fiscal: vnf,
      item_fiscal: qf > 0 && vf > 0 ? 1 : 0
    };
  });
}

/**
 * Persistência TEF aguardando: nunca promove quantidade/subtotal comercial a fiscal.
 * Ausência de campos do Motor → motorAusente (caller deve rejeitar ou tratar).
 */
function resolverParcelasMotorItemPersistencia(item = {}) {
  const qtd = Number(item.quantidade || 0);
  const preco = Number(item.preco_unitario || 0);
  const subtotal = Number(
    item.subtotal != null ? item.subtotal : round2(qtd * preco)
  );
  const temCamposMotor =
    item.quantidade_fiscal != null
    || item.valor_fiscal != null
    || item.quantidade_nao_fiscal != null
    || item.valor_nao_fiscal != null;

  if (!temCamposMotor) {
    return {
      quantidade_fiscal: 0,
      quantidade_nao_fiscal: qtd,
      valor_fiscal: 0,
      valor_nao_fiscal: subtotal,
      motorAusente: true
    };
  }

  return {
    quantidade_fiscal: Number(item.quantidade_fiscal || 0),
    quantidade_nao_fiscal: Number(item.quantidade_nao_fiscal || 0),
    valor_fiscal: round2(item.valor_fiscal || 0),
    valor_nao_fiscal: round2(item.valor_nao_fiscal || 0),
    motorAusente: false
  };
}

function segregarItensParaDocumentoFiscal(itens = []) {
  const itensFiscais = [];
  const itensNaoFiscal = [];

  for (const item of itens || []) {
    if (itemEntraNaDocumentoFiscal(item)) {
      itensFiscais.push(item);
    } else {
      itensNaoFiscal.push(item);
    }
  }

  return {
    itensFiscais,
    itensNaoFiscal,
    totalFiscal: somarValorFiscalItens(itensFiscais),
    totalNaoFiscal: round2(
      itensNaoFiscal.reduce(
        (s, i) => s + Number(
          i.valor_nao_fiscal != null ? i.valor_nao_fiscal : (i.subtotal || 0)
        ),
        0
      )
    )
  };
}

/**
 * Fail-closed antes de assinar / transmitir.
 * Bloqueia qualquer item não fiscal no conjunto fiscal e divergência com o cabeçalho.
 */
function assertConjuntoFiscalIsolado({
  itensFiscais = [],
  itensOriginais = null,
  venda = {}
} = {}) {
  const lista = Array.isArray(itensFiscais) ? itensFiscais : [];

  for (const item of lista) {
    if (catalogoProdutoNaoFiscal(item)) {
      throw criarErroIsolamento(
        'ITEM_NAO_FISCAL_NO_CONJUNTO_FISCAL',
        `Produto ${item.produto_id || item.id || '?'} classificado como não fiscal no catálogo não pode ir ao XML fiscal.`,
        { produto_id: item.produto_id || item.id || null }
      );
    }
    if (!itemPossuiParcelaFiscalMotor(item)) {
      throw criarErroIsolamento(
        'ITEM_NAO_FISCAL_NO_CONJUNTO_FISCAL',
        `Item sem parcela fiscal do Motor no conjunto fiscal (produto ${item.produto_id || item.id || '?'}).`,
        { produto_id: item.produto_id || item.id || null }
      );
    }
  }

  if (Array.isArray(itensOriginais)) {
    for (const orig of itensOriginais) {
      if (itemEntraNaDocumentoFiscal(orig)) continue;
      // Original sem parcela fiscal / catálogo NF: não pode estar no conjunto fiscal.
      const presente = lista.some((f) => f === orig
        || (
          Number(f.produto_id || f.id) === Number(orig.produto_id || orig.id)
          && Number(f.valor_fiscal || 0) === Number(orig.valor_fiscal || 0)
          && Number(f.quantidade_fiscal || 0) === Number(orig.quantidade_fiscal || 0)
          && !itemPossuiParcelaFiscalMotor(orig)
        ));
      if (presente) {
        throw criarErroIsolamento(
          'ITEM_NAO_FISCAL_NO_CONJUNTO_FISCAL',
          `Item não fiscal (produto ${orig.produto_id || orig.id || '?'}) vazou para o conjunto fiscal.`,
          { produto_id: orig.produto_id || orig.id || null }
        );
      }
    }
  }

  if (venda && venda.valor_fiscal != null && venda.valor_fiscal !== '') {
    const cabecalho = round2(venda.valor_fiscal);
    if (cabecalho > EPS_CENTAVO) {
      const soma = somarValorFiscalItens(lista);
      const desconto = round2(
        Number(venda.desconto != null ? venda.desconto : (venda.desconto_total || 0))
      );
      // MODELO_LIQUIDO: Σ vProd ≈ valor_fiscal
      // MODELO_BRUTO: Σ vProd − desconto ≈ valor_fiscal
      const liquidoOk = Math.abs(soma - cabecalho) <= EPS_CENTAVO;
      const brutoOk = desconto > EPS_CENTAVO
        && Math.abs(round2(soma - desconto) - cabecalho) <= EPS_CENTAVO;
      if (!liquidoOk && !brutoOk) {
        throw criarErroIsolamento(
          'FISCAL_ITENS_DIVERGEM_CABECALHO',
          `Soma fiscal dos itens (R$ ${soma.toFixed(2)}) diverge do valor_fiscal da venda (R$ ${cabecalho.toFixed(2)}). Emissão bloqueada.`,
          { somaItens: soma, valorFiscalCabecalho: cabecalho, desconto }
        );
      }
    }
  }

  return true;
}

/**
 * Valida persistência pré-TEF: campos do Motor obrigatórios e soma = cabeçalho.
 */
function assertPersistenciaItensAlinhadaAoCabecalho(itens = [], valorFiscalCabecalho) {
  const lista = Array.isArray(itens) ? itens : [];
  for (const item of lista) {
    const parcelas = resolverParcelasMotorItemPersistencia(item);
    if (parcelas.motorAusente) {
      throw criarErroIsolamento(
        'ITENS_SEM_PARCELA_MOTOR',
        'Itens sem parcela do Motor Fiscal/Não Fiscal. Recalcule a distribuição antes de persistir.',
        { produto_id: item.produto_id || item.id || null }
      );
    }
  }

  const soma = round2(
    lista.reduce((s, item) => {
      const p = resolverParcelasMotorItemPersistencia(item);
      return s + p.valor_fiscal;
    }, 0)
  );
  const cabecalho = round2(valorFiscalCabecalho);
  if (Math.abs(soma - cabecalho) > EPS_CENTAVO) {
    throw criarErroIsolamento(
      'FISCAL_ITENS_DIVERGEM_CABECALHO',
      `Soma fiscal dos itens (R$ ${soma.toFixed(2)}) diverge do valor_fiscal informado (R$ ${cabecalho.toFixed(2)}).`,
      { somaItens: soma, valorFiscalCabecalho: cabecalho }
    );
  }
  return true;
}

module.exports = {
  EPS_CENTAVO,
  round2,
  itemPossuiParcelaFiscalMotor,
  catalogoProdutoNaoFiscal,
  itemExclusivamenteNaoFiscal,
  itemEntraNaDocumentoFiscal,
  /** Aliases NFC-e / NF-e */
  itemEntraNaNfce: itemEntraNaDocumentoFiscal,
  itemEntraNaNfe: itemEntraNaDocumentoFiscal,
  somarValorFiscalItens,
  aplicarDistribuicaoNosItensComerciais,
  resolverParcelasMotorItemPersistencia,
  segregarItensParaDocumentoFiscal,
  assertConjuntoFiscalIsolado,
  assertPersistenciaItensAlinhadaAoCabecalho,
  criarErroIsolamento
};
