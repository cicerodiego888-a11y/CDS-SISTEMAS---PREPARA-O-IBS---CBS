'use strict';

/**
 * DESTAXA-PIX-11 — sync PIX + devolução venda 22 / TEF 10 (NSU 27106).
 * Sem ligar gate global; confirmação manual explícita.
 */
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const OUT = __dirname;
const VENDA_ID = 22;
const TEF_ID = 10;

(async () => {
  const evidencia = {
    startedAt: new Date().toISOString(),
    alvo: { vendaId: VENDA_ID, tefId: TEF_ID, nsu: '27106' }
  };

  const tef28 = require(path.join(ROOT, 'backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao'));
  const {
    sincronizarPixConfirmadoHomologacaoTef28,
    iniciarDevolucaoPixHomologacaoTef28
  } = require(path.join(ROOT, 'backend/services/tef/destaxa/destaxaEstPdvService'));

  let snap = tef28.inspecionarSessaoTef28();
  if (!(snap.sessao && snap.sessao.ativa)) {
    evidencia.ativacao = tef28.ativarSessaoTef28({
      confirmacao_manual_operador: true,
      frase_confirmacao: tef28.FRASE_CONFIRMACAO_ATIVACAO
    });
    snap = tef28.inspecionarSessaoTef28();
  }
  evidencia.sessaoAtiva = Boolean(snap.sessao && snap.sessao.ativa);
  const slotPixAntes = snap?.sessao?.slots?.['TEF27-PIX'] || null;
  evidencia.slotPixAntes = slotPixAntes
    ? {
      estado: slotPixAntes.estado,
      vendaId: slotPixAntes.vendaId,
      tefTransacaoId: slotPixAntes.tefTransacaoId,
      pag: slotPixAntes.fases?.PAGAMENTO?.status || null,
      dev: slotPixAntes.fases?.DEVOLUCAO_PIX?.status || null
    }
    : null;

  if (!evidencia.sessaoAtiva) {
    fs.writeFileSync(path.join(OUT, 'EVIDENCIA-DEVOLUCAO-22.json'), JSON.stringify(evidencia, null, 2));
    console.log(JSON.stringify({ ok: false, etapa: 'sessao', evidencia }, null, 2));
    process.exit(2);
  }

  evidencia.sync = await sincronizarPixConfirmadoHomologacaoTef28({
    slot_id: 'TEF27-PIX',
    venda_id: VENDA_ID,
    tef_transacao_id: TEF_ID,
    confirmacao_manual_operador: true
  }, { origemTef28Autenticada: true });

  snap = tef28.inspecionarSessaoTef28();
  evidencia.menuPosSync = tef28.avaliarAcaoEstornoMenuTef28({
    venda_id: VENDA_ID,
    tef_transacao_id: TEF_ID,
    modalidade: 'pix_tef'
  });
  evidencia.diagPosSync = tef28.diagnosticarProntidaoEstTef28({
    venda_id: VENDA_ID,
    tef_transacao_id: TEF_ID,
    modalidade: 'pix_tef'
  });
  evidencia.slotPixPosSync = snap?.sessao?.slots?.['TEF27-PIX']
    ? {
      estado: snap.sessao.slots['TEF27-PIX'].estado,
      vendaId: snap.sessao.slots['TEF27-PIX'].vendaId,
      tefTransacaoId: snap.sessao.slots['TEF27-PIX'].tefTransacaoId,
      pag: snap.sessao.slots['TEF27-PIX'].fases?.PAGAMENTO?.status || null,
      dev: snap.sessao.slots['TEF27-PIX'].fases?.DEVOLUCAO_PIX?.status || null
    }
    : null;

  if (!evidencia.sync.ok) {
    evidencia.finishedAt = new Date().toISOString();
    fs.writeFileSync(path.join(OUT, 'EVIDENCIA-DEVOLUCAO-22.json'), JSON.stringify(evidencia, null, 2));
    console.log(JSON.stringify({ ok: false, etapa: 'sync', sync: evidencia.sync }, null, 2));
    process.exit(2);
  }

  evidencia.devolucao = await iniciarDevolucaoPixHomologacaoTef28({
    slot_id: 'TEF27-PIX',
    venda_id: VENDA_ID,
    tef_transacao_id: TEF_ID,
    confirmacao_manual_operador: true
  }, { origemTef28Autenticada: true });

  evidencia.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(OUT, 'EVIDENCIA-DEVOLUCAO-22.json'), JSON.stringify(evidencia, null, 2));

  const ok = evidencia.sync.ok === true
    && evidencia.devolucao
    && (evidencia.devolucao.cancelConfirmed === true || evidencia.devolucao.sucesso === true);
  console.log(JSON.stringify({
    ok,
    syncOk: evidencia.sync.ok === true,
    jaSincronizado: evidencia.sync.jaSincronizado === true,
    menuAutorizado: evidencia.menuPosSync?.autorizadoTef28 === true,
    slotPosSync: evidencia.slotPixPosSync,
    devolucaoCodigo: evidencia.devolucao?.codigo || null,
    cancelConfirmed: evidencia.devolucao?.cancelConfirmed === true,
    dll: evidencia.devolucao?.dll_chamada === true,
    mensagem: evidencia.devolucao?.mensagem || null
  }, null, 2));
  process.exit(ok ? 0 : 3);
})().catch((err) => {
  console.error(err);
  fs.writeFileSync(
    path.join(OUT, 'EVIDENCIA-DEVOLUCAO-22.json'),
    JSON.stringify({ ok: false, error: err.message, stack: err.stack }, null, 2)
  );
  process.exit(1);
});
