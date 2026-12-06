function isModoFiscalRelatorio(modoFiscal) {
  return modoFiscal === '1' || modoFiscal === true || modoFiscal === 'true';
}

const FILTRO_VENDA_VALIDA = `(
  LOWER(COALESCE(v.status, '')) NOT IN ('cancelada', 'cancelado')
  AND COALESCE(v.cancelada, 0) = 0
)`;

function getExprValorVenda(modoFiscal, alias = 'v') {
  if (isModoFiscalRelatorio(modoFiscal)) {
    return getExprValorVendaFiscal(alias);
  }
  return `COALESCE(NULLIF(${getExprValorVendaFiscal(alias)} + ${getExprValorVendaNaoFiscal(alias)}, 0), ${alias}.total, 0)`;
}

function getExprValorVendaFiscal(alias = 'v') {
  const possuiRecebimentos = `EXISTS (
    SELECT 1
    FROM venda_recebimentos vr
    WHERE vr.venda_id = ${alias}.id
  )`;
  const possuiRecebimentoFiscal = `EXISTS (
    SELECT 1
    FROM venda_recebimentos vr
    WHERE vr.venda_id = ${alias}.id
      AND LOWER(TRIM(COALESCE(vr.tipo_recebimento, ''))) IN ('fiscal', 'a', 'recebimento_a')
      AND LOWER(TRIM(COALESCE(vr.status, 'aprovado'))) NOT IN ('cancelado', 'cancelada', 'estornado', 'estornada')
  )`;
  const valorRecebidoFiscal = `(
    SELECT COALESCE(SUM(vr.valor), 0)
    FROM venda_recebimentos vr
    WHERE vr.venda_id = ${alias}.id
      AND LOWER(TRIM(COALESCE(vr.tipo_recebimento, ''))) IN ('fiscal', 'a', 'recebimento_a')
      AND LOWER(TRIM(COALESCE(vr.status, 'aprovado'))) NOT IN ('cancelado', 'cancelada', 'estornado', 'estornada')
  )`;
  return `CASE
    WHEN ${possuiRecebimentos} THEN
      CASE WHEN ${possuiRecebimentoFiscal} THEN ${valorRecebidoFiscal} ELSE 0 END
    ELSE COALESCE(${alias}.valor_fiscal, 0)
  END`;
}

function getExprValorVendaNaoFiscal(alias = 'v') {
  const possuiRecebimentoNaoFiscal = `EXISTS (
    SELECT 1
    FROM venda_recebimentos vr
    WHERE vr.venda_id = ${alias}.id
      AND LOWER(TRIM(COALESCE(vr.tipo_recebimento, ''))) IN ('nao_fiscal', 'b', 'recebimento_b')
      AND LOWER(TRIM(COALESCE(vr.status, 'aprovado'))) NOT IN ('cancelado', 'cancelada', 'estornado', 'estornada')
  )`;
  const possuiRecebimentos = `EXISTS (
    SELECT 1
    FROM venda_recebimentos vr
    WHERE vr.venda_id = ${alias}.id
  )`;
  const valorRecebidoNaoFiscal = `(
    SELECT COALESCE(SUM(vr.valor), 0)
    FROM venda_recebimentos vr
    WHERE vr.venda_id = ${alias}.id
      AND LOWER(TRIM(COALESCE(vr.tipo_recebimento, ''))) IN ('nao_fiscal', 'não_fiscal', 'b', 'recebimento_b')
      AND LOWER(TRIM(COALESCE(vr.status, 'aprovado'))) NOT IN ('cancelado', 'cancelada', 'estornado', 'estornada')
  )`;
  return `CASE
    WHEN ${possuiRecebimentos} THEN
      CASE WHEN ${possuiRecebimentoNaoFiscal} THEN ${valorRecebidoNaoFiscal} ELSE 0 END
    ELSE COALESCE(${alias}.valor_nao_fiscal, 0)
  END`;
}

function getExprValorItem(modoFiscal, alias = 'vi') {
  if (isModoFiscalRelatorio(modoFiscal)) {
    return `COALESCE(${alias}.valor_fiscal, 0)`;
  }
  return `COALESCE(NULLIF(COALESCE(${alias}.valor_fiscal, 0) + COALESCE(${alias}.valor_nao_fiscal, 0), 0), ${alias}.subtotal, 0)`;
}

function getExprValorItemFiscal(alias = 'vi') {
  return `COALESCE(${alias}.valor_fiscal, 0)`;
}

function getExprValorItemNaoFiscal(alias = 'vi') {
  return `COALESCE(${alias}.valor_nao_fiscal, 0)`;
}

function getExprQuantidadeItem(modoFiscal, alias = 'vi') {
  if (isModoFiscalRelatorio(modoFiscal)) {
    return `COALESCE(${alias}.quantidade_fiscal, 0)`;
  }
  return `COALESCE(NULLIF(COALESCE(${alias}.quantidade_fiscal, 0) + COALESCE(${alias}.quantidade_nao_fiscal, 0), 0), ${alias}.quantidade, 0)`;
}

function getExprQuantidadeItemFiscal(alias = 'vi') {
  return `COALESCE(${alias}.quantidade_fiscal, 0)`;
}

function getExprQuantidadeItemNaoFiscal(alias = 'vi') {
  return `COALESCE(${alias}.quantidade_nao_fiscal, 0)`;
}

function getFiltroItensFiscal(modoFiscal, alias = 'vi') {
  if (isModoFiscalRelatorio(modoFiscal)) {
    return `AND COALESCE(${alias}.quantidade_fiscal, 0) > 0
      AND ${getExprValorVendaFiscal('v')} > 0`;
  }
  return '';
}

function getExprLucroItem(modoFiscal, aliasVi = 'vi', aliasP = 'p') {
  const valor = getExprValorItem(modoFiscal, aliasVi);
  const qtd = getExprQuantidadeItem(modoFiscal, aliasVi);
  return `(${valor} - (${qtd} * COALESCE(${aliasP}.preco_compra, 0)))`;
}

function sqlRankingProdutos(modoFiscal) {
  const exprQtd = getExprQuantidadeItem(modoFiscal, 'vi');
  const exprQtdFiscal = getExprQuantidadeItemFiscal('vi');
  const exprQtdNaoFiscal = getExprQuantidadeItemNaoFiscal('vi');
  const filtroFiscal = isModoFiscalRelatorio(modoFiscal)
    ? `AND ${getExprValorVendaFiscal('v')} > 0`
    : '';
  const qtdValida = `CASE WHEN v.id IS NOT NULL THEN ${exprQtd} ELSE 0 END`;
  const qtdFiscalValida = `CASE WHEN v.id IS NOT NULL THEN ${exprQtdFiscal} ELSE 0 END`;
  const qtdNaoFiscalValida = `CASE WHEN v.id IS NOT NULL THEN ${exprQtdNaoFiscal} ELSE 0 END`;

  if (isModoFiscalRelatorio(modoFiscal)) {
    return `
      SELECT
        p.id,
        p.nome,
        COALESCE(SUM(${qtdValida}), 0) AS quantidade_vendida,
        COALESCE(SUM(${qtdFiscalValida}), 0) AS quantidade_fiscal
      FROM produtos p
      LEFT JOIN vendas_itens vi ON vi.produto_id = p.id
      LEFT JOIN vendas v ON v.id = vi.venda_id
        AND date(v.data_venda) BETWEEN date(?) AND date(?)
        AND ${FILTRO_VENDA_VALIDA}
        ${filtroFiscal}
      GROUP BY p.id, p.nome
    `;
  }

  return `
    SELECT
      p.id,
      p.nome,
      COALESCE(SUM(${qtdValida}), 0) AS quantidade_vendida,
      COALESCE(SUM(${qtdFiscalValida}), 0) AS quantidade_fiscal,
      COALESCE(SUM(${qtdNaoFiscalValida}), 0) AS quantidade_nao_fiscal
    FROM produtos p
    LEFT JOIN vendas_itens vi ON vi.produto_id = p.id
    LEFT JOIN vendas v ON v.id = vi.venda_id
      AND date(v.data_venda) BETWEEN date(?) AND date(?)
      AND ${FILTRO_VENDA_VALIDA}
    GROUP BY p.id, p.nome
  `;
}

module.exports = {
  FILTRO_VENDA_VALIDA,
  isModoFiscalRelatorio,
  getExprValorVenda,
  getExprValorVendaFiscal,
  getExprValorVendaNaoFiscal,
  getExprValorItem,
  getExprValorItemFiscal,
  getExprValorItemNaoFiscal,
  getExprQuantidadeItem,
  getExprQuantidadeItemFiscal,
  getExprQuantidadeItemNaoFiscal,
  getFiltroItensFiscal,
  getExprLucroItem,
  sqlRankingProdutos
};
