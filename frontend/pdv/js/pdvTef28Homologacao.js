'use strict';

/**
 * Liberação restrita TEF-28 / TEF-53 no PDV (PIX / débito / crédito).
 * Gate global DESTAXA_REAL_TRANSACTION_ENABLED permanece OFF.
 * Não chama /pix/* (Mercado Pago/Stone). Não inicia EST.
 */
(function (root) {
  const SLOTS = Object.freeze({
    cartao_debito: 'TEF27-DEBITO',
    debito: 'TEF27-DEBITO',
    cartao_credito: 'TEF27-CREDITO',
    credito: 'TEF27-CREDITO',
    pix: 'TEF27-PIX',
    pix_tef: 'TEF27-PIX'
  });

  const FRASE_ATIVACAO = 'CONFIRMO HOMOLOGACAO TEF28 TRES VENDAS REAIS';
  const ROTA_RUNTIME_READONLY = '/tef/homologacao-tef28/estado-runtime-readonly';
  const CAMPO_CREDENCIAL = /(authorization|cookie|token|password|senha|secret|api[_-]?key)/i;

  const ESTADOS_INCONCLUSIVOS = Object.freeze([
    'PAGAMENTO_EM_CURSO',
    'AGUARDANDO_CONFIRMACAO_PAGAMENTO',
    'BLOQUEADO_RECONCILIACAO'
  ]);

  function apiUrl() {
    return (typeof API_URL !== 'undefined' && API_URL) ? API_URL : '/api';
  }

  function token() {
    return localStorage.getItem('token') || sessionStorage.getItem('token') || '';
  }

  function normalizarModalidade(tipo) {
    const t = String(tipo || '').toLowerCase().trim();
    if (t === 'debito' || t === 'cartao_debito') return 'cartao_debito';
    if (t === 'credito' || t === 'cartao_credito') return 'cartao_credito';
    if (t === 'pix' || t === 'pix_tef') return 'pix';
    return t;
  }

  function slotIdParaTipo(tipo) {
    const t = String(tipo || '').toLowerCase().trim();
    return SLOTS[t] || null;
  }

  function rotuloModalidade(mod) {
    const m = normalizarModalidade(mod);
    if (m === 'cartao_debito') return 'DÉBITO';
    if (m === 'cartao_credito') return 'CRÉDITO';
    if (m === 'pix') return 'PIX Destaxa';
    return String(mod || '').toUpperCase();
  }

  /** Título curto da preparação (TEF-MIXED-03) — nunca forçar PIX. */
  function tituloPreparacaoModalidade(mod) {
    const m = normalizarModalidade(mod);
    if (m === 'cartao_debito') return 'Preparando pagamento DÉBITO...';
    if (m === 'cartao_credito') return 'Preparando pagamento CRÉDITO...';
    if (m === 'pix') return 'Preparando pagamento PIX...';
    return `Preparando pagamento ${rotuloModalidade(m)}...`;
  }

  /** Última liberação do gate (evita 2º window.confirm na mesma cobrança). */
  let _liberacaoGateConfirmada = null;

  async function fetchJson(path, opts = {}) {
    const response = await fetch(`${apiUrl()}${path}`, {
      ...opts,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token()}`,
        Accept: 'application/json',
        ...(opts.headers || {})
      }
    });
    const data = await response.json().catch(() => ({}));
    return { response, data };
  }

  async function obterStatusTef28() {
    const { response, data } = await fetchJson('/tef/homologacao-tef28/status');
    if (!response.ok || data.sucesso === false) {
      return {
        ok: false,
        codigo: 'TEF28_STATUS_FALHOU',
        mensagem: data.error || data.mensagem || 'Falha ao consultar status TEF-28.'
      };
    }
    return { ok: true, ...data };
  }

  function sanitizarRespostaRuntimeReadOnly(valor) {
    if (Array.isArray(valor)) {
      return valor.map(sanitizarRespostaRuntimeReadOnly);
    }
    if (valor && typeof valor === 'object') {
      return Object.keys(valor).reduce((resultado, chave) => {
        resultado[chave] = CAMPO_CREDENCIAL.test(chave)
          ? '[REDACTED]'
          : sanitizarRespostaRuntimeReadOnly(valor[chave]);
        return resultado;
      }, {});
    }
    if (typeof valor === 'string') {
      return valor
        .replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [REDACTED]')
        .replace(/\b(?:set-cookie|cookie)\s*:\s*[^\r\n]+/gi, 'Cookie: [REDACTED]');
    }
    return valor;
  }

  async function consultarEstadoRuntimeReadOnly() {
    const consultadoEm = new Date().toISOString();
    try {
      const { response, data } = await fetchJson(ROTA_RUNTIME_READONLY, {
        credentials: 'omit'
      });
      const resposta = sanitizarRespostaRuntimeReadOnly(data);
      const json = JSON.stringify({
        consultadoEm,
        httpStatus: response.status,
        resposta
      }, null, 2);
      return {
        ok: response.ok && data?.sucesso !== false,
        httpStatus: response.status,
        consultadoEm,
        resposta,
        json
      };
    } catch (error) {
      const mensagem = error && error.message
        ? String(error.message)
        : String(error || 'Falha de comunicação ao consultar o runtime TEF-28.');
      const resposta = sanitizarRespostaRuntimeReadOnly({ error: mensagem });
      const json = JSON.stringify({
        consultadoEm,
        httpStatus: null,
        resposta
      }, null, 2);
      return {
        ok: false,
        httpStatus: null,
        consultadoEm,
        resposta,
        json
      };
    }
  }

  async function copiarJsonRuntimeReadOnly(json) {
    let textoSeguro;
    try {
      textoSeguro = JSON.stringify(
        sanitizarRespostaRuntimeReadOnly(JSON.parse(String(json || ''))),
        null,
        2
      );
    } catch (_) {
      return false;
    }
    try {
      if (root.navigator?.clipboard
        && typeof root.navigator.clipboard.writeText === 'function') {
        await root.navigator.clipboard.writeText(textoSeguro);
        return true;
      }
      if (!root.document || typeof root.document.execCommand !== 'function') return false;
      const textarea = root.document.createElement('textarea');
      textarea.value = textoSeguro;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'fixed';
      textarea.style.left = '-9999px';
      root.document.body.appendChild(textarea);
      try {
        textarea.select();
        return root.document.execCommand('copy') === true;
      } finally {
        root.document.body.removeChild(textarea);
      }
    } catch (_) {
      return false;
    }
  }

  function resumirSlots(sessao) {
    const slots = (sessao && sessao.slots) || {};
    return ['TEF27-DEBITO', 'TEF27-CREDITO', 'TEF27-PIX'].map((id) => {
      const s = slots[id] || null;
      const pag = s && s.fases && s.fases.PAGAMENTO ? s.fases.PAGAMENTO : null;
      return {
        slotId: id,
        modalidade: s ? s.modalidade : null,
        estado: s ? s.estado : 'AUSENTE',
        vendaId: s ? s.vendaId : null,
        permitStatus: pag ? pag.status : null,
        operacao: pag ? pag.operacao : null
      };
    });
  }

  /** Libera o event loop do renderer antes de window.confirm (Electron + Bootstrap). */
  function cederUiAntesDoConfirm() {
    return new Promise((resolve) => {
      const concluir = () => setTimeout(resolve, 40);
      if (typeof root.requestAnimationFrame === 'function') {
        root.requestAnimationFrame(concluir);
      } else {
        concluir();
      }
    });
  }

  /**
   * TEF-53 — decisão única do operador: liberar gate + confirmar cobrança.
   * TEF-MIXED-03: um único window.confirm (sem duplicar diálogo).
   * Não inicia TX_START. Exibe modalidade real, valor e finalidade.
   */
  async function pedirLiberacaoGateHomologacao({ modalidade, valor, vendaId, slotId, slotEstado, permitStatus }) {
    // DESTAXA-PIX-15 — UI operador sem jargão técnico (slot/permit ficam só no console).
    try {
      console.info('[TEF28] liberação', { modalidade, vendaId, slotId, slotEstado, permitStatus });
    } catch (_) { /* ignore */ }
    await cederUiAntesDoConfirm();
    const rotulo = rotuloModalidade(modalidade);
    const texto = [
      tituloPreparacaoModalidade(modalidade),
      '',
      `Forma: ${rotulo}`,
      `Valor: R$ ${Number(valor).toFixed(2)}`,
      `Venda: #${vendaId}`,
      '',
      'Deseja continuar com este pagamento?',
      '',
      '[OK = Sim]  [Cancelar = Não]'
    ].join('\n');
    const ok = window.confirm(texto) === true;
    _liberacaoGateConfirmada = ok
      ? {
        modalidade: normalizarModalidade(modalidade),
        valor: Number(valor),
        vendaId: Number(vendaId),
        slotId: String(slotId || ''),
        ts: Date.now()
      }
      : null;
    return ok;
  }

  /**
   * TEF-53 — confirmação explícita do operador (flag confirmacao_manual_operador).
   * TEF-MIXED-03: reutiliza a decisão única da liberação do gate na mesma cobrança;
   * só abre novo confirm se a liberação não tiver ocorrido neste fluxo.
   */
  function pedirConfirmacaoOperador({ modalidade, valor, vendaId, slotId }) {
    try {
      console.info('[TEF28] confirmação operador', { modalidade, vendaId, slotId });
    } catch (_) { /* ignore */ }
    const lib = _liberacaoGateConfirmada;
    const mesmaCobranca = lib
      && lib.modalidade === normalizarModalidade(modalidade)
      && Math.abs(Number(lib.valor) - Number(valor)) < 0.009
      && Number(lib.vendaId) === Number(vendaId)
      && String(lib.slotId || '') === String(slotId || '')
      && (Date.now() - Number(lib.ts || 0)) < 120000;
    if (mesmaCobranca) {
      _liberacaoGateConfirmada = null;
      return true;
    }
    const rotulo = rotuloModalidade(modalidade);
    const texto = [
      tituloPreparacaoModalidade(modalidade),
      '',
      'Confirmar pagamento?',
      '',
      `Forma: ${rotulo}`,
      `Valor: R$ ${Number(valor).toFixed(2)}`,
      `Venda: #${vendaId}`,
      '',
      'Sim = continuar. Não = voltar sem cobrar.'
    ].join('\n');
    return window.confirm(texto) === true;
  }

  function pedirSenhaAdminSeNecessario(data) {
    if (!data || data.requer_senha_admin !== true) return null;
    const senha = window.prompt(
      'Confirme com a senha de administrador para continuar:'
    );
    return senha != null && String(senha).trim() !== '' ? String(senha) : null;
  }

  function mensagemSlotInconclusivo(slotId, estado, permitStatus) {
    // TEF-HML-VALOR-02 — detalhes de slot/permit só no console; UX sem teto R$1,00.
    try {
      console.warn('[TEF28] pendência interna', { slotId, estado, permitStatus });
    } catch (_) { /* ignore */ }
    return 'Há um pagamento de homologação anterior ainda pendente de reconciliação. '
      + 'Conclua a reconciliação antes de iniciar uma nova cobrança.';
  }

  function slotElegivelRearmeLocal(slot) {
    if (!slot) return false;
    const fasePag = slot.fases && slot.fases.PAGAMENTO ? slot.fases.PAGAMENTO : null;
    if (!fasePag || fasePag.status !== 'CONSUMED') return false;
    if (String(fasePag.resultado || '').toUpperCase() !== 'CONFIRMADO') return false;
    if (slot.modalidade === 'pix' || slot.slotId === 'TEF27-PIX') {
      if (slot.estado === 'REVERSAO_EM_CURSO') return false;
      const faseDev = slot.fases && slot.fases.DEVOLUCAO_PIX ? slot.fases.DEVOLUCAO_PIX : null;
      const devolucaoEmCurso = faseDev
        && faseDev.status === 'CONSUMED'
        && String(faseDev.resultado || '').toUpperCase() !== 'CONFIRMADO';
      if (devolucaoEmCurso) return false;
      const devolucaoOk = faseDev
        && faseDev.status === 'CONSUMED'
        && String(faseDev.resultado || '').toUpperCase() === 'CONFIRMADO';
      // PIX quitado: rearmar para nova cobrança (não exigir devolução antes).
      if (slot.estado === 'PRONTO_REVERSAO') return true;
      return Boolean(devolucaoOk || slot.vinculoEncerradoRecuperacao);
    }
    return slot.estado === 'PRONTO_REVERSAO';
  }

  async function rearmarCobrancaSlotTef28(slotId) {
    const { response, data } = await fetchJson('/tef/homologacao-tef28/rearmar-cobranca-slot', {
      method: 'POST',
      body: JSON.stringify({
        slot_id: slotId,
        confirmacao_manual_operador: true,
        motivo: 'PDV_REARME_AUTO_POS_QUITACAO'
      })
    });
    if (!response.ok || data.ok !== true) {
      return {
        ok: false,
        codigo: data.codigo || 'TEF28_REARME_FALHOU',
        mensagem: data.mensagem || data.error || 'Falha ao rearmar slot TEF-28 após quitação.'
      };
    }
    return { ok: true, ...data };
  }

  async function liberarVinculoPreTxAbandonadoTef28(slotId, vendaIdSlot) {
    const { response, data } = await fetchJson('/tef/homologacao-tef28/liberar-vinculo-pre-tx', {
      method: 'POST',
      body: JSON.stringify({
        slot_id: slotId,
        venda_id: vendaIdSlot,
        confirmacao_manual_operador: true,
        motivo: 'PDV_AUTO_LIBERACAO_VINCULO_PRE_TX'
      })
    });
    if (!response.ok || data.ok !== true) {
      return {
        ok: false,
        codigo: data.codigo || 'TEF28_LIBERACAO_PRE_TX_FALHOU',
        mensagem: data.mensagem || data.error || 'Falha ao liberar vínculo pré-TX do slot TEF-28.'
      };
    }
    return { ok: true, ...data };
  }

  async function decidirLiberacaoNoBackend(payload) {
    const { response, data } = await fetchJson('/tef/homologacao-tef28/decidir-liberacao-gate', {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    if (!response.ok || data.ok !== true) {
      return {
        ok: false,
        codigo: data.codigo || 'TEF53_DECISAO_RECUSADA',
        mensagem: data.mensagem || data.error || 'Liberação restrita recusada pelo backend.',
        data
      };
    }
    return { ok: true, ...data };
  }

  /**
   * Antes de POST /tef/pagar: TEF-53 Sim/Não → validação backend → vínculo → flags.
   * Sem DLL financeira. Sem alterar Pix automático.
   */
  async function prepararPagamentoHomologacaoTef28({ tipo, valor, vendaId }) {
    const modalidade = normalizarModalidade(tipo);
    const slotIdFixo = slotIdParaTipo(tipo);
    const valorNum = Number(valor);
    let venda = Number(vendaId);
    const valorCentavos = Math.round(valorNum * 100);

    if (!slotIdFixo || !['cartao_debito', 'cartao_credito', 'pix'].includes(modalidade)) {
      return { ok: true, usarTef28: false };
    }
    // TEF-HML-VALOR-01 — valores variáveis positivos (centavos inteiros); sem teto R$1,00.
    if (!Number.isSafeInteger(valorCentavos) || valorCentavos <= 0) {
      return {
        ok: false,
        codigo: 'TEF28_VALOR_INVALIDO',
        mensagem: 'Valor de homologação deve ser positivo com até 2 casas decimais.'
      };
    }
    if (!Number.isInteger(venda) || venda <= 0) {
      return {
        ok: false,
        codigo: 'TEF28_VENDA_INVALIDA',
        mensagem: 'Venda persistida obrigatória antes do TEF-28.'
      };
    }
    if (venda === 86 || venda === 87) {
      return {
        ok: false,
        codigo: 'TEF28_VENDA_PROIBIDA',
        mensagem: `Venda #${venda} é proibida nesta homologação. Use venda nova.`
      };
    }

    // Feedback imediato: status/ledger TEF-28 roda no mesmo processo Electron e
    // pode demorar; sem toast o PDV parece “travado” antes do confirm.
    try {
      if (typeof root.showNotification === 'function') {
        root.showNotification(
          `Verificando liberação ${rotuloModalidade(modalidade)}...`,
          'info'
        );
      }
    } catch (_) { /* ignore */ }
    await cederUiAntesDoConfirm();

    const status = await obterStatusTef28();
    if (!status.ok) {
      return {
        ok: false,
        codigo: status.codigo || 'TEF28_STATUS_FALHOU',
        mensagem: (status.mensagem || 'Não foi possível consultar TEF-28.')
          + ' Com o gate OFF, ative a sessão TEF-28 antes do pagamento de homologação.'
      };
    }

    if (status.gates && status.gates.destaxaRealTransactionEnabled === true) {
      return { ok: true, usarTef28: false };
    }

    const sessaoAtiva = Boolean(status.sessao && status.sessao.ativa === true);
    const resumo = resumirSlots(status.sessao);

    if (!sessaoAtiva) {
      return {
        ok: false,
        codigo: 'TEF28_SESSAO_INATIVA',
        mensagem: 'Sessão TEF-28 inativa/expirada. Ative com POST /api/tef/homologacao-tef28/ativar'
          + ` (frase: ${FRASE_ATIVACAO}) e reinicie o pagamento com venda nova.`,
        slots: resumo,
        sessaoStatus: status.sessao ? status.sessao.status : 'INATIVA'
      };
    }

    const slots = status.sessao.slots || {};
    let slot = slots[slotIdFixo] || null;
    if (!slot) {
      return {
        ok: false,
        codigo: 'TEF28_SLOT_INVALIDO',
        mensagem: `Slot ${slotIdFixo} ausente na sessão TEF-28.`,
        slots: resumo
      };
    }

    let fasePag = slot.fases && slot.fases.PAGAMENTO ? slot.fases.PAGAMENTO : null;
    let permitStatus = fasePag ? fasePag.status : null;

    // PIX travado pós-recusa pré-TX (CONSUMED sem resultado/TEF): restaura ISSUED.
    if (
      slot.estado === 'PAGAMENTO_EM_CURSO'
      && permitStatus === 'CONSUMED'
      && !fasePag.resultado
      && slot.tefTransacaoId == null
      && slot.tef_transacao_id == null
    ) {
      const resto = await fetchJson('/tef/homologacao-tef28/restaurar-pagamento-pre-tx', {
        method: 'POST',
        body: JSON.stringify({
          slot_id: slotIdFixo,
          confirmacao_manual_operador: true,
          motivo: 'PDV_AUTO_RESTAURA_PAGAMENTO_PRE_TX'
        })
      });
      if (resto.response.ok && resto.data && resto.data.ok === true) {
        const statusPosRest = await obterStatusTef28();
        if (statusPosRest.ok && statusPosRest.sessao && statusPosRest.sessao.ativa === true) {
          Object.assign(resumo, resumirSlots(statusPosRest.sessao));
          slot = (statusPosRest.sessao.slots || {})[slotIdFixo] || null;
          if (slot) {
            fasePag = slot.fases && slot.fases.PAGAMENTO ? slot.fases.PAGAMENTO : null;
            permitStatus = fasePag ? fasePag.status : null;
          }
        }
      }
    }

    // Cobrança homologada já confirmada: rearmar permit novo (não bloquear venda comercial).
    if (permitStatus === 'CONSUMED' && slotElegivelRearmeLocal(slot)) {
      const rearme = await rearmarCobrancaSlotTef28(slotIdFixo);
      if (!rearme.ok) {
        return {
          ok: false,
          codigo: rearme.codigo || 'TEF28_REARME_FALHOU',
          mensagem: rearme.mensagem,
          slots: resumo,
          requerRearmeCobranca: true
        };
      }
      const statusPos = await obterStatusTef28();
      if (!statusPos.ok || !statusPos.sessao || statusPos.sessao.ativa !== true) {
        return {
          ok: false,
          codigo: 'TEF28_SESSAO_INATIVA',
          mensagem: 'Sessão TEF-28 ficou inativa após rearme. Ative novamente e reinicie o pagamento.',
          slots: resumirSlots(statusPos.sessao)
        };
      }
      Object.assign(resumo, resumirSlots(statusPos.sessao));
      slot = (statusPos.sessao.slots || {})[slotIdFixo] || null;
      if (!slot) {
        return {
          ok: false,
          codigo: 'TEF28_SLOT_INVALIDO',
          mensagem: `Slot ${slotIdFixo} ausente após rearme.`,
          slots: resumo
        };
      }
      fasePag = slot.fases && slot.fases.PAGAMENTO ? slot.fases.PAGAMENTO : null;
      permitStatus = fasePag ? fasePag.status : null;
    }

    if (ESTADOS_INCONCLUSIVOS.indexOf(slot.estado) >= 0
      || permitStatus === 'CONSUMED'
      || permitStatus === 'BLOQUEADO') {
      return {
        ok: false,
        codigo: 'TEF53_SLOT_INCONCLUSIVO_RECONCILIAR',
        mensagem: mensagemSlotInconclusivo(slotIdFixo, slot.estado, permitStatus),
        slots: resumo,
        requerReconciliacao: true
      };
    }

    // TEF-53 — decisão visual Sim/Não (antes de qualquer chamada financeira)
    const liberar = await pedirLiberacaoGateHomologacao({
      modalidade,
      valor: valorNum,
      vendaId: venda,
      slotId: slotIdFixo,
      slotEstado: slot.estado,
      permitStatus
    });
    if (!liberar) {
      return {
        ok: false,
        codigo: 'TEF53_LIBERACAO_NEGADA',
        mensagem: 'Operador negou a liberação do gate financeiro para homologação. Nenhuma operação financeira foi iniciada.',
        slots: resumo,
        fluxoEncerradoAntesFinanceiro: true
      };
    }

    const confirmado = pedirConfirmacaoOperador({
      modalidade,
      valor: valorNum,
      vendaId: venda,
      slotId: slotIdFixo
    });
    if (!confirmado) {
      return {
        ok: false,
        codigo: 'TEF53_CONFIRMACAO_OBRIGATORIA',
        mensagem: 'Operador não confirmou explicitamente a homologação. Pagamento não iniciado.',
        slots: resumo,
        fluxoEncerradoAntesFinanceiro: true
      };
    }

    // Validação backend (modalidade + permit + inconclusivo) — ainda sem TX_START
    const decisao = await decidirLiberacaoNoBackend({
      liberar_gate_homologacao: true,
      confirmacao_manual_operador: true,
      modalidade,
      tipo: modalidade,
      valor: valorNum,
      valor_centavos: valorCentavos,
      venda_id: venda,
      slot_id: slotIdFixo,
      tef28_slot_id: slotIdFixo
    });
    if (!decisao.ok) {
      return {
        ok: false,
        codigo: decisao.codigo || 'TEF53_DECISAO_RECUSADA',
        mensagem: decisao.mensagem,
        slots: resumo,
        slot: decisao.data && decisao.data.slot,
        requerReconciliacao: Boolean(decisao.data && decisao.data.requerReconciliacao)
      };
    }

    let precisaVincular = slot.estado === 'AGUARDANDO_VINCULO';

    if (slot.estado === 'PRONTO_PAGAMENTO') {
      if (Number(slot.vendaId) !== venda) {
        // DESTAXA-PIX-07: slot PIX já na venda ALVO + R$1,00 → remapeia para a ALVO
        // (evita TEF28_VENDA_DIVERGENTE quando o PDV criou venda nova por engano).
        const Pix07 = root.PdvPix07RecuperacaoVenda;
        const pix07Alvo = Pix07 && Pix07.ALVO ? Pix07.ALVO : null;
        const pix07VendaId = pix07Alvo ? Number(pix07Alvo.vendaId) : NaN;
        if (modalidade === 'pix'
          && valorCentavos === 100
          && Number.isInteger(pix07VendaId)
          && Number(slot.vendaId) === pix07VendaId
          && Pix07
          && typeof Pix07.garantirVenda14ParaPagamento === 'function') {
          const garantia = await Pix07.garantirVenda14ParaPagamento({
            formaPagamentoNormalizada: 'pix_tef',
            ehPagamentoMisto: false,
            total: 1,
            pedirConfirmacaoSlot: false,
            naoAplicarCarrinho: true,
            silencioso: true
          });
          if (garantia && garantia.ok === true && Number(garantia.vendaId) === pix07VendaId) {
            venda = pix07VendaId;
            root.__pdvVendaAguardandoTefId = pix07VendaId;
          } else {
            return {
              ok: false,
              codigo: garantia && garantia.codigo === 'PIX07_OPERADOR_CANCELOU'
                ? 'PIX07_OPERADOR_CANCELOU'
                : 'TEF28_VENDA_DIVERGENTE',
              mensagem: garantia && garantia.codigo === 'PIX07_OPERADOR_CANCELOU'
                ? 'Operador cancelou a reutilização da venda PIX-07. Nenhuma cobrança iniciada.'
                : `Slot ${slotIdFixo} já vinculado à venda #${slot.vendaId}. Use o botão PIX-07 ou reative a sessão.`,
              slots: resumo
            };
          }
        } else {
          // Cobrança anterior abandonada (permit ISSUED, sem TEF no ledger): libera e religa.
          const liberacao = await liberarVinculoPreTxAbandonadoTef28(slotIdFixo, Number(slot.vendaId));
          if (!liberacao.ok) {
            return {
              ok: false,
              codigo: liberacao.codigo || 'TEF28_VENDA_DIVERGENTE',
              mensagem: liberacao.mensagem
                || `Slot ${slotIdFixo} já vinculado à venda #${slot.vendaId}. Use essa venda ou reative a sessão.`,
              slots: resumo
            };
          }
          const statusPosLib = await obterStatusTef28();
          if (!statusPosLib.ok || !statusPosLib.sessao || statusPosLib.sessao.ativa !== true) {
            return {
              ok: false,
              codigo: 'TEF28_SESSAO_INATIVA',
              mensagem: 'Sessão TEF-28 ficou inativa após liberar vínculo pré-TX.',
              slots: resumirSlots(statusPosLib.sessao)
            };
          }
          Object.assign(resumo, resumirSlots(statusPosLib.sessao));
          slot = (statusPosLib.sessao.slots || {})[slotIdFixo] || null;
          if (!slot || slot.estado !== 'AGUARDANDO_VINCULO') {
            return {
              ok: false,
              codigo: 'TEF28_LIBERACAO_PRE_TX_INCONSISTENTE',
              mensagem: `Slot ${slotIdFixo} não voltou a AGUARDANDO_VINCULO após liberação pré-TX.`,
              slots: resumo
            };
          }
          fasePag = slot.fases && slot.fases.PAGAMENTO ? slot.fases.PAGAMENTO : null;
          permitStatus = fasePag ? fasePag.status : null;
          precisaVincular = true;
        }
      }
      if (!precisaVincular) {
        if (!fasePag || fasePag.status !== 'ISSUED') {
          return {
            ok: false,
            codigo: 'TEF28_PERMIT_INDISPONIVEL',
            mensagem: `Permit PAGAMENTO do slot ${slotIdFixo} não está ISSUED (${permitStatus}).`,
            slots: resumo
          };
        }
      }
    } else if (!precisaVincular) {
      return {
        ok: false,
        codigo: 'TEF28_SLOT_NAO_PRONTO_PAGAMENTO',
        mensagem: `Slot ${slotIdFixo} em estado ${slot.estado} — reative a sessão TEF-28.`,
        slots: resumo
      };
    }

    if (precisaVincular) {
      let body = {
        slot_id: slotIdFixo,
        venda_id: venda,
        valor_centavos: valorCentavos,
        confirmacao_manual_operador: true
      };
      let { response, data } = await fetchJson('/tef/homologacao-tef28/vincular-venda', {
        method: 'POST',
        body: JSON.stringify(body)
      });
      if (response.status === 403 && data.requer_senha_admin === true) {
        const senha = pedirSenhaAdminSeNecessario(data);
        if (!senha) {
          return {
            ok: false,
            codigo: 'TEF28_SENHA_ADMIN_OBRIGATORIA',
            mensagem: 'Senha admin necessária para vincular a venda ao slot TEF-28.',
            slots: resumo
          };
        }
        body = { ...body, senha_admin: senha };
        ({ response, data } = await fetchJson('/tef/homologacao-tef28/vincular-venda', {
          method: 'POST',
          body: JSON.stringify(body)
        }));
      }
      if (!response.ok || data.ok !== true) {
        return {
          ok: false,
          codigo: data.codigo || 'TEF28_VINCULO_FALHOU',
          mensagem: data.mensagem || data.error || 'Falha ao vincular venda ao slot TEF-28.',
          slots: resumo
        };
      }
    }

    return {
      ok: true,
      usarTef28: true,
      slot_id: slotIdFixo,
      modalidade,
      confirmacao_manual_operador: true,
      liberacao_tef53: true,
      venda_id: venda,
      slots: resumo
    };
  }

  root.PdvTef28Homologacao = {
    SLOTS,
    FRASE_ATIVACAO,
    ESTADOS_INCONCLUSIVOS,
    normalizarModalidade,
    slotIdParaTipo,
    rotuloModalidade,
    tituloPreparacaoModalidade,
    obterStatusTef28,
    consultarEstadoRuntimeReadOnly,
    copiarJsonRuntimeReadOnly,
    resumirSlots,
    pedirLiberacaoGateHomologacao,
    pedirConfirmacaoOperador,
    prepararPagamentoHomologacaoTef28
  };
}(typeof window !== 'undefined' ? window : globalThis));
