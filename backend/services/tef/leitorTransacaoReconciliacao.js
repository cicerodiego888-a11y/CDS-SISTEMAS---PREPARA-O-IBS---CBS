'use strict';

const repository = require('./tefRepository');

function obterTransacao(id) {
  return new Promise((resolve, reject) => {
    repository.obterTransacaoPorId(id, (err, row) => {
      if (err) reject(err);
      else resolve(row || null);
    });
  });
}

function empresaDaVenda(vendaId) {
  return new Promise((resolve) => {
    let db;
    try {
      db = require('../../database');
    } catch (_) {
      resolve(null);
      return;
    }
    db.get('SELECT empresa_id FROM vendas WHERE id = ?', [vendaId], (err, row) => {
      resolve(!err && row && row.empresa_id != null ? row.empresa_id : null);
    });
  });
}

async function leitorTransacaoParaReconciliacao(transacaoId) {
  const linha = await obterTransacao(transacaoId);
  if (!linha) return null;
  let empresaId = linha.empresa_id != null ? linha.empresa_id : null;
  if (empresaId == null && linha.venda_id != null) {
    empresaId = await empresaDaVenda(linha.venda_id);
  }
  return { ...linha, empresa_id: empresaId };
}

module.exports = {
  leitorTransacaoParaReconciliacao
};
