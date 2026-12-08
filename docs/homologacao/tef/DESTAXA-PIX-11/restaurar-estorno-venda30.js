'use strict';

/**
 * Restaura elegibilidade de devolução PIX (TEF-27/28) da venda 30.
 * - Desliga loop homologação (não gera venda automática).
 * - Cancela venda 31 se ainda estiver aguardando_pagamento sem TEF.
 * - Sincroniza PIX confirmado da venda 30 / TEF 14 → PRONTO_REVERSAO + DEVOLUCAO_PIX.
 * Sem TX_START / cobrança / FINALIZE.
 */
const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3').verbose();
const tef28 = require('../../../../backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao');
const pixLoop = require('../../../../backend/services/tef/destaxa/destaxaPixLoopHomologacao');

const OUT = __dirname;
const DB_PATH = process.env.CDS_DB_PATH
  || 'C:\\ProgramData\\MercantilFiscal\\dados\\mercadao.db';
const VENDA_QUITADA = 30;
const TEF_QUITADA = 14;
const VENDA_LOOP = 31;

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
function dbRun(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function onRun(err) {
      if (err) reject(err);
      else resolve({ changes: this.changes });
    });
  });
}
function dbClose(db) {
  return new Promise((resolve) => db.close(() => resolve()));
}

(async () => {
  const evidencia = {
    registradoEm: new Date().toISOString(),
    dll_chamada: false,
    cobranca: false
  };

  evidencia.loopAntes = pixLoop.loopAtivo();
  evidencia.loopDepois = pixLoop.setLoopAtivo(false);

  const db = await dbOpen();
  try {
    const v30 = await dbGet(
      db,
      `SELECT id, codigo, status, status_pagamento, tef_transacao_id, cancelada
       FROM vendas WHERE id = ?`,
      [VENDA_QUITADA]
    );
    const tef = await dbGet(
      db,
      `SELECT id, venda_id, tipo, status, nsu FROM tef_transacoes WHERE id = ?`,
      [TEF_QUITADA]
    );
    const v31 = await dbGet(
      db,
      `SELECT id, codigo, status, status_pagamento, tef_transacao_id, cancelada
       FROM vendas WHERE id = ?`,
      [VENDA_LOOP]
    );
    evidencia.pre = { v30, tef, v31 };

    if (!v30 || !tef || Number(tef.venda_id) !== VENDA_QUITADA || String(tef.status) !== 'aprovado') {
      evidencia.ok = false;
      evidencia.codigo = 'VENDA30_TEF_INVALIDO';
      fs.writeFileSync(path.join(OUT, 'EVIDENCIA-RESTAURAR-ESTORNO-30.json'), JSON.stringify(evidencia, null, 2));
      console.log(JSON.stringify(evidencia, null, 2));
      process.exit(2);
    }

    if (v31
      && Number(v31.cancelada || 0) === 0
      && String(v31.status) === 'aguardando_pagamento'
      && (v31.tef_transacao_id == null || v31.tef_transacao_id === '')) {
      await dbRun(
        db,
        `UPDATE vendas
         SET status = 'cancelada',
             status_pagamento = 'cancelado',
             cancelada = 1,
             observacao = COALESCE(observacao,'') || ' | cancelada: liberar TEF27-PIX para estorno venda 30'
         WHERE id = ? AND status = 'aguardando_pagamento'`,
        [VENDA_LOOP]
      );
      evidencia.venda31Cancelada = true;
    } else {
      evidencia.venda31Cancelada = false;
      evidencia.venda31Motivo = v31
        ? 'nao elegivel (ja cancelada, paga ou com TEF)'
        : 'ausente';
    }
  } finally {
    await dbClose(db);
  }

  // Garante sessão ativa com DEVOLUCAO_PIX ISSUED (sem destruir se já ok).
  let snap = tef28.lerLedgerSnapshotReadOnly();
  if (!snap.sessao || snap.sessao.status !== 'ATIVA') {
    const ativ = tef28.ativarSessaoTef28({
      confirmacao_operador: true,
      frase_confirmacao: tef28.FRASE_CONFIRMACAO_ATIVACAO,
      usuarioId: 1,
      usuarioNome: 'restaurar-estorno-v30'
    });
    evidencia.ativacao = { ok: ativ.ok === true, codigo: ativ.codigo || null };
    if (!ativ.ok) {
      evidencia.ok = false;
      evidencia.codigo = ativ.codigo || 'ATIVACAO_FALHOU';
      fs.writeFileSync(path.join(OUT, 'EVIDENCIA-RESTAURAR-ESTORNO-30.json'), JSON.stringify(evidencia, null, 2));
      console.log(JSON.stringify(evidencia, null, 2));
      process.exit(2);
    }
  }

  const sync = tef28.sincronizarPixConfirmadoNoSlotTef28({
    slot_id: 'TEF27-PIX',
    venda_id: VENDA_QUITADA,
    tef_transacao_id: TEF_QUITADA,
    confirmacao_manual_operador: true,
    modalidade: 'pix',
    valor_centavos: 100
  });
  evidencia.sync = {
    ok: sync.ok === true,
    codigo: sync.codigo || null,
    mensagem: sync.mensagem || null,
    jaSincronizado: sync.jaSincronizado === true,
    devolucaoPermitIssuido: sync.devolucaoPermitIssuido === true
  };

  const menu = tef28.avaliarAcaoEstornoMenuTef28({
    venda_id: VENDA_QUITADA,
    tef_transacao_id: TEF_QUITADA,
    modalidade: 'pix',
    tipo_tef: 'pix_tef'
  });
  evidencia.menu = {
    autorizadoTef28: menu.autorizadoTef28 === true,
    caminho: menu.caminho || null,
    codigo: menu.codigo || null,
    mensagem: menu.mensagem || null,
    slotId: menu.slotId || null
  };

  snap = tef28.lerLedgerSnapshotReadOnly();
  const slot = snap.sessao && snap.sessao.slots && snap.sessao.slots['TEF27-PIX'];
  evidencia.slot = slot ? {
    estado: slot.estado,
    vendaId: slot.vendaId,
    tefTransacaoId: slot.tefTransacaoId,
    devolucao: slot.fases && slot.fases.DEVOLUCAO_PIX
      ? slot.fases.DEVOLUCAO_PIX.status
      : null
  } : null;

  evidencia.ok = sync.ok === true && menu.autorizadoTef28 === true;
  evidencia.codigo = evidencia.ok ? null : (sync.codigo || menu.codigo || 'ESTORNO_AINDA_BLOQUEADO');
  evidencia.mensagem = evidencia.ok
    ? 'Venda 30 pronta para Devolução PIX (TEF-28). Loop desligado.'
    : 'Falha ao restaurar estorno — ver sync/menu.';

  fs.writeFileSync(path.join(OUT, 'EVIDENCIA-RESTAURAR-ESTORNO-30.json'), JSON.stringify(evidencia, null, 2));
  console.log(JSON.stringify({
    ok: evidencia.ok,
    codigo: evidencia.codigo,
    mensagem: evidencia.mensagem,
    loopAtivo: pixLoop.loopAtivo(),
    venda31Cancelada: evidencia.venda31Cancelada,
    sync: evidencia.sync,
    menu: evidencia.menu,
    slot: evidencia.slot
  }, null, 2));
  process.exit(evidencia.ok ? 0 : 2);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
