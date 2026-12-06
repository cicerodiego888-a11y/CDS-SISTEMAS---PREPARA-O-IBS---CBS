const express = require('express');
const router = express.Router();
const db = require('../database');
const F12PolicyService = require('../services/F12PolicyService');
const { validarCaixaAberto, validarCaixaSeOrigemPdv, validarCaixaAbertoCancelamentoVenda, validarCaixaAbertoDevolucaoVenda } = require('../middleware/validarCaixaAberto');
const { exigirSenhaAdmin } = require('../middleware/exigirSenhaAdmin');
const {
  FILTRO_VENDA_VALIDA,
  isModoFiscalRelatorio,
  getExprValorVenda,
  getExprValorItem,
  getExprValorItemFiscal,
  getExprValorItemNaoFiscal,
  getExprQuantidadeItem,
  getExprQuantidadeItemFiscal,
  getExprQuantidadeItemNaoFiscal,
  getFiltroItensFiscal
} = require('../services/reportFiscalHelpers');
const { gerarRelatorioFiscal } = require('../services/relatorios/RelatorioVendasService');
const VendaFinanceiroService = require('../services/vendas/VendaFinanceiroService');
const VendaApplicationService = require('../services/vendas/VendaApplicationService');
const VendaPagamentoService = require('../services/vendas/VendaPagamentoService');
const { gravarPrecoCadastroImediato } = require('../services/vendas/PdvPrecoCadastroService');
const VendaDevolucaoService = require('../services/vendas/VendaDevolucaoService');
const VendaCancelamentoService = require('../services/vendas/VendaCancelamentoService');
const {
  classificarSituacoesFiscaisPorVenda
} = require('../services/fechamento-fiscal/NfceSituacaoFiscalService');

const { agoraLocalBrasil } = VendaFinanceiroService;
const { criarVenda } = VendaApplicationService;
const {
  preCalcularDistribuicao,
  consultarPagamentoNaoFiscal,
  registrarPagamentoNaoFiscal
} = VendaPagamentoService;
const {
  confirmarPagamentoTef,
  cancelarAguardandoPorRecusa,
  liberarFormaPagamentoTef
} = require('../services/vendas/VendaAguardandoTefService');
const { devolverParcial } = VendaDevolucaoService;
const { cancelarVendaPut, cancelarVendaPost } = VendaCancelamentoService;
const {
  mapearPagamentoRespostaApi,
  agruparPagamentosExibicaoPorVenda
} = require('../services/vendas/recebimentoPagamento');

function exigirEstadoGlobalF12(req, res, next) {
  F12PolicyService.obterEstadoGlobal((err, ativo) => {
    if (err || typeof ativo !== 'boolean') {
      if (err) {
        console.error('Não foi possível confirmar o F12 global para a API de vendas:', err.message);
      }
      return res.status(503).json({ error: 'Não foi possível confirmar a política fiscal global.' });
    }
    req.f12GlobalAtivo = ativo;
    return next();
  });
}

function quantidadeFiscalVerificavel(item) {
  if (Number(item.item_fiscal) === 0) return 0;

  const quantidadeFiscalInformada = item.quantidade_fiscal != null
    && String(item.quantidade_fiscal).trim() !== '';
  if (quantidadeFiscalInformada) {
    const quantidadeFiscal = Number(item.quantidade_fiscal);
    return Number.isFinite(quantidadeFiscal) ? Math.max(0, quantidadeFiscal) : 0;
  }

  if (Number(item.item_fiscal) === 1) {
    const quantidade = Number(item.quantidade);
    return Number.isFinite(quantidade) ? Math.max(0, quantidade) : 0;
  }
  return 0;
}

function carregarClassificacaoFiscalItensDevolucaoVenda(vendaId) {
  return new Promise((resolve, reject) => {
    db.all(`
      SELECT
        v.id AS venda_id,
        vi.id AS venda_item_id,
        vi.item_fiscal,
        vi.quantidade,
        vi.quantidade_fiscal
      FROM vendas v
      LEFT JOIN vendas_itens vi ON vi.venda_id = v.id
      WHERE v.id = ?
      ORDER BY vi.id
    `, [Number(vendaId)], (err, rows) => {
      if (err) return reject(err);

      const resultado = {
        vendaExiste: Boolean(rows && rows.length),
        itens: new Map()
      };
      for (const row of rows || []) {
        if (row.venda_item_id == null) continue;
        resultado.itens.set(Number(row.venda_item_id), {
          quantidadeFiscal: quantidadeFiscalVerificavel(row)
        });
      }
      resolve(resultado);
    });
  });
}

function arredondarQuantidadeDevolucaoFiscal(valor) {
  const quantidade = Number(valor);
  if (!Number.isFinite(quantidade)) return 0;
  return Math.round(Math.max(0, quantidade) * 1000) / 1000;
}

function temParcelaFiscalVerificavelDevolucao(contexto) {
  return Boolean(contexto && contexto.vendaExiste
    && Array.from(contexto.itens.values()).some((item) => item.quantidadeFiscal > 1e-9));
}

function statusSaldoFiscalDevolucao(quantidadeVendida, quantidadeDevolvida, saldo) {
  if (quantidadeDevolvida <= 0) {
    return { status: 'nao_devolvido', status_ui: { label: 'Não devolvido', cor: 'verde', emoji: '🟢' } };
  }
  if (saldo <= 1e-9) {
    return { status: 'totalmente_devolvido', status_ui: { label: 'Totalmente devolvido', cor: 'azul', emoji: '🔵' } };
  }
  return { status: 'parcialmente_devolvido', status_ui: { label: 'Parcialmente devolvido', cor: 'amarelo', emoji: '🟡' } };
}

function limparCamposGerenciaisDevolucaoF12(valor) {
  if (Array.isArray(valor)) {
    return valor.map(limparCamposGerenciaisDevolucaoF12);
  }
  if (!valor || typeof valor !== 'object') return valor;

  return Object.fromEntries(Object.entries(valor)
    .filter(([chave]) => !/(?:nao[\W_]*fiscal|gerencial)/i.test(chave))
    .map(([chave, conteudo]) => [chave, limparCamposGerenciaisDevolucaoF12(conteudo)]));
}

function sanitizarLinhaSaldoDevolucaoF12(linha, contexto, itemPreparacao = false) {
  const classificacao = contexto.itens.get(Number(linha.venda_item_id));
  if (!classificacao || classificacao.quantidadeFiscal <= 1e-9) return null;

  const quantidadeVendida = arredondarQuantidadeDevolucaoFiscal(classificacao.quantidadeFiscal);
  const quantidadeDevolvida = Math.min(
    quantidadeVendida,
    arredondarQuantidadeDevolucaoFiscal(linha.quantidade_devolvida)
  );
  const saldo = arredondarQuantidadeDevolucaoFiscal(quantidadeVendida - quantidadeDevolvida);
  const status = statusSaldoFiscalDevolucao(quantidadeVendida, quantidadeDevolvida, saldo);
  const sanitizada = {
    ...linha,
    quantidade_vendida: quantidadeVendida,
    quantidade_devolvida: quantidadeDevolvida,
    saldo,
    status: status.status,
    status_saldo: status.status,
    status_ui: status.status_ui
  };
  if (itemPreparacao || Object.prototype.hasOwnProperty.call(linha, 'quantidade')) {
    sanitizada.quantidade = saldo;
  }
  if (itemPreparacao || Object.prototype.hasOwnProperty.call(linha, 'quantidade_maxima')) {
    sanitizada.quantidade_maxima = saldo;
  }
  return limparCamposGerenciaisDevolucaoF12(sanitizada);
}

function sanitizarItemHistoricoDevolucaoF12(item, contexto) {
  const classificacao = contexto.itens.get(Number(item.venda_item_id));
  if (!classificacao || classificacao.quantidadeFiscal <= 1e-9) return null;

  const quantidadeVendida = arredondarQuantidadeDevolucaoFiscal(classificacao.quantidadeFiscal);
  const quantidade = Math.min(
    quantidadeVendida,
    arredondarQuantidadeDevolucaoFiscal(item.quantidade)
  );
  const sanitizado = {
    ...item,
    quantidade,
    quantidade_vendida: quantidadeVendida
  };
  for (const chave of ['quantidade_devolvida_acumulada', 'saldo_apos']) {
    if (Object.prototype.hasOwnProperty.call(item, chave)) {
      sanitizado[chave] = Math.min(
        quantidadeVendida,
        arredondarQuantidadeDevolucaoFiscal(item[chave])
      );
    }
  }
  return limparCamposGerenciaisDevolucaoF12(sanitizado);
}

function totalizarSaldosFiscaisDevolucao(itens) {
  const totais = itens.reduce((acc, item) => {
    acc.vendido += Number(item.quantidade_vendida || 0);
    acc.devolvido += Number(item.quantidade_devolvida || 0);
    acc.saldo += Number(item.saldo || 0);
    return acc;
  }, { vendido: 0, devolvido: 0, saldo: 0 });
  totais.vendido = arredondarQuantidadeDevolucaoFiscal(totais.vendido);
  totais.devolvido = arredondarQuantidadeDevolucaoFiscal(totais.devolvido);
  totais.saldo = arredondarQuantidadeDevolucaoFiscal(totais.saldo);
  return { comprado: totais.vendido, ...totais };
}

function sanitizarDevolucoesHistoricoF12(devolucoes, contexto) {
  return (devolucoes || []).map((nota) => {
    const itens = (nota.itens || [])
      .map((item) => sanitizarItemHistoricoDevolucaoF12(item, contexto))
      .filter(Boolean);
    const sanitizada = { ...nota, itens };
    if (Object.prototype.hasOwnProperty.call(nota, 'quantidade_total')) {
      sanitizada.quantidade_total = arredondarQuantidadeDevolucaoFiscal(
        itens.reduce((total, item) => total + Number(item.quantidade || 0), 0)
      );
    }
    return limparCamposGerenciaisDevolucaoF12(sanitizada);
  });
}

function sanitizarPreparacaoDevolucaoF12(preparacao, contexto) {
  const itensPainel = (preparacao.itensPainel || [])
    .map((item) => sanitizarLinhaSaldoDevolucaoF12(item, contexto))
    .filter(Boolean);
  const itens = (preparacao.itens || [])
    .map((item) => sanitizarLinhaSaldoDevolucaoF12(item, contexto, true))
    .filter((item) => item && Number(item.saldo) > 1e-9);
  const totais = totalizarSaldosFiscaisDevolucao(itensPainel);
  const controleSaldo = { ...(preparacao.controleSaldo || {}), totais };
  if (Array.isArray(preparacao.controleSaldo?.itens)) {
    controleSaldo.itens = (preparacao.controleSaldo.itens || [])
      .map((item) => sanitizarLinhaSaldoDevolucaoF12(item, contexto))
      .filter(Boolean);
  }
  const statusVenda = totais.devolvido <= 0
    ? 'nao_devolvido'
    : (totais.saldo <= 1e-9 ? 'totalmente_devolvido' : 'parcialmente_devolvido');
  controleSaldo.statusVenda = statusVenda;
  controleSaldo.statusVendaUi = statusSaldoFiscalDevolucao(
    totais.vendido,
    totais.devolvido,
    totais.saldo
  ).status_ui;

  const venda = { ...(preparacao.venda || {}) };
  delete venda.total;
  const resultado = {
    ...preparacao,
    venda,
    itens,
    itensPainel,
    controleSaldo,
    nfeDevolucoes: sanitizarDevolucoesHistoricoF12(preparacao.nfeDevolucoes, contexto)
  };
  delete resultado.nfeDevolucao;
  return limparCamposGerenciaisDevolucaoF12(resultado);
}

function sanitizarHistoricoDevolucaoF12(historico, contexto) {
  const linhas = (historico.controleSaldo?.itens || [])
    .map((item) => sanitizarLinhaSaldoDevolucaoF12(item, contexto))
    .filter(Boolean);
  const totais = totalizarSaldosFiscaisDevolucao(linhas);
  const statusVenda = totais.devolvido <= 0
    ? 'nao_devolvido'
    : (totais.saldo <= 1e-9 ? 'totalmente_devolvido' : 'parcialmente_devolvido');
  const controleSaldo = {
    ...(historico.controleSaldo || {}),
    statusVenda,
    statusVendaUi: statusSaldoFiscalDevolucao(
      totais.vendido,
      totais.devolvido,
      totais.saldo
    ).status_ui,
    totais,
    itens: linhas
  };
  return limparCamposGerenciaisDevolucaoF12({
    ...historico,
    controleSaldo,
    devolucoes: sanitizarDevolucoesHistoricoF12(historico.devolucoes, contexto)
  });
}

function sanitizarPayloadDevolucaoConformeF12(payload, contexto, f12Ativo, tipo) {
  if (f12Ativo === false) return payload;
  if (f12Ativo !== true) {
    throw Object.assign(new Error('Não foi possível confirmar a política fiscal global.'), {
      statusCode: 503,
      code: 'F12_INDISPONIVEL'
    });
  }
  if (tipo === 'preparacao') return sanitizarPreparacaoDevolucaoF12(payload, contexto);
  if (tipo === 'historico') return sanitizarHistoricoDevolucaoF12(payload, contexto);
  throw new Error('Tipo de resposta de devolução inválido.');
}

function exprValorFiscalVenda(alias = 'v') {
  return `COALESCE(
    NULLIF(COALESCE(${alias}.valor_fiscal, 0), 0),
    (SELECT COALESCE(SUM(COALESCE(vi_fiscal.valor_fiscal, 0)), 0)
     FROM vendas_itens vi_fiscal
     WHERE vi_fiscal.venda_id = ${alias}.id),
    0
  )`;
}

function filtroVendaComParcelaFiscal(alias = 'v') {
  return `(
    ${exprValorFiscalVenda(alias)} > 0
    OR EXISTS (
      SELECT 1
      FROM vendas_itens vi_fiscal
      WHERE vi_fiscal.venda_id = ${alias}.id
        AND (
          COALESCE(vi_fiscal.quantidade_fiscal, 0) > 0
          OR COALESCE(vi_fiscal.valor_fiscal, 0) > 0
        )
    )
  )`;
}

function exprValorFiscalHistorico(alias = 'v') {
  return exprValorFiscalVenda(alias);
}

function parseRespostaVendaHistorico(valor) {
  if (!valor) return null;
  if (typeof valor === 'object') return valor;
  try {
    return JSON.parse(String(valor));
  } catch (_) {
    return null;
  }
}

function vendaPossuiNaturezaFiscalHistorico(venda) {
  const grupos = new Set(
    (Array.isArray(venda.pagamentos) ? venda.pagamentos : [])
      .map((pagamento) => pagamento.grupo_recebimento)
      .filter(Boolean)
  );
  if (grupos.has('A')) return true;
  if (grupos.has('B')) return false;

  const respostaPendente = parseRespostaVendaHistorico(venda.idempotency_response_json);
  const fluxo = String(respostaPendente?.fluxo_venda || '').trim().toLowerCase();
  if (fluxo === 'fiscal') return true;
  if (fluxo === 'nao_fiscal' || fluxo === 'nao-fiscal' || fluxo === 'b') return false;

  const documento = String(venda.documento_solicitado || '')
    .trim()
    .toUpperCase()
    .replace(/[\s-]+/g, '_');
  if (documento === 'NAO_FISCAL' || documento === 'NÃO_FISCAL') return false;
  if (documento === 'NFCE' || documento === 'NFE') return true;

  const aguardandoPagamento = [venda.status, venda.status_pagamento]
    .some((status) => ['aguardando_pagamento', 'aguardando'].includes(
      String(status || '').trim().toLowerCase()
    ));
  if (typeof respostaPendente?.emitir_fiscal === 'boolean'
    && aguardandoPagamento) {
    return respostaPendente.emitir_fiscal;
  }

  return Boolean(venda.nfce_id || venda.nfe_id);
}

function sanitizarItemVendaFiscal(item) {
  const quantidadeFiscal = Number(item.quantidade_fiscal || 0);
  const valorFiscal = Number(item.valor_fiscal || 0);
  if (quantidadeFiscal <= 0 && valorFiscal <= 0) return null;

  return {
    id: item.id,
    produto_id: item.produto_id,
    produto_nome: item.produto_nome,
    produto_codigo: item.produto_codigo,
    unidade: item.unidade,
    tipo_venda: item.tipo_venda,
    modo_venda: item.modo_venda,
    preco_unitario: Number(item.preco_unitario || 0),
    quantidade: quantidadeFiscal,
    quantidade_fiscal: quantidadeFiscal,
    valor_fiscal: valorFiscal,
    subtotal: valorFiscal,
    item_fiscal: 1
  };
}

function sanitizarVendaFiscal(venda) {
  const valorFiscal = Number(
    venda.f12_valor_fiscal != null ? venda.f12_valor_fiscal : venda.valor_fiscal
  ) || 0;
  const camposPermitidos = [
    'id',
    'codigo',
    'data_venda',
    'created_at',
    'cliente_id',
    'cliente_nome',
    'cliente_cpf',
    'status',
    'status_pagamento',
    'forma_pagamento',
    'tef_transacao_id',
    'pedido_id',
    'nfce_id',
    'nfce_numero',
    'nfce_status',
    'nfce_chave',
    'nfe_id',
    'nfe_numero',
    'nfe_serie',
    'nfe_status',
    'nfe_chave',
    'nfe_protocolo',
    'total_itens',
    'nfce_situacao_fiscal',
    'nfce_documentada',
    'nfce_exige_recuperacao',
    'nfce_permite_decisao_automatica',
    'nfce_classificacao_motivo',
    'nfce_cstats'
  ];
  const resultado = {};
  for (const campo of camposPermitidos) {
    if (Object.prototype.hasOwnProperty.call(venda, campo)) {
      resultado[campo] = venda[campo];
    }
  }
  resultado.total = valorFiscal;
  resultado.valor_fiscal = valorFiscal;
  resultado.modo_fiscal_ativo = true;
  if (Array.isArray(venda.itens)) {
    resultado.itens = venda.itens.map((item) => sanitizarItemVendaFiscal(item)).filter(Boolean);
  }
  if (Array.isArray(venda.pagamentos)) {
    resultado.pagamentos = venda.pagamentos.filter((pagamento) => (
      pagamento.grupo_recebimento === 'A'
    ));
  }
  if (Array.isArray(venda.devolucoes)) {
    resultado.devolucoes = sanitizarDevolucoesVendaFiscal(venda.devolucoes);
  }
  return resultado;
}

function sanitizarDevolucoesVendaFiscal(devolucoes) {
  return devolucoes.flatMap((devolucao) => {
    const quantidadeFiscal = Math.max(0, Number(devolucao.quantidade_fiscal) || 0);
    if (quantidadeFiscal <= 0) return [];
    const valorUnitario = Number(devolucao.valor_unitario) || 0;
    const valorFiscal = Math.round(quantidadeFiscal * valorUnitario * 100) / 100;
    return [{
      id: devolucao.id,
      venda_item_id: devolucao.venda_item_id,
      produto_id: devolucao.produto_id,
      quantidade: quantidadeFiscal,
      quantidade_fiscal: quantidadeFiscal,
      valor_unitario: valorUnitario,
      valor_devolvido: valorFiscal,
      created_at: devolucao.created_at
    }];
  });
}

function anexarPagamentosNasVendas(rows, done) {
  if (!rows || !rows.length) {
    return done(null, rows || []);
  }
  const ids = rows.map((r) => r.id);
  const ph = ids.map(() => '?').join(',');
  db.all(
    `SELECT venda_id, tipo_recebimento, forma_pagamento, valor, status
     FROM venda_recebimentos
     WHERE venda_id IN (${ph})
     ORDER BY id`,
    ids,
    (recErr, recebimentos) => {
      if (recErr) return done(recErr);
      db.all(
        `SELECT venda_id, tipo_recebimento, forma_pagamento, valor
         FROM venda_pagamentos
         WHERE venda_id IN (${ph})
         ORDER BY id`,
        ids,
        (pagErr, pagamentos) => {
          if (pagErr) return done(pagErr);
          const porVenda = agruparPagamentosExibicaoPorVenda(recebimentos, pagamentos);
          const out = rows.map((v) => ({
            ...v,
            pagamentos: porVenda[Number(v.id)] || []
          }));
          done(null, out);
        }
      );
    }
  );
}

function anexarClassificacaoFiscalNfce(rows, done) {
  const lista = rows || [];
  if (!lista.length) return done(null, lista);

  classificarSituacoesFiscaisPorVenda(db, lista.map((v) => v.id))
    .then((mapa) => {
      const out = lista.map((v) => {
        const fiscal = mapa.get(Number(v.id));
        return {
          ...v,
          nfce_situacao_fiscal: fiscal?.situacao || 'SEM_DOCUMENTO',
          nfce_documentada: Boolean(fiscal?.documentada),
          nfce_exige_recuperacao: Boolean(fiscal?.exige_recuperacao),
          nfce_permite_decisao_automatica: fiscal?.permite_decisao_automatica !== false,
          nfce_classificacao_motivo: fiscal?.motivo || null,
          nfce_cstats: fiscal?.cstats || []
        };
      });
      done(null, out);
    })
    .catch((err) => done(err));
}

const {
  emitirNFeDevolucaoVenda,
  prepararNfeDevolucaoVenda,
  obterNfeDevolucaoVendaPorId,
  listarHistoricoDevolucaoVenda,
  cancelarNfeDevolucaoOficial,
  consultarSituacaoDevolucao,
  reenviarNfeDevolucao,
  listarEventosDevolucao,
  obterPainelStatus,
  obterXmlVersionado
} = require('../services/fiscal/nfeDevolucaoVenda');

// Listar vendas com busca
router.get('/', exigirEstadoGlobalF12, (req, res) => {
  const busca = String(req.query.busca || '').trim();
  const todas = req.query.todas === '1';
  const somenteFiscal = String(req.query.modo || '').toLowerCase() === 'fiscal';

  let where = '';
  const params = [];

  if (busca) {
    where = `
      WHERE (
        v.id LIKE ?
        OR v.codigo LIKE ?
        OR c.nome LIKE ?
        OR v.forma_pagamento LIKE ?
        OR v.status LIKE ?
        OR (COALESCE(v.cancelada, 0) = 1 AND 'cancelada' LIKE ?)
      )
    `;

    const termo = `%${busca}%`;
    params.push(termo, termo, termo, termo, termo, termo);
  }

  if (!todas) {
    const dataHoje = agoraLocalBrasil().slice(0, 10);
    where += (where ? ' AND ' : ' WHERE ');
    where += ` v.data_venda = ? `;
    params.push(dataHoje);
  }

  if (somenteFiscal) {
    where += (where ? ' AND ' : ' WHERE ');
    // Lista "modo fiscal" = vendas com documento fiscal (NFC-e ou NF-e).
    where += ` (n.id IS NOT NULL OR nfe.id IS NOT NULL) `;
  }
  const totalItensExpr = req.f12GlobalAtivo
    ? `(SELECT COUNT(*)
        FROM vendas_itens vi
        WHERE vi.venda_id = v.id
          AND (
            COALESCE(vi.quantidade_fiscal, 0) > 0
            OR COALESCE(vi.valor_fiscal, 0) > 0
          ))`
    : `(SELECT COUNT(*) FROM vendas_itens vi WHERE vi.venda_id = v.id)`;

  db.all(`
    SELECT
      v.id,
      v.codigo,
      v.data_venda,
      v.created_at,
      v.cliente_id,
      v.total,
      v.valor_fiscal,
      v.valor_nao_fiscal,
      v.desconto,
      v.forma_pagamento,
      v.tef_transacao_id,
      v.documento_solicitado,
      v.idempotency_response_json,
      CASE
        WHEN COALESCE(v.cancelada, 0) = 1
          OR LOWER(TRIM(COALESCE(v.status, ''))) = 'cancelada'
          THEN 'cancelada'
        ELSE v.status
      END AS status,
      v.pedido_id,
      ${req.f12GlobalAtivo ? `${exprValorFiscalHistorico('v')} AS f12_valor_fiscal,` : ''}
      n.id AS nfce_id,
      n.numero AS nfce_numero,
      n.status AS nfce_status,
      n.chave_acesso AS nfce_chave,
      nfe.id AS nfe_id,
      nfe.numero AS nfe_numero,
      nfe.serie AS nfe_serie,
      nfe.status AS nfe_status,
      nfe.chave_acesso AS nfe_chave,
      nfe.protocolo AS nfe_protocolo,
      c.nome AS cliente_nome,
      ${totalItensExpr} AS total_itens
    FROM vendas v
    LEFT JOIN clientes c ON c.id = v.cliente_id
    LEFT JOIN nfce_notas n ON n.id = (
      SELECT n2.id
      FROM nfce_notas n2
      WHERE n2.venda_id = v.id
      ORDER BY n2.id DESC
      LIMIT 1
    )
    LEFT JOIN nfe_notas nfe ON nfe.id = (
      SELECT nfe2.id
      FROM nfe_notas nfe2
      WHERE nfe2.venda_id = v.id
        AND LOWER(COALESCE(nfe2.status, '')) = 'autorizada'
      ORDER BY nfe2.id DESC
      LIMIT 1
    )
    ${where}
    ORDER BY v.data_venda DESC, v.id DESC
  `, params, (err, rows) => {
    if (err) {
      console.error('Erro ao listar vendas:', err);
      return res.status(500).json({ error: err.message });
    }

    res.setHeader('Cache-Control', 'no-store');
    anexarClassificacaoFiscalNfce(rows || [], (classErr, classificadas) => {
      if (classErr) {
        console.error('Erro ao classificar situação fiscal NFC-e:', classErr);
        return res.status(500).json({ error: classErr.message });
      }
      anexarPagamentosNasVendas(classificadas, (pagErr, comPagamentos) => {
        if (pagErr) {
          console.error('Erro ao anexar pagamentos na listagem de vendas:', pagErr);
          return res.status(500).json({ error: pagErr.message });
        }
        const vendasDaResposta = req.f12GlobalAtivo
          ? comPagamentos
            .filter(vendaPossuiNaturezaFiscalHistorico)
            .map((venda) => sanitizarVendaFiscal(venda))
          : comPagamentos.map(({
            documento_solicitado,
            idempotency_response_json,
            ...venda
          }) => ({ ...venda, modo_fiscal_ativo: false }));
        res.json(vendasDaResposta);
      });
    });
  });
});

// Buscar venda por ID
router.get('/:id', exigirEstadoGlobalF12, (req, res) => {
  const { id } = req.params;

  db.get(`
    SELECT
      v.*,
      ${req.f12GlobalAtivo ? `${exprValorFiscalHistorico('v')} AS f12_valor_fiscal,` : ''}
      c.nome AS cliente_nome,
      c.cpf_cnpj AS cliente_cpf,
      n.id AS nfce_id,
      n.numero AS nfce_numero,
      n.status AS nfce_status,
      n.chave_acesso AS nfce_chave,
      nfe.id AS nfe_id,
      nfe.numero AS nfe_numero,
      nfe.serie AS nfe_serie,
      nfe.status AS nfe_status,
      nfe.chave_acesso AS nfe_chave,
      nfe.protocolo AS nfe_protocolo
    FROM vendas v
    LEFT JOIN clientes c ON v.cliente_id = c.id
    LEFT JOIN nfce_notas n ON n.id = (
      SELECT n2.id
      FROM nfce_notas n2
      WHERE n2.venda_id = v.id
      ORDER BY n2.id DESC
      LIMIT 1
    )
    LEFT JOIN nfe_notas nfe ON nfe.id = (
      SELECT nfe2.id
      FROM nfe_notas nfe2
      WHERE nfe2.venda_id = v.id
        AND LOWER(COALESCE(nfe2.status, '')) = 'autorizada'
      ORDER BY nfe2.id DESC
      LIMIT 1
    )
    WHERE v.id = ?
  `, [id], (err, venda) => {
    if (err) {
      res.status(500).json({ error: err.message });
      return;
    }
    if (!venda) {
      res.status(404).json({ error: `Venda #${id} não encontrada.` });
      return;
    }

    db.all(`
      SELECT vi.*,
        COALESCE(p.nome, 'Produto excluído') as produto_nome,
        p.codigo as produto_codigo, p.unidade
      FROM vendas_itens vi
      LEFT JOIN produtos p ON vi.produto_id = p.id
      WHERE vi.venda_id = ?
    `, [id], (err, itens) => {
      if (err) {
        res.status(500).json({ error: err.message });
        return;
      }
      db.all(`
        SELECT id, venda_item_id, produto_id, quantidade, quantidade_fiscal,
          quantidade_nao_fiscal, valor_unitario, valor_total, motivo, created_at
        FROM vendas_devolucoes
        WHERE venda_id = ?
        ORDER BY id
      `, [id], (devErr, devolucoes) => {
        if (devErr) {
          res.status(500).json({ error: devErr.message });
          return;
        }
        db.all(`
        SELECT tipo_recebimento, forma_pagamento, valor, status
        FROM venda_recebimentos
        WHERE venda_id = ?
        ORDER BY CASE
          WHEN LOWER(COALESCE(tipo_recebimento, '')) IN ('fiscal', 'a') THEN 0
          WHEN LOWER(COALESCE(tipo_recebimento, '')) IN ('nao_fiscal', 'b') THEN 1
          ELSE 2
        END, id
      `, [id], (recErr, recebimentos) => {
        if (recErr) {
          res.status(500).json({ error: recErr.message });
          return;
        }
        const concluir = (pagamentos) => {
          anexarClassificacaoFiscalNfce([venda], (classErr, classificadas) => {
            if (classErr) {
              res.status(500).json({ error: classErr.message });
              return;
            }
            const resultado = {
              ...classificadas[0],
              status: Number(venda.cancelada || 0) === 1
                || String(venda.status || '').trim().toLowerCase() === 'cancelada'
                ? 'cancelada'
                : venda.status,
              itens,
              devolucoes,
              pagamentos: (pagamentos || []).map(mapearPagamentoRespostaApi)
            };
            if (req.f12GlobalAtivo && !vendaPossuiNaturezaFiscalHistorico(resultado)) {
              return res.status(404).json({ error: `Venda #${id} não encontrada.` });
            }
            res.json(req.f12GlobalAtivo
              ? sanitizarVendaFiscal({
                ...resultado,
                f12_valor_fiscal: venda.f12_valor_fiscal
              })
              : { ...resultado, modo_fiscal_ativo: false });
          });
        };
        if (Array.isArray(recebimentos) && recebimentos.length > 0) {
          return concluir(recebimentos);
        }
        db.all(
          `SELECT forma_pagamento, valor, tipo_recebimento FROM venda_pagamentos WHERE venda_id = ?
           ORDER BY CASE
             WHEN LOWER(COALESCE(tipo_recebimento, '')) IN ('fiscal', 'a') THEN 0
             WHEN LOWER(COALESCE(tipo_recebimento, '')) IN ('nao_fiscal', 'b') THEN 1
             ELSE 2
           END, id`,
          [id],
          (pgErr, pags) => {
            if (pgErr) {
              res.status(500).json({ error: pgErr.message });
              return;
            }
            concluir(pags || []);
          }
        );
        });
      });
    });
  });
});

// Buscar detalhes completos da venda para emissão de NFC-e
router.get('/:id/detalhes', exigirEstadoGlobalF12, (req, res) => {
  const vendaId = req.params.id;
  db.get(`
    SELECT
      v.*,
      ${req.f12GlobalAtivo ? `${exprValorFiscalVenda('v')} AS f12_valor_fiscal,` : ''}
      c.nome as cliente_nome
    FROM vendas v
    LEFT JOIN clientes c ON c.id = v.cliente_id
    WHERE v.id = ?
  `, [vendaId], (err, venda) => {
    if (err) return res.status(500).json({ error: err.message });

    if (!venda) {
      return res.status(404).json({ error: 'Venda não encontrada' });
    }

    anexarPagamentosNasVendas([venda], (pagErr, vendasComPagamentos) => {
      if (pagErr) return res.status(500).json({ error: pagErr.message });
      if (req.f12GlobalAtivo && !vendaPossuiNaturezaFiscalHistorico(vendasComPagamentos[0])) {
        return res.status(404).json({ error: 'Venda não encontrada' });
      }

      db.all(`
        SELECT vi.*, COALESCE(p.nome, 'Produto excluído') as produto_nome
        FROM vendas_itens vi
        LEFT JOIN produtos p ON p.id = vi.produto_id
        WHERE vi.venda_id = ?
      `, [vendaId], (errItens, itens) => {
        if (errItens) return res.status(500).json({ error: errItens.message });

        res.json(req.f12GlobalAtivo
          ? {
            venda: sanitizarVendaFiscal(venda),
            itens: itens.map((item) => sanitizarItemVendaFiscal(item)).filter(Boolean)
          }
          : {
            venda: { ...venda, modo_fiscal_ativo: false },
            itens
          });
      });
    });
  });
});

router.post('/pre-calcular-distribuicao', validarCaixaAberto, preCalcularDistribuicao);

router.post('/preco-cadastro', (req, res) => {
  const item = req.body || {};
  const pedido = Object.assign({}, req, {
    body: {
      itens: [{
        produto_id: item.produto_id,
        preco_unitario: item.preco_unitario,
        quantidade: item.quantidade,
        tipo_preco: item.tipo_preco,
        tipo_venda: item.tipo_venda,
        faixa_atacado_id: item.faixa_atacado_id,
        atualizar_preco_cadastro: true
      }]
    }
  });
  gravarPrecoCadastroImediato(db, pedido, (erro, atualizacao) => {
    if (erro) {
      return res.status(erro.status || 500).json({ sucesso: false, error: erro.message });
    }
    return res.json({ sucesso: true, atualizacao });
  });
});

// Sprint 2.2: PDV exige caixa; demais origens reconhecidas sem validarCaixaAberto
router.post('/', validarCaixaSeOrigemPdv, criarVenda);

// Confirma venda aguardando_pagamento com TEF já aprovado (sem nova cobrança).
router.post('/:id/confirmar-tef', validarCaixaSeOrigemPdv, confirmarPagamentoTef);

// Recusa confirmada ou encerramento administrativo sem TEF/pagamento (preserva evidências TEF).
router.post('/:id/cancelar-aguardando-tef', validarCaixaSeOrigemPdv, cancelarAguardandoPorRecusa);

// Libera forma/tentativa TEF sem cancelar a venda (após cancelamento/recusa confirmados).
router.post('/:id/liberar-forma-tef', validarCaixaSeOrigemPdv, liberarFormaPagamentoTef);

router.get('/:id/pagamento-nao-fiscal', exigirEstadoGlobalF12, (req, res) => {
  if (req.f12GlobalAtivo) {
    return res.status(403).json({
      error: 'Consulta de recebimentos não fiscais indisponível no modo fiscal global.'
    });
  }
  return consultarPagamentoNaoFiscal(req, res);
});

router.post('/:id/pagamento-nao-fiscal', validarCaixaAberto, registrarPagamentoNaoFiscal);

router.post('/:id/devolver', validarCaixaAbertoDevolucaoVenda, exigirSenhaAdmin, (req, res) => {
  const vendaId = Number(req.params.id);
  const motivo = String(req.body?.motivo || '').trim();
  const itens = Array.isArray(req.body?.itens) ? req.body.itens : [];

  devolverParcial(vendaId, motivo, itens, req, res);
});

router.get('/:id/cancelamento/avaliacao', exigirEstadoGlobalF12, async (req, res) => {
  try {
    if (req.f12GlobalAtivo) {
      const vendaFiscal = await new Promise((resolve, reject) => {
        db.get(
          `SELECT v.id FROM vendas v WHERE v.id = ? AND ${filtroVendaComParcelaFiscal('v')}`,
          [Number(req.params.id)],
          (err, row) => (err ? reject(err) : resolve(row || null))
        );
      });
      if (!vendaFiscal) {
        return res.status(404).json({ sucesso: false, mensagem: 'Venda não encontrada.' });
      }
    }
    const { avaliarCancelamentoVenda } = require('../services/vendas/VendaCancelamentoAvaliacaoService');
    res.json(await avaliarCancelamentoVenda(Number(req.params.id)));
  } catch (err) {
    res.status(err.statusCode || 500).json({ sucesso: false, mensagem: err.message });
  }
});

router.put('/:id/cancelar', validarCaixaAbertoCancelamentoVenda, (req, res) => {
  const { id } = req.params;
  const motivo = req.body.motivo || req.body.justificativa || '';
  cancelarVendaPut(id, motivo, req, res);
});

router.post('/cancelar/:id', validarCaixaAbertoCancelamentoVenda, (req, res) => {
  const vendaId = req.params.id;
  const { motivo } = req.body;
  cancelarVendaPost(vendaId, motivo, req, res);
});

router.delete('/:id', (req, res) => {
  const id = Number(req.params.id);

  db.get(`
    SELECT *
    FROM vendas
    WHERE id = ?
  `, [id], (err, venda) => {
    if (err) {
      return res.status(500).json({ error: err.message });
    }

    if (!venda) {
      return res.status(404).json({ error: 'Venda não encontrada' });
    }

    if (venda.nfce_id) {
      return res.status(400).json({
        error: 'Venda fiscal não pode ser excluída. Cancele a NFC-e primeiro.'
      });
    }

    db.run(`
      DELETE FROM vendas_itens WHERE venda_id = ?
    `, [id], (errItens) => {
      if (errItens) {
        return res.status(500).json({ error: errItens.message });
      }

      db.run(`
        DELETE FROM vendas WHERE id = ?
      `, [id], (errVenda) => {
        if (errVenda) {
          return res.status(500).json({ error: errVenda.message });
        }

        res.json({
          success: true,
          message: 'Venda excluída com sucesso'
        });
      });
    });
  });
});

router.get('/relatorio/fechamento-caixa', exigirEstadoGlobalF12, (req, res) => {
  const { data_inicio, data_fim, modo_fiscal } = req.query;

  if (!data_inicio || !data_fim) {
    return res.status(400).json({ error: 'data_inicio e data_fim são obrigatórios' });
  }

  const modoFiscal = req.f12GlobalAtivo ? '1' : (modo_fiscal || '0');
  const exprValor = req.f12GlobalAtivo
    ? exprValorFiscalVenda('v')
    : getExprValorVenda(modoFiscal);
  const filtroFiscal = req.f12GlobalAtivo
    ? `AND ${filtroVendaComParcelaFiscal('v')}`
    : '';
  const descontoResumoSql = req.f12GlobalAtivo ? '' : ', SUM(desconto) as total_descontos';

  db.all(`
    SELECT
      forma_pagamento,
      COUNT(*) as quantidade,
      SUM(${exprValor}) as total
    FROM vendas v
    WHERE ${FILTRO_VENDA_VALIDA}
      AND date(v.data_venda) BETWEEN date(?) AND date(?)
      ${filtroFiscal}
    GROUP BY forma_pagamento
    ORDER BY total DESC
  `, [data_inicio, data_fim], (err, pagamentos) => {
    if (err) {
      return res.status(500).json({ error: err.message });
    }

    db.get(`
      SELECT
        COUNT(*) as quantidade_vendas,
        SUM(${exprValor}) as total_vendido,
        ${descontoResumoSql ? 'SUM(desconto) as total_descontos,' : ''}
        AVG(${exprValor}) as ticket_medio
      FROM vendas v
      WHERE ${FILTRO_VENDA_VALIDA}
        AND date(v.data_venda) BETWEEN date(?) AND date(?)
        ${filtroFiscal}
    `, [data_inicio, data_fim], (errResumo, resumo) => {
      if (errResumo) {
        return res.status(500).json({ error: errResumo.message });
      }

      const resumoResposta = resumo || {
        quantidade_vendas: 0,
        total_vendido: 0,
        ticket_medio: 0,
        ...(req.f12GlobalAtivo ? {} : { total_descontos: 0 })
      };
      res.json({
        modo_fiscal_ativo: req.f12GlobalAtivo || isModoFiscalRelatorio(modoFiscal),
        resumo: resumoResposta,
        pagamentos: pagamentos || []
      });
    });
  });
});

router.get('/relatorio/produtos-mais-vendidos', exigirEstadoGlobalF12, (req, res) => {
  const { data_inicio, data_fim, modo_fiscal, limite } = req.query;

  if (!data_inicio || !data_fim) {
    return res.status(400).json({ error: 'data_inicio e data_fim são obrigatórios' });
  }

  const modoFiscal = req.f12GlobalAtivo ? '1' : (modo_fiscal || '0');
  const rawOrdenarPor = String(req.query.ordenar_por || req.query.ordenarPor || 'faturamento').trim().toLowerCase();
  const mapOrdenacao = {
    faturamento: 'total_vendido DESC',
    quantidade: 'quantidade_vendida DESC'
  };
  const ordenarPor = mapOrdenacao[rawOrdenarPor] ? rawOrdenarPor : 'faturamento';
  const orderBy = mapOrdenacao[ordenarPor];

  const exprValor = req.f12GlobalAtivo
    ? getExprValorItem('1')
    : getExprValorItem(modoFiscal);
  const exprQtd = req.f12GlobalAtivo
    ? getExprQuantidadeItem('1')
    : getExprQuantidadeItem(modoFiscal);
  const exprQtdFiscal = getExprQuantidadeItemFiscal();
  const exprQtdNaoFiscal = getExprQuantidadeItemNaoFiscal();
  const exprValorFiscal = getExprValorItem('1');
  const exprValorNaoFiscal = getExprValorItemNaoFiscal();
  const filtroItens = getFiltroItensFiscal(modoFiscal);
  const filtroFiscal = req.f12GlobalAtivo
    ? `AND ${filtroVendaComParcelaFiscal('v')}`
    : '';
  const limit = Math.min(Math.max(parseInt(limite, 10) || 100, 1), 500);
  const projecoes = req.f12GlobalAtivo
    ? `
      SUM(${exprQtd}) as quantidade_vendida,
      SUM(${exprValor}) as total_vendido,
      CASE
        WHEN SUM(${exprQtd}) > 0 THEN SUM(${exprValor}) / SUM(${exprQtd})
        ELSE AVG(vi.preco_unitario)
      END as preco_medio
    `
    : `
      SUM(${exprQtd}) as quantidade_vendida,
      SUM(${exprQtdFiscal}) as quantidade_fiscal,
      SUM(${exprQtdNaoFiscal}) as quantidade_nao_fiscal,
      SUM(${exprValor}) as total_vendido,
      SUM(${exprValorFiscal}) as total_vendido_fiscal,
      SUM(${exprValorNaoFiscal}) as total_vendido_nao_fiscal,
      CASE
        WHEN SUM(${exprQtd}) > 0 THEN SUM(${exprValor}) / SUM(${exprQtd})
        ELSE AVG(vi.preco_unitario)
      END as preco_medio
    `;

  db.all(`
    SELECT
      p.id,
      p.codigo,
      p.nome,
      p.unidade,
      ${projecoes}
    FROM vendas v
    INNER JOIN vendas_itens vi ON v.id = vi.venda_id
    INNER JOIN produtos p ON vi.produto_id = p.id
    WHERE ${FILTRO_VENDA_VALIDA}
      AND date(v.data_venda) BETWEEN date(?) AND date(?)
      ${filtroItens}
      ${filtroFiscal}
    GROUP BY p.id
    HAVING quantidade_vendida > 0
    ORDER BY ${orderBy}
    LIMIT ?
  `, [data_inicio, data_fim, limit], (err, produtos) => {
    if (err) {
      return res.status(500).json({ error: err.message });
    }

    res.json({
      modo_fiscal_ativo: req.f12GlobalAtivo || isModoFiscalRelatorio(modoFiscal),
      ordenar_por: ordenarPor,
      produtos: produtos || []
    });
  });
});

router.get('/relatorio/periodo', exigirEstadoGlobalF12, (req, res) => {
  const { data_inicio, data_fim, modo_fiscal } = req.query;
  const modoFiscal = req.f12GlobalAtivo ? '1' : (modo_fiscal || '0');
  const exprValor = req.f12GlobalAtivo
    ? exprValorFiscalVenda('v')
    : getExprValorVenda(modoFiscal);
  const filtroFiscal = req.f12GlobalAtivo
    ? `AND ${filtroVendaComParcelaFiscal('v')}`
    : '';

  db.all(`
    SELECT
      DATE(v.data_venda) as data,
      COUNT(*) as total_vendas,
      SUM(${exprValor}) as valor_total,
      AVG(${exprValor}) as valor_medio,
      SUM(CASE WHEN v.cliente_id IS NOT NULL THEN 1 ELSE 0 END) as vendas_com_cliente
    FROM vendas v
    WHERE ${FILTRO_VENDA_VALIDA}
      AND date(v.data_venda) BETWEEN date(?) AND date(?)
      ${filtroFiscal}
    GROUP BY DATE(v.data_venda)
    ORDER BY data DESC
  `, [data_inicio, data_fim], (err, rows) => {
    if (err) {
      res.status(500).json({ error: err.message });
      return;
    }
    res.json({
      modo_fiscal_ativo: req.f12GlobalAtivo || isModoFiscalRelatorio(modoFiscal),
      dias: rows || []
    });
  });
});

router.get('/relatorio/fiscal', exigirEstadoGlobalF12, async (req, res) => {
  try {
    const tipo = req.query.tipo || req.query.relatorio || 'A';
    const dataInicio = req.query.data_inicio || req.query.dataInicio || req.query.inicio;
    const dataFim = req.query.data_fim || req.query.dataFim || req.query.fim;

    const resultado = await gerarRelatorioFiscal({
      tipo,
      dataInicio,
      dataFim,
      modoFiscalGlobal: req.f12GlobalAtivo,
      empresa_id: req.query.empresa_id ?? req.query.empresa ?? req.user?.empresa_id ?? null,
      company_id: req.query.company_id ?? req.query.company ?? null,
      tenant_id: req.query.tenant_id ?? req.query.tenant ?? null
    });

    res.json(resultado);
  } catch (error) {
    res.status(400).json({ success: false, error: error.message || 'Erro ao gerar relatório fiscal' });
  }
});

/** RC5 — NF-e Devolução de Venda */
router.get('/:id/nfe-devolucao/preparar', exigirEstadoGlobalF12, async (req, res) => {
  try {
    const vendaId = Number(req.params.id);
    let contextoFiscal = null;
    if (req.f12GlobalAtivo === true) {
      contextoFiscal = await carregarClassificacaoFiscalItensDevolucaoVenda(vendaId);
      if (!contextoFiscal.vendaExiste) {
        return res.status(404).json({
          success: false,
          error: 'Venda não encontrada.',
          code: 'VENDA_NAO_ENCONTRADA'
        });
      }
      if (!temParcelaFiscalVerificavelDevolucao(contextoFiscal)) {
        return res.status(400).json({
          success: false,
          error: 'Venda sem parcela fiscal verificável para devolução de NF-e.',
          code: 'VENDA_SEM_PARCELA_FISCAL'
        });
      }
    }

    const prep = await prepararNfeDevolucaoVenda(vendaId);
    const payload = sanitizarPayloadDevolucaoConformeF12(
      prep,
      contextoFiscal,
      req.f12GlobalAtivo,
      'preparacao'
    );
    return res.json({ success: true, ...payload });
  } catch (error) {
    return res.status(error.statusCode || 500).json({
      success: false,
      error: error.message,
      code: error.code || null
    });
  }
});

router.get('/:id/nfe-devolucao/historico', exigirEstadoGlobalF12, async (req, res) => {
  try {
    const vendaId = Number(req.params.id);
    let contextoFiscal = null;
    if (req.f12GlobalAtivo === true) {
      contextoFiscal = await carregarClassificacaoFiscalItensDevolucaoVenda(vendaId);
      if (!contextoFiscal.vendaExiste) {
        return res.status(404).json({
          success: false,
          error: 'Venda não encontrada.',
          code: 'VENDA_NAO_ENCONTRADA'
        });
      }
    }

    const historico = await listarHistoricoDevolucaoVenda(vendaId);
    const payload = sanitizarPayloadDevolucaoConformeF12(
      historico,
      contextoFiscal,
      req.f12GlobalAtivo,
      'historico'
    );
    return res.json({ success: true, ...payload });
  } catch (error) {
    return res.status(error.statusCode || 500).json({ success: false, error: error.message });
  }
});

router.get('/nfe-devolucao/:notaId/xml', async (req, res) => {
  try {
    const tipo = String(req.query.tipo || 'assinado').toLowerCase();
    const xml = await obterXmlVersionado(Number(req.params.notaId), tipo);
    const nota = await obterNfeDevolucaoVendaPorId(Number(req.params.notaId));
    if (!nota) return res.status(404).json({ error: 'NF-e de devolução não encontrada.' });
    if (!xml) return res.status(404).json({ error: `XML (${tipo}) não disponível.` });
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="nfe-devolucao-venda-${tipo}-${nota.chave_acesso || nota.id}.xml"`
    );
    res.send(xml);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.get('/nfe-devolucao/:notaId/danfe', async (req, res) => {
  try {
    const nota = await obterNfeDevolucaoVendaPorId(Number(req.params.notaId));
    if (!nota) return res.status(404).json({ error: 'NF-e de devolução não encontrada.' });
    const cancelado = String(req.query.tipo || '').toLowerCase() === 'cancelado';
    const html = cancelado ? nota.danfe_html_cancelado : nota.danfe_html;
    if (!html) return res.status(404).json({ error: 'DANFE não disponível.' });
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(html);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

router.get('/nfe-devolucao/:notaId/status', async (req, res) => {
  try {
    const painel = await obterPainelStatus(Number(req.params.notaId));
    if (!painel) return res.status(404).json({ success: false, error: 'NF-e não encontrada.' });
    res.json({ success: true, ...painel });
  } catch (error) {
    res.status(error.statusCode || 500).json({ success: false, error: error.message });
  }
});

router.get('/nfe-devolucao/:notaId/eventos', async (req, res) => {
  try {
    const eventos = await listarEventosDevolucao(Number(req.params.notaId));
    res.json({ success: true, eventos });
  } catch (error) {
    res.status(error.statusCode || 500).json({ success: false, error: error.message });
  }
});

router.post('/nfe-devolucao/:notaId/consultar', async (req, res) => {
  try {
    const out = await consultarSituacaoDevolucao(Number(req.params.notaId), {
      usuarioId: req.usuario?.id || req.user?.id || null,
      usuarioNome: req.usuario?.nome || req.user?.nome || null,
      ip: req.ip || null
    });
    res.json(out);
  } catch (error) {
    res.status(error.statusCode || 500).json({ success: false, error: error.message, code: error.code });
  }
});

router.post('/nfe-devolucao/:notaId/reenviar', async (req, res) => {
  try {
    const out = await reenviarNfeDevolucao(Number(req.params.notaId), {
      usuarioId: req.usuario?.id || req.user?.id || null,
      usuarioNome: req.usuario?.nome || req.user?.nome || null,
      ip: req.ip || null
    });
    res.json(out);
  } catch (error) {
    res.status(error.statusCode || 500).json({ success: false, error: error.message, code: error.code });
  }
});

router.post('/nfe-devolucao/:notaId/cancelar', async (req, res) => {
  try {
    const out = await cancelarNfeDevolucaoOficial(Number(req.params.notaId), {
      motivo: req.body?.motivo || req.body?.justificativa,
      usuarioId: req.usuario?.id || req.user?.id || null,
      usuarioNome: req.usuario?.nome || req.user?.nome || null,
      ip: req.ip || null,
      forcarPrazo: Boolean(req.body?.forcarPrazo)
    });
    res.status(out.success ? 200 : 422).json(out);
  } catch (error) {
    res.status(error.statusCode || 500).json({
      success: false,
      error: error.message,
      code: error.code || error.codigo || null
    });
  }
});

router.post('/:id/emitir-nfe-devolucao', async (req, res) => {
  try {
    const body = req.body || {};
    const resultado = await emitirNFeDevolucaoVenda(Number(req.params.id), {
      itens: body.itens,
      observacoes: body.observacoes,
      cfop: body.cfop,
      usuarioId: req.usuario?.id || req.user?.id || null,
      usuarioNome: req.usuario?.nome || req.user?.nome || null,
      ip: req.ip || null
    });

    if (!resultado.success && resultado.status === 'rejeitada') {
      return res.status(400).json({
        sucesso: false,
        autorizado: false,
        mensagem: resultado.message,
        cStat: resultado.cStat,
        xMotivo: resultado.xMotivo,
        resultado
      });
    }
    if (!resultado.success && ['erro_assinatura', 'erro_comunicacao', 'erro_validacao', 'modulo_desabilitado'].includes(resultado.status)) {
      return res.status(400).json({ sucesso: false, error: resultado.message, code: resultado.code, resultado });
    }

    res.json({
      message: resultado.message,
      resultado,
      notaId: resultado.notaId,
      status: resultado.status,
      chaveAcesso: resultado.chaveAcesso || resultado.chave,
      protocolo: resultado.protocolo,
      recibo: resultado.recibo || null,
      numero: resultado.numero,
      serie: resultado.serie,
      origem: 'VENDA'
    });
  } catch (error) {
    console.error('Erro ao emitir NF-e devolução venda:', error);
    res.status(error.statusCode || 500).json({
      error: error.message,
      code: error.code || null,
      erros: error.erros || null
    });
  }
});

module.exports = router;
