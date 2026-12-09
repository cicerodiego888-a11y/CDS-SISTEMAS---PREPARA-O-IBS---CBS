'use strict';

/**
 * TEF-MIXED-PAYMENT-04 — reconciliação de parcelas não TEF no Recebimento B.
 * Intenção de checkout ≠ recebimento confirmado; só abate o que for persistido
 * via POST pagamento-nao-fiscal. Sem jargão técnico na UI.
 */
(function (root) {
  const EPS = 0.009;

  function round2(valor) {
    return Math.round((Number(valor || 0) + Number.EPSILON) * 100) / 100;
  }

  /** Formas aceitas em POST /pagamento-nao-fiscal. */
  function normalizarFormaNaoFiscalPersistencia(forma) {
    const f = String(forma || '')
      .toLowerCase()
      .trim()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
    if (!f) return 'dinheiro';
    if (f === 'cartao_debito' || f === 'cartao_credito' || f === 'debito' || f === 'credito' || f === 'cartao_pf') {
      return 'cartao';
    }
    if (f === 'pix_tef') return 'pix';
    if (f === 'misto') return 'outro';
    return f;
  }

  function parcelaTemVinculoTef(pagamento) {
    if (!pagamento || typeof pagamento !== 'object') return false;
    if (pagamento.tef_transacao_id) return true;
    if (pagamento.tef && (pagamento.tef.transacao_id || pagamento.tef.tef_transacao_id)) return true;
    return false;
  }

  function parcelaEhRecebimentoFiscal(pagamento) {
    const tipo = String(pagamento && (pagamento.tipo_recebimento || pagamento.tipo) || '')
      .toLowerCase()
      .trim();
    return tipo === 'fiscal' || tipo === 'a';
  }

  /**
   * Extrai intenções não TEF do checkout (pagamentosMistos / dados.pagamentos).
   * Não trata intenção como quitação — só candidatas a persistir no B.
   */
  function extrairParcelasNaoTefCheckout(pagamentos) {
    const lista = Array.isArray(pagamentos) ? pagamentos : [];
    const out = [];
    for (const p of lista) {
      if (!p) continue;
      if (parcelaTemVinculoTef(p)) continue;
      if (parcelaEhRecebimentoFiscal(p)) continue;
      const valor = round2(p.valor);
      if (!(valor > 0)) continue;
      const formaOrig = String(p.forma_pagamento || p.forma || '').toLowerCase().trim();
      out.push({
        forma_pagamento: normalizarFormaNaoFiscalPersistencia(formaOrig),
        forma_original: formaOrig || normalizarFormaNaoFiscalPersistencia(formaOrig),
        valor
      });
    }
    return out;
  }

  /**
   * Corta intenções ao saldo NF real (já descontados recebimentos persistidos).
   * Excedente não entra no lote; saldo restante pede confirmação do operador.
   */
  function reconciliarParcelasNaoTefParaSaldo(parcelasIntencao, saldoPendente) {
    const saldo = round2(saldoPendente);
    if (!(saldo > EPS)) {
      return {
        pagamentosParaPersistir: [],
        saldoRestante: 0,
        totalIntencaoUtilizada: 0,
        excedente: 0,
        cobreIntegralmente: true
      };
    }

    let restante = saldo;
    let excedente = 0;
    const usados = [];
    const lista = Array.isArray(parcelasIntencao) ? parcelasIntencao : [];

    for (const p of lista) {
      const v = round2(p && p.valor);
      if (!(v > 0)) continue;
      if (restante <= EPS) {
        excedente = round2(excedente + v);
        continue;
      }
      if (v <= restante + EPS) {
        const aplicar = Math.min(v, restante);
        usados.push({
          forma_pagamento: normalizarFormaNaoFiscalPersistencia(p.forma_pagamento || p.forma_original),
          valor: round2(aplicar)
        });
        restante = round2(restante - aplicar);
        if (v > aplicar + EPS) {
          excedente = round2(excedente + (v - aplicar));
        }
      } else {
        usados.push({
          forma_pagamento: normalizarFormaNaoFiscalPersistencia(p.forma_pagamento || p.forma_original),
          valor: restante
        });
        excedente = round2(excedente + (v - restante));
        restante = 0;
      }
    }

    if (restante < 0) restante = 0;
    const totalUsado = round2(saldo - restante);
    return {
      pagamentosParaPersistir: usados,
      saldoRestante: restante,
      totalIntencaoUtilizada: totalUsado,
      excedente,
      cobreIntegralmente: restante <= EPS && usados.length > 0
    };
  }

  /**
   * Monta o lote final do POST B (intenções reconciliadas + eventual complemento do operador).
   */
  function montarLoteRecebimentoB(pagamentosReconciliados, pagamentoComplemento, saldoAlvo) {
    const alvo = round2(saldoAlvo);
    const base = Array.isArray(pagamentosReconciliados) ? pagamentosReconciliados.map((p) => ({
      forma_pagamento: normalizarFormaNaoFiscalPersistencia(p.forma_pagamento),
      valor: round2(p.valor)
    })) : [];
    const lote = base.filter((p) => p.valor > EPS);
    if (pagamentoComplemento && round2(pagamentoComplemento.valor) > EPS) {
      lote.push({
        forma_pagamento: normalizarFormaNaoFiscalPersistencia(
          pagamentoComplemento.forma_pagamento || pagamentoComplemento.forma
        ),
        valor: round2(pagamentoComplemento.valor)
      });
    }
    const soma = round2(lote.reduce((s, p) => s + Number(p.valor || 0), 0));
    if (alvo > EPS && Math.abs(soma - alvo) > EPS) {
      return {
        ok: false,
        codigo: 'LOTE_B_DIVERGENTE_SALDO',
        lote,
        soma,
        saldoAlvo: alvo,
        mensagem: 'Os valores do Recebimento B não conferem com o saldo pendente.'
      };
    }
    return { ok: true, lote, soma, saldoAlvo: alvo };
  }

  function mensagemSaldoRestanteB(saldoRestante) {
    const v = round2(saldoRestante);
    if (!(v > EPS)) {
      return 'Recebimento A (TEF) encerrado. Confirme a cobrança do Recebimento B.';
    }
    return `Recebimento A (TEF) encerrado. Cobrar ${v.toLocaleString('pt-BR', {
      style: 'currency',
      currency: 'BRL'
    })} no Recebimento B (não fiscal).`;
  }

  const api = {
    EPS,
    round2,
    normalizarFormaNaoFiscalPersistencia,
    parcelaTemVinculoTef,
    parcelaEhRecebimentoFiscal,
    extrairParcelasNaoTefCheckout,
    reconciliarParcelasNaoTefParaSaldo,
    montarLoteRecebimentoB,
    mensagemSaldoRestanteB
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  root.PdvReconciliacaoRecebimentoB = api;
}(typeof window !== 'undefined' ? window : globalThis));
