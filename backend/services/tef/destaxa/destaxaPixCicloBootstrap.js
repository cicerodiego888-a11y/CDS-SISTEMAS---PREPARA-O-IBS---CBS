'use strict';

/**
 * DESTAXA-PIX-17 — Bootstrap de recuperação do ciclo PIX a partir de fontes oficiais.
 *
 * - SELECT em tef_transacoes (somente leitura)
 * - Ledger TEF-28 readonly (sem mutação)
 * - Rebuild do cache JSON (lock + atomic write)
 * - ZERO TX_START / FINALIZE(9) / consumo de permit / escrita no DB oficial
 */

const fs = require('fs');
const path = require('path');
const ciclo = require('./destaxaPixCicloAutomacao');

function extrairPermitsESlotsDoLedger(ledger) {
  const permits = [];
  const slots = [];
  const sessao = ledger && ledger.sessao;
  if (!sessao || typeof sessao !== 'object') {
    return { permits, slots };
  }

  const slotsMap = sessao.slots && typeof sessao.slots === 'object' ? sessao.slots : {};
  Object.keys(slotsMap).forEach((slotId) => {
    const slot = slotsMap[slotId] || {};
    slots.push({
      nome: slot.slotId || slotId,
      estado: slot.estado || null,
      vendaId: slot.vendaId != null ? slot.vendaId : null
    });
  });

  const listaPermits = Array.isArray(sessao.permits) ? sessao.permits : [];
  listaPermits.forEach((p) => {
    if (!p || typeof p !== 'object') return;
    const status = String(p.status || '').toUpperCase();
    const expirado = status === 'EXPIRADO'
      || p.expirado === true
      || (p.expiraEm && Date.parse(p.expiraEm) < Date.now());
    permits.push({
      permitId: p.id || p.permitId || null,
      status,
      expirado: expirado === true,
      transacaoId: p.transacaoId != null
        ? p.transacaoId
        : (p.tefTransacaoId != null ? p.tefTransacaoId : null),
      slotId: p.slotId || null,
      fase: p.fase || null
    });
  });

  // Enriquecer transacaoId a partir do slot PIX quando permit não traz vínculo.
  const slotPix = slotsMap['TEF27-PIX'] || slotsMap.TEF27PIX;
  if (slotPix && slotPix.tefTransacaoId != null) {
    permits.forEach((p) => {
      if (p.transacaoId == null && String(p.slotId || '').toUpperCase() === 'TEF27-PIX') {
        p.transacaoId = slotPix.tefTransacaoId;
      }
    });
  }

  return { permits, slots };
}

function enriquecerLinhasComLedger(tefTransacoes, permits, slots) {
  const permitByTx = new Map();
  permits.forEach((p) => {
    if (p.transacaoId != null) permitByTx.set(String(p.transacaoId), p);
  });
  const slotPix = (slots || []).find((s) => String(s.nome || '').toUpperCase() === 'TEF27-PIX');
  return (tefTransacoes || []).map((row) => {
    const id = row && row.id != null ? String(row.id) : null;
    const perm = id ? permitByTx.get(id) : null;
    return {
      ...row,
      permitStatus: perm ? perm.status : row.permitStatus,
      slotEstado: slotPix ? slotPix.estado : row.slotEstado
    };
  });
}

function garantirDirCicloComPermissao() {
  const diag = ciclo.diagnosticarPersistenciaCiclo();
  const dir = diag.dirCiclo;
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.pix17-write-probe-${process.pid}`);
    fs.writeFileSync(probe, 'ok', 'utf8');
    fs.unlinkSync(probe);
    return {
      ok: true,
      dir,
      modoPath: diag.modoPath,
      compartilhado: diag.compartilhado,
      caminhoCiclo: diag.caminhoCiclo,
      caminhoCompartilhadoProposto: diag.caminhoCompartilhadoProposto,
      leituraEscritaOk: true
    };
  } catch (error) {
    return {
      ok: false,
      dir,
      modoPath: diag.modoPath,
      compartilhado: diag.compartilhado,
      caminhoCiclo: diag.caminhoCiclo,
      caminhoCompartilhadoProposto: diag.caminhoCompartilhadoProposto,
      leituraEscritaOk: false,
      erro: error && error.message
    };
  }
}

/**
 * Copia legado LOCALAPPDATA → ProgramData se destino vazio.
 * Somente com CDS_TEF_PIX_CICLO_USE_PROGRAMDATA=1.
 * NÃO migra quando CDS_TEF_PIX_CICLO_DIR está definido (override explícito / testes).
 * Não apaga o legado.
 */
function migrarCacheLegadoSeNecessario() {
  const resolucao = ciclo.resolverDirCicloPix();
  if (resolucao.modo !== 'PROGRAMDATA') {
    return {
      migrado: false,
      motivo: resolucao.modo === 'OVERRIDE_ENV'
        ? 'override_env_sem_migracao_automatica'
        : 'modo_compat_sem_flag'
    };
  }
  const destino = ciclo.caminhoEstadoCiclo();
  if (fs.existsSync(destino)) {
    return { migrado: false, motivo: 'destino_ja_existe' };
  }
  const legado = path.join(ciclo.caminhoLegadoCicloPorUsuario(), 'destaxa-pix-ciclo-automacao.json');
  if (!fs.existsSync(legado)) {
    return { migrado: false, motivo: 'legado_ausente' };
  }
  try {
    fs.mkdirSync(path.dirname(destino), { recursive: true });
    fs.copyFileSync(legado, destino);
    return { migrado: true, de: legado, para: destino, legadoPreservado: true };
  } catch (error) {
    return { migrado: false, motivo: 'falha_copia', erro: error && error.message };
  }
}

function lerLedgerReadonly(deps = {}) {
  if (typeof deps.lerLedger === 'function') {
    return deps.lerLedger();
  }
  try {
    const tef28 = require('./destaxaHomologacaoTef28Ativacao');
    return tef28.lerLedgerSnapshotReadOnly();
  } catch (error) {
    return {
      _ledgerAusente: true,
      codigo: error && (error.codigo || error.code),
      mensagem: error && error.message
    };
  }
}

function selectPixReadonly(deps = {}) {
  if (typeof deps.listarPix === 'function') {
    return Promise.resolve().then(() => deps.listarPix());
  }
  const repository = deps.repository || require('../tefRepository');
  return new Promise((resolve, reject) => {
    repository.listarTransacoesPixParaRecuperacaoCiclo((err, rows) => {
      if (err) return reject(err);
      return resolve(rows || []);
    }, deps.opcoesConsultaPix || {});
  });
}

/**
 * Bootstrap completo: path → SELECT → ledger RO → divergências → rebuild → recovery.
 */
async function bootstrapRecuperacaoCicloPix(deps = {}) {
  const inicio = new Date().toISOString();
  const pathInfo = garantirDirCicloComPermissao();
  const migracao = migrarCacheLegadoSeNecessario();

  const cicloAntes = ciclo.lerEstadoCiclo();
  const cacheCorrompido = Boolean(cicloAntes._meta && cicloAntes._meta.corrompido);
  const cacheAusente = Boolean(cicloAntes._meta && cicloAntes._meta.ausente);

  let tefTransacoes = [];
  let selectOk = false;
  let selectErro = null;
  let selectMeta = null;
  try {
    tefTransacoes = await selectPixReadonly(deps);
    selectOk = true;
    selectMeta = tefTransacoes && tefTransacoes._metaConsultaPix
      ? tefTransacoes._metaConsultaPix
      : null;
    if (Array.isArray(tefTransacoes) && tefTransacoes._metaConsultaPix) {
      delete tefTransacoes._metaConsultaPix;
    }
  } catch (error) {
    selectErro = error && error.message;
    tefTransacoes = [];
  }

  const ledger = lerLedgerReadonly(deps);
  const { permits, slots } = ledger && !ledger._ledgerAusente
    ? extrairPermitsESlotsDoLedger(ledger)
    : { permits: [], slots: [] };

  const linhas = enriquecerLinhasComLedger(tefTransacoes, permits, slots);

  const mapa = ciclo.mapearDivergencias({
    ciclo: cicloAntes,
    tefTransacoes: linhas,
    ledgerPermits: permits,
    ledgerSlots: slots
  });

  const consultaIncompleta = Boolean(selectMeta && selectMeta.consultaIncompleta);
  const recuperacaoConcluida = selectOk === true && consultaIncompleta !== true;

  let rebuild = null;
  // PIX-19: consulta incompleta não autoriza rebuild como “recuperação concluída”.
  if (selectOk && recuperacaoConcluida) {
    rebuild = ciclo.reconstruirCicloDeFontesOficiais({
      tefTransacoes: linhas,
      ledgerPermits: permits,
      preservarHistoricoLocal: true
    });
  } else if (selectOk && consultaIncompleta) {
    rebuild = {
      ok: false,
      codigo: 'CONSULTA_PIX_INCOMPLETA',
      escreveuBancoOficial: false,
      escreveuLedger: false,
      comandosFinanceiros: 0,
      motivo: 'maxPaginas atingido — não classificar inconclusivos omitidos como resolvidos'
    };
  }

  const recovery = recuperacaoConcluida
    ? ciclo.recuperarOperacoesPendentesPosRestart({
      maxTentativas: deps.maxTentativas != null ? deps.maxTentativas : 5
    })
    : {
      pendentes: [],
      comandosFinanceiros: 0,
      repetirTxStart: false,
      recuperacaoConcluida: false,
      consultaIncompleta: true
    };

  const bloqueioNovaCobranca = cacheCorrompido
    || consultaIncompleta
    || mapa.divergencias.some((d) => (
      d.tipo === 'DB_APROVADO_CICLO_BLOQUEANDO'
      || d.tipo === 'TEF_PENDENTE_SEM_CICLO'
      || d.tipo === 'PERMIT_CONSUMED_CICLO_PREPARANDO'
      || d.tipo === 'CORRIDA_APROVACAO_VS_CANCEL_LOCAL'
    ))
    || (recovery.pendentes || []).some((p) => ciclo.bloquearNovaCobranca(p.estado));

  return {
    ok: true,
    sprint: 'DESTAXA-PIX-17/18/19',
    inicio,
    path: pathInfo,
    migracao,
    select: {
      somenteLeitura: true,
      escrita: false,
      estrategia: 'paginacao id ASC — abertas + resolvidas; incompleta se maxPaginas',
      sql: 'SELECT … FROM tef_transacoes WHERE tipo LIKE %pix% AND status IN (…) AND id > ? ORDER BY id ASC LIMIT N',
      limit200DescRemovido: true,
      ok: selectOk,
      linhas: linhas.length,
      meta: selectMeta,
      consultaIncompleta,
      recuperacaoConcluida,
      ultimoCursorProcessado: selectMeta && selectMeta.ultimoCursorProcessado != null
        ? selectMeta.ultimoCursorProcessado
        : null,
      totalPaginas: selectMeta && selectMeta.totalPaginas != null
        ? selectMeta.totalPaginas
        : null,
      erro: selectErro
    },
    ledger: {
      somenteLeitura: true,
      mutado: false,
      ausente: Boolean(ledger && ledger._ledgerAusente),
      permits: permits.length,
      slots: slots.length
    },
    cacheAntes: {
      ausente: cacheAusente,
      corrompido: cacheCorrompido,
      operacoes: Object.keys(cicloAntes.operacoes || {}).length
    },
    divergencias: mapa,
    rebuild,
    recovery: {
      pendentes: recovery.pendentes || [],
      comandosFinanceiros: 0,
      repetirTxStart: false,
      recuperacaoConcluida,
      consultaIncompleta
    },
    seguranca: {
      comandosFinanceiros: 0,
      txStart: false,
      finalize9: false,
      consumoPermit: false,
      revogacaoPermit: false,
      escritaBancoOficial: false,
      unknownNuncaCancelado: true,
      cacheCorrompidoBloqueiaNovaCobranca: cacheCorrompido === true,
      consultaIncompletaBloqueiaNovaCobranca: consultaIncompleta === true,
      bloquearNovaCobranca: bloqueioNovaCobranca === true,
      naoClassificarInconclusivoComoResolvido: true
    },
    contratoConsulta: ciclo.contratoConsultaReconciliacao()
  };
}

module.exports = {
  bootstrapRecuperacaoCicloPix,
  garantirDirCicloComPermissao,
  migrarCacheLegadoSeNecessario,
  extrairPermitsESlotsDoLedger,
  enriquecerLinhasComLedger,
  selectPixReadonly,
  lerLedgerReadonly
};
