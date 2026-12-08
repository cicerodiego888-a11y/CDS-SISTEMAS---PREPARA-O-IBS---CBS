'use strict';

/**
 * DESTAXA-PIX-15/16 — Automação do ciclo PIX + consolidação de persistência.
 *
 * Somente orquestração/classificação. Nestas sprints:
 * - NÃO executa TX_START / FINALIZE real / consumo real de permit
 * - NÃO altera venda 25 / TEF #11 / banco oficial
 * - Histórico de permits permanece auditável (nunca apagar)
 * - JSON local = cache de FSM; SoT financeira = tef_transacoes; SoT permits/slots = ledger TEF-28
 *
 * Homologação financeira real: aguardar Tech Lead.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');

const ESTADOS_CICLO = Object.freeze({
  PENDENTE: 'PENDENTE',
  PREPARANDO: 'PREPARANDO',
  AGUARDANDO_PAGAMENTO: 'AGUARDANDO_PAGAMENTO',
  CANCELAMENTO_SOLICITADO: 'CANCELAMENTO_SOLICITADO',
  CANCELADO_CONFIRMADO: 'CANCELADO_CONFIRMADO',
  APROVADO: 'APROVADO',
  NEGADO: 'NEGADO',
  UNKNOWN: 'UNKNOWN',
  TIMEOUT: 'TIMEOUT',
  RECONCILIACAO_PENDENTE: 'RECONCILIACAO_PENDENTE',
  ENCERRADO: 'ENCERRADO'
});

const PERMIT_POLITICA = Object.freeze({
  emitirQuandoNecessario: true,
  consumirSomenteNoMomentoCorreto: true,
  nuncaReutilizarConsumido: true,
  nuncaApagarHistorico: true,
  nuncaAlterarEstadoFinanceiroRetroativo: true,
  novoPermitSoAposResolucaoAnterior: true,
  proibidoConsumoAntecipado: true
});

/** Transições permitidas (automação). */
const TRANSICOES = Object.freeze({
  [ESTADOS_CICLO.PENDENTE]: [
    ESTADOS_CICLO.PREPARANDO,
    ESTADOS_CICLO.UNKNOWN,
    ESTADOS_CICLO.RECONCILIACAO_PENDENTE
  ],
  [ESTADOS_CICLO.PREPARANDO]: [
    ESTADOS_CICLO.AGUARDANDO_PAGAMENTO,
    ESTADOS_CICLO.UNKNOWN,
    ESTADOS_CICLO.RECONCILIACAO_PENDENTE
  ],
  [ESTADOS_CICLO.AGUARDANDO_PAGAMENTO]: [
    ESTADOS_CICLO.APROVADO,
    ESTADOS_CICLO.NEGADO,
    ESTADOS_CICLO.CANCELAMENTO_SOLICITADO,
    ESTADOS_CICLO.TIMEOUT,
    ESTADOS_CICLO.UNKNOWN
  ],
  [ESTADOS_CICLO.CANCELAMENTO_SOLICITADO]: [
    ESTADOS_CICLO.CANCELADO_CONFIRMADO,
    ESTADOS_CICLO.APROVADO,
    ESTADOS_CICLO.NEGADO,
    ESTADOS_CICLO.UNKNOWN,
    ESTADOS_CICLO.TIMEOUT,
    ESTADOS_CICLO.RECONCILIACAO_PENDENTE
  ],
  [ESTADOS_CICLO.CANCELADO_CONFIRMADO]: [ESTADOS_CICLO.ENCERRADO, ESTADOS_CICLO.PREPARANDO],
  [ESTADOS_CICLO.APROVADO]: [ESTADOS_CICLO.ENCERRADO],
  [ESTADOS_CICLO.NEGADO]: [ESTADOS_CICLO.ENCERRADO, ESTADOS_CICLO.PREPARANDO],
  [ESTADOS_CICLO.UNKNOWN]: [ESTADOS_CICLO.RECONCILIACAO_PENDENTE, ESTADOS_CICLO.APROVADO, ESTADOS_CICLO.NEGADO, ESTADOS_CICLO.CANCELADO_CONFIRMADO],
  [ESTADOS_CICLO.TIMEOUT]: [ESTADOS_CICLO.RECONCILIACAO_PENDENTE, ESTADOS_CICLO.UNKNOWN],
  [ESTADOS_CICLO.RECONCILIACAO_PENDENTE]: [
    ESTADOS_CICLO.APROVADO,
    ESTADOS_CICLO.NEGADO,
    ESTADOS_CICLO.CANCELADO_CONFIRMADO,
    ESTADOS_CICLO.UNKNOWN,
    ESTADOS_CICLO.ENCERRADO
  ],
  [ESTADOS_CICLO.ENCERRADO]: [ESTADOS_CICLO.PREPARANDO]
});

function podeTransicionar(de, para) {
  const origem = String(de || '').toUpperCase();
  const destino = String(para || '').toUpperCase();
  const lista = TRANSICOES[origem] || [];
  return lista.includes(destino);
}

function podeNovaCobranca(estado) {
  const e = String(estado || '').toUpperCase();
  return e === ESTADOS_CICLO.ENCERRADO
    || e === ESTADOS_CICLO.CANCELADO_CONFIRMADO
    || e === ESTADOS_CICLO.NEGADO;
}

function bloquearNovaCobranca(estado) {
  const e = String(estado || '').toUpperCase();
  return e === ESTADOS_CICLO.UNKNOWN
    || e === ESTADOS_CICLO.TIMEOUT
    || e === ESTADOS_CICLO.RECONCILIACAO_PENDENTE
    || e === ESTADOS_CICLO.CANCELAMENTO_SOLICITADO
    || e === ESTADOS_CICLO.AGUARDANDO_PAGAMENTO
    || e === ESTADOS_CICLO.PREPARANDO
    || e === ESTADOS_CICLO.PENDENTE
    || e === ESTADOS_CICLO.APROVADO;
}

/**
 * Política de permit (sem mutar ledger nesta sprint de testes).
 */
function avaliarPoliticaPermit({ statusPermit, slotEstado, operacaoAnteriorResolvida } = {}) {
  const status = String(statusPermit || '').toUpperCase();
  const slot = String(slotEstado || '').toUpperCase();
  const resolvida = operacaoAnteriorResolvida === true;

  if (status === 'CONSUMED') {
    return {
      ok: false,
      acao: 'NAO_REUTILIZAR',
      podeEmitirNovo: resolvida === true,
      podeConsumir: false,
      motivo: 'Permit consumido nunca deve ser reutilizado'
    };
  }
  if (status === 'ISSUED') {
    return {
      ok: true,
      acao: 'AGUARDAR_MOMENTO_CORRETO',
      podeEmitirNovo: false,
      podeConsumir: slot === 'PRONTO_PAGAMENTO',
      motivo: 'Consumo exclusivo no momento correto (PRONTO_PAGAMENTO → TX)'
    };
  }
  if (status === 'BLOQUEADO' || status === 'EXPIRADO' || !status) {
    return {
      ok: resolvida,
      acao: resolvida ? 'EMITIR_NOVO_APOS_RESOLUCAO' : 'AGUARDAR_RECONCILIACAO',
      podeEmitirNovo: resolvida === true,
      podeConsumir: false,
      motivo: resolvida
        ? 'Emitir novo permit somente após operação anterior resolvida'
        : 'Não emitir novo permit enquanto houver pendência'
    };
  }
  return {
    ok: false,
    acao: 'RECONCILIAR',
    podeEmitirNovo: false,
    podeConsumir: false,
    motivo: `Status de permit não elegível: ${status || 'ausente'}`
  };
}

/**
 * Reconciliação idempotente (classificação). Não inicia TX_START.
 */
function reconciliarEstadoPix(entrada = {}) {
  const {
    estadoAtual,
    nsu,
    aprovado,
    cancelConfirmed,
    negado,
    timeout,
    falhaComunicacao,
    inconclusivo
  } = entrada;

  if (aprovado === true || (nsu && String(nsu).trim() !== '')) {
    return {
      estado: ESTADOS_CICLO.APROVADO,
      podeNovaCobranca: false,
      acaoSegura: 'PRESERVAR_NSU_E_DADOS',
      repetirTxStart: false,
      mensagemOperador: 'Pagamento confirmado!'
    };
  }
  if (cancelConfirmed === true) {
    return {
      estado: ESTADOS_CICLO.CANCELADO_CONFIRMADO,
      podeNovaCobranca: true,
      acaoSegura: 'ENCERRAR_OPERACAO_ANTERIOR',
      repetirTxStart: false,
      mensagemOperador: 'Pagamento cancelado.'
    };
  }
  if (negado === true) {
    return {
      estado: ESTADOS_CICLO.NEGADO,
      podeNovaCobranca: true,
      acaoSegura: 'REGISTRAR_NEGADO',
      repetirTxStart: false,
      mensagemOperador: 'Pagamento não aprovado.'
    };
  }
  if (timeout === true) {
    return {
      estado: ESTADOS_CICLO.TIMEOUT,
      podeNovaCobranca: false,
      acaoSegura: 'MANTER_BLOQUEIO_E_RECUPERAR',
      repetirTxStart: false,
      timeoutNaoECancelamento: true,
      mensagemOperador: 'Verificando pagamento anterior...'
    };
  }
  if (falhaComunicacao === true || inconclusivo === true
    || String(estadoAtual || '').toUpperCase() === 'UNKNOWN') {
    return {
      estado: ESTADOS_CICLO.RECONCILIACAO_PENDENTE,
      podeNovaCobranca: false,
      acaoSegura: 'CONSULTA_IDEMPOTENTE_APENAS',
      repetirTxStart: false,
      mensagemOperador: 'Verificando pagamento anterior...'
    };
  }
  return {
    estado: ESTADOS_CICLO.PENDENTE,
    podeNovaCobranca: false,
    acaoSegura: 'AGUARDAR',
    repetirTxStart: false,
    mensagemOperador: 'Preparando pagamento PIX...'
  };
}

/** DESTAXA-PIX-16 — mapa de fontes (diagnóstico; sem migration). */
const FONTES_VERDADE = Object.freeze({
  financeira: {
    store: 'tef_transacoes',
    pathHint: 'ProgramData/MercantilFiscal/dados/mercadao.db',
    papel: 'SoT financeira (status, nsu, autorizacao, payload)'
  },
  permitsSlots: {
    store: 'destaxa-homologacao-tef28.json',
    pathHint: 'LOCALAPPDATA/CDS-SISTEMAS/tef/',
    papel: 'SoT permits/slots homologação (ISSUED/CONSUMED, TEF27-PIX)'
  },
  cicloAutomacao: {
    store: 'destaxa-pix-ciclo-automacao.json',
    pathHint: 'CDS_TEF_PIX_CICLO_DIR | ProgramData (flag) | LOCALAPPDATA (compat)',
    papel: 'Cache FSM/UI/backoff — NÃO é SoT financeira'
  }
});

/** DESTAXA-PIX-17 — proposta de path compartilhado (não ativa sozinha em produção). */
function proporCaminhoCompartilhadoCiclo() {
  const programData = process.env.PROGRAMDATA || 'C:\\ProgramData';
  return path.join(programData, 'MercantilFiscal', 'tef', 'pix-ciclo');
}

function caminhoLegadoCicloPorUsuario() {
  return path.join(
    process.env.LOCALAPPDATA || os.tmpdir(),
    'CDS-SISTEMAS',
    'tef'
  );
}

/**
 * Resolução de diretório do cache de ciclo.
 * Produção permanece em LOCALAPPDATA até CDS_TEF_PIX_CICLO_DIR ou
 * CDS_TEF_PIX_CICLO_USE_PROGRAMDATA=1 (compatibilidade explícita).
 */
function resolverDirCicloPix() {
  const override = process.env.CDS_TEF_PIX_CICLO_DIR
    && String(process.env.CDS_TEF_PIX_CICLO_DIR).trim();
  if (override) {
    return { dir: override, modo: 'OVERRIDE_ENV', compartilhado: true };
  }
  if (String(process.env.CDS_TEF_PIX_CICLO_USE_PROGRAMDATA || '') === '1') {
    return {
      dir: proporCaminhoCompartilhadoCiclo(),
      modo: 'PROGRAMDATA',
      compartilhado: true
    };
  }
  return {
    dir: caminhoLegadoCicloPorUsuario(),
    modo: 'LOCALAPPDATA_COMPAT',
    compartilhado: false
  };
}

/**
 * Contrato de reconciliação: o que é consulta segura vs comando financeiro.
 * DLL Destaxa 1.83 no CDS: sem export de consulta de resultado anterior.
 */
const CONTRATO_CONSULTA_RECONCILIACAO = Object.freeze({
  versao: 'PIX-16',
  dll183ExportsFinanceiros: Object.freeze([
    'iniciaClientDestaxa',
    'iniciaTransacaoDestaxa',
    'continuaTransacaoDestaxa',
    'finalizaTransacaoDestaxa'
  ]),
  consultaResultadoAnteriorNaDll: false,
  adapterConsultarTransacaoDestaxa: 'nao_implementado_suportado_false',
  fontesConsultaSeguraIdempotente: Object.freeze([
    'tef_transacoes (SELECT status/nsu/autorizacao/payload)',
    'ledger TEF-28 (permits/slots readonly)',
    'ciclo JSON local (FSM/cache)',
    'NativeHost STATUS/LOAD (saúde host — não é resultado financeiro)'
  ]),
  proibidoNaRecuperacao: Object.freeze([
    'TX_START',
    'TX_CONTINUE financeiro novo',
    'FINALIZE(0)',
    'FINALIZE(9) repetido sem evidência',
    'consumirPermit',
    'nova cobrança enquanto UNKNOWN'
  ]),
  unknownNuncaViraCancelado: true,
  novaCobrancaSomenteAposResolucaoSegura: true
});

const LOCK_TENTATIVAS = 40;
const LOCK_ESPERA_MS = 25;

function storeCicloVazio() {
  return { versao: 1, operacoes: {}, auditoria: [] };
}

/** Persistência leve do ciclo (arquivo local — não é mercadao.db). */
function caminhoEstadoCiclo() {
  return path.join(resolverDirCicloPix().dir, 'destaxa-pix-ciclo-automacao.json');
}

function caminhoLockCiclo(cicloPath = caminhoEstadoCiclo()) {
  return `${cicloPath}.lock`;
}

function sleepSync(ms) {
  const fim = Date.now() + Number(ms || 0);
  while (Date.now() < fim) { /* spin curto */ }
}

function adquirirLockCiclo(cicloPath = caminhoEstadoCiclo()) {
  const lockPath = caminhoLockCiclo(cicloPath);
  fs.mkdirSync(path.dirname(cicloPath), { recursive: true });
  for (let i = 0; i < LOCK_TENTATIVAS; i += 1) {
    try {
      const fd = fs.openSync(lockPath, 'wx');
      fs.writeSync(fd, `${process.pid}:${new Date().toISOString()}`);
      return fd;
    } catch (error) {
      if (error && (error.code === 'EEXIST' || error.code === 'EPERM')) {
        sleepSync(LOCK_ESPERA_MS);
        continue;
      }
      throw error;
    }
  }
  const erro = new Error('Não foi possível obter lock do ciclo PIX');
  erro.codigo = 'CICLO_CONCORRENCIA';
  throw erro;
}

function liberarLockCiclo(fd, cicloPath = caminhoEstadoCiclo()) {
  try {
    if (fd != null) fs.closeSync(fd);
  } catch (_) { /* ignore */ }
  try {
    fs.unlinkSync(caminhoLockCiclo(cicloPath));
  } catch (_) { /* ignore */ }
}

function preservarArquivoCorrompido(cicloPath, bruto) {
  try {
    const dest = `${cicloPath}.corrupt.${Date.now()}.bak`;
    fs.writeFileSync(dest, String(bruto == null ? '' : bruto), 'utf8');
    return dest;
  } catch (_) {
    return null;
  }
}

function lerEstadoCiclo() {
  const p = caminhoEstadoCiclo();
  try {
    if (!fs.existsSync(p)) {
      return { ...storeCicloVazio(), _meta: { ausente: true, caminho: p } };
    }
    const bruto = fs.readFileSync(p, 'utf8');
    const parsed = JSON.parse(bruto);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      const bak = preservarArquivoCorrompido(p, bruto);
      return {
        ...storeCicloVazio(),
        _meta: { corrompido: true, backup: bak, caminho: p }
      };
    }
    return {
      versao: Number(parsed.versao) || 1,
      operacoes: parsed.operacoes && typeof parsed.operacoes === 'object'
        ? parsed.operacoes
        : {},
      auditoria: Array.isArray(parsed.auditoria) ? parsed.auditoria : [],
      _meta: { ausente: false, corrompido: false, caminho: p }
    };
  } catch (_) {
    let bak = null;
    try {
      if (fs.existsSync(p)) bak = preservarArquivoCorrompido(p, fs.readFileSync(p, 'utf8'));
    } catch (__) { /* ignore */ }
    return {
      ...storeCicloVazio(),
      _meta: { corrompido: true, backup: bak, caminho: p }
    };
  }
}

function gravarEstadoCicloUnlocked(estado, cicloPath = caminhoEstadoCiclo()) {
  const copia = {
    versao: Number(estado.versao) || 1,
    operacoes: estado.operacoes && typeof estado.operacoes === 'object'
      ? estado.operacoes
      : {},
    auditoria: Array.isArray(estado.auditoria)
      ? estado.auditoria.slice(-200)
      : []
  };
  fs.mkdirSync(path.dirname(cicloPath), { recursive: true });
  const tmp = `${cicloPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(copia, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, cicloPath);
  return cicloPath;
}

function gravarEstadoCiclo(estado) {
  const p = caminhoEstadoCiclo();
  let fd = null;
  try {
    fd = adquirirLockCiclo(p);
    return gravarEstadoCicloUnlocked(estado, p);
  } finally {
    liberarLockCiclo(fd, p);
  }
}

/**
 * Diagnóstico de path multi-user / atomicidade (somente leitura de config).
 */
function diagnosticarPersistenciaCiclo() {
  const resolucao = resolverDirCicloPix();
  const cicloPath = caminhoEstadoCiclo();
  const proposto = proporCaminhoCompartilhadoCiclo();
  return {
    caminhoCiclo: cicloPath,
    dirCiclo: resolucao.dir,
    modoPath: resolucao.modo,
    compartilhado: resolucao.compartilhado === true,
    usaOverride: resolucao.modo === 'OVERRIDE_ENV',
    localAppDataPorUsuario: resolucao.modo === 'LOCALAPPDATA_COMPAT',
    riscoMultiUserWindows: resolucao.modo === 'LOCALAPPDATA_COMPAT',
    caminhoCompartilhadoProposto: proposto,
    legadoPorUsuario: caminhoLegadoCicloPorUsuario(),
    recomendacaoPathCompartilhado:
      'Definir CDS_TEF_PIX_CICLO_DIR ou CDS_TEF_PIX_CICLO_USE_PROGRAMDATA=1 para pasta de máquina (ProgramData/MercantilFiscal/tef/pix-ciclo); default LOCALAPPDATA mantido por compatibilidade',
    atomicWrite: true,
    fileLock: true,
    fontes: FONTES_VERDADE,
    contratoConsulta: CONTRATO_CONSULTA_RECONCILIACAO
  };
}

/**
 * Deriva estado de ciclo a partir de evidência oficial (sem escrever DB).
 * PIX-19: nao_realizada não vira NEGADO sem evidência conclusiva de inexistência.
 */
function derivarEstadoDeOficial({
  statusTef,
  nsu,
  autorizacao,
  permitStatus,
  slotEstado,
  financialState,
  evidenciaInexistenciaConclusiva
} = {}) {
  const {
    classificarEstadoFinanceiroPix
  } = require('./destaxaPixRecuperacaoConsulta');
  const classif = classificarEstadoFinanceiroPix({
    status: statusTef,
    nsu,
    autorizacao,
    financialState,
    evidenciaInexistenciaConclusiva
  });
  if (classif.cicloEstado === 'APROVADO') return ESTADOS_CICLO.APROVADO;
  if (classif.cicloEstado === 'CANCELADO_CONFIRMADO') return ESTADOS_CICLO.CANCELADO_CONFIRMADO;
  if (classif.cicloEstado === 'NEGADO') return ESTADOS_CICLO.NEGADO;
  if (classif.cicloEstado === 'TIMEOUT') return ESTADOS_CICLO.TIMEOUT;
  if (classif.cicloEstado === 'UNKNOWN') return ESTADOS_CICLO.UNKNOWN;

  const permit = String(permitStatus || '').toUpperCase();
  const status = String(statusTef || '').toLowerCase();
  if (status === 'pendente' || status === 'pending' || status === 'aguardando_pagamento') {
    if (permit === 'CONSUMED' || String(slotEstado || '').toUpperCase() === 'PAGAMENTO_EM_CURSO') {
      return ESTADOS_CICLO.AGUARDANDO_PAGAMENTO;
    }
  }
  if (permit === 'CONSUMED' && classif.cicloEstado === 'RECONCILIACAO_PENDENTE') {
    return ESTADOS_CICLO.RECONCILIACAO_PENDENTE;
  }
  if (classif.cicloEstado === 'RECONCILIACAO_PENDENTE') {
    return ESTADOS_CICLO.RECONCILIACAO_PENDENTE;
  }
  return ESTADOS_CICLO.PENDENTE;
}

/**
 * Mapa de divergências JSON ciclo × tef_transacoes × ledger (fixtures/readonly).
 */
function mapearDivergencias({ ciclo, tefTransacoes = [], ledgerPermits = [], ledgerSlots = [] } = {}) {
  const store = ciclo && typeof ciclo === 'object' ? ciclo : storeCicloVazio();
  const ops = store.operacoes || {};
  const divergencias = [];

  const byId = new Map();
  (tefTransacoes || []).forEach((row) => {
    if (row && row.id != null) byId.set(String(row.id), row);
  });

  Object.keys(ops).forEach((id) => {
    const op = ops[id];
    const row = byId.get(id);
    if (!row) {
      divergencias.push({
        tipo: 'CICLO_SEM_TEF_TRANSACAO',
        transacaoId: id,
        cicloEstado: op.estado,
        severidade: 'alta',
        resolucao: 'Rebuild a partir de evidências oficiais ou marcar RECONCILIACAO_PENDENTE; não TX_START'
      });
      return;
    }
    const derivado = derivarEstadoDeOficial({
      statusTef: row.status,
      nsu: row.nsu,
      autorizacao: row.autorizacao,
      permitStatus: row.permitStatus,
      slotEstado: row.slotEstado,
      financialState: row.financialState,
      evidenciaInexistenciaConclusiva: row.evidenciaInexistenciaConclusiva
    });
    if (
      String(row.status || '').toLowerCase() === 'aprovado'
      && bloquearNovaCobranca(op.estado)
      && op.estado !== ESTADOS_CICLO.APROVADO
      && op.estado !== ESTADOS_CICLO.ENCERRADO
    ) {
      divergencias.push({
        tipo: 'DB_APROVADO_CICLO_BLOQUEANDO',
        transacaoId: id,
        cicloEstado: op.estado,
        tefStatus: row.status,
        nsu: row.nsu || null,
        estadoDerivado: derivado,
        severidade: 'critica',
        resolucao: 'SoT financeira vence: promover ciclo para APROVADO/ENCERRADO; preservar NSU'
      });
    }
    if (
      String(op.estado).toUpperCase() === ESTADOS_CICLO.CANCELADO_CONFIRMADO
      && String(row.status || '').toLowerCase() === 'aprovado'
    ) {
      divergencias.push({
        tipo: 'CORRIDA_APROVACAO_VS_CANCEL_LOCAL',
        transacaoId: id,
        cicloEstado: op.estado,
        tefStatus: row.status,
        severidade: 'critica',
        resolucao: 'Preservar aprovação; nunca promover UNKNOWN/cancel local sobre NSU'
      });
    }
  });

  (tefTransacoes || []).forEach((row) => {
    if (!row || row.id == null) return;
    const id = String(row.id);
    if (!ops[id] && String(row.status || '').toLowerCase() === 'pendente') {
      divergencias.push({
        tipo: 'TEF_PENDENTE_SEM_CICLO',
        transacaoId: id,
        tefStatus: row.status,
        severidade: 'media',
        resolucao: 'Recriar entrada de ciclo via rebuild; trava TEF-14 permanece no DB'
      });
    }
  });

  (ledgerPermits || []).forEach((p) => {
    const status = String(p.status || '').toUpperCase();
    const id = p.transacaoId != null ? String(p.transacaoId) : null;
    if (status === 'CONSUMED' && id && ops[id]
      && String(ops[id].estado).toUpperCase() === ESTADOS_CICLO.PREPARANDO) {
      divergencias.push({
        tipo: 'PERMIT_CONSUMED_CICLO_PREPARANDO',
        transacaoId: id,
        permitId: p.permitId || null,
        cicloEstado: ops[id].estado,
        severidade: 'alta',
        resolucao: 'Ledger vence: não reutilizar CONSUMED; reconciliar slot/estado'
      });
    }
    if (status === 'ISSUED' && p.expirado === true) {
      divergencias.push({
        tipo: 'PERMIT_ISSUED_EXPIRADO',
        permitId: p.permitId || null,
        transacaoId: id,
        severidade: 'media',
        resolucao: 'Encerrar via procedimento ledger (BLOQUEADO/revogação sessão); não apagar histórico'
      });
    }
  });

  (ledgerSlots || []).forEach((s) => {
    if (String(s.nome || '') === 'TEF27-PIX'
      && String(s.estado || '').toUpperCase() === 'AGUARDANDO_VINCULO') {
      divergencias.push({
        tipo: 'SLOT_AGUARDANDO_VINCULO',
        slot: s.nome,
        severidade: 'media',
        resolucao: 'Slot recovery ↔ tef_transacoes; sem limpeza cega'
      });
    }
  });

  return {
    ok: divergencias.length === 0,
    total: divergencias.length,
    divergencias,
    autoridade: {
      financeira: FONTES_VERDADE.financeira.store,
      permitsSlots: FONTES_VERDADE.permitsSlots.store,
      ciclo: 'cache'
    }
  };
}

/**
 * Rebuild do cache local a partir de fontes oficiais (somente grava JSON ciclo).
 * NÃO escreve mercadao.db / NÃO muta ledger.
 */
function reconstruirCicloDeFontesOficiais({
  tefTransacoes = [],
  ledgerPermits = [],
  preservarHistoricoLocal = true
} = {}) {
  const p = caminhoEstadoCiclo();
  let fd = null;
  try {
    fd = adquirirLockCiclo(p);
    const anterior = lerEstadoCiclo();
    const metaAnterior = anterior._meta || {};
    const store = {
      versao: 1,
      operacoes: {},
      auditoria: preservarHistoricoLocal && Array.isArray(anterior.auditoria)
        ? anterior.auditoria.slice()
        : []
    };

    const permitByTx = new Map();
    (ledgerPermits || []).forEach((perm) => {
      if (perm && perm.transacaoId != null) {
        permitByTx.set(String(perm.transacaoId), perm);
      }
    });

    (tefTransacoes || []).forEach((row) => {
      if (!row || row.id == null) return;
      const id = String(row.id);
      const perm = permitByTx.get(id) || {};
      const derivado = derivarEstadoDeOficial({
        statusTef: row.status,
        nsu: row.nsu,
        autorizacao: row.autorizacao,
        permitStatus: perm.status || row.permitStatus,
        slotEstado: row.slotEstado,
        financialState: row.financialState,
        evidenciaInexistenciaConclusiva: row.evidenciaInexistenciaConclusiva
      });
      const prev = (anterior.operacoes || {})[id];
      const historico = preservarHistoricoLocal && prev && Array.isArray(prev.historico)
        ? prev.historico.slice()
        : [];
      historico.push({
        em: new Date().toISOString(),
        de: prev ? prev.estado : null,
        para: derivado,
        motivo: 'REBUILD_FROM_OFFICIAL'
      });
      store.operacoes[id] = {
        estado: derivado,
        historico,
        ultimoMotivo: 'REBUILD_FROM_OFFICIAL',
        atualizadoEm: new Date().toISOString(),
        nsu: row.nsu || (prev && prev.nsu) || null,
        fonte: 'oficial'
      };
    });

    store.auditoria.push({
      em: new Date().toISOString(),
      transacaoId: '*',
      de: metaAnterior.corrompido ? 'CORRUPT' : (metaAnterior.ausente ? 'AUSENTE' : 'LOCAL'),
      para: 'REBUILD_FROM_OFFICIAL',
      motivo: 'DESTAXA-PIX-16'
    });

    gravarEstadoCicloUnlocked(store, p);
    return {
      ok: true,
      caminho: p,
      operacoes: Object.keys(store.operacoes).length,
      metaAnterior,
      comandosFinanceiros: 0,
      escreveuBancoOficial: false,
      escreveuLedger: false
    };
  } finally {
    liberarLockCiclo(fd, p);
  }
}

function contratoConsultaReconciliacao() {
  return CONTRATO_CONSULTA_RECONCILIACAO;
}

/**
 * Registra transição idempotente no arquivo de ciclo (não altera SQLite oficial).
 */
function registrarTransicaoCiclo({ transacaoId, de, para, motivo } = {}) {
  const id = String(transacaoId == null ? '' : transacaoId);
  if (!id) {
    return { ok: false, codigo: 'CICLO_SEM_TRANSACAO' };
  }
  const p = caminhoEstadoCiclo();
  let fd = null;
  try {
    fd = adquirirLockCiclo(p);
    const store = lerEstadoCiclo();
    const atual = store.operacoes[id] || { estado: ESTADOS_CICLO.PENDENTE, historico: [] };
    const destino = para || atual.estado;
    if (atual.estado === destino) {
      return { ok: true, idempotente: true, estado: destino, operacao: atual };
    }
    const origem = de || atual.estado;
    if (origem && destino && !podeTransicionar(origem, destino)) {
      return {
        ok: false,
        codigo: 'CICLO_TRANSICAO_INVALIDA',
        de: origem,
        para: destino
      };
    }
    atual.historico = Array.isArray(atual.historico) ? atual.historico : [];
    atual.historico.push({
      em: new Date().toISOString(),
      de: atual.estado,
      para: destino,
      motivo: motivo || null
    });
    atual.estado = destino;
    atual.ultimoMotivo = motivo || null;
    atual.atualizadoEm = new Date().toISOString();
    store.operacoes[id] = atual;
    store.auditoria = Array.isArray(store.auditoria) ? store.auditoria : [];
    store.auditoria.push({
      em: atual.atualizadoEm,
      transacaoId: id,
      de: de || null,
      para: destino,
      motivo: motivo || null
    });
    gravarEstadoCicloUnlocked(store, p);
    return { ok: true, estado: destino, operacao: atual, podeNovaCobranca: podeNovaCobranca(destino) };
  } finally {
    liberarLockCiclo(fd, p);
  }
}

/**
 * Recuperação pós-restart: só classifica; sem TX financeira.
 * DESTAXA-PIX-16: opcionalmente aplica evidências oficiais (readonly) antes de listar.
 */
function recuperarOperacoesPendentesPosRestart({
  maxTentativas = 5,
  tefTransacoes = null,
  ledgerPermits = null
} = {}) {
  if (Array.isArray(tefTransacoes)) {
    reconstruirCicloDeFontesOficiais({
      tefTransacoes,
      ledgerPermits: Array.isArray(ledgerPermits) ? ledgerPermits : [],
      preservarHistoricoLocal: true
    });
  }

  const p = caminhoEstadoCiclo();
  let fd = null;
  const pendentes = [];
  try {
    fd = adquirirLockCiclo(p);
    const store = lerEstadoCiclo();
    Object.keys(store.operacoes || {}).forEach((id) => {
      const op = store.operacoes[id];
      const e = String(op.estado || '').toUpperCase();
      if (
        e === ESTADOS_CICLO.UNKNOWN
        || e === ESTADOS_CICLO.TIMEOUT
        || e === ESTADOS_CICLO.RECONCILIACAO_PENDENTE
        || e === ESTADOS_CICLO.CANCELAMENTO_SOLICITADO
        || e === ESTADOS_CICLO.AGUARDANDO_PAGAMENTO
      ) {
        const tentativas = Number(op.tentativasRecuperacao || 0);
        if (tentativas >= maxTentativas) {
          pendentes.push({
            transacaoId: id,
            estado: e,
            acao: 'ALERTA_TECNICO',
            motivo: 'limite de tentativas',
            consultarApenas: true,
            repetirTxStart: false
          });
          return;
        }
        op.tentativasRecuperacao = tentativas + 1;
        op.ultimoBackoffMs = Math.min(60000, 1000 * (2 ** tentativas));
        store.operacoes[id] = op;
        pendentes.push({
          transacaoId: id,
          estado: e,
          acao: 'CONSULTA_IDEMPOTENTE',
          backoffMs: op.ultimoBackoffMs,
          consultarApenas: true,
          repetirTxStart: false,
          mensagemOperador: 'Verificando pagamento anterior...'
        });
      }
    });
    if (pendentes.length) gravarEstadoCicloUnlocked(store, p);
  } finally {
    liberarLockCiclo(fd, p);
  }
  return {
    ok: true,
    pendentes,
    comandosFinanceiros: 0,
    mensagem: 'Recuperação sem TX_START / sem FINALIZE real'
  };
}

/** Mensagens simples para o operador (sem slot/permit/códigos). */
const MENSAGENS_OPERADOR = Object.freeze({
  PREPARANDO: 'Preparando pagamento PIX...',
  AGUARDANDO: 'Aguardando pagamento...',
  CANCELANDO: 'Cancelando pagamento...',
  CANCELADO: 'Pagamento cancelado.',
  CONFIRMADO: 'Pagamento confirmado!',
  VERIFICANDO: 'Verificando pagamento anterior...',
  NEGADO: 'Pagamento não aprovado.',
  BLOQUEIO_GENERICO: 'Aguarde a verificação do pagamento anterior antes de tentar novamente.'
});

function mensagemOperadorParaEstado(estado) {
  const e = String(estado || '').toUpperCase();
  if (e === ESTADOS_CICLO.PREPARANDO || e === ESTADOS_CICLO.PENDENTE) return MENSAGENS_OPERADOR.PREPARANDO;
  if (e === ESTADOS_CICLO.AGUARDANDO_PAGAMENTO) return MENSAGENS_OPERADOR.AGUARDANDO;
  if (e === ESTADOS_CICLO.CANCELAMENTO_SOLICITADO) return MENSAGENS_OPERADOR.CANCELANDO;
  if (e === ESTADOS_CICLO.CANCELADO_CONFIRMADO) return MENSAGENS_OPERADOR.CANCELADO;
  if (e === ESTADOS_CICLO.APROVADO) return MENSAGENS_OPERADOR.CONFIRMADO;
  if (e === ESTADOS_CICLO.NEGADO) return MENSAGENS_OPERADOR.NEGADO;
  if (
    e === ESTADOS_CICLO.UNKNOWN
    || e === ESTADOS_CICLO.TIMEOUT
    || e === ESTADOS_CICLO.RECONCILIACAO_PENDENTE
  ) {
    return MENSAGENS_OPERADOR.VERIFICANDO;
  }
  return MENSAGENS_OPERADOR.BLOQUEIO_GENERICO;
}

/**
 * Remove jargão técnico de mensagens destinadas ao operador.
 */
function sanitizarMensagemOperador(texto) {
  const s = String(texto == null ? '' : texto);
  if (!s.trim()) return MENSAGENS_OPERADOR.BLOQUEIO_GENERICO;
  if (/TEF27-|permit\s*=|CONSUMED|ISSUED|AGUARDANDO_VINCULO|TEF-53|slot_id|DESTAXA_REAL/i.test(s)) {
    if (/reconcili|UNKNOWN|pendente|CONSUMED|AGUARDANDO_VINCULO/i.test(s)) {
      return MENSAGENS_OPERADOR.VERIFICANDO;
    }
    if (/aprovad|confirmad/i.test(s)) return MENSAGENS_OPERADOR.CONFIRMADO;
    if (/cancel/i.test(s)) return MENSAGENS_OPERADOR.CANCELANDO;
    return MENSAGENS_OPERADOR.BLOQUEIO_GENERICO;
  }
  return s;
}

module.exports = {
  ESTADOS_CICLO,
  PERMIT_POLITICA,
  TRANSICOES,
  MENSAGENS_OPERADOR,
  FONTES_VERDADE,
  CONTRATO_CONSULTA_RECONCILIACAO,
  podeTransicionar,
  podeNovaCobranca,
  bloquearNovaCobranca,
  avaliarPoliticaPermit,
  reconciliarEstadoPix,
  caminhoEstadoCiclo,
  caminhoLockCiclo,
  resolverDirCicloPix,
  proporCaminhoCompartilhadoCiclo,
  caminhoLegadoCicloPorUsuario,
  lerEstadoCiclo,
  gravarEstadoCiclo,
  gravarEstadoCicloUnlocked,
  adquirirLockCiclo,
  liberarLockCiclo,
  registrarTransicaoCiclo,
  recuperarOperacoesPendentesPosRestart,
  mensagemOperadorParaEstado,
  sanitizarMensagemOperador,
  diagnosticarPersistenciaCiclo,
  derivarEstadoDeOficial,
  mapearDivergencias,
  reconstruirCicloDeFontesOficiais,
  contratoConsultaReconciliacao
};
