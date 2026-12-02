'use strict';

/**
 * TEF-14 — Pré-validação passiva do ambiente Destaxa (somente leitura).
 *
 * Limitação oficial documentada:
 * - Não há API, comando DLL ou resposta contractual Destaxa/CDS que permita
 *   afirmar sessão cloud válida, tabelas EMV dentro da validade, serviço de
 *   aplicação disponível ou terminal pronto para CRT.
 * - TCP/TLS OK NÃO é garantia de disponibilidade do serviço de aplicação
 *   (TEF-13: TLS OK + silêncio ~15 s após Configura Transacao).
 *
 * Este módulo:
 * 1. Nunca inventa API de pré-check.
 * 2. Nunca retorna "ambiente/cloud pronto" com base em rede.
 * 3. Pode BLOQUEAR somente com evidência passiva confiável no log V$Pague
 *    (TLI 020 / TABELA EXPIRADA ou timeout 078 recente pós-Configura).
 */

const fs = require('fs');
const path = require('path');

const VSPAGUE_LOG_PADRAO = path.join('C:\\VBI', 'V$Pague', 'Client', 'logs', 'vspague-client.log');

const MENSAGEM_BLOQUEIO_OPERADOR =
  'Ambiente TEF indisponível ou tabela EMV expirada. Solicite a atualização oficial à Destaxa/ACB antes de iniciar o pagamento.';

const CODIGOS = Object.freeze({
  TABELA_EMV_EXPIRADA: 'DESTAXA_AMBIENTE_TABELA_EMV_EXPIRADA',
  CLOUD_TIMEOUT_RECENTE: 'DESTAXA_AMBIENTE_CLOUD_TIMEOUT_RECENTE'
});

/** Janela padrão: evidência recente da mesma sessão de homologação. */
const JANELA_PADRAO_MS = 6 * 60 * 60 * 1000;
const MAX_BYTES_LOG = 2 * 1024 * 1024;

const RE_TLI_020 = /commandId:'TLI'[\s\S]{0,120}statusCode='020'|statusCode='020'[\s\S]{0,80}TABELA EXPIRADA|TABELA EXPIRADA/i;
const RE_TIMEOUT_078 = /coletaTransacaoResposta\s*:\s*78|resposta\s*:\s*0?78\b|transacao_resposta\s*=\s*78/i;
const RE_CONFIGURA = /Configura Transacao/i;
const RE_TS = /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}),(\d{3})/;

function agoraIsoUtc(ms = Date.now()) {
  return new Date(ms).toISOString();
}

function formatarBrt(ms = Date.now()) {
  try {
    return new Intl.DateTimeFormat('pt-BR', {
      timeZone: 'America/Sao_Paulo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false
    }).format(new Date(ms));
  } catch (_) {
    return agoraIsoUtc(ms);
  }
}

function parseTimestampLog(linha) {
  const m = String(linha || '').match(RE_TS);
  if (!m) return null;
  const d = new Date(`${m[1].replace(' ', 'T')}.${m[2]}`);
  const t = d.getTime();
  return Number.isFinite(t) ? t : null;
}

function sanitizarTrecho(texto, max = 220) {
  let s = String(texto || '').trim();
  // Remove potenciais PAN / trilhas / senhas em trechos de log.
  s = s.replace(/\b\d{13,19}\b/g, '[PAN_REDACTED]');
  s = s.replace(/(senha|password|pin|cvv|track)\s*[=:]\s*\S+/gi, '$1=[REDACTED]');
  if (s.length > max) s = `${s.slice(0, max)}…`;
  return s;
}

function lerTailLog(logPath, maxBytes = MAX_BYTES_LOG) {
  if (!logPath || !fs.existsSync(logPath)) {
    return { ok: false, texto: '', bytes: 0, motivo: 'log_ausente' };
  }
  try {
    const st = fs.statSync(logPath);
    const size = st.size;
    const start = size > maxBytes ? size - maxBytes : 0;
    const fd = fs.openSync(logPath, 'r');
    try {
      const len = size - start;
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, start);
      return { ok: true, texto: buf.toString('utf8'), bytes: len, motivo: null };
    } finally {
      fs.closeSync(fd);
    }
  } catch (error) {
    return { ok: false, texto: '', bytes: 0, motivo: error.message || 'falha_leitura' };
  }
}

function inspecionarLinhas(texto, { agoraMs, janelaMs } = {}) {
  const linhas = String(texto || '').split(/\r?\n/);
  const corte = agoraMs - janelaMs;
  let ultimaTabela = null;
  let ultimoTimeout078 = null;
  let ultimaConfigura = null;
  let contagemTli020 = 0;
  let contagem078 = 0;

  for (const linha of linhas) {
    if (!linha) continue;
    const ts = parseTimestampLog(linha);
    const naJanela = ts == null || ts >= corte;

    if (RE_CONFIGURA.test(linha) && naJanela) {
      ultimaConfigura = {
        timestampMs: ts,
        trecho: sanitizarTrecho(linha)
      };
    }

    if (RE_TLI_020.test(linha) && naJanela) {
      contagemTli020 += 1;
      ultimaTabela = {
        timestampMs: ts,
        trecho: sanitizarTrecho(linha),
        padrao: 'TLI_020_TABELA_EXPIRADA'
      };
    }

    if (RE_TIMEOUT_078.test(linha) && naJanela) {
      contagem078 += 1;
      ultimoTimeout078 = {
        timestampMs: ts,
        trecho: sanitizarTrecho(linha),
        padrao: 'TIMEOUT_078',
        configuraAnterior: ultimaConfigura
      };
    }
  }

  return {
    linhasInspecionadas: linhas.length,
    contagemTli020,
    contagem078,
    ultimaTabela,
    ultimoTimeout078,
    ultimaConfigura
  };
}

/**
 * Avalia pré-condições passivas. Nunca afirma cloud/EMV OK.
 * @param {object} [opcoes]
 * @param {string} [opcoes.logPath]
 * @param {string} [opcoes.textoLog] — injeta texto (testes); ignora FS
 * @param {number} [opcoes.agoraMs]
 * @param {number} [opcoes.janelaMs]
 */
function avaliarPreValidacaoAmbiente(opcoes = {}) {
  const agoraMs = opcoes.agoraMs != null ? Number(opcoes.agoraMs) : Date.now();
  const janelaMs = opcoes.janelaMs != null ? Number(opcoes.janelaMs) : JANELA_PADRAO_MS;
  const logPath = opcoes.logPath || VSPAGUE_LOG_PADRAO;

  const base = {
    mecanismoOficial: null,
    mecanismoOficialDisponivel: false,
    mecanismoOficialDescricao:
      'Não há mecanismo oficial Destaxa/DLL no CDS para pré-validar sessão cloud, '
      + 'validade de tabelas EMV, disponibilidade do serviço de aplicação ou terminal pronto.',
    tcpTlsNaoGaranteAplicacao: true,
    ambienteConfirmadoPronto: false,
    bloquear: false,
    codigo: null,
    mensagem: null,
    status: 'SEM_EVIDENCIA_BLOQUEANTE',
    verificadoEmUtc: agoraIsoUtc(agoraMs),
    verificadoEmBrt: formatarBrt(agoraMs),
    janelaMs,
    evidencias: {
      tabelaEmvExpirada: null,
      timeoutCloud078: null
    },
    diagnostico: {
      logPath,
      logExiste: false,
      logLido: false,
      bytesLidos: 0,
      linhasInspecionadas: 0,
      motivoLeitura: null
    }
  };

  let texto = opcoes.textoLog;
  if (texto == null) {
    const lido = lerTailLog(logPath);
    base.diagnostico.logExiste = lido.ok || lido.motivo !== 'log_ausente';
    base.diagnostico.logLido = lido.ok;
    base.diagnostico.bytesLidos = lido.bytes;
    base.diagnostico.motivoLeitura = lido.motivo;
    texto = lido.texto;
    if (!lido.ok) {
      // Sem log: não inventa OK nem bloqueia por ausência (não é evidência).
      return base;
    }
  } else {
    base.diagnostico.logExiste = true;
    base.diagnostico.logLido = true;
    base.diagnostico.bytesLidos = Buffer.byteLength(String(texto), 'utf8');
    base.diagnostico.motivoLeitura = 'texto_injetado';
  }

  const insp = inspecionarLinhas(texto, { agoraMs, janelaMs });
  base.diagnostico.linhasInspecionadas = insp.linhasInspecionadas;

  if (insp.ultimaTabela) {
    base.evidencias.tabelaEmvExpirada = {
      ...insp.ultimaTabela,
      contagemNaJanela: insp.contagemTli020,
      timestampUtc: insp.ultimaTabela.timestampMs != null
        ? agoraIsoUtc(insp.ultimaTabela.timestampMs)
        : null,
      timestampBrt: insp.ultimaTabela.timestampMs != null
        ? formatarBrt(insp.ultimaTabela.timestampMs)
        : null
    };
    return {
      ...base,
      bloquear: true,
      codigo: CODIGOS.TABELA_EMV_EXPIRADA,
      mensagem: MENSAGEM_BLOQUEIO_OPERADOR,
      status: 'BLOQUEADO_TABELA_EMV_EXPIRADA'
    };
  }

  if (insp.ultimoTimeout078) {
    base.evidencias.timeoutCloud078 = {
      ...insp.ultimoTimeout078,
      contagemNaJanela: insp.contagem078,
      timestampUtc: insp.ultimoTimeout078.timestampMs != null
        ? agoraIsoUtc(insp.ultimoTimeout078.timestampMs)
        : null,
      timestampBrt: insp.ultimoTimeout078.timestampMs != null
        ? formatarBrt(insp.ultimoTimeout078.timestampMs)
        : null
    };
    return {
      ...base,
      bloquear: true,
      codigo: CODIGOS.CLOUD_TIMEOUT_RECENTE,
      mensagem: MENSAGEM_BLOQUEIO_OPERADOR,
      status: 'BLOQUEADO_CLOUD_TIMEOUT_RECENTE'
    };
  }

  // Sem evidência bloqueante ≠ ambiente pronto.
  return base;
}

/**
 * Relatório sanitizado reutilizável para suporte Destaxa/ACB.
 * Não inclui PAN, senhas, trilhas nem payloads financeiros.
 */
function montarRelatorioDiagnosticoSanitizado(entrada = {}) {
  const agoraMs = entrada.agoraMs != null ? Number(entrada.agoraMs) : Date.now();
  const pre = entrada.preValidacao || avaliarPreValidacaoAmbiente({
    textoLog: entrada.textoLog,
    logPath: entrada.logPath,
    agoraMs,
    janelaMs: entrada.janelaMs
  });

  return {
    titulo: 'CDS — Diagnóstico Destaxa (sanitizado) — TEF-14',
    geradoEmUtc: agoraIsoUtc(agoraMs),
    geradoEmBrt: formatarBrt(agoraMs),
    versoes: {
      vsPagueClient: entrada.vsPagueClient || null,
      dllDestaxa: entrada.dllDestaxa || null
    },
    endpoint: {
      host: entrada.endpointHost || null,
      porta: entrada.endpointPorta != null ? entrada.endpointPorta : null
    },
    codigosObservados: {
      dll: entrada.codigoDll || null,
      coleta078: entrada.codigoColeta || null,
      tli: entrada.codigoTli || (pre.evidencias.tabelaEmvExpirada ? '020' : null)
    },
    duracaoObservadaMs: entrada.duracaoObservadaMs != null ? entrada.duracaoObservadaMs : null,
    ocorrenciaTli020: pre.evidencias.tabelaEmvExpirada
      ? {
        sim: true,
        contagemNaJanela: pre.evidencias.tabelaEmvExpirada.contagemNaJanela,
        ultimoTrecho: pre.evidencias.tabelaEmvExpirada.trecho
      }
      : { sim: false },
    idsCorrelacao: Array.isArray(entrada.idsCorrelacao)
      ? entrada.idsCorrelacao.map((id) => sanitizarTrecho(String(id), 80))
      : [],
    probesRede: {
      tcp: entrada.probeTcp || null,
      tls: entrada.probeTls || null,
      nota: 'TCP/TLS OK não prova disponibilidade do serviço de aplicação Destaxa.'
    },
    cds: {
      finaliza9Enviado: entrada.finaliza9Enviado === true,
      confirmacaoSemFinalize9: entrada.finaliza9Enviado !== true,
      gateFinanceiro: entrada.gateFinanceiro || null,
      classificacaoTimeout: entrada.classificacaoTimeout || 'TIMEOUT / UNKNOWN',
      cancelamentoAutomaticoActionRequired: false
    },
    preValidacao: {
      mecanismoOficialDisponivel: pre.mecanismoOficialDisponivel === true,
      ambienteConfirmadoPronto: false,
      status: pre.status,
      codigo: pre.codigo,
      bloquear: pre.bloquear === true
    },
    orientacao:
      'Solicitar à Destaxa/ACB o procedimento oficial de renovação das tabelas EMV '
      + 'e estabilização do serviço cloud antes de retomar CRT de homologação.'
  };
}

module.exports = {
  VSPAGUE_LOG_PADRAO,
  MENSAGEM_BLOQUEIO_OPERADOR,
  CODIGOS,
  JANELA_PADRAO_MS,
  avaliarPreValidacaoAmbiente,
  montarRelatorioDiagnosticoSanitizado,
  sanitizarTrecho,
  parseTimestampLog,
  lerTailLog
};
