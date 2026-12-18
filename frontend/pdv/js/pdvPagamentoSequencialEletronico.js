/**
 * SEQ-02-S2 / COR-01 — Orquestração de pagamentos eletrônicos parciais.
 * Reutiliza processarPagamentoTEF / persistirVendaAguardandoTefPdv via deps injetáveis.
 * Não confirma multi-TEF (S3). Não executa NativeHost/DLL por si.
 * COR-01: PIX exige provedor explícito (pix_tef); sem mapeamento silencioso de "pix".
 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.PdvPagamentoSequencialEletronico = api;
}(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  function round2(valor) {
    return Math.round((Number(valor) + Number.EPSILON) * 100) / 100;
  }

  /**
   * Disponibilidade de PIX no contexto sequencial parcial.
   * Mercado Pago parcial: sempre indisponível (não implementado).
   * PIX TEF: somente quando a config TEF permitir.
   */
  function resolverDisponibilidadePixSequencial(opcoes) {
    const tefHabilitado = !!(opcoes && opcoes.tefHabilitado === true);
    return {
      mercadoPago: {
        disponivel: false,
        forma: 'pix',
        provedor: 'mercado_pago',
        rotulo: 'PIX Mercado Pago',
        motivo: 'PIX Mercado Pago não está disponível para pagamento parcial na composição sequencial.'
      },
      pixTef: {
        disponivel: tefHabilitado,
        forma: 'pix_tef',
        provedor: 'destaxa_tef',
        rotulo: 'PIX TEF (Destaxa)',
        motivo: tefHabilitado
          ? null
          : 'PIX TEF indisponível: TEF não habilitado na configuração do PDV.'
      }
    };
  }

  function normalizarFormaTef(forma, deps) {
    const f = String(forma || '').toLowerCase().trim();
    // COR-01: não encaminhar "pix" genérico → pix_tef (provedor deve ser explícito).
    if (f === 'pix' || f === 'pix_mp' || f === 'pix_mercado_pago') {
      return {
        ok: false,
        codigo: 'PIX_PROVEDOR_NAO_IDENTIFICADO',
        mensagem: 'Selecione PIX TEF (Destaxa). PIX genérico/Mercado Pago não é encaminhado silenciosamente.',
        tipoTef: null
      };
    }
    let tipo = f;
    if (deps && deps.normalizarTipoTef) {
      tipo = deps.normalizarTipoTef(f);
    } else if (f === 'debito') {
      tipo = 'cartao_debito';
    } else if (f === 'credito') {
      tipo = 'cartao_credito';
    }
    if (tipo === 'pix' || tipo === 'pix_mp') {
      return {
        ok: false,
        codigo: 'PIX_PROVEDOR_NAO_IDENTIFICADO',
        mensagem: 'Provedor PIX não identificado para composição sequencial.',
        tipoTef: null
      };
    }
    return { ok: true, tipoTef: tipo };
  }

  function classificarRetornoTef(retorno) {
    if (!retorno) {
      return { tipo: 'erro', aprovado: false, inconclusivo: false, recusado: true };
    }
    const statusRetorno = String(retorno.status || '').toLowerCase();
    const financeiro = String(retorno.financialState || '').toUpperCase();
    const sucessoFinanceiro = ['CONFIRMED_SUCCESS', 'SUCESSO_CONFIRMADO', 'APPROVED', 'APROVADO'].includes(financeiro);
    const capturado = String(retorno.nsu || '').trim() || String(retorno.autorizacao || '').trim();
    if (sucessoFinanceiro && (capturado || statusRetorno === 'aprovado' || retorno.sucesso === true)) {
      return { tipo: 'aprovado', aprovado: true, inconclusivo: false, recusado: false };
    }
    if ((retorno.aprovado === true || retorno.sucesso === true || statusRetorno === 'aprovado')
      && financeiro !== 'UNKNOWN'
      && financeiro !== 'PENDING'
      && statusRetorno !== 'pendente') {
      return { tipo: 'aprovado', aprovado: true, inconclusivo: false, recusado: false };
    }
    const codigoUp = String(retorno.codigo || '').toUpperCase();
    const semCaptura = !String(retorno.nsu || '').trim() && !String(retorno.autorizacao || '').trim();
    if (statusRetorno === 'nao_realizada'
      && semCaptura
      && retorno.inconclusivo !== true
      && financeiro !== 'UNKNOWN'
      && financeiro !== 'PENDING') {
      return { tipo: 'recusado', aprovado: false, inconclusivo: false, recusado: true, naoRealizada: true };
    }
    if (retorno.inconclusivo === true
      || codigoUp.includes('TIMEOUT')
      || String(retorno.status || '').toLowerCase() === 'pendente'
      || String(retorno.financialState || '').toUpperCase() === 'UNKNOWN') {
      return { tipo: 'inconclusivo', aprovado: false, inconclusivo: true, recusado: false };
    }
    if (retorno.autorizacaoIniciada === false) {
      return { tipo: 'bloqueio_pre', aprovado: false, inconclusivo: false, recusado: false };
    }
    return { tipo: 'recusado', aprovado: false, inconclusivo: false, recusado: true };
  }

  /**
   * Garante uma única venda aguardando TEF na sessão.
   * @returns {{ ok, vendaId, persistiuAgora, persistenciasVenda, codigo? }}
   */
  async function garantirVendaAguardando(sessao, deps) {
    const existente = sessao.obterVendaId && sessao.obterVendaId();
    if (Number.isInteger(Number(existente)) && Number(existente) > 0) {
      return {
        ok: true,
        vendaId: Number(existente),
        persistiuAgora: false,
        persistenciasVenda: sessao.obterContagemPersistenciasVenda()
      };
    }
    if (typeof deps.persistirVendaAguardandoTef !== 'function') {
      return { ok: false, codigo: 'PERSISTIR_AUSENTE', mensagem: 'Dependência persistirVendaAguardandoTef ausente.' };
    }
    // COR-07: montarPayload pode ser async (pré-cálculo fiscal igual ao unitário).
    const payloadBruto = typeof deps.montarPayloadVenda === 'function'
      ? deps.montarPayloadVenda()
      : (deps.payloadVenda || {});
    const payload = await Promise.resolve(payloadBruto);
    const pendente = await deps.persistirVendaAguardandoTef(payload);
    const vendaId = Number(
      (pendente && (pendente.venda_id || pendente.id)) || 0
    );
    if (!Number.isInteger(vendaId) || vendaId <= 0) {
      return { ok: false, codigo: 'VENDA_AGUARDANDO_SEM_ID', mensagem: 'Persistência sem venda_id.' };
    }
    const vinculo = sessao.definirVendaId(vendaId);
    if (!vinculo.ok) return vinculo;
    return {
      ok: true,
      vendaId,
      persistiuAgora: true,
      persistenciasVenda: sessao.obterContagemPersistenciasVenda()
    };
  }

  async function recomporComposicaoFiscal(deps, vendaId, idempotencyKey) {
    if (typeof deps.recomporComposicaoFiscal !== 'function') {
      return {
        sincronizada: false,
        valida: false,
        codigo: 'RECOMPOSICAO_FISCAL_AUSENTE'
      };
    }
    try {
      const resposta = await deps.recomporComposicaoFiscal(vendaId, {
        idempotency_key: idempotencyKey || null
      });
      return {
        sincronizada: resposta && resposta.sucesso === true,
        valida: resposta && resposta.composicao_fiscal_valida === true,
        codigo: resposta && resposta.codigo || null,
        resposta
      };
    } catch (error) {
      return {
        sincronizada: false,
        valida: false,
        codigo: error && error.codigo || 'RECOMPOSICAO_FISCAL_FALHOU',
        mensagem: error && error.message
      };
    }
  }

  /**
   * Executa uma fatia eletrônica parcial.
   * deps.processarPagamentoTEF(tipo, valor, parcelas, opcoes) — contrato PDV existente.
   * Recuperação: pedido.idempotency_key + novaOperacao false (não gera nova chave).
   */
  async function executarParcial(sessao, pedido, deps) {
    const depsSafe = deps || {};
    const forma = String(pedido.forma || '');
    const valor = round2(pedido.valor);
    const parcelas = Math.max(1, Math.trunc(Number(pedido.parcelas) || 1));
    const recuperacao = pedido.recuperacao === true || Boolean(pedido.idempotency_key);
    const novaOperacao = recuperacao ? false : (pedido.novaOperacao === true);

    if (!(valor > 0)) {
      sessao.liberarProcessamentoSemRegistrar && sessao.liberarProcessamentoSemRegistrar();
      return { ok: false, codigo: 'VALOR_INVALIDO' };
    }

    const norm = normalizarFormaTef(forma, depsSafe);
    if (!norm.ok) {
      sessao.liberarProcessamentoSemRegistrar && sessao.liberarProcessamentoSemRegistrar();
      return norm;
    }

    const garantia = await garantirVendaAguardando(sessao, depsSafe);
    if (!garantia.ok) {
      sessao.liberarProcessamentoSemRegistrar && sessao.liberarProcessamentoSemRegistrar();
      return garantia;
    }

    if (!recuperacao) {
      const composicaoAnterior = await recomporComposicaoFiscal(
        depsSafe,
        garantia.vendaId,
        null
      );
      if (!composicaoAnterior.sincronizada || !composicaoAnterior.valida) {
        sessao.liberarProcessamentoSemRegistrar && sessao.liberarProcessamentoSemRegistrar();
        return {
          ok: false,
          codigo: composicaoAnterior.codigo || 'COMPOSICAO_FISCAL_PREVIA_INVALIDA',
          mensagem: composicaoAnterior.mensagem || 'A composição fiscal anterior não foi validada; nenhuma nova cobrança foi iniciada.',
          vendaId: garantia.vendaId,
          composicaoFiscalSincronizada: composicaoAnterior.sincronizada,
          composicaoFiscalValida: composicaoAnterior.valida
        };
      }
    }

    const tipoTef = norm.tipoTef;
    if (typeof depsSafe.processarPagamentoTEF !== 'function') {
      sessao.liberarProcessamentoSemRegistrar && sessao.liberarProcessamentoSemRegistrar();
      return { ok: false, codigo: 'TEF_FN_AUSENTE' };
    }

    const opcoesTef = {
      venda_id: garantia.vendaId,
      novaOperacao: novaOperacao === true
    };
    if (pedido.idempotency_key) {
      opcoesTef.idempotency_key = pedido.idempotency_key;
      opcoesTef.novaOperacao = false;
    }
    if (recuperacao) {
      opcoesTef.recuperacao = true;
    }

    let retorno;
    try {
      retorno = await depsSafe.processarPagamentoTEF(tipoTef, valor, parcelas, opcoesTef);
    } catch (err) {
      const reg = sessao.registrarInconclusivo({
        forma,
        valor,
        parcelas,
        idempotency_key: pedido.idempotency_key || null
      });
      const composicao = await recomporComposicaoFiscal(
        depsSafe,
        garantia.vendaId,
        pedido.idempotency_key || null
      );
      return {
        ok: false,
        codigo: 'TEF_EXCECAO',
        mensagem: err && err.message,
        vendaId: garantia.vendaId,
        persistiuAgora: garantia.persistiuAgora,
        persistenciasVenda: garantia.persistenciasVenda,
        sessao: reg,
        recuperacao,
        composicaoFiscalSincronizada: composicao.sincronizada,
        composicaoFiscalValida: composicao.valida,
        codigoComposicaoFiscal: composicao.codigo
      };
    }

    const classe = classificarRetornoTef(retorno);
    const metaBase = {
      forma,
      valor,
      parcelas,
      tef_transacao_id: retorno && (retorno.transacao_id || retorno.transacaoId) || null,
      nsu: retorno && retorno.nsu || null,
      autorizacao: retorno && retorno.autorizacao || null,
      idempotency_key: retorno && retorno.idempotency_key || pedido.idempotency_key || null,
      bandeira: retorno && retorno.bandeira || null,
      adquirente: retorno && retorno.adquirente || null
    };

    if (classe.aprovado) {
      const reg = sessao.registrarEletronicoAprovado(metaBase);
      const composicao = await recomporComposicaoFiscal(
        depsSafe,
        garantia.vendaId,
        metaBase.idempotency_key
      );
      let confirmacaoMultiTef = null;
      let confirmacaoMultiTefExecutada = false;
      if (reg.aguardandoConfirmacaoMultiTef === true
        && typeof depsSafe.confirmarVendaSequencial === 'function'
        && composicao.sincronizada === true
        && composicao.valida === true) {
        try {
          confirmacaoMultiTef = await depsSafe.confirmarVendaSequencial(
            garantia.vendaId,
            retorno,
            { sequencial: true }
          );
          confirmacaoMultiTefExecutada = true;
        } catch (error) {
          confirmacaoMultiTef = {
            sucesso: false,
            codigo: error.codigo || error.code || 'SEQ_FECHAMENTO_FALHOU',
            error: error.message || 'Falha ao confirmar fechamento multi-TEF.'
          };
        }
      }
      return {
        ok: true,
        codigo: reg.codigo,
        aprovado: true,
        vendaId: garantia.vendaId,
        persistiuAgora: garantia.persistiuAgora,
        persistenciasVenda: garantia.persistenciasVenda,
        forma,
        tipo: tipoTef,
        modalidade: tipoTef,
        retorno,
        operacao: reg.operacao,
        sessao: reg,
        aguardandoConfirmacaoMultiTef: reg.aguardandoConfirmacaoMultiTef === true,
        confirmacaoMultiTefExecutada,
        confirmacaoMultiTef,
        recuperacao,
        composicaoFiscalSincronizada: composicao.sincronizada,
        composicaoFiscalValida: composicao.valida,
        codigoComposicaoFiscal: composicao.codigo,
        composicaoFiscalErro: composicao.mensagem || null
      };
    }

    if (classe.inconclusivo) {
      const reg = sessao.registrarInconclusivo({
        ...metaBase,
        retryAllowed: false
      });
      const composicao = await recomporComposicaoFiscal(
        depsSafe,
        garantia.vendaId,
        metaBase.idempotency_key
      );
      return {
        ok: false,
        codigo: 'TEF_INCONCLUSIVO',
        inconclusivo: true,
        vendaId: garantia.vendaId,
        persistiuAgora: garantia.persistiuAgora,
        persistenciasVenda: garantia.persistenciasVenda,
        retorno,
        operacao: reg.operacao,
        sessao: reg,
        confirmacaoMultiTefExecutada: false,
        recuperacao,
        composicaoFiscalSincronizada: composicao.sincronizada,
        composicaoFiscalValida: composicao.valida,
        codigoComposicaoFiscal: composicao.codigo,
        composicaoFiscalErro: composicao.mensagem || null
      };
    }

    if (classe.tipo === 'bloqueio_pre') {
      const reg = sessao.liberarProcessamentoSemRegistrar
        ? sessao.liberarProcessamentoSemRegistrar()
        : sessao.visao();
      return {
        ok: false,
        codigo: 'TEF_BLOQUEIO_PRE',
        vendaId: garantia.vendaId,
        persistiuAgora: garantia.persistiuAgora,
        persistenciasVenda: garantia.persistenciasVenda,
        retorno,
        sessao: reg,
        confirmacaoMultiTefExecutada: false,
        recuperacao
      };
    }

    const regRecusa = sessao.registrarRecusa(metaBase);
    const composicao = await recomporComposicaoFiscal(
      depsSafe,
      garantia.vendaId,
      metaBase.idempotency_key
    );
    return {
      ok: false,
      codigo: 'TEF_RECUSADO',
      recusado: true,
      vendaId: garantia.vendaId,
      persistiuAgora: garantia.persistiuAgora,
      persistenciasVenda: garantia.persistenciasVenda,
      retorno,
      operacao: regRecusa.operacao,
      sessao: regRecusa,
      confirmacaoMultiTefExecutada: false,
      recuperacao,
      composicaoFiscalSincronizada: composicao.sincronizada,
      composicaoFiscalValida: composicao.valida,
      codigoComposicaoFiscal: composicao.codigo,
      composicaoFiscalErro: composicao.mensagem || null
    };
  }

  return {
    round2,
    resolverDisponibilidadePixSequencial,
    normalizarFormaTef,
    classificarRetornoTef,
    garantirVendaAguardando,
    executarParcial
  };
}));
