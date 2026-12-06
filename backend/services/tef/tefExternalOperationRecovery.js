'use strict';

const FINAL_STATES = new Set(['COMMITTED', 'CONFIRMED']);
const KNOWN_STATES = new Set([
  'IN_PROGRESS',
  'UNKNOWN',
  'RELEASE_PERSISTED',
  'COMMITTED',
  'CONFIRMED'
]);
const OPERATION_BY_EVENT = Object.freeze({
  CANCELAMENTO_INICIO: 'cancelamento',
  CANCELAMENTO_NAO_CONFIRMADO: 'cancelamento',
  CANCELAMENTO_ERRO: 'cancelamento',
  CANCELAMENTO_RETORNO: 'cancelamento',
  REVERSAO_INICIO: 'cancelamento',
  REVERSAO_NAO_CONFIRMADA: 'cancelamento',
  REVERSAO_ERRO: 'cancelamento',
  REVERSAO_SUCESSO: 'cancelamento',
  TEF_RECONCILIACAO_RELEASE_INICIADO: 'reconciliacaoNativeHost',
  TEF_RECONCILIACAO_RELEASE_UNKNOWN: 'reconciliacaoNativeHost',
  TEF_RECONCILIACAO_LIBERADA: 'reconciliacaoNativeHost',
  TEF_RECONCILIACAO_COMMIT_CONFIRMADO: 'reconciliacaoNativeHost'
});
const EVENTOS_INICIO = Object.freeze({
  cancelamento: new Set(['CANCELAMENTO_INICIO', 'REVERSAO_INICIO']),
  reconciliacaoNativeHost: new Set(['TEF_RECONCILIACAO_RELEASE_INICIADO'])
});

function chaveOperacao(transacaoId, operacao, operationId) {
  return JSON.stringify([String(transacaoId), operacao, operationId]);
}

function interpretarPayloadEvento(payload) {
  if (payload == null
    || (typeof payload === 'string' && payload.trim() === '')
    || payload === '{}'
    || (typeof payload === 'string' && payload.trim() === '{}')) {
    throw new Error('Payload de evento externo ausente ou vazio');
  }
  if (typeof payload === 'object' && !Array.isArray(payload)) return payload;
  if (typeof payload !== 'string') throw new Error('Payload de evento externo não é objeto ou JSON');
  const parsed = JSON.parse(payload);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Payload de evento externo não contém objeto JSON');
  }
  return parsed;
}

function criarInconsistencia(row, codigo, mensagem, detalhes = {}) {
  return {
    tipo: 'INCONSISTENTE',
    transacaoId: row && row.id != null ? String(row.id) : null,
    status: row && row.status || null,
    provedor: row && row.provedor || null,
    vendaId: row && row.venda_id != null ? row.venda_id : null,
    operacao: detalhes.operacao || null,
    operationId: detalhes.operationId || null,
    estado: detalhes.estado || null,
    codigo,
    mensagem,
    inconclusiva: true,
    bloqueiaNovasAutorizacoes: true
  };
}

function estadoTerminalCompativel(marcador, row) {
  if (marcador.state === 'CONFIRMED') return row.status === 'cancelado';
  return ['aprovado', 'negado', 'cancelado', 'nao_realizada'].includes(row.status);
}

function classificarLegado(grupo) {
  const tipos = new Set(grupo.eventos.map((evento) => evento.tipo));
  const linhaCancelada = grupo.status === 'cancelado';
  const reversaoConfirmada = tipos.has('REVERSAO_SUCESSO')
    && linhaCancelada
    && Number(grupo.reversaoExecutada) === 1;
  const cancelamentoConfirmado = tipos.has('CANCELAMENTO_RETORNO') && linhaCancelada;
  const commitReconciliacaoConfirmado = tipos.has('TEF_RECONCILIACAO_LIBERADA')
    && tipos.has('TEF_RECONCILIACAO_COMMIT_CONFIRMADO')
    && ['aprovado', 'negado', 'cancelado', 'nao_realizada'].includes(grupo.status);
  const resolvida = reversaoConfirmada || cancelamentoConfirmado || commitReconciliacaoConfirmado;
  return {
    ...grupo,
    tipo: 'LEGADO',
    estado: resolvida ? 'LEGACY_FINALIZED' : 'LEGACY_UNVERIFIED',
    inconclusiva: !resolvida,
    bloqueiaNovasAutorizacoes: !resolvida
  };
}

function eventoTerminalCompativel(operacao, estado, tipos) {
  if (estado === 'CONFIRMED') {
    return operacao === 'cancelamento'
      && (tipos.has('CANCELAMENTO_RETORNO') || tipos.has('REVERSAO_SUCESSO'));
  }
  if (estado === 'COMMITTED') {
    return operacao === 'reconciliacaoNativeHost'
      && tipos.has('TEF_RECONCILIACAO_COMMIT_CONFIRMADO');
  }
  return false;
}

function construirRelatorioOperacoesExternas(transacoes = [], eventos = []) {
  const marcadores = [];
  const legadosPorChave = new Map();
  const inconsistencias = [];
  const linhaPorId = new Map();
  const marcadorPorChave = new Map();
  const eventosModernos = new Map();
  const iniciosModernos = new Set();

  for (const row of transacoes) {
    const transacaoId = String(row.id);
    linhaPorId.set(transacaoId, row);
    if (row._payloadError) {
      inconsistencias.push(criarInconsistencia(
        row,
        'TEF_EXTERNAL_OPERATION_PAYLOAD_UNREADABLE',
        'Payload TEF ilegível; operações externas não podem ser descartadas',
        { mensagemOriginal: row._payloadError }
      ));
      continue;
    }

    const payload = row.payload_retorno;
    if (payload == null) continue;
    if (typeof payload !== 'object' || Array.isArray(payload)) {
      inconsistencias.push(criarInconsistencia(
        row,
        'TEF_EXTERNAL_OPERATION_PAYLOAD_INVALID',
        'Payload TEF não tem formato de objeto'
      ));
      continue;
    }
    if (!Object.prototype.hasOwnProperty.call(payload, 'tefExternalOperations')) continue;

    const operations = payload.tefExternalOperations;
    if (!operations || typeof operations !== 'object' || Array.isArray(operations)) {
      inconsistencias.push(criarInconsistencia(
        row,
        'TEF_EXTERNAL_OPERATION_MARKERS_INVALID',
        'Mapa tefExternalOperations está ausente ou malformado'
      ));
      continue;
    }

    for (const [operacao, marker] of Object.entries(operations)) {
      const validMarker = marker
        && typeof marker === 'object'
        && !Array.isArray(marker)
        && typeof marker.operationId === 'string'
        && marker.operationId.trim() !== ''
        && typeof marker.state === 'string'
        && marker.state.trim() !== ''
        && typeof marker.iniciadoEm === 'string'
        && Number.isFinite(Date.parse(marker.iniciadoEm));
      if (!validMarker) {
        inconsistencias.push(criarInconsistencia(
          row,
          'TEF_EXTERNAL_OPERATION_MARKER_INVALID',
          'Marcador externo sem operationId, estado ou timestamp recuperável',
          { operacao }
        ));
        continue;
      }

      const record = {
        tipo: 'MARCADOR',
        transacaoId,
        status: row.status || null,
        provedor: row.provedor || null,
        vendaId: row.venda_id != null ? row.venda_id : null,
        tipoTransacao: row.tipo || null,
        terminalTefId: payload.persistencia?.terminalTefId
          || payload.roteamento?.terminalTefId
          || payload.terminalTefId
          || null,
        pdvId: payload.persistencia?.pdvId || payload.roteamento?.pdvId || null,
        operacao,
        operationId: marker.operationId,
        estado: marker.state,
        iniciadoEm: marker.iniciadoEm,
        atualizadoEm: marker.atualizadoEm || null,
        financialState: marker.financialState
          || marker.detalhes?.financialState
          || payload.financialState
          || null,
        inconsistencias: []
      };
      if (!KNOWN_STATES.has(marker.state)) {
        record.inconsistencias.push('TEF_EXTERNAL_OPERATION_STATE_UNKNOWN');
      }
      if ((['RELEASE_PERSISTED', 'COMMITTED'].includes(marker.state)
          && operacao !== 'reconciliacaoNativeHost')
        || (marker.state === 'CONFIRMED' && operacao !== 'cancelamento')) {
        record.inconsistencias.push('TEF_EXTERNAL_OPERATION_STATE_OPERATION_MISMATCH');
      }
      if (FINAL_STATES.has(marker.state) && !estadoTerminalCompativel(marker, row)) {
        record.inconsistencias.push('TEF_EXTERNAL_OPERATION_TERMINAL_STATE_MISMATCH');
      }
      if (!EVENTOS_INICIO[operacao]) {
        record.inconsistencias.push('TEF_EXTERNAL_OPERATION_KIND_UNKNOWN');
      }
      record.inconclusiva = record.inconsistencias.length > 0
        || !FINAL_STATES.has(marker.state);
      record.bloqueiaNovasAutorizacoes = record.inconclusiva;
      const key = chaveOperacao(transacaoId, operacao, marker.operationId);
      if (!marcadorPorChave.has(key)) {
        marcadores.push(record);
        marcadorPorChave.set(key, record);
      }
    }
  }

  for (const event of eventos) {
    const operacao = OPERATION_BY_EVENT[event.tipo];
    if (!operacao) continue;
    const transacaoId = event.transacao_id == null ? null : String(event.transacao_id);
    const row = transacaoId == null ? null : linhaPorId.get(transacaoId);
    let payload;
    try {
      payload = interpretarPayloadEvento(event.payload);
    } catch (error) {
      inconsistencias.push(criarInconsistencia(
        row || { id: transacaoId },
        'TEF_EXTERNAL_OPERATION_HISTORY_INVALID',
        `Payload de histórico externo ilegível: ${error.message}`,
        { operacao }
      ));
      continue;
    }

    if (payload.operationId == null
      || typeof payload.operationId !== 'string'
      || payload.operationId.trim() === '') {
      const id = transacaoId || '__GLOBAL__';
      const key = JSON.stringify([id, operacao]);
      inconsistencias.push(criarInconsistencia(
        row || { id: transacaoId },
        'TEF_EXTERNAL_OPERATION_LEGACY_PAYLOAD_INVALID',
        'Evento legado sem identity; payload não pode ser usado como evidência de conclusão',
        { operacao }
      ));
      if (!legadosPorChave.has(key)) {
        legadosPorChave.set(key, {
          transacaoId,
          status: row?.status || null,
          provedor: row?.provedor || null,
          vendaId: row?.venda_id != null ? row.venda_id : null,
          reversaoExecutada: row?.reversao_executada,
          operacao,
          eventos: []
        });
      }
      legadosPorChave.get(key).eventos.push({
        id: event.id,
        tipo: event.tipo,
        criadoEm: event.criado_em || null
      });
      continue;
    }

    const operationId = String(payload.operationId);
    const key = chaveOperacao(transacaoId, operacao, operationId);
    const marker = marcadorPorChave.get(key);
    if (!marker) {
      inconsistencias.push(criarInconsistencia(
        row || { id: transacaoId },
        'TEF_EXTERNAL_OPERATION_ORPHAN_EVENT',
        'Evento com operationId não possui marcador correspondente',
        { operacao, operationId, estado: payload.state }
      ));
      continue;
    }
    const modernEvents = eventosModernos.get(key) || [];
    modernEvents.push({ id: event.id, tipo: event.tipo, state: payload.state });
    eventosModernos.set(key, modernEvents);
    if (EVENTOS_INICIO[operacao].has(event.tipo)) iniciosModernos.add(key);
  }

  for (const marker of marcadores) {
    const key = chaveOperacao(marker.transacaoId, marker.operacao, marker.operationId);
    const modernEvents = eventosModernos.get(key) || [];
    let inconsistencia = null;
    if (!iniciosModernos.has(key)) {
      inconsistencia = 'TEF_EXTERNAL_OPERATION_START_EVENT_MISSING';
    } else if (modernEvents.length > 0
      && modernEvents[modernEvents.length - 1].state !== marker.estado) {
      inconsistencia = 'TEF_EXTERNAL_OPERATION_EVENT_STATE_MISMATCH';
    } else if (FINAL_STATES.has(marker.estado)) {
      const tipos = new Set(modernEvents.map((item) => item.tipo));
      if (!eventoTerminalCompativel(marker.operacao, marker.estado, tipos)) {
        inconsistencia = 'TEF_EXTERNAL_OPERATION_TERMINAL_EVENT_MISMATCH';
      }
    }
    if (inconsistencia) {
      marker.inconsistencias.push(inconsistencia);
      marker.inconclusiva = true;
      marker.bloqueiaNovasAutorizacoes = true;
    }
  }

  const legados = [...legadosPorChave.values()].map(classificarLegado);
  for (const marker of marcadores) {
    for (const codigo of marker.inconsistencias) {
      inconsistencias.push(criarInconsistencia(
        linhaPorId.get(marker.transacaoId),
        codigo,
        'Marcador e histórico externo divergentes',
        {
          operacao: marker.operacao,
          operationId: marker.operationId,
          estado: marker.estado
        }
      ));
    }
  }

  const pendencias = [
    ...marcadores.filter((item) => item.inconclusiva),
    ...legados.filter((item) => item.inconclusiva),
    ...inconsistencias
  ];
  return { marcadores, legados, inconsistencias, pendencias };
}

function agruparPendenciasOperacoesExternas(pendencias = []) {
  const grupos = new Map();
  for (const pendencia of pendencias) {
    const transacaoId = pendencia.transacaoId == null
      ? '__TEF_EXTERNAL_OPERATION_RECOVERY_BLOCK__'
      : String(pendencia.transacaoId);
    const atual = grupos.get(transacaoId) || {
      transacaoId,
      global: pendencia.transacaoId == null,
      operacoes: []
    };
    const operationId = pendencia.operationId == null
      ? null
      : String(pendencia.operationId);
    const chave = operationId
      ? `${pendencia.tipo || pendencia.operacao || ''}:${operationId}`
      : `${pendencia.tipo || pendencia.operacao || ''}:${pendencia.codigo || pendencia.estado || ''}`;
    const jaExiste = atual.operacoes.some((item) => {
      const itemOperationId = item.operationId == null ? null : String(item.operationId);
      const itemChave = itemOperationId
        ? `${item.tipo || item.operacao || ''}:${itemOperationId}`
        : `${item.tipo || item.operacao || ''}:${item.codigo || item.estado || ''}`;
      return itemChave === chave;
    });
    if (!jaExiste) atual.operacoes.push(pendencia);
    grupos.set(transacaoId, atual);
  }
  return [...grupos.values()];
}

module.exports = {
  FINAL_STATES,
  KNOWN_STATES,
  OPERATION_BY_EVENT,
  construirRelatorioOperacoesExternas,
  agruparPendenciasOperacoesExternas
};
