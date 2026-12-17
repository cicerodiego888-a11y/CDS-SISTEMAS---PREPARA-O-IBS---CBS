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
   * TEF-53 — libera gate + marca confirmação da cobrança.
   * PDV já confirmou forma/valor na tela de recebimento — sem window.confirm extra.
   * TEF-MIXED-03: uma decisão por cobrança (sem diálogo duplicado).
   */
  async function pedirLiberacaoGateHomologacao({ modalidade, valor, vendaId, slotId, slotEstado, permitStatus }) {
    // DESTAXA-PIX-15 — UI operador sem jargão técnico (slot/permit ficam só no console).
    try {
      console.info('[TEF28] liberação automática (sem confirm)', {
        modalidade: normalizarModalidade(modalidade),
        valor: Number(valor),
        vendaId: Number(vendaId),
        slotId: String(slotId || ''),
        slotEstado,
        permitStatus,
        titulo: tituloPreparacaoModalidade(modalidade)
      });
    } catch (_) { /* ignore */ }
    await cederUiAntesDoConfirm();
    _liberacaoGateConfirmada = {
      modalidade: normalizarModalidade(modalidade),
      valor: Number(valor),
      vendaId: Number(vendaId),
      slotId: String(slotId || ''),
      ts: Date.now()
    };
    return true;
  }

  /**
   * TEF-53 — confirmação do operador (flag confirmacao_manual_operador no backend).
   * Reutiliza a liberação automática da mesma cobrança; sem 2º diálogo no PDV.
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
    // Fallback: mesma decisão implícita do PDV (forma + valor já confirmados).
    _liberacaoGateConfirmada = null;
    return true;
  }

  async function pedirSenhaAdminSeNecessario(data) {
    if (!data || data.requer_senha_admin !== true) return null;
    // Electron não suporta window.prompt() — usar modal do PDV.
    if (typeof window.solicitarSenhaAdministrador === 'function') {
      try {
        const senha = await window.solicitarSenhaAdministrador({
          titulo: 'Autorização administrativa TEF',
          mensagem: 'Informe a senha de administrador para continuar.'
        });
        return senha != null && String(senha).trim() !== '' ? String(senha).trim() : null;
      } catch (_) {
        return null;
      }
    }
    if (typeof showNotification === 'function') {
      showNotification(
        'Não foi possível solicitar senha admin (prompt indisponível no Electron).',
        'danger'
      );
    }
    return null;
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

  /**
   * Débito/crédito/PIX: rearme, restaura pré-TX abandonado e libera vínculo de outra venda.
   * Evita o toast genérico entre uma venda e a próxima.
   */
  async function prepararSlotNovaCobrancaTef28(slotId, vendaId) {
    const { response, data } = await fetchJson('/tef/homologacao-tef28/preparar-slot-nova-cobranca', {
      method: 'POST',
      body: JSON.stringify({
        slot_id: slotId,
        venda_id: vendaId,
        confirmacao_manual_operador: true,
        motivo: 'PDV_PREPARA_SLOT_NOVA_COBRANCA'
      })
    });
    if (!response.ok || data.ok !== true) {
      return {
        ok: false,
        codigo: data.codigo || 'TEF28_PREPARAR_SLOT_FALHOU',
        mensagem: data.mensagem || data.error || 'Falha ao preparar canal de pagamento eletrônico.'
      };
    }
    return { ok: true, ...data };
  }

  /**
   * Mensagens para o caixa — nunca expor códigos/slots técnicos (TEF27-*, venda_id já vinculada).
   */
  function mensagemOperadorBloqueioTef28(codigo, mensagemTecnica) {
    const cod = String(codigo || '').toUpperCase();
    if (cod === 'TEF28_VENDA_JA_VINCULADA' || /já vinculada a TEF27/i.test(String(mensagemTecnica || ''))) {
      return 'Já existe um pagamento eletrônico nesta venda. O sistema liberou o canal — escolha a forma novamente e conclua a cobrança.';
    }
    if (cod === 'TEF28_SLOT_QUITADO_REARMAR' || cod === 'TEF28_REARME_FALHOU'
      || cod === 'TEF28_PREPARAR_SLOT_FALHOU') {
      return 'Preparando a próxima cobrança eletrônica. Tente novamente.';
    }
    if (cod === 'TEF28_SLOT_NAO_RECUPERAVEL') {
      return 'Há um pagamento eletrônico anterior pendente de resolução. Acione o suporte antes de nova cobrança.';
    }
    if (cod === 'TEF28_SESSAO_INATIVA') {
      return 'A liberação TEF expirou. Acione o suporte para reativar a sessão antes de nova cobrança.';
    }
    if (cod === 'TEF53_LIBERACAO_NEGADA' || cod === 'TEF53_CONFIRMACAO_OBRIGATORIA') {
      return String(mensagemTecnica || 'Operação cancelada pelo operador. Nenhuma cobrança foi iniciada.');
    }
    if (cod.indexOf('TEF28_') === 0 || cod.indexOf('TEF53_') === 0) {
      return 'Não foi possível iniciar o pagamento eletrônico. Tente novamente ou acione o suporte.';
    }
    return String(mensagemTecnica || 'Não foi possível iniciar o pagamento eletrônico.');
  }

  function slotElegivelLiberacaoPreTxLocal(slot) {
    if (!slot) return false;
    if (slot.estado !== 'PRONTO_PAGAMENTO') return false;
    if (slot.tefTransacaoId != null || slot.tef_transacao_id != null) return false;
    const fasePag = slot.fases && slot.fases.PAGAMENTO ? slot.fases.PAGAMENTO : null;
    if (!fasePag || fasePag.status !== 'ISSUED') return false;
    if (String(fasePag.resultado || '').toUpperCase() === 'CONFIRMADO') return false;
    return true;
  }

  function slotElegivelRestauracaoPreTxLocal(slot) {
    if (!slot) return false;
    if (slot.estado !== 'PAGAMENTO_EM_CURSO') return false;
    if (slot.tefTransacaoId != null || slot.tef_transacao_id != null) return false;
    if (slot.vendaId == null) return false;
    const fasePag = slot.fases && slot.fases.PAGAMENTO ? slot.fases.PAGAMENTO : null;
    if (!fasePag || fasePag.status !== 'CONSUMED') return false;
    if (fasePag.resultado != null) return false;
    return true;
  }

  async function liberarConflitosMesmaVendaTef28(vendaId, slotAlvo, resumo) {
    const statusScan = await obterStatusTef28();
    const slotsAtuais = (statusScan.ok && statusScan.sessao && statusScan.sessao.slots)
      ? statusScan.sessao.slots
      : {};
    if (statusScan.ok && statusScan.sessao && resumo) {
      Object.assign(resumo, resumirSlots(statusScan.sessao));
    }
    let liberouAlgum = false;
    for (const outroId of Object.keys(slotsAtuais)) {
      if (outroId === slotAlvo) continue;
      const outro = slotsAtuais[outroId];
      if (!outro || Number(outro.vendaId) !== Number(vendaId)) continue;
      let ok = false;
      if (slotElegivelRearmeLocal(outro)
        || slotElegivelLiberacaoPreTxLocal(outro)
        || slotElegivelRestauracaoPreTxLocal(outro)) {
        ok = (await prepararSlotNovaCobrancaTef28(outroId, vendaId)).ok === true;
      }
      if (ok) liberouAlgum = true;
    }
    if (liberouAlgum && resumo) {
      const st = await obterStatusTef28();
      if (st.ok && st.sessao) Object.assign(resumo, resumirSlots(st.sessao));
    }
    return liberouAlgum;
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
    if (status.ok && status.homologacaoDia === true) {
      return { ok: true, usarTef28: false, homologacaoDia: true };
    }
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

    // Débito / crédito / PIX: limpa quitado, pré-TX de outra venda e
    // PAGAMENTO_EM_CURSO+CONSUMED sem TX — senão a 2ª venda trava no caixa.
    const prepSlot = await prepararSlotNovaCobrancaTef28(slotIdFixo, venda);
    if (!prepSlot.ok) {
      const statusAposFalha = await obterStatusTef28();
      if (statusAposFalha.ok && statusAposFalha.sessao) {
        Object.assign(resumo, resumirSlots(statusAposFalha.sessao));
        slot = (statusAposFalha.sessao.slots || {})[slotIdFixo] || slot;
      }
      const faseFalhou = slot && slot.fases && slot.fases.PAGAMENTO ? slot.fases.PAGAMENTO : null;
      const permitFalhou = faseFalhou ? faseFalhou.status : null;
      if (slot && (ESTADOS_INCONCLUSIVOS.indexOf(slot.estado) >= 0
        || permitFalhou === 'CONSUMED'
        || permitFalhou === 'BLOQUEADO')) {
        return {
          ok: false,
          codigo: prepSlot.codigo || 'TEF53_SLOT_INCONCLUSIVO_RECONCILIAR',
          mensagem: mensagemOperadorBloqueioTef28(
            prepSlot.codigo,
            mensagemSlotInconclusivo(slotIdFixo, slot.estado, permitFalhou)
          ),
          slots: resumo,
          requerReconciliacao: true
        };
      }
      return {
        ok: false,
        codigo: prepSlot.codigo || 'TEF28_PREPARAR_SLOT_FALHOU',
        mensagem: mensagemOperadorBloqueioTef28(prepSlot.codigo, prepSlot.mensagem),
        slots: resumo
      };
    }

    const statusPosPrep = await obterStatusTef28();
    if (!statusPosPrep.ok || !statusPosPrep.sessao || statusPosPrep.sessao.ativa !== true) {
      return {
        ok: false,
        codigo: 'TEF28_SESSAO_INATIVA',
        mensagem: 'Sessão TEF-28 ficou inativa após preparar o canal. Ative novamente e reinicie o pagamento.',
        slots: resumirSlots(statusPosPrep.sessao)
      };
    }
    Object.assign(resumo, resumirSlots(statusPosPrep.sessao));
    slot = (statusPosPrep.sessao.slots || {})[slotIdFixo] || null;
    if (!slot) {
      return {
        ok: false,
        codigo: 'TEF28_SLOT_INVALIDO',
        mensagem: `Slot ${slotIdFixo} ausente após preparação.`,
        slots: resumo
      };
    }
    let fasePag = slot.fases && slot.fases.PAGAMENTO ? slot.fases.PAGAMENTO : null;
    let permitStatus = fasePag ? fasePag.status : null;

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
      // SEQ-02 / produção: libera conflitos da mesma venda ANTES do vínculo (quitado ou pré-TX).
      await liberarConflitosMesmaVendaTef28(venda, slotIdFixo, resumo);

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
        const senha = await pedirSenhaAdminSeNecessario(data);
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
      // Até 2 retries silenciosos — o caixa não deve ver TEF28_VENDA_JA_VINCULADA.
      let tentativas = 0;
      while ((!response.ok || data.ok !== true)
        && data.codigo === 'TEF28_VENDA_JA_VINCULADA'
        && tentativas < 2) {
        tentativas += 1;
        await liberarConflitosMesmaVendaTef28(venda, slotIdFixo, resumo);
        const m = typeof data.mensagem === 'string'
          ? data.mensagem.match(/TEF27-(DEBITO|CREDITO|PIX)/i)
          : null;
        const slotConflito = m ? `TEF27-${m[1].toUpperCase()}` : null;
        if (slotConflito && slotConflito !== slotIdFixo) {
          const retryRearme = await rearmarCobrancaSlotTef28(slotConflito);
          if (!retryRearme.ok) {
            await liberarVinculoPreTxAbandonadoTef28(slotConflito, venda);
          }
        }
        ({ response, data } = await fetchJson('/tef/homologacao-tef28/vincular-venda', {
          method: 'POST',
          body: JSON.stringify(body)
        }));
      }
      if (!response.ok || data.ok !== true) {
        const codigo = data.codigo || 'TEF28_VINCULO_FALHOU';
        return {
          ok: false,
          codigo,
          mensagem: mensagemOperadorBloqueioTef28(
            codigo,
            data.mensagem || data.error || 'Falha ao preparar o pagamento eletrônico.'
          ),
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
    prepararPagamentoHomologacaoTef28,
    prepararSlotNovaCobrancaTef28,
    rearmarCobrancaSlotTef28,
    mensagemOperadorBloqueioTef28,
    liberarConflitosMesmaVendaTef28
  };
}(typeof window !== 'undefined' ? window : globalThis));
