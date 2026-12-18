'use strict';

/**
 * Máquina de estados visual do pagamento TEF.
 * Só avança com eventos reais e correlacionados. Não inventa porcentagem.
 *
 * Política de identidade:
 * - Antes do vínculo: só eventos locais do PDV (ENVIANDO) e infra SSE (CONECTADO).
 * - Eventos financeiros sem transacaoId são ignorados.
 * - Identidade só entra por VINCULO_IDENTIDADE local ou contexto inicial.
 * - Depois do vínculo: exige identidade exata; sem id ou id diferente → ignorados.
 * - Eventos com id antes do vínculo ficam em buffer e só aplicam após o vínculo certo.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PdvTefProgressoVisual = factory();
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const ETAPAS = Object.freeze([
    'ENVIANDO',
    'AGUARDANDO_COMUNICACAO',
    'AGUARDANDO_CARTAO',
    'PROCESSANDO',
    'RESULTADO_RECEBIDO',
    'PERSISTINDO_VENDA',
    'VINCULADO',
    'CONCLUIDO'
  ]);

  const MENSAGENS = Object.freeze({
    ENVIANDO: 'Enviando para o terminal…',
    AGUARDANDO_COMUNICACAO: 'Aguardando comunicação…',
    AGUARDANDO_CARTAO: 'Insira ou aproxime o cartão.',
    DIGITE_SENHA: 'Digite a senha no terminal.',
    PROCESSANDO: 'Aguardando pagamento...',
    APROVADO: 'Pagamento confirmado!',
    NEGADO: 'Pagamento não aprovado.',
    CANCELADO: 'Pagamento cancelado.',
    VERIFICANDO: 'Verificando pagamento anterior...',
    AUTORIZACAO_NAO_INICIADA: 'Preparando pagamento PIX...',
    BLOQUEIO_UNKNOWN_FINAL: 'Verificando pagamento anterior... Aguarde antes de tentar novamente.',
    PERSISTINDO_VENDA: 'Gravando a venda…',
    VINCULADO: 'Pagamento vinculado à venda…',
    CONCLUIDO: 'Venda concluída.',
    FALHA_VENDA: 'Pagamento confirmado! Falha ao gravar a venda — a aprovação foi preservada.',
    CANCELANDO_PIX: 'Cancelando pagamento...'
  });

  const ORDEM = Object.freeze(ETAPAS.reduce((mapa, etapa, indice) => {
    mapa[etapa] = indice;
    return mapa;
  }, {}));

  const EVENTOS_LOCAIS = Object.freeze({
    ENVIANDO: true,
    TX_ENVIADA: true,
    PAGAR_INICIADO: true,
    VINCULO_IDENTIDADE: true,
    AUTORIZACAO_NAO_INICIADA: true,
    BLOQUEIO_PRE_AUTORIZACAO: true,
    PERSISTINDO_VENDA: true,
    VENDA_ENVIADA: true,
    FALHA_VENDA: true,
    VENDA_FALHOU: true,
    TEF_VINCULADO: true,
    VINCULADO: true,
    VENDA_CONCLUIDA: true,
    CANCELADO: true,
    CANCELAR_TENTATIVA: true,
    BLOQUEIO_UNKNOWN_FINAL: true,
    CONCLUIDO: true
  });

  // Controles do operador: sempre aceitos localmente (não dependem de identidade TEF).
  const EVENTOS_CONTROLE_OPERADOR = Object.freeze({
    CANCELAR_TENTATIVA: true,
    CANCELADO: true,
    BLOQUEIO_UNKNOWN_FINAL: true,
    AUTORIZACAO_NAO_INICIADA: true,
    BLOQUEIO_PRE_AUTORIZACAO: true
  });

  const EVENTOS_INFRA = Object.freeze({
    CONECTADO: true,
    AGUARDANDO_COMUNICACAO: true,
    HOST_PRONTO: true
  });

  const EVENTOS_FINANCEIROS = Object.freeze({
    INSIRA_CARTAO: true,
    APROXIME_CARTAO: true,
    AGUARDANDO_CARTAO: true,
    AGUARDE: true,
    DIGITE_SENHA: true,
    PROCESSANDO: true,
    REMOVA_CARTAO: true,
    TIMEOUT: true,
    TEF_UNKNOWN: true,
    ERRO_COMUNICACAO: true,
    NEGADO: true,
    TRANSACAO_NEGADA: true,
    TRANSACAO_CANCELADA: true,
    APROVADO: true,
    TRANSACAO_APROVADA: true
  });

  function idDoEvento(evento = {}) {
    if (evento.transacaoId != null && evento.transacaoId !== '') return String(evento.transacaoId);
    if (evento.transacao_id != null && evento.transacao_id !== '') return String(evento.transacao_id);
    return null;
  }

  function tipoDoEvento(evento = {}) {
    return String(evento.tipo || evento.estado || evento.event || '').toUpperCase();
  }

  function ehLocal(evento = {}) {
    const fonte = String(evento.fonte || evento.origem || '').toLowerCase();
    return fonte === 'local' || fonte === 'pdv';
  }

  function criarSessao(contexto = {}) {
    return {
      valor: Number(contexto.valor || 0),
      modalidade: String(contexto.modalidade || contexto.tipo || ''),
      terminal: String(contexto.terminal || contexto.terminalNome || 'Terminal TEF'),
      transacaoId: contexto.transacaoId != null ? String(contexto.transacaoId) : null,
      etapa: null,
      mensagem: '',
      indeterminado: false,
      resultadoFinanceiro: null,
      vendaId: null,
      tefVinculada: false,
      permitirNovaTentativa: false,
      concluido: false,
      verificando: false,
      autorizacaoNaoIniciada: false,
      bloqueioRecuperacao: false,
      eventos: [],
      eventosIgnorados: 0,
      bufferPendentes: []
    };
  }

  function decidirAceite(sessao, evento = {}) {
    const tipo = tipoDoEvento(evento);
    const id = idDoEvento(evento);
    const local = ehLocal(evento);

    if (local && (EVENTOS_CONTROLE_OPERADOR[tipo] || evento.forcarOperador === true)) {
      return { aceitar: true, controleOperador: true };
    }

    if (tipo === 'VINCULO_IDENTIDADE') {
      if (!id) {
        return { aceitar: false, motivo: 'vinculo_sem_identidade_local' };
      }
      // Teste 17: SSE pode vincular cedo (QR em leitura) se ainda não houver identidade.
      // Fonte local continua preferencial; SSE só preenche lacuna — nunca sobrescreve.
      if (!local && sessao.transacaoId) {
        if (String(sessao.transacaoId) !== id) {
          return { aceitar: false, motivo: 'vinculo_conflito' };
        }
        return { aceitar: true, vincular: id };
      }
      if (!local && !sessao.transacaoId) {
        return { aceitar: true, vincular: id };
      }
      if (!local) {
        return { aceitar: false, motivo: 'vinculo_sem_identidade_local' };
      }
      if (sessao.transacaoId && String(sessao.transacaoId) !== id) {
        return { aceitar: false, motivo: 'vinculo_conflito' };
      }
      return { aceitar: true, vincular: id };
    }

    if (!sessao.transacaoId) {
      if (EVENTOS_LOCAIS[tipo] && local && !EVENTOS_FINANCEIROS[tipo]) {
        return { aceitar: true };
      }
      if (EVENTOS_INFRA[tipo]) {
        return { aceitar: true, infra: true };
      }
      if (id && EVENTOS_FINANCEIROS[tipo]) {
        return { aceitar: false, buffer: true, motivo: 'financeiro_antes_do_vinculo' };
      }
      return { aceitar: false, motivo: 'sem_identidade_antes_do_vinculo' };
    }

    if (!id) {
      if (EVENTOS_INFRA[tipo]) return { aceitar: true, infra: true };
      // Resultado HTTP local da operação atual: aceito após o vínculo.
      if (local && (EVENTOS_LOCAIS[tipo] || EVENTOS_FINANCEIROS[tipo])) {
        return { aceitar: true };
      }
      return { aceitar: false, motivo: 'sem_identidade_apos_vinculo' };
    }

    if (String(sessao.transacaoId) !== id) {
      return { aceitar: false, motivo: 'outra_transacao' };
    }
    return { aceitar: true };
  }

  function avancarEtapa(sessao, destino) {
    if (!destino || ORDEM[destino] == null) return false;
    if (sessao.verificando && destino !== 'VERIFICANDO' && destino !== sessao.etapa) {
      if (destino === 'CONCLUIDO' || destino === 'VINCULADO' || destino === 'PERSISTINDO_VENDA') return false;
    }
    if (sessao.etapa == null) {
      sessao.etapa = destino;
      return true;
    }
    if (destino === sessao.etapa) return false;
    if (ORDEM[destino] < ORDEM[sessao.etapa]) return false;
    sessao.etapa = destino;
    return true;
  }

  function marcarVerificacao(sessao, mensagem) {
    sessao.verificando = true;
    sessao.indeterminado = true;
    sessao.permitirNovaTentativa = false;
    sessao.concluido = false;
    sessao.mensagem = mensagem || MENSAGENS.VERIFICANDO;
    if (sessao.resultadoFinanceiro !== 'CONFIRMED_DENIED') {
      sessao.resultadoFinanceiro = sessao.resultadoFinanceiro || 'UNKNOWN';
    }
  }

  function aplicarEventoInterno(sessao, evento = {}) {
    const tipo = tipoDoEvento(evento);
    const codigo = String(evento.codigo || '').toUpperCase();
    const financialState = String(evento.financialState || '').toUpperCase();

    sessao.eventos.push({
      tipo,
      codigo: codigo || null,
      financialState: financialState || null,
      transacaoId: sessao.transacaoId,
      vendaId: evento.vendaId != null ? evento.vendaId : null,
      tefVinculada: evento.tefVinculada === true,
      fonte: evento.fonte || evento.origem || null,
      timestamp: evento.timestamp || null
    });

    if (tipo === 'ENVIANDO' || tipo === 'TX_ENVIADA' || tipo === 'PAGAR_INICIADO') {
      if (avancarEtapa(sessao, 'ENVIANDO') || sessao.etapa === 'ENVIANDO') {
        sessao.mensagem = MENSAGENS.ENVIANDO;
        sessao.indeterminado = true;
      }
      return snapshot(sessao);
    }

    if (tipo === 'AUTORIZACAO_NAO_INICIADA' || tipo === 'BLOQUEIO_PRE_AUTORIZACAO'
      || codigo === 'TEF_CONTEXTO_FISCAL_AUSENTE'
      || codigo.indexOf('TEF_CONTEXTO_') === 0
      || codigo.indexOf('DESTAXA_AMBIENTE_') === 0) {
      // TEF-14 / pré-CRT: estado terminal visual — sem UNKNOWN e sem processamento.
      const mensagem = typeof evento.mensagem === 'string' ? evento.mensagem.trim() : '';
      sessao.etapa = null;
      sessao.bufferPendentes = [];
      sessao.mensagem = mensagem
        ? mensagem.slice(0, 500)
        : MENSAGENS.AUTORIZACAO_NAO_INICIADA;
      sessao.indeterminado = false;
      sessao.verificando = false;
      sessao.concluido = false;
      sessao.permitirNovaTentativa = true;
      sessao.resultadoFinanceiro = null;
      sessao.autorizacaoNaoIniciada = true;
      sessao.bloqueioRecuperacao = false;
      return snapshot(sessao);
    }

    if (tipo === 'CONECTADO' || tipo === 'AGUARDANDO_COMUNICACAO' || tipo === 'HOST_PRONTO') {
      if (avancarEtapa(sessao, 'AGUARDANDO_COMUNICACAO')) {
        sessao.mensagem = MENSAGENS.AGUARDANDO_COMUNICACAO;
        sessao.indeterminado = true;
      }
      return snapshot(sessao);
    }

    if (tipo === 'INSIRA_CARTAO' || tipo === 'APROXIME_CARTAO' || tipo === 'AGUARDANDO_CARTAO' || tipo === 'AGUARDE') {
      if (avancarEtapa(sessao, 'AGUARDANDO_CARTAO') || sessao.etapa === 'AGUARDANDO_CARTAO') {
        sessao.mensagem = MENSAGENS.AGUARDANDO_CARTAO;
        sessao.indeterminado = true;
      }
      return snapshot(sessao);
    }

    if (tipo === 'DIGITE_SENHA') {
      if (avancarEtapa(sessao, 'AGUARDANDO_CARTAO') || sessao.etapa === 'AGUARDANDO_CARTAO') {
        sessao.mensagem = MENSAGENS.DIGITE_SENHA;
        sessao.indeterminado = true;
      }
      return snapshot(sessao);
    }

    if (tipo === 'PROCESSANDO' || tipo === 'REMOVA_CARTAO') {
      if (avancarEtapa(sessao, 'PROCESSANDO') || sessao.etapa === 'PROCESSANDO') {
        const msgCustom = typeof evento.mensagem === 'string' ? evento.mensagem.trim() : '';
        sessao.mensagem = msgCustom
          ? msgCustom.slice(0, 500)
          : MENSAGENS.PROCESSANDO;
        sessao.indeterminado = true;
      }
      return snapshot(sessao);
    }

    if (tipo === 'BLOQUEIO_UNKNOWN_FINAL' || codigo === 'TEF_RESULTADO_DESCONHECIDO') {
      avancarEtapa(sessao, 'RESULTADO_RECEBIDO');
      sessao.verificando = true;
      sessao.bloqueioRecuperacao = true;
      sessao.indeterminado = false;
      sessao.concluido = false;
      sessao.permitirNovaTentativa = false;
      sessao.autorizacaoNaoIniciada = false;
      sessao.resultadoFinanceiro = 'UNKNOWN';
      sessao.mensagem = MENSAGENS.BLOQUEIO_UNKNOWN_FINAL;
      return snapshot(sessao);
    }

    if (
      tipo === 'TIMEOUT'
      || tipo === 'TEF_UNKNOWN'
      || tipo === 'ERRO_COMUNICACAO'
      || financialState === 'UNKNOWN'
      || codigo === 'TIMEOUT'
      || codigo === 'TEF_UNKNOWN'
      || codigo === 'TEF_NETWORK'
      || evento.inconclusivo === true
    ) {
      if (evento.finalizarConsulta === true || evento.bloqueioRecuperacao === true) {
        avancarEtapa(sessao, 'RESULTADO_RECEBIDO');
        sessao.verificando = true;
        sessao.bloqueioRecuperacao = true;
        sessao.indeterminado = false;
        sessao.permitirNovaTentativa = false;
        sessao.resultadoFinanceiro = 'UNKNOWN';
        sessao.mensagem = MENSAGENS.BLOQUEIO_UNKNOWN_FINAL;
        return snapshot(sessao);
      }
      marcarVerificacao(sessao, MENSAGENS.VERIFICANDO);
      return snapshot(sessao);
    }

    if (
      tipo === 'CANCELADO'
      || tipo === 'TRANSACAO_CANCELADA'
      || tipo === 'CANCELAR_TENTATIVA'
      || financialState === 'CONFIRMED_CANCELLED'
      || financialState === 'CANCELLED'
    ) {
      // Operador pode confirmar cancelamento mesmo após UNKNOWN visual.
      if (sessao.verificando && evento.forcarOperador !== true && !EVENTOS_CONTROLE_OPERADOR[tipo]) {
        return snapshot(sessao);
      }
      avancarEtapa(sessao, 'RESULTADO_RECEBIDO');
      sessao.resultadoFinanceiro = 'CONFIRMED_CANCELLED';
      sessao.mensagem = MENSAGENS.CANCELADO;
      sessao.indeterminado = false;
      sessao.permitirNovaTentativa = true;
      sessao.verificando = false;
      sessao.bloqueioRecuperacao = false;
      return snapshot(sessao);
    }

    if (tipo === 'NEGADO' || tipo === 'TRANSACAO_NEGADA' || financialState === 'CONFIRMED_DENIED') {
      if (sessao.verificando && evento.forcarOperador !== true) return snapshot(sessao);
      avancarEtapa(sessao, 'RESULTADO_RECEBIDO');
      sessao.resultadoFinanceiro = 'CONFIRMED_DENIED';
      sessao.mensagem = MENSAGENS.NEGADO;
      sessao.indeterminado = false;
      sessao.permitirNovaTentativa = true;
      sessao.verificando = false;
      sessao.bloqueioRecuperacao = false;
      return snapshot(sessao);
    }

    if (tipo === 'APROVADO' || tipo === 'TRANSACAO_APROVADA' || financialState === 'CONFIRMED_SUCCESS') {
      if (sessao.verificando && evento.forcarOperador !== true) return snapshot(sessao);
      avancarEtapa(sessao, 'RESULTADO_RECEBIDO');
      sessao.resultadoFinanceiro = 'CONFIRMED_SUCCESS';
      sessao.mensagem = MENSAGENS.APROVADO;
      sessao.indeterminado = false;
      sessao.verificando = false;
      sessao.bloqueioRecuperacao = false;
      sessao.permitirNovaTentativa = false;
      return snapshot(sessao);
    }

    if (tipo === 'PERSISTINDO_VENDA' || tipo === 'VENDA_ENVIADA') {
      if (sessao.resultadoFinanceiro !== 'CONFIRMED_SUCCESS') return snapshot(sessao);
      avancarEtapa(sessao, 'PERSISTINDO_VENDA');
      sessao.mensagem = MENSAGENS.PERSISTINDO_VENDA;
      sessao.indeterminado = true;
      return snapshot(sessao);
    }

    if (tipo === 'FALHA_VENDA' || tipo === 'VENDA_FALHOU') {
      if (sessao.resultadoFinanceiro === 'CONFIRMED_SUCCESS') {
        sessao.mensagem = MENSAGENS.FALHA_VENDA;
        sessao.indeterminado = false;
        sessao.concluido = false;
        sessao.permitirNovaTentativa = false;
      }
      return snapshot(sessao);
    }

    if (tipo === 'TEF_VINCULADO' || tipo === 'VINCULADO') {
      if (sessao.resultadoFinanceiro !== 'CONFIRMED_SUCCESS') return snapshot(sessao);
      if (evento.vendaId == null && sessao.vendaId == null) return snapshot(sessao);
      sessao.vendaId = evento.vendaId != null ? evento.vendaId : sessao.vendaId;
      sessao.tefVinculada = true;
      avancarEtapa(sessao, 'VINCULADO');
      sessao.mensagem = MENSAGENS.VINCULADO;
      sessao.indeterminado = false;
      return snapshot(sessao);
    }

    if (tipo === 'VENDA_CONCLUIDA' || tipo === 'CONCLUIDO') {
      const vendaId = evento.vendaId != null ? evento.vendaId : sessao.vendaId;
      const vinculada = evento.tefVinculada === true || sessao.tefVinculada === true;
      if (!vendaId || !vinculada || sessao.resultadoFinanceiro !== 'CONFIRMED_SUCCESS') {
        return snapshot(sessao);
      }
      if (sessao.verificando) return snapshot(sessao);
      sessao.vendaId = vendaId;
      sessao.tefVinculada = true;
      avancarEtapa(sessao, 'CONCLUIDO');
      sessao.mensagem = MENSAGENS.CONCLUIDO;
      sessao.indeterminado = false;
      sessao.concluido = true;
      sessao.permitirNovaTentativa = false;
      return snapshot(sessao);
    }

    if (tipo === 'VINCULO_IDENTIDADE') {
      return snapshot(sessao);
    }

    return snapshot(sessao);
  }

  function drenarBuffer(sessao) {
    if (!sessao.transacaoId || !Array.isArray(sessao.bufferPendentes) || !sessao.bufferPendentes.length) {
      return;
    }
    const pendentes = sessao.bufferPendentes.splice(0, sessao.bufferPendentes.length);
    for (const item of pendentes) {
      const id = idDoEvento(item);
      if (!id || String(id) !== String(sessao.transacaoId)) {
        sessao.eventosIgnorados += 1;
        continue;
      }
      aplicarEventoInterno(sessao, item);
    }
  }

  function aplicarEvento(sessao, evento = {}) {
    if (!sessao || typeof sessao !== 'object') {
      throw new Error('Sessão visual TEF ausente');
    }
    const decisao = decidirAceite(sessao, evento);
    if (!decisao.aceitar) {
      if (decisao.buffer) {
        sessao.bufferPendentes.push({ ...evento });
      }
      sessao.eventosIgnorados += 1;
      return snapshot(sessao);
    }
    if (decisao.vincular) {
      sessao.transacaoId = String(decisao.vincular);
      aplicarEventoInterno(sessao, evento);
      drenarBuffer(sessao);
      return snapshot(sessao);
    }
    return aplicarEventoInterno(sessao, evento);
  }

  function snapshot(sessao) {
    const indice = sessao.etapa == null ? -1 : ORDEM[sessao.etapa];
    return {
      valor: sessao.valor,
      modalidade: sessao.modalidade,
      terminal: sessao.terminal,
      transacaoId: sessao.transacaoId,
      etapa: sessao.etapa,
      mensagem: sessao.mensagem,
      indeterminado: sessao.indeterminado === true,
      resultadoFinanceiro: sessao.resultadoFinanceiro,
      vendaId: sessao.vendaId,
      tefVinculada: sessao.tefVinculada === true,
      permitirNovaTentativa: sessao.permitirNovaTentativa === true,
      concluido: sessao.concluido === true,
      verificando: sessao.verificando === true,
      eventosIgnorados: Number(sessao.eventosIgnorados || 0),
      bufferPendentes: Array.isArray(sessao.bufferPendentes) ? sessao.bufferPendentes.length : 0,
      autorizacaoNaoIniciada: sessao.autorizacaoNaoIniciada === true,
      bloqueioRecuperacao: sessao.bloqueioRecuperacao === true,
      // Cancelar permanece disponível em UNKNOWN intermediário (verificando);
      // só some após BLOQUEIO_UNKNOWN_FINAL / resultado confirmado.
      permitirCancelarTentativa: sessao.concluido !== true
        && sessao.bloqueioRecuperacao !== true
        && sessao.autorizacaoNaoIniciada !== true
        && sessao.permitirNovaTentativa !== true
        && sessao.resultadoFinanceiro !== 'CONFIRMED_SUCCESS'
        && sessao.resultadoFinanceiro !== 'CONFIRMED_CANCELLED'
        && sessao.resultadoFinanceiro !== 'CONFIRMED_DENIED',
      encerrarStream: sessao.concluido === true
        || sessao.permitirNovaTentativa === true
        || sessao.verificando === true
        || sessao.bloqueioRecuperacao === true
        || sessao.autorizacaoNaoIniciada === true
        || sessao.mensagem === MENSAGENS.FALHA_VENDA
        || sessao.mensagem === MENSAGENS.AUTORIZACAO_NAO_INICIADA
        || sessao.mensagem === MENSAGENS.BLOQUEIO_UNKNOWN_FINAL
        || sessao.mensagem === MENSAGENS.CANCELADO
        || sessao.mensagem === MENSAGENS.NEGADO,
      etapas: ETAPAS.map((nome, i) => ({
        nome,
        // Pré-CRT / não iniciado: nenhuma etapa fica "ativa" como se ainda processasse.
        ativa: !sessao.autorizacaoNaoIniciada && nome === sessao.etapa,
        concluida: indice >= 0 && i <= indice && nome !== 'CONCLUIDO'
          ? i < indice || (nome === sessao.etapa && sessao.concluido)
          : (nome === 'CONCLUIDO' && sessao.concluido === true),
        aguardando: !sessao.autorizacaoNaoIniciada
          && nome === sessao.etapa
          && sessao.indeterminado === true
      })),
      progressoPercentual: null
    };
  }

  return {
    ETAPAS,
    MENSAGENS,
    EVENTOS_LOCAIS,
    EVENTOS_CONTROLE_OPERADOR,
    EVENTOS_INFRA,
    EVENTOS_FINANCEIROS,
    criarSessao,
    decidirAceite,
    aplicarEvento,
    snapshot
  };
}));
