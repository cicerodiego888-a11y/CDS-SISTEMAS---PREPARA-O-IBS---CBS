'use strict';

/**
 * DESTAXA-TESTES-06 Gate A — relatório real de ops externas (READ-ONLY).
 * Usa construirRelatorioOperacoesExternas; tenta descriptografar se chave existir.
 * NÃO inicia Host; NÃO escreve no banco.
 */

process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';
delete process.env.CDS_TEST_ISOLAR_BANCO;

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const {
  construirRelatorioOperacoesExternas,
  OPERATION_BY_EVENT
} = require('../../../../backend/services/tef/tefExternalOperationRecovery');

const OUT_DIR = __dirname;
const DB_PATH = path.join('C:/ProgramData/MercantilFiscal/dados', 'mercadao.db');

function tentarCrypto() {
  try {
    return require('../../../../backend/services/crypto/cryptoService');
  } catch (error) {
    return { __error: error.message };
  }
}

function main() {
  const cryptoService = tentarCrypto();
  const chavePresente = Boolean(process.env.TEF_ENCRYPTION_KEY
    && /^[a-f0-9]{64}$/i.test(process.env.TEF_ENCRYPTION_KEY));

  const db = new DatabaseSync(DB_PATH, { readOnly: true });
  let out;
  try {
    const rows = db.prepare(`
      SELECT id, status, provedor, tipo, venda_id, reversao_executada, payload_retorno
      FROM tef_transacoes
      ORDER BY id ASC
    `).all();

    const decryptStats = { ok: 0, falha: 0, vazio: 0, semCrypto: 0 };
    const transacoes = rows.map((row) => {
      if (!row.payload_retorno) {
        decryptStats.vazio += 1;
        return { ...row, payload_retorno: null };
      }
      if (cryptoService.__error || typeof cryptoService.descriptografarObjeto !== 'function') {
        decryptStats.semCrypto += 1;
        return {
          ...row,
          payload_retorno: null,
          _payloadError: 'CRYPTO_SERVICE_UNAVAILABLE_IN_DIAGNOSTIC_PROCESS'
        };
      }
      if (!chavePresente) {
        decryptStats.falha += 1;
        return {
          ...row,
          payload_retorno: null,
          _payloadError: 'TEF_ENCRYPTION_KEY_AUSENTE_NO_PROCESSO_DIAGNOSTICO'
        };
      }
      try {
        const obj = cryptoService.descriptografarObjeto(row.payload_retorno);
        decryptStats.ok += 1;
        return { ...row, payload_retorno: obj };
      } catch (error) {
        decryptStats.falha += 1;
        return {
          ...row,
          payload_retorno: null,
          _payloadError: error.code || error.message || 'TEF_CRYPTO_ERROR'
        };
      }
    });

    const tipos = Object.keys(OPERATION_BY_EVENT);
    const placeholders = tipos.map(() => '?').join(', ');
    const eventos = db.prepare(`
      SELECT id, transacao_id, tipo, payload, criado_em
      FROM tef_logs
      WHERE tipo IN (${placeholders})
      ORDER BY id ASC
    `).all(...tipos);

    const report = construirRelatorioOperacoesExternas(transacoes, eventos);

    const resumir = (arr) => (arr || []).map((item) => ({
      tipo: item.tipo,
      transacaoId: item.transacaoId,
      status: item.status,
      operacao: item.operacao || null,
      estado: item.estado || null,
      codigo: item.codigo || null,
      inconclusiva: item.inconclusiva === true,
      bloqueiaNovasAutorizacoes: item.bloqueiaNovasAutorizacoes === true,
      mensagem: item.mensagem ? String(item.mensagem).slice(0, 120) : null
    }));

    const idsBloqueio = [...new Set(
      (report.pendencias || [])
        .filter((p) => p.bloqueiaNovasAutorizacoes === true || p.inconclusiva === true)
        .map((p) => String(p.transacaoId || '__GLOBAL__'))
    )];

    out = {
      geradoEm: new Date().toISOString(),
      sprint: 'DESTAXA-TESTES-06',
      etapa: 'GATE_A_EXTERNAS',
      readOnly: true,
      chavePresenteNoProcesso: chavePresente,
      cryptoDisponivel: !cryptoService.__error,
      decryptStats,
      contagens: {
        marcadores: report.marcadores.length,
        legados: report.legados.length,
        inconsistencias: report.inconsistencias.length,
        pendencias: report.pendencias.length
      },
      idsQueBloqueariamBootstrap: idsBloqueio,
      tef19NoRelatorio: (report.pendencias || []).filter((p) => String(p.transacaoId) === '19'),
      tef20NoRelatorio: (report.pendencias || []).filter((p) => String(p.transacaoId) === '20'),
      pendencias: resumir(report.pendencias),
      inconsistencias: resumir(report.inconsistencias),
      legadosInconclusivos: resumir((report.legados || []).filter((l) => l.inconclusiva)),
      nota: chavePresente
        ? 'Relatório com tentativa real de descriptografia neste processo.'
        : 'Sem TEF_ENCRYPTION_KEY neste processo: payloads cifrados viram inconsistência fail-closed (bloqueia). Validação definitiva exige Gate C (Electron/safeStorage).'
    };

    fs.writeFileSync(
      path.join(OUT_DIR, 'EVIDENCIA-GATE-A-EXTERNAS.json'),
      JSON.stringify(out, null, 2),
      'utf8'
    );
    console.log(JSON.stringify(out, null, 2));
  } finally {
    db.close();
  }
}

main();
