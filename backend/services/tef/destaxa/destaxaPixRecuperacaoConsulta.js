'use strict';

/**
 * DESTAXA-PIX-18/19 — Contrato, paginação e classificação financeira PIX (somente SELECT).
 *
 * PIX-18: nenhuma aberta/inconclusiva fora por LIMIT 200 DESC.
 * PIX-19: maxPaginas incompleto ≠ recuperação concluída; nao_realizada sem presunção.
 */

const PIX_TIPO_REPRESENTACOES = Object.freeze([
  'pix',
  'pix_tef',
  'PIX',
  'PIX_TEF',
  'pix-tef',
  'Pix',
  'pagamento_pix'
]);

/** Predicado SQL de tipo PIX (coluna `tipo`; provedor não é identificador exclusivo). */
const SQL_PRED_TIPO_PIX = `lower(COALESCE(tipo, '')) LIKE '%pix%'`;

/**
 * Estados que DEVEM ser recuperados por completo (idade irrelevante).
 * Inclui grafias usadas em loops/homologação além do contrato STATUS.
 */
const STATUS_PIX_ABERTOS_INCONCLUSIVOS = Object.freeze([
  'pendente',
  'pending',
  'processando',
  'iniciada',
  'em_curso',
  'aguardando_pagamento',
  'timeout',
  'inconclusivo',
  'unknown',
  'erro',
  'error'
]);

/** Estados resolvidos necessários para SoT (NSU/aprovação/negação/cancel). */
const STATUS_PIX_RESOLVIDOS = Object.freeze([
  'aprovado',
  'negado',
  'cancelado',
  'nao_realizada'
]);

const PAGE_SIZE_PADRAO = 200;
const MAX_PAGINAS_PADRAO = 5000; // proteção de laço; 200*5000 = 1e6 linhas

/**
 * Classificação canônica dos status financeiros PIX no CDS (PIX-19).
 * `nao_realizada` NUNCA presume ausência de pagamento só pelo nome.
 */
const CLASSIFICACAO_ESTADOS_PIX = Object.freeze({
  pendente: {
    significado: 'Cobrança/autorização em aberto no CDS; desfecho financeiro não confirmado',
    evidenciaTerminal: 'NSU/autorização de aprovação, negação protocolar ou cancelamento confirmado',
    exigeReconciliacao: true,
    podeNovaCobranca: false,
    grupo: 'aberto_inconclusivo'
  },
  pending: {
    significado: 'Sinônimo EN de pendente',
    evidenciaTerminal: 'Idem pendente',
    exigeReconciliacao: true,
    podeNovaCobranca: false,
    grupo: 'aberto_inconclusivo'
  },
  processando: {
    significado: 'Operação em processamento no adapter/host',
    evidenciaTerminal: 'Desfecho aprovado/negado/cancelado persistido',
    exigeReconciliacao: true,
    podeNovaCobranca: false,
    grupo: 'aberto_inconclusivo'
  },
  iniciada: {
    significado: 'TX iniciada; ainda sem quitação',
    evidenciaTerminal: 'Desfecho financeiro persistido',
    exigeReconciliacao: true,
    podeNovaCobranca: false,
    grupo: 'aberto_inconclusivo'
  },
  em_curso: {
    significado: 'Fluxo CRT/PIX em curso (continuidade)',
    evidenciaTerminal: 'FINALIZE confirmado ou negação/cancel protocolar',
    exigeReconciliacao: true,
    podeNovaCobranca: false,
    grupo: 'aberto_inconclusivo'
  },
  aguardando_pagamento: {
    significado: 'Aguardando liquidação PIX / QR',
    evidenciaTerminal: 'NSU/txid de aprovação ou recusa/cancel confirmados',
    exigeReconciliacao: true,
    podeNovaCobranca: false,
    grupo: 'aberto_inconclusivo'
  },
  timeout: {
    significado: 'Timeout operacional local — NÃO é cancelamento nem ausência de pagamento',
    evidenciaTerminal: 'Consulta/reconciliação com evidência financeira ou inexistência conclusiva',
    exigeReconciliacao: true,
    podeNovaCobranca: false,
    grupo: 'aberto_inconclusivo'
  },
  inconclusivo: {
    significado: 'Resultado indeterminado no CDS',
    evidenciaTerminal: 'Evidência financeira ou inexistência conclusiva na adquirente',
    exigeReconciliacao: true,
    podeNovaCobranca: false,
    grupo: 'aberto_inconclusivo'
  },
  unknown: {
    significado: 'Estado financeiro UNKNOWN (recovery/timeout)',
    evidenciaTerminal: 'Reclassificação com NSU/autorização ou inexistência conclusiva',
    exigeReconciliacao: true,
    podeNovaCobranca: false,
    grupo: 'aberto_inconclusivo'
  },
  erro: {
    significado: 'Erro técnico na operação; pode haver cobrança lateral',
    evidenciaTerminal: 'Reconciliação com SoT financeira',
    exigeReconciliacao: true,
    podeNovaCobranca: false,
    grupo: 'aberto_inconclusivo'
  },
  error: {
    significado: 'Sinônimo EN de erro',
    evidenciaTerminal: 'Idem erro',
    exigeReconciliacao: true,
    podeNovaCobranca: false,
    grupo: 'aberto_inconclusivo'
  },
  aprovado: {
    significado: 'Pagamento aprovado no CDS',
    evidenciaTerminal: 'NSU e/ou autorização (preservar sempre)',
    exigeReconciliacao: false,
    podeNovaCobranca: false,
    grupo: 'terminal_financeiro'
  },
  negado: {
    significado: 'Pagamento negado pela adquirente/fluxo',
    evidenciaTerminal: 'Registro de negação persistido',
    exigeReconciliacao: false,
    podeNovaCobranca: true,
    grupo: 'terminal_financeiro'
  },
  cancelado: {
    significado: 'Cancelamento confirmado (≠ estorno)',
    evidenciaTerminal: 'Confirmação protocolar de cancelamento',
    exigeReconciliacao: false,
    podeNovaCobranca: true,
    grupo: 'terminal_financeiro'
  },
  nao_realizada: {
    significado: 'Status administrativo CDS: tentativa marcada sem existência financeira comprovada — NÃO presume sozinho que o PSP não cobrou',
    evidenciaTerminal: 'Evidência conclusiva de inexistência (ex. financialState INEXISTENT) OU, em conflito, NSU/autorização exigindo reconciliação',
    exigeReconciliacao: true,
    podeNovaCobranca: false,
    grupo: 'administrativo_sensivel',
    naoPresumirAusenciaPagamento: true
  }
});

function temEvidenciaFinanceira({ nsu, autorizacao } = {}) {
  return (nsu != null && String(nsu).trim() !== '')
    || (autorizacao != null && String(autorizacao).trim() !== '');
}

function temEvidenciaInexistenciaConclusiva({ financialState, evidenciaInexistenciaConclusiva } = {}) {
  if (evidenciaInexistenciaConclusiva === true) return true;
  const fs = String(financialState || '').toUpperCase();
  return fs === 'INEXISTENT' || fs === 'CONFIRMED_INEXISTENT' || fs === 'NAO_EXISTE';
}

/**
 * Classifica um status TEF PIX com evidências (sem mutar banco).
 */
function classificarEstadoFinanceiroPix(entrada = {}) {
  const status = String(entrada.status || '').toLowerCase().trim();
  const base = CLASSIFICACAO_ESTADOS_PIX[status] || {
    significado: `Status não catalogado: ${status || '(vazio)'}`,
    evidenciaTerminal: 'Reconciliação manual',
    exigeReconciliacao: true,
    podeNovaCobranca: false,
    grupo: 'desconhecido'
  };

  const evidenciaFinanceira = temEvidenciaFinanceira(entrada);
  const inexistenciaConclusiva = temEvidenciaInexistenciaConclusiva(entrada);
  const abertos = STATUS_PIX_ABERTOS_INCONCLUSIVOS;

  // NSU/autorização em status aberto ⇒ preservar como APROVADO (nunca “resolvido” como sumido).
  if (status === 'aprovado' || (evidenciaFinanceira && abertos.includes(status))) {
    return {
      status,
      significado: status === 'aprovado'
        ? base.significado
        : `${base.significado} — NSU/autorização presente: preservar como aprovado`,
      evidenciaTerminal: CLASSIFICACAO_ESTADOS_PIX.aprovado.evidenciaTerminal,
      grupo: 'terminal_financeiro',
      cicloEstado: 'APROVADO',
      terminal: true,
      exigeReconciliacao: false,
      podeNovaCobranca: false,
      evidenciaFinanceira: true,
      inexistenciaConclusiva: false
    };
  }

  if (status === 'negado') {
    return {
      status,
      ...base,
      cicloEstado: 'NEGADO',
      terminal: true,
      evidenciaFinanceira,
      inexistenciaConclusiva: false
    };
  }

  if (status === 'cancelado') {
    return {
      status,
      ...base,
      cicloEstado: 'CANCELADO_CONFIRMADO',
      terminal: true,
      evidenciaFinanceira,
      inexistenciaConclusiva: false
    };
  }

  if (status === 'nao_realizada') {
    if (evidenciaFinanceira) {
      return {
        status,
        ...base,
        cicloEstado: 'RECONCILIACAO_PENDENTE',
        terminal: false,
        exigeReconciliacao: true,
        podeNovaCobranca: false,
        evidenciaFinanceira: true,
        conflito: 'NAO_REALIZADA_COM_NSU_OU_AUTORIZACAO',
        mensagem: 'nao_realizada com evidência financeira — não presumir ausência; reconciliar'
      };
    }
    if (inexistenciaConclusiva) {
      return {
        status,
        ...base,
        cicloEstado: 'NEGADO',
        terminal: true,
        exigeReconciliacao: false,
        podeNovaCobranca: true,
        evidenciaFinanceira: false,
        inexistenciaConclusiva: true,
        mensagem: 'nao_realizada com evidência conclusiva de inexistência'
      };
    }
    return {
      status,
      ...base,
      cicloEstado: 'RECONCILIACAO_PENDENTE',
      terminal: false,
      exigeReconciliacao: true,
      podeNovaCobranca: false,
      evidenciaFinanceira: false,
      inexistenciaConclusiva: false,
      mensagem: 'nao_realizada sem prova financeira nem inexistência conclusiva — não liberar nova cobrança'
    };
  }

  if (status === 'timeout') {
    return {
      status,
      ...base,
      cicloEstado: 'TIMEOUT',
      terminal: false,
      evidenciaFinanceira,
      inexistenciaConclusiva: false
    };
  }

  if (status === 'inconclusivo' || status === 'unknown') {
    return {
      status,
      ...base,
      cicloEstado: 'UNKNOWN',
      terminal: false,
      evidenciaFinanceira,
      inexistenciaConclusiva: false
    };
  }

  if (status === 'erro' || status === 'error' || abertos.includes(status)) {
    return {
      status,
      ...base,
      cicloEstado: 'RECONCILIACAO_PENDENTE',
      terminal: false,
      evidenciaFinanceira,
      inexistenciaConclusiva: false
    };
  }

  return {
    status,
    ...base,
    cicloEstado: 'RECONCILIACAO_PENDENTE',
    terminal: false,
    evidenciaFinanceira,
    inexistenciaConclusiva
  };
}

function sqlListaStatus(lista) {
  return lista.map((s) => `'${String(s).replace(/'/g, "''")}'`).join(', ');
}

function montarSqlPaginaPix({ escopo, afterId, pageSize } = {}) {
  const size = Math.max(1, Math.min(Number(pageSize) || PAGE_SIZE_PADRAO, 1000));
  const cursor = Number.isFinite(Number(afterId)) ? Number(afterId) : 0;
  let filtroStatus;
  if (escopo === 'abertas') {
    filtroStatus = `lower(COALESCE(status, '')) IN (${sqlListaStatus(STATUS_PIX_ABERTOS_INCONCLUSIVOS)})`;
  } else if (escopo === 'resolvidas') {
    filtroStatus = `lower(COALESCE(status, '')) IN (${sqlListaStatus(STATUS_PIX_RESOLVIDOS)})`;
  } else {
    filtroStatus = `(
      lower(COALESCE(status, '')) IN (${sqlListaStatus(STATUS_PIX_ABERTOS_INCONCLUSIVOS)})
      OR lower(COALESCE(status, '')) IN (${sqlListaStatus(STATUS_PIX_RESOLVIDOS)})
    )`;
  }

  const sql = `
    SELECT id, status, nsu, autorizacao, tipo, valor, venda_id, provedor,
           codigo_resposta, mensagem_resposta, criado_em, atualizado_em
    FROM tef_transacoes
    WHERE ${SQL_PRED_TIPO_PIX}
      AND ${filtroStatus}
      AND id > ?
    ORDER BY id ASC
    LIMIT ${size}
  `.replace(/\s+/g, ' ').trim();

  return { sql, params: [cursor], pageSize: size, afterId: cursor, escopo: escopo || 'todas' };
}

function ehTipoPix(tipo) {
  const t = String(tipo || '').toLowerCase();
  return t.includes('pix');
}

/**
 * Une páginas sem duplicar id (ordem estável por id ASC).
 */
function mesclarPaginasSemDuplicidade(paginas) {
  const map = new Map();
  (paginas || []).forEach((page) => {
    (page || []).forEach((row) => {
      if (!row || row.id == null) return;
      const id = Number(row.id);
      if (!map.has(id)) map.set(id, row);
    });
  });
  return [...map.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, row]) => row);
}

/**
 * Varre páginas via fnPagina({ afterId, pageSize, escopo }) → Promise|callback rows.
 */
async function coletarTodasPaginasPix({
  fnPagina,
  escopos = ['abertas', 'resolvidas'],
  pageSize = PAGE_SIZE_PADRAO,
  maxPaginas = MAX_PAGINAS_PADRAO
} = {}) {
  if (typeof fnPagina !== 'function') {
    throw new TypeError('fnPagina obrigatória');
  }
  const limite = Math.max(1, Number(maxPaginas) || MAX_PAGINAS_PADRAO);
  const paginas = [];
  const meta = {
    escopos: [],
    totalPaginas: 0,
    pageSize,
    maxPaginas: limite,
    escrita: false,
    consultaIncompleta: false,
    recuperacaoConcluida: true,
    ultimoCursorProcessado: 0
  };

  for (const escopo of escopos) {
    let afterId = 0;
    let paginasEscopo = 0;
    let incompletaEscopo = false;
    for (let i = 0; i < limite; i += 1) {
      const rows = await Promise.resolve(fnPagina({ afterId, pageSize, escopo }));
      const lista = Array.isArray(rows) ? rows : [];
      paginasEscopo += 1;
      meta.totalPaginas += 1;
      if (!lista.length) break;
      paginas.push(lista);
      const ultimo = lista[lista.length - 1];
      const proximo = Number(ultimo && ultimo.id);
      if (!Number.isFinite(proximo) || proximo <= afterId) break;
      afterId = proximo;
      meta.ultimoCursorProcessado = afterId;
      if (lista.length < pageSize) break;
      // Página cheia no último slot de maxPaginas ⇒ ainda haveria mais registros.
      if (i === limite - 1) {
        incompletaEscopo = true;
        meta.consultaIncompleta = true;
        meta.recuperacaoConcluida = false;
      }
    }
    meta.escopos.push({
      escopo,
      paginas: paginasEscopo,
      afterIdFinal: afterId,
      consultaIncompleta: incompletaEscopo,
      maxPaginasAtingido: incompletaEscopo
    });
  }

  const linhas = mesclarPaginasSemDuplicidade(paginas);
  return {
    linhas,
    meta: {
      ...meta,
      totalLinhas: linhas.length,
      duplicatasEvitadas: paginas.reduce((n, p) => n + p.length, 0) - linhas.length,
      ordenacao: 'id ASC',
      limitAntigo200Removido: true,
      // Incompleta jamais equivale a “tudo resolvido”.
      naoClassificarInconclusivoComoResolvido: true
    }
  };
}

function contratoConsultaPixRecuperacao() {
  return Object.freeze({
    sprint: 'DESTAXA-PIX-18/19',
    somenteSelect: true,
    predTipo: SQL_PRED_TIPO_PIX,
    tipoRepresentacoesConhecidas: PIX_TIPO_REPRESENTACOES,
    colunaIdentidadePrimaria: 'tipo',
    colunasAuxiliares: Object.freeze(['provedor', 'nsu', 'autorizacao', 'status']),
    notaProvedor: 'provedor (ex. DESTAXA/SITEF) não identifica PIX sozinho; filtro principal é tipo',
    notaNaoRealizada: 'nao_realizada não presume ausência de pagamento no PSP sem evidência conclusiva',
    statusAbertosInconclusivos: STATUS_PIX_ABERTOS_INCONCLUSIVOS,
    statusResolvidos: STATUS_PIX_RESOLVIDOS,
    classificacaoEstados: CLASSIFICACAO_ESTADOS_PIX,
    paginacao: Object.freeze({
      cursor: 'id > ?',
      orderBy: 'id ASC',
      pageSizePadrao: PAGE_SIZE_PADRAO,
      maxPaginasPadrao: MAX_PAGINAS_PADRAO,
      estrategia: 'abertas + resolvidas; se maxPaginas atingido ⇒ consultaIncompleta',
      incompletaNaoERecuperacaoConcluida: true
    }),
    proibido: Object.freeze(['UPDATE', 'INSERT', 'DELETE', 'TX_START', 'FINALIZE', 'consumirPermit'])
  });
}

module.exports = {
  PIX_TIPO_REPRESENTACOES,
  SQL_PRED_TIPO_PIX,
  STATUS_PIX_ABERTOS_INCONCLUSIVOS,
  STATUS_PIX_RESOLVIDOS,
  CLASSIFICACAO_ESTADOS_PIX,
  PAGE_SIZE_PADRAO,
  MAX_PAGINAS_PADRAO,
  montarSqlPaginaPix,
  ehTipoPix,
  mesclarPaginasSemDuplicidade,
  coletarTodasPaginasPix,
  contratoConsultaPixRecuperacao,
  classificarEstadoFinanceiroPix,
  temEvidenciaFinanceira,
  temEvidenciaInexistenciaConclusiva
};
