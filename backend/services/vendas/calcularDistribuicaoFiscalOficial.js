'use strict';

/**
 * COR-07 — Fonte oficial da composição fiscal/gerencial (mesmo Motor do fluxo unitário).
 * Usado pelo pré-cálculo PDV e pela persistência sequencial aguardando TEF.
 * Não altera MIDP; apenas executa distribuirItensVendaComValorFiscalEfetivo.
 */

const { parseVendaFiscalFlag, distribuirItensVendaComValorFiscalEfetivo } = require('../distribuidorEstoqueVenda');
const {
  prepararEntradasMotorComTransferenciaPdv
} = require('../estoque/transferenciaNaoFiscalParaFiscalPdv');
const cfgTransferenciaPdv = require('../estoque/pdvTransferenciaNaoFiscalFiscalConfig');
const cfgVendaSemEstoque = require('../estoque/empresaPermiteVendaSemEstoqueConfig');
const {
  deveBloquearExcedentePorCategoria
} = require('../estoque/vendaSemEstoqueElegibilidade');
const mpfc = require('../mpfc');
const { aplicarDistribuicaoNosItensComerciais } = require('../fiscal/segregarItensFiscaisDocumento');

function round2(v) {
  return Math.round((Number(v || 0) + Number.EPSILON) * 100) / 100;
}

function resolverVendaFiscalFlag(body = {}) {
  if (body.venda_fiscal !== undefined && body.venda_fiscal !== null && body.venda_fiscal !== '') {
    return parseVendaFiscalFlag(body.venda_fiscal);
  }
  return parseVendaFiscalFlag(body.emitir_fiscal);
}

/**
 * @param {import('sqlite3').Database} db
 * @param {object} input
 * @returns {Promise<object>}
 */
function calcularDistribuicaoFiscalOficial(db, input = {}) {
  const itens = Array.isArray(input.itens) ? input.itens : [];
  const desconto = Number(input.desconto || 0);
  const acrescimo = Number(input.acrescimo || 0);
  const pagamentos = Array.isArray(input.pagamentos) ? input.pagamentos : [];
  const vendaFiscal = resolverVendaFiscalFlag(input);

  return new Promise((resolve) => {
    if (!itens.length) {
      return resolve({ sucesso: false, error: 'Itens da venda são obrigatórios.', codigo: 'VENDA_SEM_ITENS' });
    }
    if (itens.some((item) => item.produto_id === undefined || item.produto_id === null)) {
      return resolve({
        sucesso: false,
        error: 'Um ou mais itens da venda não possuem produto vinculado.',
        codigo: 'ITEM_SEM_PRODUTO'
      });
    }

    const produtoIds = Array.from(
      new Set(itens.map((item) => item.produto_id).filter((id) => id !== undefined && id !== null))
    );

    db.all(`
      SELECT
        id,
        nome,
        saldo_fiscal,
        saldo_nao_fiscal,
        estoque_atual,
        COALESCE(reservado_fiscal, 0) AS reservado_fiscal,
        COALESCE(reservado_nao_fiscal, 0) AS reservado_nao_fiscal,
        COALESCE(controla_estoque, 1) AS controla_estoque,
        COALESCE(item_fiscal, 0) AS item_fiscal,
        (SELECT c.nome FROM categorias c WHERE c.id = produtos.categoria_id) AS categoria_nome
      FROM produtos
      WHERE id IN (${produtoIds.map(() => '?').join(',')})
    `, produtoIds, (err, produtos) => {
      if (err) {
        return resolve({ sucesso: false, error: err.message, codigo: 'DISTRIBUICAO_DB' });
      }

      const { saldosDisponiveisMotorFxNf } = require('../estoque/EstoqueDisponivelService');
      const { saldosParaDistribuicaoVenda } = require('../estoque/produtoControlaEstoque');

      const produtoMap = (produtos || []).reduce((map, produto) => {
        map[produto.id] = produto;
        return map;
      }, {});

      const entradasMotor = [];
      for (const item of itens) {
        const produto = produtoMap[item.produto_id];
        if (!produto) {
          return resolve({
            sucesso: false,
            error: `Produto ID ${item.produto_id} não encontrado`,
            codigo: 'PRODUTO_AUSENTE'
          });
        }

        const qtdEstoque = item.quantidade_estoque != null && item.quantidade_estoque !== ''
          ? Number(item.quantidade_estoque)
          : Number(item.quantidade || 0);
        const disponivelMotor = saldosDisponiveisMotorFxNf(produto);
        const saldos = saldosParaDistribuicaoVenda(
          produto,
          qtdEstoque,
          disponivelMotor.saldoFiscal,
          disponivelMotor.saldoNaoFiscal
        );
        if (deveBloquearExcedentePorCategoria(
          produto,
          qtdEstoque,
          saldos.saldoFiscal + saldos.saldoNaoFiscal,
          cfgVendaSemEstoque.estaAtivadaSync()
        )) {
          return resolve({
            sucesso: false,
            error: `Saldo insuficiente para ${produto.nome}. Disponível: ${saldos.saldoFiscal + saldos.saldoNaoFiscal}`,
            codigo: 'SALDO_INSUFICIENTE'
          });
        }

        entradasMotor.push({
          item,
          saldoFiscal: saldos.saldoFiscal,
          saldoNaoFiscal: saldos.saldoNaoFiscal,
          controlaEstoque: Number(produto.controla_estoque) !== 0,
          itemFiscal: Number(produto.item_fiscal || 0),
          produto
        });
      }

      const preparadoPdv = prepararEntradasMotorComTransferenciaPdv(entradasMotor, {
        permitido: cfgTransferenciaPdv.estaAtivadaSync()
      });
      if (preparadoPdv.sucesso === false) {
        return resolve({
          sucesso: false,
          error: preparadoPdv.erro || 'Falha ao validar transferência de estoque.',
          codigo: 'TRANSFERENCIA_PDV'
        });
      }

      // Mesma política passiva do unitário (VendaPagamentoService.carregarPoliticaFiscalComercialPassiva).
      const politica = mpfc.obterPolitica({});
      const midpAtivo = Boolean(politica && politica.preservarDinheiro);

      const resultadoMotor = distribuirItensVendaComValorFiscalEfetivo(
        preparadoPdv.entradas,
        vendaFiscal,
        {
          pagamentos,
          midpAtivo,
          desconto,
          acrescimo,
          politicaFiscalComercial: politica,
          permitirVendaSemEstoque: cfgVendaSemEstoque.estaAtivadaSync()
        }
      );

      if (!resultadoMotor.sucesso) {
        const nome = resultadoMotor.item?.produto_id
          ? (produtoMap[resultadoMotor.item.produto_id]?.nome || resultadoMotor.item.produto_id)
          : 'produto';
        return resolve({
          sucesso: false,
          error: `Saldo insuficiente para ${nome}. Disponível: ${resultadoMotor.erro?.estoqueTotal}`,
          codigo: 'MOTOR_SALDO'
        });
      }

      const itensDistribuidos = (resultadoMotor.itens || []).map((row) => ({
        produto_id: row.produto_id,
        quantidade_fiscal: row.quantidade_fiscal,
        quantidade_nao_fiscal: row.quantidade_nao_fiscal,
        valor_fiscal: row.valor_fiscal,
        valor_nao_fiscal: row.valor_nao_fiscal
      }));

      const valorFiscal = round2(
        resultadoMotor.valorFiscalLiquido != null
          ? resultadoMotor.valorFiscalLiquido
          : resultadoMotor.valorFiscalEfetivo
      );
      const valorNaoFiscal = round2(
        resultadoMotor.valorNaoFiscalLiquido != null
          ? resultadoMotor.valorNaoFiscalLiquido
          : resultadoMotor.valorNaoFiscal
      );

      const itensComParcelas = aplicarDistribuicaoNosItensComerciais(itens, itensDistribuidos);

      return resolve({
        sucesso: true,
        liquido_aplicado_backend: true,
        valor_fiscal: valorFiscal,
        valor_nao_fiscal: valorNaoFiscal,
        valor_fiscal_maximo: resultadoMotor.valorFiscalMaximo,
        valor_fiscal_efetivo: resultadoMotor.valorFiscalEfetivo,
        valor_fiscal_liquido: resultadoMotor.valorFiscalLiquido,
        valor_nao_fiscal_liquido: resultadoMotor.valorNaoFiscalLiquido,
        valor_fiscal_bruto: resultadoMotor.valorFiscalBruto,
        midp_preservacao: resultadoMotor.preservacaoAplicada,
        liquido_comercial: resultadoMotor.liquidoComercial || null,
        itens: itensDistribuidos,
        itens_com_parcelas: itensComParcelas
      });
    });
  });
}

module.exports = {
  calcularDistribuicaoFiscalOficial,
  resolverVendaFiscalFlag,
  round2
};
