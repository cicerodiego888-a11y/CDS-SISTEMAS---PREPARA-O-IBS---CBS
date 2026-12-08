'use strict';

/**
 * DESTAXA-TESTES-05 — coleta READ-ONLY (sem Host/DLL/TX/permits/escrita).
 * node docs/homologacao/tef/DESTAXA-TESTES-05/coletar-evidencias-ro.js
 */

process.env.DESTAXA_REAL_TRANSACTION_ENABLED = '0';
delete process.env.CDS_TEST_ISOLAR_BANCO;

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const OUT_DIR = __dirname;
const DB_PATH = path.join('C:/ProgramData/MercantilFiscal/dados', 'mercadao.db');

function safeRequire(rel) {
  try {
    return require(rel);
  } catch (error) {
    return { __loadError: error.message, __code: error.code || null };
  }
}

function classificarChaveEnv() {
  const raw = process.env.TEF_ENCRYPTION_KEY;
  if (raw == null || String(raw).trim() === '') {
    return {
      presenteNoEnvDoProcesso: false,
      formatoHex64: false,
      codigo: 'TEF_RECONCILIACAO_SEGREDO_AUSENTE_OU_INVALIDO',
      nota: 'Este processo de diagnóstico não carrega o env do Electron/CDS; ausência aqui ≠ ausência no runtime CDS.'
    };
  }
  const ok = /^[a-f0-9]{64}$/i.test(String(raw));
  const isDev = typeof raw === 'string' && raw.toLowerCase() === '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  return {
    presenteNoEnvDoProcesso: true,
    formatoHex64: ok,
    chaveDevProibida: isDev,
    comprimento: String(raw).length,
    codigo: !ok
      ? 'TEF_RECONCILIACAO_SEGREDO_AUSENTE_OU_INVALIDO'
      : (isDev ? 'TEF_RECONCILIACAO_CHAVE_DEV_PROIBIDA' : 'OK_FORMATO')
  };
}

function tentarChaveViaModulo() {
  const evidence = safeRequire('../../../../backend/services/tef/tefReconciliationEvidence');
  if (evidence.__loadError) {
    return { ok: false, fase: 'require', erro: evidence.__loadError };
  }
  try {
    const pub = evidence.obterChavePublica();
    return {
      ok: true,
      chavePublicaDerivavel: true,
      chavePublicaLen: typeof pub === 'string' ? pub.length : null,
      // não exportar a chave — só metadados
      fingerprintSha256Prefix: require('crypto')
        .createHash('sha256')
        .update(String(pub || ''))
        .digest('hex')
        .slice(0, 16)
    };
  } catch (error) {
    return {
      ok: false,
      fase: 'obterChavePublica',
      codigo: error.code || null,
      mensagem: error.message
    };
  }
}

function tentarDescriptografarPayloadsPendentesEAmostra(db) {
  const cryptoService = safeRequire('../../../../backend/services/cryptoService');
  if (cryptoService.__loadError || typeof cryptoService.descriptografarObjeto !== 'function') {
    return {
      ok: false,
      motivo: 'cryptoService indisponível neste processo',
      erro: cryptoService.__loadError || null
    };
  }

  const alvos = db.prepare(`
    SELECT id, status, length(coalesce(payload_retorno,'')) AS payload_len, payload_retorno
    FROM tef_transacoes
    WHERE id IN (20, 19, 17)
       OR status = 'pendente'
    ORDER BY id
  `).all();

  const resultados = [];
  for (const row of alvos) {
    const item = {
      id: row.id,
      status: row.status,
      payload_len: row.payload_len
    };
    if (!row.payload_retorno || row.payload_len === 0) {
      item.resultado = 'SEM_PAYLOAD';
      resultados.push(item);
      continue;
    }
    try {
      const obj = cryptoService.descriptografarObjeto(row.payload_retorno);
      item.resultado = 'OK';
      item.tipoObjeto = obj == null ? 'null' : typeof obj;
      item.chaves = obj && typeof obj === 'object' ? Object.keys(obj).slice(0, 12) : [];
      // não dumpar conteúdo financeiro
    } catch (error) {
      item.resultado = 'FALHA';
      item.codigo = error.code || null;
      item.mensagem = String(error.message || error).slice(0, 160);
    }
    resultados.push(item);
  }
  return { ok: true, resultados };
}

function main() {
  const db = new DatabaseSync(DB_PATH, { readOnly: true });
  let evidencia;
  try {
    const pendentes = db.prepare(`
      SELECT id, status, tipo, valor, venda_id, nsu, autorizacao, provedor,
             idempotency_key, codigo_transacao,
             length(coalesce(payload_retorno,'')) AS payload_len,
             criado_em, atualizado_em
      FROM tef_transacoes
      WHERE status = 'pendente'
      ORDER BY id
    `).all();

    const blockedIdentitiesDiagnostico = pendentes.map((linha) => ({
      transactionId: String(linha.id),
      operation_id: linha.codigo_transacao || null,
      idempotency_key: linha.idempotency_key || null,
      status: 'pendente',
      financialState: 'UNKNOWN'
    }));

    evidencia = {
      geradoEm: new Date().toISOString(),
      sprint: 'DESTAXA-TESTES-05',
      readOnly: true,
      hostIniciadoPorEstaColeta: false,
      dllChamada: false,
      dbPath: DB_PATH,
      pendentes,
      blockedIdentitiesDiagnostico,
      securityStateDiagnostico: blockedIdentitiesDiagnostico.length ? 'BLOCKED' : 'VALIDATED',
      porStatus: db.prepare(`
        SELECT status, COUNT(*) AS n FROM tef_transacoes GROUP BY status ORDER BY status
      `).all(),
      tef20: db.prepare(`
        SELECT id, status, tipo, venda_id, nsu, autorizacao, provedor,
               idempotency_key, codigo_transacao,
               length(coalesce(payload_retorno,'')) AS payload_len,
               substr(coalesce(mensagem_resposta,''),1,200) AS mensagem_resposta,
               criado_em, atualizado_em
        FROM tef_transacoes WHERE id = 20
      `).get(),
      inconclusivasCandidatas: db.prepare(`
        SELECT id, status, tipo, venda_id, nsu, autorizacao,
               idempotency_key, codigo_transacao, atualizado_em
        FROM tef_transacoes
        WHERE status IN ('pendente','processando','iniciada','aguardando')
           OR (status = 'aprovado' AND venda_id IS NULL)
        ORDER BY id
      `).all(),
      errosStatus: db.prepare(`
        SELECT id, status, tipo, venda_id, nsu, autorizacao, atualizado_em
        FROM tef_transacoes WHERE status = 'erro' ORDER BY id
      `).all(),
      pinpads: db.prepare(`
        SELECT id, fabricante, modelo, codigo, porta_com, habilitado, ativo, status, ultima_conexao
        FROM tef_pinpads ORDER BY id
      `).all(),
      logsRecentes: db.prepare(`
        SELECT id, transacao_id, tipo, substr(mensagem,1,140) AS mensagem, criado_em
        FROM tef_logs ORDER BY id DESC LIMIT 20
      `).all(),
      logsPorTipoRelevante: db.prepare(`
        SELECT tipo, COUNT(*) AS n
        FROM tef_logs
        WHERE tipo LIKE '%ERRO%'
           OR tipo LIKE '%RECONC%'
           OR tipo LIKE '%SEGREDO%'
           OR tipo LIKE '%CRYPTO%'
           OR tipo LIKE '%DESCRIPT%'
           OR tipo LIKE '%BOOTSTRAP%'
        GROUP BY tipo
        ORDER BY n DESC
      `).all(),
      logs20: db.prepare(`
        SELECT id, tipo, substr(mensagem,1,160) AS mensagem, criado_em
        FROM tef_logs WHERE transacao_id = 20 ORDER BY id
      `).all(),
      chaveEnvProcesso: classificarChaveEnv(),
      chaveModulo: tentarChaveViaModulo(),
      descriptografiaAmostra: tentarDescriptografarPayloadsPendentesEAmostra(db)
    };

    try {
      evidencia.configuracoesTef = db.prepare(`
        SELECT chave, substr(coalesce(valor,''),1,80) AS valor_head
        FROM configuracoes
        WHERE lower(chave) LIKE '%tef%'
           OR lower(chave) LIKE '%pinpad%'
           OR lower(chave) LIKE '%destaxa%'
        ORDER BY chave
      `).all();
    } catch (error) {
      evidencia.configuracoesTefErro = error.message;
    }
  } finally {
    db.close();
  }

  const outPath = path.join(OUT_DIR, 'EVIDENCIA-TEF-RO.json');
  fs.writeFileSync(outPath, JSON.stringify(evidencia, null, 2), 'utf8');
  console.log(JSON.stringify(evidencia, null, 2));
}

main();
