'use strict';

/**
 * TEF-28 — Ativação operacional restrita da homologação real (3 slots).
 *
 * - NÃO liga DESTAXA_REAL_TRANSACTION_ENABLED.
 * - NÃO liga estornoComercialHabilitadoNoCds (constante do contrato).
 * - Independente da flag de produção `estorno_tef_operacional` / CDS_ESTORNO_TEF_OPERACIONAL
 *   (estorno diário do PDV usa rota comercial; TEF-28 permanece só para homologação).
 * - Ledger local (não banco oficial).
 * - Permits tipados one-shot por slot/fase; consumo atômico com lock de arquivo.
 * - Contorno por payload do cliente é sempre recusado.
 * - Este módulo não chama DLL Destaxa nem SEFAZ.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const {
  REAL_TRANSACTION_ENV,
  VALOR_HOMOLOGACAO_CENTAVOS,
  ehValorHomologacaoCentavosValido,
  mensagemValorHomologacaoInvalido,
  OPERACOES,
  transacaoRealHabilitada,
  inspecionarGateFinanceiro,
  ERROS
} = require('./destaxaConstantes');
const {
  CONTRATO_CANCELAMENTO_DESTAXA
} = require('./destaxaCancelamentoPolitica');
const {
  SLOTS: SLOTS_TEF27,
  IDS_PROIBIDOS,
  ehVendaProibida,
  ehTefProibida
} = require('./destaxaHomologacaoTef27Permit');

const SPRINT = 'TEF-28';
const FRASE_CONFIRMACAO_ATIVACAO = 'CONFIRMO HOMOLOGACAO TEF28 TRES VENDAS REAIS';
const FRASE_ENCERRAMENTO_CREDITO_TEF54 = 'CONFIRMO ENCERRAMENTO ADMINISTRATIVO TEF54 CREDITO 17';
const FRASE_LIBERACAO_CREDITO_TEF57 = 'CONFIRMO LIBERACAO TEF57 VENDA 99 CREDITO SEM TX';
const FRASE_LIBERACAO_PIX_TEF60 = 'CONFIRMO LIBERACAO TEF60 PIX 19 PRE TX';
const TTL_SESSAO_MS = 8 * 60 * 60 * 1000;

const ESTADOS_SESSAO = Object.freeze({
  INATIVA: 'INATIVA',
  ATIVA: 'ATIVA',
  ENCERRADA: 'ENCERRADA',
  EXPIRADA: 'EXPIRADA',
  BLOQUEADA: 'BLOQUEADA'
});

const ESTADOS_PERMIT = Object.freeze({
  ISSUED: 'ISSUED',
  CONSUMED: 'CONSUMED',
  BLOQUEADO: 'BLOQUEADO',
  EXPIRADO: 'EXPIRADO'
});

const ESTADOS_SLOT = Object.freeze({
  AGUARDANDO_VINCULO: 'AGUARDANDO_VINCULO',
  PRONTO_PAGAMENTO: 'PRONTO_PAGAMENTO',
  PAGAMENTO_EM_CURSO: 'PAGAMENTO_EM_CURSO',
  AGUARDANDO_CONFIRMACAO_PAGAMENTO: 'AGUARDANDO_CONFIRMACAO_PAGAMENTO',
  PRONTO_REVERSAO: 'PRONTO_REVERSAO',
  REVERSAO_EM_CURSO: 'REVERSAO_EM_CURSO',
  CONCLUIDO: 'CONCLUIDO',
  BLOQUEADO_RECONCILIACAO: 'BLOQUEADO_RECONCILIACAO',
  RECUSADO: 'RECUSADO'
});

const FASES = Object.freeze({
  PAGAMENTO: 'PAGAMENTO',
  EST: 'EST',
  DEVOLUCAO_PIX: 'DEVOLUCAO_PIX'
});

const LOCK_TENTATIVAS = 40;
const LOCK_ESPERA_MS = 25;

let caminhoLedgerOverride = null;
const LEDGER_FORMAT_VERSION = 1;
const LEDGER_STATES = Object.freeze({
  NOT_FOUND: 'LEDGER_NOT_FOUND',
  EMPTY: 'LEDGER_EMPTY',
  CORRUPT: 'LEDGER_CORRUPT',
  INVALID_STRUCTURE: 'LEDGER_INVALID_STRUCTURE',
  VERSION_UNSUPPORTED: 'LEDGER_VERSION_UNSUPPORTED',
  VALID: 'LEDGER_VALID'
});
const FRASE_INICIALIZACAO_LEDGER_AUSENTE =
  'CONFIRMO INICIALIZACAO LEGITIMA LEDGER TEF28 AUSENTE';
const autorizacoesInternasInicializacaoLedger = new Set();

function caminhoLedgerPadrao() {
  const base = process.env.LOCALAPPDATA || process.env.APPDATA || os.homedir();
  return path.join(base, 'CDS-SISTEMAS', 'tef', 'destaxa-homologacao-tef28.json');
}

function obterCaminhoLedger() {
  return caminhoLedgerOverride || caminhoLedgerPadrao();
}

function configurarCaminhoLedgerParaTeste(caminho) {
  if (caminho != null && typeof caminho !== 'string') {
    throw new TypeError('caminho do ledger TEF28 de teste deve ser string ou null');
  }
  caminhoLedgerOverride = caminho ? path.resolve(caminho) : null;
  return obterCaminhoLedger();
}

function limparCaminhoLedgerDeTeste() {
  caminhoLedgerOverride = null;
}

function agoraMs() {
  return Date.now();
}

function novoId(prefixo = 'tef28') {
  return `${prefixo}_${crypto.randomBytes(12).toString('hex')}`;
}

function sleepSync(ms) {
  const espera = Math.max(1, Number(ms) || 1);
  try {
    // Atomics.wait bloqueia a thread sem busy-spin (Electron: menos CPU no lock).
    const ia = new Int32Array(new SharedArrayBuffer(4));
    Atomics.wait(ia, 0, 0, espera);
  } catch (_) {
    const fim = Date.now() + espera;
    while (Date.now() < fim) { /* fallback */ }
  }
}

function caminhoLock(ledgerPath) {
  return `${ledgerPath}.lock`;
}

function adquirirLock(ledgerPath) {
  const lockPath = caminhoLock(ledgerPath);
  fs.mkdirSync(path.dirname(ledgerPath), { recursive: true });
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
  const erro = new Error('Não foi possível obter lock do ledger TEF-28');
  erro.codigo = ERROS.DESTAXA_AUTORIZACAO_EXCEPCIONAL_CONCORRENCIA || 'TEF28_CONCORRENCIA';
  throw erro;
}

function liberarLock(fd, ledgerPath) {
  try {
    if (fd != null) fs.closeSync(fd);
  } catch (_) { /* ignore */ }
  try {
    fs.unlinkSync(caminhoLock(ledgerPath));
  } catch (_) { /* ignore */ }
}

function ledgerVazio() {
  return {
    versao: 1,
    atualizadoEm: new Date().toISOString(),
    sessao: null,
    eventos: [],
    // TEF-37 — preservar campo one-shot entre leituras/gravações TEF-28
    goEstReal: null
  };
}

function criarErroIntegridadeLedger(state, detalhe = null) {
  const codigos = Object.freeze({
    [LEDGER_STATES.NOT_FOUND]: 'TEF28_LEDGER_NAO_ENCONTRADO',
    [LEDGER_STATES.EMPTY]: 'TEF28_LEDGER_VAZIO',
    [LEDGER_STATES.CORRUPT]: 'TEF28_LEDGER_JSON_INVALIDO',
    [LEDGER_STATES.INVALID_STRUCTURE]: 'TEF28_LEDGER_ESTRUTURA_INVALIDA',
    [LEDGER_STATES.VERSION_UNSUPPORTED]: 'TEF28_LEDGER_VERSAO_NAO_SUPORTADA'
  });
  const error = new Error(
    detalhe || `Integridade do ledger TEF-28 não comprovada: ${state}`
  );
  error.codigo = codigos[state] || 'TEF28_LEDGER_INTEGRIDADE_INVALIDA';
  error.ledgerState = state;
  return error;
}

function validarEstruturaLedger(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, state: LEDGER_STATES.INVALID_STRUCTURE };
  }
  if (!Object.prototype.hasOwnProperty.call(parsed, 'versao')) {
    return { ok: false, state: LEDGER_STATES.INVALID_STRUCTURE };
  }
  if (typeof parsed.versao !== 'number'
    || !Number.isInteger(parsed.versao)
    || parsed.versao !== LEDGER_FORMAT_VERSION) {
    return { ok: false, state: LEDGER_STATES.VERSION_UNSUPPORTED };
  }
  if (!Array.isArray(parsed.eventos)) {
    return { ok: false, state: LEDGER_STATES.INVALID_STRUCTURE };
  }
  if (parsed.sessao != null) {
    if (typeof parsed.sessao !== 'object' || Array.isArray(parsed.sessao)) {
      return { ok: false, state: LEDGER_STATES.INVALID_STRUCTURE };
    }
    if (!Object.values(ESTADOS_SESSAO).includes(String(parsed.sessao.status || ''))) {
      return { ok: false, state: LEDGER_STATES.INVALID_STRUCTURE };
    }
    if (parsed.sessao.status === ESTADOS_SESSAO.ATIVA
      && !Number.isFinite(Number(parsed.sessao.expiraEmMs))) {
      return { ok: false, state: LEDGER_STATES.INVALID_STRUCTURE };
    }
    if (!parsed.sessao.slots || typeof parsed.sessao.slots !== 'object'
      || Array.isArray(parsed.sessao.slots)) {
      return { ok: false, state: LEDGER_STATES.INVALID_STRUCTURE };
    }
    if (!Object.prototype.hasOwnProperty.call(parsed.sessao, 'id')
      || typeof parsed.sessao.id !== 'string'
      || parsed.sessao.id.trim() === '') {
      return { ok: false, state: LEDGER_STATES.INVALID_STRUCTURE };
    }
    const slotsEsperados = SLOTS_TEF27.map((item) => item.id);
    for (const slotId of slotsEsperados) {
      const slot = parsed.sessao.slots[slotId];
      if (!slot || typeof slot !== 'object' || Array.isArray(slot)) {
        return { ok: false, state: LEDGER_STATES.INVALID_STRUCTURE };
      }
      if (slot.slotId !== slotId
        || !Object.values(ESTADOS_SLOT).includes(String(slot.estado || ''))) {
        return { ok: false, state: LEDGER_STATES.INVALID_STRUCTURE };
      }
      if (!slot.fases || typeof slot.fases !== 'object'
        || Array.isArray(slot.fases)) {
        return { ok: false, state: LEDGER_STATES.INVALID_STRUCTURE };
      }
      if (!slot.modalidade || !Number.isSafeInteger(Number(slot.valorCentavos))
        || Number(slot.valorCentavos) <= 0) {
        return { ok: false, state: LEDGER_STATES.INVALID_STRUCTURE };
      }
      for (const [faseNome, fase] of Object.entries(slot.fases)) {
        if (!Object.values(FASES).includes(faseNome)
          || !fase || typeof fase !== 'object' || Array.isArray(fase)) {
          return { ok: false, state: LEDGER_STATES.INVALID_STRUCTURE };
        }
        if (typeof fase.permitId !== 'string'
          || fase.permitId.trim() === ''
          || typeof fase.slotId !== 'string'
          || fase.slotId !== slotId
          || fase.fase !== faseNome
          || !Object.values(ESTADOS_PERMIT).includes(String(fase.status || ''))
          || fase.status === ESTADOS_PERMIT.CONSUMED
            && (typeof fase.consumidoEm !== 'string' || !fase.consumidoEm.trim())) {
          return { ok: false, state: LEDGER_STATES.INVALID_STRUCTURE };
        }
      }
      const slotDef = SLOTS_TEF27.find((item) => item.id === slotId);
      const pagamento = slot.fases[FASES.PAGAMENTO];
      if (!pagamento || !slotDef
        || pagamento.operacao !== slotDef.operacaoPagamento) {
        return { ok: false, state: LEDGER_STATES.INVALID_STRUCTURE };
      }
    }
  }
  if (parsed.goEstReal != null
    && (typeof parsed.goEstReal !== 'object' || Array.isArray(parsed.goEstReal))) {
    return { ok: false, state: LEDGER_STATES.INVALID_STRUCTURE };
  }
  return { ok: true, state: LEDGER_STATES.VALID };
}

function inspecionarConteudoLedger(conteudo) {
  if (typeof conteudo !== 'string') {
    return { state: LEDGER_STATES.CORRUPT, ledger: null };
  }
  if (conteudo.trim() === '') {
    return { state: LEDGER_STATES.EMPTY, ledger: null };
  }
  let parsed;
  try {
    parsed = JSON.parse(conteudo);
  } catch (_) {
    return { state: LEDGER_STATES.CORRUPT, ledger: null };
  }
  const validacao = validarEstruturaLedger(parsed);
  if (!validacao.ok) {
    return { state: validacao.state, ledger: null };
  }
  return {
    state: LEDGER_STATES.VALID,
    ledger: {
      versao: parsed.versao,
      atualizadoEm: parsed.atualizadoEm || null,
      sessao: parsed.sessao && typeof parsed.sessao === 'object'
        ? parsed.sessao
        : null,
      eventos: parsed.eventos,
      goEstReal: parsed.goEstReal && typeof parsed.goEstReal === 'object'
        ? parsed.goEstReal
        : null
    }
  };
}

function lerLedgerUnlocked(ledgerPath) {
  let existe;
  try {
    existe = fs.existsSync(ledgerPath);
  } catch (error) {
    const falha = criarErroIntegridadeLedger(
      LEDGER_STATES.CORRUPT,
      `Falha ao verificar o ledger TEF-28: ${error.code || error.message}`
    );
    throw falha;
  }
  if (!existe) throw criarErroIntegridadeLedger(LEDGER_STATES.NOT_FOUND);
  let bruto;
  try {
    bruto = fs.readFileSync(ledgerPath, 'utf8');
  } catch (error) {
    const falha = criarErroIntegridadeLedger(
      LEDGER_STATES.CORRUPT,
      `Falha ao ler o ledger TEF-28: ${error.code || error.message}`
    );
    throw falha;
  }
  const inspecao = inspecionarConteudoLedger(bruto);
  if (inspecao.state !== LEDGER_STATES.VALID) {
    throw criarErroIntegridadeLedger(inspecao.state);
  }
  return inspecao.ledger;
}

function gravarLedgerUnlocked(ledgerPath, ledger) {
  const payload = {
    versao: 1,
    atualizadoEm: new Date().toISOString(),
    sessao: ledger.sessao || null,
    eventos: Array.isArray(ledger.eventos) ? ledger.eventos.slice(-500) : [],
    goEstReal: ledger.goEstReal && typeof ledger.goEstReal === 'object' ? ledger.goEstReal : null
  };
  const tmp = `${ledgerPath}.${process.pid}.${Date.now()}.tmp`;
  fs.mkdirSync(path.dirname(ledgerPath), { recursive: true });
  fs.writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, ledgerPath);
}

function lerLedgerTef28Central(ledgerPath = obterCaminhoLedger()) {
  return lerLedgerUnlocked(ledgerPath);
}

function gravarLedgerTef28Central(ledgerPath, ledger) {
  if (ledgerPath == null) {
    throw new TypeError('Caminho do ledger TEF-28 obrigatório');
  }
  gravarLedgerUnlocked(ledgerPath, ledger);
}

function comLockLedgerTef28Central(fn) {
  if (typeof fn !== 'function') {
    throw new TypeError('Operação central do ledger TEF-28 obrigatória');
  }
  return comLockLedger(fn);
}

function comLockLedger(fn) {
  const ledgerPath = obterCaminhoLedger();
  const fd = adquirirLock(ledgerPath);
  try {
    const ledger = lerLedgerUnlocked(ledgerPath);
    return fn(ledger, ledgerPath);
  } finally {
    liberarLock(fd, ledgerPath);
  }
}

function auditar(ledger, tipo, dados = {}) {
  ledger.eventos.push({
    em: new Date().toISOString(),
    tipo,
    sprint: SPRINT,
    ...dados
  });
  try {
    const destaxaLogger = require('./destaxaLogger');
    destaxaLogger.registrarPersistente(`tef28.${tipo}`, { sprint: SPRINT, ...dados });
  } catch (_) { /* best-effort */ }
}

function valorTruthy(v) {
  return v === true || v === 1 || v === '1' || v === 'true' || v === 'TRUE' || v === 'yes';
}

function detectarContornoCliente(pedido = {}) {
  const chaves = [
    'forcar_real', 'forcarExecucaoReal', 'forcar_execucao_real', 'execucao_real',
    'DESTAXA_REAL_TRANSACTION_ENABLED', 'estornoComercialHabilitadoNoCds',
    'contornar_gate', 'habilitar_estorno', 'modo_real', 'carregar_dll',
    // TEF-29 — cliente não arma ciclo EST; só o servidor decide.
    'executarCicloReal', 'executar_ciclo_real', 'executarCiclo', 'permitir_dll',
    'driverEst', 'driver_est', 'driver', 'nativeHost', 'native_host',
    // TEF-37 — GO financeiro nunca vem do frontend.
    'permitirExecucaoEstReal', 'permitir_execucao_est_real', 'goEstReal', 'go_est_real'
  ];
  for (const k of chaves) {
    if (pedido[k] != null && pedido[k] !== false && pedido[k] !== 0 && pedido[k] !== '0') {
      if (typeof pedido[k] === 'object') return true;
      if (valorTruthy(pedido[k])) return true;
    }
  }
  const modo = String(pedido.modo || '').trim().toLowerCase();
  if (modo === 'real' || modo === 'dll' || modo === 'native' || modo === 'producao') return true;
  return false;
}

/** Revoga permits ISSUED restantes (encerramento/expiração). */
function revogarPermitsRestantesNaSessao(sessao, motivo) {
  if (!sessao || !sessao.slots) return 0;
  let n = 0;
  for (const slot of Object.values(sessao.slots)) {
    for (const fase of Object.values(slot.fases || {})) {
      if (fase && fase.status === ESTADOS_PERMIT.ISSUED) {
        fase.status = ESTADOS_PERMIT.BLOQUEADO;
        fase.bloqueadoMotivo = String(motivo || 'SESSAO_ENCERRADA').slice(0, 120);
        n += 1;
      }
    }
  }
  return n;
}

function normalizarModalidade(v) {
  const s = String(v || '').trim().toLowerCase();
  if (s === 'debito' || s === 'cartao_debito') return 'cartao_debito';
  if (s === 'credito' || s === 'cartao_credito') return 'cartao_credito';
  if (s === 'pix' || s === 'pix_tef') return 'pix';
  return s;
}

function tiposPermitidosParaModalidade(modalidade) {
  if (modalidade === 'cartao_debito') return Object.freeze(['cartao_debito', 'debito']);
  if (modalidade === 'cartao_credito') return Object.freeze(['cartao_credito', 'credito']);
  if (modalidade === 'pix') return Object.freeze(['pix', 'pix_tef']);
  return Object.freeze([]);
}

function faseReversaoDoSlot(slotDef) {
  if (slotDef.proibeChamarEstDestaxa || slotDef.modalidade === 'pix') {
    return FASES.DEVOLUCAO_PIX;
  }
  return FASES.EST;
}

function criarPermitFase({ slotId, fase, modalidade, operacao }) {
  return {
    permitId: novoId('permit'),
    slotId,
    fase,
    modalidade,
    operacao,
    valorCentavos: VALOR_HOMOLOGACAO_CENTAVOS,
    status: ESTADOS_PERMIT.ISSUED,
    emitidoEm: new Date().toISOString(),
    consumidoEm: null,
    resultado: null,
    bloqueadoMotivo: null
  };
}

function criarSlotsIniciais() {
  const slots = {};
  for (const def of SLOTS_TEF27) {
    const faseRev = faseReversaoDoSlot(def);
    const operacaoPagamento = def.operacaoPagamento;
    const operacaoReversao = faseRev === FASES.EST ? OPERACOES.EST : 'DEVOLUCAO_PIX';
    slots[def.id] = {
      slotId: def.id,
      modalidade: def.modalidade,
      valorCentavos: VALOR_HOMOLOGACAO_CENTAVOS,
      produtoReferencia: def.produtoReferencia,
      estado: ESTADOS_SLOT.AGUARDANDO_VINCULO,
      vendaId: null,
      tefTransacaoId: null,
      proibeChamarEstDestaxa: def.proibeChamarEstDestaxa === true,
      fases: {
        [FASES.PAGAMENTO]: criarPermitFase({
          slotId: def.id,
          fase: FASES.PAGAMENTO,
          modalidade: def.modalidade,
          operacao: operacaoPagamento
        }),
        [faseRev]: criarPermitFase({
          slotId: def.id,
          fase: faseRev,
          modalidade: def.modalidade,
          operacao: operacaoReversao
        })
      }
    };
  }
  return slots;
}

function projetarSessao(sessao) {
  if (!sessao) {
    return {
      status: ESTADOS_SESSAO.INATIVA,
      ativa: false,
      slots: null
    };
  }
  return {
    id: sessao.id,
    status: sessao.status,
    ativa: sessao.status === ESTADOS_SESSAO.ATIVA,
    ativadoEm: sessao.ativadoEm,
    ativadoPor: sessao.ativadoPor,
    expiraEm: sessao.expiraEm,
    encerradoEm: sessao.encerradoEm || null,
    motivoEncerramento: sessao.motivoEncerramento || null,
    totalPagamentosAutorizadosCentavos: VALOR_HOMOLOGACAO_CENTAVOS * SLOTS_TEF27.length,
    slots: sessao.slots
  };
}

function marcarExpiracaoSeNecessario(ledger, agora = agoraMs()) {
  const sessao = ledger.sessao;
  if (!sessao || sessao.status !== ESTADOS_SESSAO.ATIVA) return false;
  if (Number(sessao.expiraEmMs) <= agora) {
    const revogados = revogarPermitsRestantesNaSessao(sessao, 'TTL_SESSAO');
    sessao.status = ESTADOS_SESSAO.EXPIRADA;
    sessao.encerradoEm = new Date(agora).toISOString();
    sessao.motivoEncerramento = 'TTL_SESSAO';
    auditar(ledger, 'sessao.expirada', { sessaoId: sessao.id, permitsRevogados: revogados });
    return true;
  }
  return false;
}

function slotsFinais(sessao) {
  const estadosFinais = new Set([
    ESTADOS_SLOT.CONCLUIDO,
    ESTADOS_SLOT.BLOQUEADO_RECONCILIACAO,
    ESTADOS_SLOT.RECUSADO
  ]);
  return Object.values(sessao.slots || {}).every((s) => estadosFinais.has(s.estado));
}

function encerrarSeCompleta(ledger, motivo = 'TRES_SLOTS_FINALIZADOS') {
  const sessao = ledger.sessao;
  if (!sessao || sessao.status !== ESTADOS_SESSAO.ATIVA) return false;
  if (!slotsFinais(sessao)) return false;
  const revogados = revogarPermitsRestantesNaSessao(sessao, motivo);
  sessao.status = ESTADOS_SESSAO.ENCERRADA;
  sessao.encerradoEm = new Date().toISOString();
  sessao.motivoEncerramento = motivo;
  auditar(ledger, 'sessao.encerrada_auto', { sessaoId: sessao.id, motivo, permitsRevogados: revogados });
  return true;
}

/**
 * Ativação autenticada — exige frase explícita e confirmação do operador.
 * Recusa se gate global DESTAXA_REAL estiver ON (preferir permits com gate OFF).
 */
function ativarSessaoTef28(opcoes = {}) {
  if (detectarContornoCliente(opcoes)) {
    return {
      ok: false,
      codigo: 'TEF28_CONTORNO_CLIENTE_RECUSADO',
      mensagem: 'Parâmetros de contorno do cliente não ativam TEF-28.',
      dll_chamada: false,
      sefaz_acionada: false
    };
  }
  if (opcoes.confirmacao_operador !== true) {
    return {
      ok: false,
      codigo: 'TEF28_CONFIRMACAO_OPERADOR_OBRIGATORIA',
      mensagem: 'confirmacao_operador=true é obrigatória para ativar TEF-28.'
    };
  }
  const frase = String(opcoes.frase_confirmacao || '').trim();
  if (frase !== FRASE_CONFIRMACAO_ATIVACAO) {
    return {
      ok: false,
      codigo: 'TEF28_FRASE_CONFIRMACAO_INVALIDA',
      mensagem: `Informe a frase exata: ${FRASE_CONFIRMACAO_ATIVACAO}`
    };
  }
  if (transacaoRealHabilitada()) {
    return {
      ok: false,
      codigo: 'TEF28_GATE_GLOBAL_ON_RECUSADO',
      mensagem: `${REAL_TRANSACTION_ENV}=1 — TEF-28 exige gate global OFF + permits tipados.`
    };
  }

  let resultado;
  try {
    resultado = comLockLedger((ledger, ledgerPath) => {
    marcarExpiracaoSeNecessario(ledger);
    if (ledger.sessao && ledger.sessao.status === ESTADOS_SESSAO.ATIVA) {
      return {
        ok: false,
        codigo: 'TEF28_SESSAO_JA_ATIVA',
        mensagem: 'Já existe sessão TEF-28 ativa. Encerre antes de reativar.',
        sessao: projetarSessao(ledger.sessao)
      };
    }

    const agora = agoraMs();
    const sessao = {
      id: novoId('sessao'),
      status: ESTADOS_SESSAO.ATIVA,
      ativadoEm: new Date(agora).toISOString(),
      ativadoPor: {
        usuarioId: opcoes.usuarioId != null ? Number(opcoes.usuarioId) : null,
        usuarioNome: String(opcoes.usuarioNome || opcoes.emitidoPor || 'operador').slice(0, 80)
      },
      confirmacaoOperador: true,
      fraseConfirmacao: FRASE_CONFIRMACAO_ATIVACAO,
      expiraEmMs: agora + TTL_SESSAO_MS,
      expiraEm: new Date(agora + TTL_SESSAO_MS).toISOString(),
      encerradoEm: null,
      motivoEncerramento: null,
      habilitarDestaxaRealTransactionEnabled: false,
      habilitarEstornoComercialGlobal: false,
      slots: criarSlotsIniciais()
    };
    ledger.sessao = sessao;
    auditar(ledger, 'sessao.ativada', {
      sessaoId: sessao.id,
      operador: sessao.ativadoPor,
      slots: Object.keys(sessao.slots)
    });
    gravarLedgerUnlocked(ledgerPath, ledger);
    return {
      ok: true,
      codigo: null,
      mensagem: 'Sessão TEF-28 ativada — 3 slots liberados via permits; gates globais OFF.',
      sessao: projetarSessao(sessao),
      gates: assertGatesGlobaisOff(),
      dll_chamada: false,
      sefaz_acionada: false
    };
    });
  } catch (error) {
    if (error.ledgerState) {
      return {
        ok: false,
        codigo: error.codigo,
        ledgerState: error.ledgerState,
        mensagem: error.message,
        dll_chamada: false,
        sefaz_acionada: false
      };
    }
    throw error;
  }
  return resultado;
}

function emitirAutorizacaoInternaInicializacaoLedgerTef28() {
  const nonce = novoId('ledger_init');
  autorizacoesInternasInicializacaoLedger.add(nonce);
  return Object.freeze({
    operacao: 'INICIALIZAR_LEDGER_TEF28',
    nonce,
    frase: FRASE_INICIALIZACAO_LEDGER_AUSENTE
  });
}

function inicializarLedgerTef28Legitimo({
  autorizacaoInterna,
  confirmacao_operador,
  frase_confirmacao,
  usuarioId = null,
  usuarioNome = null
} = {}) {
  if (!autorizacaoInterna
    || autorizacaoInterna.operacao !== 'INICIALIZAR_LEDGER_TEF28'
    || typeof autorizacaoInterna.nonce !== 'string'
    || !autorizacoesInternasInicializacaoLedger.has(autorizacaoInterna.nonce)) {
    return {
      ok: false,
      codigo: 'TEF28_INICIALIZACAO_SEM_AUTORIZACAO_INTERNA',
      ledgerState: LEDGER_STATES.NOT_FOUND,
      mensagem: 'Inicialização de ledger exige autorização interna one-shot.',
      dll_chamada: false
    };
  }
  if (confirmacao_operador !== true
    || String(frase_confirmacao || '').trim() !== FRASE_CONFIRMACAO_ATIVACAO
    || String(autorizacaoInterna.frase || '').trim()
      !== FRASE_INICIALIZACAO_LEDGER_AUSENTE) {
    return {
      ok: false,
      codigo: 'TEF28_INICIALIZACAO_LEDGER_CONFIRMACAO_INVALIDA',
      ledgerState: LEDGER_STATES.NOT_FOUND,
      mensagem: 'Inicialização legítima exige confirmação e frase internas válidas.',
      dll_chamada: false
    };
  }

  autorizacoesInternasInicializacaoLedger.delete(autorizacaoInterna.nonce);
  const ledgerPath = obterCaminhoLedger();
  const fd = adquirirLock(ledgerPath);
  try {
    try {
      lerLedgerUnlocked(ledgerPath);
      return {
        ok: false,
        codigo: 'TEF28_INICIALIZACAO_LEDGER_JA_EXISTENTE',
        ledgerState: LEDGER_STATES.VALID,
        mensagem: 'Inicialização recusada: o ledger já existe e é verificável.',
        dll_chamada: false
      };
    } catch (error) {
      if (error.ledgerState !== LEDGER_STATES.NOT_FOUND) {
        return {
          ok: false,
          codigo: error.codigo,
          ledgerState: error.ledgerState,
          mensagem: error.message,
          dll_chamada: false
        };
      }
    }
    const ledger = ledgerVazio();
    const agora = agoraMs();
    ledger.sessao = {
      id: novoId('sessao'),
      status: ESTADOS_SESSAO.ATIVA,
      ativadoEm: new Date(agora).toISOString(),
      ativadoPor: {
        usuarioId: usuarioId != null ? Number(usuarioId) : null,
        usuarioNome: String(usuarioNome || 'inicializacao-interna').slice(0, 80)
      },
      confirmacaoOperador: true,
      fraseConfirmacao: FRASE_CONFIRMACAO_ATIVACAO,
      expiraEmMs: agora + TTL_SESSAO_MS,
      expiraEm: new Date(agora + TTL_SESSAO_MS).toISOString(),
      encerradoEm: null,
      motivoEncerramento: null,
      habilitarDestaxaRealTransactionEnabled: false,
      habilitarEstornoComercialGlobal: false,
      slots: criarSlotsIniciais()
    };
    auditar(ledger, 'sessao.inicializada_legitimamente', {
      sessaoId: ledger.sessao.id,
      operadorInterno: true,
      slots: Object.keys(ledger.sessao.slots)
    });
    gravarLedgerUnlocked(ledgerPath, ledger);
    return {
      ok: true,
      codigo: null,
      ledgerState: LEDGER_STATES.VALID,
      sessao: projetarSessao(ledger.sessao),
      gates: assertGatesGlobaisOff(),
      dll_chamada: false
    };
  } finally {
    liberarLock(fd, ledgerPath);
  }
}

function encerrarSessaoTef28(opcoes = {}) {
  if (detectarContornoCliente(opcoes)) {
    return {
      ok: false,
      codigo: 'TEF28_CONTORNO_CLIENTE_RECUSADO',
      mensagem: 'Contorno do cliente recusado no encerramento.'
    };
  }
  return comLockLedger((ledger, ledgerPath) => {
    if (!ledger.sessao || ledger.sessao.status !== ESTADOS_SESSAO.ATIVA) {
      return {
        ok: false,
        codigo: 'TEF28_SESSAO_INATIVA',
        mensagem: 'Não há sessão TEF-28 ativa para encerrar.',
        sessao: projetarSessao(ledger.sessao)
      };
    }
    const motivo = String(opcoes.motivo || 'ENCERRAMENTO_MANUAL').slice(0, 120);
    const revogados = revogarPermitsRestantesNaSessao(ledger.sessao, motivo);
    ledger.sessao.status = ESTADOS_SESSAO.ENCERRADA;
    ledger.sessao.encerradoEm = new Date().toISOString();
    ledger.sessao.motivoEncerramento = motivo;
    auditar(ledger, 'sessao.encerrada_manual', {
      sessaoId: ledger.sessao.id,
      motivo: ledger.sessao.motivoEncerramento,
      permitsRevogados: revogados,
      operador: {
        usuarioId: opcoes.usuarioId != null ? Number(opcoes.usuarioId) : null,
        usuarioNome: String(opcoes.usuarioNome || '').slice(0, 80) || null
      }
    });
    gravarLedgerUnlocked(ledgerPath, ledger);
    return {
      ok: true,
      mensagem: 'Sessão TEF-28 encerrada. Permits restantes revogados; nenhuma nova operação autorizada.',
      permitsRevogados: revogados,
      sessao: projetarSessao(ledger.sessao),
      dll_chamada: false,
      sefaz_acionada: false
    };
  });
}

function inspecionarSessaoTef28() {
  return comLockLedger((ledger, ledgerPath) => {
    const mudou = marcarExpiracaoSeNecessario(ledger);
    if (mudou) gravarLedgerUnlocked(ledgerPath, ledger);
    return {
      sprint: SPRINT,
      fraseConfirmacaoAtivacao: FRASE_CONFIRMACAO_ATIVACAO,
      ledgerPath: obterCaminhoLedger(),
      sessao: projetarSessao(ledger.sessao),
      idsProibidos: IDS_PROIBIDOS,
      gates: assertGatesGlobaisOff(),
      eventosRecentes: (ledger.eventos || []).slice(-20),
      dll_chamada: false,
      sefaz_acionada: false
    };
  });
}

/**
 * Leitura do status TEF-28 sem lock exclusivo.
 * Usado pelo GET /homologacao-tef28/status no PDV Electron (backend no mesmo
 * processo): evita sleepSync do adquirirLock, que congela a UI antes do confirm.
 * Expiração é avaliada só em memória (sem gravar). Mutações continuam com lock.
 */
function inspecionarSessaoTef28SomenteLeitura() {
  const ledgerPath = obterCaminhoLedger();
  let ledger;
  try {
    ledger = lerLedgerUnlocked(ledgerPath);
  } catch (error) {
    if (error && (
      error.codigo === 'TEF28_LEDGER_NAO_ENCONTRADO'
      || error.code === 'TEF28_LEDGER_NAO_ENCONTRADO'
    )) {
      return {
        sprint: SPRINT,
        fraseConfirmacaoAtivacao: FRASE_CONFIRMACAO_ATIVACAO,
        ledgerPath,
        sessao: projetarSessao(null),
        idsProibidos: IDS_PROIBIDOS,
        gates: assertGatesGlobaisOff(),
        eventosRecentes: [],
        dll_chamada: false,
        sefaz_acionada: false,
        leituraSemLock: true
      };
    }
    throw error;
  }
  const copia = JSON.parse(JSON.stringify(ledger));
  marcarExpiracaoSeNecessario(copia);
  return {
    sprint: SPRINT,
    fraseConfirmacaoAtivacao: FRASE_CONFIRMACAO_ATIVACAO,
    ledgerPath,
    sessao: projetarSessao(copia.sessao),
    idsProibidos: IDS_PROIBIDOS,
    gates: assertGatesGlobaisOff(),
    eventosRecentes: (copia.eventos || []).slice(-20),
    dll_chamada: false,
    sefaz_acionada: false,
    leituraSemLock: true
  };
}

function lerLedgerSnapshotReadOnly() {
  let conteudo;
  try {
    conteudo = fs.readFileSync(obterCaminhoLedger(), 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') {
      throw criarErroIntegridadeLedger(LEDGER_STATES.NOT_FOUND);
    }
    throw criarErroIntegridadeLedger(
      LEDGER_STATES.CORRUPT,
      `Falha ao ler o ledger TEF-28 (${error && error.code ? error.code : 'ERRO_IO'}).`
    );
  }
  const inspecao = inspecionarConteudoLedger(conteudo);
  if (inspecao.state !== LEDGER_STATES.VALID) {
    throw criarErroIntegridadeLedger(inspecao.state);
  }
  return inspecao.ledger;
}

/**
 * Snapshot TEF-28 sem lock, escrita, sweep de lease ou consulta ao banco.
 * O ledger só é lido quando os accessors do runtime ativo estão disponíveis.
 */
function obterSnapshotTef28ReadOnly({
  runtimeAcessivel = false,
  agoraMs: instanteFornecido
} = {}) {
  const instante = instanteFornecido == null ? Date.now() : Number(instanteFornecido);
  if (!Number.isFinite(instante)) {
    throw new TypeError('O instante do snapshot TEF-28 é inválido.');
  }
  const capturadoEm = new Date(instante).toISOString();
  if (runtimeAcessivel !== true) {
    return {
      status: 'NOT_VERIFIABLE',
      runtimeAcessivel: false,
      capturadoEm,
      ledgerStatus: 'NOT_VERIFIABLE',
      ledgerAtualizadoEm: null,
      sessao: { status: 'NOT_VERIFIABLE', ativa: null },
      slotPix: {
        status: 'NOT_VERIFIABLE',
        slotId: 'TEF27-PIX',
        estado: null,
        vendaId: null
      },
      gates: { status: 'NOT_VERIFIABLE', global: null, sessao: null }
    };
  }

  const ledger = lerLedgerSnapshotReadOnly();
  const sessaoLedger = ledger && ledger.sessao;
  if (sessaoLedger != null
    && (typeof sessaoLedger !== 'object' || Array.isArray(sessaoLedger))) {
    const falha = new Error('A sessão persistida no ledger TEF-28 é inválida.');
    falha.codigo = 'TEF28_SESSAO_ESTRUTURA_INVALIDA';
    throw falha;
  }
  const gateGlobal = inspecionarGateFinanceiro();
  const gates = {
    status: 'OBSERVED',
    global: {
      status: gateGlobal.habilitado ? 'ON' : 'OFF',
      habilitado: gateGlobal.habilitado,
      ambiguo: gateGlobal.ambiguo
    },
    sessao: sessaoLedger ? {
      destaxaRealTransactionEnabled:
        typeof sessaoLedger.habilitarDestaxaRealTransactionEnabled === 'boolean'
          ? sessaoLedger.habilitarDestaxaRealTransactionEnabled
          : null,
      estornoComercialHabilitado:
        typeof sessaoLedger.habilitarEstornoComercialGlobal === 'boolean'
          ? sessaoLedger.habilitarEstornoComercialGlobal
          : null
    } : null
  };

  if (sessaoLedger == null) {
    return {
      status: 'OBSERVED',
      runtimeAcessivel: true,
      capturadoEm,
      ledgerStatus: ledger ? 'PRESENT_WITHOUT_SESSION' : 'NOT_FOUND',
      ledgerAtualizadoEm: ledger ? ledger.atualizadoEm || null : null,
      sessao: { status: 'INATIVA', ativa: false, expiraEm: null },
      slotPix: { status: 'NOT_FOUND', slotId: 'TEF27-PIX', estado: null, vendaId: null },
      gates
    };
  }

  const statusPersistido = String(sessaoLedger.status || '');
  if (!Object.values(ESTADOS_SESSAO).includes(statusPersistido)) {
    const falha = new Error('O estado da sessão TEF-28 no ledger é inválido.');
    falha.codigo = 'TEF28_SESSAO_STATUS_INVALIDO';
    throw falha;
  }

  let sessaoExpirada = false;
  if (statusPersistido === ESTADOS_SESSAO.ATIVA) {
    const expiraEmMs = Number(sessaoLedger.expiraEmMs);
    if (!Number.isFinite(expiraEmMs)) {
      const falha = new Error('A expiração da sessão TEF-28 é inválida.');
      falha.codigo = 'TEF28_SESSAO_EXPIRACAO_INVALIDA';
      throw falha;
    }
    sessaoExpirada = expiraEmMs <= instante;
  }
  const statusSessao = sessaoExpirada
    ? ESTADOS_SESSAO.EXPIRADA
    : statusPersistido;
  const sessaoAtiva = statusSessao === ESTADOS_SESSAO.ATIVA;
  const sessao = {
    status: statusSessao,
    statusPersistido,
    ativa: sessaoAtiva,
    expiraEm: sessaoLedger.expiraEm || null
  };

  let slotPix = {
    status: 'NOT_VERIFIABLE',
    slotId: 'TEF27-PIX',
    estado: null,
    vendaId: null,
    motivo: sessaoExpirada ? 'SESSAO_EXPIRADA' : 'SESSAO_NAO_ATIVA'
  };
  if (sessaoAtiva) {
    if (!sessaoLedger.slots || typeof sessaoLedger.slots !== 'object'
      || Array.isArray(sessaoLedger.slots)) {
      const falha = new Error('Os slots da sessão TEF-28 no ledger são inválidos.');
      falha.codigo = 'TEF28_SESSAO_SLOTS_INVALIDOS';
      throw falha;
    }
    const slot = sessaoLedger.slots['TEF27-PIX'];
    if (!slot) {
      slotPix = { status: 'NOT_FOUND', slotId: 'TEF27-PIX', estado: null, vendaId: null };
    } else {
      if (typeof slot !== 'object' || Array.isArray(slot)
        || (slot.slotId != null && String(slot.slotId).toUpperCase() !== 'TEF27-PIX')
        || normalizarModalidade(slot.modalidade) !== 'pix'
        || !Object.values(ESTADOS_SLOT).includes(String(slot.estado || ''))) {
        const falha = new Error('O slot TEF27-PIX no ledger tem estrutura ou estado inválido.');
        falha.codigo = 'TEF28_SLOT_PIX_INVALIDO';
        throw falha;
      }
      if (!slot.fases || typeof slot.fases !== 'object' || Array.isArray(slot.fases)) {
        const falha = new Error('As fases do slot TEF27-PIX no ledger são inválidas.');
        falha.codigo = 'TEF28_SLOT_PIX_FASES_INVALIDAS';
        throw falha;
      }
      const pagamento = slot.fases[FASES.PAGAMENTO];
      const devolucao = slot.fases && slot.fases[FASES.DEVOLUCAO_PIX];
      if (!pagamento || typeof pagamento !== 'object'
        || !Object.values(ESTADOS_PERMIT).includes(String(pagamento.status || ''))
        || String(pagamento.operacao || '').toUpperCase() !== 'PIX') {
        const falha = new Error('O permit de pagamento PIX no ledger é inválido.');
        falha.codigo = 'TEF28_PERMIT_PIX_INVALIDO';
        throw falha;
      }
      slotPix = {
        status: 'OBSERVED',
        origem: 'TEF28_LEDGER',
        slotId: slot.slotId || 'TEF27-PIX',
        modalidade: slot.modalidade || null,
        estado: slot.estado || null,
        vendaId: slot.vendaId == null ? null : slot.vendaId,
        valorCentavos: slot.valorCentavos == null ? null : slot.valorCentavos,
        pagamento: pagamento ? {
          status: pagamento.status || null,
          operacao: pagamento.operacao || null,
          resultado: pagamento.resultado || null,
          consumidoEm: pagamento.consumidoEm || null
        } : null,
        devolucaoPix: devolucao ? {
          status: devolucao.status || null,
          operacao: devolucao.operacao || null,
          resultado: devolucao.resultado || null,
          consumidoEm: devolucao.consumidoEm || null
        } : null
      };
    }
  }

  return {
    status: 'OBSERVED',
    runtimeAcessivel: true,
    capturadoEm,
    ledgerStatus: ledger ? 'PRESENT' : 'NOT_FOUND',
    ledgerAtualizadoEm: ledger ? ledger.atualizadoEm || null : null,
    sessao,
    slotPix,
    gates
  };
}

function obterSlotTef28ReadOnly({ slot_id, runtimeAcessivel = false } = {}) {
  const slotId = String(slot_id || '').trim().toUpperCase();
  if (!SLOTS_TEF27.some((slot) => slot.id === slotId)) {
    return { status: 'NOT_FOUND', slotId, slot: null };
  }
  if (runtimeAcessivel !== true) {
    return { status: 'NOT_VERIFIABLE', slotId, slot: null };
  }

  const ledger = lerLedgerSnapshotReadOnly();
  const sessao = ledger && ledger.sessao;
  const slot = sessao?.slots?.[slotId];
  if (!slot) return { status: 'NOT_FOUND', slotId, slot: null };

  return {
    status: 'OBSERVED',
    slotId,
    sessaoStatus: sessao.status || null,
    capturadoEm: new Date().toISOString(),
    slot: JSON.parse(JSON.stringify(slot))
  };
}

function finalizarSlotTef28Recuperado({
  slot_id,
  venda_id,
  tef_transacao_id = null,
  resultado,
  evidencia
} = {}) {
  const slotId = String(slot_id || '').trim().toUpperCase();
  const vendaId = Number(venda_id);
  const tefId = tef_transacao_id == null ? null : Number(tef_transacao_id);
  const resultadoNorm = String(resultado || '').trim().toUpperCase();
  const resultadosPermitidos = new Set([
    'PRE_TX_FAILED',
    'CONFIRMED_DENIED',
    'PAYMENT_CONFIRMED_LINKED',
    'REVERSAL_CONFIRMED'
  ]);
  if (!resultadosPermitidos.has(resultadoNorm)
    || !Number.isSafeInteger(vendaId)
    || vendaId <= 0
    || !evidencia
    || evidencia.verificada !== true
    || evidencia.runtimeVerificado !== true
    || Number(evidencia.vendaId) !== vendaId
    || (tefId != null && Number(evidencia.tefTransacaoId) !== tefId)) {
    return {
      ok: false,
      codigo: 'TEF28_EVIDENCIA_RECUPERACAO_INVALIDA',
      mensagem: 'A recuperação exige evidência interna, correlacionada e runtime verificável.'
    };
  }

  return comLockLedger((ledger, ledgerPath) => {
    const sessao = ledger.sessao;
    const slot = sessao?.slots?.[slotId];
    if (!slot) {
      return { ok: false, codigo: 'TEF28_SLOT_INVALIDO', mensagem: 'Slot ausente no ledger.' };
    }

    const eventoAnterior = (ledger.eventos || []).find((evento) =>
      evento.tipo === 'slot.recuperacao_concluida'
      && evento.slotId === slotId
      && Number(evento.vendaId) === vendaId
      && (tefId == null || Number(evento.tefTransacaoId) === tefId)
      && evento.resultado === resultadoNorm
    );
    if (eventoAnterior && slot.vendaId == null && slot.tefTransacaoId == null) {
      return { ok: true, idempotente: true, alterado: false, slot };
    }

    if (Number(slot.vendaId) !== vendaId
      || (tefId != null && slot.tefTransacaoId != null
        && Number(slot.tefTransacaoId) !== tefId)) {
      return {
        ok: false,
        codigo: 'TEF28_VINCULO_RECUPERACAO_DIVERGENTE',
        mensagem: 'Venda ou transação não corresponde ao vínculo atual do slot.'
      };
    }
    if (Object.values(sessao.slots || {}).some((outro) => outro !== slot
      && (Number(outro.vendaId) === vendaId
        || (tefId != null && Number(outro.tefTransacaoId) === tefId)))) {
      return {
        ok: false,
        codigo: 'TEF28_IDENTIDADE_DUPLICADA_NA_RECUPERACAO',
        mensagem: 'Venda ou transação vinculada a mais de um slot.'
      };
    }

    const fasePagamento = obterFasePermit(slot, FASES.PAGAMENTO);
    if (!fasePagamento) {
      return { ok: false, codigo: 'TEF28_FASE_PAGAMENTO_AUSENTE', mensagem: 'Fase de pagamento ausente.' };
    }
    if (resultadoNorm === 'PRE_TX_FAILED'
      && (evidencia.txStartExecutado !== false
        || evidencia.semPagamento !== true
        || ![
          ESTADOS_SLOT.PRONTO_PAGAMENTO,
          ESTADOS_SLOT.PAGAMENTO_EM_CURSO,
          ESTADOS_SLOT.BLOQUEADO_RECONCILIACAO,
          ESTADOS_SLOT.RECUSADO
        ].includes(slot.estado)
        || String(fasePagamento.resultado || '').toUpperCase() === 'CONFIRMADO')) {
      return { ok: false, codigo: 'TEF28_TX_START_NAO_COMPROVADO_AUSENTE', mensagem: 'Pré-TX não comprovado.' };
    }
    if (resultadoNorm === 'CONFIRMED_DENIED'
      && (evidencia.financialState !== 'CONFIRMED_DENIED'
        || evidencia.semPagamento !== true
        || fasePagamento.status !== ESTADOS_PERMIT.CONSUMED
        || String(fasePagamento.resultado || '').toUpperCase() !== 'RECUSADO'
        || tefId == null
        || ![ESTADOS_SLOT.RECUSADO, ESTADOS_SLOT.PAGAMENTO_EM_CURSO,
          ESTADOS_SLOT.BLOQUEADO_RECONCILIACAO].includes(slot.estado))) {
      return { ok: false, codigo: 'TEF28_NEGACAO_NAO_CONFIRMADA', mensagem: 'Negação financeira não confirmada.' };
    }
    if (resultadoNorm === 'PAYMENT_CONFIRMED_LINKED'
      && (slot.estado !== ESTADOS_SLOT.CONCLUIDO
        || evidencia.pagamentoVinculado !== true
        || tefId == null
        || fasePagamento.status !== ESTADOS_PERMIT.CONSUMED
        || String(fasePagamento.resultado || '').toUpperCase() !== 'CONFIRMADO'
        || Number(slot.tefTransacaoId) !== tefId)) {
      return { ok: false, codigo: 'TEF28_PAGAMENTO_AINDA_PENDENTE', mensagem: 'Conclusão comercial/financeira não comprovada.' };
    }
    if (resultadoNorm === 'REVERSAL_CONFIRMED'
      && (evidencia.reversaoConfirmada !== true
        || tefId == null
        || Number(slot.tefTransacaoId) !== tefId
        || ![ESTADOS_SLOT.PRONTO_REVERSAO, ESTADOS_SLOT.REVERSAO_EM_CURSO,
          ESTADOS_SLOT.CONCLUIDO].includes(slot.estado))) {
      return { ok: false, codigo: 'TEF28_REVERSAO_NAO_CONFIRMADA', mensagem: 'Reversão não confirmada.' };
    }

    const agora = new Date().toISOString();
    for (const [faseNome, fase] of Object.entries(slot.fases || {})) {
      if (fase && fase.status === ESTADOS_PERMIT.ISSUED) {
        fase.status = ESTADOS_PERMIT.BLOQUEADO;
        fase.bloqueadoMotivo = `RECUPERACAO_SLOT_${resultadoNorm}`;
      }
      if (faseNome === FASES.PAGAMENTO && resultadoNorm === 'PRE_TX_FAILED') {
        fase.status = ESTADOS_PERMIT.BLOQUEADO;
        fase.resultado = 'REVOGADO_PRE_TX';
        fase.resultadoEm = agora;
        fase.bloqueadoMotivo = 'RECUPERACAO_PRE_TX_CONFIRMADA';
      }
    }

    slot.vinculoEncerradoRecuperacao = {
      vendaId,
      tefTransacaoId: tefId,
      resultado: resultadoNorm,
      encerradoEm: agora
    };
    slot.vendaId = null;
    slot.tefTransacaoId = null;
    slot.estado = ESTADOS_SLOT.AGUARDANDO_VINCULO;
    slot.proibeChamarEstDestaxa = true;

    auditar(ledger, 'slot.recuperacao_concluida', {
      slotId,
      vendaId,
      tefTransacaoId: tefId,
      resultado: resultadoNorm,
      evidenciaVerificada: true,
      runtimeVerificado: true
    });
    gravarLedgerUnlocked(ledgerPath, ledger);
    return { ok: true, idempotente: false, alterado: true, slot };
  });
}

/**
 * Vincula venda nova ao slot (antes do pagamento).
 */
function vincularVendaAoSlotTef28({
  slot_id,
  venda_id,
  confirmacao_manual_operador,
  ...resto
} = {}) {
  if (detectarContornoCliente({ confirmacao_manual_operador, ...resto, slot_id, venda_id })) {
    return { ok: false, codigo: 'TEF28_CONTORNO_CLIENTE_RECUSADO', mensagem: 'Contorno recusado.' };
  }
  if (confirmacao_manual_operador !== true) {
    return {
      ok: false,
      codigo: 'TEF28_CONFIRMACAO_MANUAL_OBRIGATORIA',
      mensagem: 'Confirmação manual obrigatória para vincular venda.'
    };
  }
  const slotId = String(slot_id || '').trim().toUpperCase();
  const vendaId = Number(venda_id);
  if (!Number.isSafeInteger(vendaId) || vendaId <= 0) {
    return { ok: false, codigo: 'TEF28_VENDA_INVALIDA', mensagem: 'venda_id inválida.' };
  }
  if (ehVendaProibida(vendaId)) {
    return {
      ok: false,
      codigo: 'TEF28_VENDA_PROIBIDA',
      mensagem: `Reutilização da venda ${vendaId} é proibida (use venda nova).`
    };
  }

  return comLockLedger((ledger, ledgerPath) => {
    marcarExpiracaoSeNecessario(ledger);
    const sessao = ledger.sessao;
    if (!sessao || sessao.status !== ESTADOS_SESSAO.ATIVA) {
      return { ok: false, codigo: 'TEF28_SESSAO_INATIVA', mensagem: 'Sessão TEF-28 inativa.' };
    }
    const slot = sessao.slots[slotId];
    if (!slot) {
      return { ok: false, codigo: 'TEF28_SLOT_INVALIDO', mensagem: `Slot ${slotId} inexistente.` };
    }
    if (slot.estado !== ESTADOS_SLOT.AGUARDANDO_VINCULO) {
      return {
        ok: false,
        codigo: 'TEF28_SLOT_JA_VINCULADO',
        mensagem: `Slot ${slotId} já não está aguardando vínculo (estado=${slot.estado}).`
      };
    }
    // SEQ-02: a mesma venda pode ter N cobranças (mesmo slot após rearme, ou outra
    // modalidade). Só bloqueia se OUTRO slot ainda estiver com cobrança em aberto
    // (não quitada e não só vínculo/consumo pré-TX abandonável). Slot alvo fora da checagem.
    for (const outro of Object.values(sessao.slots)) {
      if (!outro || outro.slotId === slotId) continue;
      if (Number(outro.vendaId) !== vendaId) continue;
      const outroQuitado = slotElegivelRearmeCobrancaAposQuitacao(outro)
        || outro.estado === ESTADOS_SLOT.PRONTO_REVERSAO
        || outro.estado === ESTADOS_SLOT.CONCLUIDO;
      if (outroQuitado) continue;
      // Vínculo pré-TX (PRONTO_PAGAMENTO + ISSUED sem TEF): libera e segue — típico ao
      // trocar débito→crédito/PIX na mesma venda sequencial.
      if (slotElegivelLiberacaoVinculoPreTx(outro)) {
        outro.vendaId = null;
        outro.tefTransacaoId = null;
        outro.estado = ESTADOS_SLOT.AGUARDANDO_VINCULO;
        outro.vinculoLiberadoPreTx = {
          vendaId,
          liberadoEm: new Date().toISOString(),
          motivo: 'SEQ_AUTO_LIBERA_PRE_TX_PARA_OUTRA_MODALIDADE',
          slotDestino: slotId
        };
        auditar(ledger, 'slot.vinculo_pre_tx_liberado_auto_seq', {
          slotIdOrigem: outro.slotId,
          slotIdDestino: slotId,
          vendaId
        });
        continue;
      }
      // Consumo pré-TX abandonado (PAGAMENTO_EM_CURSO + CONSUMED sem resultado/TEF):
      // restaura permit e libera — débito/crédito/PIX (ex.: CRT cancelado no pinpad).
      if (slotElegivelRestauracaoPagamentoPreTx(outro)) {
        const faseOutro = obterFasePermit(outro, FASES.PAGAMENTO);
        faseOutro.status = ESTADOS_PERMIT.ISSUED;
        faseOutro.consumidoEm = null;
        faseOutro.resultado = null;
        faseOutro.resultadoEm = null;
        faseOutro.resultadoMensagem = null;
        outro.vendaId = null;
        outro.tefTransacaoId = null;
        outro.estado = ESTADOS_SLOT.AGUARDANDO_VINCULO;
        outro.vinculoLiberadoPreTx = {
          vendaId,
          liberadoEm: new Date().toISOString(),
          motivo: 'SEQ_AUTO_RESTAURA_LIBERA_PRE_TX_PARA_OUTRA_MODALIDADE',
          slotDestino: slotId
        };
        auditar(ledger, 'slot.pagamento_pre_tx_restaurado_liberado_auto_seq', {
          slotIdOrigem: outro.slotId,
          slotIdDestino: slotId,
          vendaId,
          permitId: faseOutro.permitId
        });
        continue;
      }
      return {
        ok: false,
        codigo: 'TEF28_VENDA_JA_VINCULADA',
        mensagem: `venda_id ${vendaId} já vinculada a ${outro.slotId}.`
      };
    }
    slot.vendaId = vendaId;
    slot.estado = ESTADOS_SLOT.PRONTO_PAGAMENTO;
    slot.proibeChamarEstDestaxa = false;
    // TEF-HML-VALOR-01 — carimba valor da cobrança no vínculo (evita meta=100 no 2º PIX).
    const valorVinculo = resto.valor_centavos != null
      ? Number(resto.valor_centavos)
      : (resto.valorCentavos != null ? Number(resto.valorCentavos) : null);
    if (ehValorHomologacaoCentavosValido(valorVinculo)) {
      slot.valorCentavos = valorVinculo;
      for (const faseAux of Object.values(slot.fases || {})) {
        if (faseAux && faseAux.status === ESTADOS_PERMIT.ISSUED) {
          faseAux.valorCentavos = valorVinculo;
        }
      }
    }
    auditar(ledger, 'slot.venda_vinculada', {
      slotId,
      vendaId,
      valorCentavos: slot.valorCentavos
    });
    gravarLedgerUnlocked(ledgerPath, ledger);
    return {
      ok: true,
      mensagem: `Venda ${vendaId} vinculada a ${slotId}.`,
      slot,
      sessao: projetarSessao(sessao),
      dll_chamada: false
    };
  });
}

function obterFasePermit(slot, fase) {
  return slot.fases && slot.fases[fase] ? slot.fases[fase] : null;
}

/**
 * Consome permit one-shot da fase (atômico). Não executa DLL/SEFAZ.
 * Retorna capability em memória para o orquestrador.
 */
function consumirPermitFaseTef28Atomico(pedido = {}) {
  if (detectarContornoCliente(pedido)) {
    return {
      ok: false,
      codigo: 'TEF28_CONTORNO_CLIENTE_RECUSADO',
      mensagem: 'Parâmetros do cliente não contornam TEF-28.',
      permit: null,
      dll_chamada: false
    };
  }
  if (pedido.confirmacao_manual_operador !== true) {
    return {
      ok: false,
      codigo: 'TEF28_CONFIRMACAO_MANUAL_OBRIGATORIA',
      mensagem: 'Confirmação manual do operador é obrigatória antes de cada fase financeira.',
      permit: null
    };
  }

  const slotId = String(pedido.slot_id || '').trim().toUpperCase();
  const fase = String(pedido.fase || '').trim().toUpperCase();
  const valorCentavos = pedido.valor_centavos != null
    ? Number(pedido.valor_centavos)
    : (pedido.valor != null ? Math.round(Number(pedido.valor) * 100) : null);
  const vendaId = pedido.venda_id != null ? Number(pedido.venda_id) : null;
  const tefId = pedido.tef_transacao_id != null ? Number(pedido.tef_transacao_id) : null;
  const modalidade = normalizarModalidade(pedido.modalidade);

  if (vendaId != null && ehVendaProibida(vendaId)) {
    return { ok: false, codigo: 'TEF28_VENDA_PROIBIDA', mensagem: 'Venda 86 proibida.', permit: null };
  }
  if (tefId != null && ehTefProibida(tefId, typeof vendaId !== "undefined" ? vendaId : null)) {
    return { ok: false, codigo: 'TEF28_TEF_PROIBIDA', mensagem: 'TEF-14 proibida.', permit: null };
  }
  if (!ehValorHomologacaoCentavosValido(valorCentavos)) {
    return {
      ok: false,
      codigo: 'TEF28_VALOR_FORA_DO_ESCOPO',
      mensagem: mensagemValorHomologacaoInvalido(valorCentavos),
      permit: null
    };
  }

  return comLockLedger((ledger, ledgerPath) => {
    marcarExpiracaoSeNecessario(ledger);
    const sessao = ledger.sessao;
    if (!sessao || sessao.status !== ESTADOS_SESSAO.ATIVA) {
      return { ok: false, codigo: 'TEF28_SESSAO_INATIVA', mensagem: 'Sessão TEF-28 inativa.', permit: null };
    }
    const slot = sessao.slots[slotId];
    if (!slot) {
      return { ok: false, codigo: 'TEF28_SLOT_INVALIDO', mensagem: 'Slot inválido.', permit: null };
    }

    if (fase === FASES.EST && slot.proibeChamarEstDestaxa) {
      return {
        ok: false,
        codigo: 'TEF28_PIX_SEM_EST_CARTAO',
        mensagem: 'Slot PIX não usa EST Destaxa; use DEVOLUCAO_PIX.',
        permit: null
      };
    }
    if (fase === FASES.DEVOLUCAO_PIX && !slot.proibeChamarEstDestaxa) {
      return {
        ok: false,
        codigo: 'TEF28_FASE_INVALIDA_SLOT',
        mensagem: 'DEVOLUCAO_PIX só no slot PIX.',
        permit: null
      };
    }

    const fasePermit = obterFasePermit(slot, fase);
    if (!fasePermit) {
      return { ok: false, codigo: 'TEF28_FASE_INVALIDA', mensagem: `Fase ${fase} inválida.`, permit: null };
    }

    if (fasePermit.status === ESTADOS_PERMIT.CONSUMED) {
      return {
        ok: false,
        codigo: 'TEF28_PERMIT_JA_CONSUMIDO',
        mensagem: 'Permit já consumido — sem reuso/retry automático.',
        permit: null
      };
    }
    if (fasePermit.status === ESTADOS_PERMIT.BLOQUEADO || fasePermit.status === ESTADOS_PERMIT.EXPIRADO) {
      return {
        ok: false,
        codigo: 'TEF28_PERMIT_BLOQUEADO',
        mensagem: `Permit ${fasePermit.status}: ${fasePermit.bloqueadoMotivo || 'indisponível'}`,
        permit: null
      };
    }
    if (fasePermit.status !== ESTADOS_PERMIT.ISSUED) {
      return { ok: false, codigo: 'TEF28_PERMIT_INDISPONIVEL', mensagem: 'Permit indisponível.', permit: null };
    }

    if (modalidade && modalidade !== slot.modalidade) {
      return {
        ok: false,
        codigo: 'TEF28_MODALIDADE_DIVERGENTE',
        mensagem: `Modalidade diverge do slot ${slotId}.`,
        permit: null
      };
    }
    if (slot.vendaId == null) {
      return {
        ok: false,
        codigo: 'TEF28_VENDA_NAO_VINCULADA',
        mensagem: 'Vincule a venda ao slot antes de consumir o permit.',
        permit: null
      };
    }
    if (vendaId != null && vendaId !== slot.vendaId) {
      return {
        ok: false,
        codigo: 'TEF28_VENDA_DIVERGENTE',
        mensagem: 'venda_id diverge da vinculada ao slot.',
        permit: null
      };
    }

    if (fase === FASES.PAGAMENTO) {
      if (slot.estado !== ESTADOS_SLOT.PRONTO_PAGAMENTO) {
        return {
          ok: false,
          codigo: 'TEF28_SLOT_NAO_PRONTO_PAGAMENTO',
          mensagem: `Estado do slot não permite pagamento (${slot.estado}).`,
          permit: null
        };
      }
    } else if (fase === FASES.EST || fase === FASES.DEVOLUCAO_PIX) {
      if (slot.estado !== ESTADOS_SLOT.PRONTO_REVERSAO) {
        return {
          ok: false,
          codigo: 'TEF28_REVERSAO_NAO_LIBERADA',
          mensagem: 'Reversão só após pagamento confirmado e vinculado.',
          permit: null
        };
      }
      if (tefId == null || slot.tefTransacaoId == null || tefId !== slot.tefTransacaoId) {
        return {
          ok: false,
          codigo: 'TEF28_TEF_NAO_VINCULADA',
          mensagem: 'EST/devolução exige tef_transacao_id vinculado ao pagamento do slot.',
          permit: null
        };
      }
    } else {
      return { ok: false, codigo: 'TEF28_FASE_INVALIDA', mensagem: `Fase ${fase} não suportada.`, permit: null };
    }

    const agora = agoraMs();
    // TEF-HML-VALOR-01 — sincroniza o valor efetivo da cobrança no slot/permit.
    slot.valorCentavos = valorCentavos;
    fasePermit.valorCentavos = valorCentavos;
    for (const faseAux of Object.values(slot.fases || {})) {
      if (faseAux && faseAux !== fasePermit && faseAux.status === ESTADOS_PERMIT.ISSUED) {
        faseAux.valorCentavos = valorCentavos;
      }
    }
    fasePermit.status = ESTADOS_PERMIT.CONSUMED;
    fasePermit.consumidoEm = new Date(agora).toISOString();
    if (fase === FASES.PAGAMENTO) {
      slot.estado = ESTADOS_SLOT.PAGAMENTO_EM_CURSO;
    } else {
      slot.estado = ESTADOS_SLOT.REVERSAO_EM_CURSO;
    }

    const capability = Object.freeze({
      exceptional: true,
      oneShot: true,
      tef28: true,
      sprint: SPRINT,
      authorizationId: fasePermit.permitId,
      permitId: fasePermit.permitId,
      sessaoId: sessao.id,
      slotId: slot.slotId,
      fase,
      valorCentavos,
      tipoPermitido: tiposPermitidosParaModalidade(slot.modalidade),
      modalidade: slot.modalidade,
      operacao: fasePermit.operacao,
      vendaId: slot.vendaId,
      tefTransacaoId: slot.tefTransacaoId,
      consumidoEm: fasePermit.consumidoEm,
      retryAllowed: false,
      proibeChamarEstDestaxa: slot.proibeChamarEstDestaxa === true,
      proibeCancelamentoFiscalAutomatico: true
    });

    auditar(ledger, 'permit.consumido', {
      sessaoId: sessao.id,
      slotId,
      fase,
      permitId: fasePermit.permitId,
      vendaId: slot.vendaId,
      tefTransacaoId: slot.tefTransacaoId,
      valorCentavos,
      modalidade: slot.modalidade
    });
    gravarLedgerUnlocked(ledgerPath, ledger);

    return {
      ok: true,
      codigo: null,
      mensagem: `Permit ${fase} consumido atomicamente — autorizado a iniciar operação financeira (orquestrador).`,
      permit: capability,
      slot,
      dll_chamada: false,
      sefaz_acionada: false
    };
  });
}

/**
 * Registra resultado da fase após tentativa (confirmado / recusado / desconhecido).
 * Timeout/desconhecido → bloqueia novas tentativas e exige reconciliação.
 */
function registrarResultadoFaseTef28({
  slot_id,
  fase,
  resultado,
  tef_transacao_id = null,
  mensagem = null,
  ...resto
} = {}) {
  if (detectarContornoCliente({ slot_id, fase, resultado, ...resto })) {
    return { ok: false, codigo: 'TEF28_CONTORNO_CLIENTE_RECUSADO', mensagem: 'Contorno recusado.' };
  }
  const slotId = String(slot_id || '').trim().toUpperCase();
  const faseNorm = String(fase || '').trim().toUpperCase();
  const res = String(resultado || '').trim().toUpperCase();

  return comLockLedger((ledger, ledgerPath) => {
    const sessao = ledger.sessao;
    if (!sessao) {
      return { ok: false, codigo: 'TEF28_SESSAO_INATIVA', mensagem: 'Sem sessão.' };
    }
    const slot = sessao.slots[slotId];
    if (!slot) {
      return { ok: false, codigo: 'TEF28_SLOT_INVALIDO', mensagem: 'Slot inválido.' };
    }
    const fasePermit = obterFasePermit(slot, faseNorm);
    if (!fasePermit || fasePermit.status !== ESTADOS_PERMIT.CONSUMED) {
      return {
        ok: false,
        codigo: 'TEF28_RESULTADO_SEM_CONSUMO',
        mensagem: 'Resultado só após permit consumido.'
      };
    }

    fasePermit.resultado = res;
    fasePermit.resultadoEm = new Date().toISOString();
    fasePermit.resultadoMensagem = mensagem ? String(mensagem).slice(0, 240) : null;

    if (res === 'CONFIRMADO') {
      if (faseNorm === FASES.PAGAMENTO) {
        const tefId = tef_transacao_id != null ? Number(tef_transacao_id) : null;
        if (tefId == null || ehTefProibida(tefId, typeof vendaId !== "undefined" ? vendaId : null)) {
          slot.estado = ESTADOS_SLOT.BLOQUEADO_RECONCILIACAO;
          fasePermit.bloqueadoMotivo = 'TEF_ID_INVALIDO_APOS_PAGAMENTO';
          auditar(ledger, 'fase.bloqueada', { slotId, fase: faseNorm, motivo: fasePermit.bloqueadoMotivo });
        } else {
          slot.tefTransacaoId = tefId;
          slot.estado = ESTADOS_SLOT.PRONTO_REVERSAO;
          auditar(ledger, 'fase.confirmada', {
            slotId,
            fase: faseNorm,
            tefTransacaoId: tefId,
            vendaId: slot.vendaId
          });
        }
      } else {
        slot.estado = ESTADOS_SLOT.CONCLUIDO;
        auditar(ledger, 'fase.confirmada', { slotId, fase: faseNorm, vendaId: slot.vendaId });
      }
    } else if (res === 'RECUSADO') {
      slot.estado = ESTADOS_SLOT.RECUSADO;
      // bloqueia retry: permit já CONSUMED; marca irmão se necessário
      auditar(ledger, 'fase.recusada', { slotId, fase: faseNorm });
    } else {
      // DESCONHECIDO / TIMEOUT / outros
      slot.estado = ESTADOS_SLOT.BLOQUEADO_RECONCILIACAO;
      for (const f of Object.values(slot.fases)) {
        if (f.status === ESTADOS_PERMIT.ISSUED) {
          f.status = ESTADOS_PERMIT.BLOQUEADO;
          f.bloqueadoMotivo = 'RECONCILIACAO_OBRIGATORIA';
        }
      }
      auditar(ledger, 'fase.desconhecida_bloqueio', {
        slotId,
        fase: faseNorm,
        resultado: res,
        exigeReconciliacao: true
      });
    }

    encerrarSeCompleta(ledger);
    gravarLedgerUnlocked(ledgerPath, ledger);
    return {
      ok: true,
      slot,
      sessao: projetarSessao(sessao),
      dll_chamada: false,
      sefaz_acionada: false
    };
  });
}

/**
 * TEF-65 — reconcilia no ledger uma aprovação já persistida para a venda 102.
 * Não consulta adquirente nem executa qualquer operação financeira.
 */
function reconciliarCreditoAprovadoTef65({
  venda_id,
  tef_transacao_id,
  operador = {},
  evidencia = {}
} = {}) {
  if (transacaoRealHabilitada()) {
    return {
      ok: false,
      codigo: 'TEF65_GATE_GLOBAL_ON_RECUSADO',
      mensagem: `${REAL_TRANSACTION_ENV}=1 — reconciliação TEF-65 exige gate OFF.`
    };
  }

  const vendaId = Number(venda_id);
  const tefId = Number(tef_transacao_id);
  const operadorNome = typeof operador === 'string'
    ? operador.trim()
    : String(operador.usuarioNome || operador.nome || '').trim();
  if (vendaId !== 102 || tefId !== 18) {
    return {
      ok: false,
      codigo: 'TEF65_OPERACAO_NAO_AUTORIZADA',
      mensagem: 'TEF-65 cobre exclusivamente venda 102 / transação TEF 18.'
    };
  }
  if (!operadorNome) {
    return {
      ok: false,
      codigo: 'TEF65_OPERADOR_AUSENTE',
      mensagem: 'Operador autenticado é obrigatório para auditoria.'
    };
  }

  return comLockLedger((ledger, ledgerPath) => {
    const sessao = ledger.sessao;
    if (!sessao || sessao.status !== ESTADOS_SESSAO.ATIVA) {
      return {
        ok: false,
        codigo: 'TEF65_SESSAO_INATIVA',
        mensagem: 'A sessão TEF-28 precisa estar ativa.'
      };
    }
    if (Number.isFinite(Number(sessao.expiraEmMs))
      && Number(sessao.expiraEmMs) > 0
      && Number(sessao.expiraEmMs) <= Date.now()) {
      return {
        ok: false,
        codigo: 'TEF65_SESSAO_EXPIRADA',
        mensagem: 'A sessão TEF-28 expirou; reconciliação recusada.'
      };
    }

    const slot = sessao.slots['TEF27-CREDITO'];
    const fasePag = slot && obterFasePermit(slot, FASES.PAGAMENTO);
    if (!slot || !fasePag) {
      return {
        ok: false,
        codigo: 'TEF65_SLOT_OU_PERMIT_AUSENTE',
        mensagem: 'Slot de crédito ou fase PAGAMENTO ausente.'
      };
    }
    if (Number(slot.vendaId) !== vendaId
      || slot.modalidade !== 'cartao_credito'
      || Number(slot.valorCentavos) !== VALOR_HOMOLOGACAO_CENTAVOS) {
      return {
        ok: false,
        codigo: 'TEF65_VINCULO_SLOT_DIVERGENTE',
        mensagem: 'Slot não corresponde à venda 102, crédito e R$ 1,00.'
      };
    }
    if (fasePag.status !== ESTADOS_PERMIT.CONSUMED
      || !fasePag.permitId
      || fasePag.modalidade !== 'cartao_credito'
      || Number(fasePag.valorCentavos) !== VALOR_HOMOLOGACAO_CENTAVOS
      || String(fasePag.operacao || '').toUpperCase() !== OPERACOES.CRT) {
      return {
        ok: false,
        codigo: 'TEF65_PERMIT_DIVERGENTE',
        mensagem: 'Permit consumido não corresponde à operação CRT de crédito.'
      };
    }
    if (slot.proibeChamarEstDestaxa === true) {
      return {
        ok: false,
        codigo: 'TEF65_SLOT_BLOQUEADO',
        mensagem: 'Slot marcado para não prosseguir; reconciliação recusada.'
      };
    }
    if (ehTefProibida(tefId, vendaId) || ehVendaProibida(vendaId)) {
      return {
        ok: false,
        codigo: 'TEF65_IDENTIDADE_PROIBIDA',
        mensagem: 'Venda ou transação consta na lista de identidades proibidas.'
      };
    }
    if (Object.values(sessao.slots).some((outro) => outro !== slot
      && (Number(outro.vendaId) === vendaId || Number(outro.tefTransacaoId) === tefId))) {
      return {
        ok: false,
        codigo: 'TEF65_IDENTIDADE_DUPLICADA',
        mensagem: 'Venda ou transação já aparece vinculada a outro slot.'
      };
    }

    const resultadoAtual = String(fasePag.resultado || '').toUpperCase();
    const tefAtual = slot.tefTransacaoId == null ? null : Number(slot.tefTransacaoId);
    if (resultadoAtual === 'CONFIRMADO'
      && slot.estado === ESTADOS_SLOT.PRONTO_REVERSAO
      && tefAtual === tefId
      && !fasePag.bloqueadoMotivo) {
      return {
        ok: true,
        idempotente: true,
        alterado: false,
        slot,
        permitId: fasePag.permitId,
        lease: { estado: 'PENDENTE_VERIFICACAO_NO_PROCESSO_PROPRIETARIO', alterada: false },
        dll_chamada_financeira: false,
        transactionAttempted: false,
        est_executado: false
      };
    }
    if (resultadoAtual !== '' && resultadoAtual !== 'CONFIRMADO') {
      return {
        ok: false,
        codigo: 'TEF65_RESULTADO_PREVIO_DIVERGENTE',
        mensagem: 'Permit já possui resultado diferente de CONFIRMADO.'
      };
    }
    if (fasePag.bloqueadoMotivo) {
      return {
        ok: false,
        codigo: 'TEF65_PERMIT_BLOQUEADO',
        mensagem: 'Permit possui motivo de bloqueio; reconciliação recusada.'
      };
    }
    if (slot.estado !== ESTADOS_SLOT.PAGAMENTO_EM_CURSO
      || (tefAtual != null && tefAtual !== tefId)) {
      return {
        ok: false,
        codigo: 'TEF65_ESTADO_SLOT_DIVERGENTE',
        mensagem: 'Slot não está no estado inconclusivo esperado para TEF-65.'
      };
    }

    const agora = new Date().toISOString();
    fasePag.resultado = 'CONFIRMADO';
    fasePag.resultadoEm = agora;
    fasePag.resultadoMensagem =
      'TEF-65: aprovado persistido em TEF 18 / venda 102; sem nova operação financeira.';
    slot.tefTransacaoId = tefId;
    slot.estado = ESTADOS_SLOT.PRONTO_REVERSAO;

    auditar(ledger, 'tef65.credito_confirmado_reconciliado', {
      slotId: slot.slotId,
      vendaId,
      tefTransacaoId: tefId,
      permitId: fasePag.permitId,
      operador: {
        usuarioId: operador.usuarioId || null,
        usuarioNome: operadorNome
      },
      evidenciaPersistida: {
        statusTef: evidencia.statusTef || 'aprovado',
        statusVenda: evidencia.statusVenda || 'concluida',
        statusPagamentoVenda: evidencia.statusPagamentoVenda || 'quitada',
        pagamentos: Number(evidencia.pagamentos) || 0,
        recebimentos: Number(evidencia.recebimentos) || 0,
        logsRelevantes: Array.isArray(evidencia.logsRelevantes)
          ? evidencia.logsRelevantes
          : []
      },
      permitReutilizavel: false,
      novoPermitEmitido: false,
      leaseAlterada: false,
      dll_chamada_financeira: false,
      tx_start_chamado: false,
      tx_continue_chamado: false,
      finalize_chamado: false,
      est_executado: false,
      sefaz_acionada: false
    });
    gravarLedgerUnlocked(ledgerPath, ledger);

    return {
      ok: true,
      idempotente: false,
      alterado: true,
      slot,
      permitId: fasePag.permitId,
      lease: { estado: 'PENDENTE_VERIFICACAO_NO_PROCESSO_PROPRIETARIO', alterada: false },
      dll_chamada_financeira: false,
      transactionAttempted: false,
      est_executado: false
    };
  });
}

/**
 * Localiza permit PAGAMENTO ISSUED compatível (sem consumir) — uso no adapter.
 */
function encontrarPermitPagamentoIssuidoTef28({
  modalidade = null,
  valorCentavos = null,
  vendaId = null,
  slotId = null,
  operacaoEsperada = null
} = {}) {
  return comLockLedger((ledger, ledgerPath) => {
    const mudou = marcarExpiracaoSeNecessario(ledger);
    if (mudou) gravarLedgerUnlocked(ledgerPath, ledger);
    const sessao = ledger.sessao;
    if (!sessao || sessao.status !== ESTADOS_SESSAO.ATIVA) {
      return { ok: false, codigo: 'TEF28_SESSAO_INATIVA', permitMeta: null, sessaoAtiva: false };
    }
    if (vendaId != null && ehVendaProibida(vendaId)) {
      return {
        ok: false,
        codigo: 'TEF28_VENDA_PROIBIDA',
        permitMeta: null,
        sessaoAtiva: true
      };
    }
    const mod = modalidade ? normalizarModalidade(modalidade) : null;
    const opEsp = operacaoEsperada
      ? String(operacaoEsperada).trim().toUpperCase()
      : null;
    const candidatos = Object.values(sessao.slots).filter((s) => {
      if (slotId && s.slotId !== String(slotId).toUpperCase()) return false;
      if (s.estado !== ESTADOS_SLOT.PRONTO_PAGAMENTO) return false;
      // TEF-HML-VALOR-01: stamp legado (ex. 100) não bloqueia cobrança com outro valor válido;
      // o valor efetivo é sincronizado no consumo do permit.
      if (valorCentavos != null) {
        const vc = Number(valorCentavos);
        if (!ehValorHomologacaoCentavosValido(vc)) return false;
        if (!ehValorHomologacaoCentavosValido(Number(s.valorCentavos))) return false;
      }
      if (mod && mod !== s.modalidade) return false;
      if (vendaId != null && s.vendaId !== Number(vendaId)) return false;
      if (s.vendaId == null) return false;
      const p = s.fases[FASES.PAGAMENTO];
      if (!p || p.status !== ESTADOS_PERMIT.ISSUED) return false;
      if (opEsp && String(p.operacao || '').toUpperCase() !== opEsp) return false;
      return true;
    });
    if (candidatos.length !== 1) {
      return {
        ok: false,
        codigo: candidatos.length === 0 ? 'TEF28_PERMIT_AUSENTE' : 'TEF28_PERMIT_AMBIGUO',
        permitMeta: null,
        sessaoAtiva: true
      };
    }
    const slot = candidatos[0];
    return {
      ok: true,
      permitMeta: {
        slotId: slot.slotId,
        fase: FASES.PAGAMENTO,
        modalidade: slot.modalidade,
        vendaId: slot.vendaId,
        operacao: slot.fases[FASES.PAGAMENTO].operacao,
        valorCentavos: slot.valorCentavos
      },
      sessaoAtiva: true
    };
  });
}

/**
 * Confirma que a capability de pagamento ainda corresponde ao permit
 * CONSUMED do ledger antes do início financeiro. Somente leitura.
 */
function validarPermitPagamentoConsumidoTef28({
  permitId,
  sessaoId,
  consumidoEm,
  slotId,
  vendaId,
  valorCentavos,
  modalidade,
  operacao
} = {}) {
  const permitIdNorm = String(permitId || '').trim();
  const sessaoIdNorm = String(sessaoId || '').trim();
  const consumidoEmNorm = String(consumidoEm || '').trim();
  const slotIdNorm = String(slotId || '').trim().toUpperCase();
  const vendaIdNorm = vendaId != null ? Number(vendaId) : null;
  const valorCentavosNorm = valorCentavos != null ? Number(valorCentavos) : null;
  const modalidadeNorm = normalizarModalidade(modalidade);
  const operacaoNorm = String(operacao || '').trim().toUpperCase();

  if (!permitIdNorm || !sessaoIdNorm || !consumidoEmNorm
      || !slotIdNorm || !Number.isSafeInteger(vendaIdNorm) || vendaIdNorm <= 0
      || !Number.isFinite(valorCentavosNorm) || operacaoNorm !== 'PIX'
      || modalidadeNorm !== 'pix') {
    return { ok: false, codigo: 'TEF28_PERMIT_VINCULO_INVALIDO' };
  }

  return comLockLedger((ledger) => {
    const sessao = ledger.sessao;
    if (!sessao || sessao.id !== sessaoIdNorm || sessao.status !== ESTADOS_SESSAO.ATIVA
        || Number(sessao.expiraEmMs) <= agoraMs()) {
      return { ok: false, codigo: 'TEF28_SESSAO_INATIVA' };
    }

    const slot = sessao.slots && sessao.slots[slotIdNorm];
    const fasePermit = slot && obterFasePermit(slot, FASES.PAGAMENTO);
    if (!slot || !fasePermit
        || slot.estado !== ESTADOS_SLOT.PAGAMENTO_EM_CURSO
        || fasePermit.status !== ESTADOS_PERMIT.CONSUMED
        || fasePermit.resultado != null
        || fasePermit.permitId !== permitIdNorm
        || fasePermit.consumidoEm !== consumidoEmNorm) {
      return { ok: false, codigo: 'TEF28_PERMIT_REVOGADO_OU_INDISPONIVEL' };
    }
    if (slot.vendaId !== vendaIdNorm
        || Number(slot.valorCentavos) !== valorCentavosNorm
        || normalizarModalidade(slot.modalidade) !== modalidadeNorm
        || String(fasePermit.operacao || '').trim().toUpperCase() !== operacaoNorm) {
      return { ok: false, codigo: 'TEF28_PERMIT_VINCULO_DIVERGENTE' };
    }
    return { ok: true, codigo: null };
  });
}

/**
 * Resolve slot TEF-28 aguardando vínculo / pronto para a modalidade (sem consumir).
 * Uso: PDV e testes de liberação restrita.
 */
function resolverSlotPagamentoTef28PorModalidade(modalidade) {
  const mod = normalizarModalidade(modalidade);
  const snap = inspecionarSessaoTef28();
  if (!snap.sessao || snap.sessao.ativa !== true) {
    return { ok: false, codigo: 'TEF28_SESSAO_INATIVA', slot: null, sessao: snap.sessao };
  }
  const slots = snap.sessao.slots || {};
  const lista = Object.values(slots).filter((s) => s && s.modalidade === mod);
  if (!lista.length) {
    return { ok: false, codigo: 'TEF28_SLOT_MODALIDADE_AUSENTE', slot: null, sessao: snap.sessao };
  }
  const aguardando = lista.find((s) => s.estado === ESTADOS_SLOT.AGUARDANDO_VINCULO);
  const pronto = lista.find((s) => s.estado === ESTADOS_SLOT.PRONTO_PAGAMENTO
    && s.fases
    && s.fases[FASES.PAGAMENTO]
    && s.fases[FASES.PAGAMENTO].status === ESTADOS_PERMIT.ISSUED);
  const slot = aguardando || pronto || lista[0];
  const fasePag = slot.fases && slot.fases[FASES.PAGAMENTO] ? slot.fases[FASES.PAGAMENTO] : null;
  return {
    ok: Boolean(aguardando || pronto),
    codigo: (aguardando || pronto) ? null : 'TEF28_SLOT_NAO_PRONTO_PAGAMENTO',
    slot: {
      slotId: slot.slotId,
      modalidade: slot.modalidade,
      estado: slot.estado,
      vendaId: slot.vendaId,
      valorCentavos: slot.valorCentavos,
      operacao: fasePag ? fasePag.operacao : null,
      permitStatus: fasePag ? fasePag.status : null
    },
    sessao: snap.sessao,
    gates: snap.gates
  };
}

function assertGatesGlobaisOff() {
  const gate = inspecionarGateFinanceiro();
  // Homologação TEF-28 exige apenas gates de contrato OFF.
  // A flag operacional de produção (estorno_tef_operacional) NÃO entra neste assert —
  // estorno diário e sessão TEF-28 coexistem sem misturar GO/permits no fluxo comercial.
  return {
    destaxaRealTransactionEnabled: gate.habilitado === true,
    destaxaRealRaw: gate.raw,
    estornoComercialHabilitadoNoCds: CONTRATO_CANCELAMENTO_DESTAXA.estornoComercialHabilitadoNoCds === true,
    tef28NaoLigaGateGlobal: true,
    tef28IndependenteDeEstornoOperacional: true,
    envKey: REAL_TRANSACTION_ENV,
    confirmadoGatesGlobaisOff:
      gate.habilitado !== true
      && CONTRATO_CANCELAMENTO_DESTAXA.estornoComercialHabilitadoNoCds === false
  };
}

function sessaoTef28Ativa() {
  const info = inspecionarSessaoTef28();
  return info.sessao && info.sessao.ativa === true;
}

/**
 * TEF-30 — após CRT real já confirmado (ex.: venda 87 / TEF 15), sincroniza o slot
 * para PRONTO_REVERSAO sem nova cobrança. Exige sessão ativa e confirmação manual.
 * Não consome permit EST; não chama DLL.
 */
function sincronizarCrtConfirmadoNoSlotTef28({
  slot_id,
  venda_id,
  tef_transacao_id,
  confirmacao_manual_operador,
  modalidade = null,
  valor_centavos = null,
  ...resto
} = {}) {
  if (detectarContornoCliente({
    confirmacao_manual_operador, slot_id, venda_id, tef_transacao_id, ...resto
  })) {
    return { ok: false, codigo: 'TEF28_CONTORNO_CLIENTE_RECUSADO', mensagem: 'Contorno recusado.' };
  }
  if (confirmacao_manual_operador !== true) {
    return {
      ok: false,
      codigo: 'TEF28_CONFIRMACAO_MANUAL_OBRIGATORIA',
      mensagem: 'Confirmação manual obrigatória para sincronizar CRT confirmado.'
    };
  }

  const slotId = String(slot_id || '').trim().toUpperCase();
  const vendaId = Number(venda_id);
  const tefId = Number(tef_transacao_id);
  if (!slotId || (slotId !== 'TEF27-DEBITO' && slotId !== 'TEF27-CREDITO')) {
    return { ok: false, codigo: 'TEF28_SLOT_INVALIDO', mensagem: 'Slot deve ser DEBITO ou CREDITO.' };
  }
  if (!Number.isSafeInteger(vendaId) || vendaId <= 0 || ehVendaProibida(vendaId)) {
    return { ok: false, codigo: 'TEF28_VENDA_PROIBIDA', mensagem: 'venda_id inválida ou proibida.' };
  }
  if (!Number.isSafeInteger(tefId) || tefId <= 0 || ehTefProibida(tefId, typeof vendaId !== "undefined" ? vendaId : null)) {
    return { ok: false, codigo: 'TEF28_TEF_PROIBIDA', mensagem: 'tef_transacao_id inválido ou proibido.' };
  }
  if (valor_centavos != null && !ehValorHomologacaoCentavosValido(Number(valor_centavos))) {
    return {
      ok: false,
      codigo: 'TEF28_VALOR_FORA_DO_ESCOPO',
      mensagem: mensagemValorHomologacaoInvalido(Number(valor_centavos))
    };
  }

  return comLockLedger((ledger, ledgerPath) => {
    marcarExpiracaoSeNecessario(ledger);
    const sessao = ledger.sessao;
    if (!sessao || sessao.status !== ESTADOS_SESSAO.ATIVA) {
      return {
        ok: false,
        codigo: 'TEF28_SESSAO_INATIVA',
        mensagem: 'Ative a sessão TEF-28 antes de sincronizar o CRT confirmado para EST.'
      };
    }
    const slot = sessao.slots[slotId];
    if (!slot || slot.proibeChamarEstDestaxa) {
      return { ok: false, codigo: 'TEF28_SLOT_INVALIDO', mensagem: 'Slot inválido para EST.' };
    }
    if (modalidade) {
      const mod = normalizarModalidade(modalidade);
      if (mod && mod !== slot.modalidade) {
        return {
          ok: false,
          codigo: 'TEF28_MODALIDADE_DIVERGENTE',
          mensagem: `Modalidade diverge do slot ${slotId}.`
        };
      }
    }

    if (slot.vendaId != null && Number(slot.vendaId) !== vendaId) {
      return {
        ok: false,
        codigo: 'TEF28_VENDA_DIVERGENTE',
        mensagem: `Slot já vinculado à venda ${slot.vendaId}.`
      };
    }
    for (const outro of Object.values(sessao.slots)) {
      if (outro.slotId !== slotId && Number(outro.vendaId) === vendaId) {
        return {
          ok: false,
          codigo: 'TEF28_VENDA_JA_VINCULADA',
          mensagem: `Venda ${vendaId} já está no slot ${outro.slotId}.`
        };
      }
      if (outro.slotId !== slotId && Number(outro.tefTransacaoId) === tefId) {
        return {
          ok: false,
          codigo: 'TEF28_TEF_JA_VINCULADA',
          mensagem: `TEF ${tefId} já vinculada a ${outro.slotId}.`
        };
      }
    }

    if (slot.estado === ESTADOS_SLOT.PRONTO_REVERSAO
      && Number(slot.vendaId) === vendaId
      && Number(slot.tefTransacaoId) === tefId) {
      const faseEst = obterFasePermit(slot, FASES.EST);
      return {
        ok: true,
        jaSincronizado: true,
        mensagem: 'Slot já pronto para EST (CRT sincronizado).',
        slot,
        estPermitIssuido: faseEst && faseEst.status === ESTADOS_PERMIT.ISSUED,
        dll_chamada: false,
        sefaz_acionada: false
      };
    }

    const estadosAceitos = new Set([
      ESTADOS_SLOT.AGUARDANDO_VINCULO,
      ESTADOS_SLOT.PRONTO_PAGAMENTO,
      ESTADOS_SLOT.PAGAMENTO_EM_CURSO,
      ESTADOS_SLOT.AGUARDANDO_CONFIRMACAO_PAGAMENTO
    ]);
    if (!estadosAceitos.has(slot.estado) && slot.estado !== ESTADOS_SLOT.PRONTO_REVERSAO) {
      return {
        ok: false,
        codigo: 'TEF28_SLOT_ESTADO_INVALIDO',
        mensagem: `Estado ${slot.estado} não permite sincronizar CRT confirmado.`
      };
    }

    const fasePag = obterFasePermit(slot, FASES.PAGAMENTO);
    const faseEst = obterFasePermit(slot, FASES.EST);
    if (!fasePag || !faseEst) {
      return { ok: false, codigo: 'TEF28_FASE_INVALIDA', mensagem: 'Fases do slot incompletas.' };
    }
    if (faseEst.status !== ESTADOS_PERMIT.ISSUED) {
      return {
        ok: false,
        codigo: 'TEF28_PERMIT_INDISPONIVEL',
        mensagem: 'Permit EST indisponível — não sincronizar.'
      };
    }

    // Marca pagamento como já realizado (CRT real prévio) — sem nova cobrança.
    slot.vendaId = vendaId;
    slot.tefTransacaoId = tefId;
    if (fasePag.status === ESTADOS_PERMIT.ISSUED) {
      fasePag.status = ESTADOS_PERMIT.CONSUMED;
      fasePag.consumidoEm = new Date().toISOString();
    }
    fasePag.resultado = 'CONFIRMADO';
    fasePag.resultadoEm = new Date().toISOString();
    fasePag.resultadoMensagem = 'CRT confirmado sincronizado (TEF-30) — sem nova cobrança';
    slot.estado = ESTADOS_SLOT.PRONTO_REVERSAO;

    auditar(ledger, 'slot.crt_sincronizado_pos_confirmacao', {
      slotId,
      vendaId,
      tefTransacaoId: tefId,
      semNovaCobranca: true
    });
    gravarLedgerUnlocked(ledgerPath, ledger);
    return {
      ok: true,
      jaSincronizado: false,
      mensagem: `CRT confirmado sincronizado em ${slotId} (venda ${vendaId} / TEF ${tefId}). EST permit ISSUED.`,
      slot,
      estPermitIssuido: true,
      dll_chamada: false,
      sefaz_acionada: false,
      crt_chamada: false
    };
  });
}

/**
 * Sincroniza PIX já confirmado (venda/TEF do banco) no slot TEF27-PIX.
 * Não cria CRT/PIX, não executa DEVOLUCAO_PIX, não liga gates.
 */
function sincronizarPixConfirmadoNoSlotTef28({
  slot_id = 'TEF27-PIX',
  venda_id,
  tef_transacao_id,
  confirmacao_manual_operador,
  modalidade = null,
  valor_centavos = null,
  ...resto
} = {}) {
  if (detectarContornoCliente({
    confirmacao_manual_operador, slot_id, venda_id, tef_transacao_id, ...resto
  })) {
    return { ok: false, codigo: 'TEF28_CONTORNO_CLIENTE_RECUSADO', mensagem: 'Contorno recusado.' };
  }
  if (confirmacao_manual_operador !== true) {
    return {
      ok: false,
      codigo: 'TEF28_CONFIRMACAO_MANUAL_OBRIGATORIA',
      mensagem: 'Confirmação manual obrigatória para sincronizar PIX confirmado.'
    };
  }

  const slotId = String(slot_id || 'TEF27-PIX').trim().toUpperCase();
  const vendaId = Number(venda_id);
  const tefId = Number(tef_transacao_id);
  if (slotId !== 'TEF27-PIX') {
    return { ok: false, codigo: 'TEF28_SLOT_INVALIDO', mensagem: 'Slot deve ser TEF27-PIX.' };
  }
  if (!Number.isSafeInteger(vendaId) || vendaId <= 0 || ehVendaProibida(vendaId)) {
    return { ok: false, codigo: 'TEF28_VENDA_PROIBIDA', mensagem: 'venda_id inválida ou proibida.' };
  }
  if (!Number.isSafeInteger(tefId) || tefId <= 0 || ehTefProibida(tefId, typeof vendaId !== "undefined" ? vendaId : null)) {
    return { ok: false, codigo: 'TEF28_TEF_PROIBIDA', mensagem: 'tef_transacao_id inválido ou proibido.' };
  }
  if (valor_centavos != null && !ehValorHomologacaoCentavosValido(Number(valor_centavos))) {
    return {
      ok: false,
      codigo: 'TEF28_VALOR_FORA_DO_ESCOPO',
      mensagem: mensagemValorHomologacaoInvalido(Number(valor_centavos))
    };
  }

  return comLockLedger((ledger, ledgerPath) => {
    marcarExpiracaoSeNecessario(ledger);
    const sessao = ledger.sessao;
    if (!sessao || sessao.status !== ESTADOS_SESSAO.ATIVA) {
      return {
        ok: false,
        codigo: 'TEF28_SESSAO_INATIVA',
        mensagem: 'Ative a sessão TEF-28 antes de sincronizar o PIX confirmado para devolução.'
      };
    }
    const slot = sessao.slots[slotId];
    if (!slot || normalizarModalidade(slot.modalidade) !== 'pix') {
      return { ok: false, codigo: 'TEF28_SLOT_INVALIDO', mensagem: 'Slot PIX inválido.' };
    }
    slot.proibeChamarEstDestaxa = true;
    if (modalidade) {
      const mod = normalizarModalidade(modalidade);
      if (mod && mod !== 'pix' && mod !== slot.modalidade) {
        return {
          ok: false,
          codigo: 'TEF28_MODALIDADE_DIVERGENTE',
          mensagem: `Modalidade diverge do slot ${slotId}.`
        };
      }
    }

    // Loop PIX pode deixar venda pendente (sem TEF) ocupando o slot — libera para sync do PIX confirmado.
    if (slot.vendaId != null && Number(slot.vendaId) !== vendaId) {
      const fasePagAtual = obterFasePermit(slot, FASES.PAGAMENTO);
      const pendenteSemTef = slot.tefTransacaoId == null
        && fasePagAtual
        && fasePagAtual.status === ESTADOS_PERMIT.ISSUED
        && (slot.estado === ESTADOS_SLOT.PRONTO_PAGAMENTO
          || slot.estado === ESTADOS_SLOT.AGUARDANDO_VINCULO);
      if (pendenteSemTef) {
        auditar(ledger, 'slot.pix_vinculo_pendente_liberado_para_sync', {
          slotId,
          vendaPendente: slot.vendaId,
          vendaSync: vendaId,
          tefTransacaoId: tefId
        });
        slot.vendaId = null;
      } else {
        return {
          ok: false,
          codigo: 'TEF28_VENDA_DIVERGENTE',
          mensagem: `Slot já vinculado à venda ${slot.vendaId}.`
        };
      }
    }
    for (const outro of Object.values(sessao.slots)) {
      if (outro.slotId !== slotId && Number(outro.vendaId) === vendaId) {
        return {
          ok: false,
          codigo: 'TEF28_VENDA_JA_VINCULADA',
          mensagem: `Venda ${vendaId} já está no slot ${outro.slotId}.`
        };
      }
      if (outro.slotId !== slotId && Number(outro.tefTransacaoId) === tefId) {
        return {
          ok: false,
          codigo: 'TEF28_TEF_JA_VINCULADA',
          mensagem: `TEF ${tefId} já vinculada a ${outro.slotId}.`
        };
      }
    }

    if (slot.estado === ESTADOS_SLOT.PRONTO_REVERSAO
      && Number(slot.vendaId) === vendaId
      && Number(slot.tefTransacaoId) === tefId) {
      const faseDev = obterFasePermit(slot, FASES.DEVOLUCAO_PIX);
      return {
        ok: true,
        jaSincronizado: true,
        mensagem: 'Slot PIX já pronto para devolução (PIX sincronizado).',
        slot,
        devolucaoPermitIssuido: faseDev && faseDev.status === ESTADOS_PERMIT.ISSUED,
        dll_chamada: false,
        sefaz_acionada: false
      };
    }

    const estadosAceitos = new Set([
      ESTADOS_SLOT.AGUARDANDO_VINCULO,
      ESTADOS_SLOT.PRONTO_PAGAMENTO,
      ESTADOS_SLOT.PAGAMENTO_EM_CURSO,
      ESTADOS_SLOT.AGUARDANDO_CONFIRMACAO_PAGAMENTO
    ]);
    if (!estadosAceitos.has(slot.estado) && slot.estado !== ESTADOS_SLOT.PRONTO_REVERSAO) {
      return {
        ok: false,
        codigo: 'TEF28_SLOT_ESTADO_INVALIDO',
        mensagem: `Estado ${slot.estado} não permite sincronizar PIX confirmado.`
      };
    }

    const fasePag = obterFasePermit(slot, FASES.PAGAMENTO);
    const faseDev = obterFasePermit(slot, FASES.DEVOLUCAO_PIX);
    if (!fasePag || !faseDev) {
      return { ok: false, codigo: 'TEF28_FASE_INVALIDA', mensagem: 'Fases do slot PIX incompletas.' };
    }
    if (faseDev.status !== ESTADOS_PERMIT.ISSUED) {
      return {
        ok: false,
        codigo: 'TEF28_PERMIT_INDISPONIVEL',
        mensagem: 'Permit DEVOLUCAO_PIX indisponível — não sincronizar.'
      };
    }

    slot.vendaId = vendaId;
    slot.tefTransacaoId = tefId;
    slot.proibeChamarEstDestaxa = true;
    if (fasePag.status === ESTADOS_PERMIT.ISSUED) {
      fasePag.status = ESTADOS_PERMIT.CONSUMED;
      fasePag.consumidoEm = new Date().toISOString();
    }
    fasePag.resultado = 'CONFIRMADO';
    fasePag.resultadoEm = new Date().toISOString();
    fasePag.resultadoMensagem = 'PIX confirmado sincronizado — sem nova cobrança';
    slot.estado = ESTADOS_SLOT.PRONTO_REVERSAO;

    auditar(ledger, 'slot.pix_sincronizado_pos_confirmacao', {
      slotId,
      vendaId,
      tefTransacaoId: tefId,
      semNovaCobranca: true
    });
    gravarLedgerUnlocked(ledgerPath, ledger);
    return {
      ok: true,
      jaSincronizado: false,
      mensagem: `PIX confirmado sincronizado em ${slotId} (venda ${vendaId} / TEF ${tefId}). DEVOLUCAO_PIX permit ISSUED.`,
      slot,
      devolucaoPermitIssuido: true,
      dll_chamada: false,
      sefaz_acionada: false,
      crt_chamada: false
    };
  });
}

function modalidadeEhPix(modalidade) {
  const mod = normalizarModalidade(modalidade);
  return mod === 'pix';
}

/**
 * Avalia rótulo/caminho do menu EST/devolução PIX no PDV (sem executar).
 */
function avaliarAcaoEstornoMenuTef28({
  venda_id = null,
  tef_transacao_id = null,
  modalidade = null,
  tipo_tef = null
} = {}) {
  const gates = assertGatesGlobaisOff();
  const snap = inspecionarSessaoTef28();
  const vendaId = venda_id != null ? Number(venda_id) : null;
  const tefId = tef_transacao_id != null ? Number(tef_transacao_id) : null;
  const ehPix = modalidadeEhPix(modalidade || tipo_tef);

  const baseMock = {
    caminho: 'mock_bloqueado',
    autorizadoTef28: false,
    rotuloMenu: ehPix
      ? 'Devolução PIX (indisponível)'
      : 'Estorno TEF (indisponível)',
    sessaoAtiva: Boolean(snap.sessao && snap.sessao.ativa),
    gates,
    dll_chamada: false,
    modalidade: ehPix ? 'pix' : null
  };

  if (!snap.sessao || !snap.sessao.ativa) {
    return {
      ...baseMock,
      codigo: 'TEF28_SESSAO_INATIVA',
      mensagem: 'Sessão TEF-28 inativa — estorno de homologação indisponível neste menu.'
    };
  }
  if (!gates.confirmadoGatesGlobaisOff) {
    return {
      ...baseMock,
      codigo: 'TEF28_GATE_GLOBAL_ON_RECUSADO',
      mensagem: 'Gate global ON — estorno de homologação TEF-28 indisponível.'
    };
  }
  if (vendaId != null && ehVendaProibida(vendaId)) {
    return { ...baseMock, codigo: 'TEF28_VENDA_PROIBIDA', mensagem: 'Venda proibida.' };
  }
  if (tefId != null && ehTefProibida(tefId, typeof vendaId !== "undefined" ? vendaId : null)) {
    return { ...baseMock, codigo: 'TEF28_TEF_PROIBIDA', mensagem: 'TEF proibida.' };
  }

  const slotPix = Object.values(snap.sessao.slots || {}).find((s) => {
    if (String(s.slotId || '').toUpperCase() !== 'TEF27-PIX') return false;
    if (normalizarModalidade(s.modalidade) !== 'pix') return false;
    if (vendaId != null && Number(s.vendaId) !== vendaId) return false;
    if (tefId != null && Number(s.tefTransacaoId) !== tefId) return false;
    if (vendaId == null && tefId == null) return false;
    return s.estado === ESTADOS_SLOT.PRONTO_REVERSAO
      && s.fases?.[FASES.DEVOLUCAO_PIX]?.status === ESTADOS_PERMIT.ISSUED;
  }) || null;

  if (slotPix) {
    return {
      caminho: 'tef28_devolucao_pix',
      autorizadoTef28: true,
      rotuloMenu: 'Devolução PIX',
      slotId: slotPix.slotId,
      vendaId: slotPix.vendaId,
      tefTransacaoId: slotPix.tefTransacaoId,
      sessaoAtiva: true,
      gates,
      codigo: null,
      mensagem: 'Caminho DEVOLUCAO_PIX TEF-28 autorizado no menu (execução sob confirmação manual + driver server-side).',
      dll_chamada: false,
      modalidade: 'pix'
    };
  }

  if (ehPix) {
    return {
      ...baseMock,
      caminho: 'tef28_devolucao_pix_bloqueada',
      codigo: 'TEF28_PIX_NAO_AUTORIZADO_MENU',
      mensagem: 'Venda/TEF PIX não sincronizada em TEF27-PIX pronto para devolução.',
      sessaoAtiva: true,
      slotId: 'TEF27-PIX'
    };
  }

  const slot = Object.values(snap.sessao.slots || {}).find((s) => {
    if (s.proibeChamarEstDestaxa) return false;
    if (vendaId != null && Number(s.vendaId) !== vendaId) return false;
    if (tefId != null && Number(s.tefTransacaoId) !== tefId) return false;
    if (vendaId == null && tefId == null) return false;
    return s.estado === ESTADOS_SLOT.PRONTO_REVERSAO
      && s.fases?.EST?.status === ESTADOS_PERMIT.ISSUED;
  }) || null;

  if (!slot) {
    return {
      ...baseMock,
      codigo: 'TEF28_EST_NAO_AUTORIZADO_MENU',
      mensagem: 'Venda/TEF não sincronizada em slot TEF-28 pronto para EST.',
      sessaoAtiva: true
    };
  }

  return {
    caminho: 'tef28_homologacao',
    autorizadoTef28: true,
    rotuloMenu: 'Estorno TEF (homologação)',
    slotId: slot.slotId,
    vendaId: slot.vendaId,
    tefTransacaoId: slot.tefTransacaoId,
    sessaoAtiva: true,
    gates,
    codigo: null,
    mensagem: 'Caminho EST TEF-28 autorizado no menu (execução sob confirmação manual + driver server-side).',
    dll_chamada: false
  };
}

/**
 * TEF-31 — diagnóstico operacional do EST/devolução PIX (sem executar).
 * Lista passos pendentes concretos: gate, sessão, sync CRT/PIX→slot.
 */
function diagnosticarProntidaoEstTef28({
  venda_id = null,
  tef_transacao_id = null,
  slot_id = null,
  modalidade = null,
  tipo_tef = null
} = {}) {
  const gates = assertGatesGlobaisOff();
  const snap = inspecionarSessaoTef28();
  const vendaId = venda_id != null ? Number(venda_id) : null;
  const tefId = tef_transacao_id != null ? Number(tef_transacao_id) : null;
  const ehPix = modalidadeEhPix(modalidade || tipo_tef);
  const menu = avaliarAcaoEstornoMenuTef28({
    venda_id,
    tef_transacao_id,
    modalidade: modalidade || tipo_tef
  });
  const slots = snap.sessao && snap.sessao.slots ? snap.sessao.slots : {};
  const slotIdInformado = String(slot_id || '').trim().toUpperCase();
  const slotsVinculados = Object.values(slots).filter((slot) => (
    (vendaId != null && Number(slot.vendaId) === vendaId)
    || (tefId != null && Number(slot.tefTransacaoId) === tefId)
  ));
  const slotAmbiguo = !slotIdInformado && slotsVinculados.length > 1;
  const slotDefault = ehPix || menu.caminho === 'tef28_devolucao_pix'
    || menu.caminho === 'tef28_devolucao_pix_bloqueada'
    ? 'TEF27-PIX'
    : 'TEF27-DEBITO';
  const slotId = slotIdInformado
    || (slotsVinculados.length === 1
      ? slotsVinculados[0].slotId
      : (slotAmbiguo ? null : slotDefault));
  const slot = slotId ? slots[slotId] || null : null;
  const ehSlotPix = String(slotId || '').toUpperCase() === 'TEF27-PIX';
  const resumirSlot = (item) => item
    ? {
      slotId: item.slotId,
      modalidade: item.modalidade || null,
      estado: item.estado,
      vendaId: item.vendaId,
      tefTransacaoId: item.tefTransacaoId,
      estPermit: item.fases && item.fases.EST ? item.fases.EST.status : null,
      devolucaoPixPermit: item.fases && item.fases[FASES.DEVOLUCAO_PIX]
        ? item.fases[FASES.DEVOLUCAO_PIX].status
        : null,
      pagamentoPermit: item.fases && item.fases.PAGAMENTO ? item.fases.PAGAMENTO.status : null,
      estResultado: item.fases && item.fases.EST ? item.fases.EST.resultado : null,
      estResultadoMensagem: item.fases && item.fases.EST
        ? item.fases.EST.resultadoMensagem || null
        : null,
      devolucaoPixResultado: item.fases && item.fases[FASES.DEVOLUCAO_PIX]
        ? item.fases[FASES.DEVOLUCAO_PIX].resultado
        : null,
      devolucaoPixResultadoMensagem: item.fases && item.fases[FASES.DEVOLUCAO_PIX]
        ? item.fases[FASES.DEVOLUCAO_PIX].resultadoMensagem || null
        : null
    }
    : null;

  const passos = [];
  if (slotAmbiguo) {
    passos.push({
      codigo: 'TEF28_SLOT_AMBIGUO',
      passo: 'Venda/TEF aparece vinculada a mais de um slot TEF-28. Não sincronize; corrija a divergência do ledger.',
      acao: 'analisar_ledger'
    });
  }
  if (!gates.confirmadoGatesGlobaisOff) {
    passos.push({
      codigo: 'TEF28_GATE_GLOBAL_ON_RECUSADO',
      passo: `Desligar ${REAL_TRANSACTION_ENV} (≠1) e reiniciar o PDV — TEF-28 exige gate global OFF.`
    });
  }
  if (!snap.sessao || !snap.sessao.ativa) {
    passos.push({
      codigo: 'TEF28_SESSAO_INATIVA',
      passo: 'Ativar sessão TEF-28 (POST /api/tef/homologacao-tef28/ativar) com a frase de confirmação.'
    });
  }

  const estadoUnico = projetarEstadoUnicoEstHomologacao({
    venda_id: vendaId != null ? vendaId : (ehSlotPix ? vendaId : 87),
    tef_transacao_id: tefId != null ? tefId : (ehSlotPix ? tefId : 15),
    slot_id: slotId || slotDefault
  });

  const syncOk = ehSlotPix
    ? Boolean(
      slot
      && slot.estado === ESTADOS_SLOT.PRONTO_REVERSAO
      && slot.fases?.[FASES.DEVOLUCAO_PIX]?.status === ESTADOS_PERMIT.ISSUED
      && (vendaId == null || Number(slot.vendaId) === vendaId)
      && (tefId == null || Number(slot.tefTransacaoId) === tefId)
    )
    : estadoUnico.prontoParaEst === true;
  const faseEstMsg = slot && slot.fases && slot.fases.EST
    ? slot.fases.EST.resultadoMensagem
    : null;
  const estConsumidoRecusado = Boolean(
    !ehSlotPix
    && slot
    && slot.estado === ESTADOS_SLOT.RECUSADO
    && slot.fases
    && slot.fases.EST
    && slot.fases.EST.status === ESTADOS_PERMIT.CONSUMED
    && String(slot.fases.EST.resultado || '').toUpperCase() === 'RECUSADO'
  );

  if (estConsumidoRecusado) {
    const evidTx = evidenciaPersistidaTxFinanceiraEst(slotId);
    // Classificação por mensagem/causa conhecida de pré-TX; evidência de TX no ledger só bloqueia.
    const preTxPorMensagem = mensagemIndicaBloqueioPreDll(faseEstMsg) || estadoUnico.recusadoPreTx;
    const preTx = preTxPorMensagem === true && evidTx.temEvidenciaTx !== true;
    passos.push({
      codigo: preTx ? 'TEF28_EST_RECUSADO_PRE_TX' : 'TEF28_EST_RECUSADO_IRREVERSIVEL',
      passo: preTx
        ? 'Permit EST foi marcado CONSUMED/RECUSADO sem evidência persistida de TX financeira/DLL. NÃO sincronize CRT e NÃO inicie EST. Ação: reconciliação administrativa TEF-34 (POST /api/tef/homologacao-tef28/reconciliar-est-sem-tx).'
        : (evidTx.temEvidenciaTx
          ? 'EST RECUSADO com evidência persistida de TX — reconciliação automática bloqueada; analisar ledger/eventos.'
          : 'EST RECUSADO sem causa pré-TX reconhecida — reconciliação automática bloqueada; analisar ledger/eventos.'),
      acao: preTx ? 'reconciliar_est_sem_tx' : 'analisar_ledger',
      frase: preTx ? FRASE_RECONCILIACAO_EST_SEM_TX : null,
      causa_real: faseEstMsg || menu.codigo || 'EST_RECUSADO',
      goEstado: estadoUnico.goEstado,
      evidencia_tx: evidTx,
      sync_crt_aplicavel: false
    });
  } else if (!syncOk) {
    const vinculoOk = Boolean(
      slot
      && (vendaId == null || Number(slot.vendaId) === vendaId)
      && (tefId == null || Number(slot.tefTransacaoId) === tefId)
    );
    const vinculoDivergente = Boolean(
      slot
      && ((vendaId != null && slot.vendaId != null && Number(slot.vendaId) !== vendaId)
        || (tefId != null && slot.tefTransacaoId != null && Number(slot.tefTransacaoId) !== tefId))
    );
    if (vinculoDivergente) {
      passos.push({
        codigo: 'TEF28_SLOT_VINCULO_DIVERGENTE',
        passo: `O slot ${slotId || '—'} possui vínculo diferente da venda/TEF informada. Sincronização bloqueada.`,
        acao: 'analisar_ledger'
      });
    } else if (!slotAmbiguo && (!vinculoOk || !slot || slot.estado === ESTADOS_SLOT.AGUARDANDO_VINCULO)) {
      if (ehSlotPix) {
        passos.push({
          codigo: 'TEF28_SYNC_PIX_PENDENTE',
          passo: `Sincronizar PIX confirmado (venda ${vendaId != null ? vendaId : '?'} / TEF ${tefId != null ? tefId : '?'}) no slot TEF27-PIX — sem nova cobrança.`,
          slotId: 'TEF27-PIX',
          acao: 'sincronizar_pix'
        });
      } else {
        passos.push({
          codigo: 'TEF28_SYNC_CRT_PENDENTE',
          passo: `Sincronizar CRT confirmado (venda ${vendaId != null ? vendaId : '?'} / TEF ${tefId != null ? tefId : '?'}) no slot ${slotId || '—'} — sem nova cobrança.`,
          slotId,
          acao: 'sincronizar_crt'
        });
      }
    } else {
      const faseRev = ehSlotPix
        ? (slot.fases?.[FASES.DEVOLUCAO_PIX]?.status || '—')
        : (slot.fases?.EST?.status || '—');
      passos.push({
        codigo: ehSlotPix ? 'TEF28_PIX_ESTADO_INCOMPATIVEL' : 'TEF28_EST_ESTADO_INCOMPATIVEL',
        passo: ehSlotPix
          ? `Slot ${slot.estado} / DEVOLUCAO_PIX=${faseRev} — não peça sync PIX; corrija o estado do permit/slot.`
          : `Slot ${slot.estado} / EST=${faseRev} — não peça sync CRT; corrija o estado do permit/slot.`,
        acao: 'corrigir_estado_ledger',
        causa_real: `slot=${slot.estado};faseRev=${faseRev}`
      });
    }
  }

  const codigoDiag = menu.autorizadoTef28
    ? null
    : ((passos[0] && passos[0].codigo) || menu.codigo || null);

  return {
    autorizadoTef28: menu.autorizadoTef28 === true,
    codigo: codigoDiag,
    mensagem: menu.autorizadoTef28
      ? menu.mensagem
      : (passos[0] && passos[0].passo) || menu.mensagem,
    rotuloMenu: menu.rotuloMenu,
    sessaoAtiva: Boolean(snap.sessao && snap.sessao.ativa),
    syncCrtConfirmado: !ehSlotPix && syncOk,
    syncPixConfirmado: ehSlotPix && syncOk,
    caminho: menu.caminho || null,
    modalidade: ehSlotPix || ehPix ? 'pix' : null,
    gates,
    estado_unico: estadoUnico,
    slotId,
    slot_tef27: resumirSlot(slot),
    slot_tef27_debito: resumirSlot(slots['TEF27-DEBITO']),
    slot_tef27_credito: resumirSlot(slots['TEF27-CREDITO']),
    slot_tef27_pix: resumirSlot(slots['TEF27-PIX']),
    passos_pendentes: menu.autorizadoTef28 ? [] : passos,
    menu,
    dll_chamada: false,
    est_executado: false,
    crt_chamada: false
  };
}

/**
 * Avalia se EST Destaxa pode seguir via TEF-28 (sem flag comercial global).
 * Autorização financeira NÃO vem do payload (executarCicloReal/modo/forcar_real).
 */
function avaliarCaminhoEstTef28(pedido = {}) {
  if (detectarContornoCliente(pedido)) {
    return {
      aplicavel: false,
      codigo: 'TEF28_CONTORNO_CLIENTE_RECUSADO',
      mensagem: 'Contorno recusado.'
    };
  }
  if (pedido.confirmacao_manual_operador !== true) {
    return {
      aplicavel: false,
      codigo: 'TEF28_CONFIRMACAO_MANUAL_OBRIGATORIA',
      mensagem: 'Confirmação manual obrigatória.'
    };
  }

  const gates = assertGatesGlobaisOff();
  if (!gates.confirmadoGatesGlobaisOff) {
    return {
      aplicavel: false,
      codigo: 'TEF28_GATE_GLOBAL_ON_RECUSADO',
      mensagem: 'EST TEF-28 exige gates globais OFF.',
      gates
    };
  }

  const slotId = String(pedido.slot_id || '').trim().toUpperCase();
  if (!slotId || slotId === 'TEF27-PIX') {
    return {
      aplicavel: false,
      codigo: 'TEF28_PIX_SEM_EST_CARTAO',
      mensagem: 'EST Destaxa não se aplica ao slot PIX.'
    };
  }
  if (slotId !== 'TEF27-DEBITO' && slotId !== 'TEF27-CREDITO') {
    return {
      aplicavel: false,
      codigo: 'TEF28_SLOT_INVALIDO',
      mensagem: 'EST Destaxa somente nos slots TEF27-DEBITO ou TEF27-CREDITO.'
    };
  }
  const snap = inspecionarSessaoTef28();
  if (!snap.sessao || !snap.sessao.ativa) {
    return { aplicavel: false, codigo: 'TEF28_SESSAO_INATIVA', mensagem: 'Sessão inativa.' };
  }
  const slot = snap.sessao.slots[slotId];
  if (!slot || slot.proibeChamarEstDestaxa) {
    return { aplicavel: false, codigo: 'TEF28_SLOT_INVALIDO', mensagem: 'Slot EST inválido.' };
  }
  if (slot.estado !== ESTADOS_SLOT.PRONTO_REVERSAO) {
    return {
      aplicavel: false,
      codigo: 'TEF28_REVERSAO_NAO_LIBERADA',
      mensagem: 'Pagamento ainda não confirmado para EST.'
    };
  }
  const faseEst = slot.fases && slot.fases[FASES.EST];
  if (!faseEst || faseEst.status !== ESTADOS_PERMIT.ISSUED) {
    return {
      aplicavel: false,
      codigo: faseEst && faseEst.status === ESTADOS_PERMIT.CONSUMED
        ? 'TEF28_PERMIT_JA_CONSUMIDO'
        : 'TEF28_PERMIT_INDISPONIVEL',
      mensagem: 'Permit EST indisponível ou já consumido.'
    };
  }
  if (slot.vendaId == null || slot.tefTransacaoId == null) {
    return {
      aplicavel: false,
      codigo: 'TEF28_VINCULO_INCOMPLETO',
      mensagem: 'Slot sem venda/TEF vinculada.'
    };
  }
  return {
    aplicavel: true,
    slotId,
    modalidade: slot.modalidade,
    vendaId: slot.vendaId,
    tefTransacaoId: slot.tefTransacaoId,
    valorCentavos: slot.valorCentavos,
    gates,
    mensagem: 'Caminho EST TEF-28 elegível (sessão+permit server-side).'
  };
}

/**
 * Avalia se DEVOLUCAO_PIX pode seguir via TEF-28 (sem flag comercial global).
 * Autorização financeira NÃO vem do payload.
 */
function avaliarCaminhoDevolucaoPixTef28(pedido = {}) {
  if (detectarContornoCliente(pedido)) {
    return {
      aplicavel: false,
      codigo: 'TEF28_CONTORNO_CLIENTE_RECUSADO',
      mensagem: 'Contorno recusado.'
    };
  }
  if (pedido.confirmacao_manual_operador !== true) {
    return {
      aplicavel: false,
      codigo: 'TEF28_CONFIRMACAO_MANUAL_OBRIGATORIA',
      mensagem: 'Confirmação manual obrigatória.'
    };
  }

  const gates = assertGatesGlobaisOff();
  if (!gates.confirmadoGatesGlobaisOff) {
    return {
      aplicavel: false,
      codigo: 'TEF28_GATE_GLOBAL_ON_RECUSADO',
      mensagem: 'Devolução PIX TEF-28 exige gates globais OFF.',
      gates
    };
  }

  const slotId = String(pedido.slot_id || 'TEF27-PIX').trim().toUpperCase();
  if (slotId !== 'TEF27-PIX') {
    return {
      aplicavel: false,
      codigo: 'TEF28_SLOT_INVALIDO',
      mensagem: 'Devolução PIX somente no slot TEF27-PIX.'
    };
  }
  const snap = inspecionarSessaoTef28();
  if (!snap.sessao || !snap.sessao.ativa) {
    return { aplicavel: false, codigo: 'TEF28_SESSAO_INATIVA', mensagem: 'Sessão inativa.' };
  }
  const slot = snap.sessao.slots[slotId];
  if (!slot || normalizarModalidade(slot.modalidade) !== 'pix') {
    return { aplicavel: false, codigo: 'TEF28_SLOT_INVALIDO', mensagem: 'Slot PIX inválido.' };
  }
  slot.proibeChamarEstDestaxa = true;
  if (slot.estado !== ESTADOS_SLOT.PRONTO_REVERSAO) {
    return {
      aplicavel: false,
      codigo: 'TEF28_REVERSAO_NAO_LIBERADA',
      mensagem: 'Pagamento ainda não confirmado para devolução PIX.'
    };
  }
  const faseDev = slot.fases && slot.fases[FASES.DEVOLUCAO_PIX];
  if (!faseDev || faseDev.status !== ESTADOS_PERMIT.ISSUED) {
    return {
      aplicavel: false,
      codigo: faseDev && faseDev.status === ESTADOS_PERMIT.CONSUMED
        ? 'TEF28_PERMIT_JA_CONSUMIDO'
        : 'TEF28_PERMIT_INDISPONIVEL',
      mensagem: 'Permit DEVOLUCAO_PIX indisponível ou já consumido.'
    };
  }
  if (slot.vendaId == null || slot.tefTransacaoId == null) {
    return {
      aplicavel: false,
      codigo: 'TEF28_VINCULO_INCOMPLETO',
      mensagem: 'Slot PIX sem venda/TEF vinculada.'
    };
  }
  return {
    aplicavel: true,
    slotId,
    modalidade: 'pix',
    vendaId: slot.vendaId,
    tefTransacaoId: slot.tefTransacaoId,
    valorCentavos: slot.valorCentavos,
    gates,
    mensagem: 'Caminho DEVOLUCAO_PIX TEF-28 elegível (sessão+permit server-side).'
  };
}

const FRASE_RECONCILIACAO_EST_SEM_TX =
  'CONFIRMO RECONCILIACAO TEF34 EST SEM TX FINANCEIRA';

const CODIGOS_RECUSA_PRE_DLL = Object.freeze([
  'HOST_SECURITY_OPERATION_BLOCKED',
  'HOST_SECURITY_BOOTSTRAP_REQUIRED',
  'TEF28_EST_AMBIENTE_SEM_DRIVER',
  'TEF28_EST_SEGURANCA_BLOQUEADA',
  'TEF37_GO_INDISPONIVEL',
  'TEF37_GO_CONSUMO_FALHOU',
  'TEF37_ENABLE_REAL_AUSENTE',
  'TEF37_ENABLE_REAL_RECUSADO',
  'GO ausente no ledger',
  'GO não está ISSUED',
  'GO nao esta ISSUED',
  'não está ISSUED',
  'nao esta ISSUED',
  'ENABLE_REAL',
  'sem TX financeira',
  'EST não iniciado',
  'falha_pre_tx'
]);

function mensagemIndicaBloqueioPreDll(mensagem) {
  const texto = String(mensagem || '');
  if (!texto) return false;
  if (CODIGOS_RECUSA_PRE_DLL.some((codigo) => texto.includes(codigo))) return true;
  // Mensagem legada do consumo GO (pré-melhoria de motivo específico).
  if (/GO\b/i.test(texto) && /ISSUED|ausente|indispon/i.test(texto)) return true;
  return false;
}

/**
 * Evidência persistida: após o último consumo EST do slot, há flag/evento de TX financeira?
 * Só leitura — não altera ledger.
 */
function evidenciaPersistidaTxFinanceiraEst(slotId = 'TEF27-DEBITO') {
  try {
    const ledger = lerLedgerUnlocked(obterCaminhoLedger());
    const eventos = Array.isArray(ledger.eventos) ? ledger.eventos : [];
    const sid = String(slotId || 'TEF27-DEBITO').toUpperCase();
    let desde = 0;
    for (let i = eventos.length - 1; i >= 0; i -= 1) {
      const e = eventos[i];
      if (e && e.tipo === 'permit.consumido' && String(e.fase || '').toUpperCase() === 'EST'
        && String(e.slotId || '').toUpperCase() === sid) {
        desde = i;
        break;
      }
    }
    const fatia = eventos.slice(desde);
    const achado = fatia.find((e) => e && (
      e.dll_chamada_financeira === true
      || e.est_executado === true
      || e.crt_chamada === true
      || /tx_start|execucao_financeira|ciclo\.est|dll.*est/i.test(String(e.tipo || ''))
    ));
    return {
      temEvidenciaTx: Boolean(achado),
      evento: achado || null,
      goEstRealPresente: Boolean(ledger.goEstReal),
      goEstRealStatus: ledger.goEstReal && ledger.goEstReal.status
        ? ledger.goEstReal.status
        : null
    };
  } catch (_) {
    return { temEvidenciaTx: false, evento: null, goEstRealPresente: false, goEstRealStatus: null };
  }
}

/**
 * Restaura permit PAGAMENTO consumido antes de TX financeira (ex.: ciclo CRT
 * recusou PIX por validação — sem TX_START). Devolve ISSUED + PRONTO_PAGAMENTO.
 * Exige CONSUMED sem resultado e sem tefTransacaoId (sem evidência financeira).
 */
function restaurarPermitPagamentoPreTxAtomico({
  slot_id = 'TEF27-PIX',
  motivo = 'falha_pre_tx_pagamento',
  ...resto
} = {}) {
  if (detectarContornoCliente({ slot_id, motivo, ...resto })) {
    return { ok: false, codigo: 'TEF28_CONTORNO_CLIENTE_RECUSADO', mensagem: 'Contorno recusado.' };
  }
  const slotId = String(slot_id || '').trim().toUpperCase();
  return comLockLedger((ledger, ledgerPath) => {
    const sessao = ledger.sessao;
    if (!sessao || sessao.status !== ESTADOS_SESSAO.ATIVA) {
      return { ok: false, codigo: 'TEF28_SESSAO_INATIVA', mensagem: 'Sessão TEF-28 inativa.' };
    }
    const slot = sessao.slots[slotId];
    if (!slot) {
      return { ok: false, codigo: 'TEF28_SLOT_INVALIDO', mensagem: 'Slot inválido.' };
    }
    const fasePermit = obterFasePermit(slot, FASES.PAGAMENTO);
    if (!fasePermit || fasePermit.status !== ESTADOS_PERMIT.CONSUMED) {
      return {
        ok: false,
        codigo: 'TEF28_PERMIT_PAGAMENTO_NAO_CONSUMIDO',
        mensagem: 'Permit PAGAMENTO não está CONSUMED — nada a restaurar pré-TX.'
      };
    }
    if (fasePermit.resultado != null) {
      return {
        ok: false,
        codigo: 'TEF28_RESULTADO_JA_REGISTRADO',
        mensagem: `PAGAMENTO já tem resultado=${fasePermit.resultado} — sem rollback pré-TX.`,
        resultado: fasePermit.resultado
      };
    }
    if (slot.tefTransacaoId != null) {
      return {
        ok: false,
        codigo: 'TEF28_TEF_JA_VINCULADA',
        mensagem: 'Slot já tem tef_transacao_id — use reconciliação, não rollback pré-TX.'
      };
    }
    if (slot.estado !== ESTADOS_SLOT.PAGAMENTO_EM_CURSO) {
      return {
        ok: false,
        codigo: 'TEF28_ESTADO_NAO_PERMITE_ROLLBACK_PRE_TX',
        mensagem: `Estado do slot ${slot.estado} não permite rollback pré-TX de pagamento.`
      };
    }
    if (slot.vendaId == null) {
      return {
        ok: false,
        codigo: 'TEF28_VENDA_NAO_VINCULADA',
        mensagem: 'Slot sem venda vinculada — não restaura pagamento pré-TX.'
      };
    }

    fasePermit.status = ESTADOS_PERMIT.ISSUED;
    fasePermit.consumidoEm = null;
    fasePermit.resultado = null;
    fasePermit.resultadoEm = null;
    fasePermit.resultadoMensagem = null;
    slot.estado = ESTADOS_SLOT.PRONTO_PAGAMENTO;

    auditar(ledger, 'permit.pagamento.restaurado_pre_tx', {
      slotId,
      fase: FASES.PAGAMENTO,
      permitId: fasePermit.permitId,
      vendaId: slot.vendaId,
      motivo: String(motivo || '').slice(0, 240),
      dll_chamada_financeira: false,
      crt_chamada: false
    });
    gravarLedgerUnlocked(ledgerPath, ledger);
    return {
      ok: true,
      codigo: 'TEF28_PERMIT_PAGAMENTO_RESTAURADO_PRE_TX',
      slotId,
      fase: FASES.PAGAMENTO,
      permitId: fasePermit.permitId,
      estado: slot.estado,
      vendaId: slot.vendaId,
      dll_chamada: false,
      crt_chamada: false
    };
  });
}

/**
 * Restaura permit EST consumido antes de TX financeira (falha pré-TX_START).
 * Não marca RECUSADO — devolve ISSUED + PRONTO_REVERSAO no mesmo permitId.
 * Só aplica se ainda não houver resultado registrado e não houver evidência de TX.
 */
function restaurarPermitEstPreTxAtomico({
  slot_id = 'TEF27-DEBITO',
  motivo = 'falha_pre_tx_start',
  fase = null,
  ...resto
} = {}) {
  if (detectarContornoCliente({ slot_id, motivo, ...resto })) {
    return { ok: false, codigo: 'TEF28_CONTORNO_CLIENTE_RECUSADO', mensagem: 'Contorno recusado.' };
  }
  const slotId = String(slot_id || '').trim().toUpperCase();
  const faseAlvo = String(fase || (slotId === 'TEF27-PIX' ? FASES.DEVOLUCAO_PIX : FASES.EST))
    .trim()
    .toUpperCase();
  return comLockLedger((ledger, ledgerPath) => {
    const sessao = ledger.sessao;
    if (!sessao || sessao.status !== ESTADOS_SESSAO.ATIVA) {
      return { ok: false, codigo: 'TEF28_SESSAO_INATIVA', mensagem: 'Sessão TEF-28 inativa.' };
    }
    const slot = sessao.slots[slotId];
    if (!slot) {
      return { ok: false, codigo: 'TEF28_SLOT_INVALIDO', mensagem: 'Slot inválido.' };
    }
    const fasePermit = obterFasePermit(slot, faseAlvo);
    if (!fasePermit || fasePermit.status !== ESTADOS_PERMIT.CONSUMED) {
      return {
        ok: false,
        codigo: 'TEF28_PERMIT_EST_NAO_CONSUMIDO',
        mensagem: `Permit ${faseAlvo} não está CONSUMED — nada a restaurar pré-TX.`
      };
    }
    if (fasePermit.resultado != null) {
      return {
        ok: false,
        codigo: 'TEF28_RESULTADO_JA_REGISTRADO',
        mensagem: `${faseAlvo} já tem resultado=${fasePermit.resultado} — use reconciliação administrativa, não rollback pré-TX.`,
        resultado: fasePermit.resultado
      };
    }
    if (slot.estado !== ESTADOS_SLOT.REVERSAO_EM_CURSO
      && slot.estado !== ESTADOS_SLOT.PRONTO_REVERSAO) {
      return {
        ok: false,
        codigo: 'TEF28_ESTADO_NAO_PERMITE_ROLLBACK_PRE_TX',
        mensagem: `Estado do slot ${slot.estado} não permite rollback pré-TX.`
      };
    }

    fasePermit.status = ESTADOS_PERMIT.ISSUED;
    fasePermit.consumidoEm = null;
    fasePermit.resultado = null;
    fasePermit.resultadoEm = null;
    fasePermit.resultadoMensagem = null;
    slot.estado = ESTADOS_SLOT.PRONTO_REVERSAO;

    auditar(ledger, 'permit.reversao.restaurado_pre_tx', {
      slotId,
      fase: faseAlvo,
      permitId: fasePermit.permitId,
      vendaId: slot.vendaId,
      tefTransacaoId: slot.tefTransacaoId,
      motivo: String(motivo || '').slice(0, 240),
      dll_chamada_financeira: false,
      est_executado: false,
      crt_chamada: false
    });
    gravarLedgerUnlocked(ledgerPath, ledger);
    return {
      ok: true,
      codigo: 'TEF28_PERMIT_EST_RESTAURADO_PRE_TX',
      slotId,
      fase: faseAlvo,
      permitId: fasePermit.permitId,
      estado: slot.estado,
      estPermit: faseAlvo === FASES.EST ? fasePermit.status : null,
      devolucaoPixPermit: faseAlvo === FASES.DEVOLUCAO_PIX ? fasePermit.status : null,
      dll_chamada: false,
      est_executado: false,
      crt_chamada: false
    };
  });
}

/**
 * Fonte única de verdade (ledger) para GO + permit EST + slot + flags.
 * Não executa operação financeira.
 */
function projetarEstadoUnicoEstHomologacao({
  venda_id = 87,
  tef_transacao_id = 15,
  slot_id = 'TEF27-DEBITO'
} = {}) {
  const snap = inspecionarSessaoTef28();
  let go = null;
  try {
    const go37 = require('./destaxaHomologacaoTef37GoEst');
    go = go37.inspecionarGoEstRealTef37();
  } catch (_) {
    go = { estado: 'AUSENTE', go: null };
  }
  const slotId = String(slot_id || 'TEF27-DEBITO').toUpperCase();
  const slot = snap.sessao && snap.sessao.slots ? (snap.sessao.slots[slotId] || null) : null;
  const faseEst = slot && slot.fases ? slot.fases[FASES.EST] : null;
  const fasePag = slot && slot.fases ? slot.fases[FASES.PAGAMENTO] : null;
  const recusadoPreTx = Boolean(
    slot
    && slot.estado === ESTADOS_SLOT.RECUSADO
    && faseEst
    && faseEst.status === ESTADOS_PERMIT.CONSUMED
    && String(faseEst.resultado || '').toUpperCase() === 'RECUSADO'
    && mensagemIndicaBloqueioPreDll(faseEst.resultadoMensagem)
  );
  return {
    fonte: 'ledger_tef28',
    sessaoAtiva: Boolean(snap.sessao && snap.sessao.ativa),
    slotId,
    vendaId: slot ? slot.vendaId : null,
    tefTransacaoId: slot ? slot.tefTransacaoId : null,
    slotEstado: slot ? slot.estado : null,
    pagamentoPermit: fasePag ? fasePag.status : null,
    estPermit: faseEst ? faseEst.status : null,
    estResultado: faseEst ? faseEst.resultado : null,
    estResultadoMensagem: faseEst ? (faseEst.resultadoMensagem || null) : null,
    goEstado: go?.estado || 'AUSENTE',
    goId: go?.go?.goId || null,
    alvoEsperado: { vendaId: Number(venda_id) || 87, tefTransacaoId: Number(tef_transacao_id) || 15 },
    recusadoPreTx,
    prontoParaEst: Boolean(
      slot
      && slot.estado === ESTADOS_SLOT.PRONTO_REVERSAO
      && faseEst
      && faseEst.status === ESTADOS_PERMIT.ISSUED
      && Number(slot.vendaId) === (Number(venda_id) || 87)
      && Number(slot.tefTransacaoId) === (Number(tef_transacao_id) || 15)
    ),
    dll_chamada: false,
    est_executado: false,
    crt_chamada: false
  };
}

/**
 * TEF-34 — reconciliação administrativa do EST recusado sem TX financeira.
 *
 * Só restaura PRONTO_REVERSAO + reemite permit EST quando a evidência do ledger
 * indica bloqueio pré-DLL / pré-TX_START e o chamador confirma explicitamente
 * que não houve EST/CRT/reversão na Destaxa.
 */
function reconciliarEstRecusadoSemTxFinanceiraTef34(pedido = {}) {
  if (detectarContornoCliente(pedido)) {
    return { ok: false, codigo: 'TEF28_CONTORNO_CLIENTE_RECUSADO', mensagem: 'Contorno recusado.' };
  }
  const frase = String(pedido.confirmacao_reconciliacao || pedido.frase || '').trim();
  if (frase !== FRASE_RECONCILIACAO_EST_SEM_TX) {
    return {
      ok: false,
      codigo: 'TEF34_FRASE_RECONCILIACAO_OBRIGATORIA',
      mensagem: `Informe a frase exata: ${FRASE_RECONCILIACAO_EST_SEM_TX}`
    };
  }
  if (pedido.confirmacao_sem_tx_financeira !== true) {
    return {
      ok: false,
      codigo: 'TEF34_CONFIRMACAO_SEM_TX_OBRIGATORIA',
      mensagem: 'confirmacao_sem_tx_financeira=true obrigatório (sem EST/CRT/DLL financeira).'
    };
  }
  if (pedido.evidencia_sem_tx_start !== true) {
    return {
      ok: false,
      codigo: 'TEF34_EVIDENCIA_SEM_TX_START_OBRIGATORIA',
      mensagem: 'evidencia_sem_tx_start=true obrigatório (logs sem TX_START / sem inicia DLL).'
    };
  }

  const slotId = String(pedido.slot_id || 'TEF27-DEBITO').trim().toUpperCase();
  const vendaId = pedido.venda_id != null ? Number(pedido.venda_id) : 87;
  const tefId = pedido.tef_transacao_id != null ? Number(pedido.tef_transacao_id) : 15;

  return comLockLedger((ledger, ledgerPath) => {
    const sessao = ledger.sessao;
    if (!sessao || sessao.status !== ESTADOS_SESSAO.ATIVA) {
      return { ok: false, codigo: 'TEF28_SESSAO_INATIVA', mensagem: 'Sessão TEF-28 inativa.' };
    }
    const slot = sessao.slots[slotId];
    if (!slot) {
      return { ok: false, codigo: 'TEF28_SLOT_INVALIDO', mensagem: 'Slot inválido.' };
    }
    if (Number(slot.vendaId) !== vendaId || Number(slot.tefTransacaoId) !== tefId) {
      return {
        ok: false,
        codigo: 'TEF34_VINCULO_DIVERGENTE',
        mensagem: `Slot não está vinculado a venda ${vendaId} / TEF ${tefId}.`
      };
    }
    if (slot.estado !== ESTADOS_SLOT.RECUSADO) {
      return {
        ok: false,
        codigo: 'TEF34_ESTADO_NAO_RECUSADO',
        mensagem: `Reconciliação só para slot RECUSADO (atual=${slot.estado}).`
      };
    }
    const faseEst = obterFasePermit(slot, FASES.EST);
    if (!faseEst || faseEst.status !== ESTADOS_PERMIT.CONSUMED) {
      return {
        ok: false,
        codigo: 'TEF34_PERMIT_EST_NAO_CONSUMIDO',
        mensagem: 'Fase EST não está CONSUMED — nada a reconciliar.'
      };
    }
    if (String(faseEst.resultado || '').toUpperCase() !== 'RECUSADO') {
      return {
        ok: false,
        codigo: 'TEF34_RESULTADO_NAO_RECUSADO',
        mensagem: `Resultado EST inesperado: ${faseEst.resultado}`
      };
    }
    if (!mensagemIndicaBloqueioPreDll(faseEst.resultadoMensagem)) {
      return {
        ok: false,
        codigo: 'TEF34_RECUSA_NAO_PRE_DLL',
        mensagem: 'Mensagem de recusa não indica bloqueio pré-DLL/segurança — reconciliação bloqueada.',
        resultadoMensagem: faseEst.resultadoMensagem || null
      };
    }

    const permitAnterior = {
      permitId: faseEst.permitId,
      consumidoEm: faseEst.consumidoEm,
      resultado: faseEst.resultado,
      resultadoMensagem: faseEst.resultadoMensagem,
      resultadoEm: faseEst.resultadoEm
    };

    const novoPermit = criarPermitFase({
      slotId,
      fase: FASES.EST,
      modalidade: slot.modalidade,
      operacao: OPERACOES.EST
    });
    slot.fases[FASES.EST] = novoPermit;
    slot.estado = ESTADOS_SLOT.PRONTO_REVERSAO;
    slot.proibeChamarEstDestaxa = false;

    auditar(ledger, 'tef34.reconciliacao_admin_est_sem_tx', {
      slotId,
      vendaId,
      tefTransacaoId: tefId,
      permitAnterior,
      permitNovo: novoPermit.permitId,
      motivo: 'HOST_SECURITY_OPERATION_BLOCKED sem TX_START/DLL EST — ledger restaurado',
      dll_chamada_financeira: false,
      est_executado: false,
      crt_chamada: false,
      operador: pedido.operador || null
    });

    gravarLedgerUnlocked(ledgerPath, ledger);
    return {
      ok: true,
      slotId,
      vendaId,
      tefTransacaoId: tefId,
      estadoAnterior: ESTADOS_SLOT.RECUSADO,
      estado: slot.estado,
      permitAnterior,
      permitNovo: {
        permitId: novoPermit.permitId,
        status: novoPermit.status,
        fase: FASES.EST
      },
      dll_chamada: false,
      dll_chamada_financeira: false,
      est_executado: false,
      crt_chamada: false,
      sefaz_acionada: false
    };
  });
}

/**
 * Slot com CRT/PIX já confirmado (não inconclusivo) pode rearmar nova cobrança.
 * Cartão/PIX quitados: PRONTO_REVERSAO + PAGAMENTO CONSUMED/CONFIRMADO.
 * PIX em devolução (REVERSAO_EM_CURSO / DEVOLUCAO CONSUMED sem CONFIRMADO): não rearma.
 * PIX com devolução já confirmada ou recuperação encerrada: também elegível.
 */
function slotElegivelRearmeCobrancaAposQuitacao(slot) {
  if (!slot || typeof slot !== 'object') return false;
  const fasePag = obterFasePermit(slot, FASES.PAGAMENTO);
  if (!fasePag || fasePag.status !== ESTADOS_PERMIT.CONSUMED) return false;
  const resultadoPag = String(fasePag.resultado || '').toUpperCase();
  // CONFIRMADO = quitação ok. RECUSADO + recuperação encerrada = Destaxa/banco
  // negou (ex.: PIX indisponível 09) — precisa permit novo para nova tentativa.
  const quitadoOk = resultadoPag === 'CONFIRMADO';
  const recusadoRecuperado = resultadoPag === 'RECUSADO'
    && Boolean(slot.vinculoEncerradoRecuperacao);
  if (!quitadoOk && !recusadoRecuperado) return false;

  if (slot.modalidade === 'pix') {
    if (slot.estado === ESTADOS_SLOT.REVERSAO_EM_CURSO) return false;
    const faseDev = obterFasePermit(slot, FASES.DEVOLUCAO_PIX);
    const devolucaoEmCurso = faseDev
      && faseDev.status === ESTADOS_PERMIT.CONSUMED
      && String(faseDev.resultado || '').toUpperCase() !== 'CONFIRMADO';
    if (devolucaoEmCurso) return false;

    const devolucaoOk = faseDev
      && faseDev.status === ESTADOS_PERMIT.CONSUMED
      && String(faseDev.resultado || '').toUpperCase() === 'CONFIRMADO';
    const recuperacaoOk = Boolean(slot.vinculoEncerradoRecuperacao);
    // Quitado comercialmente (PRONTO_REVERSAO): permite 2ª cobrança PIX sem exigir
    // devolução prévia — a DEVOLUCAO ISSUED anterior é arquivada no rearme.
    if (slot.estado === ESTADOS_SLOT.PRONTO_REVERSAO) return true;
    // Após recusa recuperada o slot já está em AGUARDANDO_VINCULO.
    if (recusadoRecuperado && slot.estado === ESTADOS_SLOT.AGUARDANDO_VINCULO) {
      return true;
    }
    return Boolean(devolucaoOk || recuperacaoOk);
  }

  if (recusadoRecuperado && slot.estado === ESTADOS_SLOT.AGUARDANDO_VINCULO) {
    return true;
  }
  return slot.estado === ESTADOS_SLOT.PRONTO_REVERSAO;
}

/**
 * Rearma PAGAMENTO (e fase de reversão) após quitação confirmada.
 * Arquiva a cobrança/EST anterior em historicoCobrancas — não reutiliza permit CONSUMED.
 * Não chama DLL / TX_START / EST.
 */
function rearmarCobrancaSlotAposQuitacaoTef28(pedido = {}) {
  if (detectarContornoCliente(pedido)) {
    return {
      ok: false,
      codigo: 'TEF28_CONTORNO_CLIENTE_RECUSADO',
      mensagem: 'Contorno do cliente recusado no rearme de cobrança.'
    };
  }
  if (pedido.confirmacao_manual_operador !== true) {
    return {
      ok: false,
      codigo: 'TEF28_CONFIRMACAO_OPERADOR_OBRIGATORIA',
      mensagem: 'confirmacao_manual_operador=true é obrigatória para rearmar cobrança TEF-28.'
    };
  }
  if (transacaoRealHabilitada()) {
    return {
      ok: false,
      codigo: 'TEF28_GATE_GLOBAL_ON_RECUSADO',
      mensagem: `${REAL_TRANSACTION_ENV}=1 — rearme TEF-28 exige gate global OFF.`
    };
  }

  const slotId = String(pedido.slot_id || pedido.tef28_slot_id || '').trim().toUpperCase();
  const def = SLOTS_TEF27.find((item) => item.id === slotId);
  if (!def) {
    return {
      ok: false,
      codigo: 'TEF28_SLOT_INVALIDO',
      mensagem: `Slot ${slotId || '(vazio)'} inválido para rearme.`
    };
  }

  return comLockLedger((ledger, ledgerPath) => {
    marcarExpiracaoSeNecessario(ledger);
    const sessao = ledger.sessao;
    if (!sessao || sessao.status !== ESTADOS_SESSAO.ATIVA) {
      return { ok: false, codigo: 'TEF28_SESSAO_INATIVA', mensagem: 'Sessão TEF-28 inativa.' };
    }
    const slot = sessao.slots[slotId];
    if (!slot) {
      return { ok: false, codigo: 'TEF28_SLOT_INVALIDO', mensagem: `Slot ${slotId} ausente.` };
    }
    if (!slotElegivelRearmeCobrancaAposQuitacao(slot)) {
      const fasePag = obterFasePermit(slot, FASES.PAGAMENTO);
      return {
        ok: false,
        codigo: 'TEF28_REARME_NAO_ELEGIVEL',
        mensagem: `Slot ${slotId} não está elegível para rearme `
          + `(estado=${slot.estado}, permit=${fasePag ? fasePag.status : null}, `
          + `resultado=${fasePag ? fasePag.resultado : null}). `
          + 'Se estiver inconclusivo, reconcilie antes; se DEVOLUCAO PIX estiver em curso, aguarde.',
        slot: {
          slotId,
          estado: slot.estado,
          vendaId: slot.vendaId,
          permitStatus: fasePag ? fasePag.status : null,
          resultado: fasePag ? fasePag.resultado : null
        }
      };
    }

    const faseRev = faseReversaoDoSlot(def);
    const arquivado = {
      vendaId: slot.vendaId != null ? Number(slot.vendaId) : null,
      tefTransacaoId: slot.tefTransacaoId != null ? Number(slot.tefTransacaoId) : null,
      estado: slot.estado,
      fases: JSON.parse(JSON.stringify(slot.fases || {})),
      vinculoEncerradoRecuperacao: slot.vinculoEncerradoRecuperacao || null,
      arquivadoEm: new Date().toISOString(),
      motivo: String(pedido.motivo || 'REARME_COBRANCA_POS_QUITACAO').slice(0, 120)
    };
    const historico = Array.isArray(slot.historicoCobrancas)
      ? slot.historicoCobrancas.slice()
      : [];
    historico.push(arquivado);

    const novoPag = criarPermitFase({
      slotId,
      fase: FASES.PAGAMENTO,
      modalidade: def.modalidade,
      operacao: def.operacaoPagamento
    });
    const operacaoReversao = faseRev === FASES.EST ? OPERACOES.EST : 'DEVOLUCAO_PIX';
    const novoRev = criarPermitFase({
      slotId,
      fase: faseRev,
      modalidade: def.modalidade,
      operacao: operacaoReversao
    });

    sessao.slots[slotId] = {
      slotId,
      modalidade: def.modalidade,
      valorCentavos: VALOR_HOMOLOGACAO_CENTAVOS,
      produtoReferencia: def.produtoReferencia,
      estado: ESTADOS_SLOT.AGUARDANDO_VINCULO,
      vendaId: null,
      tefTransacaoId: null,
      proibeChamarEstDestaxa: def.proibeChamarEstDestaxa === true,
      fases: {
        [FASES.PAGAMENTO]: novoPag,
        [faseRev]: novoRev
      },
      historicoCobrancas: historico,
      ultimaCobrancaArquivada: {
        vendaId: arquivado.vendaId,
        tefTransacaoId: arquivado.tefTransacaoId,
        arquivadoEm: arquivado.arquivadoEm
      }
    };

    auditar(ledger, 'slot.cobranca_rearmada_pos_quitacao', {
      slotId,
      vendaArquivada: arquivado.vendaId,
      tefArquivada: arquivado.tefTransacaoId,
      permitPagAnterior: arquivado.fases
        && arquivado.fases[FASES.PAGAMENTO]
        ? arquivado.fases[FASES.PAGAMENTO].permitId
        : null,
      permitPagNovo: novoPag.permitId,
      estadoNovo: ESTADOS_SLOT.AGUARDANDO_VINCULO,
      reutilizouPermitAntigo: false
    });
    gravarLedgerUnlocked(ledgerPath, ledger);

    return {
      ok: true,
      codigo: null,
      mensagem: `Slot ${slotId} rearmado para nova cobrança (permit novo; cobrança anterior arquivada).`,
      slotId,
      slot: sessao.slots[slotId],
      cobrancaArquivada: {
        vendaId: arquivado.vendaId,
        tefTransacaoId: arquivado.tefTransacaoId
      },
      permitNovo: {
        permitId: novoPag.permitId,
        status: novoPag.status,
        fase: FASES.PAGAMENTO
      },
      dll_chamada: false,
      transactionAttempted: false
    };
  });
}

/**
 * TEF-54 — encerra slot TEF27-CREDITO em PAGAMENTO_EM_CURSO (permit CONSUMED)
 * como RECUSADO/nao_realizada sem autorização financeira, e opcionalmente
 * reemite permits de crédito novos (sem reutilizar o permit CONSUMED).
 *
 * Não toca DEBITO/PIX. Não chama DLL/TX_START/EST.
 */
function encerrarCreditoInconclusivoTef54(pedido = {}) {
  if (detectarContornoCliente(pedido)) {
    return { ok: false, codigo: 'TEF28_CONTORNO_CLIENTE_RECUSADO', mensagem: 'Contorno recusado.' };
  }
  const frase = String(pedido.confirmacao_encerramento || pedido.frase || '').trim();
  if (frase !== FRASE_ENCERRAMENTO_CREDITO_TEF54) {
    return {
      ok: false,
      codigo: 'TEF54_FRASE_ENCERRAMENTO_OBRIGATORIA',
      mensagem: `Informe a frase exata: ${FRASE_ENCERRAMENTO_CREDITO_TEF54}`
    };
  }
  if (pedido.confirmacao_explicita_operador !== true && pedido.confirmacaoExplicitaOperador !== true) {
    return {
      ok: false,
      codigo: 'TEF54_CONFIRMACAO_OPERADOR_OBRIGATORIA',
      mensagem: 'confirmacao_explicita_operador=true obrigatório.'
    };
  }
  if (pedido.evidencia_destaxa_78 !== true) {
    return {
      ok: false,
      codigo: 'TEF54_EVIDENCIA_78_OBRIGATORIA',
      mensagem: 'evidencia_destaxa_78=true obrigatório.'
    };
  }
  if (pedido.evidencia_sem_autorizacao_financeira !== true) {
    return {
      ok: false,
      codigo: 'TEF54_EVIDENCIA_SEM_AUTORIZACAO_OBRIGATORIA',
      mensagem: 'evidencia_sem_autorizacao_financeira=true obrigatório.'
    };
  }

  const slotId = 'TEF27-CREDITO';
  const vendaId = pedido.venda_id != null ? Number(pedido.venda_id) : 97;
  const tefId = pedido.tef_transacao_id != null ? Number(pedido.tef_transacao_id) : 17;
  const reemitir = pedido.reemitir_permit_credito !== false;

  return comLockLedger((ledger, ledgerPath) => {
    const sessao = ledger.sessao;
    if (!sessao || sessao.status !== ESTADOS_SESSAO.ATIVA) {
      return { ok: false, codigo: 'TEF28_SESSAO_INATIVA', mensagem: 'Sessão TEF-28 inativa.' };
    }
    const slot = sessao.slots[slotId];
    if (!slot) {
      return { ok: false, codigo: 'TEF28_SLOT_INVALIDO', mensagem: 'Slot TEF27-CREDITO ausente.' };
    }
    if (Number(slot.vendaId) !== vendaId) {
      return {
        ok: false,
        codigo: 'TEF54_VINCULO_DIVERGENTE',
        mensagem: `Slot crédito não vinculado à venda ${vendaId} (atual=${slot.vendaId}).`
      };
    }
    if (slot.estado !== ESTADOS_SLOT.PAGAMENTO_EM_CURSO
      && slot.estado !== ESTADOS_SLOT.BLOQUEADO_RECONCILIACAO) {
      return {
        ok: false,
        codigo: 'TEF54_ESTADO_SLOT_INVALIDO',
        mensagem: `Encerramento exige PAGAMENTO_EM_CURSO/BLOQUEADO_RECONCILIACAO (atual=${slot.estado}).`
      };
    }
    const fasePag = obterFasePermit(slot, FASES.PAGAMENTO);
    if (!fasePag || fasePag.status !== ESTADOS_PERMIT.CONSUMED) {
      return {
        ok: false,
        codigo: 'TEF54_PERMIT_NAO_CONSUMIDO',
        mensagem: 'Permit PAGAMENTO crédito não está CONSUMED.'
      };
    }
    if (fasePag.resultado != null
      && String(fasePag.resultado).toUpperCase() === 'CONFIRMADO') {
      return {
        ok: false,
        codigo: 'TEF54_PERMIT_JA_CONFIRMADO',
        mensagem: 'Permit crédito já CONFIRMADO — não encerrar como inexistente.'
      };
    }

    const estadoAnterior = slot.estado;
    const permitAnterior = {
      permitId: fasePag.permitId,
      status: fasePag.status,
      consumidoEm: fasePag.consumidoEm,
      resultado: fasePag.resultado,
      resultadoMensagem: fasePag.resultadoMensagem || null
    };

    fasePag.resultado = 'NAO_REALIZADA';
    fasePag.resultadoEm = new Date().toISOString();
    fasePag.resultadoMensagem = String(
      pedido.referencia_log_destaxa
      || 'Destaxa 78 — cancelada pela Aplicação Comercial; sem NSU/autorização (TEF-54)'
    ).slice(0, 240);
    fasePag.bloqueadoMotivo = 'TEF54_ENCERRAMENTO_ADMINISTRATIVO';

    const faseEst = obterFasePermit(slot, FASES.EST);
    if (faseEst && faseEst.status === ESTADOS_PERMIT.ISSUED) {
      faseEst.status = ESTADOS_PERMIT.BLOQUEADO;
      faseEst.bloqueadoMotivo = 'TEF54_CREDITO_NAO_REALIZADO';
    }

    slot.estado = ESTADOS_SLOT.RECUSADO;
    slot.tefTransacaoId = tefId;
    slot.proibeChamarEstDestaxa = true;

    auditar(ledger, 'tef54.credito_encerrado_admin', {
      slotId,
      vendaId,
      tefTransacaoId: tefId,
      estadoAnterior,
      estadoNovo: slot.estado,
      permitAnterior,
      financialState: 'INEXISTENT',
      resultadoPermit: 'NAO_REALIZADA',
      evidenciaDestaxa78: true,
      evidenciaSemAutorizacaoFinanceira: true,
      referenciaLogDestaxa: pedido.referencia_log_destaxa || null,
      operador: pedido.operador || null,
      dll_chamada_financeira: false,
      crt_nova: false,
      est_executado: false
    });

    let permitNovo = null;
    let slotAposReemissao = null;
    if (reemitir === true) {
      const def = SLOTS_TEF27.find((s) => s.id === slotId);
      const faseRev = faseReversaoDoSlot(def || { modalidade: 'cartao_credito' });
      const novoPag = criarPermitFase({
        slotId,
        fase: FASES.PAGAMENTO,
        modalidade: 'cartao_credito',
        operacao: OPERACOES.CRT
      });
      const novoEst = criarPermitFase({
        slotId,
        fase: faseRev,
        modalidade: 'cartao_credito',
        operacao: OPERACOES.EST
      });
      sessao.slots[slotId] = {
        slotId,
        modalidade: 'cartao_credito',
        valorCentavos: VALOR_HOMOLOGACAO_CENTAVOS,
        produtoReferencia: (def && def.produtoReferencia) || "lixa d’água nº 120",
        estado: ESTADOS_SLOT.AGUARDANDO_VINCULO,
        vendaId: null,
        tefTransacaoId: null,
        proibeChamarEstDestaxa: false,
        fases: {
          [FASES.PAGAMENTO]: novoPag,
          [faseRev]: novoEst
        },
        encerramentoAnteriorTef54: {
          vendaId,
          tefTransacaoId: tefId,
          permitConsumido: permitAnterior.permitId,
          resultado: 'NAO_REALIZADA',
          encerradoEm: fasePag.resultadoEm
        }
      };
      permitNovo = {
        permitId: novoPag.permitId,
        status: novoPag.status,
        fase: FASES.PAGAMENTO
      };
      slotAposReemissao = sessao.slots[slotId];
      auditar(ledger, 'tef54.credito_permit_reemitido', {
        slotId,
        permitAnteriorId: permitAnterior.permitId,
        permitNovoId: novoPag.permitId,
        estado: ESTADOS_SLOT.AGUARDANDO_VINCULO,
        reutilizouPermitAntigo: false
      });
    }

    gravarLedgerUnlocked(ledgerPath, ledger);
    return {
      ok: true,
      sprint: 'TEF-54',
      slotId,
      vendaId,
      tefTransacaoId: tefId,
      estadoAnterior,
      estado: reemitir ? ESTADOS_SLOT.AGUARDANDO_VINCULO : ESTADOS_SLOT.RECUSADO,
      permitAnterior,
      permitNovo,
      slot: slotAposReemissao || slot,
      debitoPreservado: true,
      pixPreservado: true,
      dll_chamada: false,
      dll_chamada_financeira: false,
      crt_chamada: false,
      est_executado: false,
      sefaz_acionada: false,
      transactionAttempted: false
    };
  });
}

/**
 * Slot em PAGAMENTO_EM_CURSO com permit CONSUMED sem resultado e sem TEF no ledger:
 * consumo pré-TX abandonado (pinpad cancelou / CRT recusou validação) — recuperável.
 * Aplica a débito, crédito e PIX.
 */
function slotElegivelRestauracaoPagamentoPreTx(slot) {
  if (!slot) return false;
  if (slot.estado !== ESTADOS_SLOT.PAGAMENTO_EM_CURSO) return false;
  if (slot.tefTransacaoId != null && Number(slot.tefTransacaoId) > 0) return false;
  if (slot.vendaId == null) return false;
  const fasePag = obterFasePermit(slot, FASES.PAGAMENTO);
  if (!fasePag || fasePag.status !== ESTADOS_PERMIT.CONSUMED) return false;
  if (fasePag.resultado != null) return false;
  return true;
}

/**
 * Slot em PRONTO_PAGAMENTO com permit ISSUED e sem tefTransacaoId no ledger:
 * cobrança abandonada antes de confirmação — elegível a liberar vínculo e religar outra venda.
 */
function slotElegivelLiberacaoVinculoPreTx(slot) {
  if (!slot) return false;
  if (slot.estado !== ESTADOS_SLOT.PRONTO_PAGAMENTO) return false;
  if (slot.tefTransacaoId != null && Number(slot.tefTransacaoId) > 0) return false;
  const fasePag = obterFasePermit(slot, FASES.PAGAMENTO);
  if (!fasePag || fasePag.status !== ESTADOS_PERMIT.ISSUED) return false;
  if (String(fasePag.resultado || '').toUpperCase() === 'CONFIRMADO') return false;
  return true;
}

/**
 * PDV — deixa o slot pronto para nova cobrança comercial (débito/crédito/PIX).
 * Recupera automaticamente: quitado, pré-TX ISSUED de outra venda, ou
 * PAGAMENTO_EM_CURSO+CONSUMED sem TX. Sem DLL / TX_START.
 */
function prepararSlotParaNovaCobrancaTef28(pedido = {}) {
  if (detectarContornoCliente(pedido)) {
    return {
      ok: false,
      codigo: 'TEF28_CONTORNO_CLIENTE_RECUSADO',
      mensagem: 'Contorno do cliente recusado na preparação do slot.'
    };
  }
  if (pedido.confirmacao_manual_operador !== true) {
    return {
      ok: false,
      codigo: 'TEF28_CONFIRMACAO_OPERADOR_OBRIGATORIA',
      mensagem: 'confirmacao_manual_operador=true é obrigatória para preparar slot.'
    };
  }
  if (transacaoRealHabilitada()) {
    return {
      ok: false,
      codigo: 'TEF28_GATE_GLOBAL_ON_RECUSADO',
      mensagem: `${REAL_TRANSACTION_ENV}=1 — preparação TEF-28 exige gate global OFF.`
    };
  }

  const slotId = String(pedido.slot_id || pedido.tef28_slot_id || '').trim().toUpperCase();
  const def = SLOTS_TEF27.find((item) => item.id === slotId);
  if (!def) {
    return {
      ok: false,
      codigo: 'TEF28_SLOT_INVALIDO',
      mensagem: `Slot ${slotId || '(vazio)'} inválido para preparação.`
    };
  }
  const vendaAlvo = pedido.venda_id != null ? Number(pedido.venda_id) : null;
  const motivo = String(pedido.motivo || 'PDV_PREPARA_SLOT_NOVA_COBRANCA').slice(0, 120);

  const snap = inspecionarSessaoTef28SomenteLeitura();
  if (!snap.sessao || snap.sessao.ativa !== true) {
    return { ok: false, codigo: 'TEF28_SESSAO_INATIVA', mensagem: 'Sessão TEF-28 inativa.' };
  }
  let slot = (snap.sessao.slots && snap.sessao.slots[slotId]) || null;
  if (!slot) {
    return { ok: false, codigo: 'TEF28_SLOT_INVALIDO', mensagem: `Slot ${slotId} ausente.` };
  }

  if (slotElegivelRearmeCobrancaAposQuitacao(slot)) {
    const rearme = rearmarCobrancaSlotAposQuitacaoTef28({
      slot_id: slotId,
      confirmacao_manual_operador: true,
      motivo: `${motivo}_REARME`
    });
    if (!rearme.ok) return rearme;
    return {
      ok: true,
      acao: 'REARME',
      precisaVincular: true,
      slotId,
      slot: rearme.slot,
      mensagem: rearme.mensagem
    };
  }

  if (slotElegivelRestauracaoPagamentoPreTx(slot)) {
    const restauro = restaurarPermitPagamentoPreTxAtomico({
      slot_id: slotId,
      motivo: `${motivo}_RESTAURA`
    });
    if (!restauro.ok) return restauro;

    const mesmaVenda = Number.isSafeInteger(vendaAlvo)
      && vendaAlvo > 0
      && Number(restauro.vendaId) === vendaAlvo;
    if (mesmaVenda) {
      const pos = inspecionarSessaoTef28SomenteLeitura();
      return {
        ok: true,
        acao: 'RESTAURA_PRE_TX',
        precisaVincular: false,
        slotId,
        slot: pos.sessao && pos.sessao.slots ? pos.sessao.slots[slotId] : null,
        mensagem: `Slot ${slotId} restaurado pré-TX para a mesma venda.`
      };
    }

    const liberacao = liberarVinculoPreTxAbandonadoTef28({
      slot_id: slotId,
      venda_id: restauro.vendaId,
      confirmacao_manual_operador: true,
      motivo: `${motivo}_LIBERA`
    });
    if (!liberacao.ok) return liberacao;
    return {
      ok: true,
      acao: 'RESTAURA_E_LIBERA',
      precisaVincular: true,
      slotId,
      slot: liberacao.slot,
      vendaArquivada: liberacao.vendaArquivada,
      mensagem: `Slot ${slotId} recuperado de cobrança pré-TX abandonada.`
    };
  }

  if (slotElegivelLiberacaoVinculoPreTx(slot)) {
    const mesmaVenda = Number.isSafeInteger(vendaAlvo)
      && vendaAlvo > 0
      && Number(slot.vendaId) === vendaAlvo;
    if (mesmaVenda) {
      return {
        ok: true,
        acao: 'JA_PRONTO',
        precisaVincular: false,
        slotId,
        slot,
        mensagem: `Slot ${slotId} já pronto para a venda ${vendaAlvo}.`
      };
    }
    const liberacao = liberarVinculoPreTxAbandonadoTef28({
      slot_id: slotId,
      venda_id: slot.vendaId,
      confirmacao_manual_operador: true,
      motivo: `${motivo}_LIBERA`
    });
    if (!liberacao.ok) return liberacao;
    return {
      ok: true,
      acao: 'LIBERA_PRE_TX',
      precisaVincular: true,
      slotId,
      slot: liberacao.slot,
      vendaArquivada: liberacao.vendaArquivada,
      mensagem: liberacao.mensagem
    };
  }

  if (slot.estado === ESTADOS_SLOT.AGUARDANDO_VINCULO) {
    return {
      ok: true,
      acao: 'AGUARDANDO_VINCULO',
      precisaVincular: true,
      slotId,
      slot,
      mensagem: `Slot ${slotId} aguardando vínculo.`
    };
  }

  const fasePag = obterFasePermit(slot, FASES.PAGAMENTO);
  return {
    ok: false,
    codigo: 'TEF28_SLOT_NAO_RECUPERAVEL',
    mensagem: `Slot ${slotId} não pôde ser preparado automaticamente `
      + `(estado=${slot.estado}, permit=${fasePag ? fasePag.status : null}, `
      + `resultado=${fasePag ? fasePag.resultado : null}, tef=${slot.tefTransacaoId}).`,
    slot: {
      slotId,
      estado: slot.estado,
      vendaId: slot.vendaId,
      tefTransacaoId: slot.tefTransacaoId,
      permitStatus: fasePag ? fasePag.status : null,
      resultado: fasePag ? fasePag.resultado : null
    }
  };
}

/**
 * Libera vínculo venda↔slot quando a cobrança não chegou a ser confirmada (pré-TX / erro sem CRT ok).
 * Mantém permits ISSUED (reutilizáveis). Não chama DLL/TX_START. Não inventa desfecho financeiro.
 */
function liberarVinculoPreTxAbandonadoTef28(pedido = {}) {
  if (detectarContornoCliente(pedido)) {
    return {
      ok: false,
      codigo: 'TEF28_CONTORNO_CLIENTE_RECUSADO',
      mensagem: 'Contorno do cliente recusado na liberação de vínculo pré-TX.'
    };
  }
  if (pedido.confirmacao_manual_operador !== true) {
    return {
      ok: false,
      codigo: 'TEF28_CONFIRMACAO_OPERADOR_OBRIGATORIA',
      mensagem: 'confirmacao_manual_operador=true é obrigatória para liberar vínculo pré-TX.'
    };
  }
  if (transacaoRealHabilitada()) {
    return {
      ok: false,
      codigo: 'TEF28_GATE_GLOBAL_ON_RECUSADO',
      mensagem: `${REAL_TRANSACTION_ENV}=1 — liberação pré-TX TEF-28 exige gate global OFF.`
    };
  }

  const slotId = String(pedido.slot_id || pedido.tef28_slot_id || '').trim().toUpperCase();
  const def = SLOTS_TEF27.find((item) => item.id === slotId);
  if (!def) {
    return {
      ok: false,
      codigo: 'TEF28_SLOT_INVALIDO',
      mensagem: `Slot ${slotId || '(vazio)'} inválido para liberação pré-TX.`
    };
  }
  const vendaEsperada = pedido.venda_id != null ? Number(pedido.venda_id) : null;

  return comLockLedger((ledger, ledgerPath) => {
    marcarExpiracaoSeNecessario(ledger);
    const sessao = ledger.sessao;
    if (!sessao || sessao.status !== ESTADOS_SESSAO.ATIVA) {
      return { ok: false, codigo: 'TEF28_SESSAO_INATIVA', mensagem: 'Sessão TEF-28 inativa.' };
    }
    const slot = sessao.slots[slotId];
    if (!slot) {
      return { ok: false, codigo: 'TEF28_SLOT_INVALIDO', mensagem: `Slot ${slotId} ausente.` };
    }
    if (vendaEsperada != null
      && Number.isSafeInteger(vendaEsperada)
      && vendaEsperada > 0
      && Number(slot.vendaId) !== vendaEsperada) {
      return {
        ok: false,
        codigo: 'TEF28_VINCULO_DIVERGENTE',
        mensagem: `Slot ${slotId} vinculado à venda ${slot.vendaId}, não à ${vendaEsperada}.`
      };
    }
    if (!slotElegivelLiberacaoVinculoPreTx(slot)) {
      const fasePag = obterFasePermit(slot, FASES.PAGAMENTO);
      return {
        ok: false,
        codigo: 'TEF28_LIBERACAO_PRE_TX_NAO_ELEGIVEL',
        mensagem: `Slot ${slotId} não está elegível para liberação pré-TX `
          + `(estado=${slot.estado}, permit=${fasePag ? fasePag.status : null}, `
          + `tef=${slot.tefTransacaoId}).`,
        slot: {
          slotId,
          estado: slot.estado,
          vendaId: slot.vendaId,
          tefTransacaoId: slot.tefTransacaoId,
          permitStatus: fasePag ? fasePag.status : null
        }
      };
    }

    const vendaArquivada = slot.vendaId != null ? Number(slot.vendaId) : null;
    const estadoAnterior = slot.estado;
    const fasePag = obterFasePermit(slot, FASES.PAGAMENTO);
    slot.vendaId = null;
    slot.tefTransacaoId = null;
    slot.estado = ESTADOS_SLOT.AGUARDANDO_VINCULO;
    slot.vinculoLiberadoPreTx = {
      vendaId: vendaArquivada,
      liberadoEm: new Date().toISOString(),
      motivo: String(pedido.motivo || 'PDV_LIBERACAO_VINCULO_PRE_TX').slice(0, 120),
      permitId: fasePag ? fasePag.permitId : null,
      permitMantidoIssuido: true
    };

    auditar(ledger, 'slot.vinculo_liberado_pre_tx_abandonado', {
      slotId,
      vendaArquivada,
      estadoAnterior,
      estadoNovo: ESTADOS_SLOT.AGUARDANDO_VINCULO,
      permitPag: fasePag ? fasePag.permitId : null,
      permitMantidoIssuido: true,
      motivo: slot.vinculoLiberadoPreTx.motivo
    });
    gravarLedgerUnlocked(ledgerPath, ledger);

    return {
      ok: true,
      codigo: null,
      mensagem: `Vínculo do slot ${slotId} com a venda ${vendaArquivada} liberado (pré-TX; permit ISSUED preservado).`,
      slotId,
      vendaArquivada,
      slot: sessao.slots[slotId],
      dll_chamada: false,
      tx_start: false
    };
  });
}

/**
 * TEF-57 — libera vínculo crédito↔venda sem TX financeira.
 * Revoga permit ISSUED (não reemite). Não toca DÉBITO/PIX.
 * Slot volta a AGUARDANDO_VINCULO sem permit utilizável até reativação/reemissão futura.
 */
function liberarCreditoSemTxTef57(pedido = {}) {
  if (detectarContornoCliente(pedido)) {
    return { ok: false, codigo: 'TEF28_CONTORNO_CLIENTE_RECUSADO', mensagem: 'Contorno recusado.' };
  }
  const frase = String(pedido.confirmacao_liberacao || pedido.frase || '').trim();
  if (frase !== FRASE_LIBERACAO_CREDITO_TEF57) {
    return {
      ok: false,
      codigo: 'TEF57_FRASE_OBRIGATORIA',
      mensagem: `Informe a frase exata: ${FRASE_LIBERACAO_CREDITO_TEF57}`
    };
  }
  if (pedido.confirmacao_explicita_operador !== true && pedido.confirmacaoExplicitaOperador !== true) {
    return {
      ok: false,
      codigo: 'TEF57_CONFIRMACAO_OPERADOR_OBRIGATORIA',
      mensagem: 'confirmacao_explicita_operador=true obrigatório.'
    };
  }
  if (pedido.evidencia_sem_tx_financeira !== true && pedido.evidenciaSemTxFinanceira !== true) {
    return {
      ok: false,
      codigo: 'TEF57_EVIDENCIA_SEM_TX_OBRIGATORIA',
      mensagem: 'evidencia_sem_tx_financeira=true obrigatório (sem TX_START/DLL/pagamento).'
    };
  }
  if (pedido.venda_cancelada_confirmada !== true && pedido.vendaCanceladaConfirmada !== true) {
    return {
      ok: false,
      codigo: 'TEF57_VENDA_CANCELADA_OBRIGATORIA',
      mensagem: 'venda_cancelada_confirmada=true obrigatório (cancelamento oficial prévio).'
    };
  }

  const slotId = 'TEF27-CREDITO';
  const vendaId = pedido.venda_id != null ? Number(pedido.venda_id) : 99;
  const permitEsperado = String(
    pedido.permit_id || pedido.permitId || 'permit_f5bb9a3e8d0f10382968e608'
  ).trim();

  return comLockLedger((ledger, ledgerPath) => {
    const sessao = ledger.sessao;
    if (!sessao || sessao.status !== ESTADOS_SESSAO.ATIVA) {
      return { ok: false, codigo: 'TEF28_SESSAO_INATIVA', mensagem: 'Sessão TEF-28 inativa.' };
    }
    const slot = sessao.slots[slotId];
    if (!slot) {
      return { ok: false, codigo: 'TEF28_SLOT_INVALIDO', mensagem: 'Slot TEF27-CREDITO ausente.' };
    }
    if (Number(slot.vendaId) !== vendaId) {
      return {
        ok: false,
        codigo: 'TEF57_VINCULO_DIVERGENTE',
        mensagem: `Slot não vinculado à venda ${vendaId} (atual=${slot.vendaId}).`
      };
    }
    if (slot.estado === ESTADOS_SLOT.PAGAMENTO_EM_CURSO
      || slot.estado === ESTADOS_SLOT.BLOQUEADO_RECONCILIACAO
      || slot.estado === ESTADOS_SLOT.AGUARDANDO_CONFIRMACAO_PAGAMENTO) {
      return {
        ok: false,
        codigo: 'TEF57_SLOT_INCONCLUSIVO',
        mensagem: 'Slot em estado financeiro inconclusivo — não liberar automaticamente.'
      };
    }
    if (slot.estado !== ESTADOS_SLOT.PRONTO_PAGAMENTO) {
      return {
        ok: false,
        codigo: 'TEF57_ESTADO_SLOT_INVALIDO',
        mensagem: `Liberação exige PRONTO_PAGAMENTO (atual=${slot.estado}).`
      };
    }

    const fasePag = obterFasePermit(slot, FASES.PAGAMENTO);
    if (!fasePag) {
      return { ok: false, codigo: 'TEF57_PERMIT_AUSENTE', mensagem: 'Fase PAGAMENTO ausente.' };
    }
    if (fasePag.status === ESTADOS_PERMIT.CONSUMED) {
      return {
        ok: false,
        codigo: 'TEF57_PERMIT_CONSUMIDO',
        mensagem: 'Permit CONSUMED — liberação TEF-57 proibida (exige reconciliação financeira).'
      };
    }
    if (fasePag.status !== ESTADOS_PERMIT.ISSUED && fasePag.status !== ESTADOS_PERMIT.BLOQUEADO) {
      return {
        ok: false,
        codigo: 'TEF57_PERMIT_STATUS_INVALIDO',
        mensagem: `Permit status inesperado: ${fasePag.status}`
      };
    }
    if (permitEsperado && fasePag.permitId !== permitEsperado
      && fasePag.status === ESTADOS_PERMIT.ISSUED) {
      return {
        ok: false,
        codigo: 'TEF57_PERMIT_DIVERGENTE',
        mensagem: `Permit atual ${fasePag.permitId} diverge do esperado ${permitEsperado}.`
      };
    }

    const estadoAnterior = slot.estado;
    const permitAnterior = {
      permitId: fasePag.permitId,
      status: fasePag.status,
      consumidoEm: fasePag.consumidoEm,
      resultado: fasePag.resultado
    };

    // Revoga permits ISSUED do slot crédito (não reemite).
    const permitsRevogados = [];
    for (const [faseNome, fase] of Object.entries(slot.fases || {})) {
      if (fase && fase.status === ESTADOS_PERMIT.ISSUED) {
        permitsRevogados.push({ fase: faseNome, permitId: fase.permitId });
        fase.status = ESTADOS_PERMIT.BLOQUEADO;
        fase.bloqueadoMotivo = 'TEF57_VENDA_CANCELADA_SEM_TX';
        fase.resultado = fase.resultado || 'REVOGADO_SEM_TX';
        fase.resultadoEm = new Date().toISOString();
        fase.resultadoMensagem = String(
          pedido.motivo || 'TEF-57: venda cancelada sem TX financeira; permit não reutilizável'
        ).slice(0, 240);
      }
    }

    slot.vendaId = null;
    slot.tefTransacaoId = null;
    slot.estado = ESTADOS_SLOT.AGUARDANDO_VINCULO;
    slot.proibeChamarEstDestaxa = true;
    slot.vinculoEncerradoTef57 = {
      vendaId,
      permitRevogado: permitAnterior.permitId,
      encerradoEm: new Date().toISOString(),
      reutilizavel: false,
      novoPermitEmitido: false
    };

    auditar(ledger, 'tef57.credito_liberado_sem_tx', {
      slotId,
      vendaId,
      estadoAnterior,
      estadoNovo: slot.estado,
      permitAnterior,
      permitsRevogados,
      vendaCancelada: true,
      dll_chamada_financeira: false,
      crt_chamada: false,
      est_executado: false,
      sefaz_acionada: false,
      novoPermitEmitido: false,
      operador: pedido.operador || null,
      motivo: pedido.motivo || null
    });

    // Snapshot débito/PIX para confirmar preservação
    const debitoAntes = sessao.slots['TEF27-DEBITO']
      ? {
        estado: sessao.slots['TEF27-DEBITO'].estado,
        vendaId: sessao.slots['TEF27-DEBITO'].vendaId,
        permitPag: obterFasePermit(sessao.slots['TEF27-DEBITO'], FASES.PAGAMENTO)?.permitId || null,
        permitStatus: obterFasePermit(sessao.slots['TEF27-DEBITO'], FASES.PAGAMENTO)?.status || null
      }
      : null;
    const pixAntes = sessao.slots['TEF27-PIX']
      ? {
        estado: sessao.slots['TEF27-PIX'].estado,
        vendaId: sessao.slots['TEF27-PIX'].vendaId,
        permitPag: obterFasePermit(sessao.slots['TEF27-PIX'], FASES.PAGAMENTO)?.permitId || null,
        permitStatus: obterFasePermit(sessao.slots['TEF27-PIX'], FASES.PAGAMENTO)?.status || null
      }
      : null;

    gravarLedgerUnlocked(ledgerPath, ledger);
    return {
      ok: true,
      sprint: 'TEF-57',
      slotId,
      vendaId,
      estadoAnterior,
      estado: slot.estado,
      permitAnterior,
      permitsRevogados,
      permitNovo: null,
      novoPermitEmitido: false,
      exigeReativacaoOuReemissaoPermit: true,
      sessaoPermaneceAtiva: sessao.status === ESTADOS_SESSAO.ATIVA,
      debitoPreservado: debitoAntes,
      pixPreservado: pixAntes,
      slot: slot,
      dll_chamada: false,
      dll_chamada_financeira: false,
      crt_chamada: false,
      est_executado: false,
      sefaz_acionada: false,
      transactionAttempted: false
    };
  });
}

/**
 * TEF-60 — libera slot PIX após falha pré-TX (permit CONSUMED, sem TX_START/NSU/TXID).
 * Não cancela venda. Não emite permit novo. Não toca DÉBITO/CRÉDITO.
 */
function liberarPixPreTxTef60(pedido = {}) {
  if (detectarContornoCliente(pedido)) {
    return { ok: false, codigo: 'TEF28_CONTORNO_CLIENTE_RECUSADO', mensagem: 'Contorno recusado.' };
  }
  const frase = String(pedido.confirmacao_liberacao || pedido.frase || '').trim();
  if (frase !== FRASE_LIBERACAO_PIX_TEF60) {
    return {
      ok: false,
      codigo: 'TEF60_FRASE_OBRIGATORIA',
      mensagem: `Informe a frase exata: ${FRASE_LIBERACAO_PIX_TEF60}`
    };
  }
  if (pedido.confirmacao_explicita_operador !== true && pedido.confirmacaoExplicitaOperador !== true) {
    return {
      ok: false,
      codigo: 'TEF60_CONFIRMACAO_OPERADOR_OBRIGATORIA',
      mensagem: 'confirmacao_explicita_operador=true obrigatório.'
    };
  }
  if (pedido.evidencia_sem_tx_start !== true && pedido.evidenciaSemTxStart !== true) {
    return {
      ok: false,
      codigo: 'TEF60_EVIDENCIA_SEM_TX_START_OBRIGATORIA',
      mensagem: 'evidencia_sem_tx_start=true obrigatório.'
    };
  }
  if (pedido.evidencia_sem_nsu_txid !== true && pedido.evidenciaSemNsuTxid !== true) {
    return {
      ok: false,
      codigo: 'TEF60_EVIDENCIA_SEM_NSU_TXID_OBRIGATORIA',
      mensagem: 'evidencia_sem_nsu_txid=true obrigatório.'
    };
  }
  if (pedido.evidencia_sem_pagamento_venda !== true && pedido.evidenciaSemPagamentoVenda !== true) {
    return {
      ok: false,
      codigo: 'TEF60_EVIDENCIA_SEM_PAGAMENTO_OBRIGATORIA',
      mensagem: 'evidencia_sem_pagamento_venda=true obrigatório.'
    };
  }
  if (pedido.evidencia_com_tx_start === true
    || pedido.evidenciaTxStart === true
    || pedido.evidencia_com_nsu_txid === true
    || pedido.evidenciaComNsuTxid === true
    || pedido.evidencia_com_pagamento === true
    || pedido.evidenciaComPagamento === true
    || pedido.estado_realmente_inconclusivo === true
    || pedido.estadoRealmenteInconclusivo === true) {
    return {
      ok: false,
      codigo: 'TEF60_RECONCILIACAO_OBRIGATORIA',
      mensagem:
        'Evidência de TX_START/NSU/TXID/pagamento ou estado realmente inconclusivo — '
        + 'TEF-60 bloqueado; use reconciliação financeira.'
    };
  }

  const slotId = 'TEF27-PIX';
  const vendaId = pedido.venda_id != null ? Number(pedido.venda_id) : 105;
  const tefId = pedido.tef_transacao_id != null ? Number(pedido.tef_transacao_id) : 19;
  const permitEsperado = String(
    pedido.permit_id || pedido.permitId || 'permit_03a2b39a817b67304e242a9a'
  ).trim();

  return comLockLedger((ledger, ledgerPath) => {
    const sessao = ledger.sessao;
    if (!sessao || sessao.status !== ESTADOS_SESSAO.ATIVA) {
      return { ok: false, codigo: 'TEF28_SESSAO_INATIVA', mensagem: 'Sessão TEF-28 inativa.' };
    }
    const slot = sessao.slots[slotId];
    if (!slot) {
      return { ok: false, codigo: 'TEF28_SLOT_INVALIDO', mensagem: 'Slot TEF27-PIX ausente.' };
    }
    if (Number(slot.vendaId) !== vendaId) {
      return {
        ok: false,
        codigo: 'TEF60_VINCULO_DIVERGENTE',
        mensagem: `Slot PIX não vinculado à venda ${vendaId} (atual=${slot.vendaId}).`
      };
    }
    if (slot.estado !== ESTADOS_SLOT.PAGAMENTO_EM_CURSO
      && slot.estado !== ESTADOS_SLOT.BLOQUEADO_RECONCILIACAO) {
      return {
        ok: false,
        codigo: 'TEF60_ESTADO_SLOT_INVALIDO',
        mensagem: `TEF-60 exige PAGAMENTO_EM_CURSO/BLOQUEADO_RECONCILIACAO (atual=${slot.estado}).`
      };
    }

    const fasePag = obterFasePermit(slot, FASES.PAGAMENTO);
    if (!fasePag || fasePag.status !== ESTADOS_PERMIT.CONSUMED) {
      return {
        ok: false,
        codigo: 'TEF60_PERMIT_NAO_CONSUMIDO',
        mensagem: 'Permit PAGAMENTO PIX precisa estar CONSUMED (falha pós-consumo pré-TX).'
      };
    }
    if (permitEsperado && fasePag.permitId !== permitEsperado) {
      return {
        ok: false,
        codigo: 'TEF60_PERMIT_DIVERGENTE',
        mensagem: `Permit atual ${fasePag.permitId} diverge do esperado ${permitEsperado}.`
      };
    }
    if (fasePag.resultado != null
      && String(fasePag.resultado).toUpperCase() === 'CONFIRMADO') {
      return {
        ok: false,
        codigo: 'TEF60_PERMIT_JA_CONFIRMADO',
        mensagem: 'Permit PIX CONFIRMADO — use reconciliação financeira, não TEF-60.'
      };
    }

    const estadoAnterior = slot.estado;
    const permitAnterior = {
      permitId: fasePag.permitId,
      status: fasePag.status,
      consumidoEm: fasePag.consumidoEm,
      resultado: fasePag.resultado
    };

    fasePag.resultado = 'REVOGADO_PRE_TX';
    fasePag.resultadoEm = new Date().toISOString();
    fasePag.resultadoMensagem = String(
      pedido.motivo
      || 'TEF-60: DESTAXA_OPERACAO_NAO_PERMITIDA sem TX_START/NSU/TXID — permit não reutilizável'
    ).slice(0, 240);
    fasePag.bloqueadoMotivo = 'TEF60_FALHA_PRE_TX';
    fasePag.status = ESTADOS_PERMIT.BLOQUEADO;

    const faseDev = obterFasePermit(slot, FASES.DEVOLUCAO_PIX);
    if (faseDev && faseDev.status === ESTADOS_PERMIT.ISSUED) {
      faseDev.status = ESTADOS_PERMIT.BLOQUEADO;
      faseDev.bloqueadoMotivo = 'TEF60_PIX_PAGAMENTO_NAO_REALIZADO';
    }

    slot.vendaId = null;
    slot.tefTransacaoId = null;
    slot.estado = ESTADOS_SLOT.AGUARDANDO_VINCULO;
    slot.proibeChamarEstDestaxa = true;
    slot.vinculoEncerradoTef60 = {
      vendaId,
      tefTransacaoId: tefId,
      permitRevogado: permitAnterior.permitId,
      encerradoEm: fasePag.resultadoEm,
      reutilizavel: false,
      novoPermitEmitido: false,
      vendaCanceladaNestaSprint: false
    };

    const debitoAntes = sessao.slots['TEF27-DEBITO']
      ? {
        estado: sessao.slots['TEF27-DEBITO'].estado,
        vendaId: sessao.slots['TEF27-DEBITO'].vendaId,
        permitPag: obterFasePermit(sessao.slots['TEF27-DEBITO'], FASES.PAGAMENTO)?.permitId || null,
        permitStatus: obterFasePermit(sessao.slots['TEF27-DEBITO'], FASES.PAGAMENTO)?.status || null
      }
      : null;
    const creditoAntes = sessao.slots['TEF27-CREDITO']
      ? {
        estado: sessao.slots['TEF27-CREDITO'].estado,
        vendaId: sessao.slots['TEF27-CREDITO'].vendaId,
        permitPag: obterFasePermit(sessao.slots['TEF27-CREDITO'], FASES.PAGAMENTO)?.permitId || null,
        permitStatus: obterFasePermit(sessao.slots['TEF27-CREDITO'], FASES.PAGAMENTO)?.status || null
      }
      : null;

    auditar(ledger, 'tef60.pix_liberado_pre_tx', {
      slotId,
      vendaId,
      tefTransacaoId: tefId,
      estadoAnterior,
      estadoNovo: slot.estado,
      permitAnterior,
      evidenciaSemTxStart: true,
      evidenciaSemNsuTxid: true,
      evidenciaSemPagamentoVenda: true,
      vendaCancelada: false,
      novoPermitEmitido: false,
      dll_chamada_financeira: false,
      crt_chamada: false,
      est_executado: false,
      sefaz_acionada: false,
      operador: pedido.operador || null,
      motivo: pedido.motivo || null,
      leaseId: pedido.lease_id || null
    });

    gravarLedgerUnlocked(ledgerPath, ledger);
    return {
      ok: true,
      sprint: 'TEF-60',
      slotId,
      vendaId,
      tefTransacaoId: tefId,
      estadoAnterior,
      estado: slot.estado,
      permitAnterior,
      permitNovo: null,
      novoPermitEmitido: false,
      vendaCancelada: false,
      exigeReativacaoOuReemissaoPermit: true,
      sessaoPermaneceAtiva: sessao.status === ESTADOS_SESSAO.ATIVA,
      debitoPreservado: debitoAntes,
      creditoPreservado: creditoAntes,
      slot,
      dll_chamada: false,
      dll_chamada_financeira: false,
      crt_chamada: false,
      est_executado: false,
      sefaz_acionada: false,
      transactionAttempted: false
    };
  });
}

module.exports = {
  SPRINT,
  FRASE_CONFIRMACAO_ATIVACAO,
  FRASE_RECONCILIACAO_EST_SEM_TX,
  FRASE_ENCERRAMENTO_CREDITO_TEF54,
  FRASE_LIBERACAO_CREDITO_TEF57,
  FRASE_LIBERACAO_PIX_TEF60,
  TTL_SESSAO_MS,
  ESTADOS_SESSAO,
  ESTADOS_PERMIT,
  ESTADOS_SLOT,
  FASES,
  LEDGER_FORMAT_VERSION,
  LEDGER_STATES,
  FRASE_INICIALIZACAO_LEDGER_AUSENTE,
  inspecionarConteudoLedger,
  criarErroIntegridadeLedger,
  lerLedgerTef28Central,
  gravarLedgerTef28Central,
  comLockLedgerTef28Central,
  emitirAutorizacaoInternaInicializacaoLedgerTef28,
  inicializarLedgerTef28Legitimo,
  IDS_PROIBIDOS,
  ehVendaProibida,
  ehTefProibida,
  ativarSessaoTef28,
  encerrarSessaoTef28,
  inspecionarSessaoTef28,
  inspecionarSessaoTef28SomenteLeitura,
  vincularVendaAoSlotTef28,
  sincronizarCrtConfirmadoNoSlotTef28,
  sincronizarPixConfirmadoNoSlotTef28,
  avaliarAcaoEstornoMenuTef28,
  diagnosticarProntidaoEstTef28,
  consumirPermitFaseTef28Atomico,
  restaurarPermitEstPreTxAtomico,
  restaurarPermitPagamentoPreTxAtomico,
  projetarEstadoUnicoEstHomologacao,
  registrarResultadoFaseTef28,
  reconciliarCreditoAprovadoTef65,
  reconciliarEstRecusadoSemTxFinanceiraTef34,
  encerrarCreditoInconclusivoTef54,
  slotElegivelRearmeCobrancaAposQuitacao,
  rearmarCobrancaSlotAposQuitacaoTef28,
  slotElegivelRestauracaoPagamentoPreTx,
  slotElegivelLiberacaoVinculoPreTx,
  prepararSlotParaNovaCobrancaTef28,
  liberarVinculoPreTxAbandonadoTef28,
  liberarCreditoSemTxTef57,
  liberarPixPreTxTef60,
  mensagemIndicaBloqueioPreDll,
  evidenciaPersistidaTxFinanceiraEst,
  CODIGOS_RECUSA_PRE_DLL,
  encontrarPermitPagamentoIssuidoTef28,
  validarPermitPagamentoConsumidoTef28,
  resolverSlotPagamentoTef28PorModalidade,
  avaliarCaminhoEstTef28,
  avaliarCaminhoDevolucaoPixTef28,
  assertGatesGlobaisOff,
  sessaoTef28Ativa,
  revogarPermitsRestantesNaSessao,
  configurarCaminhoLedgerParaTeste,
  limparCaminhoLedgerDeTeste,
  obterCaminhoLedger,
  lerLedgerSnapshotReadOnly,
  detectarContornoCliente,
  normalizarModalidade,
  obterSnapshotTef28ReadOnly,
  obterSlotTef28ReadOnly,
  finalizarSlotTef28Recuperado
};
