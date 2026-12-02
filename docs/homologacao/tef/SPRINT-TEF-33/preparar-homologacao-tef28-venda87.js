'use strict';

/**
 * TEF-33 — Preparação operacional NÃO financeira:
 * gate OFF → ativar sessão TEF-28 → sync CRT 87/15 → status final.
 * NÃO executa EST.
 */

const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3');

process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';

const ROOT = path.join(__dirname, '..', '..', '..', '..');
const {
  REAL_TRANSACTION_ENV,
  transacaoRealHabilitada
} = require(path.join(ROOT, 'backend/services/tef/destaxa/destaxaConstantes'));
const {
  CONTRATO_CANCELAMENTO_DESTAXA
} = require(path.join(ROOT, 'backend/services/tef/destaxa/destaxaCancelamentoPolitica'));
const {
  sincronizarGateFinanceiroDoUsuario,
  lerVariavelUsuarioWindows
} = require(path.join(ROOT, 'backend/services/tef/destaxa/destaxaGateEnvBootstrap'));
const tef28 = require(path.join(ROOT, 'backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao'));
const {
  statusBloqueioPdv,
  sincronizarCrtConfirmadoHomologacaoTef28,
  resolverDriverEstTef28ServerSide,
  tefAprovadaParaEstTef28
} = require(path.join(ROOT, 'backend/services/tef/destaxa/destaxaEstPdvService'));

const VENDA_ID = 87;
const TEF_ID = 15;
const DB_PATH = 'C:\\ProgramData\\MercantilFiscal\\dados\\mercadao.db';
const OUT = path.join(__dirname, 'evidencia-preparacao-tef33.json');

function dbGet(sql, params = []) {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(DB_PATH, sqlite3.OPEN_READONLY, (err) => {
      if (err) return reject(err);
      db.get(sql, params, (e, row) => {
        db.close();
        if (e) reject(e);
        else resolve(row || null);
      });
    });
  });
}

async function main() {
  const evidencia = {
    sprint: 'TEF-33',
    registradoEm: new Date().toISOString(),
    est_executado: false,
    crt_chamada: false,
    dll_chamada: false
  };

  const syncGate = sincronizarGateFinanceiroDoUsuario();
  evidencia.gate = {
    user: lerVariavelUsuarioWindows(REAL_TRANSACTION_ENV),
    process: process.env[REAL_TRANSACTION_ENV] || null,
    bootstrap: syncGate,
    transacaoRealHabilitada: transacaoRealHabilitada(),
    estornoComercialHabilitadoNoCds: CONTRATO_CANCELAMENTO_DESTAXA.estornoComercialHabilitadoNoCds
  };

  if (transacaoRealHabilitada() || String(process.env[REAL_TRANSACTION_ENV] || '') === '1') {
    evidencia.ok = false;
    evidencia.codigo = 'TEF33_GATE_AINDA_ON';
    fs.writeFileSync(OUT, JSON.stringify(evidencia, null, 2));
    console.error('GATE AINDA ON — abortar preparação TEF-28');
    process.exit(2);
  }

  const tef = await dbGet(
    `SELECT id, venda_id, status, valor, tipo, nsu, autorizacao, bandeira, adquirente, provedor
     FROM tef_transacoes WHERE id = ?`,
    [TEF_ID]
  );
  const venda = await dbGet(
    `SELECT id, tef_transacao_id, status, total, status_pagamento, cancelada
     FROM vendas WHERE id = ?`,
    [VENDA_ID]
  );
  evidencia.db = { tef, venda };

  if (!tef || !venda) {
    evidencia.ok = false;
    evidencia.codigo = 'TEF33_DB_AUSENTE';
    fs.writeFileSync(OUT, JSON.stringify(evidencia, null, 2));
    process.exit(3);
  }
  if (Number(tef.venda_id) !== VENDA_ID || Number(venda.tef_transacao_id) !== TEF_ID) {
    evidencia.ok = false;
    evidencia.codigo = 'TEF33_VINCULO_DIVERGENTE';
    fs.writeFileSync(OUT, JSON.stringify(evidencia, null, 2));
    process.exit(4);
  }
  if (String(tef.status).toLowerCase() !== 'aprovado'
    || Number(tef.valor) !== 1
    || String(tef.tipo).toLowerCase() !== 'cartao_debito'
    || String(tef.nsu) !== '2906'
    || String(tef.autorizacao) !== '211139') {
    evidencia.ok = false;
    evidencia.codigo = 'TEF33_IDENTIDADE_TEF_DIVERGENTE';
    fs.writeFileSync(OUT, JSON.stringify(evidencia, null, 2));
    process.exit(5);
  }

  const check = tefAprovadaParaEstTef28(tef, VENDA_ID);
  evidencia.tefAprovadaParaEst = check;
  if (!check.ok) {
    evidencia.ok = false;
    evidencia.codigo = check.codigo;
    fs.writeFileSync(OUT, JSON.stringify(evidencia, null, 2));
    process.exit(6);
  }

  // Encerrar sessão prévia se ativa (evita TEF28_SESSAO_JA_ATIVA).
  const antes = tef28.inspecionarSessaoTef28();
  if (antes.sessao && antes.sessao.ativa) {
    evidencia.encerramentoPrevio = tef28.encerrarSessaoTef28({
      motivo: 'TEF33_REPREPARACAO',
      usuarioId: 1,
      usuarioNome: 'tef33'
    });
  }

  const ativacao = tef28.ativarSessaoTef28({
    confirmacao_operador: true,
    frase_confirmacao: tef28.FRASE_CONFIRMACAO_ATIVACAO,
    usuarioId: 1,
    usuarioNome: 'tef33-homologacao'
  });
  evidencia.ativacao = {
    ok: ativacao.ok === true,
    codigo: ativacao.codigo || null,
    mensagem: ativacao.mensagem || null,
    sessaoId: ativacao.sessao && ativacao.sessao.id,
    status: ativacao.sessao && ativacao.sessao.status,
    expiraEm: ativacao.sessao && ativacao.sessao.expiraEm,
    slots: ativacao.sessao && ativacao.sessao.slots
      ? Object.keys(ativacao.sessao.slots)
      : null,
    gates: ativacao.gates || null
  };

  if (!ativacao.ok) {
    evidencia.ok = false;
    evidencia.codigo = ativacao.codigo || 'TEF33_ATIVACAO_FALHOU';
    fs.writeFileSync(OUT, JSON.stringify(evidencia, null, 2));
    console.error('ATIVACAO FALHOU', ativacao.codigo, ativacao.mensagem);
    process.exit(7);
  }

  const sync = await sincronizarCrtConfirmadoHomologacaoTef28({
    slot_id: 'TEF27-DEBITO',
    venda_id: VENDA_ID,
    tef_transacao_id: TEF_ID,
    confirmacao_manual_operador: true
  }, {
    origemTef28Autenticada: true,
    usuarioId: 1
  });
  evidencia.sync = {
    ok: sync.ok === true,
    codigo: sync.codigo || null,
    mensagem: sync.mensagem || null,
    crt_chamada: sync.crt_chamada === true,
    dll_chamada: sync.dll_chamada === true,
    est_executado: sync.est_executado === true,
    slotEstado: sync.slot && sync.slot.estado,
    vendaId: sync.slot && sync.slot.vendaId,
    tefTransacaoId: sync.slot && sync.slot.tefTransacaoId,
    estPermit: sync.slot && sync.slot.fases && sync.slot.fases.EST
      ? sync.slot.fases.EST.status
      : null
  };

  if (!sync.ok) {
    evidencia.ok = false;
    evidencia.codigo = sync.codigo || 'TEF33_SYNC_FALHOU';
    fs.writeFileSync(OUT, JSON.stringify(evidencia, null, 2));
    console.error('SYNC FALHOU', sync.codigo, sync.mensagem);
    process.exit(8);
  }

  const status = statusBloqueioPdv({
    venda_id: VENDA_ID,
    tef_transacao_id: TEF_ID
  });
  evidencia.status = {
    rotulo_menu: status.rotulo_menu,
    modo_permitido: status.modo_permitido,
    motivo_bloqueio: status.motivo_bloqueio,
    mensagem: status.mensagem,
    autorizadoTef28: status.tef28_menu && status.tef28_menu.autorizadoTef28,
    passos_pendentes: status.passos_pendentes,
    slot_tef27_debito: status.slot_tef27_debito,
    estornoComercialHabilitadoNoCds: status.estornoComercialHabilitadoNoCds
  };

  const driver = await resolverDriverEstTef28ServerSide({});
  evidencia.driver = {
    ok: driver.ok === true,
    codigo: driver.codigo || null,
    fonte: driver.fonte || null,
    dll_nativa: driver.dll_nativa === true,
    mensagem: driver.mensagem || null
  };

  const menuOk = status.modo_permitido === 'tef28_homologacao'
    && status.tef28_menu
    && status.tef28_menu.autorizadoTef28 === true
    && !/mock\/bloqueado/i.test(status.rotulo_menu || '');

  const slotOk = status.slot_tef27_debito
    && status.slot_tef27_debito.estado === tef28.ESTADOS_SLOT.PRONTO_REVERSAO
    && Number(status.slot_tef27_debito.vendaId) === VENDA_ID
    && Number(status.slot_tef27_debito.tefTransacaoId) === TEF_ID
    && status.slot_tef27_debito.estPermit === tef28.ESTADOS_PERMIT.ISSUED;

  evidencia.verificacaoFinal = {
    gateOff: !transacaoRealHabilitada(),
    sessaoAtiva: true,
    menuAutorizado: menuOk,
    slotPronto: slotOk,
    driverResolvido: driver.ok === true,
    acaoManualOperador: 'Abrir Histórico → EST venda 87 → confirmar manualmente o EST TEF-28 (não automático).'
  };

  evidencia.ok = evidencia.verificacaoFinal.gateOff
    && evidencia.verificacaoFinal.menuAutorizado
    && evidencia.verificacaoFinal.slotPronto;

  fs.writeFileSync(OUT, JSON.stringify(evidencia, null, 2), 'utf8');
  console.log(JSON.stringify({
    ok: evidencia.ok,
    sessaoId: evidencia.ativacao.sessaoId,
    expiraEm: evidencia.ativacao.expiraEm,
    rotulo_menu: evidencia.status.rotulo_menu,
    slot: evidencia.status.slot_tef27_debito,
    driver: evidencia.driver,
    evidencia: OUT
  }, null, 2));

  process.exit(evidencia.ok ? 0 : 9);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
