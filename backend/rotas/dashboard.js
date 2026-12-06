const express = require('express');
const router = express.Router();
const db = require('../database');
const { listarHistoricoBackups } = require('../services/backupManual');
const { verificarPermissaoEspecifica } = require('../middleware/auth');
const F12PolicyService = require('../services/F12PolicyService');
const PerformanceMonitor = require('../observabilidade/performance/PerformanceMonitor');
const {
  isModoFiscalRelatorio,
  getExprValorVenda,
  getExprValorVendaFiscal,
  getExprValorVendaNaoFiscal,
  getExprQuantidadeItem,
  getExprQuantidadeItemNaoFiscal,
  getFiltroItensFiscal,
  getExprLucroItem
} = require('../services/reportFiscalHelpers');
const {
  sqlExcluirContaVendaCancelada,
  sqlExcluirFinanceiroVendaCancelada
} = require('../services/vendas/VendaFinanceiroService');
const {
  calcularResumoMargemBrutaAsync,
  resolverPeriodoOperacional
} = require('../services/dashboard/MargemBrutaRealService');

const FILTRO_VENDA_VALIDO_DASHBOARD = `
  (v.status IS NULL OR LOWER(TRIM(v.status)) != 'cancelada')
  AND COALESCE(v.cancelada, 0) = 0
`;
const FILTRO_RECEBIMENTO_ATIVO_DASHBOARD = `
  LOWER(COALESCE(vr.status, 'aprovado'))
    NOT IN ('cancelado', 'cancelada', 'estornado', 'estornada')
`;
const FILTRO_RECEBIMENTO_FISCAL_DASHBOARD = `
  LOWER(TRIM(COALESCE(vr.tipo_recebimento, '')))
    IN ('fiscal', 'a', 'recebimento_a', 'recebimento a')
`;

class F12EstadoIndisponivelError extends Error {
  constructor() {
    super('Não foi possível confirmar o estado global do F12.');
    this.status = 503;
  }
}

function obterEstadoGlobalF12() {
  return new Promise((resolve, reject) => {
    F12PolicyService.obterEstadoGlobal((err, ativo) => {
      if (err || typeof ativo !== 'boolean') {
        return reject(new F12EstadoIndisponivelError());
      }
      resolve(ativo);
    });
  });
}

function confirmarEstadoGlobalF12(estadoInicial) {
  return obterEstadoGlobalF12().then((estadoAtual) => {
    if (estadoAtual !== estadoInicial) {
      const err = new Error('O estado global do F12 mudou durante a consulta.');
      err.status = 409;
      throw err;
    }
  });
}

function sqlRankingProdutosDashboard(modoFiscal) {
  const quantidade = getExprQuantidadeItem(modoFiscal, 'vi');
  const quantidadeFiscal = getExprQuantidadeItem('1', 'vi');
  const quantidadeNaoFiscal = getExprQuantidadeItemNaoFiscal('vi');
  return `
    SELECT
      p.id,
      p.nome,
      COALESCE(SUM(${quantidade}), 0) AS quantidade_vendida,
      COALESCE(SUM(${quantidadeFiscal}), 0) AS quantidade_fiscal,
      COALESCE(SUM(${quantidadeNaoFiscal}), 0) AS quantidade_nao_fiscal
    FROM vendas_itens vi
    INNER JOIN vendas v ON v.id = vi.venda_id
    INNER JOIN produtos p ON p.id = vi.produto_id
    WHERE date(v.data_venda) BETWEEN date(?) AND date(?)
      AND ${FILTRO_VENDA_VALIDO_DASHBOARD}
      ${modoFiscal ? `AND COALESCE(vi.quantidade_fiscal, 0) > 0
      AND COALESCE(v.valor_fiscal, 0) > 0
      AND EXISTS (
        SELECT 1 FROM venda_recebimentos vr
        WHERE vr.venda_id = v.id
          AND ${FILTRO_RECEBIMENTO_FISCAL_DASHBOARD}
          AND ${FILTRO_RECEBIMENTO_ATIVO_DASHBOARD}
          AND COALESCE(vr.valor, 0) > 0
      )` : ''}
    GROUP BY p.id, p.nome
  `;
}

function parseNumber(valor) {
  const n = Number(valor);
  return Number.isFinite(n) ? n : 0;
}

function agoraLocalBrasil() {
  const agora = new Date();
  const dataBrasil = new Date(
    agora.toLocaleString('en-US', { timeZone: 'America/Fortaleza' })
  );
  const ano = dataBrasil.getFullYear();
  const mes = String(dataBrasil.getMonth() + 1).padStart(2, '0');
  const dia = String(dataBrasil.getDate()).padStart(2, '0');
  const hora = String(dataBrasil.getHours()).padStart(2, '0');
  const min = String(dataBrasil.getMinutes()).padStart(2, '0');
  const seg = String(dataBrasil.getSeconds()).padStart(2, '0');
  return `${ano}-${mes}-${dia} ${hora}:${min}:${seg}`;
}

function dataHojeBrasil() {
  return agoraLocalBrasil().slice(0, 10);
}

function dbGet(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row || {})));
  });
}

function dbAll(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])));
  });
}

function exprEstoqueDashboard(modoFiscal) {
  return isModoFiscalRelatorio(modoFiscal)
    ? 'COALESCE(saldo_fiscal, 0)'
    : 'COALESCE(estoque_atual, 0)';
}

function filtroProdutoFiscalDashboard(modoFiscal) {
  return isModoFiscalRelatorio(modoFiscal)
    ? ' AND COALESCE(item_fiscal, 1) = 1'
    : '';
}

router.get('/margem-bruta/resumo', verificarPermissaoEspecifica('relatorios'), async (req, res) => {
  try {
    const modoFiscalAtivo = await obterEstadoGlobalF12();
    const periodo = resolverPeriodoOperacional(req.query || {});
    const resumo = await calcularResumoMargemBrutaAsync(db, {
      inicio: periodo.inicio,
      fim: periodo.fim,
      modo_fiscal: modoFiscalAtivo,
      empresa_id: req.user && Object.prototype.hasOwnProperty.call(req.user, 'empresa_id')
        ? req.user.empresa_id
        : undefined
    });
    await confirmarEstadoGlobalF12(modoFiscalAtivo);
    res.json(resumo);
  } catch (err) {
    if (err.status === 503 || err.status === 409) {
      return res.status(err.status).json({ error: err.message });
    }
    const semColunaEmpresa = /no such column:\s*v?\.?empresa_id/i.test(String(err.message || ''));
    if (semColunaEmpresa) {
      try {
        const modoFiscalAtivo = await obterEstadoGlobalF12();
        const periodo = resolverPeriodoOperacional(req.query || {});
        const resumo = await calcularResumoMargemBrutaAsync(db, {
          inicio: periodo.inicio,
          fim: periodo.fim,
          modo_fiscal: modoFiscalAtivo
        });
        await confirmarEstadoGlobalF12(modoFiscalAtivo);
        return res.json(resumo);
      } catch (retryErr) {
        if (retryErr.status === 503 || retryErr.status === 409) {
          return res.status(retryErr.status).json({ error: retryErr.message });
        }
        return res.status(500).json({ error: retryErr.message });
      }
    }
    res.status(500).json({ error: err.message });
  }
});

router.get('/resumo', verificarPermissaoEspecifica('relatorios'), async (req, res) => {
  try {
    const modoFiscalAtivo = await obterEstadoGlobalF12();
    const hoje = new Date();
    const seteDiasAtras = new Date();
    seteDiasAtras.setDate(hoje.getDate() - 7);

    const dataInicio = req.query.inicio || seteDiasAtras.toISOString().slice(0, 10);
    const dataFim = req.query.fim || hoje.toISOString().slice(0, 10);
    const dataHoje = dataHojeBrasil();
    const modoFiscal = modoFiscalAtivo;

    const exprValor = getExprValorVenda(modoFiscal);
    const exprValorFiscal = getExprValorVendaFiscal();
    const exprValorNaoFiscal = getExprValorVendaNaoFiscal();
    const exprQuantidade = getExprQuantidadeItem(modoFiscal);
    const filtroItensFiscal = getFiltroItensFiscal(modoFiscal);
    const exprLucro = getExprLucroItem(modoFiscal);
    const exprEstoque = exprEstoqueDashboard(modoFiscal);
    const filtroProdutoFiscal = filtroProdutoFiscalDashboard(modoFiscal);
    const sqlRanking = sqlRankingProdutosDashboard(modoFiscal);
    const filtroVendaValida = FILTRO_VENDA_VALIDO_DASHBOARD;
    const filtroVendaFiscalVerificada = modoFiscalAtivo
      ? `AND COALESCE(v.valor_fiscal, 0) > 0
         AND EXISTS (
           SELECT 1 FROM venda_recebimentos vr
           WHERE vr.venda_id = v.id
             AND ${FILTRO_RECEBIMENTO_FISCAL_DASHBOARD}
             AND ${FILTRO_RECEBIMENTO_ATIVO_DASHBOARD}
             AND COALESCE(vr.valor, 0) > 0
         )`
      : '';

    const [
      resumoPeriodo,
      resumoPeriodoSplit,
      resumoHoje,
      resumoHojeSplit,
      lucroPeriodo,
      lucroHoje,
      produtosVendidos,
      maisVendidos,
      estoqueBaixo,
      contasReceberCr,
      contasReceberFin,
      contasPagar,
      vendasPorForma,
      recebimentosVenda,
      produtosVencidos,
      produtosProximoVencimento
    ] = await Promise.all([
      dbGet(`
        SELECT
          COALESCE(SUM(${exprValor}), 0) AS faturamento,
          COUNT(id) AS total_vendas,
          COALESCE(AVG(${exprValor}), 0) AS ticket_medio
        FROM vendas v
        WHERE date(v.data_venda) BETWEEN date(?) AND date(?)
          AND ${filtroVendaValida}
          ${filtroVendaFiscalVerificada}
      `, [dataInicio, dataFim]),

      dbGet(`
        SELECT
          COALESCE(SUM(${exprValorFiscal}), 0) AS faturamento_fiscal,
          COALESCE(SUM(${exprValorNaoFiscal}), 0) AS faturamento_nao_fiscal
        FROM vendas v
        WHERE date(v.data_venda) BETWEEN date(?) AND date(?)
          AND ${filtroVendaValida}
          ${filtroVendaFiscalVerificada}
      `, [dataInicio, dataFim]),

      dbGet(`
        SELECT
          COALESCE(SUM(${exprValor}), 0) AS faturamento_hoje,
          COUNT(id) AS vendas_hoje,
          COALESCE(AVG(${exprValor}), 0) AS ticket_medio_hoje
        FROM vendas v
        WHERE date(v.data_venda) = date(?)
          AND ${filtroVendaValida}
          ${filtroVendaFiscalVerificada}
      `, [dataHoje]),

      dbGet(`
        SELECT
          COALESCE(SUM(${exprValorFiscal}), 0) AS faturamento_fiscal,
          COALESCE(SUM(${exprValorNaoFiscal}), 0) AS faturamento_nao_fiscal
        FROM vendas v
        WHERE date(v.data_venda) = date(?)
          AND ${filtroVendaValida}
          ${filtroVendaFiscalVerificada}
      `, [dataHoje]),

      dbGet(`
        SELECT COALESCE(SUM(${exprLucro}), 0) AS lucro_estimado
        FROM vendas_itens vi
        INNER JOIN vendas v ON v.id = vi.venda_id
        INNER JOIN produtos p ON p.id = vi.produto_id
        WHERE date(v.data_venda) BETWEEN date(?) AND date(?)
          AND ${filtroVendaValida}
          ${filtroVendaFiscalVerificada}
          ${filtroItensFiscal}
      `, [dataInicio, dataFim]),

      dbGet(`
        SELECT COALESCE(SUM(${exprLucro}), 0) AS lucro_estimado
        FROM vendas_itens vi
        INNER JOIN vendas v ON v.id = vi.venda_id
        INNER JOIN produtos p ON p.id = vi.produto_id
        WHERE date(v.data_venda) = date(?)
          AND ${filtroVendaValida}
          ${filtroVendaFiscalVerificada}
          ${filtroItensFiscal}
      `, [dataHoje]),

      dbGet(`
        SELECT COALESCE(SUM(${exprQuantidade}), 0) AS produtos_vendidos
        FROM vendas_itens vi
        INNER JOIN vendas v ON v.id = vi.venda_id
        WHERE date(v.data_venda) BETWEEN date(?) AND date(?)
          AND ${filtroVendaValida}
          ${filtroVendaFiscalVerificada}
          ${filtroItensFiscal}
      `, [dataInicio, dataFim]),

      dbAll(`
        ${sqlRanking}
        HAVING quantidade_vendida > 0
        ORDER BY quantidade_vendida DESC
        LIMIT 3
      `, [dataInicio, dataFim]),

      dbAll(`
        SELECT
          id,
          nome,
          ${exprEstoque} AS estoque_atual,
          COALESCE(saldo_fiscal, 0) AS saldo_fiscal,
          ${modoFiscalAtivo ? '0' : 'COALESCE(saldo_nao_fiscal, 0)'} AS saldo_nao_fiscal,
          estoque_minimo,
          unidade
        FROM produtos
        WHERE ${exprEstoque} <= estoque_minimo
          ${filtroProdutoFiscal}
        ORDER BY ${exprEstoque} ASC, nome ASC
        LIMIT 10
      `),

      modoFiscalAtivo ? Promise.resolve({}) : dbGet(`
        SELECT
          COALESCE(SUM(valor_restante), 0) AS total,
          COUNT(*) AS quantidade
        FROM contas_receber cr
        WHERE cr.status IN ('aberto', 'parcial')
          AND ${sqlExcluirContaVendaCancelada('cr')}
      `),

      modoFiscalAtivo ? Promise.resolve({}) : dbGet(`
        SELECT
          COALESCE(SUM(valor), 0) AS total,
          COUNT(*) AS quantidade
        FROM financeiro f
        WHERE f.tipo = 'receita'
          AND f.status NOT IN ('recebido', 'pago', 'cancelado')
          AND ${sqlExcluirFinanceiroVendaCancelada('f')}
      `),

      modoFiscalAtivo ? Promise.resolve({}) : dbGet(`
        SELECT
          COALESCE(SUM(valor), 0) AS total,
          COUNT(*) AS quantidade
        FROM financeiro f
        WHERE f.tipo = 'despesa'
          AND f.status NOT IN ('pago', 'recebido', 'cancelado')
          AND ${sqlExcluirFinanceiroVendaCancelada('f')}
      `),

      dbAll(`
        SELECT
          COALESCE(NULLIF(TRIM(LOWER(forma_pagamento)), ''), 'nao_informado') AS forma_pagamento,
          COUNT(*) AS quantidade,
          COALESCE(SUM(${exprValor}), 0) AS total
        FROM vendas v
        WHERE date(v.data_venda) BETWEEN date(?) AND date(?)
          AND ${filtroVendaValida}
          ${filtroVendaFiscalVerificada}
        GROUP BY COALESCE(NULLIF(TRIM(LOWER(forma_pagamento)), ''), 'nao_informado')
        ORDER BY total DESC
      `, [dataInicio, dataFim]),

      dbAll(`
        SELECT
          CASE WHEN ${FILTRO_RECEBIMENTO_FISCAL_DASHBOARD}
            THEN 'fiscal' ELSE 'nao_fiscal' END AS tipo_recebimento,
          COALESCE(SUM(vr.valor), 0) AS total,
          COUNT(*) AS quantidade
        FROM venda_recebimentos vr
        INNER JOIN vendas v ON v.id = vr.venda_id
        WHERE date(v.data_venda) BETWEEN date(?) AND date(?)
          AND ${filtroVendaValida}
          ${modoFiscalAtivo ? 'AND COALESCE(v.valor_fiscal, 0) > 0' : ''}
          AND ${FILTRO_RECEBIMENTO_ATIVO_DASHBOARD}
          ${modoFiscalAtivo ? `AND ${FILTRO_RECEBIMENTO_FISCAL_DASHBOARD}` : ''}
        GROUP BY CASE WHEN ${FILTRO_RECEBIMENTO_FISCAL_DASHBOARD}
          THEN 'fiscal' ELSE 'nao_fiscal' END
      `, [dataInicio, dataFim]),

      dbAll(`
        SELECT id, nome, ${exprEstoque} AS estoque_atual, data_validade
        FROM produtos
        WHERE data_validade IS NOT NULL
          AND data_validade <> ''
          AND ${exprEstoque} > 0
          ${filtroProdutoFiscal}
          AND date(data_validade) < date('now', 'localtime')
        ORDER BY date(data_validade) ASC
        LIMIT 10
      `),

      dbAll(`
        SELECT id, nome, ${exprEstoque} AS estoque_atual, data_validade
        FROM produtos
        WHERE data_validade IS NOT NULL
          AND data_validade <> ''
          AND ${exprEstoque} > 0
          ${filtroProdutoFiscal}
          AND date(data_validade) >= date('now', 'localtime')
          AND date(data_validade) <= date('now', 'localtime', '+30 days')
        ORDER BY date(data_validade) ASC
        LIMIT 10
      `)
    ]);

    const auditoriaUltimos7 = await dbGet(
      `SELECT COUNT(*) AS total FROM auditoria WHERE date(criado_em) >= date(?)`,
      [seteDiasAtras.toISOString().slice(0, 10)]
    );

    let historicoBackups = [];
    try {
      historicoBackups = PerformanceMonitor.measureSync(
        'dashboard:backup-sync-io',
        () => listarHistoricoBackups(null, 1000),
        { limit: 1000, source: 'dashboard-resumo' }
      );
    } catch (e) {
      console.error('Erro ao listar backups no dashboard:', e);
      historicoBackups = [];
    }

    const delecoes24 = await dbGet(`
      SELECT COUNT(*) AS total FROM auditoria
      WHERE date(criado_em) >= date('now','-1 day')
      AND (
        acao LIKE '%excluir%' OR acao LIKE '%delete%' OR acao LIKE '%remover%' OR acao LIKE '%cancel%'
      )
    `);

    const usuariosAltamenteAtivos = await dbAll(`
      SELECT usuario_nome, COUNT(*) AS total FROM auditoria
      WHERE datetime(criado_em) >= datetime('now','localtime','-1 hour')
      GROUP BY usuario_nome
      HAVING total > ?
      ORDER BY total DESC
    `, [20]);

    let ultimoBackupHoras = null;
    if (historicoBackups.length > 0) {
      try {
        const iso = historicoBackups[0].modificado_em;
        const diffMs = new Date() - new Date(iso);
        ultimoBackupHoras = Math.floor(diffMs / (1000 * 60 * 60));
      } catch (e) {
        ultimoBackupHoras = null;
      }
    }

    const alertaBackupAtrasado = ultimoBackupHoras !== null && ultimoBackupHoras > 24;

    try {
      if (parseNumber(delecoes24.total) > 0) {
        const existente = await dbGet(
          `SELECT id FROM auditoria_alertas WHERE tipo = ? AND resolvido = 0 LIMIT 1`,
          ['delecoes_24h']
        );
        if (!existente || !existente.id) {
          db.run(
            `INSERT INTO auditoria_alertas (tipo, descricao, dados) VALUES (?, ?, ?)`,
            ['delecoes_24h', 'Deleções detectadas nas últimas 24 horas', JSON.stringify({ quantidade: delecoes24.total })]
          );
        }
      }

      if (alertaBackupAtrasado) {
        const existenteB = await dbGet(
          `SELECT id FROM auditoria_alertas WHERE tipo = ? AND resolvido = 0 LIMIT 1`,
          ['backup_atrasado']
        );
        if (!existenteB || !existenteB.id) {
          db.run(
            `INSERT INTO auditoria_alertas (tipo, descricao, dados) VALUES (?, ?, ?)`,
            ['backup_atrasado', 'Último backup com mais de 24 horas', JSON.stringify({ horas: ultimoBackupHoras })]
          );
        }
      }
    } catch (e) {
      console.error('Erro ao persistir alertas:', e);
    }

    const alertasNaoResolvidos = await dbAll(
      `SELECT id, tipo, descricao, dados, criado_em FROM auditoria_alertas WHERE resolvido = 0 ORDER BY criado_em DESC LIMIT 50`
    );

    const idsMais = maisVendidos.map((p) => p.id);
    const menosVendidos = await dbAll(`
      ${sqlRanking}
      HAVING quantidade_vendida > 0 ${idsMais.length ? `AND p.id NOT IN (${idsMais.map(() => '?').join(',')})` : ''}
      ORDER BY quantidade_vendida ASC, p.nome ASC
      LIMIT 3
    `, [dataInicio, dataFim, ...idsMais]);

    const totalReceberCr = parseNumber(contasReceberCr.total);
    const totalReceberFin = parseNumber(contasReceberFin.total);
    const qtdReceberCr = parseNumber(contasReceberCr.quantidade);
    const qtdReceberFin = parseNumber(contasReceberFin.quantidade);

    const faturamentoFiscalPeriodo = parseNumber(resumoPeriodoSplit.faturamento_fiscal);
    const faturamentoFiscalHoje = parseNumber(resumoHojeSplit.faturamento_fiscal);
    const faturamentoNaoFiscalPeriodo = modoFiscalAtivo
      ? undefined
      : parseNumber(resumoPeriodoSplit.faturamento_nao_fiscal);
    const faturamentoNaoFiscalHoje = modoFiscalAtivo
      ? undefined
      : parseNumber(resumoHojeSplit.faturamento_nao_fiscal);

    const recebimentosMap = (recebimentosVenda || []).reduce((acc, row) => {
      acc[row.tipo_recebimento || 'fiscal'] = {
        total: parseNumber(row.total),
        quantidade: parseNumber(row.quantidade)
      };
      return acc;
    }, {});

    const resposta = {
      periodo: {
        inicio: dataInicio,
        fim: dataFim
      },
      data_hoje: dataHoje,
      modo_fiscal_ativo: modoFiscalAtivo,

      faturamento: parseNumber(resumoPeriodo.faturamento),
      faturamento_fiscal: faturamentoFiscalPeriodo,
      total_vendas: parseNumber(resumoPeriodo.total_vendas),
      ticket_medio: parseNumber(resumoPeriodo.ticket_medio),
      produtos_vendidos: parseNumber(produtosVendidos.produtos_vendidos),
      lucro_estimado: parseNumber(lucroPeriodo.lucro_estimado),

      vendas_hoje: parseNumber(resumoHoje.vendas_hoje),
      faturamento_hoje: parseNumber(resumoHoje.faturamento_hoje),
      faturamento_hoje_fiscal: faturamentoFiscalHoje,
      ticket_medio_hoje: parseNumber(resumoHoje.ticket_medio_hoje),
      lucro_estimado_hoje: parseNumber(lucroHoje.lucro_estimado),

      mais_vendidos: maisVendidos,
      menos_vendidos: menosVendidos,
      produtos_mais_vendidos: maisVendidos,
      produtos_menos_vendidos: menosVendidos,

      estoque_baixo: estoqueBaixo.map((p) => ({
        id: p.id,
        nome: p.nome,
        estoque_atual: parseNumber(p.estoque_atual),
        saldo_fiscal: parseNumber(p.saldo_fiscal),
        estoque_minimo: parseNumber(p.estoque_minimo),
        unidade: p.unidade || ''
      })),

      ...(modoFiscalAtivo ? {} : { contas_receber: {
        total: totalReceberCr + totalReceberFin,
        quantidade: qtdReceberCr + qtdReceberFin,
        parcelas_clientes: {
          total: totalReceberCr,
          quantidade: qtdReceberCr
        },
        financeiro: {
          total: totalReceberFin,
          quantidade: qtdReceberFin
        }
      } }),
      ...(modoFiscalAtivo ? {} : { contas_pagar: {
        total: parseNumber(contasPagar.total),
        quantidade: parseNumber(contasPagar.quantidade)
      } }),

      recebimentos_venda: {
        fiscal: recebimentosMap.fiscal || { total: 0, quantidade: 0 },
        ...(modoFiscalAtivo ? {} : {
          nao_fiscal: recebimentosMap.nao_fiscal || { total: 0, quantidade: 0 }
        })
      },

      vendas_por_forma_pagamento: vendasPorForma.map((row) => ({
        forma_pagamento: row.forma_pagamento,
        quantidade: parseNumber(row.quantidade),
        total: parseNumber(row.total)
      })),

      produtos_vencidos: produtosVencidos,
      produtos_proximo_vencimento: produtosProximoVencimento,
      auditoria: {
        ultimos_7_dias: parseNumber(auditoriaUltimos7.total)
      },
      backups: {
        total: historicoBackups.length,
        recentes: historicoBackups.slice(0, 10)
      },
      alerts: {
        delecoes_24h: parseNumber(delecoes24.total),
        usuarios_ativos_ultima_hora: usuariosAltamenteAtivos,
        ultimo_backup_horas: ultimoBackupHoras,
        backup_atrasado: !!alertaBackupAtrasado,
        persistentes: alertasNaoResolvidos
      },

      equipamentos: await (async () => {
        try {
          const equipamentosRepository = require('../motores/equipamentos/repositories/EquipamentosRepository');
          return await equipamentosRepository.obterResumoDashboard();
        } catch (e) {
          return { quantidade: 0, online: 0, offline: 0, fila: 0 };
        }
      })(),

      sincronizacoes: await (async () => {
        try {
          const equipamentosRepository = require('../motores/equipamentos/repositories/EquipamentosRepository');
          return await equipamentosRepository.obterResumoSincronizacoes();
        } catch (e) {
          return { pendentes: 0, concluidas: 0, erros: 0, ultima_sincronizacao: null };
        }
      })()
    };

    if (!modoFiscalAtivo) {
      resposta.faturamento_nao_fiscal = faturamentoNaoFiscalPeriodo;
      resposta.faturamento_hoje_nao_fiscal = faturamentoNaoFiscalHoje;
      resposta.estoque_baixo = resposta.estoque_baixo.map((p, index) => ({
        ...p,
        saldo_nao_fiscal: parseNumber(estoqueBaixo[index].saldo_nao_fiscal)
      }));
      resposta.mais_vendidos = resposta.mais_vendidos.map((p) => ({
        ...p,
        quantidade_nao_fiscal: parseNumber(p.quantidade_nao_fiscal)
      }));
      resposta.menos_vendidos = resposta.menos_vendidos.map((p) => ({
        ...p,
        quantidade_nao_fiscal: parseNumber(p.quantidade_nao_fiscal)
      }));
      resposta.produtos_mais_vendidos = resposta.mais_vendidos;
      resposta.produtos_menos_vendidos = resposta.menos_vendidos;
    } else {
      resposta.mais_vendidos = resposta.mais_vendidos.map(({ quantidade_nao_fiscal, ...p }) => p);
      resposta.menos_vendidos = resposta.menos_vendidos.map(({ quantidade_nao_fiscal, ...p }) => p);
      resposta.produtos_mais_vendidos = resposta.mais_vendidos;
      resposta.produtos_menos_vendidos = resposta.menos_vendidos;
    }

    await confirmarEstadoGlobalF12(modoFiscalAtivo);
    res.json(resposta);
  } catch (err) {
    console.error('Erro no dashboard /resumo:', err);
    res.status(err.status || 500).json({ error: err.message });
  }
});

module.exports = router;
