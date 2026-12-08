'use strict';

/**
 * Loop de homologação PIX Destaxa.
 * Preparação manual (liberarEPreparar) cria próxima venda/permit sem cobrança.
 *
 * IMPORTANTE (TEF-27 / estorno): NÃO rearma automaticamente após quitação.
 * Encerrar a sessão nesse momento revoga DEVOLUCAO_PIX e bloqueia estorno
 * da venda acabada de quitar. Próximo teste só após devolução confirmada
 * ou liberação explícita do operador.
 *
 * Ligar: DESTAXA_PIX_LOOP_HOMOLOGACAO=1 (env) ou setLoopAtivo(true).
 * Skip janela de estorno (só se PO autorizar): DESTAXA_PIX_LOOP_SKIP_REFUND=1.
 */
const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3').verbose();

const {
  REAL_TRANSACTION_ENV,
  VALOR_HOMOLOGACAO_CENTAVOS,
  inspecionarGateFinanceiro
} = require('./destaxaConstantes');
const tef28 = require('./destaxaHomologacaoTef28Ativacao');

/** Default OFF — exige habilitação explícita; evita roubar TEF27-PIX do estorno. */
let ATIVO = false;

const ROOT = path.resolve(__dirname, '../../../..');
const DB_PATH = process.env.CDS_DB_PATH
  || 'C:\\ProgramData\\MercantilFiscal\\dados\\mercadao.db';
const SLOT_PIX = 'TEF27-PIX';

function loopAtivo() {
  const env = String(process.env.DESTAXA_PIX_LOOP_HOMOLOGACAO || '').trim().toLowerCase();
  if (env === '0' || env === 'false' || env === 'off') return false;
  if (env === '1' || env === 'true' || env === 'on') return true;
  return ATIVO === true;
}

function setLoopAtivo(valor) {
  ATIVO = valor === true;
  return loopAtivo();
}

function dbOpen() {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(DB_PATH, (err) => (err ? reject(err) : resolve(db)));
  });
}

function dbGet(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row || null)));
  });
}

function dbAll(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])));
  });
}

function dbRun(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function onRun(err) {
      if (err) reject(err);
      else resolve({ lastID: this.lastID, changes: this.changes });
    });
  });
}

function dbClose(db) {
  return new Promise((resolve) => db.close(() => resolve()));
}

function atualizarAlvosPix07(alvo) {
  const backendPath = path.join(__dirname, 'destaxaPix07RecuperacaoVenda.js');
  const frontPath = path.join(ROOT, 'frontend/pdv/js/pdvPix07RecuperacaoVenda.js');
  const backend = fs.readFileSync(backendPath, 'utf8');
  const front = fs.readFileSync(frontPath, 'utf8');

  const backendNovo = backend.replace(
    /const ALVO = Object\.freeze\(\{[\s\S]*?\}\);/,
    `const ALVO = Object.freeze({
  vendaId: ${alvo.vendaId},
  codigo: '${alvo.codigo}',
  sessaoId: '${alvo.sessaoId}',
  permitId: '${alvo.permitId}',
  slotId: 'TEF27-PIX',
  fase: 'PAGAMENTO',
  operacao: 'PIX',
  valorCentavos: VALOR_HOMOLOGACAO_CENTAVOS,
  produtoHomologacaoId: 230
});`
  );
  if (backendNovo === backend) {
    throw new Error('PIX_LOOP: falha ao atualizar ALVO backend.');
  }
  const frontNovo = front.replace(
    /const ALVO = Object\.freeze\(\{[\s\S]*?\}\);/,
    `const ALVO = Object.freeze({
    vendaId: ${alvo.vendaId},
    codigo: '${alvo.codigo}',
    sessaoId: '${alvo.sessaoId}',
    permitId: '${alvo.permitId}',
    slotId: 'TEF27-PIX',
    valorCentavos: 100
  });`
  );
  if (frontNovo === front) {
    throw new Error('PIX_LOOP: falha ao atualizar ALVO frontend.');
  }
  fs.writeFileSync(backendPath, backendNovo);
  fs.writeFileSync(frontPath, frontNovo);
  return { backendPath, frontPath };
}

/**
 * Marca TEFs PIX pendentes sem NSU como nao_realizada (sem inventar aprovação).
 */
async function encerrarTefsPendentesSemNsu(db, motivo) {
  const pendentes = await dbAll(
    db,
    `SELECT id, venda_id, status, nsu, autorizacao
     FROM tef_transacoes
     WHERE lower(COALESCE(tipo,'')) LIKE '%pix%'
       AND lower(COALESCE(status,'')) IN ('pendente','processando','iniciada','em_curso','timeout','inconclusivo')
       AND nsu IS NULL
       AND autorizacao IS NULL`
  );
  const encerrados = [];
  for (const tef of pendentes) {
    await dbRun(
      db,
      `UPDATE tef_transacoes
       SET status = 'nao_realizada',
           codigo_resposta = COALESCE(codigo_resposta, '09'),
           mensagem_resposta = ?,
           atualizado_em = CURRENT_TIMESTAMP
       WHERE id = ?
         AND nsu IS NULL
         AND autorizacao IS NULL`,
      [String(motivo || 'PIX_LOOP: limpeza pré-nova tentativa').slice(0, 240), tef.id]
    );
    encerrados.push(tef.id);
  }
  return encerrados;
}

async function criarVendaHomologacao(db, origemTag) {
  const caixa = await dbGet(
    db,
    `SELECT id, caixa_id, terminal_id, operador_id
     FROM caixa_sessoes
     WHERE fechado_em IS NULL
       AND lower(COALESCE(status,'')) IN ('aberto','aberta','open')
     ORDER BY id DESC LIMIT 1`
  );
  const produto = await dbGet(db, `SELECT id FROM produtos WHERE id = 230`)
    || await dbGet(db, `SELECT id FROM produtos ORDER BY id ASC LIMIT 1`);
  if (!produto) {
    return { ok: false, codigo: 'PIX_LOOP_PRODUTO_AUSENTE' };
  }
  const stamp = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
  const codigo = `VND-PIXLOOP-${stamp}`;
  const ymd = new Date().toISOString().slice(0, 10);
  await dbRun(db, 'BEGIN');
  try {
    const vendaIns = await dbRun(
      db,
      `INSERT INTO vendas (
         codigo, data_venda, total, desconto, forma_pagamento, status,
         caixa_id, cancelada, terminal_id, operador_id, caixa_sessao_id,
         status_pagamento, valor_fiscal, valor_nao_fiscal, tipo_venda,
         status_venda, origem, valor_outros, observacao
       ) VALUES (
         ?, ?, 1.00, 0, 'pix_tef', 'aguardando_pagamento',
         ?, 0, ?, ?, ?,
         'aguardando_pagamento', 1.00, 0, 'BALCAO',
         'ABERTA', ?, 0,
         'Homologação PIX Destaxa — loop multi-teste; sem cobrança nesta preparação'
       )`,
      [
        codigo,
        ymd,
        caixa ? caixa.caixa_id : null,
        caixa ? caixa.terminal_id : null,
        caixa ? caixa.operador_id : 1,
        caixa ? caixa.id : null,
        String(origemTag || 'DESTAXA-PIX-LOOP').slice(0, 40)
      ]
    );
    const vendaId = vendaIns.lastID;
    await dbRun(
      db,
      `INSERT INTO vendas_itens (
         venda_id, produto_id, quantidade, preco_unitario, desconto_percentual, desconto_atacado,
         tipo_preco, subtotal, item_fiscal, quantidade_fiscal, quantidade_nao_fiscal,
         valor_fiscal, valor_nao_fiscal, modo_venda, tipo_venda, preco_unitario_interno,
         desconto_valor, desconto_manual, quantidade_baixa_fiscal, quantidade_baixa_nao_fiscal
       ) VALUES (?, ?, 1, 1, 0, 0, 'varejo', 1, 1, 1, 0, 1, 0, 'unidade', 'UNIDADE', 1, 0, 0, 0, 0)`,
      [vendaId, produto.id]
    );
    await dbRun(db, 'COMMIT');
    const venda = await dbGet(
      db,
      `SELECT id, codigo, total, status, status_pagamento, cancelada, tef_transacao_id
       FROM vendas WHERE id = ?`,
      [vendaId]
    );
    return { ok: true, venda };
  } catch (error) {
    try { await dbRun(db, 'ROLLBACK'); } catch (_) { /* ignore */ }
    throw error;
  }
}

function resumirPix(sessao) {
  const slot = sessao && sessao.slots ? sessao.slots[SLOT_PIX] : null;
  if (!slot) return null;
  const pag = slot.fases && slot.fases.PAGAMENTO ? slot.fases.PAGAMENTO : null;
  return {
    estado: slot.estado,
    vendaId: slot.vendaId,
    tefTransacaoId: slot.tefTransacaoId == null ? null : slot.tefTransacaoId,
    pagamento: pag ? {
      permitId: pag.permitId,
      status: pag.status,
      consumidoEm: pag.consumidoEm || null,
      resultado: pag.resultado || null,
      valorCentavos: pag.valorCentavos
    } : null
  };
}

/**
 * Libera o slot PIX e prepara a próxima tentativa (sem cobrança).
 */
async function liberarEPrepararProximaTentativa(opcoes = {}) {
  const motivo = String(opcoes.motivo || 'PIX_LOOP_LIBERACAO_MULTI_TESTE').slice(0, 120);
  const evidencia = {
    registradoEm: new Date().toISOString(),
    loopAtivo: loopAtivo(),
    motivo,
    dll_chamada: false,
    cobrancaExecutada: false
  };

  if (!loopAtivo() && opcoes.forcar !== true) {
    return { ok: false, codigo: 'PIX_LOOP_DESLIGADO', evidencia };
  }

  const gate = inspecionarGateFinanceiro();
  if (gate.habilitado === true) {
    process.env[REAL_TRANSACTION_ENV] = '0';
  }

  const ledgerAntes = tef28.lerLedgerSnapshotReadOnly();
  evidencia.pre = {
    sessao: ledgerAntes.sessao ? {
      id: ledgerAntes.sessao.id,
      status: ledgerAntes.sessao.status
    } : null,
    pix: resumirPix(ledgerAntes.sessao)
  };

  const db = await dbOpen();
  try {
    evidencia.tefsEncerrados = await encerrarTefsPendentesSemNsu(
      db,
      `${motivo}: TEF pendente sem NSU`
    );

    if (ledgerAntes.sessao && ledgerAntes.sessao.status === 'ATIVA') {
      const enc = tef28.encerrarSessaoTef28({
        motivo,
        usuarioId: 1,
        usuarioNome: 'destaxa-pix-loop'
      });
      evidencia.encerramento = {
        ok: enc.ok === true,
        codigo: enc.codigo || null,
        permitsRevogados: enc.permitsRevogados || null
      };
      if (!enc.ok) {
        return { ok: false, codigo: enc.codigo || 'PIX_LOOP_ENCERRAR_FALHOU', evidencia };
      }
    }

    const ativacao = tef28.ativarSessaoTef28({
      confirmacao_operador: true,
      frase_confirmacao: tef28.FRASE_CONFIRMACAO_ATIVACAO,
      usuarioId: 1,
      usuarioNome: 'destaxa-pix-loop'
    });
    evidencia.ativacao = {
      ok: ativacao.ok === true,
      codigo: ativacao.codigo || null,
      sessaoId: ativacao.sessao ? ativacao.sessao.id : null
    };
    if (!ativacao.ok) {
      return { ok: false, codigo: ativacao.codigo || 'PIX_LOOP_ATIVACAO_FALHOU', evidencia };
    }

    const vendaCriada = await criarVendaHomologacao(db, 'DESTAXA-PIX-LOOP');
    evidencia.vendaNova = vendaCriada;
    if (!vendaCriada.ok) {
      return { ok: false, codigo: vendaCriada.codigo || 'PIX_LOOP_VENDA_FALHOU', evidencia };
    }

    const vinculo = tef28.vincularVendaAoSlotTef28({
      slot_id: SLOT_PIX,
      venda_id: Number(vendaCriada.venda.id),
      confirmacao_manual_operador: true
    });
    evidencia.vinculo = {
      ok: vinculo.ok === true,
      codigo: vinculo.codigo || null
    };
    if (!vinculo.ok) {
      return { ok: false, codigo: vinculo.codigo || 'PIX_LOOP_VINCULO_FALHOU', evidencia };
    }

    const ledgerDepois = tef28.lerLedgerSnapshotReadOnly();
    const pix = resumirPix(ledgerDepois.sessao);
    if (!pix
      || pix.estado !== 'PRONTO_PAGAMENTO'
      || Number(pix.vendaId) !== Number(vendaCriada.venda.id)
      || !pix.pagamento
      || pix.pagamento.status !== 'ISSUED'
      || Number(pix.pagamento.valorCentavos) !== VALOR_HOMOLOGACAO_CENTAVOS) {
      evidencia.pos = { pix, sessao: ledgerDepois.sessao && { id: ledgerDepois.sessao.id } };
      return { ok: false, codigo: 'PIX_LOOP_POS_INVALIDO', evidencia };
    }

    const alvo = {
      vendaId: Number(vendaCriada.venda.id),
      codigo: String(vendaCriada.venda.codigo),
      sessaoId: String(ledgerDepois.sessao.id),
      permitId: String(pix.pagamento.permitId),
      slotId: SLOT_PIX,
      valorCentavos: 100
    };
    evidencia.alvoNovo = alvo;
    evidencia.atualizacaoPix07 = atualizarAlvosPix07(alvo);
    evidencia.pos = {
      sessao: {
        id: ledgerDepois.sessao.id,
        status: ledgerDepois.sessao.status,
        expiraEm: ledgerDepois.sessao.expiraEm
      },
      pix
    };
    evidencia.ok = true;
    evidencia.mensagem = `PIX loop pronto: venda ${alvo.vendaId} / permit ISSUED. Reinicie o PDV se o botão PIX-07 ainda mostrar venda antiga.`;
    return { ok: true, alvo, evidencia };
  } finally {
    await dbClose(db);
  }
}

function skipRefundWindowEnabled() {
  const env = String(process.env.DESTAXA_PIX_LOOP_SKIP_REFUND || '').trim().toLowerCase();
  return env === '1' || env === 'true' || env === 'on';
}

/**
 * Após quitação comercial PIX.
 * Por padrão NÃO rearma: preserva TEF27-PIX / DEVOLUCAO_PIX para estorno.
 * Só prepara próxima se DESTAXA_PIX_LOOP_SKIP_REFUND=1 (PO explícito).
 */
async function aposPixQuitadoPrepararProxima({ vendaId, tefTransacaoId } = {}) {
  if (!loopAtivo()) {
    return { ok: false, codigo: 'PIX_LOOP_DESLIGADO', skipped: true };
  }
  if (!skipRefundWindowEnabled()) {
    return {
      ok: true,
      skipped: true,
      codigo: 'PIX_LOOP_AGUARDA_DEVOLUCAO',
      mensagem: 'Quitação OK — TEF27-PIX preservado para estorno/devolução. '
        + 'Próxima tentativa só após devolução confirmada ou liberarEPreparar manual.',
      vendaId: Number(vendaId) || null,
      tefTransacaoId: Number(tefTransacaoId) || null
    };
  }
  return liberarEPrepararProximaTentativa({
    motivo: `PIX_LOOP_POS_QUITACAO_SKIP_REFUND_VENDA_${Number(vendaId) || 0}_TEF_${Number(tefTransacaoId) || 0}`,
    forcar: true
  });
}

/**
 * Após devolução PIX confirmada — aí sim pode rearmar a próxima tentativa.
 */
async function aposDevolucaoPixPrepararProxima({ vendaId, tefTransacaoId } = {}) {
  if (!loopAtivo()) {
    return { ok: false, codigo: 'PIX_LOOP_DESLIGADO', skipped: true };
  }
  return liberarEPrepararProximaTentativa({
    motivo: `PIX_LOOP_POS_DEVOLUCAO_VENDA_${Number(vendaId) || 0}_TEF_${Number(tefTransacaoId) || 0}`,
    forcar: true
  });
}

module.exports = {
  loopAtivo,
  setLoopAtivo,
  liberarEPrepararProximaTentativa,
  aposPixQuitadoPrepararProxima,
  aposDevolucaoPixPrepararProxima,
  skipRefundWindowEnabled,
  atualizarAlvosPix07
};
