'use strict';

/**
 * Cancela NFC-e #9 (venda #30) após devolução PIX Destaxa já confirmada.
 * Também grava reversao_executada=1 na TEF #14 (libera cancelamento no ERP).
 */
const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3').verbose();

const ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const DB = 'C:\\ProgramData\\MercantilFiscal\\dados\\mercadao.db';
const OUT = path.join(__dirname, 'EVIDENCIA-NFCE-9-CANCELADA.json');
const NFCE_ID = 9;
const VENDA_ID = 30;
const TEF_ID = 14;
const JUSTIFICATIVA =
  'Cancelamento homologacao apos devolucao PIX TEF Destaxa venda 30 TEF 14 NSU 27111.';

process.env.DB_DIR = path.dirname(DB);

function openDb(mode) {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(DB, mode, (err) => (err ? reject(err) : resolve(db)));
  });
}
function getAsync(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row || null)));
  });
}
function runAsync(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function onRun(err) {
      if (err) reject(err);
      else resolve({ changes: this.changes });
    });
  });
}
function allAsync(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])));
  });
}
function closeAsync(db) {
  return new Promise((resolve, reject) => {
    db.close((err) => (err ? reject(err) : resolve()));
  });
}

async function loadFiscalConfigLite(db) {
  const keys = [
    'fiscal_ambiente', 'fiscal_uf_sigla', 'fiscal_codigo_uf', 'fiscal_serie',
    'fiscal_certificado_path', 'fiscal_certificado_senha', 'cnpj', 'nome_empresa',
    'fiscal_ie', 'fiscal_ws_autorizacao_producao', 'fiscal_ws_retorno_producao',
    'fiscal_ws_status_producao', 'fiscal_csc_qrcode_url_producao',
    'fiscal_consulta_chave_url_producao', 'fiscal_token_csc', 'fiscal_id_csc',
    'fiscal_municipio_codigo'
  ];
  const ph = keys.map(() => '?').join(',');
  const rows = await allAsync(
    db,
    `SELECT chave, valor FROM configuracoes WHERE chave IN (${ph})`,
    keys
  );
  const cfg = {};
  for (const r of rows) cfg[r.chave] = r.valor;
  return {
    ambiente: Number(cfg.fiscal_ambiente || 1),
    uf: cfg.fiscal_uf_sigla || 'CE',
    codigoUf: String(cfg.fiscal_codigo_uf || '23'),
    serie: Number(cfg.fiscal_serie || 1),
    certificadoPath: cfg.fiscal_certificado_path || '',
    certificadoSenha: cfg.fiscal_certificado_senha || '',
    cnpj: cfg.cnpj || '',
    nomeEmpresa: cfg.nome_empresa || '',
    ie: cfg.fiscal_ie || '',
    tokenCSC: cfg.fiscal_token_csc || '',
    idCSC: cfg.fiscal_id_csc || '',
    municipioCodigo: String(cfg.fiscal_municipio_codigo || '2307304'),
    urls: {
      autorizacao: cfg.fiscal_ws_autorizacao_producao || '',
      retorno: cfg.fiscal_ws_retorno_producao || '',
      status: cfg.fiscal_ws_status_producao || '',
      consultaQr: cfg.fiscal_csc_qrcode_url_producao || '',
      consultaChave: cfg.fiscal_consulta_chave_url_producao || ''
    }
  };
}

function extrairTag(xml, tag) {
  const m = String(xml || '').match(new RegExp(`<${tag}>([^<]*)</${tag}>`, 'i'));
  return m ? m[1] : null;
}

function extrairCancelamento(xml) {
  const texto = String(xml || '');
  const lotes = [...texto.matchAll(/<retEnvEvento[\s\S]*?<\/retEnvEvento>/gi)];
  const retornoAtual = lotes.length ? lotes[lotes.length - 1][0] : texto;
  const eventos = [...retornoAtual.matchAll(/<retEvento[\s\S]*?<\/retEvento>/gi)];
  const bloco = eventos.length ? eventos[eventos.length - 1][0] : retornoAtual;
  return {
    cStatLote: extrairTag(retornoAtual, 'cStat'),
    cStatEvento: extrairTag(bloco, 'cStat'),
    xMotivoEvento: extrairTag(bloco, 'xMotivo'),
    protocoloCancelamento: extrairTag(bloco, 'nProt'),
    dataCancelamento: extrairTag(bloco, 'dhRegEvento')
  };
}

(async () => {
  const evidencia = {
    registradoEm: new Date().toISOString(),
    escopo: 'cancelar NFC-e #9 apos devolucao PIX venda 30',
    ok: false
  };

  const db = await openDb(sqlite3.OPEN_READWRITE);
  try {
    // 1) Persistir estorno confirmado na TEF (libera gate do ERP)
    await runAsync(
      db,
      `UPDATE tef_transacoes
       SET reversao_executada = 1,
           reversao_motivo = ?,
           reversao_data = datetime('now'),
           atualizado_em = datetime('now')
       WHERE id = ?`,
      ['Devolução PIX TEF-28 confirmada (homologação venda 30)', TEF_ID]
    );
    evidencia.tefMarcada = await getAsync(
      db,
      `SELECT id, status, nsu, reversao_executada, reversao_motivo FROM tef_transacoes WHERE id = ?`,
      [TEF_ID]
    );

    const nota = await getAsync(db, 'SELECT * FROM nfce_notas WHERE id = ?', [NFCE_ID]);
    evidencia.notaAntes = {
      id: nota && nota.id,
      venda_id: nota && nota.venda_id,
      numero: nota && nota.numero,
      status: nota && nota.status,
      chave: nota && nota.chave_acesso
    };
    if (!nota || Number(nota.venda_id) !== VENDA_ID) {
      throw new Error('NFC-e 9 nao vinculada a venda 30');
    }

    const st = String(nota.status || '');
    if (st === 'cancelada') {
      evidencia.ok = true;
      evidencia.skipped = true;
      evidencia.motivo = 'ja cancelada';
    } else {
      if (st !== 'cancelamento_em_andamento') {
        await runAsync(
          db,
          `UPDATE nfce_notas
           SET status = 'cancelamento_em_andamento',
               updated_at = datetime('now', 'localtime')
           WHERE id = ? AND status IN ('autorizada', 'cancelamento_rejeitado')`,
          [NFCE_ID]
        );
      }

      const config = await loadFiscalConfigLite(db);
      if (!config.certificadoSenha) throw new Error('Senha do certificado vazia');
      if (!fs.existsSync(config.certificadoPath)) {
        throw new Error(`PFX ausente: ${config.certificadoPath}`);
      }

      const cancelarNfce = require(path.join(ROOT, 'backend/services/fiscal/cancelarNfce'));
      let envio;
      try {
        envio = await cancelarNfce.cancelarNfcePorId(NFCE_ID, JUSTIFICATIVA, {
          db,
          cancelamentoClaimed: true,
          getFiscalConfig: async () => config
        });
      } catch (error) {
        await runAsync(
          db,
          `UPDATE nfce_notas
           SET status = 'cancelamento_desconhecido',
               updated_at = datetime('now', 'localtime')
           WHERE id = ? AND status = 'cancelamento_em_andamento'`,
          [NFCE_ID]
        ).catch(() => {});
        throw error;
      }

      const xml = typeof envio.sefaz === 'string' ? envio.sefaz : JSON.stringify(envio.sefaz);
      const dados = Object.assign({}, extrairCancelamento(xml));
      if (envio.confirmacaoCancelamento && envio.confirmacaoCancelamento.confirmado === true) {
        dados.cStatEvento = envio.confirmacaoCancelamento.cStat || dados.cStatEvento;
        dados.xMotivoEvento = envio.confirmacaoCancelamento.xMotivo || dados.xMotivoEvento;
        dados.protocoloCancelamento = envio.confirmacaoCancelamento.protocolo || dados.protocoloCancelamento;
      }
      const confirmado = ['135', '155'].includes(String(dados.cStatEvento || ''));
      const rejeicao = ['501', '631'].includes(String(dados.cStatEvento || ''));
      const novoStatus = confirmado ? 'cancelada' : (rejeicao ? 'autorizada' : 'cancelamento_desconhecido');
      await runAsync(
        db,
        `UPDATE nfce_notas
         SET status = ?,
             updated_at = datetime('now', 'localtime')
         WHERE id = ?`,
        [novoStatus, NFCE_ID]
      );
      evidencia.cancelamento = { dados, novoStatus, confirmado };
      evidencia.ok = confirmado;
    }

    if (evidencia.ok) {
      try {
        await runAsync(db, `UPDATE vendas SET cancelada = 1 WHERE id = ?`, [VENDA_ID]);
      } catch (_) { /* ignore */ }
      try {
        await runAsync(
          db,
          `UPDATE vendas SET status = 'cancelada' WHERE id = ? AND status = 'concluida'`,
          [VENDA_ID]
        );
      } catch (_) { /* ignore */ }
    }

    evidencia.vendaDepois = await getAsync(
      db,
      `SELECT id, codigo, status, status_pagamento, cancelada, tef_transacao_id FROM vendas WHERE id = ?`,
      [VENDA_ID]
    );
    evidencia.tefDepois = await getAsync(
      db,
      `SELECT id, status, nsu, tipo, reversao_executada FROM tef_transacoes WHERE id = ?`,
      [TEF_ID]
    );
    evidencia.nfceDepois = await getAsync(
      db,
      `SELECT id, status, chave_acesso, protocolo FROM nfce_notas WHERE id = ?`,
      [NFCE_ID]
    );
  } finally {
    await closeAsync(db);
  }

  fs.writeFileSync(OUT, `${JSON.stringify(evidencia, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({
    ok: evidencia.ok,
    nfce: evidencia.nfceDepois,
    venda: evidencia.vendaDepois,
    tef: evidencia.tefDepois,
    cancelamento: evidencia.cancelamento || null
  }, null, 2));
  process.exit(evidencia.ok ? 0 : 3);
})().catch((err) => {
  console.error(err);
  fs.writeFileSync(OUT, `${JSON.stringify({ ok: false, error: err.message }, null, 2)}\n`);
  process.exit(1);
});
