'use strict';

/**
 * Ciclo durável de uma aprovação TEF que ainda não tem venda.
 * Não cria item comercial e não autoriza outra cobrança.
 */

const ESTADOS_CICLO = Object.freeze({
  APROVACAO_PENDENTE_DE_VENDA: 'APROVACAO_PENDENTE_DE_VENDA',
  VENDA_VINCULADA: 'VENDA_VINCULADA',
  QUARENTENA_LIBERADA: 'QUARENTENA_LIBERADA'
});

function reconciliada(registro = {}) {
  return registro.reconciliada === true
    || registro.reconciliacaoConcluida === true
    || (String(registro.status || '').toLowerCase() === 'aprovado'
      && registro.payload_retorno?.reconciliacao?.financialState === 'CONFIRMED_SUCCESS');
}

function mesmoValor(a, b) {
  return Math.round(Number(a || 0) * 100) === Math.round(Number(b || 0) * 100);
}

function identidadeCompativel(registro = {}, comercial = {}) {
  if (comercial.nsu != null && String(comercial.nsu) !== String(registro.nsu || '')) return false;
  if (comercial.autorizacao != null && String(comercial.autorizacao) !== String(registro.autorizacao || '')) return false;
  if (comercial.idempotency_key != null && String(comercial.idempotency_key) !== String(registro.idempotency_key || '')) return false;
  if (comercial.empresa_id != null && registro.empresa_id != null
    && String(comercial.empresa_id) !== String(registro.empresa_id)) return false;
  if (comercial.unidade_id != null && registro.unidade_id != null
    && String(comercial.unidade_id) !== String(registro.unidade_id)) return false;
  return mesmoValor(registro.valor, comercial.valor == null ? registro.valor : comercial.valor);
}

function classificarAprovacao(registro = {}) {
  if (registro.quarentenaLiberada === true && registro.venda_id != null) {
    return { estado: ESTADOS_CICLO.QUARENTENA_LIBERADA, novaCobranca: false };
  }
  if (registro.venda_id != null && String(registro.status || '').toLowerCase() === 'aprovado') {
    return { estado: ESTADOS_CICLO.VENDA_VINCULADA, novaCobranca: false };
  }
  if (String(registro.status || '').toLowerCase() === 'aprovado' || registro.financialState === 'CONFIRMED_SUCCESS') {
    return { estado: ESTADOS_CICLO.APROVACAO_PENDENTE_DE_VENDA, novaCobranca: false, reconciliada: reconciliada(registro) };
  }
  return { estado: 'UNKNOWN', novaCobranca: false };
}

function avaliarRetomada(registro = {}, comercial = {}) {
  const classe = classificarAprovacao(registro);
  const itens = Array.isArray(comercial.itens) ? comercial.itens : [];
  if (classe.estado !== ESTADOS_CICLO.APROVACAO_PENDENTE_DE_VENDA && classe.estado !== ESTADOS_CICLO.VENDA_VINCULADA) {
    return { ...classe, reutilizar: false, criarVenda: false, erro: 'A transação não está aprovada para fechamento' };
  }
  if (!reconciliada(registro) && registro.venda_id == null) {
    return {
      estado: ESTADOS_CICLO.APROVACAO_PENDENTE_DE_VENDA,
      novaCobranca: false,
      reutilizar: false,
      criarVenda: false,
      erro: 'A aprovação ainda não tem reconciliação confirmada'
    };
  }
  if (!identidadeCompativel(registro, comercial)) {
    return {
      estado: ESTADOS_CICLO.APROVACAO_PENDENTE_DE_VENDA,
      novaCobranca: false,
      reutilizar: false,
      criarVenda: false,
      erro: 'Valor ou identidade comercial não confere com a TEF aprovada'
    };
  }
  if (registro.venda_id != null) {
    return {
      estado: ESTADOS_CICLO.VENDA_VINCULADA,
      novaCobranca: false,
      reutilizar: true,
      criarVenda: false,
      vendaId: registro.venda_id,
      somenteVinculo: false
    };
  }
  if (itens.length === 0) {
    return {
      estado: ESTADOS_CICLO.APROVACAO_PENDENTE_DE_VENDA,
      novaCobranca: false,
      reutilizar: false,
      criarVenda: false,
      exigeConfirmacaoOperador: true,
      erro: 'Não há itens comerciais recuperáveis; a venda fica pendente de confirmação do operador'
    };
  }
  return {
    estado: ESTADOS_CICLO.APROVACAO_PENDENTE_DE_VENDA,
    novaCobranca: false,
    reutilizar: true,
    criarVenda: comercial.vendaId == null,
    somenteVinculo: comercial.vendaId != null
  };
}

function outraPendenciaAtiva(outras = [], transacaoId) {
  return (outras || []).some((item) => {
    if (String(item.id) === String(transacaoId)) return false;
    const status = String(item.status || '').toLowerCase();
    const financeiro = String(item.financialState || '');
    if (status === 'pendente' || financeiro === 'UNKNOWN' || financeiro === 'PENDING') return true;
    return status === 'aprovado' && (item.venda_id == null || item.venda_id === '');
  });
}

function decidirLiberacaoQuarentena(registro = {}, outras = [], venda = null) {
  if (registro.quarentenaLiberada === true && registro.venda_id != null && reconciliada(registro)) {
    return { ok: true, liberado: true, idempotente: true, estado: ESTADOS_CICLO.QUARENTENA_LIBERADA };
  }
  const motivos = [];
  if (String(registro.status || '').toLowerCase() !== 'aprovado') motivos.push('nao_aprovada');
  if (!reconciliada(registro)) motivos.push('sem_reconciliacao');
  if (registro.venda_id == null || registro.venda_id === '') motivos.push('sem_venda');
  if (venda && (!mesmoValor(venda.total, registro.valor) || (venda.tef_transacao_id != null && Number(venda.tef_transacao_id) !== Number(registro.id)))) {
    motivos.push('identidade');
  }
  if (outraPendenciaAtiva(outras, registro.id)) motivos.push('outra_pendencia');
  if (motivos.length) {
    return { ok: false, liberado: false, motivos, estado: ESTADOS_CICLO.APROVACAO_PENDENTE_DE_VENDA };
  }
  return { ok: true, liberado: true, idempotente: false, estado: ESTADOS_CICLO.QUARENTENA_LIBERADA };
}

function concluirNoBanco(db, registro, comercial) {
  const avaliacao = avaliarRetomada(registro, comercial);
  if (!avaliacao.reutilizar) {
    const error = new Error(avaliacao.erro || 'Retomada recusada');
    error.code = 'TEF_RETOMADA_RECUSADA';
    error.avaliacao = avaliacao;
    throw error;
  }
  if (registro.venda_id != null) {
    return {
      vendaId: Number(registro.venda_id),
      novaCobranca: false,
      idempotente: true,
      estado: ESTADOS_CICLO.VENDA_VINCULADA
    };
  }
  if (comercial.idempotencyVenda) {
    const existente = db.prepare('SELECT id, tef_transacao_id FROM vendas WHERE idempotency_key = ?').get(comercial.idempotencyVenda);
    if (existente && (existente.tef_transacao_id == null || Number(existente.tef_transacao_id) === Number(registro.id))) {
      comercial = { ...comercial, vendaId: Number(existente.id) };
    }
  }
  const antes = db.prepare('SELECT status, venda_id, nsu, autorizacao FROM tef_transacoes WHERE id = ?').get(registro.id);
  db.exec('BEGIN');
  try {
    let vendaId = comercial.vendaId || null;
    if (vendaId == null) {
      const insert = db.prepare(`
        INSERT INTO vendas (total, status, tef_transacao_id, empresa_id, unidade_id, idempotency_key)
        VALUES (?, 'concluida', ?, ?, ?, ?)
      `);
      const info = insert.run(
        registro.valor,
        registro.id,
        comercial.empresa_id || null,
        comercial.unidade_id || null,
        comercial.idempotencyVenda || null
      );
      vendaId = Number(info.lastInsertRowid);
      const itemStmt = db.prepare(`
        INSERT INTO vendas_itens (venda_id, produto_id, quantidade, preco) VALUES (?, ?, ?, ?)
      `);
      for (const item of comercial.itens) {
        itemStmt.run(vendaId, item.produto_id, item.quantidade, item.preco);
      }
    } else {
      const venda = db.prepare('SELECT id, total, tef_transacao_id FROM vendas WHERE id = ?').get(vendaId);
      if (!venda) throw new Error('Venda informada não existe');
      if (!mesmoValor(venda.total, registro.valor)) throw new Error('Total da venda existente diverge da TEF');
      if (venda.tef_transacao_id != null && Number(venda.tef_transacao_id) !== Number(registro.id)) {
        throw new Error('A venda já está vinculada a outra TEF');
      }
      db.prepare('UPDATE vendas SET tef_transacao_id = ? WHERE id = ? AND (tef_transacao_id IS NULL OR tef_transacao_id = ?)')
        .run(registro.id, vendaId, registro.id);
    }
    const upd = db.prepare(`
      UPDATE tef_transacoes
      SET venda_id = ?
      WHERE id = ? AND status = 'aprovado' AND (venda_id IS NULL OR venda_id = ?)
    `).run(vendaId, registro.id, vendaId);
    if (Number(upd.changes) !== 1) throw new Error('Vínculo TEF não gravou a linha esperada');
    db.prepare('INSERT INTO tef_auditoria_ciclo (transacao_id, evento, detalhe) VALUES (?, ?, ?)')
      .run(registro.id, 'VENDA_VINCULADA', String(vendaId));
    if (comercial.falharVinculo === true) throw new Error('Falha simulada no vínculo');
    db.exec('COMMIT');
    return { vendaId, novaCobranca: false, estado: ESTADOS_CICLO.VENDA_VINCULADA };
  } catch (error) {
    db.exec('ROLLBACK');
    const depois = db.prepare('SELECT status, venda_id, nsu, autorizacao FROM tef_transacoes WHERE id = ?').get(registro.id);
    if (depois.status !== antes.status || depois.nsu !== antes.nsu || depois.autorizacao !== antes.autorizacao) {
      throw new Error('A falha alterou a aprovação TEF');
    }
    throw error;
  }
}

function liberarNoBanco(db, registro, outras = []) {
  const venda = registro.venda_id == null
    ? null
    : db.prepare('SELECT id, total, tef_transacao_id FROM vendas WHERE id = ?').get(registro.venda_id);
  const decisao = decidirLiberacaoQuarentena(registro, outras, venda);
  if (!decisao.ok) {
    const error = new Error('Liberação de quarentena recusada');
    error.code = 'QUARENTENA_NAO_LIBERADA';
    error.decisao = decisao;
    throw error;
  }
  if (decisao.idempotente) return decisao;
  db.exec('BEGIN');
  try {
    db.prepare('UPDATE tef_transacoes SET quarentena_liberada = 1 WHERE id = ? AND venda_id IS NOT NULL').run(registro.id);
    db.prepare('INSERT INTO tef_auditoria_ciclo (transacao_id, evento, detalhe) VALUES (?, ?, ?)')
      .run(registro.id, 'QUARENTENA_LIBERADA', String(registro.venda_id));
    db.exec('COMMIT');
    return decisao;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

module.exports = {
  ESTADOS_CICLO,
  reconciliada,
  classificarAprovacao,
  avaliarRetomada,
  decidirLiberacaoQuarentena,
  concluirNoBanco,
  liberarNoBanco
};
