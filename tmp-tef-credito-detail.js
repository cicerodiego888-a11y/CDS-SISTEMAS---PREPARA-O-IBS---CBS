'use strict';

const sqlite3 = require('sqlite3');
const path = require('path');
const fs = require('fs');

const DB = 'C:\\ProgramData\\MercantilFiscal\\dados\\mercadao.db';
const TEF_ID = 17;
const VENDA_ID = 97;

function all(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || [])));
  });
}

function get(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row || null)));
  });
}

function tryParseJson(v) {
  if (v == null) return null;
  if (typeof v === 'object') return v;
  const s = String(v);
  try { return JSON.parse(s); } catch (_) { return s; }
}

(async () => {
  const db = new sqlite3.Database(DB, sqlite3.OPEN_READONLY);
  const venda = await get(db, 'SELECT * FROM vendas WHERE id = ?', [VENDA_ID]);
  const tef = await get(db, 'SELECT * FROM tef_transacoes WHERE id = ?', [TEF_ID]);
  const logs = await all(db, 'SELECT * FROM tef_logs WHERE transacao_id = ? ORDER BY id', [TEF_ID]);
  const pagamentos = await all(db, 'SELECT * FROM venda_pagamentos WHERE venda_id = ?', [VENDA_ID]);
  const operacoes = await all(
    db,
    `SELECT name FROM sqlite_master WHERE type='table' AND name='tef_operacoes'`
  ).then(async (t) => {
    if (!t.length) return [];
    return all(db, 'SELECT * FROM tef_operacoes WHERE transacao_id = ? OR venda_id = ? ORDER BY id DESC LIMIT 20', [TEF_ID, VENDA_ID]).catch(() => []);
  });

  const logsDetalhe = logs.map((l) => ({
    id: l.id,
    tipo: l.tipo,
    mensagem: l.mensagem,
    criado_em: l.criado_em,
    payload: tryParseJson(l.payload)
  }));

  // Campos chave da venda
  const vendaResumo = {
    id: venda.id,
    status: venda.status,
    status_pagamento: venda.status_pagamento,
    status_venda: venda.status_venda,
    forma_pagamento: venda.forma_pagamento,
    total: venda.total,
    valor_recebido: venda.valor_recebido,
    tef_transacao_id: venda.tef_transacao_id,
    cancelada: venda.cancelada,
    created_at: venda.created_at,
    terminal_id: venda.terminal_id,
    operador_id: venda.operador_id,
    caixa_id: venda.caixa_id
  };

  const tefResumo = {
    id: tef.id,
    venda_id: tef.venda_id,
    tipo: tef.tipo,
    valor: tef.valor,
    parcelas: tef.parcelas,
    status: tef.status,
    provedor: tef.provedor,
    adquirente: tef.adquirente,
    bandeira: tef.bandeira,
    nsu: tef.nsu,
    autorizacao: tef.autorizacao,
    codigo_transacao: tef.codigo_transacao,
    codigo_resposta: tef.codigo_resposta,
    mensagem_resposta: tef.mensagem_resposta,
    idempotency_key: tef.idempotency_key,
    criado_em: tef.criado_em,
    atualizado_em: tef.atualizado_em,
    payload_len: tef.payload_retorno ? String(tef.payload_retorno).length : 0,
    payload_parece_cifrado: String(tef.payload_retorno || '').includes(':')
  };

  // Extrair ciclo CRT do log
  const ciclo = logsDetalhe.find((l) => l.tipo === 'CICLO_CRT');
  const erroInc = logsDetalhe.find((l) => l.tipo === 'ERRO_FINANCEIRO_INCONCLUSIVO');
  const falha99 = logsDetalhe.find((l) => l.tipo === 'CICLO_CRT_SOLICITACAO_99_PERSISTENCIA_FALHOU');
  const mrt39 = logsDetalhe.filter((l) => String(l.tipo || '').startsWith('MRT39'));

  db.close();

  const out = {
    identificacao: { venda_id: VENDA_ID, tef_id: TEF_ID },
    venda: vendaResumo,
    tef: tefResumo,
    venda_pagamentos: pagamentos,
    operacoes,
    timeline: logsDetalhe.map((l) => ({
      id: l.id,
      tipo: l.tipo,
      mensagem: l.mensagem,
      criado_em: l.criado_em,
      payloadResumo: (() => {
        const p = l.payload;
        if (!p || typeof p !== 'object') return p;
        if (l.tipo === 'CICLO_CRT') {
          return {
            passos: (p.passos || []).map((x) => ({
              passo: x.passo,
              em: x.em,
              operacao: x.operacao,
              n: x.n,
              tipoAcao: x.tipoAcao,
              codigoDestaxa: x.codigoDestaxa,
              requerContinuacao: x.requerContinuacao,
              sucesso: x.sucesso,
              chave: x.chave || x.campo || null,
              mensagem: x.mensagem || x.texto || null
            })),
            resultadoFinal: p.resultadoFinal || p.resultado || p.statusFinal || null,
            codigo: p.codigo || null,
            mensagem: p.mensagem || null
          };
        }
        return p;
      })()
    })),
    pontosCriticos: {
      mrt39,
      falha99,
      erroInconclusivo: erroInc,
      cicloPassos: ciclo && ciclo.payload && ciclo.payload.passos
    }
  };

  fs.writeFileSync(
    path.join(__dirname, 'tmp-tef-credito-detail-out.json'),
    JSON.stringify(out, null, 2),
    'utf8'
  );
  console.log(JSON.stringify(out, null, 2));
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
