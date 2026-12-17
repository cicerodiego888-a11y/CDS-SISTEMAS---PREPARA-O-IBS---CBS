const express = require('express');
const router = express.Router();
const db = require('../database');
const { validarCaixaAberto, validarCaixaSeOrigemPdv, validarCaixaAbertoCancelamentoVenda, validarCaixaAbertoDevolucaoVenda } = require('../middleware/validarCaixaAberto');
const { exigirSenhaAdmin } = require('../middleware/exigirSenhaAdmin');
const {
  FILTRO_VENDA_VALIDA,
  isModoFiscalRelatorio,
  getExprValorVenda,
  getExprValorVendaFiscal,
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
const F12PolicyService = require('../services/F12PolicyService');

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
  liberarFormaPagamentoTef,
  persistirAguardandoTefSequencial,
  recomporComposicaoFiscalSequencial,
  deveBloquearFinalizacaoUnitaria,
  CODIGO_BLOQUEIO_FINALIZACAO
} = require('../services/vendas/VendaAguardandoTefService');
const { devolverParcial } = VendaDevolucaoService;
const { cancelarVendaPut, cancelarVendaPost } = VendaCancelamentoService;
const {
  mapearPagamentoRespostaApi,
  agruparPagamentosExibicaoPorVenda
} = require('../services/vendas/recebimentoPagamento');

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

function obterModoFiscalGlobal() {
  return new Promise((resolve, reject) => {
    F12PolicyService.obterEstadoGlobal((err, ativo) => {
      if (err) {
        const falha = new Error('Não foi possível confirmar o estado global do F12.');
        falha.code = 'F12_UNAVAILABLE';
        falha.cause = err;
        return reject(falha);
      }
      resolve(Boolean(ativo));
    });
  });
}

/** Recebimento B de venda mista (após A) — permitido com F12 ON se ainda houver saldo NF. */
function round2Money(valor) {
  return Math.round((Number(valor || 0) + Number.EPSILON) * 100) / 100;
}

function permiteRecebimentoBComF12(venda, recebidoNaoFiscal = 0) {
  if (!venda) return false;
  const status = String(venda.status_pagamento || '').trim().toLowerCase();
  if (status === 'aguardando_nao_fiscal') return true;
  const valorFiscal = round2Money(venda.valor_fiscal);
  const valorNf = round2Money(venda.valor_nao_fiscal);
  const saldoNf = round2Money(valorNf - Number(recebidoNaoFiscal || 0));
  // Mista com B pendente (inclusive status quitada incorreto de builds antigas).
  return valorFiscal > 0 && saldoNf > 0.009;
}

function carregarStatusPagamentoVenda(vendaId) {
  return new Promise((resolve, reject) => {
    db.get(
      `SELECT v.id, v.status_pagamento, v.valor_fiscal, v.valor_nao_fiscal,
              (
                SELECT COALESCE(SUM(vr.valor), 0)
                FROM venda_recebimentos vr
                WHERE vr.venda_id = v.id
                  AND vr.tipo_recebimento = 'nao_fiscal'
              ) AS recebido_nao_fiscal
       FROM vendas v
       WHERE v.id = ?`,
      [vendaId],
      (err, row) => (err ? reject(err) : resolve(row || null))
    );
  });
}

function resolverIntencaoFiscalPersistida(venda) {
  if (!venda || !venda.idempotency_response_json) return null;
  try {
    const snapshot = JSON.parse(venda.idempotency_response_json);
    const fluxo = snapshot.fluxo_venda ?? snapshot.fluxoVenda;
    if (typeof fluxo === 'string') {
      const normalizado = fluxo.trim().toLowerCase();
      if (['fiscal', 'a', 'recebimento_a'].includes(normalizado)) return true;
      if (['nao_fiscal', 'não_fiscal', 'b', 'recebimento_b'].includes(normalizado)) return false;
    }
    const emitirFiscal = snapshot.emitir_fiscal ?? snapshot.emitirFiscal;
    if (typeof emitirFiscal === 'boolean') return emitirFiscal;
    if (emitirFiscal === 0 || emitirFiscal === 1) return emitirFiscal === 1;
    if (emitirFiscal === '0' || emitirFiscal === '1') return emitirFiscal === '1';
  } catch (error) {
    console.warn('[Vendas] Intenção fiscal persistida inválida:', error.message);
  }
  return null;
}

function ehPagamentoFiscal(pagamento) {
  return pagamento && (
    pagamento.grupo_recebimento === 'A'
    || ['fiscal', 'a', 'recebimento_a'].includes(
      String(pagamento.tipo_recebimento || '').trim().toLowerCase()
    )
  );
}

function resolverVendaFiscal(venda, pagamentos = []) {
  const intencao = resolverIntencaoFiscalPersistida(venda);
  const status = String(venda && (venda.status_pagamento || venda.status) || '').toLowerCase();
  const pendente = ['aguardando_pagamento', 'pendente'].includes(status);
  if (pendente && intencao !== null) return intencao;
  if (Number(venda && venda.tem_recebimento_fiscal) === 1) return true;
  if (Number(venda && venda.tem_recebimento_nao_fiscal) === 1) return false;
  if (pagamentos.some(ehPagamentoFiscal)) return true;
  if (pagamentos.some((pagamento) => pagamento && (
    pagamento.grupo_recebimento === 'B'
    || ['nao_fiscal', 'não_fiscal', 'b', 'recebimento_b'].includes(
      String(pagamento.tipo_recebimento || '').trim().toLowerCase()
    )
  ))) return false;
  if (intencao !== null) return intencao;
  return Number(venda && venda.valor_fiscal) > 0;
}

function aplicarVisaoFiscalVenda(venda, pagamentos = []) {
  const fiscal = { ...venda };
  fiscal.total = Number(venda.valor_fiscal || 0);
  fiscal.modo_fiscal_ativo = true;
  if (Number(venda.cancelada) === 1) fiscal.status = 'cancelada';
  delete fiscal.valor_nao_fiscal;
  delete fiscal.desconto;
  delete fiscal.idempotency_response_json;
  if (Array.isArray(pagamentos)) fiscal.pagamentos = pagamentos.filter(ehPagamentoFiscal);
  return fiscal;
}

function aplicarVisaoFiscalItem(item) {
  if (Number(item.quantidade_fiscal || 0) <= 0) return null;
  const fiscal = { ...item };
  fiscal.quantidade = Number(item.quantidade_fiscal || 0);
  fiscal.subtotal = Number(item.valor_fiscal || 0);
  delete fiscal.quantidade_nao_fiscal;
  delete fiscal.valor_nao_fiscal;
  return fiscal;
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
router.get('/', async (req, res) => {
  let modoFiscalAtivo;
  try {
    modoFiscalAtivo = await obterModoFiscalGlobal();
  } catch (error) {
    console.error('Erro ao confirmar o F12 global na listagem de vendas:', error);
    return res.status(503).json({ error: 'Não foi possível confirmar o estado global do F12.' });
  }

  const busca = String(req.query.busca || '').trim();
  const todas = req.query.todas === '1';
  const somenteFiscal = String(req.query.modo || '').toLowerCase() === 'fiscal';
  // minhas=1 → sempre filtra pelo operador autenticado (não dá para ver venda de outro).
  const somenteMinhas = req.query.minhas === '1' || req.query.somente_operador === '1';
  const operadorAuthId = Number(req.user?.id ?? req.user?.usuario_id ?? 0);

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
      )
    `;

    const termo = `%${busca}%`;
    params.push(termo, termo, termo, termo, termo);
  }

  if (somenteMinhas) {
    if (!(operadorAuthId > 0)) {
      return res.status(403).json({ error: 'Operador não identificado para listar as próprias vendas.' });
    }
    where += (where ? ' AND ' : ' WHERE ');
    where += ` v.operador_id = ? `;
    params.push(operadorAuthId);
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
      v.status,
      v.cancelada,
      v.pedido_id,
      v.idempotency_response_json,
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
      (
        SELECT COUNT(*)
        FROM vendas_itens vi
        WHERE vi.venda_id = v.id
          ${modoFiscalAtivo ? 'AND COALESCE(vi.quantidade_fiscal, 0) > 0' : ''}
      ) AS total_itens,
      (
        SELECT 1
        FROM tef_transacoes t
        WHERE t.venda_id = v.id
          AND (
            t.reversao_executada = 1
            OR LOWER(COALESCE(t.status, '')) IN ('estornado', 'estornada')
          )
        LIMIT 1
      ) AS estornada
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
        const comModo = (comPagamentos || []).map((venda) => ({
          ...venda,
          modo_fiscal_ativo: modoFiscalAtivo
        }));
        const resultado = modoFiscalAtivo
          ? comModo
            .filter((venda) => resolverVendaFiscal(venda, venda.pagamentos))
            .map((venda) => aplicarVisaoFiscalVenda(venda, venda.pagamentos))
          : comModo;
        res.json(resultado);
      });
    });
  });
});

// REC-01 — lista somente leitura. Registrar antes de /:id.
router.get('/recuperacao/interrompidas', async (req, res) => {
  try {
    const { listarVendasInterrompidas } = require('../services/vendas/vendaRecuperacaoConsulta');
    const { isMultiCaixaAtivo } = require('../utils/multiCaixa');
    req.multiCaixaAtivo = isMultiCaixaAtivo();
    const resultado = await listarVendasInterrompidas(db, req);
    res.setHeader('Cache-Control', 'no-store');
    return res.json(resultado);
  } catch (error) {
    const status = Number(error.status) || 500;
    return res.status(status).json({
      sucesso: false,
      somente_leitura: true,
      codigo: error.codigo || 'RECUPERACAO_CONSULTA_FALHOU',
      error: error.message || 'Falha ao consultar vendas interrompidas.'
    });
  }
});

router.post('/:id/recuperacao/cancelar-sem-captura', async (req, res) => {
  try {
    const { cancelarVendaInterrompidaSemCaptura } = require('../services/vendas/vendaRecuperacaoComercial');
    let liberarTrava = null;
    try {
      const tefManager = require('../services/tef/TefManager');
      if (tefManager && typeof tefManager.liberarTravaAposTentativaSemEfeito === 'function') {
        liberarTrava = (id) => tefManager.liberarTravaAposTentativaSemEfeito(id);
      }
    } catch (_) { /* trava em memória segue no próximo boot se o status já for nao_realizada */ }
    const resultado = await cancelarVendaInterrompidaSemCaptura(db, {
      vendaId: Number(req.params.id),
      operadorId: Number(req.user?.id || req.user?.usuario_id || 0),
      liberarTrava
    });
    return res.status(resultado.statusHttp || 200).json(resultado);
  } catch (error) {
    return res.status(500).json({
      sucesso: false,
      nova_cobranca: false,
      codigo: 'CANCELAMENTO_REVERTIDO',
      error: error.message
    });
  }
});

router.post('/:id/recuperacao/finalizar-comercial', async (req, res) => {
  try {
    const { finalizarRecuperacaoComercial } = require('../services/vendas/vendaRecuperacaoComercial');
    const resultado = await finalizarRecuperacaoComercial(db, {
      vendaId: Number(req.params.id),
      operadorId: Number(req.user?.id || req.user?.usuario_id || 0)
    });
    return res.status(resultado.statusHttp || 200).json(resultado);
  } catch (error) {
    return res.status(500).json({
      sucesso: false,
      nova_cobranca: false,
      fiscal_executada: false,
      codigo: 'FINALIZACAO_REVERTIDA',
      error: error.message
    });
  }
});

// Buscar venda por ID
router.get('/:id', async (req, res) => {
  const { id } = req.params;
  let modoFiscalAtivo;
  try {
    modoFiscalAtivo = await obterModoFiscalGlobal();
  } catch (error) {
    console.error('Erro ao confirmar o F12 global nos detalhes da venda:', error);
    return res.status(503).json({ error: 'Não foi possível confirmar o estado global do F12.' });
  }

  db.get(`
    SELECT
      v.*,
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
      nfe.protocolo AS nfe_protocolo,
      (
        SELECT 1
        FROM tef_transacoes t
        WHERE t.venda_id = v.id
          AND (
            t.reversao_executada = 1
            OR LOWER(COALESCE(t.status, '')) IN ('estornado', 'estornada')
          )
        LIMIT 1
      ) AS estornada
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
      SELECT vi.*, COALESCE(p.nome, 'Produto excluído') as produto_nome, p.codigo as produto_codigo, p.unidade
      FROM vendas_itens vi
      LEFT JOIN produtos p ON vi.produto_id = p.id
      WHERE vi.venda_id = ?
    `, [id], (err, itens) => {
      if (err) {
        res.status(500).json({ error: err.message });
        return;
      }
      // Visão comercial: todos os itens originais (não filtrar pela NF-e).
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
          const pagamentosApi = (pagamentos || []).map(mapearPagamentoRespostaApi);
          if (modoFiscalAtivo && !resolverVendaFiscal(venda, pagamentosApi)) {
            return res.status(404).json({ error: `Venda #${id} não encontrada.` });
          }
          db.all(
            `SELECT * FROM vendas_devolucoes WHERE venda_id = ? ORDER BY id`,
            [id],
            (devErr, devolucoes) => {
              if (devErr) return res.status(500).json({ error: devErr.message });
          anexarClassificacaoFiscalNfce([venda], (classErr, classificadas) => {
            if (classErr) {
              res.status(500).json({ error: classErr.message });
              return;
            }
            const vendaResposta = modoFiscalAtivo
              ? aplicarVisaoFiscalVenda(classificadas[0], pagamentosApi)
              : { ...classificadas[0], modo_fiscal_ativo: false };
            const itensResposta = modoFiscalAtivo
              ? itens.map(aplicarVisaoFiscalItem).filter(Boolean)
              : itens;
            const devolucoesResposta = modoFiscalAtivo
              ? (devolucoes || [])
                .filter((d) => Number(d.quantidade_fiscal || 0) > 0)
                .map((d) => ({
                  id: d.id,
                  venda_id: d.venda_id,
                  venda_item_id: d.venda_item_id,
                  produto_id: d.produto_id,
                  quantidade: Number(d.quantidade_fiscal || 0),
                  valor_devolvido: Number(d.valor_unitario || 0) * Number(d.quantidade_fiscal || 0)
                }))
              : devolucoes || [];
            res.json({
              ...vendaResposta,
              itens: itensResposta,
              pagamentos: modoFiscalAtivo
                ? pagamentosApi.filter(ehPagamentoFiscal)
                : pagamentosApi,
              devolucoes: devolucoesResposta
            });
          });
            }
          );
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

// Buscar detalhes completos da venda para emissão de NFC-e
router.get('/:id/detalhes', async (req, res) => {
  const vendaId = req.params.id;
  let modoFiscalAtivo;
  try {
    modoFiscalAtivo = await obterModoFiscalGlobal();
  } catch (error) {
    console.error('Erro ao confirmar o F12 global nos detalhes completos:', error);
    return res.status(503).json({ error: 'Não foi possível confirmar o estado global do F12.' });
  }

  db.get(`
    SELECT v.*, c.nome as cliente_nome
    FROM vendas v
    LEFT JOIN clientes c ON c.id = v.cliente_id
    WHERE v.id = ?
  `, [vendaId], (err, venda) => {
    if (err) return res.status(500).json({ error: err.message });

    if (!venda) {
      return res.status(404).json({ error: 'Venda não encontrada' });
    }

    db.all(`
      SELECT vi.*, COALESCE(p.nome, 'Produto excluído') as produto_nome
      FROM vendas_itens vi
      LEFT JOIN produtos p ON p.id = vi.produto_id
      WHERE vi.venda_id = ?
    `, [vendaId], (errItens, itens) => {
      if (errItens) return res.status(500).json({ error: errItens.message });

      anexarPagamentosNasVendas([venda], (pagErr, rows) => {
        if (pagErr) return res.status(500).json({ error: pagErr.message });
        const pagamentos = rows[0].pagamentos || [];
        if (modoFiscalAtivo && !resolverVendaFiscal(venda, pagamentos)) {
          return res.status(404).json({ error: 'Venda não encontrada' });
        }

        res.json({
          venda: modoFiscalAtivo
            ? aplicarVisaoFiscalVenda(venda, pagamentos)
            : { ...venda, modo_fiscal_ativo: false },
          itens: modoFiscalAtivo
            ? itens.map(aplicarVisaoFiscalItem).filter(Boolean)
            : itens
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

// SEQ-02-S2-COR-03 — entrada explícita de persistência sequencial (stamp server-side).
router.post(
  '/aguardando-tef-sequencial',
  validarCaixaSeOrigemPdv,
  persistirAguardandoTefSequencial
);

router.post(
  '/:id/recompor-composicao-sequencial',
  validarCaixaSeOrigemPdv,
  recomporComposicaoFiscalSequencial
);

// Confirma venda aguardando_pagamento com TEF já aprovado (sem nova cobrança).
router.post('/:id/confirmar-tef', validarCaixaSeOrigemPdv, confirmarPagamentoTef);

// Recusa confirmada ou encerramento administrativo sem TEF/pagamento (preserva evidências TEF).
router.post('/:id/cancelar-aguardando-tef', validarCaixaSeOrigemPdv, cancelarAguardandoPorRecusa);

// Libera forma/tentativa TEF sem cancelar a venda (após cancelamento/recusa confirmados).
router.post('/:id/liberar-forma-tef', validarCaixaSeOrigemPdv, liberarFormaPagamentoTef);

router.get('/:id/pagamento-nao-fiscal', async (req, res) => {
  let modoFiscalAtivo;
  try {
    modoFiscalAtivo = await obterModoFiscalGlobal();
  } catch (error) {
    console.error('Erro ao confirmar o F12 no pagamento não fiscal:', error);
    return res.status(503).json({ error: 'Não foi possível confirmar o estado global do F12.' });
  }
  if (modoFiscalAtivo) {
    const vendaId = Number(req.params.id);
    if (!Number.isFinite(vendaId) || vendaId <= 0) {
      return res.status(400).json({ error: 'ID de venda inválido.' });
    }
    try {
      const venda = await carregarStatusPagamentoVenda(vendaId);
      if (!venda) {
        return res.status(404).json({ error: 'Venda não encontrada.' });
      }
      if (!permiteRecebimentoBComF12(venda, venda.recebido_nao_fiscal)) {
        return res.status(403).json({
          error: 'Pagamentos não fiscais não estão disponíveis no modo fiscal.'
        });
      }
    } catch (error) {
      console.error('Erro ao liberar consulta de pagamento não fiscal no F12:', error);
      return res.status(500).json({ error: 'Erro ao consultar venda para pagamento não fiscal.' });
    }
  }
  return consultarPagamentoNaoFiscal(req, res);
});

router.post('/:id/pagamento-nao-fiscal', validarCaixaAberto, async (req, res) => {
  const vendaIdGate = Number(req.params.id);
  // COR-03: composição sequencial com proteção ativa não conclui via NF unitário.
  if (Number.isInteger(vendaIdGate) && vendaIdGate > 0) {
    try {
      const rowStamp = await new Promise((resolve, reject) => {
        db.get(
          'SELECT id, status, status_pagamento, idempotency_response_json FROM vendas WHERE id = ?',
          [vendaIdGate],
          (err, row) => (err ? reject(err) : resolve(row || null))
        );
      });
      if (rowStamp) {
        const bloqueio = deveBloquearFinalizacaoUnitaria(rowStamp.idempotency_response_json);
        if (bloqueio.bloqueado) {
          const statusPag = String(rowStamp.status_pagamento || '').toLowerCase();
          const statusVenda = String(rowStamp.status || '').toLowerCase();
          // Bloqueia se ainda aguarda OU se tentarem usar NF como atalho pós-estado anômalo.
          if (statusPag === 'aguardando_pagamento' || statusVenda === 'aguardando_pagamento'
            || statusPag === 'aguardando_nao_fiscal' || statusVenda === 'concluida') {
            return res.status(409).json({
              sucesso: false,
              codigo: bloqueio.codigo || CODIGO_BLOQUEIO_FINALIZACAO,
              error: bloqueio.mensagem,
              venda_id: vendaIdGate,
              composicao_sequencial: true
            });
          }
        }
      }
    } catch (errorGate) {
      console.error('COR-03: falha ao avaliar stamp no pagamento não fiscal:', errorGate);
      return res.status(500).json({ error: 'Erro ao validar composição sequencial.' });
    }
  }

  let modoFiscalAtivo;
  try {
    modoFiscalAtivo = await obterModoFiscalGlobal();
  } catch (error) {
    console.error('Erro ao confirmar o F12 no POST pagamento não fiscal:', error);
    return res.status(503).json({ error: 'Não foi possível confirmar o estado global do F12.' });
  }
  if (modoFiscalAtivo) {
    const vendaId = Number(req.params.id);
    if (!Number.isFinite(vendaId) || vendaId <= 0) {
      return res.status(400).json({ error: 'ID de venda inválido.' });
    }
    try {
      const venda = await carregarStatusPagamentoVenda(vendaId);
      if (!venda) {
        return res.status(404).json({ error: 'Venda não encontrada.' });
      }
      if (!permiteRecebimentoBComF12(venda, venda.recebido_nao_fiscal)) {
        return res.status(403).json({
          error: 'Pagamentos não fiscais não estão disponíveis no modo fiscal.'
        });
      }
      // Reabre B se build antiga marcou quitada sem receber o NF.
      if (
        String(venda.status_pagamento || '').toLowerCase() === 'quitada'
        && permiteRecebimentoBComF12(venda, venda.recebido_nao_fiscal)
      ) {
        await new Promise((resolve, reject) => {
          db.run(
            `UPDATE vendas SET status_pagamento = 'aguardando_nao_fiscal'
             WHERE id = ? AND status_pagamento = 'quitada'`,
            [vendaId],
            (err) => (err ? reject(err) : resolve())
          );
        });
      }
    } catch (error) {
      console.error('Erro ao liberar registro de pagamento não fiscal no F12:', error);
      return res.status(500).json({ error: 'Erro ao consultar venda para pagamento não fiscal.' });
    }
  }
  return registrarPagamentoNaoFiscal(req, res);
});

router.post('/:id/devolver', validarCaixaAbertoDevolucaoVenda, exigirSenhaAdmin, (req, res) => {
  const vendaId = Number(req.params.id);
  const motivo = String(req.body?.motivo || '').trim();
  const itens = Array.isArray(req.body?.itens) ? req.body.itens : [];

  devolverParcial(vendaId, motivo, itens, req, res);
});

router.get('/:id/cancelamento/avaliacao', async (req, res) => {
  try {
    const modoFiscalAtivo = await obterModoFiscalGlobal();
    if (modoFiscalAtivo) {
      const venda = await new Promise((resolve, reject) => {
        db.get(`
          SELECT v.*,
            EXISTS (
              SELECT 1 FROM venda_recebimentos vr
              WHERE vr.venda_id = v.id
                AND LOWER(TRIM(COALESCE(vr.tipo_recebimento, ''))) IN ('fiscal', 'a', 'recebimento_a')
            ) AS tem_recebimento_fiscal,
            EXISTS (
              SELECT 1 FROM venda_recebimentos vr
              WHERE vr.venda_id = v.id
                AND LOWER(TRIM(COALESCE(vr.tipo_recebimento, ''))) IN ('nao_fiscal', 'não_fiscal', 'b', 'recebimento_b')
            ) AS tem_recebimento_nao_fiscal
          FROM vendas v
          WHERE v.id = ?
        `, [Number(req.params.id)], (err, row) => (err ? reject(err) : resolve(row)));
      });
      if (!venda || !resolverVendaFiscal(venda)) {
        return res.status(404).json({ sucesso: false, mensagem: 'Venda não encontrada' });
      }
    }
    const { avaliarCancelamentoVenda } = require('../services/vendas/VendaCancelamentoAvaliacaoService');
    res.json(await avaliarCancelamentoVenda(Number(req.params.id)));
  } catch (err) {
    const status = err.code === 'F12_UNAVAILABLE' ? 503 : (err.statusCode || 500);
    res.status(status).json({ sucesso: false, mensagem: status === 503
      ? 'Não foi possível confirmar o estado global do F12.'
      : err.message });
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

router.get('/relatorio/fechamento-caixa', async (req, res) => {
  const { data_inicio, data_fim } = req.query;

  if (!data_inicio || !data_fim) {
    return res.status(400).json({ error: 'data_inicio e data_fim são obrigatórios' });
  }

  let modoFiscal;
  try {
    modoFiscal = (await obterModoFiscalGlobal()) ? '1' : '0';
  } catch (error) {
    return res.status(503).json({ error: 'Não foi possível confirmar o estado global do F12.' });
  }
  const exprValor = getExprValorVenda(modoFiscal);
  const exprValorFiscal = getExprValorVendaFiscal();

  db.all(`
    SELECT
      forma_pagamento,
      COUNT(*) as quantidade,
      SUM(${exprValor}) as total
    FROM vendas v
    WHERE ${FILTRO_VENDA_VALIDA}
      AND date(v.data_venda) BETWEEN date(?) AND date(?)
      ${isModoFiscalRelatorio(modoFiscal) ? `AND ${exprValorFiscal} > 0` : ''}
    GROUP BY forma_pagamento
    ORDER BY total DESC
  `, [data_inicio, data_fim], (err, pagamentos) => {
    if (err) {
      return res.status(500).json({ error: err.message });
    }

    const camposResumo = isModoFiscalRelatorio(modoFiscal)
      ? `COUNT(CASE WHEN ${exprValorFiscal} > 0 THEN 1 END) as quantidade_vendas,
         SUM(${exprValor}) as total_vendido,
         AVG(CASE WHEN ${exprValorFiscal} > 0 THEN ${exprValor} END) as ticket_medio`
      : `COUNT(*) as quantidade_vendas,
         SUM(${exprValor}) as total_vendido,
         SUM(desconto) as total_descontos,
         AVG(${exprValor}) as ticket_medio`;
    db.get(`
      SELECT ${camposResumo}
      FROM vendas v
      WHERE ${FILTRO_VENDA_VALIDA}
        AND date(v.data_venda) BETWEEN date(?) AND date(?)
    `, [data_inicio, data_fim], (errResumo, resumo) => {
      if (errResumo) {
        return res.status(500).json({ error: errResumo.message });
      }

      res.json({
        modo_fiscal_ativo: isModoFiscalRelatorio(modoFiscal),
        resumo: resumo || {
          quantidade_vendas: 0,
          total_vendido: 0,
          total_descontos: 0,
          ticket_medio: 0
        },
        pagamentos: pagamentos || []
      });
    });
  });
});

router.get('/relatorio/produtos-mais-vendidos', async (req, res) => {
  const { data_inicio, data_fim, limite } = req.query;

  if (!data_inicio || !data_fim) {
    return res.status(400).json({ error: 'data_inicio e data_fim são obrigatórios' });
  }

  let modoFiscal;
  try {
    modoFiscal = (await obterModoFiscalGlobal()) ? '1' : '0';
  } catch (error) {
    return res.status(503).json({ error: 'Não foi possível confirmar o estado global do F12.' });
  }
  const rawOrdenarPor = String(req.query.ordenar_por || req.query.ordenarPor || 'faturamento').trim().toLowerCase();
  const mapOrdenacao = {
    faturamento: 'total_vendido DESC',
    quantidade: 'quantidade_vendida DESC'
  };
  const ordenarPor = mapOrdenacao[rawOrdenarPor] ? rawOrdenarPor : 'faturamento';
  const orderBy = mapOrdenacao[ordenarPor];

  const exprValor = getExprValorItem(modoFiscal);
  const exprQtd = getExprQuantidadeItem(modoFiscal);
  const exprQtdFiscal = getExprQuantidadeItemFiscal();
  const exprQtdNaoFiscal = getExprQuantidadeItemNaoFiscal();
  const exprValorFiscal = getExprValorItem('1');
  const exprValorNaoFiscal = getExprValorItemNaoFiscal();
  const filtroItens = getFiltroItensFiscal(modoFiscal);
  const limit = Math.min(Math.max(parseInt(limite, 10) || 100, 1), 500);

  const camposFiscais = isModoFiscalRelatorio(modoFiscal)
    ? `SUM(${exprQtdFiscal}) as quantidade_fiscal,
       SUM(${exprValorFiscal}) as total_vendido_fiscal`
    : `SUM(${exprQtdFiscal}) as quantidade_fiscal,
       SUM(${exprQtdNaoFiscal}) as quantidade_nao_fiscal,
       SUM(${exprValorFiscal}) as total_vendido_fiscal,
       SUM(${exprValorNaoFiscal}) as total_vendido_nao_fiscal`;
  db.all(`
    SELECT
      p.id,
      p.codigo,
      p.nome,
      p.unidade,
      SUM(${exprQtd}) as quantidade_vendida,
      ${camposFiscais},
      SUM(${exprValor}) as total_vendido,
      CASE
        WHEN SUM(${exprQtd}) > 0 THEN SUM(${exprValor}) / SUM(${exprQtd})
        ELSE AVG(vi.preco_unitario)
      END as preco_medio
    FROM vendas v
    INNER JOIN vendas_itens vi ON v.id = vi.venda_id
    INNER JOIN produtos p ON vi.produto_id = p.id
    WHERE ${FILTRO_VENDA_VALIDA}
      AND date(v.data_venda) BETWEEN date(?) AND date(?)
      ${filtroItens}
    GROUP BY p.id
    HAVING quantidade_vendida > 0
    ORDER BY ${orderBy}
    LIMIT ?
  `, [data_inicio, data_fim, limit], (err, produtos) => {
    if (err) {
      return res.status(500).json({ error: err.message });
    }

    res.json({
      modo_fiscal_ativo: isModoFiscalRelatorio(modoFiscal),
      ordenar_por: ordenarPor,
      produtos: produtos || []
    });
  });
});

router.get('/relatorio/periodo', async (req, res) => {
  const { data_inicio, data_fim } = req.query;
  let modoFiscal;
  try {
    modoFiscal = (await obterModoFiscalGlobal()) ? '1' : '0';
  } catch (error) {
    return res.status(503).json({ error: 'Não foi possível confirmar o estado global do F12.' });
  }
  const exprValor = getExprValorVenda(modoFiscal);
  const exprValorFiscal = getExprValorVendaFiscal();

  db.all(`
    SELECT
      DATE(v.data_venda) as data,
      ${isModoFiscalRelatorio(modoFiscal)
        ? `COUNT(CASE WHEN ${exprValorFiscal} > 0 THEN 1 END)`
        : 'COUNT(*)'} as total_vendas,
      SUM(${exprValor}) as valor_total,
      AVG(${exprValor}) as valor_medio,
      SUM(CASE WHEN v.cliente_id IS NOT NULL THEN 1 ELSE 0 END) as vendas_com_cliente
    FROM vendas v
    WHERE ${FILTRO_VENDA_VALIDA}
      AND date(v.data_venda) BETWEEN date(?) AND date(?)
      ${isModoFiscalRelatorio(modoFiscal) ? `AND ${exprValorFiscal} > 0` : ''}
    GROUP BY DATE(v.data_venda)
    ORDER BY data DESC
  `, [data_inicio, data_fim], (err, rows) => {
    if (err) {
      res.status(500).json({ error: err.message });
      return;
    }
    res.json({
      modo_fiscal_ativo: isModoFiscalRelatorio(modoFiscal),
      dias: rows || []
    });
  });
});

router.get('/relatorio/fiscal', async (req, res) => {
  try {
    const modoFiscalGlobal = await obterModoFiscalGlobal();
    const tipo = req.query.tipo || req.query.relatorio || 'A';
    const dataInicio = req.query.data_inicio || req.query.dataInicio || req.query.inicio;
    const dataFim = req.query.data_fim || req.query.dataFim || req.query.fim;

    const resultado = await gerarRelatorioFiscal({
      tipo,
      modoFiscalGlobal,
      dataInicio,
      dataFim,
      empresa_id: req.query.empresa_id ?? req.query.empresa ?? req.user?.empresa_id ?? null,
      company_id: req.query.company_id ?? req.query.company ?? null,
      tenant_id: req.query.tenant_id ?? req.query.tenant ?? null
    });

    if (modoFiscalGlobal) {
      const vendasFiscais = (resultado.vendas || []).map((venda) => {
        const fiscal = { ...venda };
        delete fiscal.valor_nao_fiscal;
        delete fiscal.total_vendido_nao_fiscal;
        delete fiscal.quantidade_nao_fiscal;
        return fiscal;
      });
      resultado.tipo = 'A';
      resultado.vendas = vendasFiscais;
      if (resultado.resumo && typeof resultado.resumo === 'object') {
        delete resultado.resumo.valor_nao_fiscal;
        delete resultado.resumo.total_vendido_nao_fiscal;
        delete resultado.resumo.quantidade_nao_fiscal;
        delete resultado.resumo.total_descontos;
      }
    }
    res.json(resultado);
  } catch (error) {
    if (error && error.message && error.message.includes('F12')) {
      return res.status(503).json({ success: false, error: 'Não foi possível confirmar o estado global do F12.' });
    }
    res.status(400).json({ success: false, error: error.message || 'Erro ao gerar relatório fiscal' });
  }
});

/** RC5 — NF-e Devolução de Venda */
router.get('/:id/nfe-devolucao/preparar', async (req, res) => {
  try {
    const prep = await prepararNfeDevolucaoVenda(Number(req.params.id));
    res.json({ success: true, ...prep });
  } catch (error) {
    res.status(error.statusCode || 500).json({
      success: false,
      error: error.message,
      code: error.code || null
    });
  }
});

router.get('/:id/nfe-devolucao/historico', async (req, res) => {
  try {
    const historico = await listarHistoricoDevolucaoVenda(Number(req.params.id));
    res.json({ success: true, ...historico });
  } catch (error) {
    res.status(error.statusCode || 500).json({ success: false, error: error.message });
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
