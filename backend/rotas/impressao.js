const express = require("express");
const router = express.Router();
const db = require("../database");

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
 * DESTAXA-REPRINT-03 — impressão TEF vinculada à transação da instalação.
 * Auth já exigida em app.use('/api/impressao', verificarToken, ...).
 * Não aceita texto arbitrário como comprovante autorizado.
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

    if (!Number.isFinite(transacaoId) || transacaoId <= 0) {
      return res.status(400).json({
        sucesso: false,
        error: 'transacaoId obrigatório. Impressão TEF exige vínculo com transação da instalação.',
        codigo: CODIGOS.VINCULO_OBRIGATORIO
      });
    }

    if (!['cliente', 'loja', 'todos'].includes(tipo)) {
      return res.status(400).json({
        sucesso: false,
        error: 'Tipo inválido. Use "cliente", "loja" ou "todos".'
      });
    }

    // Texto enviado pelo cliente NÃO autoriza impressão — só a TX local.
    const tefService = require('../services/tef');
    const resultado = await tefService.reimprimirPagamento(
      transacaoId,
      tipo,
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

    if (!comprovante_cliente && !comprovante_estabelecimento) {
      return res.status(400).json({
        sucesso: false,
        error: 'Nenhuma via imprimível na transação da instalação.',
        codigo: 'TEF_COMPROVANTES_AUSENTES'
      });
    }

    const escpos = require('escpos');
    escpos.USB = require('escpos-usb');

    const device = new escpos.USB();

    const printer = new escpos.Printer(device, {
      encoding: 'GB18030'
    });

    device.open((err) => {
      if (err) {
        console.error('Erro impressora TEF:', err);
        return res.status(500).json({
          error: err.message || 'Falha na comunicação com a impressora térmica.'
        });
      }

      printer
        .align('CT')
        .style('B')
        .size(1, 1)
        .text('COMPROVANTE TEF')
        .text('------------------------------')
        .style('NORMAL')
        .align('LT');

      if (comprovante_cliente) {
        printer
          .text('VIA CLIENTE')
          .text('------------------------------');
        String(comprovante_cliente)
          .split('\n')
          .forEach((linha) => printer.text(linha));
        printer.text(' ');
      }

      if (comprovante_estabelecimento) {
        printer
          .text('VIA ESTABELECIMENTO')
          .text('------------------------------');
        String(comprovante_estabelecimento)
          .split('\n')
          .forEach((linha) => printer.text(linha));
      }

      printer
        .text(' ')
        .text(' ')
        .cut()
        .close();

      res.json({
        success: true,
        sucesso: true,
        transacaoId,
        tipo,
        dllChamada: false,
        nivel: 'instalacao'
      });
    });
  } catch (error) {
    console.error('Erro impressão TEF:', error);
    res.status(500).json({
      error: error.message
    });
  }
});

module.exports = router;
