const express = require('express');
const router = express.Router();
const tefService = require('../services/tef');
const tefConfiguracaoRoutes = require('./tefConfiguracao');
const tefConciliacaoRoutes = require('./tefConciliacao');
const db = require('../database');
const sdkDetector = require('../services/tef/sdkDetector');
const tefConciliacaoService = require('../services/tef/tefConciliacaoService');
const tefDiagnosticoService = require('../services/tef/tefDiagnosticoService');
const tefEvents = require('../services/tef/tefEvents');
const tefContrato = require('../services/tef/tefContrato');
const { avaliarLiberacaoNovaTentativa } = require('../services/vendas/vendaReconciliacaoInterrompida');
const { verificarToken } = require('../middleware/auth');
const { exigirPermissaoOuSenhaAdmin } = require('../middleware/exigirPermissaoOuSenhaAdmin');
const tefConfigService = require('../services/tef/tefConfigService');
const tefFluxoPagamento = require('../services/tef/tefFluxoPagamento');
const configService = require('../services/configuracaoService');
const { gravarAuditoria } = require('../services/auditoria');
const {
  classificarSituacaoFiscalDaVenda
} = require('../services/fechamento-fiscal/NfceSituacaoFiscalService');

router.use(tefConfiguracaoRoutes);
router.use(tefConciliacaoRoutes);

const autorizarCancelamentoTef = exigirPermissaoOuSenhaAdmin('cancelar_tef', {
  onDecision: ({ req, permitido, motivo }) => {
    const transacaoId = Number(req.body?.transacao_id);
    return gravarAuditoria({
      usuario_id: req.user?.id || req.user?.usuario_id || null,
      usuario_nome: req.user?.username || req.user?.nome || null,
      modulo: 'tef',
      acao: 'autorizar_cancelamento',
      referencia_tipo: 'tef_transacao',
      referencia_id: Number.isSafeInteger(transacaoId) && transacaoId > 0 ? transacaoId : null,
      detalhes: {
        permissao: 'cancelar_tef',
        resultado: permitido
          ? 'PERMITIDO'
          : motivo?.startsWith('ERRO_') ? 'FALHA_VALIDACAO' : 'NEGADO',
        motivo,
        ip: req.ip || null
      },
      ip_requisicao: req.ip || null
    });
  }
});

const autorizarReconciliacaoInexistente = exigirPermissaoOuSenhaAdmin(
  'reconciliar_tef_inexistente',
  {
    onDecision: ({ req, permitido, motivo }) => gravarAuditoria({
      usuario_id: req.user?.id || req.user?.usuario_id || null,
      usuario_nome: req.user?.username || req.user?.nome || null,
      modulo: 'tef',
      acao: 'autorizar_reconciliacao_inexistente',
      referencia_tipo: 'tef_transacao',
      referencia_id: Number.isSafeInteger(Number(req.params?.id)) ? Number(req.params.id) : null,
      detalhes: {
        permissao: 'reconciliar_tef_inexistente',
        resultado: permitido ? 'PERMITIDO' : 'NEGADO',
        motivo,
        ip: req.ip || null
      },
      ip_requisicao: req.ip || null
    })
  }
);

/** Estado TEF para o PDV (operador autenticado, sem dados sensíveis). */
router.get('/fluxo-pdv', verificarToken, async (req, res) => {
  try {
    const tefConfig = await tefConfigService.obterConfiguracao();
    const tefHabilitado = tefFluxoPagamento.parseTefHabilitado(tefConfig.tefHabilitado);
    res.json({
      tefHabilitado,
      pixHabilitado: tefFluxoPagamento.parseTefHabilitado(tefConfig.pix),
      modoConfirmacaoFiscal: configService.getModoConfirmacaoFiscal()
    });
    // NÃO aquecer aqui: no Electron o backend compartilha o event loop com o PDV.
    // setImmediate + PowerShell/execSync (~0,6–2s) congelava a tela de Recebimento
    // logo após abrir. O aquecimento fica em POST /tef/aquecer-deteccao (boot do PDV).
  } catch (error) {
    console.error('Erro ao consultar fluxo TEF do PDV:', error);
    res.status(500).json({ error: 'Erro ao consultar configuração TEF do PDV.' });
  }
});

/** Pré-aquece só detecção Destaxa (sem TX/NativeHost financeiro). */
router.post('/aquecer-deteccao', verificarToken, async (req, res) => {
  try {
    const tefConfig = await tefConfigService.obterConfiguracao();
    if (!tefFluxoPagamento.parseTefHabilitado(tefConfig.tefHabilitado)) {
      return res.json({ ok: true, aquecido: false, motivo: 'tef_desabilitado' });
    }
    const sdkDetector = require('../services/tef/sdkDetector');
    // Async/Worker: PowerShell sync no handler travava o Electron a cada 45s.
    const resultado = await sdkDetector.aquecerDeteccaoDestaxaAsync({
      portaConfigurada: tefConfig.portaCom || null
    });
    return res.json({
      ok: resultado.ok === true,
      aquecido: resultado.ok === true,
      ms: resultado.ms,
      vspague: resultado.vspague?.executando === true,
      pinpad: resultado.gertec?.detectado === true
    });
  } catch (error) {
    console.error('Erro ao aquecer detecção TEF:', error);
    return res.status(500).json({ ok: false, error: 'Falha ao aquecer detecção TEF.' });
  }
});

router.post('/pagar', async (req, res) => {
  try {
    const tefVinculoVendaService = require('../services/tef/tefVinculoVendaService');
    const tefFiscalContextService = require('../services/tef/tefFiscalContextService');
    const {
      venda_id,
      tipo,
      valor,
      parcelas,
      idempotency_key,
      pdv_id,
      pdvId,
      terminal_id,
      terminalId,
      empresa_id,
      empresaId,
      loja_id,
      lojaId,
      confirmacao_manual_operador,
      slot_id,
      tef28_slot_id
    } = req.body;

    if (!tipo) {
      return res.status(400).json({ error: 'Tipo de pagamento TEF não informado.' });
    }

    if (!Number.isFinite(Number(valor)) || Number(valor) <= 0) {
      return res.status(400).json({ error: 'Valor TEF inválido.' });
    }

    const validacaoVenda = await tefVinculoVendaService.validarVendaIdParaPagamento(venda_id);
    if (!validacaoVenda.ok) {
      return res.status(400).json({
        sucesso: false,
        codigo: validacaoVenda.codigo,
        error: validacaoVenda.mensagem,
        estado_vinculo: validacaoVenda.estadoVinculo
      });
    }

    const autorizacaoFiscal = await tefFiscalContextService.autorizarPagamentoFiscal({
      vendaId: validacaoVenda.venda_id,
      valor: Number(valor),
      tipo,
      idempotencyKey: idempotency_key,
      db,
      autorizar: (contextoFiscal) => tefService.iniciarPagamento({
        venda_id: validacaoVenda.venda_id,
        tipo,
        valor: Number(valor),
        parcelas: Number(parcelas || 1),
        idempotency_key: idempotency_key || null,
        contextoFiscal,
        // MRT-02: identidade PDV = terminais.id (nunca hostname/MAC)
        pdv_id: pdv_id ?? pdvId ?? terminal_id ?? terminalId ?? req.terminalId ?? null,
        empresa_id: empresa_id ?? empresaId ?? null,
        loja_id: loja_id ?? lojaId ?? null,
        // TEF-28 — liberação restrita (gate global OFF): confirmação + slot tipado
        confirmacao_manual_operador: confirmacao_manual_operador === true
          || require('../services/tef/destaxa/destaxaHomologacaoDia').homologacaoDiaHabilitada(),
        slot_id: slot_id || tef28_slot_id || null,
        tef28_slot_id: tef28_slot_id || slot_id || null
      })
    });
    if (!autorizacaoFiscal.ok) {
      return res.status(403).json({
        sucesso: false,
        codigo: autorizacaoFiscal.codigo,
        error: autorizacaoFiscal.mensagem
      });
    }

    const resultado = autorizacaoFiscal.resultado;

    const transacaoId = resultado?.transacao_id || resultado?.transacaoId || resultado?.id || null;
    const metaVinculo = tefVinculoVendaService.montarMetaRespostaPagamento({
      vendaId: validacaoVenda.venda_id,
      estadoVinculo: validacaoVenda.venda_id
        ? tefVinculoVendaService.ESTADOS_VINCULO.VENDA_INFORMADA
        : tefVinculoVendaService.ESTADOS_VINCULO.PENDENTE_FINALIZACAO,
      idempotencyKey: idempotency_key || resultado?.idempotency_key || null,
      transacaoId
    });

    const resposta = {
      ...resultado,
      ...metaVinculo,
      vinculo: metaVinculo
    };

    if (resultado.codigo === 'TRANSACAO_DUPLICADA' && !resultado.aprovado && resultado.sucesso !== true) {
      return res.status(409).json(resposta);
    }

    // MRT-22 — continuidade CRT (99/COLETA/OPCAO): não é falha financeira definitiva
    if (resultado.requerContinuacao === true) {
      return res.status(202).json(resposta);
    }

    if (resultado.sucesso === false && resultado.codigo && !tefContrato.estaAprovado(resultado)) {
      const liberacao = avaliarLiberacaoNovaTentativa(resultado);
      return res.status(422).json({
        ...resposta,
        resultado_financeiro: liberacao.resultado_financeiro,
        permite_nova_tentativa: liberacao.permite_nova_tentativa === true,
        dispara_automatico: false
      });
    }

    gravarAuditoria({
      usuario_id: req.user?.id || null,
      usuario_nome: req.user?.username || req.user?.nome || null,
      modulo: 'tef',
      acao: 'iniciar_pagamento',
      referencia_tipo: 'tef_transacao',
      referencia_id: transacaoId,
      detalhes: {
        venda_id: validacaoVenda.venda_id,
        estado_vinculo: metaVinculo.estado_vinculo,
        idempotency_key: metaVinculo.idempotency_key,
        tipo,
        valor: Number(valor),
        aprovado: tefContrato.estaAprovado(resultado),
        ip: req.ip || null
      },
      ip_requisicao: req.ip || null
    }).catch((auditErr) => console.error('Erro ao gravar auditoria TEF pagar:', auditErr));

    res.json(resposta);
  } catch (error) {
    console.error('Erro TEF:', error);
    res.status(500).json({
      error: error.message || 'Erro ao processar TEF.'
    });
  }
});

/** MRT-22 — Continuidade CRT (COLETA/OPCAO). Sem TX_START / sem nova cobrança. */
router.post('/continuar', async (req, res) => {
  try {
    const {
      transacao_id,
      transacaoId,
      idempotency_key,
      venda_id,
      resposta_continuidade,
      resposta,
      acao,
      solicitadaEm
    } = req.body || {};

    const id = transacao_id ?? transacaoId;
    if (id == null || String(id).trim() === '') {
      return res.status(400).json({
        sucesso: false,
        codigo: 'TEF_CONTINUIDADE_SEM_TRANSACAO',
        error: 'transacao_id obrigatório',
        retryAllowed: false
      });
    }

    const resultado = await tefService.continuarPagamento({
      transacao_id: id,
      idempotency_key: idempotency_key || null,
      venda_id: venda_id != null ? venda_id : null,
      resposta_continuidade: resposta_continuidade ?? resposta ?? null,
      acao: acao || null,
      solicitadaEm: solicitadaEm || null
    });

    if (resultado.requerContinuacao === true) {
      return res.status(202).json(resultado);
    }

    if (resultado.inconclusivo === true) {
      return res.status(422).json({ ...resultado, retryAllowed: false });
    }

    if (resultado.sucesso === false && !tefContrato.estaAprovado(resultado)) {
      const statusHttp = resultado.codigo === 'TEF_TRANSACAO_NAO_ENCONTRADA' ? 404 : 422;
      return res.status(statusHttp).json(resultado);
    }

    gravarAuditoria({
      usuario_id: req.user?.id || null,
      usuario_nome: req.user?.username || req.user?.nome || null,
      modulo: 'tef',
      acao: 'continuar_pagamento_crt',
      referencia_tipo: 'tef_transacao',
      referencia_id: id,
      detalhes: {
        venda_id: venda_id || null,
        idempotency_key: idempotency_key || null,
        aprovado: tefContrato.estaAprovado(resultado),
        ip: req.ip || null
      },
      ip_requisicao: req.ip || null
    }).catch((auditErr) => console.error('Erro ao gravar auditoria TEF continuar:', auditErr));

    return res.json(resultado);
  } catch (error) {
    console.error('Erro TEF continuar:', error);
    res.status(500).json({
      sucesso: false,
      error: error.message || 'Erro ao continuar TEF.',
      retryAllowed: false
    });
  }
});

router.get('/transacao/:id/diagnostico-leitura', (req, res) => {
  const { responderDiagnosticoLeitura } = require('../services/tef/tefDiagnosticoLeituraTef6');
  return responderDiagnosticoLeitura(req, res);
});

router.get('/transacao/:id', (req, res) => {
  const id = Number(req.params.id);

  db.get(`
    SELECT *
    FROM tef_transacoes
    WHERE id = ?
  `, [id], (err, row) => {
    if (err) {
      return res.status(500).json({ error: err.message });
    }

    if (!row) {
      return res.status(404).json({ error: 'Transação TEF não encontrada.' });
    }

    res.json(row);
  });
});

router.get('/venda/:vendaId/comprovantes', (req, res) => {
  const vendaId = Number(req.params.vendaId);

  db.all(`
    SELECT
      id,
      venda_id,
      forma_pagamento,
      valor,
      tef_transacao_id,
      tef_nsu,
      tef_autorizacao,
      tef_bandeira,
      tef_adquirente,
      tef_comprovante_cliente,
      tef_comprovante_estabelecimento
    FROM venda_pagamentos
    WHERE venda_id = ?
      AND tef_transacao_id IS NOT NULL
  `, [vendaId], (err, rows) => {
    if (err) {
      return res.status(500).json({ error: err.message });
    }

    res.json(rows || []);
  });
});

/**
 * SEQ-02-S2-COR-02/03/04 — consulta somente leitura: TEFs + stamp sequencial.
 * Sem schema novo. Autoridade do stamp: idempotency_response_json (COR-03).
 * Isolamento: escopo JWT (empresa/unidade/terminal/sessão/operador) — COR-04.
 * Não confirma, não altera status financeiro/fiscal.
 */
router.get('/venda/:vendaId/transacoes', verificarToken, (req, res) => {
  const vendaId = Number(req.params.vendaId);
  if (!Number.isInteger(vendaId) || vendaId <= 0) {
    return res.status(400).json({ error: 'vendaId inválido.', codigo: 'VENDA_ID_INVALIDO' });
  }

  const {
    lerStampComposicaoSequencial,
    resumirConsistenciaTef
  } = require('../services/vendas/composicaoSequencialStamp');
  const {
    resolverEscopoUsuarioAutenticado,
    avaliarEscopoLeituraVenda
  } = require('../services/vendas/vendaEscopoAutorizacao');

  // COR-04: nunca usar empresa/unidade do query/body como autoridade.
  const escopoUsuario = resolverEscopoUsuarioAutenticado(req);

  db.get(
    `SELECT id, codigo, total, valor_fiscal, status, status_pagamento, tef_transacao_id,
            forma_pagamento, idempotency_response_json,
            terminal_id, caixa_sessao_id, operador_id
     FROM vendas WHERE id = ?`,
    [vendaId],
    (errVenda, vendaBase) => {
      if (errVenda) {
        return res.status(500).json({ error: errVenda.message });
      }
      if (!vendaBase) {
        return res.status(404).json({ error: 'Venda não encontrada.', codigo: 'VENDA_NAO_ENCONTRADA' });
      }

      // Colunas opcionais multiempresa (quando existirem no schema) — sem migration.
      db.all('PRAGMA table_info(vendas)', [], (errPragma, cols) => {
        if (errPragma) {
          return res.status(500).json({ error: errPragma.message });
        }
        const nomes = new Set((cols || []).map((c) => String(c.name || '')));
        const extras = [];
        if (nomes.has('empresa_id')) extras.push('empresa_id');
        if (nomes.has('unidade_id')) extras.push('unidade_id');
        if (nomes.has('filial_id')) extras.push('filial_id');

        const finalizarComVenda = (venda) => {
          const autorizacao = avaliarEscopoLeituraVenda(venda, escopoUsuario);
          if (!autorizacao.ok) {
            // Sem vazamento de TEF/NSU/stamp/status detalhado.
            return res.status(403).json({
              sucesso: false,
              codigo: autorizacao.codigo || 'VENDA_ESCOPO_NEGADO',
              error: 'Acesso negado à venda informada.'
            });
          }

          db.all(
            `SELECT id, venda_id, status, tipo, valor, parcelas, nsu, autorizacao,
                    bandeira, adquirente, criado_em, atualizado_em, idempotency_key,
                    CASE WHEN json_valid(payload_retorno) THEN json_extract(payload_retorno, '$.financialState') ELSE NULL END AS estado_financeiro
             FROM tef_transacoes
             WHERE venda_id = ?
             ORDER BY id ASC`,
            [vendaId],
            (errTx, rows) => {
              if (errTx) {
                return res.status(500).json({ error: errTx.message });
              }
              const transacoes = Array.isArray(rows) ? rows : [];
              const { classificarEstadoTransacaoSequencial } = require('../services/vendas/VendaAguardandoTefService');
              const aprovados = transacoes.filter((t) => classificarEstadoTransacaoSequencial(t) === 'aprovado');
              const statusPag = String(venda.status_pagamento || '').toLowerCase();
              const statusVenda = String(venda.status || '').toLowerCase();
              const aguardandoPagamento = statusPag === 'aguardando_pagamento'
                || statusVenda === 'aguardando_pagamento';
              const stamp = lerStampComposicaoSequencial(venda.idempotency_response_json);
              const consistencia = resumirConsistenciaTef(aprovados, venda.valor_fiscal);
              const temTefAprovadoNaoConfirmado = aguardandoPagamento
                && consistencia.quantidade_aprovados > 0;

              let estadoConfirmacao = 'desconhecido';
              if (statusPag === 'cancelada' || statusVenda === 'cancelada') {
                estadoConfirmacao = 'cancelada';
              } else if (stamp.protecao_encerrada) {
                estadoConfirmacao = 'protecao_encerrada';
              } else if (aguardandoPagamento && stamp.composicao_sequencial) {
                estadoConfirmacao = 'aguarda_confirmacao_multi_tef';
              } else if (aguardandoPagamento) {
                estadoConfirmacao = 'aguarda_confirmacao_unitaria';
              } else if (statusPag === 'quitada' || statusVenda === 'concluida') {
                estadoConfirmacao = 'confirmada';
              } else if (statusPag === 'aguardando_nao_fiscal') {
                estadoConfirmacao = 'aguarda_recebimento_b';
              }

              res.json({
                sucesso: true,
                venda_id: venda.id,
                codigo: venda.codigo,
                total: venda.total,
                valor_fiscal: venda.valor_fiscal,
                status: venda.status,
                status_pagamento: venda.status_pagamento,
                forma_pagamento: venda.forma_pagamento,
                tef_transacao_id: venda.tef_transacao_id,
                terminal_id: venda.terminal_id != null ? Number(venda.terminal_id) : null,
                caixa_sessao_id: venda.caixa_sessao_id != null ? Number(venda.caixa_sessao_id) : null,
                operador_id: venda.operador_id != null ? Number(venda.operador_id) : null,
                aguardando_pagamento: aguardandoPagamento,
                // COR-03 — autoridade server-side (não substituível por COUNT/SUM).
                composicao_sequencial: stamp.composicao_sequencial === true,
                protecao_ativa: stamp.protecao_ativa === true,
                protecao_encerrada: stamp.protecao_encerrada === true,
                contrato_recebimento: stamp.contrato_recebimento,
                composicao_sequencial_stamp_em: stamp.stamp_em,
                estado_confirmacao: estadoConfirmacao,
                quantidade_tef: transacoes.length,
                quantidade_aprovados: consistencia.quantidade_aprovados,
                soma_aprovados: consistencia.soma_aprovados,
                soma_coincide_valor_fiscal: consistencia.soma_coincide_valor_fiscal,
                tem_tef_aprovado_nao_confirmado: temTefAprovadoNaoConfirmado,
                // Heurística informativa — NÃO substitui o stamp.
                eh_multi_tef_aprovado: consistencia.eh_multi_tef_aprovado,
                transacoes,
                aprovados
              });
            }
          );
        };

        if (!extras.length) {
          return finalizarComVenda(vendaBase);
        }

        db.get(
          `SELECT ${extras.join(', ')} FROM vendas WHERE id = ?`,
          [vendaId],
          (errExtra, rowExtra) => {
            if (errExtra) {
              return res.status(500).json({ error: errExtra.message });
            }
            finalizarComVenda({ ...vendaBase, ...(rowExtra || {}) });
          }
        );
      });
    }
  );
});

router.get('/venda/:vendaId/resumo', (req, res) => {
  const vendaId = Number(req.params.vendaId);

  // Cabeçalho fiscal: 1 linha (NFC-e mais recente). TEFs vêm em lista separada
  // para vendas multi-cartão (débito+crédito etc.) não perderem o 2º NSU.
  db.get(`
    SELECT
      v.id AS venda_id,
      v.total AS venda_total,
      v.forma_pagamento AS venda_forma_pagamento,
      v.data_venda,
      v.tef_transacao_id AS venda_tef_transacao_id,

      n.numero AS nfce_numero,
      n.chave_acesso AS nfce_chave,
      n.status AS nfce_status,
      n.protocolo AS nfce_protocolo

    FROM vendas v

    LEFT JOIN nfce_notas n
      ON n.venda_id = v.id

    WHERE v.id = ?

    ORDER BY n.id DESC
    LIMIT 1
  `, [vendaId], (err, row) => {
    if (err) {
      return res.status(500).json({ error: err.message });
    }

    if (!row) {
      return res.status(404).json({ error: 'Venda não encontrada.' });
    }

    db.all(`
      SELECT
        COALESCE(vp.tef_transacao_id, tt.id) AS tef_transacao_id,
        COALESCE(vp.valor, tt.valor) AS valor,
        COALESCE(vp.forma_pagamento, tt.tipo) AS forma_pagamento,
        COALESCE(vp.tef_nsu, tt.nsu) AS tef_nsu,
        COALESCE(vp.tef_autorizacao, tt.autorizacao) AS tef_autorizacao,
        COALESCE(vp.tef_bandeira, tt.bandeira) AS tef_bandeira,
        COALESCE(vp.tef_adquirente, tt.adquirente) AS tef_adquirente,
        tt.status AS tef_status,
        tt.parcelas AS tef_parcelas
      FROM venda_pagamentos vp
      LEFT JOIN tef_transacoes tt ON tt.id = vp.tef_transacao_id
      WHERE vp.venda_id = ?
        AND vp.tef_transacao_id IS NOT NULL
      ORDER BY vp.id ASC
    `, [vendaId], (errTefs, tefsPag) => {
      if (errTefs) {
        return res.status(500).json({ error: errTefs.message });
      }

      const finalizar = (tefs) => {
        const lista = Array.isArray(tefs) ? tefs : [];
        const primeiro = lista[0] || null;
        classificarSituacaoFiscalDaVenda(db, vendaId)
          .then((fiscal) => {
            res.json({
              venda_id: row.venda_id,
              venda_total: row.venda_total,
              venda_forma_pagamento: row.venda_forma_pagamento,
              data_venda: row.data_venda,
              nfce_numero: row.nfce_numero,
              nfce_chave: row.nfce_chave,
              nfce_status: row.nfce_status,
              nfce_protocolo: row.nfce_protocolo,
              // Compat: campos flat = 1º TEF (telas antigas).
              tef_transacao_id: primeiro ? primeiro.tef_transacao_id : null,
              tef_nsu: primeiro ? primeiro.tef_nsu : null,
              tef_autorizacao: primeiro ? primeiro.tef_autorizacao : null,
              tef_bandeira: primeiro ? primeiro.tef_bandeira : null,
              tef_adquirente: primeiro ? primeiro.tef_adquirente : null,
              tefs: lista,
              tef_quantidade: lista.length,
              nfce_situacao_fiscal: fiscal.situacao,
              nfce_documentada: fiscal.documentada,
              nfce_exige_recuperacao: fiscal.exige_recuperacao,
              nfce_classificacao_motivo: fiscal.motivo,
              nfce_cstats: fiscal.cstats
            });
          })
          .catch((classErr) => res.status(500).json({ error: classErr.message }));
      };

      if (tefsPag && tefsPag.length > 0) {
        return finalizar(tefsPag);
      }

      // Fallback: venda.tef_transacao_id / tef_transacoes sem espelho em pagamentos.
      db.all(`
        SELECT
          tt.id AS tef_transacao_id,
          tt.valor AS valor,
          tt.tipo AS forma_pagamento,
          tt.nsu AS tef_nsu,
          tt.autorizacao AS tef_autorizacao,
          tt.bandeira AS tef_bandeira,
          tt.adquirente AS tef_adquirente,
          tt.status AS tef_status,
          tt.parcelas AS tef_parcelas
        FROM tef_transacoes tt
        WHERE tt.venda_id = ?
          AND LOWER(COALESCE(tt.status, '')) IN ('aprovado', 'confirmado', 'autorizado')
        ORDER BY tt.id ASC
      `, [vendaId], (errFb, tefsFb) => {
        if (errFb) {
          return res.status(500).json({ error: errFb.message });
        }
        if (tefsFb && tefsFb.length > 0) {
          return finalizar(tefsFb);
        }
        if (row.venda_tef_transacao_id) {
          return db.get(`
            SELECT
              tt.id AS tef_transacao_id,
              tt.valor AS valor,
              tt.tipo AS forma_pagamento,
              tt.nsu AS tef_nsu,
              tt.autorizacao AS tef_autorizacao,
              tt.bandeira AS tef_bandeira,
              tt.adquirente AS tef_adquirente,
              tt.status AS tef_status,
              tt.parcelas AS tef_parcelas
            FROM tef_transacoes tt
            WHERE tt.id = ?
          `, [row.venda_tef_transacao_id], (errOne, one) => {
            if (errOne) {
              return res.status(500).json({ error: errOne.message });
            }
            finalizar(one ? [one] : []);
          });
        }
        return finalizar([]);
      });
    });
  });
});

/**
 * TEF-25 — EST PDV (gate backend obrigatório; mock UI sem DLL).
 */
router.get('/estorno/status', verificarToken, async (req, res) => {
  try {
    const {
      statusBloqueioPdv,
      montarStatusEstornoPdvCompleto
    } = require('../services/tef/destaxa/destaxaEstPdvService');
    const { inspecionarEstadoGatesTef27 } = require('../services/tef/destaxa/destaxaHomologacaoTef27Permit');
    const { inspecionarSessaoTef28 } = require('../services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
    const base = typeof montarStatusEstornoPdvCompleto === 'function'
      ? await montarStatusEstornoPdvCompleto({
        venda_id: req.query?.venda_id,
        tef_transacao_id: req.query?.tef_transacao_id
      })
      : statusBloqueioPdv({
        venda_id: req.query?.venda_id,
        tef_transacao_id: req.query?.tef_transacao_id
      });
    res.json({
      ...base,
      tef27: inspecionarEstadoGatesTef27(),
      tef28: inspecionarSessaoTef28()
    });
  } catch (error) {
    res.status(500).json({ sucesso: false, error: error.message });
  }
});

/**
 * TEF-33/34 — diagnóstico driver EST (STATUS + LOAD opcional; sem TX_START/EST).
 */
router.get('/homologacao-tef28/driver-est/diagnostico', verificarToken, async (req, res) => {
  try {
    const {
      diagnosticarDisponibilidadeDriverEstTef28
    } = require('../services/tef/destaxa/destaxaEstPdvService');
    const diag = await diagnosticarDisponibilidadeDriverEstTef28({
      tef_transacao_id: req.query?.tef_transacao_id ?? null,
      permitirLoadDiagnostico: String(req.query?.load || '1') !== '0',
      sincronizarHostSeguranca: String(req.query?.sync_security || '1') !== '0'
    });
    res.json({
      sucesso: diag.driverProntoParaEst === true,
      ...diag,
      dll_chamada_financeira: false,
      est_executado: false,
      crt_chamada: false,
      permit_consumido: false,
      tx_start_enviado: false
    });
  } catch (error) {
    res.status(500).json({
      sucesso: false,
      error: error.message,
      dll_chamada_financeira: false,
      est_executado: false,
      crt_chamada: false,
      permit_consumido: false
    });
  }
});

/**
 * Libera lease de terminal após pagamento já confirmado no banco
 * (ex.: CRT com continuidade 99 que ficou MARCAR_INCONCLUSIVO).
 * Não executa CRT/EST/DLL. Exige venda+transação aprovadas correlacionadas.
 */
router.post('/terminal/liberar-lease-pos-pagamento', autorizarCancelamentoTef, async (req, res) => {
  try {
    const {
      obterTerminalAllocatorExistente,
      RELEASE_REASONS
    } = require('../services/tef/terminalAllocator');
    const repository = require('../services/tef/tefRepository');
    const leaseId = String(req.body?.lease_id || req.body?.leaseId || '').trim();
    const tefTransacaoId = Number(req.body?.tef_transacao_id || req.body?.transacao_id);
    const vendaIdBody = req.body?.venda_id != null ? Number(req.body.venda_id) : null;

    if (!leaseId || !Number.isSafeInteger(tefTransacaoId) || tefTransacaoId <= 0) {
      return res.status(400).json({
        ok: false,
        codigo: 'TEF_LEASE_LIBERACAO_PARAMETRO',
        mensagem: 'Informe lease_id e tef_transacao_id válidos.',
        dll_chamada: false
      });
    }

    const transacao = await new Promise((resolve, reject) => {
      db.get('SELECT id, venda_id, status, tipo, valor FROM tef_transacoes WHERE id = ?',
        [tefTransacaoId],
        (err, row) => (err ? reject(err) : resolve(row || null)));
    });
    if (!transacao) {
      return res.status(404).json({
        ok: false,
        codigo: 'TEF_TRANSACAO_NAO_ENCONTRADA',
        dll_chamada: false
      });
    }
    const status = String(transacao.status || '').toLowerCase();
    if (status !== 'aprovado' && status !== 'negado' && status !== 'cancelado') {
      return res.status(409).json({
        ok: false,
        codigo: 'TEF_LEASE_LIBERACAO_STATUS_INVALIDO',
        mensagem: `Transação ${tefTransacaoId} status=${transacao.status} — só libera com desfecho confirmado.`,
        dll_chamada: false
      });
    }
    const vendaId = vendaIdBody != null ? vendaIdBody : Number(transacao.venda_id);
    if (!Number.isSafeInteger(vendaId) || vendaId <= 0) {
      return res.status(409).json({
        ok: false,
        codigo: 'TEF_LEASE_LIBERACAO_SEM_VENDA',
        mensagem: 'Liberação exige venda_id correlacionada.',
        dll_chamada: false
      });
    }
    if (transacao.venda_id != null && Number(transacao.venda_id) !== vendaId) {
      return res.status(409).json({
        ok: false,
        codigo: 'TEF_LEASE_LIBERACAO_VENDA_DIVERGENTE',
        dll_chamada: false
      });
    }

    const allocator = obterTerminalAllocatorExistente();
    if (!allocator) {
      return res.status(503).json({
        ok: false,
        codigo: 'TEF_ALLOCATOR_AUSENTE',
        mensagem: 'Allocator ainda não inicializado neste processo.',
        dll_chamada: false
      });
    }
    const lease = allocator.obterLease(leaseId);
    if (!lease) {
      return res.json({
        ok: true,
        idempotente: true,
        codigo: 'TEF_LEASE_NAO_ENCONTRADO',
        mensagem: 'Lease não está na memória deste processo (já liberado ou reinício).',
        dll_chamada: false
      });
    }
    if (lease.liberado) {
      return res.json({
        ok: true,
        idempotente: true,
        codigo: 'TEF_LEASE_JA_LIBERADO',
        dll_chamada: false
      });
    }

    const aprovado = status === 'aprovado';
    const out = allocator.liberarAposReconciliacao(
      leaseId,
      aprovado ? RELEASE_REASONS.SUCESSO_CONFIRMADO : RELEASE_REASONS.FALHA_CONFIRMADA,
      {
        verificada: true,
        runtimeVerificado: true,
        vendaId,
        tefTransacaoId,
        resultado: aprovado ? 'PAYMENT_CONFIRMED_LINKED' : 'CONFIRMED_DENIED'
      }
    );

    try {
      repository.registrarLog(
        tefTransacaoId,
        'MRT06_LEASE',
        'Lease liberado via POST /tef/terminal/liberar-lease-pos-pagamento',
        { leaseId, vendaId, aplicado: out, operador: req.user?.username || null }
      );
    } catch (_) { /* best-effort */ }

    gravarAuditoria({
      usuario_id: req.user?.id || req.user?.usuario_id || null,
      usuario_nome: req.user?.username || req.user?.nome || null,
      modulo: 'tef',
      acao: 'liberar_lease_pos_pagamento',
      referencia_tipo: 'tef_transacao',
      referencia_id: tefTransacaoId,
      detalhes: { ok: out.ok === true, leaseId, vendaId, codigo: out.codigo || null },
      ip_requisicao: req.ip || null
    }).catch(() => {});

    return res.status(out.ok ? 200 : 409).json({
      ok: out.ok === true,
      ...out,
      leaseId,
      tef_transacao_id: tefTransacaoId,
      venda_id: vendaId,
      dll_chamada: false,
      transactionAttempted: false
    });
  } catch (error) {
    return res.status(500).json({
      ok: false,
      codigo: 'TEF_LEASE_LIBERACAO_ERRO',
      mensagem: error.message,
      dll_chamada: false
    });
  }
});

router.get('/homologacao-tef28/estado-runtime-readonly', verificarToken, (req, res) => {
  const capturadoEm = new Date().toISOString();
  try {
    const {
      clienteCompartilhadoExistente
    } = require('../services/tef/destaxa/DestaxaNativeHostClient');
    const allocatorModule = require('../services/tef/terminalAllocator');
    const {
      obterSnapshotTef28ReadOnly
    } = require('../services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
    const cliente = clienteCompartilhadoExistente();
    const host = cliente && typeof cliente.obterSnapshotReadOnly === 'function'
      ? cliente.obterSnapshotReadOnly()
      : null;
    const allocator = allocatorModule.obterTerminalAllocatorExistente();
    const allocatorSnapshot = allocator
      && typeof allocator.obterSnapshotLeasesReadOnly === 'function'
      ? allocator.obterSnapshotLeasesReadOnly()
      : null;
    const runtimeKey = allocatorModule.ISOLATION_POLICIES.destaxa.runtimeKey;
    const runtimeAcessivel = Boolean(
      host
      && host.conectado === true
      && allocatorSnapshot
      && Array.isArray(allocatorSnapshot.leases)
    );
    const leasesDestaxa = runtimeAcessivel
      ? allocatorSnapshot.leases.filter((lease) =>
        lease.runtimeKey === runtimeKey && lease.provedor === 'destaxa' && !lease.liberado)
      : [];
    const lease = leasesDestaxa[0] || null;
    const snapshotTef28 = obterSnapshotTef28ReadOnly({
      runtimeAcessivel,
      agoraMs: Date.parse(capturadoEm)
    });

    res.json({
      sucesso: true,
      readOnly: true,
      runtimeAcessivel,
      capturadoEm,
      nativeHost: {
        status: host ? host.status : 'NOT_VERIFIABLE',
        estado: host ? host.estado : null,
        pid: host ? host.pid : null,
        pronto: host ? host.pronto : false,
        clienteInicializado: Boolean(cliente),
        conectado: host ? host.conectado : null,
        securityBootstrapState: host ? host.securityBootstrapState : null,
        operacaoEmVoo: host ? host.operacaoEmVoo : false
      },
      lease: {
        status: runtimeAcessivel ? (lease ? 'ACTIVE' : 'NOT_FOUND') : 'NOT_VERIFIABLE',
        runtimeKey,
        lease: lease ? {
          leaseId: lease.leaseId,
          terminalTefId: lease.terminalTefId,
          adquiridoEm: lease.adquiridoEm,
          expiraEm: lease.expiraEm,
          expirado: lease.expirado,
          resultadoFinanceiroInconclusivo: lease.resultadoFinanceiroInconclusivo
        } : null
      },
      tef28Status: snapshotTef28.status,
      ledgerStatus: snapshotTef28.ledgerStatus,
      ledgerAtualizadoEm: snapshotTef28.ledgerAtualizadoEm,
      sessao: snapshotTef28.sessao,
      slotPix: snapshotTef28.slotPix,
      gates: snapshotTef28.gates,
      erro: runtimeAcessivel ? null : 'TEF_RUNTIME_NOT_ACCESSIBLE'
    });
  } catch (error) {
    res.status(500).json({
      sucesso: false,
      readOnly: true,
      runtimeAcessivel: false,
      capturadoEm,
      codigo: error.codigo || error.code || 'TEF_RUNTIME_SNAPSHOT_FAILED',
      error: error.message,
      nativeHost: { status: 'NOT_VERIFIABLE', estado: null, pid: null, pronto: false },
      lease: { status: 'NOT_VERIFIABLE', lease: null },
      tef28Status: 'NOT_VERIFIABLE',
      ledgerStatus: 'NOT_VERIFIABLE',
      ledgerAtualizadoEm: null,
      sessao: { status: 'NOT_VERIFIABLE', ativa: null },
      slotPix: { status: 'NOT_VERIFIABLE', slotId: 'TEF27-PIX', estado: null, vendaId: null },
      gates: { status: 'NOT_VERIFIABLE', global: null, sessao: null },
      erro: error.codigo || error.code || 'TEF_RUNTIME_SNAPSHOT_FAILED'
    });
  }
});

/**
 * TEF-58 — encerra sessão ATIVA (se houver) e reativa TEF-28 com permits novos.
 * Não chama DLL / CRT / EST / SEFAZ. Não cria venda. Gate OFF.
 */
router.post('/homologacao-tef28/reativar-sessao-tef58', autorizarCancelamentoTef, (req, res) => {
  try {
    const {
      reativarSessaoHomologacaoTef58
    } = require('../services/tef/destaxa/destaxaHomologacaoTef58Reativacao');
    const {
      FRASE_CONFIRMACAO_ATIVACAO
    } = require('../services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
    const body = req.body || {};
    const out = reativarSessaoHomologacaoTef58({
      ...body,
      confirmacao_operador: body.confirmacao_operador === true,
      frase_confirmacao: body.frase_confirmacao || body.frase,
      usuarioId: req.usuario?.id || req.user?.id || body.usuarioId || null,
      usuarioNome: body.usuarioNome
        || body.operador
        || req.usuario?.nome
        || req.user?.username
        || 'homologacao-tef58'
    });
    if (!out.ok) {
      return res.status(400).json({
        sucesso: false,
        ...out,
        fraseEsperada: FRASE_CONFIRMACAO_ATIVACAO
      });
    }
    return res.json({ sucesso: true, ...out });
  } catch (error) {
    return res.status(500).json({
      sucesso: false,
      error: error.message,
      codigo: error.code || 'TEF58_ERRO',
      dll_chamada: false,
      transactionAttempted: false,
      vendaCriada: false
    });
  }
});

/**
 * TEF-60 — libera slot PIX após falha pré-TX (TEF-19 / venda 105).
 * Não cancela a venda. Não chama DLL / CRT / EST / SEFAZ / FINALIZE.
 * Não emite novo permit. Gate OFF.
 */
router.post('/homologacao-tef28/liberar-pix-tef60', autorizarCancelamentoTef, async (req, res) => {
  try {
    const { DatabaseSync } = require('node:sqlite');
    const path = require('path');
    const {
      executarLiberacaoPixPreTxTef60,
      FRASE_LIBERACAO,
      VENDA_ALVO,
      TEF_ALVO
    } = require('../services/tef/destaxa/destaxaHomologacaoTef60LiberacaoPix');

    const body = req.body || {};
    const dbPath = process.env.CDS_DB_PATH
      || path.join('C:/ProgramData/MercantilFiscal/dados', 'mercadao.db');
    let linhaTef19 = null;
    let venda105 = null;
    let pagamentos = [];
    try {
      const db = new DatabaseSync(dbPath, { readOnly: true });
      try {
        linhaTef19 = db.prepare(`
          SELECT id, venda_id, tipo, valor, status, nsu, autorizacao, codigo_resposta,
                 mensagem_resposta, provedor, idempotency_key, codigo_transacao
          FROM tef_transacoes WHERE id = ?
        `).get(TEF_ALVO);
        venda105 = db.prepare(`
          SELECT id, status, status_pagamento, cancelada, tef_transacao_id, total
          FROM vendas WHERE id = ?
        `).get(VENDA_ALVO);
        pagamentos = db.prepare(`
          SELECT id, venda_id, valor, forma_pagamento
          FROM venda_pagamentos WHERE venda_id = ?
        `).all(VENDA_ALVO);
      } finally {
        db.close();
      }
    } catch (_) {
      // snapshot DB opcional — ledger ainda pode liberar se evidências explícitas ok
    }

    const out = executarLiberacaoPixPreTxTef60({
      ...body,
      operador: body.operador
        || req.usuario?.nome
        || req.usuario?.usuario
        || req.user?.username
        || 'operador',
      confirmacao_explicita_operador: body.confirmacao_explicita_operador === true
        || body.confirmacao_explicita === true,
      evidencia_sem_tx_start: body.evidencia_sem_tx_start === true,
      evidencia_sem_nsu_txid: body.evidencia_sem_nsu_txid === true,
      evidencia_sem_pagamento_venda: body.evidencia_sem_pagamento_venda === true,
      evidencia_com_tx_start: body.evidencia_com_tx_start === true,
      evidencia_com_nsu_txid: body.evidencia_com_nsu_txid === true,
      evidencia_com_pagamento: body.evidencia_com_pagamento === true,
      estado_realmente_inconclusivo: body.estado_realmente_inconclusivo === true
    }, {
      linhaTef19,
      venda105,
      pagamentos
    });

    if (!out.ok) {
      return res.status(400).json({
        sucesso: false,
        ...out,
        fraseEsperada: FRASE_LIBERACAO
      });
    }
    return res.json({ sucesso: true, ...out });
  } catch (error) {
    return res.status(500).json({
      sucesso: false,
      error: error.message,
      codigo: error.code || 'TEF60_ERRO',
      dll_chamada: false,
      transactionAttempted: false,
      novoPermitEmitido: false,
      vendaCancelada: false
    });
  }
});

/**
 * TEF-65 — reconcilia somente o ledger da aprovação já persistida TEF 18/venda 102.
 * Evidências são lidas na conexão oficial dentro de transação; lease não é alterada.
 */
router.post('/homologacao-tef28/reconciliar-credito-tef65', autorizarCancelamentoTef, async (req, res) => {
  const { withImmediateSqliteTransaction } = require('../lib/sqliteConnectionAuthority');
  const obter = (sql, params = []) => new Promise((resolve, reject) => {
    db.get(sql, params, (error, row) => (error ? reject(error) : resolve(row)));
  });
  const listar = (sql, params = []) => new Promise((resolve, reject) => {
    db.all(sql, params, (error, rows) => (error ? reject(error) : resolve(rows)));
  });

  try {
    const {
      executarReconciliacaoAdministrativaTef65,
      VENDA_ALVO,
      TEF_ALVO
    } = require('../services/tef/destaxa/destaxaHomologacaoTef65Reconciliacao');

    const out = await withImmediateSqliteTransaction(db, async () => {
      const evidencias = {
        tef: await obter(`
          SELECT id, venda_id, tipo, valor, status, provedor, nsu, autorizacao,
                 comprovante_cliente, comprovante_estabelecimento
          FROM tef_transacoes WHERE id = ?
        `, [TEF_ALVO]),
        venda: await obter(`
          SELECT id, status, status_pagamento, cancelada, tef_transacao_id,
                 total, valor_fiscal
          FROM vendas WHERE id = ?
        `, [VENDA_ALVO]),
        transacoesVenda: await listar(`
          SELECT id, venda_id FROM tef_transacoes WHERE venda_id = ? ORDER BY id
        `, [VENDA_ALVO]),
        pagamentos: await listar(`
          SELECT id, venda_id, forma_pagamento, valor, tef_transacao_id, tef_nsu,
                 tef_autorizacao, tef_comprovante_cliente,
                 tef_comprovante_estabelecimento
          FROM venda_pagamentos WHERE venda_id = ?
        `, [VENDA_ALVO]),
        recebimentos: await listar(`
          SELECT id, venda_id, forma_pagamento, valor, tef_transacao_id, nsu,
                 autorizacao, status
          FROM venda_recebimentos WHERE venda_id = ?
        `, [VENDA_ALVO]),
        logs: await listar(`
          SELECT id, tipo FROM tef_logs WHERE transacao_id = ? ORDER BY id
        `, [TEF_ALVO])
      };

      const body = req.body || {};
      const operador = {
        usuarioId: req.usuario?.id || req.user?.id || req.user?.usuario_id || null,
        usuarioNome: req.usuario?.nome
          || req.usuario?.usuario
          || req.user?.username
          || req.user?.nome
          || null
      };
      return executarReconciliacaoAdministrativaTef65({
        venda_id: body.venda_id,
        transacao_id: body.transacao_id,
        confirmacao_explicita_operador: body.confirmacao_explicita_operador === true,
        confirmacao_reconciliacao: body.confirmacao_reconciliacao,
        operador
      }, { evidencias });
    });

    if (!out.ok) return res.status(400).json({ sucesso: false, ...out });
    return res.json({ sucesso: true, ...out });
  } catch (error) {
    return res.status(500).json({
      sucesso: false,
      error: error.message,
      codigo: error.code || 'TEF65_ERRO',
      dll_chamada_financeira: false,
      transactionAttempted: false,
      est_executado: false
    });
  }
});

/**
 * TEF-57 — cancela venda 99 (aguardando, sem TEF) e libera slot crédito sem TX.
 * Não chama DLL / CRT / EST / SEFAZ. Não emite novo permit. Gate OFF.
 */
router.post('/homologacao-tef28/liberar-credito-tef57', autorizarCancelamentoTef, async (req, res) => {
  try {
    const {
      executarEncerramentoTef57,
      FRASE_LIBERACAO
    } = require('../services/tef/destaxa/destaxaHomologacaoTef57Encerramento');
    const body = req.body || {};
    const out = await executarEncerramentoTef57({
      ...body,
      operador: body.operador
        || req.usuario?.nome
        || req.usuario?.usuario
        || req.user?.username
        || 'operador',
      confirmacao_explicita_operador: body.confirmacao_explicita_operador === true
        || body.confirmacao_explicita === true,
      evidencia_sem_tx_financeira: body.evidencia_sem_tx_financeira === true
    });
    if (!out.ok) {
      return res.status(400).json({
        sucesso: false,
        ...out,
        fraseEsperada: FRASE_LIBERACAO
      });
    }
    return res.json({ sucesso: true, ...out });
  } catch (error) {
    return res.status(500).json({
      sucesso: false,
      error: error.message,
      codigo: error.code || 'TEF57_ERRO',
      dll_chamada: false,
      transactionAttempted: false,
      novoPermitEmitido: false
    });
  }
});

/**
 * TEF-54 — encerramento administrativo TEF-17 crédito inconclusivo (INEXISTENT).
 * Não chama DLL / CRT / EST / SEFAZ. Não liga gate global.
 */
router.post('/homologacao-tef28/encerrar-credito-tef54', autorizarCancelamentoTef, async (req, res) => {
  try {
    const { DatabaseSync } = require('node:sqlite');
    const path = require('path');
    const {
      executarEncerramentoAdministrativoTef54,
      FRASE_ENCERRAMENTO,
      OPERACAO_AUTORIZADA_TEF54
    } = require('../services/tef/destaxa/destaxaHomologacaoTef54Encerramento');
    const {
      persistirTef54SqliteSync
    } = require('../services/tef/tefReconciliacaoAdministrativaTef54');

    const body = req.body || {};
    const dbPath = process.env.CDS_DB_PATH
      || path.join('C:/ProgramData/MercantilFiscal/dados', 'mercadao.db');
    const db = new DatabaseSync(dbPath);
    try {
      const linha = db.prepare(`
        SELECT id, venda_id, tipo, valor, status, nsu, autorizacao, provedor,
               idempotency_key, codigo_transacao, mensagem_resposta,
               criado_em, atualizado_em
        FROM tef_transacoes WHERE id = ?
      `).get(OPERACAO_AUTORIZADA_TEF54.id);
      const venda97 = db.prepare(`
        SELECT id, status, status_pagamento, tef_transacao_id, total
        FROM vendas WHERE id = ?
      `).get(OPERACAO_AUTORIZADA_TEF54.vendaId);

      const out = executarEncerramentoAdministrativoTef54({
        ...body,
        operador: body.operador
          || req.usuario?.nome
          || req.usuario?.usuario
          || req.user?.username
          || 'operador',
        confirmacao_explicita_operador: body.confirmacao_explicita_operador === true
          || body.confirmacao_explicita === true,
        evidencia_destaxa_78: body.evidencia_destaxa_78 === true,
        evidencia_sem_autorizacao_financeira: body.evidencia_sem_autorizacao_financeira === true
      }, {
        linhaTef17: linha,
        venda97,
        persistirTef: (args) => persistirTef54SqliteSync(db, args)
      });

      if (!out.ok) {
        return res.status(400).json({
          sucesso: false,
          ...out,
          fraseEsperada: FRASE_ENCERRAMENTO
        });
      }
      return res.json({ sucesso: true, ...out });
    } finally {
      try { db.close(); } catch (_) { /* ignore */ }
    }
  } catch (error) {
    return res.status(500).json({
      sucesso: false,
      error: error.message,
      codigo: error.code || 'TEF54_ERRO',
      dll_chamada: false,
      transactionAttempted: false
    });
  }
});

/**
 * TEF-34 — reconciliação administrativa EST RECUSADO sem TX financeira.
 * Não chama DLL / CRT / EST.
 */
router.post('/homologacao-tef28/reconciliar-est-sem-tx', autorizarCancelamentoTef, (req, res) => {
  try {
    const {
      reconciliarEstRecusadoSemTxFinanceiraTef34,
      FRASE_RECONCILIACAO_EST_SEM_TX
    } = require('../services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
    const body = req.body || {};
    const out = reconciliarEstRecusadoSemTxFinanceiraTef34({
      ...body,
      operador: {
        usuarioId: req.usuario?.id || null,
        usuarioNome: req.usuario?.nome || req.usuario?.usuario || null
      }
    });
    if (!out.ok) {
      return res.status(400).json({
        sucesso: false,
        ...out,
        fraseEsperada: FRASE_RECONCILIACAO_EST_SEM_TX,
        dll_chamada_financeira: false,
        est_executado: false,
        crt_chamada: false
      });
    }
    return res.json({
      sucesso: true,
      ...out
    });
  } catch (error) {
    return res.status(500).json({
      sucesso: false,
      error: error.message,
      dll_chamada_financeira: false,
      est_executado: false,
      crt_chamada: false
    });
  }
});

/** TEF-27 — inspeção do plano de liberação restrita (sempre leitura; operacional OFF). */
router.get('/homologacao-tef27/status', verificarToken, (req, res) => {
  try {
    const {
      inspecionarEstadoGatesTef27,
      assertGatesNaoLigadosPorTef27
    } = require('../services/tef/destaxa/destaxaHomologacaoTef27Permit');
    res.json({
      sucesso: true,
      ...inspecionarEstadoGatesTef27(),
      assert: assertGatesNaoLigadosPorTef27(),
      dll_chamada: false,
      sefaz_acionada: false
    });
  } catch (error) {
    res.status(500).json({ sucesso: false, error: error.message });
  }
});

/** TEF-27 — avalia pedido proposto sem executar (liberação operacional permanece OFF). */
router.post('/homologacao-tef27/avaliar', verificarToken, (req, res) => {
  try {
    const { avaliarPedidoHomologacaoTef27 } = require('../services/tef/destaxa/destaxaHomologacaoTef27Permit');
    const out = avaliarPedidoHomologacaoTef27(req.body || {});
    res.status(200).json(out);
  } catch (error) {
    res.status(500).json({
      sucesso: false,
      permitidoExecutar: false,
      dll_chamada: false,
      sefaz_acionada: false,
      error: error.message
    });
  }
});

/** TEF-28 — status da sessão restrita (gates globais OFF). */
router.get('/homologacao-tef28/status', verificarToken, (req, res) => {
  try {
    const {
      inspecionarSessaoTef28SomenteLeitura
    } = require('../services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
    // Somente leitura: evita lock/sleepSync no processo Electron (UI congela).
    const snap = inspecionarSessaoTef28SomenteLeitura();
    const { homologacaoDiaHabilitada } = require('../services/tef/destaxa/destaxaHomologacaoDia');
    res.json({
      sucesso: true,
      ...snap,
      homologacaoDia: homologacaoDiaHabilitada() === true
    });
  } catch (error) {
    res.status(500).json({ sucesso: false, error: error.message, dll_chamada: false });
  }
});

/**
 * DESTAXA-PIX-07 — recupera somente a venda 14 (PIX TEF-28) para o PDV.
 * Não cria venda nova. Não chama DLL, TX_START, TX_CONTINUE, TX_FINALIZE nem QR.
 * Não consome permit.
 */
router.post('/homologacao-tef28/pix07/recuperar-venda-14', verificarToken, async (req, res) => {
  try {
    const {
      recuperarVenda14PixHomologacao,
      ALVO
    } = require('../services/tef/destaxa/destaxaPix07RecuperacaoVenda');
    const body = req.body || {};
    const out = await recuperarVenda14PixHomologacao({
      ...body,
      venda_id: body.venda_id != null ? body.venda_id : ALVO.vendaId,
      codigo: body.codigo || body.identificador || ALVO.codigo,
      slot_id: body.slot_id || body.slotId || ALVO.slotId,
      valor_centavos: body.valor_centavos != null ? body.valor_centavos : ALVO.valorCentavos,
      confirmacao_manual_operador: body.confirmacao_manual_operador === true
    });
    if (!out.ok) {
      return res.status(400).json({
        sucesso: false,
        ...out,
        dll_chamada: false,
        tx_start: false,
        permit_consumido: false,
        cobranca_iniciada: false,
        venda_nova_criada: false
      });
    }
    return res.json({
      sucesso: true,
      ...out
    });
  } catch (error) {
    return res.status(500).json({
      sucesso: false,
      error: error.message,
      codigo: error.codigo || 'PIX07_ERRO',
      dll_chamada: false,
      tx_start: false,
      permit_consumido: false,
      cobranca_iniciada: false,
      venda_nova_criada: false
    });
  }
});

/**
 * TEF-53 — decisão Sim/Não de liberação restrita (gate global permanece OFF).
 * Não executa TX_START/DLL. Não desbloqueia slot inconclusivo.
 */
/**
 * TEF-28 — rearme de cobrança após quitação confirmada (permit novo).
 * Não reutiliza CONSUMED. Não chama DLL/TX_START.
 */
/**
 * TEF-28 — prepara slot (débito/crédito/PIX) para nova cobrança:
 * rearme pós-quitação, restaura+libera pré-TX abandonado, libera vínculo de outra venda.
 * Sem DLL/TX_START. Usado pelo PDV antes de cada pagamento eletrônico.
 */
router.post('/homologacao-tef28/preparar-slot-nova-cobranca', verificarToken, (req, res) => {
  try {
    const {
      prepararSlotParaNovaCobrancaTef28
    } = require('../services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
    const body = req.body || {};
    const out = prepararSlotParaNovaCobrancaTef28({
      slot_id: body.slot_id || body.tef28_slot_id,
      venda_id: body.venda_id,
      confirmacao_manual_operador: body.confirmacao_manual_operador === true,
      motivo: body.motivo || 'PDV_PREPARA_SLOT_NOVA_COBRANCA'
    });
    gravarAuditoria({
      usuario_id: req.user?.id || req.user?.usuario_id || null,
      usuario_nome: req.user?.username || req.user?.nome || null,
      modulo: 'tef',
      acao: 'homologacao_tef28_preparar_slot_nova_cobranca',
      referencia_tipo: 'tef28_slot',
      referencia_id: null,
      detalhes: {
        ok: out.ok === true,
        codigo: out.codigo || null,
        acao_slot: out.acao || null,
        slot_id: body.slot_id || body.tef28_slot_id || null,
        venda_id: body.venda_id != null ? Number(body.venda_id) : null,
        dll_chamada: false
      },
      ip_requisicao: req.ip || null
    }).catch(() => {});
    if (!out.ok) {
      return res.status(409).json({
        sucesso: false,
        ...out,
        dll_chamada: false,
        tx_start: false
      });
    }
    return res.json({
      sucesso: true,
      ...out
    });
  } catch (error) {
    return res.status(500).json({
      sucesso: false,
      error: error.message,
      codigo: error.codigo || 'TEF28_PREPARAR_SLOT_ERRO',
      dll_chamada: false,
      tx_start: false
    });
  }
});

/**
 * TEF-28 — libera vínculo pré-TX abandonado (PRONTO_PAGAMENTO + ISSUED, sem tef no ledger).
 * Permite religar outra venda sem “já vinculado”. Sem DLL/TX_START.
 */
router.post('/homologacao-tef28/liberar-vinculo-pre-tx', verificarToken, (req, res) => {
  try {
    const {
      liberarVinculoPreTxAbandonadoTef28
    } = require('../services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
    const body = req.body || {};
    const out = liberarVinculoPreTxAbandonadoTef28({
      slot_id: body.slot_id || body.tef28_slot_id,
      venda_id: body.venda_id,
      confirmacao_manual_operador: body.confirmacao_manual_operador === true,
      motivo: body.motivo || 'PDV_LIBERACAO_VINCULO_PRE_TX'
    });
    if (!out.ok) {
      return res.status(409).json({
        sucesso: false,
        ...out,
        dll_chamada: false,
        tx_start: false
      });
    }
    return res.json({
      sucesso: true,
      ...out
    });
  } catch (error) {
    return res.status(500).json({
      sucesso: false,
      error: error.message,
      codigo: error.codigo || 'TEF28_LIBERACAO_PRE_TX_ERRO',
      dll_chamada: false,
      tx_start: false
    });
  }
});

/**
 * Restaura PAGAMENTO CONSUMED sem TX (recusa pré-TX) → ISSUED + PRONTO_PAGAMENTO.
 * Sem DLL / TX_START. Permite 2º PIX após falha de validação do ciclo.
 */
router.post('/homologacao-tef28/restaurar-pagamento-pre-tx', verificarToken, (req, res) => {
  try {
    const {
      restaurarPermitPagamentoPreTxAtomico
    } = require('../services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
    const body = req.body || {};
    if (body.confirmacao_manual_operador !== true) {
      return res.status(400).json({
        sucesso: false,
        ok: false,
        codigo: 'TEF28_CONFIRMACAO_MANUAL_OBRIGATORIA',
        mensagem: 'confirmacao_manual_operador=true é obrigatória.',
        dll_chamada: false
      });
    }
    const out = restaurarPermitPagamentoPreTxAtomico({
      slot_id: body.slot_id || body.tef28_slot_id || 'TEF27-PIX',
      motivo: body.motivo || 'PDV_RESTAURA_PAGAMENTO_PRE_TX'
    });
    gravarAuditoria({
      usuario_id: req.user?.id || req.user?.usuario_id || null,
      usuario_nome: req.user?.username || req.user?.nome || null,
      modulo: 'tef',
      acao: 'homologacao_tef28_restaurar_pagamento_pre_tx',
      referencia_tipo: 'tef28_slot',
      referencia_id: null,
      detalhes: {
        ok: out.ok === true,
        codigo: out.codigo || null,
        slot_id: body.slot_id || body.tef28_slot_id || 'TEF27-PIX',
        dll_chamada: false
      },
      ip_requisicao: req.ip || null
    }).catch(() => {});
    return res.status(out.ok ? 200 : 409).json({ sucesso: out.ok === true, ...out });
  } catch (error) {
    return res.status(500).json({
      sucesso: false,
      ok: false,
      error: error.message,
      dll_chamada: false
    });
  }
});

router.post('/homologacao-tef28/rearmar-cobranca-slot', verificarToken, (req, res) => {
  try {
    const {
      rearmarCobrancaSlotAposQuitacaoTef28
    } = require('../services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
    const body = req.body || {};
    const out = rearmarCobrancaSlotAposQuitacaoTef28({
      slot_id: body.slot_id || body.tef28_slot_id,
      confirmacao_manual_operador: body.confirmacao_manual_operador === true,
      motivo: body.motivo || 'PDV_REARME_POS_QUITACAO'
    });
    gravarAuditoria({
      usuario_id: req.user?.id || req.user?.usuario_id || null,
      usuario_nome: req.user?.username || req.user?.nome || null,
      modulo: 'tef',
      acao: 'homologacao_tef28_rearmar_cobranca_slot',
      referencia_tipo: 'tef28_slot',
      referencia_id: null,
      detalhes: {
        ok: out.ok === true,
        codigo: out.codigo || null,
        slot_id: body.slot_id || body.tef28_slot_id || null,
        venda_arquivada: out.cobrancaArquivada ? out.cobrancaArquivada.vendaId : null,
        dll_chamada: false
      },
      ip_requisicao: req.ip || null
    }).catch(() => {});
    res.status(out.ok ? 200 : 400).json({ sucesso: out.ok === true, ...out });
  } catch (error) {
    res.status(500).json({
      sucesso: false,
      ok: false,
      error: error.message,
      dll_chamada: false,
      transactionAttempted: false
    });
  }
});

router.post('/homologacao-tef28/decidir-liberacao-gate', verificarToken, async (req, res) => {
  try {
    const {
      avaliarDecisaoLiberacaoGateHomologacaoTef53
    } = require('../services/tef/destaxa/destaxaHomologacaoTef53Decisao');
    const body = req.body || {};
    let pendenciasInconclusivas = Array.isArray(body.pendenciasInconclusivas)
      ? body.pendenciasInconclusivas
      : null;
    if (!pendenciasInconclusivas) {
      try {
        const tefPendenciasService = require('../services/tef/tefPendenciasService');
        if (typeof tefPendenciasService.listarPendenciasOperacionais === 'function') {
          const lista = await tefPendenciasService.listarPendenciasOperacionais();
          pendenciasInconclusivas = Array.isArray(lista?.pendencias)
            ? lista.pendencias
            : (Array.isArray(lista) ? lista : []);
        }
      } catch (_) {
        pendenciasInconclusivas = [];
      }
    }
    const out = avaliarDecisaoLiberacaoGateHomologacaoTef53({
      ...body,
      pendenciasInconclusivas
    });
    gravarAuditoria({
      usuario_id: req.user?.id || req.user?.usuario_id || null,
      usuario_nome: req.user?.username || req.user?.nome || null,
      modulo: 'tef',
      acao: 'homologacao_tef53_decidir_liberacao_gate',
      referencia_tipo: 'tef28_slot',
      referencia_id: null,
      detalhes: {
        ok: out.ok === true,
        codigo: out.codigo || null,
        liberar: body.liberar_gate_homologacao === true,
        modalidade: body.modalidade || body.tipo || null,
        slot_id: body.slot_id || null,
        venda_id: body.venda_id || null,
        dll_chamada: false
      },
      ip_requisicao: req.ip || null
    }).catch(() => {});
    res.status(out.ok ? 200 : 400).json({ sucesso: out.ok === true, ...out });
  } catch (error) {
    res.status(500).json({
      sucesso: false,
      ok: false,
      error: error.message,
      dll_chamada: false,
      transactionAttempted: false
    });
  }
});

/**
 * TEF-28 — ativação operacional autenticada (senha admin / cancelar_tef).
 * Não liga DESTAXA_REAL_TRANSACTION_ENABLED. Não executa CRT/EST/PIX.
 */
router.post('/homologacao-tef28/ativar', autorizarCancelamentoTef, (req, res) => {
  try {
    const {
      ativarSessaoTef28
    } = require('../services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
    const out = ativarSessaoTef28({
      confirmacao_operador: req.body?.confirmacao_operador,
      frase_confirmacao: req.body?.frase_confirmacao,
      usuarioId: req.user?.id || req.user?.usuario_id || null,
      usuarioNome: req.user?.username || req.user?.nome || null
    });
    gravarAuditoria({
      usuario_id: req.user?.id || req.user?.usuario_id || null,
      usuario_nome: req.user?.username || req.user?.nome || null,
      modulo: 'tef',
      acao: 'homologacao_tef28_ativar',
      referencia_tipo: 'tef28_sessao',
      referencia_id: null,
      detalhes: {
        ok: out.ok === true,
        codigo: out.codigo || null,
        sessaoId: out.sessao?.id || null
      },
      ip_requisicao: req.ip || null
    }).catch(() => {});
    res.status(out.ok ? 200 : 400).json(out);
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message, dll_chamada: false });
  }
});

router.post('/homologacao-tef28/encerrar', autorizarCancelamentoTef, async (req, res) => {
  try {
    let recuperacaoSlots;
    try {
      const { obterDestaxaSlotRecoveryService } = require('../services/tef/destaxa/destaxaSlotRecoveryService');
      recuperacaoSlots = await obterDestaxaSlotRecoveryService().reconciliarTodos();
    } catch (error) {
      recuperacaoSlots = {
        status: 'ERROR',
        codigo: error.codigo || error.code || 'TEF28_SLOT_RECOVERY_ERRO',
        mensagem: error.message || 'Falha ao reconciliar slots antes do encerramento.'
      };
    }
    const {
      encerrarSessaoTef28
    } = require('../services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
    const out = encerrarSessaoTef28({
      ...(req.body || {}),
      usuarioId: req.user?.id || req.user?.usuario_id || null,
      usuarioNome: req.user?.username || req.user?.nome || null
    });
    gravarAuditoria({
      usuario_id: req.user?.id || req.user?.usuario_id || null,
      usuario_nome: req.user?.username || req.user?.nome || null,
      modulo: 'tef',
      acao: 'homologacao_tef28_encerrar',
      referencia_tipo: 'tef28_sessao',
      referencia_id: null,
      detalhes: { ok: out.ok === true, motivo: req.body?.motivo || null },
      ip_requisicao: req.ip || null
    }).catch(() => {});
    res.status(out.ok ? 200 : 400).json({ ...out, recuperacao_slots: recuperacaoSlots });
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message, dll_chamada: false });
  }
});

// Cobrança no PDV: operador autenticado com acesso ao PDV basta.
// Senha admin / cancelar_tef fica só para estorno/cancelamento (Teste 08 Destaxa).
router.post('/homologacao-tef28/vincular-venda', verificarToken, (req, res) => {
  try {
    const {
      vincularVendaAoSlotTef28
    } = require('../services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
    const out = vincularVendaAoSlotTef28(req.body || {});
    res.status(out.ok ? 200 : 400).json(out);
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message, dll_chamada: false });
  }
});

router.post('/homologacao-tef28/consumir-permit', verificarToken, (req, res) => {
  try {
    const {
      consumirPermitFaseTef28Atomico
    } = require('../services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
    const out = consumirPermitFaseTef28Atomico(req.body || {});
    res.status(out.ok ? 200 : 400).json({ ...out, dll_chamada: false, sefaz_acionada: false });
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message, dll_chamada: false });
  }
});

router.post('/homologacao-tef28/registrar-resultado', verificarToken, async (req, res) => {
  try {
    const { obterDestaxaSlotRecoveryService } = require('../services/tef/destaxa/destaxaSlotRecoveryService');
    const body = req.body || {};
    const out = await obterDestaxaSlotRecoveryService().reconciliarSlot(body.slot_id, {
      vendaId: body.venda_id,
      tefTransacaoId: body.tef_transacao_id
    });
    res.status(out.ok ? 200 : 400).json({
      ...out,
      resultado_informado_ignorado: true,
      dll_chamada: false,
      sefaz_acionada: false
    });
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message, dll_chamada: false });
  }
});

/**
 * TEF-30 — sincroniza CRT já confirmado no slot (ex.: venda 87 / TEF 15).
 * Não inicia CRT/EST; não liga gates.
 */
router.post('/homologacao-tef28/sincronizar-crt-confirmado', autorizarCancelamentoTef, async (req, res) => {
  try {
    const {
      sincronizarCrtConfirmadoHomologacaoTef28
    } = require('../services/tef/destaxa/destaxaEstPdvService');
    const out = await sincronizarCrtConfirmadoHomologacaoTef28(req.body || {}, {
      origemTef28Autenticada: true,
      usuarioId: req.user?.id || req.user?.usuario_id || null
    });
    gravarAuditoria({
      usuario_id: req.user?.id || req.user?.usuario_id || null,
      usuario_nome: req.user?.username || req.user?.nome || null,
      modulo: 'tef',
      acao: 'homologacao_tef28_sincronizar_crt',
      referencia_tipo: 'tef_transacao',
      referencia_id: Number(req.body?.tef_transacao_id) || null,
      detalhes: {
        ok: out.ok === true,
        codigo: out.codigo || null,
        venda_id: Number(req.body?.venda_id) || null,
        slot_id: req.body?.slot_id || null,
        crt_chamada: false,
        est_executado: false
      },
      ip_requisicao: req.ip || null
    }).catch(() => {});
    res.status(out.ok ? 200 : 400).json(out);
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message, dll_chamada: false, crt_chamada: false });
  }
});

/**
 * Sincroniza PIX já confirmado no slot TEF27-PIX.
 * Não inicia cobrança/devolução; não liga gates.
 */
router.post('/homologacao-tef28/sincronizar-pix-confirmado', autorizarCancelamentoTef, async (req, res) => {
  try {
    const {
      sincronizarPixConfirmadoHomologacaoTef28
    } = require('../services/tef/destaxa/destaxaEstPdvService');
    const out = await sincronizarPixConfirmadoHomologacaoTef28(req.body || {}, {
      origemTef28Autenticada: true,
      usuarioId: req.user?.id || req.user?.usuario_id || null
    });
    gravarAuditoria({
      usuario_id: req.user?.id || req.user?.usuario_id || null,
      usuario_nome: req.user?.username || req.user?.nome || null,
      modulo: 'tef',
      acao: 'homologacao_tef28_sincronizar_pix',
      referencia_tipo: 'tef_transacao',
      referencia_id: Number(req.body?.tef_transacao_id) || null,
      detalhes: {
        ok: out.ok === true,
        codigo: out.codigo || null,
        venda_id: Number(req.body?.venda_id) || null,
        slot_id: req.body?.slot_id || 'TEF27-PIX',
        crt_chamada: false,
        est_executado: false
      },
      ip_requisicao: req.ip || null
    }).catch(() => {});
    res.status(out.ok ? 200 : 400).json(out);
  } catch (error) {
    res.status(500).json({ ok: false, error: error.message, dll_chamada: false, crt_chamada: false });
  }
});

/**
 * TEF-28/29 — EST via permit tipado.
 * Ctx server-side apenas: origem autenticada. NÃO aceita executarCicloReal/modo/forcar_real do body.
 * Ciclo real só se sessão TEF-28 + permit + vínculo + driver Destaxa resolvido no servidor.
 */
router.post('/homologacao-tef28/estorno/iniciar', autorizarCancelamentoTef, async (req, res) => {
  try {
    const {
      iniciarEstornoHomologacaoTef28
    } = require('../services/tef/destaxa/destaxaEstPdvService');
    const {
      detectarContornoCliente
    } = require('../services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
    const body = req.body || {};
    if (detectarContornoCliente(body)) {
      return res.status(400).json({
        sucesso: false,
        cancelConfirmed: false,
        codigo: 'TEF28_CONTORNO_CLIENTE_RECUSADO',
        mensagem: 'Payload não autoriza EST (executarCicloReal/modo/forcar_real/driver/GO recusados).',
        dll_chamada: false,
        autorizacao_financeira_via_payload: false
      });
    }

    // TEF-37 — nunca repassa permitirExecucaoEstReal do body; GO só via ledger/harness.
    const out = await iniciarEstornoHomologacaoTef28(body, {
      origemTef28Autenticada: true,
      usuarioId: req.user?.id || req.user?.usuario_id || null
    });
    const ambienteSemDriver = out.codigo === 'TEF28_EST_AMBIENTE_SEM_DRIVER'
      || out.codigo === 'TEF28_EST_DRIVER_FALHA';
    res.status(out.sucesso || out.cancelConfirmed ? 200 : (ambienteSemDriver ? 503 : 400)).json(out);
  } catch (error) {
    console.error('[TEF28] estorno/iniciar 500', error);
    res.status(500).json({
      sucesso: false,
      codigo: error.codigo || 'TEF28_ESTORNO_INICIAR_EXCEPTION',
      error: error.message,
      mensagem: error.message,
      dll_chamada: false,
      dll_chamada_financeira: false,
      est_executado: false,
      crt_chamada: false
    });
  }
});

/**
 * TEF-37 — emite GO one-shot EST real (não executa EST/CRT).
 */
router.post('/homologacao-tef28/go-est-real', autorizarCancelamentoTef, (req, res) => {
  try {
    const {
      emitirGoEstRealTef37,
      fraseGoParaAlvo,
      FRASE_GO_EST_REAL
    } = require('../services/tef/destaxa/destaxaHomologacaoTef37GoEst');
    const body = req.body || {};
    const out = emitirGoEstRealTef37({
      ...body,
      operador: {
        usuarioId: req.usuario?.id || req.user?.id || null,
        usuarioNome: req.usuario?.nome || req.user?.nome || req.user?.usuario || null
      }
    });
    if (!out.ok) {
      return res.status(400).json({
        sucesso: false,
        ...out,
        fraseEsperada: out.fraseEsperada
          || (out.alvo && typeof fraseGoParaAlvo === 'function'
            ? fraseGoParaAlvo(out.alvo)
            : FRASE_GO_EST_REAL),
        dll_chamada_financeira: false,
        est_executado: false,
        crt_chamada: false
      });
    }
    return res.json({
      sucesso: true,
      ...out
    });
  } catch (error) {
    return res.status(500).json({
      sucesso: false,
      error: error.message,
      dll_chamada_financeira: false,
      est_executado: false,
      crt_chamada: false
    });
  }
});

/** TEF-37 — inspeção do GO EST real (sem execução). */
router.get('/homologacao-tef28/go-est-real', verificarToken, (req, res) => {
  try {
    const {
      inspecionarGoEstRealTef37
    } = require('../services/tef/destaxa/destaxaHomologacaoTef37GoEst');
    const q = req.query || {};
    const out = inspecionarGoEstRealTef37({
      slot_id: q.slot_id || q.slotId,
      venda_id: q.venda_id != null ? q.venda_id : q.vendaId,
      tef_transacao_id: q.tef_transacao_id != null ? q.tef_transacao_id : q.tefTransacaoId
    });
    res.json({ sucesso: true, ...out });
  } catch (error) {
    res.status(500).json({ sucesso: false, error: error.message });
  }
});

/** TEF-28 — devolução PIX (fase DEVOLUCAO_PIX / slot TEF27-PIX; opcode Destaxa EST+NSU). */
router.post('/homologacao-tef28/pix/devolucao', autorizarCancelamentoTef, async (req, res) => {
  try {
    const {
      iniciarDevolucaoPixHomologacaoTef28
    } = require('../services/tef/destaxa/destaxaEstPdvService');
    const {
      detectarContornoCliente
    } = require('../services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
    const body = req.body || {};
    if (detectarContornoCliente(body)) {
      return res.status(400).json({
        sucesso: false,
        cancelConfirmed: false,
        codigo: 'TEF28_CONTORNO_CLIENTE_RECUSADO',
        mensagem: 'Payload não autoriza devolução PIX.',
        dll_chamada: false,
        est_destaxa_chamado: false
      });
    }
    const out = await iniciarDevolucaoPixHomologacaoTef28(body, {
      origemTef28Autenticada: true,
      usuarioId: req.user?.id || req.user?.usuario_id || null
    });
    const ambienteSemDriver = out.codigo === 'TEF28_EST_AMBIENTE_SEM_DRIVER'
      || out.codigo === 'TEF28_EST_DRIVER_FALHA';
    res.status(out.sucesso || out.cancelConfirmed ? 200 : (ambienteSemDriver ? 503 : 400)).json(out);
  } catch (error) {
    console.error('[TEF28] pix/devolucao 500', error);
    res.status(500).json({
      sucesso: false,
      error: error.message,
      codigo: error.codigo || 'TEF28_PIX_DEVOLUCAO_EXCEPTION',
      dll_chamada: false,
      est_destaxa_chamado: false
    });
  }
});

router.post('/estorno/iniciar', autorizarCancelamentoTef, async (req, res) => {
  try {
    const { iniciarEstornoPdv } = require('../services/tef/destaxa/destaxaEstPdvService');
    const resultado = await iniciarEstornoPdv(req.body || {}, {
      usuarioId: req.user?.id || req.user?.usuario_id || null
    });

    gravarAuditoria({
      usuario_id: req.user?.id || req.user?.usuario_id || null,
      usuario_nome: req.user?.username || req.user?.nome || null,
      modulo: 'tef',
      acao: 'estorno_pdv_iniciar',
      referencia_tipo: 'tef_transacao',
      referencia_id: Number(req.body?.tef_transacao_id) || null,
      detalhes: {
        modo: req.body?.modo || null,
        codigo: resultado?.codigo || null,
        estado: resultado?.estado || null,
        cancelConfirmed: resultado?.cancelConfirmed === true,
        dll_chamada: resultado?.dll_chamada === true,
        venda_id: Number(req.body?.venda_id) || null,
        ip: req.ip || null
      },
      ip_requisicao: req.ip || null
    }).catch((auditErr) => console.error('Erro ao gravar auditoria EST PDV:', auditErr));

    const statusHttp = resultado?.codigo === 'DESTAXA_EST_CONTORNO_RECUSADO'
      ? 403
      : (resultado?.sucesso ? 200 : 200);
    res.status(statusHttp).json(resultado);
  } catch (error) {
    console.error('Erro EST PDV iniciar:', error);
    res.status(500).json({
      sucesso: false,
      cancelConfirmed: false,
      dll_chamada: false,
      error: error.message || 'Erro ao iniciar EST no PDV.'
    });
  }
});

/**
 * DESTAXA-PIX-15 — Abort PIX em andamento via FINALIZE(9).
 * Não confundir com POST /tef/cancelar (EST/comercial).
 */
router.post('/abortar-pix', async (req, res) => {
  try {
    const {
      transacao_id,
      transacaoId,
      venda_id,
      vendaId,
      idempotency_key
    } = req.body || {};
    const id = transacao_id ?? transacaoId;
    if (id == null || String(id).trim() === '') {
      return res.status(400).json({
        ok: false,
        sucesso: false,
        codigo: 'PIX_ABORT_SEM_TRANSACAO',
        cancelConfirmed: false,
        podeNovaCobranca: false,
        error: 'transacao_id obrigatório'
      });
    }

    const resultado = await tefService.abortarPixEmAndamento({
      transacao_id: id,
      venda_id: venda_id ?? vendaId ?? null,
      idempotency_key: idempotency_key || null
    });

    gravarAuditoria({
      usuario_id: req.user?.id || null,
      usuario_nome: req.user?.username || req.user?.nome || null,
      modulo: 'tef',
      acao: 'abortar_pix_finalize9',
      referencia_tipo: 'tef_transacao',
      referencia_id: Number(id) || null,
      detalhes: {
        estado: resultado?.estado || null,
        codigo: resultado?.codigo || null,
        cancelConfirmed: resultado?.cancelConfirmed === true,
        dll_chamada: resultado?.dll_chamada === true,
        podeNovaCobranca: resultado?.podeNovaCobranca === true,
        ip: req.ip || null
      },
      ip_requisicao: req.ip || null
    }).catch((auditErr) => console.error('Erro auditoria abortar-pix:', auditErr));

    const http = resultado?.cancelConfirmed === true || resultado?.estado === 'NEGADO'
      ? 200
      : (resultado?.estado === 'PAGAMENTO_APROVADO' ? 409 : 422);
    return res.status(http).json({
      ...resultado,
      sucesso: resultado?.cancelConfirmed === true || resultado?.estado === 'NEGADO'
    });
  } catch (error) {
    console.error('Erro TEF abortar-pix:', error);
    return res.status(500).json({
      ok: false,
      sucesso: false,
      cancelConfirmed: false,
      podeNovaCobranca: false,
      financialState: 'UNKNOWN',
      codigo: 'PIX_ABORT_ERRO',
      error: error.message || 'Erro ao abortar PIX'
    });
  }
});

router.post('/cancelar', autorizarCancelamentoTef, async (req, res) => {
  try {
    const { transacao_id, motivo } = req.body;

    if (!transacao_id) {
      return res.status(400).json({ error: 'transacao_id é obrigatório.' });
    }

    const resultado = await tefService.cancelarPagamento(
      Number(transacao_id),
      motivo || 'Cancelamento da venda'
    );

    gravarAuditoria({
      usuario_id: req.user?.id || null,
      usuario_nome: req.user?.username || req.user?.nome || null,
      modulo: 'tef',
      acao: 'cancelar_pagamento',
      referencia_tipo: 'tef_transacao',
      referencia_id: Number(transacao_id),
      detalhes: {
        resultado: resultado?.sucesso === true && resultado?.cancelConfirmed !== false
          ? 'CONFIRMADO'
          : 'NAO_CONFIRMADO',
        codigo: resultado?.codigo || null,
        ip: req.ip || null
      },
      ip_requisicao: req.ip || null
    }).catch((auditErr) => console.error('Erro ao gravar auditoria TEF cancelar:', auditErr));

    res.json(resultado);

  } catch (error) {
    console.error('Erro ao cancelar TEF:', error);
    const transacaoId = Number(req.body?.transacao_id);
    gravarAuditoria({
      usuario_id: req.user?.id || req.user?.usuario_id || null,
      usuario_nome: req.user?.username || req.user?.nome || null,
      modulo: 'tef',
      acao: 'cancelar_pagamento',
      referencia_tipo: 'tef_transacao',
      referencia_id: Number.isSafeInteger(transacaoId) && transacaoId > 0 ? transacaoId : null,
      detalhes: {
        resultado: 'ERRO',
        motivo: 'FALHA_EXECUCAO_CANCELAMENTO',
        codigo: error.code || null,
        ip: req.ip || null
      },
      ip_requisicao: req.ip || null
    }).catch((auditErr) => console.error('Erro ao gravar auditoria TEF cancelar:', auditErr));
    res.status(500).json({
      error: error.message || 'Erro ao cancelar TEF.'
    });
  }
});

router.get('/transacoes/recentes', (req, res) => {
  const limit = Number(req.query.limit) || 20;
  const apenasIntegradas = req.query.apenas_integradas === '1' || req.query.apenas_integradas === 'true';

  const sql = apenasIntegradas
    ? `SELECT * FROM tef_transacoes WHERE venda_id IS NOT NULL ORDER BY criado_em DESC LIMIT ?`
    : `SELECT * FROM tef_transacoes ORDER BY criado_em DESC LIMIT ?`;

  db.all(sql, [limit], (err, rows) => {
    if (err) {
      return res.status(500).json({ error: err.message });
    }

    res.json(rows || []);
  });
});

router.get('/pinpads-catalogo', async (req, res) => {
  try {
    const pinpadCatalogService = require('../services/tef/pinpadCatalogService');
    const pinpads = await pinpadCatalogService.listarCatalogoAtivo();
    res.json({ sucesso: true, pinpads });
  } catch (error) {
    res.status(500).json({ sucesso: false, erro: error.message });
  }
});

/** RC5 — Discovery de PinPads via Motor (IntegrationService), sem duplicar enumeração. */
router.post('/equipamentos/descobrir', verificarToken, async (req, res) => {
  try {
    const { modulos } = require('../services/equipamentos-integracao');
    const data = await modulos.tef.descobrirPinpads(req.user || { perfil: 'SUPER_ADMIN' }, req.body || {});
    res.json({ sucesso: true, ...data });
  } catch (error) {
    console.error('Erro Discovery TEF via integração:', error);
    res.status(error.statusCode || 500).json({ sucesso: false, erro: error.message || 'Erro na descoberta.' });
  }
});

router.get('/diagnostico-sdk', async (req, res) => {
  try {
    const sdks = sdkDetector.localizarSDKs();

    return res.json({
      sucesso: true,
      encontrados: sdks
    });

  } catch (error) {
    return res.status(500).json({
      sucesso: false,
      erro: error.message
    });
  }
});

router.get('/diagnostico', async (req, res) => {
  try {
    const sdks = sdkDetector.localizarSDKs();

    res.json({
      sucesso: true,
      sdkEncontrado: sdks.length > 0,
      sdks
    });
  } catch (error) {
    res.status(500).json({
      sucesso: false,
      erro: error.message
    });
  }
});

router.get('/diagnostico-completo', async (req, res) => {
  try {
    const relatorio = await tefDiagnosticoService.executarDiagnosticoCompleto();
    res.json(relatorio);
  } catch (error) {
    console.error('Erro diagnóstico TEF completo:', error);
    res.status(500).json({
      sucesso: false,
      erro: error.message
    });
  }
});

router.get('/eventos', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const enviar = (evento, payload) => {
    res.write(`event: ${evento}\ndata: ${JSON.stringify(payload)}\n\n`);
  };

  const onPinpad = (payload) => enviar('pinpad', payload);
  const onEstado = (payload) => enviar('estado', payload);
  const onErro = (payload) => enviar('erro', payload);

  tefEvents.onPinpad(onPinpad);
  tefEvents.onEstado(onEstado);
  tefEvents.onErro(onErro);

  enviar('conectado', { mensagem: 'Stream de eventos TEF ativo', timestamp: new Date().toISOString() });

  req.on('close', () => {
    tefEvents.off('pinpad', onPinpad);
    tefEvents.off('estado', onEstado);
    tefEvents.off('erro', onErro);
  });
});

router.get('/transacoes-pendentes', async (req, res) => {
  try {
    const tefPendenciasService = require('../services/tef/tefPendenciasService');
    const relatorio = await tefPendenciasService.listarPendenciasOperacionais({ db });
    res.json(relatorio);
  } catch (error) {
    res.status(500).json({
      sucesso: false,
      erro: error.message
    });
  }
});

/** Lote automático desativado (TEF-14) — risco de aprovar/descartar inconclusivas. */
router.post('/reconciliar-pendentes', async (req, res) => {
  const tefPendenciasService = require('../services/tef/tefPendenciasService');
  const recusa = tefPendenciasService.rejeitarReconcilicaoEmLoteAutomatica();
  return res.status(409).json(recusa);
});

/**
 * Reconciliação explícita de uma pendência (operador).
 * Body: { financialState, observacao, confirmacao_explicita: true }
 */
router.post('/transacao/:id/reconciliar', async (req, res) => {
  try {
    const tefPendenciasService = require('../services/tef/tefPendenciasService');
    const transacaoId = Number(req.params.id);
    if (!Number.isFinite(transacaoId) || transacaoId <= 0) {
      return res.status(400).json({
        sucesso: false,
        codigo: 'TEF_RECONCILIACAO_INVALIDA',
        erro: 'ID de transação inválido'
      });
    }

    const financialState = req.body?.financialState;
    const observacao = req.body?.observacao;
    const confirmacao = req.body?.confirmacao_explicita === true;
    const usuario = req.user?.username
      || req.user?.nome
      || (req.user?.id != null ? String(req.user.id) : null);
    if (!usuario) {
      return res.status(401).json({
        sucesso: false,
        codigo: 'TEF_RECONCILIACAO_OPERADOR_NAO_AUTENTICADO',
        erro: 'Reconciliação exige identidade de operador autenticada'
      });
    }

    const resultado = await tefPendenciasService.reconciliarExplicita({
      transacaoId,
      financialState,
      usuario,
      observacao,
      confirmacao_explicita: confirmacao
    });

    gravarAuditoria({
      usuario_id: req.user?.id || null,
      usuario_nome: usuario,
      modulo: 'tef',
      acao: 'reconciliar_pendencia_explicita',
      referencia_tipo: 'tef_transacao',
      referencia_id: transacaoId,
      detalhes: {
        financialState,
        confirmacao_explicita: true,
        travaLiberada: resultado.travaLiberada === true
      },
      ip_requisicao: req.ip || null
    }).catch((auditErr) => console.error('Erro auditoria TEF reconciliar:', auditErr));

    res.json(resultado);
  } catch (error) {
    const codigo = error.code || 'TEF_RECONCILIACAO_FALHOU';
    const statusHttp = codigo === 'TEF_RECONCILIACAO_PREMATURA'
      || codigo === 'TEF_LIBERACAO_INCONCLUSIVA_PROIBIDA'
      ? 409
      : (codigo.startsWith('TEF_RECONCILIACAO') ? 400 : 500);
    res.status(statusHttp).json({
      sucesso: false,
      codigo,
      erro: error.message
    });
  }
});

/** Tentativa de liberar inconclusiva — sempre recusada (evidência operacional). */
router.post('/pendencias/liberar-inconclusiva', async (req, res) => {
  const tefPendenciasService = require('../services/tef/tefPendenciasService');
  const recusa = tefPendenciasService.tentarLiberarInconclusiva();
  return res.status(409).json(recusa);
});

/**
 * Reconciliação administrativa INEXISTENT. Não aprova, cancela ou libera
 * slot/lease/permit; exige evidência externa e confirmação explícita.
 */
router.post('/transacao/:id/reconciliar-inexistente', autorizarReconciliacaoInexistente, async (req, res) => {
  try {
    const transacaoId = Number(req.params.id);
    if (!Number.isSafeInteger(transacaoId) || transacaoId <= 0) {
      return res.status(400).json({
        sucesso: false,
        codigo: 'TEF_INEXISTENT_IDENTIDADE_INVALIDA',
        erro: 'ID de transação inválido.'
      });
    }

    const service = require('../services/tef/tefInexistentReconciliationService');
    service.exigirFonteEvidenciaVerificavel();
  } catch (error) {
    const codigo = error.code || 'TEF_INEXISTENT_RECONCILIACAO_FALHOU';
    const conflito = codigo.includes('ESTADO_INVALIDO')
      || codigo.includes('DIVERGENTE')
      || codigo.includes('EVIDENCIA_FINANCEIRA_PRESENTE')
      || codigo.includes('ESTADO_FINANCEIRO_CONTRADITORIO')
      || codigo.includes('IDENTIDADE_REUTILIZADA')
      || codigo.includes('JA_RECONCILIADA')
      || codigo.includes('EM_EXECUCAO')
      || codigo.includes('CONCORRENTE');
    const statusHttp = codigo === 'TEF_INEXISTENT_FONTE_EVIDENCIA_INDISPONIVEL'
      ? 503
      : (conflito ? 409 : (codigo.startsWith('TEF_INEXISTENT_') ? 400 : 500));
    return res.status(statusHttp).json({
      sucesso: false,
      codigo,
      erro: error.message
    });
  }
});

router.get('/monitor-status', async (req, res) => {
  try {
    const tefMonitorService = require('../services/tef/tefMonitorService');
    
    // Verificar se o monitor está respondendo
    const status = await tefMonitorService.obterStatusMonitor();
    
    res.json({
      sucesso: true,
      monitor_ativo: true,
      status
    });
  } catch (error) {
    console.error('Erro ao verificar status do monitor:', error);
    res.json({
      sucesso: false,
      monitor_ativo: false,
      erro: error.message
    });
  }
});

router.get('/venda-integrada', async (req, res) => {
  try {
    // Verificar se há vínculo entre venda_pagamentos e tef_transacoes
    db.get(`
      SELECT COUNT(*) as total
      FROM venda_pagamentos vp
      INNER JOIN tef_transacoes tt ON vp.tef_transacao_id = tt.id
      WHERE vp.tef_transacao_id IS NOT NULL
    `, [], (err, row) => {
      if (err) {
        return res.status(500).json({
          sucesso: false,
          erro: err.message
        });
      }

      const integrada = (row?.total || 0) > 0;
      
      res.json({
        sucesso: true,
        integrada,
        total_vinculos: row?.total || 0
      });
    });
  } catch (error) {
    res.status(500).json({
      sucesso: false,
      erro: error.message
    });
  }
});

router.get('/conciliacao', async (req, res) => {
  try {
    const { data_inicio, data_fim } = req.query;
    
    const dataInicio = data_inicio || new Date().toISOString().split('T')[0];
    const dataFim = data_fim || new Date().toISOString().split('T')[0];
    
    const resultado = await tefConciliacaoService.executarConciliacao(dataInicio, dataFim);
    
    res.json(resultado);
  } catch (error) {
    console.error('Erro ao executar conciliação TEF:', error);
    res.status(500).json({
      sucesso: false,
      erro: error.message
    });
  }
});

/**
 * DESTAXA-REPRINT-02/03 — localizar comprovante específico (Data + NSU + Valor).
 * Escopo = banco da instalação única. empresa_id do body NÃO é autoridade.
 */
router.post('/reimpressao/localizar', verificarToken, async (req, res) => {
  try {
    const {
      obterContextoInstalacao,
      exigirContextoInstalacaoAutenticado
    } = require('../services/tef/destaxa/destaxaReimpressaoSeguranca');
    const ctx = exigirContextoInstalacaoAutenticado(obterContextoInstalacao(req));
    if (!ctx.ok) {
      return res.status(401).json({
        sucesso: false,
        error: ctx.mensagem,
        codigo: ctx.codigo,
        dllChamada: false
      });
    }

    const body = req.body || {};
    const resultado = await tefService.localizarParaReimpressao({
      data: body.data,
      nsu: body.nsu,
      valor: body.valor
      // body.empresa_id / empresaId intencionalmente ignorados
    });

    if (resultado.codigo === 'TEF_REIMPRESSAO_CRITERIOS_OBRIGATORIOS'
      || resultado.codigo === 'TEF_REIMPRESSAO_DATA_INVALIDA'
      || resultado.codigo === 'TEF_REIMPRESSAO_NSU_INVALIDO'
      || resultado.codigo === 'TEF_REIMPRESSAO_VALOR_INVALIDO') {
      return res.status(400).json({
        sucesso: false,
        error: resultado.mensagem,
        codigo: resultado.codigo,
        dllChamada: false
      });
    }

    if (resultado.codigo === 'TEF_REIMPRESSAO_NAO_ENCONTRADA') {
      return res.status(404).json({
        sucesso: false,
        error: resultado.mensagem,
        codigo: resultado.codigo,
        candidatos: [],
        total: 0,
        dllChamada: false
      });
    }

    if (resultado.codigo === 'TEF_REIMPRESSAO_AMBIGUA') {
      return res.status(409).json({
        sucesso: false,
        error: resultado.mensagem,
        codigo: resultado.codigo,
        candidatos: resultado.candidatos || [],
        total: resultado.total || 0,
        exigeSelecao: true,
        criterios: resultado.criterios || null,
        dllChamada: false
      });
    }

    if (!resultado.ok) {
      return res.status(500).json({
        sucesso: false,
        error: resultado.mensagem || 'Falha na localização.',
        codigo: resultado.codigo || null,
        dllChamada: false
      });
    }

    res.json({
      sucesso: true,
      codigo: resultado.codigo,
      mensagem: resultado.mensagem,
      candidato: resultado.candidato,
      candidatos: resultado.candidatos,
      total: 1,
      criterios: resultado.criterios,
      dllChamada: false
    });
  } catch (error) {
    console.error('Erro ao localizar comprovante TEF:', error);
    res.status(500).json({
      error: error.message || 'Erro ao localizar comprovante TEF.',
      dllChamada: false
    });
  }
});

/**
 * DESTAXA-CPF-02 — Coleta CPF pelo PinPad (Novo Fluxo).
 * Não cria pagamento, NSU financeiro nem grava tef_transacoes.
 */
router.post('/cpf/coletar-pinpad', verificarToken, async (req, res) => {
  try {
    const body = req.body || {};
    // Produção: DLL só com gate/homolog. Testes/harness: permitirSimulacao + driver injetável não expostos na API.
    const resultado = await tefService.coletarCpfPinpad({
      permitirSimulacao: false,
      pedido: {
        origem: 'pdv',
        venda_contexto: body.venda_contexto || null
      }
    });

    const status = resultado.sucesso === true ? 200 : 400;
    return res.status(status).json({
      sucesso: resultado.sucesso === true,
      cpf: resultado.cpf || null,
      codigo: resultado.codigo || null,
      mensagem: resultado.mensagem || null,
      estado: resultado.estado || null,
      financialState: resultado.financialState || 'UNCHANGED',
      geraNsuFinanceiro: false,
      geraPagamento: false,
      pagamentoCriado: false,
      nsu: null,
      dllChamada: resultado.dllChamada === true,
      finalizaChamado: resultado.finalizaChamado === true,
      comportamentoObservado: resultado.comportamentoObservado || null,
      fluxo: 'novo_fluxo_secao_6',
      usaCpfcPlus: false
    });
  } catch (error) {
    console.error('Erro na coleta CPF PinPad:', error);
    return res.status(500).json({
      sucesso: false,
      cpf: null,
      error: error.message || 'Erro na coleta CPF PinPad.',
      codigo: error.codigo || 'DESTAXA_CPF_ERRO',
      geraNsuFinanceiro: false,
      geraPagamento: false,
      dllChamada: false
    });
  }
});

router.post('/transacao/:id/reimprimir', verificarToken, async (req, res) => {
  try {
    const {
      obterContextoInstalacao,
      exigirContextoInstalacaoAutenticado,
      opcoesSegurancaReimpressao
    } = require('../services/tef/destaxa/destaxaReimpressaoSeguranca');
    const ctx = exigirContextoInstalacaoAutenticado(obterContextoInstalacao(req));
    if (!ctx.ok) {
      return res.status(401).json({
        sucesso: false,
        error: ctx.mensagem,
        codigo: ctx.codigo,
        dllChamada: false
      });
    }

    const transacaoId = Number(req.params.id);
    const { tipo } = req.body || {};

    if (!Number.isFinite(transacaoId) || transacaoId <= 0) {
      return res.status(400).json({
        sucesso: false,
        error: 'Identificador de transação inválido.',
        codigo: 'TEF_TRANSACAO_INVALIDA',
        dllChamada: false
      });
    }

    if (!tipo || !['cliente', 'loja', 'todos'].includes(tipo)) {
      return res.status(400).json({
        error: 'Tipo inválido. Use "cliente" (portador), "loja" (lojista) ou "todos".'
      });
    }

    const resultado = await tefService.reimprimirPagamento(
      transacaoId,
      tipo,
      opcoesSegurancaReimpressao(ctx.contexto)
    );

    if (!resultado.sucesso) {
      const status = resultado.codigo === 'TEF_TRANSACAO_NAO_ENCONTRADA' ? 404 : 400;
      return res.status(status).json({
        sucesso: false,
        error: resultado.mensagem || 'Comprovante não disponível.',
        codigo: resultado.codigo || null,
        vias: resultado.vias || null,
        dllChamada: resultado.dllChamada === true
      });
    }

    res.json({
      sucesso: true,
      tipo,
      comprovante: resultado.comprovante,
      comprovanteCliente: resultado.comprovanteCliente || null,
      comprovanteLoja: resultado.comprovanteLoja || null,
      vias: resultado.vias || null,
      mensagem: resultado.mensagem,
      origem: resultado.origem || null,
      dllChamada: resultado.dllChamada === true,
      nsu: resultado.nsu || null,
      nsuDisponivel: resultado.nsuDisponivel === true,
      nsuMotivo: resultado.nsuMotivo || null,
      valor: resultado.valor != null ? resultado.valor : null,
      data: resultado.data || null,
      docComplementar: resultado.docComplementar || null,
      cvComplementar: resultado.cvComplementar || null,
      viasClassificacao: resultado.viasClassificacao || null,
      transacaoId: resultado.transacaoId || transacaoId,
      nivel: 'instalacao'
    });
  } catch (error) {
    console.error('Erro ao reimprimir comprovante:', error);
    const status = error.codigo === 'TEF_TRANSACAO_NAO_ENCONTRADA' ? 404 : 500;
    res.status(status).json({
      error: error.message || 'Erro ao reimprimir comprovante.',
      codigo: error.codigo || null
    });
  }
});

module.exports = router;