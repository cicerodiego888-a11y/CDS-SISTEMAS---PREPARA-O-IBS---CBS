/**
 * SEQ-02-S1/S2 — Máquina de estados do pagamento sequencial (Split Tender).
 * S1: dinheiro parcial + unitário legado.
 * S2: eletrônico parcial via AUTORIZAR_ELETRONICO (orquestração externa);
 *     confirmação multi-TEF final permanece na S3.
 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.PdvPagamentoSequencial = api;
}(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const ESTADOS = Object.freeze({
    AGUARDANDO_FORMA: 'AGUARDANDO_FORMA',
    INFORMANDO_VALOR: 'INFORMANDO_VALOR',
    PROCESSANDO: 'PROCESSANDO',
    CONFIRMADO: 'CONFIRMADO',
    RECUSADO: 'RECUSADO',
    INCONCLUSIVO: 'INCONCLUSIVO',
    QUITADO: 'QUITADO',
    CANCELADO: 'CANCELADO'
  });

  const FORMAS_ELETRONICAS = Object.freeze([
    'pix', 'pix_tef', 'cartao_debito', 'cartao_credito', 'debito', 'credito', 'cartao'
  ]);

  function round2(valor) {
    return Math.round((Number(valor) + Number.EPSILON) * 100) / 100;
  }

  function formaEhDinheiro(forma) {
    const f = String(forma || '').toLowerCase().trim();
    return f === 'dinheiro' || f === 'especie' || f === 'cash';
  }

  function formaEhEletronica(forma) {
    const f = String(forma || '').toLowerCase().trim();
    return FORMAS_ELETRONICAS.indexOf(f) >= 0;
  }

  function rotuloForma(forma) {
    const f = String(forma || '').toLowerCase().trim();
    if (f === 'dinheiro') return 'Dinheiro';
    if (f === 'pix_tef') return 'PIX TEF (Destaxa)';
    if (f === 'pix' || f === 'pix_mp' || f === 'pix_mercado_pago') return 'PIX Mercado Pago';
    if (f === 'cartao_debito' || f === 'debito') return 'Débito';
    if (f === 'cartao_credito' || f === 'credito') return 'Crédito';
    if (f === 'prazo') return 'A Prazo';
    return String(forma || 'Pagamento');
  }

  function formaEhPixMercadoPago(forma) {
    const f = String(forma || '').toLowerCase().trim();
    return f === 'pix' || f === 'pix_mp' || f === 'pix_mercado_pago';
  }

  function criar(opcoes) {
    const totalVenda = round2(opcoes && opcoes.totalVenda != null ? opcoes.totalVenda : 0);
    let estado = ESTADOS.AGUARDANDO_FORMA;
    let formaEmCurso = null;
    let valorInformado = null;
    let parcelasCredito = 1;
    let emCurso = false;
    let seq = 0;
    let vendaId = opcoes && opcoes.vendaId != null ? Number(opcoes.vendaId) : null;
    let persistenciasVenda = 0;
    const operacoes = [];

    function snapshotOperacoes() {
      return operacoes.map((op) => ({ ...op }));
    }

    function totalConfirmado() {
      return round2(operacoes.reduce((acc, op) => (
        op.estado === ESTADOS.CONFIRMADO ? acc + Number(op.valor || 0) : acc
      ), 0));
    }

    function valorEmAberto() {
      return round2(Math.max(0, totalVenda - totalConfirmado()));
    }

    function percentualRecebido() {
      if (!(totalVenda > 0.009)) return 0;
      return Math.min(100, round2((totalConfirmado() / totalVenda) * 100));
    }

    function temEletronicoConfirmado() {
      return operacoes.some((o) => (
        o.estado === ESTADOS.CONFIRMADO && formaEhEletronica(o.forma_pagamento)
      ));
    }

    function obterUltimaInconclusiva() {
      for (let i = operacoes.length - 1; i >= 0; i -= 1) {
        if (operacoes[i].estado === ESTADOS.INCONCLUSIVO) {
          return { ...operacoes[i] };
        }
      }
      return null;
    }

    /**
     * Inconclusiva pendente de resolução: a mais recente, desde que não haja
     * operação CONFIRMADA/RECUSADA posterior na mesma composição.
     */
    function obterInconclusivaPendente() {
      const ultima = obterUltimaInconclusiva();
      if (!ultima) return null;
      const idx = operacoes.findIndex((o) => o.idLocal === ultima.idLocal);
      if (idx < 0) return ultima;
      const depois = operacoes.slice(idx + 1);
      const resolvida = depois.some((o) => (
        o.estado === ESTADOS.CONFIRMADO || o.estado === ESTADOS.RECUSADO
      ));
      return resolvida ? null : ultima;
    }

    function exigeRecuperacaoInconclusiva() {
      return obterInconclusivaPendente() != null;
    }

    function aguardandoConfirmacaoMultiTef() {
      return valorEmAberto() <= 0.009
        && totalConfirmado() > 0.009
        && temEletronicoConfirmado();
    }

    function podeConfirmarFechamentoMultiTef() {
      return aguardandoConfirmacaoMultiTef() && !emCurso && !exigeRecuperacaoInconclusiva();
    }

    /**
     * S1: dinheiro-only pode fechar via fluxo legado.
     * S2: com eletrônico confirmado, saldo zero NÃO finaliza (S3).
     */
    function podeFinalizar() {
      if (!(valorEmAberto() <= 0.009 && totalConfirmado() > 0.009 && !emCurso)) {
        return false;
      }
      if (temEletronicoConfirmado()) return false;
      return estado === ESTADOS.AGUARDANDO_FORMA || estado === ESTADOS.QUITADO;
    }

    function podeFinalizarDinheiroNoLegado() {
      return vendaId == null && podeFinalizar();
    }

    function definirVendaId(id) {
      const n = Number(id);
      if (!Number.isInteger(n) || n <= 0) {
        return { ok: false, codigo: 'VENDA_ID_INVALIDO', ...visao() };
      }
      if (vendaId != null && Number(vendaId) !== n) {
        return {
          ok: false,
          codigo: 'VENDA_ID_DIVERGENTE',
          mensagem: 'A composição já está vinculada a outra venda.',
          vendaId,
          ...visao()
        };
      }
      const primeira = vendaId == null;
      vendaId = n;
      if (primeira) persistenciasVenda += 1;
      return { ok: true, vendaId, persistenciasVenda, ...visao() };
    }

    function obterVendaId() {
      return vendaId;
    }

    function obterContagemPersistenciasVenda() {
      return persistenciasVenda;
    }

    function visao() {
      const aberto = valorEmAberto();
      const confirmado = totalConfirmado();
      if (aberto <= 0.009 && confirmado > 0.009 && estado !== ESTADOS.QUITADO) {
        estado = ESTADOS.QUITADO;
      }
      return {
        estado,
        totalVenda,
        totalConfirmado: confirmado,
        valorEmAberto: aberto,
        percentualRecebido: percentualRecebido(),
        formaEmCurso,
        valorInformado,
        parcelasCredito,
        emCurso,
        vendaId,
        persistenciasVenda,
        temEletronicoConfirmado: temEletronicoConfirmado(),
        aguardandoConfirmacaoMultiTef: aguardandoConfirmacaoMultiTef(),
        podeConfirmarFechamentoMultiTef: podeConfirmarFechamentoMultiTef(),
        exigeRecuperacaoInconclusiva: exigeRecuperacaoInconclusiva(),
        inconclusivaPendente: obterInconclusivaPendente(),
        podeFinalizar: podeFinalizar(),
        operacoesConfirmadas: operacoes.filter((o) => o.estado === ESTADOS.CONFIRMADO),
        operacoes: snapshotOperacoes()
      };
    }

    function iniciar() {
      estado = ESTADOS.AGUARDANDO_FORMA;
      formaEmCurso = null;
      valorInformado = null;
      parcelasCredito = 1;
      emCurso = false;
      return { ok: true, ...visao() };
    }

    function escolherForma(forma) {
      if (emCurso) {
        return { ok: false, codigo: 'OPERACAO_EM_CURSO', mensagem: 'Há uma operação em andamento.', ...visao() };
      }
      if (valorEmAberto() <= 0.009) {
        return { ok: false, codigo: 'VENDA_QUITADA', mensagem: 'Saldo já zerado.', ...visao() };
      }
      const nome = String(forma || '').toLowerCase().trim();
      if (!nome) {
        return { ok: false, codigo: 'FORMA_AUSENTE', ...visao() };
      }
      if (formaEhPixMercadoPago(nome)) {
        return {
          ok: false,
          codigo: 'PIX_MP_PARCIAL_INDISPONIVEL',
          mensagem: 'PIX Mercado Pago não está disponível para pagamento parcial na composição sequencial.',
          provedor: 'mercado_pago',
          ...visao()
        };
      }
      const pendenteInc = obterInconclusivaPendente();
      if (pendenteInc && formaEhEletronica(nome)) {
        return {
          ok: false,
          codigo: 'RECUPERACAO_OBRIGATORIA',
          mensagem: pendenteInc.idempotency_key
            ? 'Há operação TEF inconclusiva. Use Recuperar operação (mesma chave) — não inicie nova cobrança.'
            : 'Há operação TEF inconclusiva sem chave comprovada. Recuperação necessária antes de nova operação.',
          inconclusivaPendente: { ...pendenteInc },
          ...visao()
        };
      }
      if (nome === 'prazo') {
        return {
          ok: true,
          codigo: 'DELEGAR_PRAZO',
          mensagem: 'Pagamento a prazo usa o fluxo unitário existente.',
          delegarUnitario: false,
          delegarPrazo: true,
          ...visao()
        };
      }
      formaEmCurso = nome;
      valorInformado = null;
      parcelasCredito = 1;
      estado = ESTADOS.INFORMANDO_VALOR;
      return { ok: true, ...visao() };
    }

    function cancelarTentativa() {
      formaEmCurso = null;
      valorInformado = null;
      parcelasCredito = 1;
      emCurso = false;
      estado = valorEmAberto() <= 0.009 && totalConfirmado() > 0.009
        ? ESTADOS.QUITADO
        : ESTADOS.AGUARDANDO_FORMA;
      return { ok: true, codigo: 'TENTATIVA_CANCELADA', ...visao() };
    }

    function validarValor(valor) {
      const v = round2(valor);
      if (!Number.isFinite(v) || v <= 0) {
        return { ok: false, codigo: 'VALOR_INVALIDO', mensagem: 'Informe um valor maior que zero.' };
      }
      const aberto = valorEmAberto();
      if (v - aberto > 0.009) {
        return {
          ok: false,
          codigo: 'VALOR_ACIMA_DO_SALDO',
          mensagem: `Valor acima do saldo em aberto (R$ ${aberto.toFixed(2).replace('.', ',')}).`,
          valorEmAberto: aberto
        };
      }
      return { ok: true, valor: v };
    }

    /**
     * Confirma o valor informado para a forma em curso.
     * - Unitário (valor = total e sem confirmados): DELEGAR_UNITARIO
     * - Dinheiro parcial: confirma localmente (S1)
     * - Eletrônico parcial: AUTORIZAR_ELETRONICO (S2 — orquestração externa)
     */
    function informarValor(valor, opcoes) {
      if (estado !== ESTADOS.INFORMANDO_VALOR || !formaEmCurso) {
        return { ok: false, codigo: 'VALOR_SEM_FORMA', ...visao() };
      }
      if (emCurso) {
        return { ok: false, codigo: 'OPERACAO_EM_CURSO', ...visao() };
      }
      const check = validarValor(valor);
      if (!check.ok) {
        return { ...check, ...visao() };
      }
      const v = check.valor;
      valorInformado = v;
      const opts = opcoes || {};
      if (formaEmCurso === 'cartao_credito' || formaEmCurso === 'credito') {
        const p = Math.trunc(Number(opts.parcelas != null ? opts.parcelas : parcelasCredito) || 1);
        parcelasCredito = p >= 1 && p <= 12 ? p : 1;
      }

      const aberto = valorEmAberto();
      const cobreTotalVenda = totalConfirmado() <= 0.009 && Math.abs(v - totalVenda) <= 0.009;
      const cobreRestante = Math.abs(v - aberto) <= 0.009;

      // Pagamento unitário: uma operação = total da venda → fluxo legado.
      if (cobreTotalVenda) {
        return {
          ok: true,
          codigo: 'DELEGAR_UNITARIO',
          delegarUnitario: true,
          forma: formaEmCurso,
          valor: v,
          parcelas: parcelasCredito,
          ...visao()
        };
      }

      if (formaEhEletronica(formaEmCurso)) {
        emCurso = true;
        estado = ESTADOS.PROCESSANDO;
        return {
          ok: true,
          codigo: 'AUTORIZAR_ELETRONICO',
          autorizarEletronico: true,
          forma: formaEmCurso,
          valor: v,
          parcelas: parcelasCredito,
          cobreRestante,
          novaOperacao: temEletronicoConfirmado() || totalConfirmado() > 0.009,
          ...visao()
        };
      }

      if (!formaEhDinheiro(formaEmCurso)) {
        return {
          ok: false,
          codigo: 'FORMA_NAO_SUPORTADA_S1',
          mensagem: 'Forma não suportada na composição sequencial.',
          ...visao()
        };
      }

      // Dinheiro: confirmação do operador (S1).
      return confirmarDinheiroOperador(v, cobreRestante);
    }

    function confirmarDinheiroOperador(valor, cobreRestante) {
      emCurso = true;
      estado = ESTADOS.PROCESSANDO;
      seq += 1;
      const idLocal = `seq-din-${Date.now()}-${seq}`;
      const op = {
        idLocal,
        forma_pagamento: 'dinheiro',
        rotulo: rotuloForma('dinheiro'),
        valor: round2(valor),
        estado: ESTADOS.CONFIRMADO,
        situacao: 'Confirmado',
        parcelas: 1,
        tef_transacao_id: null,
        confirmadoEm: new Date().toISOString()
      };
      operacoes.push(op);
      emCurso = false;
      formaEmCurso = null;
      valorInformado = null;
      estado = valorEmAberto() <= 0.009 ? ESTADOS.QUITADO : ESTADOS.AGUARDANDO_FORMA;
      return {
        ok: true,
        codigo: cobreRestante ? 'DINHEIRO_QUITACAO' : 'DINHEIRO_CONFIRMADO',
        operacao: { ...op },
        ...visao()
      };
    }

    /** Registra aprovação eletrônica efetiva (S2). Não finaliza multi-TEF. */
    function registrarEletronicoAprovado(meta) {
      const forma = String((meta && meta.forma) || formaEmCurso || '');
      const valor = round2(meta && meta.valor != null ? meta.valor : valorInformado || 0);
      if (!formaEhEletronica(forma)) {
        return { ok: false, codigo: 'FORMA_NAO_ELETRONICA', ...visao() };
      }
      if (!(valor > 0)) {
        return { ok: false, codigo: 'VALOR_INVALIDO', ...visao() };
      }
      const abertoAntes = valorEmAberto();
      // Em PROCESSANDO o valor ainda não foi confirmado — valida contra aberto.
      if (valor - abertoAntes > 0.009) {
        emCurso = false;
        estado = ESTADOS.AGUARDANDO_FORMA;
        return { ok: false, codigo: 'VALOR_ACIMA_DO_SALDO', ...visao() };
      }
      seq += 1;
      const op = {
        idLocal: `seq-tef-${Date.now()}-${seq}`,
        forma_pagamento: forma,
        rotulo: rotuloForma(forma),
        valor,
        estado: ESTADOS.CONFIRMADO,
        situacao: 'Confirmado',
        parcelas: Math.max(1, Math.trunc(Number(meta && meta.parcelas) || parcelasCredito || 1)),
        tef_transacao_id: meta && meta.tef_transacao_id != null ? meta.tef_transacao_id : null,
        nsu: meta && meta.nsu != null ? meta.nsu : null,
        autorizacao: meta && meta.autorizacao != null ? meta.autorizacao : null,
        idempotency_key: meta && meta.idempotency_key != null ? meta.idempotency_key : null,
        bandeira: meta && meta.bandeira != null ? meta.bandeira : null,
        adquirente: meta && meta.adquirente != null ? meta.adquirente : null,
        confirmadoEm: new Date().toISOString()
      };
      operacoes.push(op);
      emCurso = false;
      formaEmCurso = null;
      valorInformado = null;
      estado = valorEmAberto() <= 0.009 ? ESTADOS.QUITADO : ESTADOS.AGUARDANDO_FORMA;
      return {
        ok: true,
        codigo: aguardandoConfirmacaoMultiTef()
          ? 'ELETRONICO_CONFIRMADO_AGUARDA_S3'
          : 'ELETRONICO_CONFIRMADO',
        operacao: { ...op },
        ...visao()
      };
    }

    /** Registra recusa sem reduzir saldo. */
    function registrarRecusa(meta) {
      seq += 1;
      const op = {
        idLocal: `seq-rec-${Date.now()}-${seq}`,
        forma_pagamento: String((meta && meta.forma) || formaEmCurso || ''),
        rotulo: rotuloForma((meta && meta.forma) || formaEmCurso),
        valor: round2(meta && meta.valor != null ? meta.valor : valorInformado || 0),
        estado: ESTADOS.RECUSADO,
        situacao: 'Recusado',
        parcelas: 1,
        tef_transacao_id: meta && meta.tef_transacao_id != null ? meta.tef_transacao_id : null,
        idempotency_key: meta && meta.idempotency_key != null ? meta.idempotency_key : null
      };
      operacoes.push(op);
      emCurso = false;
      formaEmCurso = null;
      valorInformado = null;
      estado = ESTADOS.AGUARDANDO_FORMA;
      return { ok: true, codigo: 'RECUSA_REGISTRADA', operacao: { ...op }, ...visao() };
    }

    /** Registra inconclusivo sem reduzir saldo (preserva chave para recuperação). */
    function registrarInconclusivo(meta) {
      seq += 1;
      const op = {
        idLocal: `seq-inc-${Date.now()}-${seq}`,
        forma_pagamento: String((meta && meta.forma) || formaEmCurso || ''),
        rotulo: rotuloForma((meta && meta.forma) || formaEmCurso),
        valor: round2(meta && meta.valor != null ? meta.valor : valorInformado || 0),
        estado: ESTADOS.INCONCLUSIVO,
        situacao: 'Inconclusivo',
        parcelas: Math.max(1, Math.trunc(Number(meta && meta.parcelas) || 1)),
        tef_transacao_id: meta && meta.tef_transacao_id != null ? meta.tef_transacao_id : null,
        idempotency_key: meta && meta.idempotency_key != null ? meta.idempotency_key : null,
        retryAllowed: meta && meta.retryAllowed === true
      };
      operacoes.push(op);
      emCurso = false;
      formaEmCurso = null;
      valorInformado = null;
      estado = ESTADOS.AGUARDANDO_FORMA;
      return { ok: true, codigo: 'INCONCLUSIVO_REGISTRADO', operacao: { ...op }, ...visao() };
    }

    /**
     * Prepara recuperação explícita da última inconclusiva pendente.
     * Não inicia cobrança — apenas monta o pedido com a mesma chave.
     */
    function prepararRecuperacaoInconclusiva() {
      if (emCurso) {
        return {
          ok: false,
          codigo: 'OPERACAO_EM_CURSO',
          mensagem: 'Há uma operação em andamento.',
          ...visao()
        };
      }
      const pendente = obterInconclusivaPendente();
      if (!pendente) {
        return {
          ok: false,
          codigo: 'SEM_INCONCLUSIVA',
          mensagem: 'Não há operação inconclusiva pendente de recuperação.',
          ...visao()
        };
      }
      if (!pendente.idempotency_key) {
        return {
          ok: false,
          codigo: 'CHAVE_INCONCLUSIVA_AUSENTE',
          mensagem: 'Estado da operação anterior não comprovado (chave ausente). Recuperação manual necessária — não inicie nova cobrança.',
          inconclusivaPendente: { ...pendente },
          ...visao()
        };
      }
      const forma = String(pendente.forma_pagamento || '');
      const valor = round2(pendente.valor);
      if (!(valor > 0) || !formaEhEletronica(forma)) {
        return {
          ok: false,
          codigo: 'RECUPERACAO_INVALIDA',
          mensagem: 'Operação inconclusiva sem forma/valor recuperáveis.',
          ...visao()
        };
      }
      emCurso = true;
      formaEmCurso = forma;
      valorInformado = valor;
      parcelasCredito = Math.max(1, Math.trunc(Number(pendente.parcelas) || 1));
      estado = ESTADOS.PROCESSANDO;
      return {
        ok: true,
        codigo: 'RECUPERAR_INCONCLUSIVO',
        recuperarInconclusivo: true,
        forma,
        valor,
        parcelas: parcelasCredito,
        idempotency_key: pendente.idempotency_key,
        novaOperacao: false,
        vendaId,
        idLocalOrigem: pendente.idLocal,
        ...visao()
      };
    }

    function liberarProcessamentoSemRegistrar() {
      emCurso = false;
      formaEmCurso = null;
      valorInformado = null;
      estado = valorEmAberto() <= 0.009 && totalConfirmado() > 0.009
        ? ESTADOS.QUITADO
        : ESTADOS.AGUARDANDO_FORMA;
      return { ok: true, codigo: 'PROCESSAMENTO_LIBERADO', ...visao() };
    }

    /**
     * Timeout/abandono sem NSU: backend liberou nova cobrança — remove o bloqueio
     * RECUPERACAO_OBRIGATORIA da sessão (não inventa aprovação).
     */
    function descartarInconclusivaPendente(motivo) {
      const pendente = obterInconclusivaPendente();
      if (!pendente) {
        return liberarProcessamentoSemRegistrar();
      }
      const op = operacoes.find((o) => o.idLocal === pendente.idLocal);
      if (op) {
        op.estado = ESTADOS.RECUSADO;
        op.situacao = 'Timeout sem NSU — liberado';
        op.descartadoPor = String(motivo || 'TIMEOUT_SEM_NSU').slice(0, 80);
      }
      return liberarProcessamentoSemRegistrar();
    }

    function exportarPagamentosConfirmados() {
      return operacoes
        .filter((o) => o.estado === ESTADOS.CONFIRMADO)
        .map((o) => ({
          forma_pagamento: o.forma_pagamento,
          valor: o.valor,
          parcelas: o.parcelas || 1,
          tef_transacao_id: o.tef_transacao_id || null,
          nsu: o.nsu || null,
          autorizacao: o.autorizacao || null,
          idempotency_key: o.idempotency_key || null,
          idLocal: o.idLocal
        }));
    }

    function exportarPagamentosParaPrecalculoFiscal() {
      return operacoes
        .filter((operacao) => (
          operacao.estado === ESTADOS.CONFIRMADO
          && formaEhDinheiro(operacao.forma_pagamento)
        ))
        .map((pagamento) => ({
          forma_pagamento: pagamento.forma_pagamento,
          valor: round2(pagamento.valor),
          parcelas: 1,
          idempotency_key: pagamento.idLocal
        }));
    }

    function serializar() {
      return {
        v: 2,
        totalVenda,
        vendaId,
        persistenciasVenda,
        operacoes: snapshotOperacoes().filter((o) => o.estado === ESTADOS.CONFIRMADO)
      };
    }

    function restaurarDeSnapshot(snap) {
      if (!snap || !Array.isArray(snap.operacoes)) return iniciar();
      operacoes.length = 0;
      snap.operacoes.forEach((o) => {
        if (o && o.estado === ESTADOS.CONFIRMADO) {
          operacoes.push({ ...o });
        }
      });
      if (snap.vendaId != null) {
        const n = Number(snap.vendaId);
        if (Number.isInteger(n) && n > 0) vendaId = n;
      }
      if (snap.persistenciasVenda != null) {
        persistenciasVenda = Math.max(0, Number(snap.persistenciasVenda) || 0);
      }
      estado = valorEmAberto() <= 0.009 && totalConfirmado() > 0.009
        ? ESTADOS.QUITADO
        : ESTADOS.AGUARDANDO_FORMA;
      formaEmCurso = null;
      valorInformado = null;
      emCurso = false;
      return { ok: true, ...visao() };
    }

    return {
      ESTADOS,
      iniciar,
      escolherForma,
      cancelarTentativa,
      informarValor,
      validarValor,
      registrarEletronicoAprovado,
      registrarRecusa,
      registrarInconclusivo,
      prepararRecuperacaoInconclusiva,
      liberarProcessamentoSemRegistrar,
      descartarInconclusivaPendente,
      exportarPagamentosConfirmados,
      exportarPagamentosParaPrecalculoFiscal,
      restaurarDeSnapshot,
      serializar,
      definirVendaId,
      obterVendaId,
      obterContagemPersistenciasVenda,
      obterUltimaInconclusiva,
      obterInconclusivaPendente,
      exigeRecuperacaoInconclusiva,
      temEletronicoConfirmado,
      aguardandoConfirmacaoMultiTef,
      podeConfirmarFechamentoMultiTef,
      visao,
      totalConfirmado,
      valorEmAberto,
      podeFinalizar,
      podeFinalizarDinheiroNoLegado,
      formaEhDinheiro,
      formaEhEletronica,
      formaEhPixMercadoPago,
      rotuloForma
    };
  }

  return {
    ESTADOS,
    criar,
    formaEhDinheiro,
    formaEhEletronica,
    formaEhPixMercadoPago,
    rotuloForma,
    round2
  };
}));
