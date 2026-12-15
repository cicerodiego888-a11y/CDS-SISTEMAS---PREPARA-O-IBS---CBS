/**
 * SEQ-02-S2-COR-02 — Proteção persistente de composição sequencial multi-TEF pendente.
 *
 * Hint em localStorage NÃO é autoritativo: só aponta a venda_id candidata.
 * A decisão de proteger exige comprovação via API (venda aguardando + TEF aprovado).
 * Liberação definitiva após confirmação multi-TEF permanece na S3.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.PdvSeqMultiTefProtecao = api;
}(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const HINT_PREFIXO = 'cds_pdv_seq_multi_tef_hint';
  const HINT_TTL_MS = 36 * 60 * 60 * 1000;
  const HINT_VERSAO = 1;

  function obterUidHint(opcoes) {
    if (opcoes && opcoes.uid != null) return String(opcoes.uid);
    try {
      const user = JSON.parse(
        (typeof localStorage !== 'undefined' && localStorage.getItem('user')) || '{}'
      );
      return String(user.id || user.username || 'anon');
    } catch (_) {
      return 'anon';
    }
  }

  function chaveHint(opcoes) {
    return `${HINT_PREFIXO}:${obterUidHint(opcoes)}`;
  }

  function salvarHint(dados, opcoes) {
    const vendaId = Number(dados && dados.vendaId);
    if (!Number.isInteger(vendaId) || vendaId <= 0) {
      return { ok: false, codigo: 'VENDA_ID_INVALIDO' };
    }
    const snap = {
      v: HINT_VERSAO,
      ts: Date.now(),
      vendaId,
      composicaoSequencial: true,
      aguardandoPagamento: dados && dados.aguardandoPagamento === false ? false : true,
      origem: (dados && dados.origem) || 'pagamento_sequencial_pdv'
    };
    try {
      if (typeof localStorage === 'undefined') {
        return { ok: false, codigo: 'STORAGE_AUSENTE', hint: snap };
      }
      localStorage.setItem(chaveHint(opcoes), JSON.stringify(snap));
      return { ok: true, hint: snap };
    } catch (_) {
      return { ok: false, codigo: 'STORAGE_FALHA', hint: snap };
    }
  }

  function lerHint(opcoes) {
    try {
      if (typeof localStorage === 'undefined') return null;
      const raw = localStorage.getItem(chaveHint(opcoes));
      if (!raw) return null;
      const snap = JSON.parse(raw);
      if (!snap || snap.composicaoSequencial !== true) return null;
      const vendaId = Number(snap.vendaId);
      if (!Number.isInteger(vendaId) || vendaId <= 0) return null;
      if (snap.ts && (Date.now() - Number(snap.ts)) > HINT_TTL_MS) {
        limparHint(opcoes);
        return null;
      }
      return {
        v: snap.v || HINT_VERSAO,
        ts: snap.ts,
        vendaId,
        composicaoSequencial: true,
        aguardandoPagamento: snap.aguardandoPagamento !== false,
        origem: snap.origem || null
      };
    } catch (_) {
      return null;
    }
  }

  function limparHint(opcoes) {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem(chaveHint(opcoes));
      }
    } catch (_) { /* ignore */ }
    return { ok: true };
  }

  /**
   * Avalia se a proteção deve ser reativada.
   * COR-03: autoridade = stamp server-side (`composicao_sequencial` / `protecao_ativa`).
   * Hint localStorage é apenas auxiliar para descobrir a venda_id.
   */
  function avaliarRehidratacao(hint, estadoBackend) {
    if (!estadoBackend) {
      return {
        proteger: false,
        codigo: 'BACKEND_AUSENTE',
        mensagem: 'Estado da venda não comprovado pelo backend.'
      };
    }
    const vendaBackend = Number(estadoBackend.venda_id || estadoBackend.id || 0);
    const vendaHint = hint && hint.vendaId != null ? Number(hint.vendaId) : null;
    if (vendaHint && vendaBackend && vendaBackend !== vendaHint) {
      return { proteger: false, codigo: 'VENDA_ID_DIVERGENTE' };
    }
    // Autoridade COR-03: stamp no JSON da venda.
    if (estadoBackend.composicao_sequencial === true || estadoBackend.protecao_ativa === true) {
      if (estadoBackend.protecao_encerrada === true || estadoBackend.protecao_ativa === false) {
        return {
          proteger: false,
          codigo: 'PROTECAO_ENCERRADA',
          limparHint: true,
          vendaId: vendaBackend || vendaHint
        };
      }
      const aguardando = estadoBackend.aguardando_pagamento === true
        || String(estadoBackend.status_pagamento || '').toLowerCase() === 'aguardando_pagamento'
        || String(estadoBackend.estado_confirmacao || '') === 'aguarda_confirmacao_multi_tef';
      if (!aguardando && String(estadoBackend.estado_confirmacao || '') === 'cancelada') {
        return {
          proteger: false,
          codigo: 'VENDA_CANCELADA',
          limparHint: true,
          vendaId: vendaBackend || vendaHint
        };
      }
      const qtdAprov = Number(
        estadoBackend.quantidade_aprovados != null
          ? estadoBackend.quantidade_aprovados
          : (Array.isArray(estadoBackend.aprovados) ? estadoBackend.aprovados.length : 0)
      );
      return {
        proteger: true,
        codigo: 'REHIDRATAR_PROTECAO_STAMP',
        vendaId: vendaBackend || vendaHint,
        quantidadeAprovados: qtdAprov,
        ehMultiTefAprovado: qtdAprov >= 2 || estadoBackend.eh_multi_tef_aprovado === true,
        fonte: 'stamp_server'
      };
    }
    // Sem stamp: hint sozinho NÃO autoriza (evita falso positivo unitário).
    if (!hint || hint.composicaoSequencial !== true) {
      return {
        proteger: false,
        codigo: 'SEM_STAMP_SEQUENCIAL',
        mensagem: 'Sem stamp server-side — não bloqueia venda unitária aguardando TEF.'
      };
    }
    return {
      proteger: false,
      codigo: 'HINT_SEM_STAMP',
      limparHint: false,
      mensagem: 'Hint auxiliar presente, mas backend sem composicao_sequencial.'
    };
  }

  /** Bloqueio de finalização legada (não se aplica a cancelamento explícito). */
  function deveBloquearFinalizacaoLegada(marca, vendaId) {
    if (!marca || marca.ativo !== true) return { bloqueado: false };
    const id = Number(vendaId);
    const marcaId = Number(marca.vendaId);
    if (!id || !marcaId || id === marcaId) {
      return {
        bloqueado: true,
        codigo: 'SEQ_AGUARDA_CONFIRMACAO_MULTI_TEF',
        mensagem: 'Venda sequencial com TEF parcial aguarda confirmação multi-TEF (S3). Finalização legada bloqueada.'
      };
    }
    return { bloqueado: false };
  }

  /** Cancelamento legítimo: não bloqueia; caller deve limpar hint após sucesso. */
  function deveBloquearCancelamentoAguardando() {
    return {
      bloqueado: false,
      codigo: 'CANCELAMENTO_LEGITIMO_PERMITIDO',
      mensagem: 'Cancelamento explícito de venda aguardando TEF é permitido; limpar proteção após sucesso.'
    };
  }

  return {
    HINT_PREFIXO,
    HINT_TTL_MS,
    HINT_VERSAO,
    chaveHint,
    salvarHint,
    lerHint,
    limparHint,
    avaliarRehidratacao,
    deveBloquearFinalizacaoLegada,
    deveBloquearCancelamentoAguardando
  };
}));
