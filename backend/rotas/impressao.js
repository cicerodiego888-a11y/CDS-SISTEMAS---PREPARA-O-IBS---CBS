const express = require("express");
const router = express.Router();
const db = require("../database");
const { montarHtmlViaTef } = require("../services/impressao/htmlViaTef");
const { criarFilaImpressaoCupom } = require("../services/impressao/filaImpressaoCupom");
const {
  imprimirHtmlCupomElectron,
  obterImpressoraCupomAsync,
  nomeImpressoraValido
} = require("../services/impressao/imprimirHtmlCupomElectron");

const filaCupom = criarFilaImpressaoCupom();

// 🔎 detectar impressora automaticamente
function detectarImpressoraCupom(impressoras) {
  return impressoras.find(imp =>
    imp.name.toLowerCase().includes("cupom")
  );
}

router.post("/imprimir", async (req, res) => {
  try {
    const win = global.mainWindow;

    if (!win) {
      return res.status(500).json({
        sucesso: false,
        mensagem: "Janela principal não disponível (não está rodando em Electron)"
      });
    }

    // 1️⃣ buscar impressora salva
    db.get(
      "SELECT valor FROM configuracoes WHERE chave = 'impressora_cupom'",
      async (err, row) => {
        if (err) {
          return res.status(500).json({ sucesso: false });
        }

        let nomeImpressora = row?.valor;

        const impressoras = await win.webContents.getPrintersAsync();

        // 2️⃣ se não tiver salva → detectar automaticamente
        if (!nomeImpressora) {
          const encontrada = detectarImpressoraCupom(impressoras);

          if (encontrada) {
            nomeImpressora = encontrada.name;

            // salvar no banco
            db.run(
              `INSERT INTO configuracoes (chave, valor)
               VALUES ('impressora_cupom', ?)
               ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor`,
              [nomeImpressora]
            );
          }
        }

        // 3️⃣ imprimir
        const printOptions = {
          silent: true,
          printBackground: true
        };

        // Só definir deviceName se tiver impressora configurada
        if (nomeImpressora) {
          printOptions.deviceName = nomeImpressora;
        }

        win.webContents.print(printOptions);

        res.json({
          sucesso: true,
          impressora: nomeImpressora || "padrão do Windows"
        });
      }
    );
  } catch (error) {
    console.error(error);

    res.status(500).json({
      sucesso: false,
      mensagem: error.message
    });
  }
});

/**
 * Monta etapas HTML das vias TEF (texto original).
 * Ordem contínua: loja (estabelecimento) → cliente (portador).
 */
function montarEtapasViasTef({ tipo, comprovanteCliente, comprovanteLoja, papelMm }) {
  const tipoNorm = String(tipo || 'todos').toLowerCase();
  const etapas = [];
  if (tipoNorm === 'loja' || tipoNorm === 'todos') {
    if (comprovanteLoja) {
      etapas.push({
        id: 'loja',
        html: montarHtmlViaTef({
          titulo: 'VIA ESTABELECIMENTO',
          texto: comprovanteLoja,
          papelMm
        })
      });
    }
  }
  if (tipoNorm === 'cliente' || tipoNorm === 'todos') {
    if (comprovanteCliente) {
      etapas.push({
        id: 'cliente',
        html: montarHtmlViaTef({
          titulo: 'VIA PORTADOR',
          texto: comprovanteCliente,
          papelMm
        })
      });
    }
  }
  return etapas;
}

/**
 * TEF-IMPRESSÃO-01 / DESTAXA-REPRINT-03 —
 * Impressão TEF na impressora de cupom do PDV (Electron), sem ESC/POS USB.
 * Body:
 *  - transacaoId, tipo: cliente|loja|todos
 *  - concluidas?: etapas já ok (não duplica)
 *  - danfeHtml?: opcional (sequência contínua com DANFE)
 *  - somenteHtml?: true → devolve HTMLs sem imprimir
 *  - jobId?: chave de fila
 */
router.post('/tef', async (req, res) => {
  try {
    const {
      obterContextoInstalacao,
      exigirContextoInstalacaoAutenticado,
      opcoesSegurancaReimpressao,
      CODIGOS
    } = require('../services/tef/destaxa/destaxaReimpressaoSeguranca');
    const ctx = exigirContextoInstalacaoAutenticado(obterContextoInstalacao(req));
    if (!ctx.ok) {
      return res.status(401).json({
        sucesso: false,
        error: ctx.mensagem,
        codigo: ctx.codigo
      });
    }

    const body = req.body || {};
    const transacaoId = Number(body.transacaoId || body.transacao_id);
    const tipo = String(body.tipo || 'todos').toLowerCase();
    const somenteHtml = body.somenteHtml === true || body.modo === 'html';
    const papelMm = Number(body.papelMm) === 58 ? 58 : 80;
    const concluidas = Array.isArray(body.concluidas) ? body.concluidas : [];
    const danfeHtml = body.danfeHtml ? String(body.danfeHtml) : '';
    const jobId = String(body.jobId || `tef-${transacaoId}-${Date.now()}`);

    if (!Number.isFinite(transacaoId) || transacaoId <= 0) {
      return res.status(400).json({
        sucesso: false,
        error: 'transacaoId obrigatório. Impressão TEF exige vínculo com transação da instalação.',
        codigo: CODIGOS.VINCULO_OBRIGATORIO
      });
    }

    if (!['cliente', 'loja', 'todos'].includes(tipo) && !danfeHtml) {
      return res.status(400).json({
        sucesso: false,
        error: 'Tipo inválido. Use "cliente", "loja" ou "todos".'
      });
    }

    const tefService = require('../services/tef');
    const resultado = await tefService.reimprimirPagamento(
      transacaoId,
      tipo === 'danfe' ? 'todos' : tipo,
      opcoesSegurancaReimpressao(ctx.contexto)
    );

    if (!resultado || resultado.sucesso !== true) {
      const status = resultado && resultado.codigo === 'TEF_TRANSACAO_NAO_ENCONTRADA' ? 404 : 400;
      return res.status(status).json({
        sucesso: false,
        error: (resultado && resultado.mensagem) || 'Comprovante não disponível para impressão.',
        codigo: (resultado && resultado.codigo) || null
      });
    }

    const comprovante_cliente = tipo === 'loja'
      ? null
      : (resultado.comprovanteCliente || (tipo === 'cliente' ? resultado.comprovante : null));
    const comprovante_estabelecimento = tipo === 'cliente'
      ? null
      : (resultado.comprovanteLoja || (tipo === 'loja' ? resultado.comprovante : null));

    const etapas = montarEtapasViasTef({
      tipo: tipo === 'danfe' ? 'todos' : tipo,
      comprovanteCliente: comprovante_cliente,
      comprovanteLoja: comprovante_estabelecimento,
      papelMm
    });

    if (danfeHtml.trim()) {
      etapas.push({ id: 'danfe', html: danfeHtml });
    }

    if (!etapas.length) {
      return res.status(400).json({
        sucesso: false,
        error: 'Nenhuma via imprimível na transação da instalação.',
        codigo: 'TEF_COMPROVANTES_AUSENTES'
      });
    }

    if (somenteHtml) {
      return res.json({
        sucesso: true,
        transacaoId,
        tipo,
        dllChamada: false,
        motor: 'html',
        impressora: null,
        etapas: etapas.map((e) => ({ id: e.id, html: e.html })),
        concluidas
      });
    }

    let deviceName = null;
    try {
      deviceName = await obterImpressoraCupomAsync(db);
    } catch (_) {
      deviceName = null;
    }
    deviceName = nomeImpressoraValido(deviceName);

    if (!deviceName) {
      return res.status(400).json({
        sucesso: false,
        error: 'Impressora de cupom não configurada no PDV.',
        codigo: 'SEM_IMPRESSORA_CUPOM',
        dllChamada: false,
        etapas: etapas.map((e) => ({ id: e.id, html: e.html })),
        pendencia: true
      });
    }

    const impressor = typeof req.app?.locals?.imprimirHtmlCupom === 'function'
      ? req.app.locals.imprimirHtmlCupom
      : (html, nome) => imprimirHtmlCupomElectron(html, nome);

    const sequencia = await filaCupom.enfileirarSequencia({
      jobId,
      deviceName,
      etapas,
      concluidas,
      imprimirHtml: impressor
    });

    return res.status(sequencia.ok ? 200 : 500).json({
      sucesso: sequencia.ok === true,
      success: sequencia.ok === true,
      transacaoId,
      tipo,
      dllChamada: false,
      motor: 'electron-cupom',
      impressora: deviceName,
      jobId,
      codigo: sequencia.codigo,
      etapas: sequencia.etapas,
      concluidas: sequencia.concluidas,
      pendencia: sequencia.pendencia === true,
      nivel: 'instalacao'
    });
  } catch (error) {
    console.error('Erro impressão TEF:', error);
    res.status(500).json({
      sucesso: false,
      error: error.message,
      dllChamada: false
    });
  }
});

router._filaCupomParaTestes = filaCupom;
router._montarEtapasViasTef = montarEtapasViasTef;

module.exports = router;
