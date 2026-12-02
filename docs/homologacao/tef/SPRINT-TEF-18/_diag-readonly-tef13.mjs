'use strict';

/**
 * SPRINT TEF-18 — diagnóstico read-only TEF 13 / venda 83.
 * Não altera banco, não chama CRT/CONTINUE/FINALIZE, não toca PinPad.
 */

import fs from 'fs';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';

const ROOT = path.resolve('C:/projetos/CDS-SISTEMAS - PREPARAÇÃO IBS - CBS');
const outDir = path.join(ROOT, 'docs/homologacao/tef/SPRINT-TEF-18');
fs.mkdirSync(outDir, { recursive: true });

const dbPath = 'C:/ProgramData/MercantilFiscal/dados/mercadao.db';
const obsPath = path.join(
  process.env.LOCALAPPDATA || '',
  'CDS-SISTEMAS/logs/destaxa-nativehost-observability.jsonl'
);
const vspagueLog = 'C:/VBI/V$Pague/Client/logs/vspague-client.log';

function redigir(texto) {
  return String(texto || '')
    .replace(/\b\d{13,19}\b/g, '[PAN]')
    .replace(/(senha|password|pin|cvv)\s*[=:]\s*\S+/gi, '$1=[REDACTED]')
    .replace(/("idempotency_key"\s*:\s*")[^"]+"/gi, '$1[REDACTED]"')
    .replace(/(idempotency_key[=:])\S+/gi, '$1[REDACTED]');
}

function tailLines(file, maxBytes = 4 * 1024 * 1024) {
  if (!fs.existsSync(file)) return { ok: false, size: 0, lines: [] };
  const st = fs.statSync(file);
  const start = st.size > maxBytes ? st.size - maxBytes : 0;
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.alloc(st.size - start);
  fs.readSync(fd, buf, 0, buf.length, start);
  fs.closeSync(fd);
  return { ok: true, size: st.size, lines: buf.toString('utf8').split(/\r?\n/) };
}

function tentarParsePayload(raw) {
  if (raw == null) return { tipo: 'ausente', valor: null };
  const s = String(raw);
  try {
    return { tipo: 'json', valor: JSON.parse(s) };
  } catch (_) {
    /* ciphertext / não-JSON */
  }
  if (s.includes(':') && /^[0-9a-f]{16,}:[0-9a-f]+$/i.test(s.trim())) {
    return {
      tipo: 'ciphertext',
      valor: {
        formato: 'iv:ciphertext_hex',
        ivPrefix: s.split(':')[0].slice(0, 8) + '…',
        tamanho: s.length
      }
    };
  }
  return { tipo: 'texto', valor: { preview: s.slice(0, 120), tamanho: s.length } };
}

const db = new DatabaseSync(dbPath, { readOnly: true });

const tefCols = db.prepare('PRAGMA table_info(tef_transacoes)').all().map((c) => c.name);
const tefSelect = [
  'id', 'venda_id', 'tipo', 'valor', 'status', 'provedor', 'codigo_transacao',
  'idempotency_key', 'nsu', 'autorizacao', 'criado_em', 'atualizado_em',
  'payload_retorno', 'payload_envio', 'financial_state', 'estado_financeiro'
].filter((c) => tefCols.includes(c));
const tef = tefSelect.length
  ? db.prepare(`SELECT ${tefSelect.join(', ')} FROM tef_transacoes WHERE id = 13`).get()
  : null;

const vendaCols = db.prepare('PRAGMA table_info(vendas)').all().map((c) => c.name);
const vendaSelect = [
  'id', 'status', 'total', 'forma_pagamento', 'created_at', 'updated_at',
  'criado_em', 'atualizado_em', 'cliente_id', 'origem'
].filter((c) => vendaCols.includes(c));
const venda = vendaSelect.length
  ? db.prepare(`SELECT ${vendaSelect.join(', ')} FROM vendas WHERE id = 83`).get()
  : null;

let logsLinhas = [];
try {
  const tabelas = db.prepare(
    `SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'tef%'`
  ).all().map((r) => r.name);
  const tabelaLog = tabelas.find((n) => /log/i.test(n)) || null;
  if (tabelaLog) {
    const cols = db.prepare(`PRAGMA table_info(${tabelaLog})`).all().map((c) => c.name);
    const colTx = cols.find((c) => /transacao/i.test(c)) || null;
    const colTipo = cols.find((c) => /tipo|evento|codigo/i.test(c)) || 'tipo';
    const colMsg = cols.find((c) => /mensagem|message|detalhe|payload/i.test(c)) || null;
    const colEm = cols.find((c) => /criado|created|em/i.test(c)) || null;
    if (colTx) {
      const select = ['id', colTx, colTipo, colMsg, colEm].filter(Boolean);
      logsLinhas = db.prepare(
        `SELECT ${select.join(', ')} FROM ${tabelaLog} WHERE ${colTx} = 13 ORDER BY id ASC LIMIT 200`
      ).all().map((l) => ({
        id: l.id,
        tipo: l[colTipo],
        mensagem: l[colMsg],
        criado_em: colEm ? l[colEm] : null
      }));
    } else {
      logsLinhas = [{ erro: `tabela ${tabelaLog} sem coluna de transação` }];
    }
  } else {
    logsLinhas = [{ erro: 'nenhuma tabela tef_*log* encontrada' }];
  }
} catch (error) {
  logsLinhas = [{ erro: String(error.message || error) }];
}

const outrasPendentesMesmaVenda = db.prepare(`
  SELECT id, status, valor, nsu, autorizacao, criado_em, atualizado_em
  FROM tef_transacoes WHERE venda_id = 83 ORDER BY id
`).all();

db.close();

const obs = tailLines(obsPath);
const obsHits = obs.lines.filter((l) =>
  /"transactionId":"13"|TX_START|TX_CONTINUE|pinpad_ack|bloqueado|PERSISTENCIA|UNKNOWN|14:58|DISPLAY|COLETA/i.test(l)
).slice(-80).map(redigir);

const vsp = tailLines(vspagueLog);
const vspHits = vsp.lines.filter((l) => {
  if (!/2026-12-01 11:5[7-9]|2026-12-01 12:0/.test(l)) return false;
  return /839aab6c|cart[aã]o|GCR|CKE|78|RETIRE|cancelad|VISA|ELECTRON|Processando|ERROR|Configura|NTM|GOC|CARTAO REMOVIDO|NSU|autoriz/i.test(l);
}).slice(-160).map(redigir);

// Evidência financeira real (não confundir com statusCode PinPad '000').
const aprovacaoHints = vspHits.filter((l) =>
  /aprovad|transacao_nsu\s*=|transacao_autorizacao\s*=|NSU\s*[:=]\s*\d+|autoriza[cç][aã]o\s*[:=]\s*[A-Z0-9]{4,}|CONFIRMED_SUCCESS|codigoDestaxa.:.00/i.test(l)
  && !/cancelad|RETIRE|78|ERROR|removid|statusCode='000'|coletaRetorno:0/i.test(l)
);

const retorno78 = vspHits.filter((l) => /coletaTransacaoResposta:78|\b78\b|cancelada pela Aplica/i.test(l));

const payload = tentarParsePayload(tef?.payload_retorno);
const payloadEnvio = tentarParsePayload(tef?.payload_envio);

const continuidade = payload.tipo === 'json'
  ? (payload.valor?.continuidade || null)
  : null;

const report = {
  geradoEm: new Date().toISOString(),
  sprint: 'TEF-18',
  modo: 'READ_ONLY',
  restricoesObservadas: [
    'Sem CRT/TX_START/TX_CONTINUE/TX_FINALIZE',
    'Sem PinPad/NativeHost pagamento',
    'Sem alteração TEF-13/venda83',
    'Sem liberar venda para nova cobrança',
    'Sem fiscal/SEFAZ/commit'
  ],
  tef13: tef ? {
    id: tef.id,
    venda_id: tef.venda_id,
    tipo: tef.tipo,
    valor: tef.valor,
    status: tef.status,
    provedor: tef.provedor,
    codigo_transacao: tef.codigo_transacao,
    idempotency_key_presente: Boolean(tef.idempotency_key),
    idempotency_key_tamanho: tef.idempotency_key ? String(tef.idempotency_key).length : 0,
    idempotency_key_prefixo: tef.idempotency_key
      ? String(tef.idempotency_key).slice(0, 12) + '…'
      : null,
    nsu: tef.nsu,
    autorizacao: tef.autorizacao,
    criado_em: tef.criado_em,
    atualizado_em: tef.atualizado_em,
    payload_retorno: payload,
    payload_envio: payloadEnvio,
    continuidade_visivel: continuidade
  } : null,
  venda83: venda || null,
  tefsDaVenda83: outrasPendentesMesmaVenda,
  tefLogs13: Array.isArray(logsLinhas)
    ? logsLinhas.map((l) => ({
      id: l.id,
      tipo: l.tipo,
      mensagem: redigir(l.mensagem || '').slice(0, 240),
      criado_em: l.criado_em
    }))
    : logsLinhas,
  correlacao: {
    observabilidade: {
      arquivo: obs.ok ? obsPath : null,
      hits: obsHits.length,
      trechos: obsHits.slice(-40)
    },
    vspague: {
      arquivo: vsp.ok ? vspagueLog : null,
      hits: vspHits.length,
      retorno78,
      hintsAprovacaoOuNsu: aprovacaoHints.slice(0, 30),
      trechosRelevantes: vspHits.filter((l) =>
        /Cart[aã]o lido|Processando|ERROR|RETIRE|78|cancelad|CARTAO REMOVIDO|VISA|Configura Transacao/i.test(l)
      ).slice(0, 40)
    }
  },
  avaliacaoPreliminar: {
    nsuCds: tef?.nsu ?? null,
    autorizacaoCds: tef?.autorizacao ?? null,
    statusCds: tef?.status ?? null,
    vendaStatus: venda?.status ?? null,
    retorno78ObservadoNoClient: retorno78.length > 0,
    evidenciaAprovacaoNoClientVisivel: aprovacaoHints.length > 0,
    nota: 'Retorno 78 no Client NÃO prova ausência de cobrança no adquirente/Destaxa. Reconciliação oficial pendente de autorização.'
  }
};

const outPath = path.join(outDir, 'DIAG-TEF13-READONLY.json');
fs.writeFileSync(outPath, JSON.stringify(report, null, 2), 'utf8');
console.log(JSON.stringify({
  out: outPath,
  tef13: report.tef13 && {
    id: report.tef13.id,
    status: report.tef13.status,
    nsu: report.tef13.nsu,
    autorizacao: report.tef13.autorizacao,
    idempotency_key_presente: report.tef13.idempotency_key_presente
  },
  venda83: report.venda83 && { id: report.venda83.id, status: report.venda83.status },
  retorno78: report.avaliacaoPreliminar.retorno78ObservadoNoClient,
  hintsAprovacao: report.avaliacaoPreliminar.evidenciaAprovacaoNoClientVisivel
}, null, 2));
