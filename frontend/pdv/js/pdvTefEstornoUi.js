(function (root) {
  'use strict';

  /**
   * TEF-25/30/31/38 — UI PDV do EST.
   * Diagnóstico sempre visível no clique; execução só via TEF-28 quando autorizado.
   * TEF-38 — GO TEF-37 é ação separada (POST go-est-real); não inicia EST sozinho.
   * Não interpreta CANCELAMENTO OK (99) como aprovação.
   * Não envia forcar_real / modo=real / executarCicloReal / driver / permitirExecucaoEstReal.
   * Não usa rota EST legado/mock para iniciar estorno.
   */

  const FRASE_GO_TEF37_PADRAO = 'CONFIRMO GO TEF37 EST REAL VENDA87 TEF15 NSU2906';
  const FRASE_RECONCILIACAO_TEF65 =
    'CONFIRMO RECONCILIACAO TEF65 TEF18 VENDA102 CREDITO';
  const ALVO_GO_TEF37 = Object.freeze({
    slotId: 'TEF27-DEBITO',
    vendaId: 87,
    tefTransacaoId: 15,
    nsu: '2906',
    autorizacao: '211139',
    valorCentavos: 100
  });

  /** Frase GO: legado 87/15 ou dinâmica por venda/TEF (alinhada ao backend). */
  function fraseGoEstParaAlvo(vendaId, tefId, slotId) {
    const v = Number(vendaId);
    const t = Number(tefId);
    const slot = String(slotId || '').toUpperCase();
    if (v === ALVO_GO_TEF37.vendaId
      && t === ALVO_GO_TEF37.tefTransacaoId
      && (!slot || slot === ALVO_GO_TEF37.slotId)) {
      return FRASE_GO_TEF37_PADRAO;
    }
    if (Number.isFinite(v) && v > 0 && Number.isFinite(t) && t > 0) {
      return `CONFIRMO GO EST REAL VENDA${v} TEF${t}`;
    }
    return FRASE_GO_TEF37_PADRAO;
  }

  const ESTADOS_ORDEM = [
    'NÃO SOLICITADO',
    'ESTORNO SOLICITADO',
    'ESTORNO CONFIRMADO',
    'ESTORNO RECUSADO',
    'ESTORNO DESCONHECIDO / TIMEOUT',
    'ESTORNO JÁ REALIZADO',
    'TRANSAÇÃO ORIGINAL NÃO LOCALIZADA'
  ];

  function apiUrl() {
    return (typeof API_URL !== 'undefined' && API_URL) ? API_URL : '/api';
  }

  function token() {
    return localStorage.getItem('token') || sessionStorage.getItem('token') || '';
  }

  function notify(msg, tipo) {
    if (typeof showNotification === 'function') showNotification(msg, tipo || 'info');
    else console.log('[EST PDV]', tipo, msg);
  }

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

  function removerModal() {
    const el = document.getElementById('modalEstornoTefPdv');
    if (el) el.remove();
  }

  function renderMensagens(mensagens) {
    if (!Array.isArray(mensagens) || !mensagens.length) {
      return '<p class="text-muted mb-0">Nenhuma mensagem do Client nesta tentativa.</p>';
    }
    return `<ul class="list-group list-group-flush">${mensagens.map((m) => `
      <li class="list-group-item px-0">
        <div class="d-flex justify-content-between gap-2">
          <span><code>${escapeHtml(m.codigo || '')}</code> ${escapeHtml(m.mensagem || '')}</span>
          ${m.nao_e_aprovacao ? '<span class="badge bg-warning text-dark">continuação (99)</span>' : ''}
        </div>
      </li>`).join('')}</ul>`;
  }

  function escapeHtml(t) {
    return String(t == null ? '' : t)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function caminhoTef28(status) {
    if (status?.homologacaoDia === true) return false;
    return status?.modo_permitido === 'tef28_homologacao'
      || status?.modo_permitido === 'tef28_devolucao_pix'
      || status?.tef28_menu?.autorizadoTef28 === true
      || status?.diagnostico_tef28?.autorizadoTef28 === true;
  }

  function caminhoOperacional(status) {
    return status?.modo_permitido === 'operacional'
      || status?.modo_permitido === 'real'
      || (status?.estorno_operacional_habilitado === true
        && status?.tef28_menu?.autorizadoTef28 !== true
        && status?.modo_permitido !== 'tef28_homologacao'
        && status?.modo_permitido !== 'tef28_devolucao_pix');
  }

  function elegivelEstornoOperacional(status) {
    if (status?.elegivel_est_operacional === true) return true;
    if (!caminhoOperacional(status)) return false;
    const tef = status?.tef_resumo || {};
    const tipo = String(tef.tipo || '').toLowerCase();
    if (tipo.includes('pix') && status?.homologacaoDia !== true) return false;
    if (tef.reversao_executada === true || Number(tef.reversao_executada) === 1) return false;
    if (String(tef.status || '').toLowerCase() !== 'aprovado') return false;
    if (!tef.nsu || !String(tef.nsu).trim()) return false;
    if (!tef.autorizacao || !String(tef.autorizacao).trim()) return false;
    return true;
  }

  function statusEhPix(status) {
    const tipo = String(status?.tef_resumo?.tipo || status?.diagnostico_tef28?.modalidade || '').toLowerCase();
    const caminho = String(status?.modo_permitido || status?.tef28_menu?.caminho || '').toLowerCase();
    const slot = String(status?.tef28_menu?.slotId || status?.diagnostico_tef28?.slotId || '').toUpperCase();
    return tipo.includes('pix')
      || caminho.includes('pix')
      || slot === 'TEF27-PIX'
      || status?.diagnostico_tef28?.modalidade === 'pix';
  }

  function renderPassosPendentes(passos) {
    if (!Array.isArray(passos) || !passos.length) {
      return '<p class="mb-0 small text-muted">Nenhum passo pendente listado.</p>';
    }
    return `<ol class="mb-0">${passos.map((p) => `
      <li class="mb-1">
        <code>${escapeHtml(p.codigo || '')}</code>
        — ${escapeHtml(p.passo || p.mensagem || '')}
        ${p.causa_real ? `<div class="small text-muted">Causa: <code>${escapeHtml(p.causa_real)}</code></div>` : ''}
        ${p.acao === 'reconciliar_est_sem_tx'
          ? `<div class="small mt-1 text-danger">Ação correta: reconciliação administrativa (não sync CRT / não repetir EST).</div>`
          : ''}
        ${p.acao === 'sincronizar_crt'
          ? `<div class="small mt-1">Ação correta: sincronizar CRT confirmado (sem nova cobrança).</div>`
          : ''}
        ${p.acao === 'sincronizar_pix'
          ? `<div class="small mt-1">Ação correta: sincronizar PIX confirmado no TEF27-PIX (sem nova cobrança).</div>`
          : ''}
      </li>`).join('')}</ol>`;
  }

  function renderRecuperacaoEstPreTx(status, vendaId, tefId) {
    const passos = status.passos_pendentes
      || status.diagnostico_tef28?.passos_pendentes
      || [];
    const rec = passos.find((p) => p && p.acao === 'reconciliar_est_sem_tx');
    if (!rec) return '';
    const frase = rec.frase || 'CONFIRMO RECONCILIACAO TEF34 EST SEM TX FINANCEIRA';
    const causa = rec.causa_real
      || status.slot_tef27_debito?.estResultadoMensagem
      || status.diagnostico_tef28?.slot_tef27_debito?.estResultadoMensagem
      || status.motivo_bloqueio
      || 'EST CONSUMED/RECUSADO sem TX financeira';
    return `
      <div class="alert alert-danger small" id="blocoRecuperacaoEstPreTx">
        <div class="fw-bold mb-1">Recuperação administrativa (sem nova CRT / sem EST financeiro)</div>
        <div class="mb-2">Causa real: <code>${escapeHtml(String(causa))}</code></div>
        <div class="mb-2">Estado: slot RECUSADO · EST CONSUMED · GO=${escapeHtml(String(rec.goEstado || status.estado_unico?.goEstado || '—'))}</div>
        <div class="mb-2">Não sincronize CRT de novo. Não inicie EST até reconciliar.</div>
        <div class="mb-1">Frase oficial:</div>
        <code id="txtFraseReconciliacaoEst" class="d-block mb-2 user-select-all">${escapeHtml(frase)}</code>
        <button type="button" class="btn btn-sm btn-outline-dark mb-2" id="btnCopiarFraseReconciliacaoEst">Copiar frase</button>
        <input type="text" class="form-control form-control-sm mb-2" id="txtFraseReconciliacaoEstInput"
          autocomplete="off" value="" placeholder="Cole aqui a frase copiada" />
        <div class="form-check mb-2">
          <input class="form-check-input" type="checkbox" id="chkReconciliarEstSemTx">
          <label class="form-check-label" for="chkReconciliarEstSemTx">
            Confirmo reconciliação sem TX financeira (sem CRT/EST/DLL).
          </label>
        </div>
        <button type="button" class="btn btn-sm btn-warning" id="btnReconciliarEstSemTx"
          data-venda-id="${escapeHtml(String(vendaId || 87))}"
          data-tef-id="${escapeHtml(String(tefId != null ? tefId : 15))}">
          Reconciliar EST sem TX (TEF-34)
        </button>
        <div id="msgReconciliacaoEstPreTx" class="small mt-2"></div>
      </div>`;
  }

  function renderSincronizacaoPix(status, vendaId, tefId) {
    const passos = status.passos_pendentes
      || status.diagnostico_tef28?.passos_pendentes
      || [];
    if (!passos.some((p) => p && p.acao === 'sincronizar_pix') && !statusEhPix(status)) return '';
    if (status?.tef28_menu?.autorizadoTef28 === true) return '';
    if (!passos.some((p) => p && p.acao === 'sincronizar_pix')) return '';

    return `
      <div class="border rounded p-3 mb-3" id="blocoSincronizarPixTef28">
        <div class="fw-bold mb-1">Sincronizar PIX confirmado — TEF27-PIX</div>
        <div class="small mb-2">
          Atualiza somente o ledger TEF-28 com a venda/TEF já aprovada. Não inicia nova cobrança PIX
          nem devolução automática.
        </div>
        <div class="small mb-2">
          Venda <code>${escapeHtml(String(vendaId || '—'))}</code>
          · TEF <code>${escapeHtml(String(tefId != null ? tefId : '—'))}</code>
          · Slot <code>TEF27-PIX</code>
        </div>
        <div class="form-check mb-2">
          <input class="form-check-input" type="checkbox" id="chkConfirmarSyncPixTef28">
          <label class="form-check-label" for="chkConfirmarSyncPixTef28">
            Confirmo sincronizar o PIX já aprovado, sem nova operação financeira.
          </label>
        </div>
        <button type="button" class="btn btn-sm btn-primary" id="btnSincronizarPixTef28">
          Sincronizar PIX confirmado
        </button>
        <div id="msgSincronizarPixTef28" class="small mt-2" role="status" aria-live="polite"></div>
      </div>`;
  }

  function renderSincronizacaoCrtTef65(status, vendaId, tefId) {
    const passos = status.passos_pendentes
      || status.diagnostico_tef28?.passos_pendentes
      || [];
    if (!passos.some((p) => p && p.acao === 'sincronizar_crt')) return '';
    if (Number(vendaId) !== 102 || Number(tefId) !== 18) return '';

    const tef = status.tef_resumo || {};
    const diagnostico = status.diagnostico_tef28 || {};
    const slot = status.slot_tef27 || diagnostico.slot_tef27 || {};
    const slotId = diagnostico.slotId || slot.slotId || '';
    const alvoValido = Number(vendaId) === 102
      && Number(tefId) === 18
      && String(tef.status || '').toLowerCase() === 'aprovado'
      && String(tef.tipo || '').toLowerCase() === 'cartao_credito'
      && Math.round(Number(tef.valor) * 100) === 100
      && slotId === 'TEF27-CREDITO'
      && Number(slot.vendaId) === 102
      && String(slot.modalidade || '').toLowerCase() === 'cartao_credito'
      && slot.estado === 'PAGAMENTO_EM_CURSO'
      && (slot.tefTransacaoId == null || Number(slot.tefTransacaoId) === 18)
      && slot.pagamentoPermit === 'CONSUMED';

    if (!alvoValido) {
      return `
        <div class="alert alert-warning small" id="blocoSincronizarCrtTef65">
          Sincronização administrativa bloqueada nesta tela: exige evidência compatível com venda 102 / TEF 18,
          crédito de R$ 1,00 e slot TEF27-CREDITO em estado inconclusivo. Corrija ou investigue a divergência
          pelo fluxo administrativo; nenhum sync será solicitado.
        </div>`;
    }

    return `
      <div class="border rounded p-3 mb-3" id="blocoSincronizarCrtTef65">
        <div class="fw-bold mb-1">Sincronizar CRT confirmado — TEF 18 / venda 102</div>
        <div class="small mb-2">
          Ação administrativa autenticada; valida as evidências persistidas e atualiza somente o ledger TEF-28.
          Não inicia cobrança, CRT, EST ou DLL e não altera a venda, pagamento, comprovantes ou lease.
        </div>
        <div class="small mb-2">Slot validado: <code>TEF27-CREDITO</code> · permit consumido, sem reutilização.</div>
        <div class="mb-1">Frase oficial:</div>
        <code id="txtFraseReconciliacaoTef65" class="d-block mb-2 user-select-all">${FRASE_RECONCILIACAO_TEF65}</code>
        <button type="button" class="btn btn-sm btn-outline-dark mb-2" id="btnCopiarFraseReconciliacaoTef65">
          Copiar frase
        </button>
        <input type="text" class="form-control form-control-sm mb-2" id="txtFraseReconciliacaoTef65Input"
          autocomplete="off" value="" placeholder="Cole aqui a frase copiada" />
        <div class="form-check mb-2">
          <input class="form-check-input" type="checkbox" id="chkConfirmarReconciliacaoTef65">
          <label class="form-check-label" for="chkConfirmarReconciliacaoTef65">
            Confirmo sincronizar somente o CRT já aprovado, sem nova operação financeira.
          </label>
        </div>
        <button type="button" class="btn btn-sm btn-primary" id="btnSincronizarCrtTef65">
          Sincronizar CRT confirmado
        </button>
        <div id="msgSincronizarCrtTef65" class="small mt-2" role="status" aria-live="polite"></div>
      </div>`;
  }

  function renderSlot(slot, slotId) {
    if (!slot) {
      return `<p class="small mb-0 text-muted">Slot ${escapeHtml(slotId || 'TEF27')}:
        (sem sessão / não projetado)</p>`;
    }
    return `<p class="small mb-0">
      Slot <code>${escapeHtml(slot.slotId || slotId || 'TEF27')}</code>:
      estado=<code>${escapeHtml(slot.estado || '—')}</code>
      · venda=<code>${escapeHtml(String(slot.vendaId != null ? slot.vendaId : '—'))}</code>
      · TEF=<code>${escapeHtml(String(slot.tefTransacaoId != null ? slot.tefTransacaoId : '—'))}</code>
      · EST=<code>${escapeHtml(slot.estPermit || '—')}</code>
      · PAGAMENTO=<code>${escapeHtml(slot.pagamentoPermit || '—')}</code>
    </p>`;
  }

  function normalizarEstadoGo(estado) {
    const e = String(estado || 'AUSENTE').toUpperCase();
    if (e === 'ISSUED' || e === 'CONSUMED' || e === 'BLOQUEADO') return e;
    return 'AUSENTE';
  }

  function extrairEstadoGo(info) {
    if (!info || typeof info !== 'object') return 'AUSENTE';
    return normalizarEstadoGo(
      info.estado
      || info.go?.status
      || (info.codigo === 'TEF37_GO_JA_ISSUED' ? 'ISSUED' : null)
    );
  }

  function renderBlocoGoTef37(goInfo) {
    const estado = extrairEstadoGo(goInfo);
    const alvo = goInfo?.alvo || ALVO_GO_TEF37;
    const frase = goInfo?.fraseEsperada
      || fraseGoEstParaAlvo(alvo.vendaId, alvo.tefTransacaoId, alvo.slotId);
    const goId = goInfo?.go?.goId || goInfo?.goId || null;
    const podeEmitir = estado === 'AUSENTE' || estado === 'BLOQUEADO';
    const valorCentavos = Number(alvo.valorCentavos != null ? alvo.valorCentavos : 0);
    const valorFmt = Number.isFinite(valorCentavos) && valorCentavos > 0
      ? (valorCentavos / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
      : '—';
    return `
      <div class="mb-3 border rounded p-2" id="blocoGoEstTef37">
        <div class="fw-bold mb-1">GO TEF-37 — autorização de execução financeira</div>
        <div class="small mb-2">
          Estado no ledger:
          <code id="lblGoEstEstado">${escapeHtml(estado)}</code>
          · execução financeira autorizada:
          <code id="lblGoExecucaoFinanceira">${escapeHtml(estado === 'ISSUED' ? 'sim (ISSUED)' : 'não')}</code>
          ${goId
            ? `· goId <code id="lblGoEstId">${escapeHtml(String(goId))}</code>`
            : '<code id="lblGoEstId" class="d-none"></code>'}
        </div>
        ${estado === 'ISSUED' ? `
        <div class="alert alert-success py-2 small mb-2" id="alertaGoJaIssued">
          GO já está <code>ISSUED</code>${goId ? ` (<code>${escapeHtml(String(goId))}</code>)` : ''}.
          Não emita novamente — use <strong>Iniciar EST</strong> com confirmação manual.
        </div>` : ''}
        ${estado === 'CONSUMED' ? `
        <div class="alert alert-secondary py-2 small mb-2">
          GO <code>CONSUMED</code> — sem reuso automático. Nova emissão só após fluxo administrativo autorizado.
        </div>` : ''}
        <div class="small text-muted mb-2">
          GO é one-shot e <strong>não</strong> inicia EST.
          ${podeEmitir
            ? 'Emita o GO e, em seguida, use <strong>Iniciar EST</strong> com a confirmação manual separada.'
            : 'Emissão de novo GO bloqueada enquanto o estado atual for ' + escapeHtml(estado) + '.'}
        </div>
        <div id="painelConfirmacaoGoTef37" class="d-none border rounded p-2 bg-white mb-2">
          <div class="small mb-2">
            Confirma emitir GO para:
            venda <code>${escapeHtml(String(alvo.vendaId || ALVO_GO_TEF37.vendaId))}</code>
            · TEF <code>${escapeHtml(String(alvo.tefTransacaoId || ALVO_GO_TEF37.tefTransacaoId))}</code>
            · NSU <code>${escapeHtml(String(alvo.nsu || ALVO_GO_TEF37.nsu || '—'))}</code>
            · autorização <code>${escapeHtml(String(alvo.autorizacao || ALVO_GO_TEF37.autorizacao || '—'))}</code>
            · valor <code>${escapeHtml(valorFmt)}</code>
            · slot <code>${escapeHtml(String(alvo.slotId || ALVO_GO_TEF37.slotId))}</code>
          </div>
          <div class="alert alert-warning py-2 px-2 mb-2" id="blocoFraseOficialGoTef37">
            <div class="small fw-bold mb-1">Frase oficial esperada</div>
            <code id="txtFraseOficialGoTef37" class="d-block small user-select-all mb-2">${escapeHtml(frase)}</code>
            <button type="button" class="btn btn-sm btn-outline-dark" id="btnCopiarFraseGoTef37">Copiar frase</button>
          </div>
          <label class="form-label small mb-1" for="txtFraseGoTef37">Cole a frase de confirmação</label>
          <input type="text" class="form-control form-control-sm mb-2" id="txtFraseGoTef37"
            autocomplete="off" value="" placeholder="Cole aqui a frase copiada" />
          <div class="form-check mb-2">
            <input class="form-check-input" type="checkbox" id="chkConfirmarGoTef37">
            <label class="form-check-label small" for="chkConfirmarGoTef37">
              Confirmo emitir o GO TEF-37 (sem iniciar EST automaticamente).
            </label>
          </div>
          <div class="d-flex gap-2">
            <button type="button" class="btn btn-sm btn-warning" id="btnConfirmarEmissaoGoTef37">Confirmar emissão do GO</button>
            <button type="button" class="btn btn-sm btn-outline-secondary" id="btnCancelarPainelGoTef37">Cancelar</button>
          </div>
        </div>
        <div id="msgGoEstTef37" class="small"></div>
      </div>`;
  }

  /**
   * Atualiza rótulos do menu do histórico conforme status (operacional / TEF-28 / indisponível).
   */
  async function atualizarRotulosMenuEstornoHistorico() {
    const botoes = document.querySelectorAll('.btn-estorno-tef-menu[data-venda-id]');
    if (!botoes.length) return;
    await Promise.all(Array.from(botoes).map(async (btn) => {
      const vendaId = btn.getAttribute('data-venda-id');
      const tefId = btn.getAttribute('data-tef-id') || '';
      const qs = new URLSearchParams();
      if (vendaId) qs.set('venda_id', vendaId);
      if (tefId) qs.set('tef_transacao_id', tefId);
      try {
        const { data } = await fetchJson(`/tef/estorno/status?${qs.toString()}`);
        const rotulo = data?.rotulo_menu
          || data?.tef28_menu?.rotuloMenu
          || 'Estorno TEF';
        const span = btn.querySelector('.est-menu-rotulo');
        if (span) span.textContent = rotulo;
        const viaOp = caminhoOperacional(data);
        const via28 = caminhoTef28(data);
        btn.dataset.caminhoEst = via28 ? 'tef28' : (viaOp ? 'operacional' : 'indisponivel');
        btn.title = via28 || viaOp
          ? (data?.mensagem || 'Estorno TEF disponível')
          : ([data?.motivo_bloqueio, data?.mensagem].filter(Boolean).join(' — ')
            || 'Estorno TEF indisponível — clique para ver o diagnóstico');
      } catch (_) { /* best-effort */ }
    }));
  }

  function exigirBootstrapModal() {
    if (typeof bootstrap === 'undefined' || !bootstrap.Modal) {
      throw new Error('Bootstrap Modal indisponível — não foi possível abrir o diagnóstico EST.');
    }
  }

  function renderConsultaRuntimeReadOnly() {
    const homologacaoTef28 = root.PdvTef28Homologacao;
    if (!homologacaoTef28
      || typeof homologacaoTef28.consultarEstadoRuntimeReadOnly !== 'function') return '';
    return `
      <section class="border rounded p-3 mb-3" id="blocoRuntimeTef28ReadOnly">
        <div class="fw-bold mb-1">Consulta runtime TEF-28 — somente leitura</div>
        <div class="small text-muted mb-2">
          Consulta o snapshot atual do Native Host e da lease. Não inicia Host nem envia comandos TEF.
        </div>
        <div class="d-flex flex-wrap align-items-center gap-2 mb-2">
          <button type="button" class="btn btn-sm btn-outline-primary" id="btnConsultarRuntimeTef28">
            Consultar Native Host e lease
          </button>
          <span class="small">Horário: <code id="horarioConsultaRuntimeTef28">Não consultado</code></span>
          <span class="badge text-bg-secondary" id="httpStatusRuntimeTef28">Sem consulta</span>
        </div>
        <pre class="small border rounded bg-light p-2 mb-2 text-wrap" id="jsonRuntimeTef28"
          role="status" aria-live="polite">Nenhuma consulta realizada.</pre>
        <button type="button" class="btn btn-sm btn-outline-secondary" id="btnCopiarRuntimeTef28" disabled>
          Copiar resultado JSON
        </button>
        <span class="small ms-2" id="resultadoCopiaRuntimeTef28" role="status" aria-live="polite"></span>
      </section>`;
  }

  function renderizarResultadoRuntimeReadOnly(resultado, elementos) {
    const statusHttp = resultado.httpStatus == null
      ? 'Sem resposta HTTP'
      : `HTTP ${resultado.httpStatus}`;
    elementos.horario.textContent = resultado.consultadoEm || '—';
    elementos.httpStatus.textContent = statusHttp;
    elementos.httpStatus.className = `badge ${resultado.ok ? 'text-bg-success' : 'text-bg-danger'}`;
    elementos.json.textContent = resultado.json || '';
    elementos.copiar.disabled = !resultado.json;
  }

  async function abrirEstornoTefPdv(vendaId, opcoes = {}) {
    removerModal();
    let tefId = opcoes.tefTransacaoId != null && opcoes.tefTransacaoId !== ''
      ? Number(opcoes.tefTransacaoId)
      : null;
    if (!Number.isFinite(tefId) || tefId <= 0) tefId = null;
    const qs = new URLSearchParams();
    if (vendaId) qs.set('venda_id', String(vendaId));
    if (tefId) qs.set('tef_transacao_id', String(tefId));

    let status = {};
    let statusHttp = 0;
    try {
      const { response, data } = await fetchJson(`/tef/estorno/status?${qs.toString()}`);
      status = data || {};
      statusHttp = response.status;
      if (!response.ok) {
        notify(`Falha ao consultar status EST (HTTP ${response.status}).`, 'warning');
      }
    } catch (err) {
      notify(`Erro ao consultar status EST: ${err && err.message ? err.message : err}`, 'danger');
      status = {
        bloqueado: true,
        mensagem: 'Falha de rede ao consultar /tef/estorno/status.',
        motivo_bloqueio: 'TEF31_STATUS_FETCH_FALHOU',
        passos_pendentes: [{
          codigo: 'TEF31_STATUS_FETCH_FALHOU',
          passo: 'Verificar autenticação/API e tentar novamente.'
        }]
      };
    }

    // TEF-36 — servidor pode resolver TEF pelo vínculo/slot quando o menu não tem data-tef-id.
    const tefResolvido = Number(
      status.tef_transacao_id
      || status.tef_resumo?.id
      || status.tef28_menu?.tefTransacaoId
      || status.slot_tef27?.tefTransacaoId
      || status.slot_tef27_credito?.tefTransacaoId
      || status.slot_tef27_debito?.tefTransacaoId
      || status.driver_est?.permitLedger?.tefTransacaoId
      || tefId
    );
    if (Number.isFinite(tefResolvido) && tefResolvido > 0) tefId = tefResolvido;

    const viaTef28 = caminhoTef28(status);
    const viaOperacional = !viaTef28 && caminhoOperacional(status);
    const viaPix = statusEhPix(status);
    const slotMenu = String(status.tef28_menu?.slotId || status.diagnostico_tef28?.slotId || '').toUpperCase();
    // Qualquer DÉBITO/CRÉDITO elegível no TEF-28 (não só o alvo legado 87/15).
    const alvoGoCompativel = viaTef28
      && !viaPix
      && status?.tef28_menu?.autorizadoTef28 === true
      && (slotMenu === 'TEF27-DEBITO' || slotMenu === 'TEF27-CREDITO');
    const alvoPixAutorizado = viaPix
      && status?.tef28_menu?.autorizadoTef28 === true
      && String(status?.tef28_menu?.slotId || '').toUpperCase() === 'TEF27-PIX';
    const alvoOperacional = viaOperacional && elegivelEstornoOperacional(status);
    const alvoAutorizado = alvoGoCompativel || alvoPixAutorizado || alvoOperacional;
    const slotEstadoAtual = String(
      status.slot_tef27?.estado
      || status.slot_tef27_debito?.estado
      || status.slot_tef27_credito?.estado
      || status.slot_tef27_pix?.estado
      || status.diagnostico_tef28?.slot_tef27?.estado
      || status.diagnostico_tef28?.slot_tef27_debito?.estado
      || status.diagnostico_tef28?.slot_tef27_credito?.estado
      || status.diagnostico_tef28?.slot_tef27_pix?.estado
      || ''
    );
    const estJaConfirmado = status?.tef_resumo?.reversao_executada === true
      || Number(status?.tef_resumo?.reversao_executada) === 1
      || (!viaOperacional && slotEstadoAtual === 'CONCLUIDO');
    const passos = status.passos_pendentes
      || status.diagnostico_tef28?.passos_pendentes
      || [];
    const rotulo = alvoOperacional
      ? (status?.rotulo_menu || 'Estorno TEF')
      : (alvoPixAutorizado
        ? (status?.rotulo_menu || 'Devolução PIX')
        : (alvoGoCompativel
          ? (status?.rotulo_menu || 'Estorno TEF (homologação)')
          : (viaTef28 && !viaPix
            ? 'Estorno TEF (homologação — pendente)'
            : (status?.rotulo_menu || (viaPix
              ? 'Devolução PIX (indisponível)'
              : 'Estorno TEF (indisponível)')))));
    const motivo = status.motivo_bloqueio
      || status.tef28_menu?.codigo
      || status.diagnostico_tef28?.codigo
      || (viaTef28 || viaOperacional ? null : 'TEF28_EST_BLOQUEADO');

    // TEF-38 — GO só no caminho de homologação TEF-28 (não no estorno operacional diário).
    const tefResumoAlvo = status.tef_resumo || {};
    const valorCentavosAlvo = tefResumoAlvo.valor != null
      ? Math.round(Number(tefResumoAlvo.valor) * 100)
      : null;
    const alvoCorrente = {
      slotId: slotMenu || status.tef28_menu?.slotId || ALVO_GO_TEF37.slotId,
      vendaId: Number(vendaId) || ALVO_GO_TEF37.vendaId,
      tefTransacaoId: Number(tefId) || ALVO_GO_TEF37.tefTransacaoId,
      nsu: String(tefResumoAlvo.nsu || ''),
      autorizacao: String(tefResumoAlvo.autorizacao || ''),
      valorCentavos: Number.isFinite(valorCentavosAlvo) && valorCentavosAlvo > 0
        ? valorCentavosAlvo
        : ALVO_GO_TEF37.valorCentavos
    };
    const fraseCorrente = fraseGoEstParaAlvo(
      alvoCorrente.vendaId,
      alvoCorrente.tefTransacaoId,
      alvoCorrente.slotId
    );
    let goInfo = null;
    if (alvoGoCompativel) {
      goInfo = status.driver_est?.goEstReal || null;
      if (goInfo) {
        goInfo = {
          ...goInfo,
          estado: extrairEstadoGo(goInfo),
          go: goInfo.go || null,
          alvo: goInfo.alvo || alvoCorrente,
          fraseEsperada: goInfo.fraseEsperada || fraseCorrente
        };
      }
      try {
        const { response: goResp, data: goData } = await fetchJson('/tef/homologacao-tef28/go-est-real');
        if (goResp.ok && goData) {
          const alvoGo = goData.alvo && goData.go && goData.go.status === 'ISSUED'
            ? goData.alvo
            : alvoCorrente;
          goInfo = {
            estado: extrairEstadoGo(goData),
            go: goData.go || null,
            alvo: alvoGo,
            fraseEsperada: fraseGoEstParaAlvo(
              alvoGo.vendaId,
              alvoGo.tefTransacaoId,
              alvoGo.slotId
            )
          };
        }
      } catch (_) {
        goInfo = goInfo || {
          estado: 'AUSENTE',
          alvo: alvoCorrente,
          fraseEsperada: fraseCorrente
        };
      }
      if (goInfo && (!goInfo.alvo || !goInfo.fraseEsperada)) {
        goInfo.alvo = goInfo.alvo || alvoCorrente;
        goInfo.fraseEsperada = goInfo.fraseEsperada || fraseCorrente;
      }
    }

    const modalHtml = `
      <div class="modal fade" id="modalEstornoTefPdv" tabindex="-1" aria-hidden="true">
        <div class="modal-dialog modal-lg modal-dialog-centered modal-dialog-scrollable">
          <div class="modal-content">
            <div class="modal-header ${alvoAutorizado ? 'bg-primary text-white' : 'bg-warning'}">
              <h5 class="modal-title">${escapeHtml(rotulo)} — venda #${Number(vendaId) || '—'}</h5>
              <button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="Fechar"></button>
            </div>
            <div class="modal-body">
              <div class="alert ${alvoAutorizado ? 'alert-primary' : 'alert-warning'}">
                <strong>${escapeHtml(status?.mensagem || (viaPix ? 'Devolução PIX não autorizada.' : 'EST não autorizado.'))}</strong>
                <div class="small mt-1">
                  Venda <code>${escapeHtml(String(vendaId || status.venda_id || '—'))}</code>
                  · TEF <code>${escapeHtml(String(tefId != null ? tefId : (status.tef_transacao_id || '—')))}</code>
                  · HTTP status <code>${escapeHtml(String(statusHttp || '—'))}</code>
                  ${motivo ? `· motivo <code>${escapeHtml(motivo)}</code>` : ''}
                </div>
                <div class="small mt-1">
                  ${alvoOperacional
                    ? 'Caminho operacional CDS. Sem sessão TEF-28 e sem GO TEF-37. NFC-e não é cancelada automaticamente. EST não inicia sozinho — confirme abaixo.'
                    : (alvoPixAutorizado
                    ? 'Caminho DEVOLUCAO_PIX TEF-28 autorizado. Gates OFF. NFC-e não é cancelada automaticamente. Devolução não inicia sozinha.'
                    : (alvoGoCompativel
                    ? 'Caminho TEF-28 autorizado. Gates globais permanecem OFF. NFC-e não é cancelada automaticamente. EST não inicia sozinho.'
                    : (viaTef28 && !viaPix
                      ? 'CRT confirmado está vinculado ao slot correto. EST permanece bloqueado para este alvo; esta tela não autoriza nem inicia EST.'
                    : (passos.some((p) => p && p.acao === 'reconciliar_est_sem_tx')
                      ? 'Estado bloqueado por EST RECUSADO/CONSUMED pré-TX. <strong>Não</strong> ative sessão, <strong>não</strong> sincronize CRT e <strong>não</strong> inicie EST — use a reconciliação administrativa abaixo.'
                      : (passos.some((p) => p && p.acao === 'sincronizar_pix')
                        ? 'Devolução PIX usa TEF27-PIX. Sincronize o PIX confirmado se o vínculo ainda não existir (sem nova cobrança).'
                        : (passos.some((p) => p && p.acao === 'sincronizar_crt')
                        ? 'EST legado/mock <strong>não</strong> será usado. Sincronize o CRT confirmado apenas se o vínculo venda/TEF ainda não existir (sem nova cobrança).'
                        : 'EST/devolução legado/mock <strong>não</strong> será usado. Siga a ação indicada nos passos pendentes — não repita etapas incompatíveis.'))))))}
                </div>
              </div>

              <div class="mb-3">
                <div class="fw-bold mb-1">Passos pendentes</div>
                ${alvoAutorizado
                  ? `<p class="small mb-0 text-success">Nenhum — caminho ${alvoOperacional ? 'operacional' : 'TEF-28'} pronto para confirmação manual.</p>`
                  : renderPassosPendentes(passos)}
              </div>

              ${viaTef28 || viaOperacional ? '' : renderRecuperacaoEstPreTx(status, vendaId, tefId)}
              ${viaOperacional ? '' : renderSincronizacaoPix(status, vendaId, tefId)}
              ${viaOperacional ? '' : renderSincronizacaoCrtTef65(status, vendaId, tefId)}

              ${viaOperacional ? '' : `<div class="mb-3 border rounded p-2 bg-light">
                ${renderSlot(status.slot_tef27 || status.diagnostico_tef28?.slot_tef27,
                  status.diagnostico_tef28?.slotId || status.tef28_menu?.slotId)}
                ${viaPix
                  ? `<hr class="my-2">${renderSlot(
                    status.slot_tef27_pix || status.diagnostico_tef28?.slot_tef27_pix,
                    'TEF27-PIX'
                  )}`
                  : (status.diagnostico_tef28?.slotId !== 'TEF27-DEBITO'
                  ? `<hr class="my-2">${renderSlot(
                    status.slot_tef27_debito || status.diagnostico_tef28?.slot_tef27_debito,
                    'TEF27-DEBITO'
                  )}`
                  : '')}
              </div>`}

              ${(() => {
                const tef = status.tef_resumo || {};
                const temTef = tef.id != null || tefId != null;
                if (!temTef) return '';
                return `<div class="mb-3 border rounded p-2">
                  <div class="fw-bold mb-1">Transação TEF (confirmação)</div>
                  <div class="small">
                    Venda <code>${escapeHtml(String(vendaId || tef.venda_id || '—'))}</code>
                    · TEF <code>${escapeHtml(String(tefId != null ? tefId : (tef.id || '—')))}</code>
                    · Tipo <code>${escapeHtml(String(tef.tipo || '—'))}</code>
                    · Valor <code>R$ ${escapeHtml(Number(tef.valor != null ? tef.valor : 0).toFixed(2))}</code>
                    · NSU <code>${escapeHtml(String(tef.nsu || '—'))}</code>
                    · Autorização <code>${escapeHtml(String(tef.autorizacao || '—'))}</code>
                    · Status <code>${escapeHtml(String(tef.status || '—'))}</code>
                  </div>
                  <div class="small mt-1 text-muted">
                    Driver server-side:
                    <code>${escapeHtml(status.driver_est?.pronto === true ? (status.driver_est.fonte || 'pronto') : (status.driver_est?.codigo || 'não verificado'))}</code>
                    · bridge: <code>${escapeHtml(status.driver_est?.bridgeConectado === true || status.driver_est?.bridgeDisponivel === true ? 'ok' : 'ausente')}</code>
                    · dllLoaded: <code>${escapeHtml(status.driver_est?.dllLoaded === true ? 'sim' : 'não')}</code>
                    ${status.driver_est?.dllLoaded !== true && status.driver_est?.causaDllLoadedFalse
                      ? `· causa dll: <code>${escapeHtml(String(status.driver_est.causaDllLoadedFalse))}</code>`
                      : ''}
                    · contrato EST: <code>${escapeHtml(status.driver_est?.contratoEstDisponivel === true ? 'ok' : 'não')}</code>
                    · intent: <code>${escapeHtml(status.driver_est?.intentAutorizado === true ? 'ok' : 'não')}</code>
                    · TX_START: <code>${escapeHtml(status.driver_est?.txStartAutorizado === true || status.driver_est?.segurancaTxStart?.autorizavel === true ? 'ok' : 'bloqueado')}</code>
                    · host: <code>${escapeHtml(String(status.driver_est?.nativeHostEstado || '—'))}</code>
                    · Rota: <code>${escapeHtml(status.rota_est_operacional || status.rota_devolucao_pix_tef28 || status.rota_est_tef28 || 'bloqueada')}</code>
                    · Autoexecução: <strong>não</strong>
                  </div>
                  ${status.driver_est?.segurancaTxStart?.motivo
                    ? `<div class="small text-warning mt-1">${escapeHtml(String(status.driver_est.segurancaTxStart.motivo))}</div>`
                    : ''}
                </div>`;
              })()}

              ${alvoGoCompativel ? renderBlocoGoTef37(goInfo) : ''}

              ${viaOperacional ? '' : renderConsultaRuntimeReadOnly()}

              ${alvoOperacional ? `
              <div class="form-check mb-3">
                <input class="form-check-input" type="checkbox" id="chkConfirmarOperadorEst"
                  ${estJaConfirmado ? 'checked disabled' : ''}>
                <label class="form-check-label" for="chkConfirmarOperadorEst">
                  ${estJaConfirmado
                    ? 'EST já confirmado nesta TEF — não iniciar novamente.'
                    : 'Confirmo iniciar o estorno TEF (EST Destaxa) desta venda aprovada.'}
                </label>
              </div>
              <div class="mb-2 small text-muted">
                TEF: <code>${escapeHtml(String(tefId || status?.tef_resumo?.id || '—'))}</code>
                · NSU: <code>${escapeHtml(String(status?.tef_resumo?.nsu || '—'))}</code>
                · Autorização: <code>${escapeHtml(String(status?.tef_resumo?.autorizacao || '—'))}</code>
              </div>` : (alvoPixAutorizado ? `
              <div class="form-check mb-3">
                <input class="form-check-input" type="checkbox" id="chkConfirmarOperadorEst"
                  ${estJaConfirmado ? 'checked disabled' : ''}>
                <label class="form-check-label" for="chkConfirmarOperadorEst">
                  ${estJaConfirmado
                    ? 'Devolução PIX já confirmada nesta TEF.'
                    : 'Confirmo iniciar a devolução PIX TEF-28 (reversão da TEF vinculada; sem nova cobrança).'}
                </label>
              </div>
              <div class="mb-2 small text-muted">
                Slot: <code>TEF27-PIX</code>
                · TEF: <code>${escapeHtml(String(tefId || status?.tef28_menu?.tefTransacaoId || '—'))}</code>
                · NSU: <code>${escapeHtml(String(status?.tef_resumo?.nsu || '—'))}</code>
              </div>` : (alvoGoCompativel ? `
              <div class="form-check mb-3">
                <input class="form-check-input" type="checkbox" id="chkConfirmarOperadorEst"
                  ${estJaConfirmado ? 'checked disabled' : ''}>
                <label class="form-check-label" for="chkConfirmarOperadorEst">
                  ${estJaConfirmado
                    ? 'EST já confirmado nesta TEF — não iniciar novamente.'
                    : 'Confirmo iniciar o EST Destaxa da homologação TEF-28 (reversão da TEF vinculada; sem nova cobrança).'}
                </label>
              </div>
              <div class="mb-2 small text-muted">
                Slot: <code>${escapeHtml(status?.tef28_menu?.slotId || 'TEF27-DEBITO')}</code>
                · TEF: <code>${escapeHtml(String(tefId || status?.tef28_menu?.tefTransacaoId || '—'))}</code>
              </div>` : (viaTef28 && !viaPix ? `
              <div class="alert alert-secondary small">
                CRT sincronizado sem nova cobrança. EST permanece bloqueado para este alvo; a operação desta sprint termina aqui.
              </div>` : `
              <div class="alert alert-secondary small">
                ${viaPix ? 'Ação de devolução PIX permanece bloqueada até sincronizar TEF27-PIX.' : 'Ação EST permanece bloqueada até autorização TEF-28 ou estorno operacional.'}
                ${passos.some((p) => p && p.acao === 'reconciliar_est_sem_tx')
                  ? 'Recupere com <strong>reconciliação TEF-34</strong> (sem sync CRT / sem nova tentativa EST). Depois atualize o diagnóstico.'
                  : (passos.some((p) => p && p.acao === 'sincronizar_pix')
                    ? 'Sincronize o PIX confirmado (sem nova cobrança) e atualize o diagnóstico.'
                    : (passos.some((p) => p && p.acao === 'sincronizar_crt')
                    ? 'Se o vínculo venda/TEF ainda não existir, sincronize o CRT confirmado (sem nova cobrança) e atualize o diagnóstico.'
                    : 'Atualize o diagnóstico após concluir a ação indicada nos passos pendentes.'))}
              </div>`)))}

              <div id="estPdvResultado" class="border rounded p-3 bg-light d-none"></div>
            </div>
            <div class="modal-footer flex-wrap gap-2">
              <button type="button" class="btn btn-outline-secondary" id="btnAtualizarDiagEstPdv">Atualizar diagnóstico</button>
              ${alvoGoCompativel
                ? (extrairEstadoGo(goInfo) === 'AUSENTE' || extrairEstadoGo(goInfo) === 'BLOQUEADO'
                  ? '<button type="button" class="btn btn-outline-warning" id="btnAutorizarGoTef37">Autorizar GO TEF-37 — EST real</button>'
                  : `<button type="button" class="btn btn-outline-secondary" id="btnAutorizarGoTef37" disabled title="GO já ${escapeHtml(extrairEstadoGo(goInfo))} — não reemitir">GO ${escapeHtml(extrairEstadoGo(goInfo))} — emissão bloqueada</button>`)
                : ''}
              <button type="button" class="btn btn-secondary" data-bs-dismiss="modal">Fechar</button>
              ${alvoOperacional
                ? (estJaConfirmado
                  ? '<button type="button" class="btn btn-primary" id="btnIniciarEstPdv" disabled title="EST já confirmado — não iniciar novamente">EST concluído</button>'
                  : '<button type="button" class="btn btn-primary" id="btnIniciarEstPdv">Iniciar EST</button>')
                : (alvoPixAutorizado
                ? (estJaConfirmado
                  ? '<button type="button" class="btn btn-primary" id="btnIniciarEstPdv" disabled title="Devolução PIX já concluída">Devolução concluída</button>'
                  : '<button type="button" class="btn btn-primary" id="btnIniciarEstPdv">Iniciar devolução PIX TEF-28</button>')
                : (alvoGoCompativel
                ? (estJaConfirmado
                  ? '<button type="button" class="btn btn-primary" id="btnIniciarEstPdv" disabled title="EST já confirmado — não iniciar novamente">EST concluído</button>'
                  : '<button type="button" class="btn btn-primary" id="btnIniciarEstPdv">Iniciar EST homologação TEF-28</button>')
                : `<button type="button" class="btn btn-primary" id="btnIniciarEstPdv" disabled title="${viaPix ? 'Devolução PIX bloqueada' : 'EST bloqueado para este alvo'}">${viaPix ? 'Devolução PIX bloqueada' : 'EST bloqueado'}</button>`))}
            </div>
          </div>
        </div>
      </div>`;

    exigirBootstrapModal();
    const wrap = document.createElement('div');
    wrap.innerHTML = modalHtml;
    document.body.appendChild(wrap);
    const modalEl = document.getElementById('modalEstornoTefPdv');
    const modal = bootstrap.Modal.getOrCreateInstance(modalEl);
    modal.show();
    notify(
      alvoOperacional
        ? 'Estorno operacional liberado — confirme e inicie o EST (sem TEF-28/GO).'
        : (alvoPixAutorizado
        ? 'Diagnóstico PIX: caminho DEVOLUCAO_PIX autorizado (execução só com confirmação).'
        : (alvoGoCompativel
        ? 'Diagnóstico EST: caminho TEF-28 autorizado (execução só com confirmação).'
        : (viaTef28 && !viaPix
          ? 'CRT confirmado no ledger; EST permanece bloqueado para este alvo.'
          : `Diagnóstico ${viaPix ? 'PIX' : 'EST'}: ${motivo || 'bloqueado'} — veja os passos pendentes.`))),
      alvoAutorizado ? 'info' : 'warning'
    );

    document.getElementById('btnAtualizarDiagEstPdv').addEventListener('click', () => {
      modal.hide();
      abrirEstornoTefPdvSeguro(vendaId, { tefTransacaoId: tefId });
    });

    const btnConsultarRuntime = document.getElementById('btnConsultarRuntimeTef28');
    const btnCopiarRuntime = document.getElementById('btnCopiarRuntimeTef28');
    const horarioRuntime = document.getElementById('horarioConsultaRuntimeTef28');
    const statusRuntime = document.getElementById('httpStatusRuntimeTef28');
    const jsonRuntime = document.getElementById('jsonRuntimeTef28');
    const msgCopiaRuntime = document.getElementById('resultadoCopiaRuntimeTef28');
    let jsonRuntimeParaCopiar = '';
    const homologacaoTef28 = root.PdvTef28Homologacao;
    if (btnConsultarRuntime && homologacaoTef28
      && typeof homologacaoTef28.consultarEstadoRuntimeReadOnly === 'function') {
      btnConsultarRuntime.addEventListener('click', async () => {
        btnConsultarRuntime.disabled = true;
        if (statusRuntime) {
          statusRuntime.textContent = 'Consultando';
          statusRuntime.className = 'badge text-bg-secondary';
        }
        try {
          const resultado = await homologacaoTef28.consultarEstadoRuntimeReadOnly();
          renderizarResultadoRuntimeReadOnly(resultado, {
            horario: horarioRuntime,
            httpStatus: statusRuntime,
            json: jsonRuntime,
            copiar: btnCopiarRuntime
          });
          jsonRuntimeParaCopiar = resultado.json || '';
          if (msgCopiaRuntime) msgCopiaRuntime.textContent = '';
        } catch (_) {
          const consultadoEm = new Date().toISOString();
          const resultado = {
            ok: false,
            httpStatus: null,
            consultadoEm,
            json: JSON.stringify({
              consultadoEm,
              httpStatus: null,
              resposta: { error: 'Falha ao apresentar o resultado da consulta runtime.' }
            }, null, 2)
          };
          renderizarResultadoRuntimeReadOnly(resultado, {
            horario: horarioRuntime,
            httpStatus: statusRuntime,
            json: jsonRuntime,
            copiar: btnCopiarRuntime
          });
          jsonRuntimeParaCopiar = resultado.json;
        } finally {
          btnConsultarRuntime.disabled = false;
        }
      });
    }
    if (btnCopiarRuntime && homologacaoTef28
      && typeof homologacaoTef28.copiarJsonRuntimeReadOnly === 'function') {
      btnCopiarRuntime.addEventListener('click', async () => {
        const copiado = await homologacaoTef28.copiarJsonRuntimeReadOnly(jsonRuntimeParaCopiar);
        if (msgCopiaRuntime) {
          msgCopiaRuntime.textContent = copiado
            ? 'JSON sanitizado copiado.'
            : 'Não foi possível copiar o JSON.';
          msgCopiaRuntime.className = copiado ? 'small ms-2 text-success' : 'small ms-2 text-danger';
        }
      });
    }

    const btnCopiarRec = document.getElementById('btnCopiarFraseReconciliacaoEst');
    if (btnCopiarRec) {
      btnCopiarRec.addEventListener('click', async () => {
        const frase = document.getElementById('txtFraseReconciliacaoEst')?.textContent?.trim()
          || 'CONFIRMO RECONCILIACAO TEF34 EST SEM TX FINANCEIRA';
        try {
          if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            await navigator.clipboard.writeText(frase);
          } else {
            const ta = document.createElement('textarea');
            ta.value = frase;
            ta.setAttribute('readonly', '');
            ta.style.position = 'fixed';
            ta.style.left = '-9999px';
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            document.body.removeChild(ta);
          }
          notify('Frase de reconciliação copiada.', 'success');
        } catch (_) {
          notify('Não foi possível copiar a frase.', 'warning');
        }
      });
    }
    const btnReconciliar = document.getElementById('btnReconciliarEstSemTx');
    if (btnReconciliar) {
      btnReconciliar.addEventListener('click', async () => {
        const fraseEsperada = document.getElementById('txtFraseReconciliacaoEst')?.textContent?.trim()
          || 'CONFIRMO RECONCILIACAO TEF34 EST SEM TX FINANCEIRA';
        const frase = String(document.getElementById('txtFraseReconciliacaoEstInput')?.value || '').trim();
        const chk = document.getElementById('chkReconciliarEstSemTx')?.checked === true;
        const msgRec = document.getElementById('msgReconciliacaoEstPreTx');
        if (!chk) {
          notify('Marque a confirmação de reconciliação sem TX financeira.', 'warning');
          return;
        }
        if (frase !== fraseEsperada) {
          if (msgRec) {
            msgRec.innerHTML = '<span class="text-danger">A frase não corresponde à oficial. Copie e cole novamente.</span>';
          }
          notify('Frase de reconciliação incorreta.', 'warning');
          return;
        }
        btnReconciliar.disabled = true;
        try {
          const { response, data } = await fetchJson('/tef/homologacao-tef28/reconciliar-est-sem-tx', {
            method: 'POST',
            body: JSON.stringify({
              slot_id: 'TEF27-DEBITO',
              venda_id: Number(btnReconciliar.getAttribute('data-venda-id') || vendaId || 87),
              tef_transacao_id: Number(btnReconciliar.getAttribute('data-tef-id') || tefId || 15),
              confirmacao_reconciliacao: frase,
              confirmacao_sem_tx_financeira: true,
              evidencia_sem_tx_start: true
            })
          });
          if (response.ok && (data?.ok === true || data?.sucesso === true)) {
            if (msgRec) {
              msgRec.innerHTML = '<span class="text-success">Ledger restaurado (PRONTO_REVERSAO + EST ISSUED). Atualize o diagnóstico. Emita GO TEF-37 antes de iniciar EST.</span>';
            }
            notify('Reconciliação TEF-34 concluída sem TX financeira.', 'success');
          } else {
            if (msgRec) {
              msgRec.innerHTML = `<span class="text-danger">${escapeHtml(data?.mensagem || data?.codigo || `HTTP ${response.status}`)}</span>`;
            }
            notify(data?.mensagem || 'Reconciliação recusada.', 'warning');
          }
        } catch (err) {
          if (msgRec) {
            msgRec.innerHTML = `<span class="text-danger">${escapeHtml(err && err.message ? err.message : err)}</span>`;
          }
          notify(`Falha na reconciliação: ${err && err.message ? err.message : err}`, 'danger');
        }
        btnReconciliar.disabled = false;
      });
    }

    const btnSincronizarPix = document.getElementById('btnSincronizarPixTef28');
    const msgSincronizarPix = document.getElementById('msgSincronizarPixTef28');
    if (btnSincronizarPix) {
      btnSincronizarPix.addEventListener('click', async () => {
        const confirmado = document.getElementById('chkConfirmarSyncPixTef28')?.checked === true;
        if (!confirmado) {
          notify('Marque a confirmação para sincronizar o PIX aprovado.', 'warning');
          return;
        }
        if (btnSincronizarPix.disabled || btnSincronizarPix.dataset.emAndamento === '1') return;
        btnSincronizarPix.dataset.emAndamento = '1';
        btnSincronizarPix.disabled = true;
        try {
          const { response, data } = await fetchJson(
            '/tef/homologacao-tef28/sincronizar-pix-confirmado',
            {
              method: 'POST',
              body: JSON.stringify({
                slot_id: 'TEF27-PIX',
                venda_id: Number(vendaId) || null,
                tef_transacao_id: tefId != null ? Number(tefId) : null,
                confirmacao_manual_operador: true
              })
            }
          );
          if (response.ok && data?.ok === true) {
            if (msgSincronizarPix) {
              msgSincronizarPix.innerHTML = `<span class="text-success">
                PIX sincronizado no TEF27-PIX. Nenhuma cobrança ou devolução foi iniciada.
                Use “Atualizar diagnóstico” e depois inicie a devolução PIX.
              </span>`;
            }
            btnSincronizarPix.textContent = 'PIX sincronizado — atualizar diagnóstico';
            notify('PIX confirmado sincronizado sem nova operação financeira.', 'success');
          } else {
            if (msgSincronizarPix) {
              msgSincronizarPix.innerHTML = `<span class="text-danger">
                ${escapeHtml(data?.mensagem || data?.codigo || `Falha HTTP ${response.status}`)}
              </span>`;
            }
            btnSincronizarPix.disabled = false;
            notify(data?.mensagem || 'Sincronização PIX recusada.', 'warning');
          }
        } catch (error) {
          if (msgSincronizarPix) {
            msgSincronizarPix.innerHTML = `<span class="text-danger">
              ${escapeHtml(error && error.message ? error.message : error)}
            </span>`;
          }
          btnSincronizarPix.disabled = false;
          notify('Falha ao sincronizar PIX confirmado.', 'danger');
        } finally {
          btnSincronizarPix.dataset.emAndamento = '0';
        }
      });
    }

    const btnSincronizarCrt = document.getElementById('btnSincronizarCrtTef65');
    const msgSincronizarCrt = document.getElementById('msgSincronizarCrtTef65');
    const btnCopiarFraseTef65 = document.getElementById('btnCopiarFraseReconciliacaoTef65');
    if (btnCopiarFraseTef65) {
      btnCopiarFraseTef65.addEventListener('click', async () => {
        try {
          if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            await navigator.clipboard.writeText(FRASE_RECONCILIACAO_TEF65);
          } else {
            const ta = document.createElement('textarea');
            ta.value = FRASE_RECONCILIACAO_TEF65;
            ta.setAttribute('readonly', '');
            ta.style.position = 'fixed';
            ta.style.left = '-9999px';
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            document.body.removeChild(ta);
          }
          notify('Frase TEF-65 copiada.', 'success');
        } catch (_) {
          notify('Não foi possível copiar a frase TEF-65.', 'warning');
        }
      });
    }
    if (btnSincronizarCrt) {
      btnSincronizarCrt.addEventListener('click', async () => {
        const confirmado =
          document.getElementById('chkConfirmarReconciliacaoTef65')?.checked === true;
        const fraseEsperada =
          document.getElementById('txtFraseReconciliacaoTef65')?.textContent?.trim()
          || FRASE_RECONCILIACAO_TEF65;
        const frase = String(
          document.getElementById('txtFraseReconciliacaoTef65Input')?.value || ''
        ).trim();
        if (!confirmado) {
          notify('Marque a confirmação explícita para sincronizar somente o CRT aprovado.', 'warning');
          return;
        }
        if (frase !== fraseEsperada || frase !== FRASE_RECONCILIACAO_TEF65) {
          if (msgSincronizarCrt) {
            msgSincronizarCrt.innerHTML =
              '<span class="text-danger">A frase não corresponde à confirmação oficial TEF-65.</span>';
          }
          notify('Frase TEF-65 incorreta.', 'warning');
          return;
        }
        if (btnSincronizarCrt.disabled || btnSincronizarCrt.dataset.emAndamento === '1') return;

        btnSincronizarCrt.dataset.emAndamento = '1';
        btnSincronizarCrt.disabled = true;
        try {
          const { response, data } = await fetchJson(
            '/tef/homologacao-tef28/reconciliar-credito-tef65',
            {
              method: 'POST',
              body: JSON.stringify({
                venda_id: 102,
                transacao_id: 18,
                confirmacao_explicita_operador: true,
                confirmacao_reconciliacao: frase
              })
            }
          );
          if (response.ok && data?.sucesso === true && data?.ok === true) {
            const estadoSlot = data.slot?.estado || 'atualizado';
            const estadoLease = data.lease?.estado
              || 'PENDENTE_VERIFICACAO_NO_PROCESSO_PROPRIETARIO';
            if (msgSincronizarCrt) {
              msgSincronizarCrt.innerHTML = `<span class="text-success">
                CRT sincronizado no ledger (${escapeHtml(estadoSlot)}). Nenhuma cobrança ou EST foi iniciado.
                Lease: <code>${escapeHtml(estadoLease)}</code>. Use “Atualizar diagnóstico” para confirmar o estado;
                não execute EST nesta etapa.
              </span>`;
            }
            btnSincronizarCrt.textContent = 'CRT sincronizado — atualizar diagnóstico';
            notify('CRT confirmado sincronizado sem nova operação financeira.', 'success');
          } else {
            if (msgSincronizarCrt) {
              msgSincronizarCrt.innerHTML = `<span class="text-danger">
                ${escapeHtml(data?.mensagem || data?.codigo || `Falha HTTP ${response.status}`)}
              </span>`;
            }
            btnSincronizarCrt.disabled = false;
            notify(data?.mensagem || 'Sincronização recusada pelas validações TEF-65.', 'warning');
          }
        } catch (error) {
          if (msgSincronizarCrt) {
            msgSincronizarCrt.innerHTML = `<span class="text-danger">
              ${escapeHtml(error && error.message ? error.message : error)}
            </span>`;
          }
          btnSincronizarCrt.disabled = false;
          notify('Falha ao solicitar sincronização CRT TEF-65.', 'danger');
        } finally {
          btnSincronizarCrt.dataset.emAndamento = '0';
        }
      });
    }

    const btnGo = document.getElementById('btnAutorizarGoTef37');
    const painelGo = document.getElementById('painelConfirmacaoGoTef37');
    const msgGo = document.getElementById('msgGoEstTef37');
    const lblGoEstado = document.getElementById('lblGoEstEstado');
    if (viaTef28 && btnGo && painelGo) {
      btnGo.addEventListener('click', () => {
        const estadoAtual = extrairEstadoGo({
          estado: lblGoEstado?.textContent || goInfo?.estado,
          go: goInfo?.go
        });
        if (estadoAtual === 'ISSUED' || estadoAtual === 'CONSUMED') {
          notify(`GO já está ${estadoAtual}. Não emita novamente.`, 'warning');
          painelGo.classList.add('d-none');
          return;
        }
        if (btnGo.disabled) return;
        painelGo.classList.remove('d-none');
        const txt = document.getElementById('txtFraseGoTef37');
        if (txt) {
          txt.value = '';
          txt.focus();
        }
        if (msgGo) msgGo.textContent = '';
      });
      const btnCopiarFrase = document.getElementById('btnCopiarFraseGoTef37');
      if (btnCopiarFrase) {
        btnCopiarFrase.addEventListener('click', async () => {
          const fraseEsperada = goInfo?.fraseEsperada || FRASE_GO_TEF37_PADRAO;
          try {
            if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
              await navigator.clipboard.writeText(fraseEsperada);
            } else {
              const ta = document.createElement('textarea');
              ta.value = fraseEsperada;
              ta.setAttribute('readonly', '');
              ta.style.position = 'fixed';
              ta.style.left = '-9999px';
              document.body.appendChild(ta);
              ta.select();
              document.execCommand('copy');
              document.body.removeChild(ta);
            }
            notify('Frase oficial copiada. Cole no campo de confirmação.', 'success');
          } catch (err) {
            notify('Não foi possível copiar a frase. Selecione e copie manualmente.', 'warning');
          }
        });
      }
      const btnCancelarGo = document.getElementById('btnCancelarPainelGoTef37');
      if (btnCancelarGo) {
        btnCancelarGo.addEventListener('click', () => {
          painelGo.classList.add('d-none');
          const chk = document.getElementById('chkConfirmarGoTef37');
          if (chk) chk.checked = false;
          const txt = document.getElementById('txtFraseGoTef37');
          if (txt) txt.value = '';
        });
      }
      const btnConfirmarGo = document.getElementById('btnConfirmarEmissaoGoTef37');
      if (btnConfirmarGo) {
        btnConfirmarGo.addEventListener('click', async () => {
          const chk = document.getElementById('chkConfirmarGoTef37')?.checked === true;
          const frase = String(document.getElementById('txtFraseGoTef37')?.value || '').trim();
          const tefResumo = status.tef_resumo || {};
          const slotGo = status?.tef28_menu?.slotId || alvoCorrente.slotId || ALVO_GO_TEF37.slotId;
          const vendaGo = Number(vendaId) || alvoCorrente.vendaId || ALVO_GO_TEF37.vendaId;
          const tefGo = tefId != null ? Number(tefId) : (alvoCorrente.tefTransacaoId || ALVO_GO_TEF37.tefTransacaoId);
          const fraseEsperada = goInfo?.fraseEsperada
            || fraseGoEstParaAlvo(vendaGo, tefGo, slotGo);
          if (!chk) {
            notify('Marque a confirmação explícita antes de emitir o GO TEF-37.', 'warning');
            return;
          }
          if (frase !== fraseEsperada) {
            const msgErro = 'A frase não corresponde à oficial. Use Copiar frase e cole novamente sem alterar letras ou espaços.';
            if (msgGo) {
              msgGo.innerHTML = `<span class="text-danger">${escapeHtml(msgErro)}</span>`;
            }
            notify(msgErro, 'warning');
            const blocoFrase = document.getElementById('blocoFraseOficialGoTef37');
            if (blocoFrase) blocoFrase.classList.remove('d-none');
            return;
          }

          if (btnConfirmarGo.dataset.emAndamento === '1') return;
          btnConfirmarGo.dataset.emAndamento = '1';
          btnConfirmarGo.disabled = true;
          btnGo.disabled = true;
          try {
            const valorGo = tefResumo.valor != null
              ? Math.round(Number(tefResumo.valor) * 100)
              : (alvoCorrente.valorCentavos || ALVO_GO_TEF37.valorCentavos);
            const payload = {
              slot_id: slotGo,
              venda_id: vendaGo,
              tef_transacao_id: tefGo,
              nsu: String(tefResumo.nsu || alvoCorrente.nsu || ''),
              autorizacao: String(tefResumo.autorizacao || alvoCorrente.autorizacao || ''),
              valor_centavos: valorGo,
              confirmacao_manual_operador: true,
              confirmacao_go: frase
              // Sem permitirExecucaoEstReal / driver / modo — GO só via frase + rota oficial.
            };
            const { response, data } = await fetchJson('/tef/homologacao-tef28/go-est-real', {
              method: 'POST',
              body: JSON.stringify(payload)
            });

            // TEF37_GO_JA_ISSUED também é estado real ISSUED (não sobrescrever para AUSENTE).
            const estadoLedger = extrairEstadoGo({
              ...data,
              estado: data?.estado || data?.go?.status
                || (data?.codigo === 'TEF37_GO_JA_ISSUED' ? 'ISSUED' : null)
                || ((data?.ok || data?.sucesso) ? 'ISSUED' : null)
            });
            if (lblGoEstado) lblGoEstado.textContent = estadoLedger;
            const lblExec = document.getElementById('lblGoExecucaoFinanceira');
            if (lblExec) {
              lblExec.textContent = estadoLedger === 'ISSUED' ? 'sim (ISSUED)' : 'não';
            }
            const lblGoId = document.getElementById('lblGoEstId');
            if (lblGoId && (data?.goId || data?.go?.goId)) {
              lblGoId.textContent = String(data.goId || data.go.goId);
              lblGoId.classList.remove('d-none');
            }

            if (response.ok && (data?.ok === true || data?.sucesso === true) && estadoLedger === 'ISSUED') {
              if (msgGo) {
                msgGo.innerHTML = `<span class="text-success">GO emitido (<code>ISSUED</code>). EST <strong>não</strong> foi iniciado automaticamente.</span>`;
              }
              notify('GO TEF-37 emitido (ISSUED). Use Iniciar EST com confirmação manual separada.', 'success');
              painelGo.classList.add('d-none');
            } else {
              if (msgGo) {
                msgGo.innerHTML = `<span class="text-danger">${escapeHtml(data?.mensagem || data?.codigo || `Falha HTTP ${response.status}`)}</span>`;
              }
              notify(data?.mensagem || 'Emissão do GO TEF-37 recusada.', 'warning');
            }
          } catch (err) {
            if (msgGo) {
              msgGo.innerHTML = `<span class="text-danger">${escapeHtml(err && err.message ? err.message : err)}</span>`;
            }
            notify(`Falha ao emitir GO TEF-37: ${err && err.message ? err.message : err}`, 'danger');
          }
          btnConfirmarGo.dataset.emAndamento = '0';
          const estadoApos = normalizarEstadoGo(lblGoEstado?.textContent);
          const podeReemitir = estadoApos === 'AUSENTE' || estadoApos === 'BLOQUEADO';
          btnConfirmarGo.disabled = !podeReemitir;
          btnGo.disabled = !podeReemitir;
          if (!podeReemitir) {
            btnGo.title = `GO já ${estadoApos} — não reemitir`;
            painelGo.classList.add('d-none');
          }
        });
      }
    }

    const btnIniciar = document.getElementById('btnIniciarEstPdv');
    if (alvoAutorizado && btnIniciar) {
      btnIniciar.addEventListener('click', async () => {
        const confirmado = document.getElementById('chkConfirmarOperadorEst')?.checked;
        if (!confirmado) {
          notify('Marque a confirmação explícita do operador antes de continuar.', 'warning');
          return;
        }
        if (btnIniciar.dataset.emAndamento === '1' || btnIniciar.disabled) return;

        btnIniciar.dataset.emAndamento = '1';
        btnIniciar.disabled = true;
        const path = alvoOperacional
          ? '/tef/estorno/iniciar'
          : (alvoPixAutorizado
            ? '/tef/homologacao-tef28/pix/devolucao'
            : '/tef/homologacao-tef28/estorno/iniciar');
        const payload = alvoOperacional
          ? {
            venda_id: Number(vendaId) || null,
            tef_transacao_id: tefId,
            confirmar_operador: true
          }
          : {
            slot_id: alvoPixAutorizado
              ? 'TEF27-PIX'
              : (status?.tef28_menu?.slotId || 'TEF27-DEBITO'),
            venda_id: Number(vendaId) || null,
            tef_transacao_id: tefId,
            confirmacao_manual_operador: true
          };

        try {
          const enviarEstorno = async (senhaAdmin) => {
            const body = senhaAdmin
              ? { ...payload, senha_admin: senhaAdmin }
              : payload;
            return fetchJson(path, {
              method: 'POST',
              body: JSON.stringify(body)
            });
          };

          // Operador comum (sem cancelar_tef): backend responde 403 + requer_senha_admin.
          let { response, data } = await enviarEstorno(null);
          if (response.status === 403 && data && data.requer_senha_admin === true) {
            if (typeof window.solicitarSenhaAdministrador !== 'function') {
              notify('Autorização administrativa indisponível nesta tela.', 'danger');
              btnIniciar.disabled = false;
              btnIniciar.dataset.emAndamento = '0';
              return;
            }
            let senhaAdmin;
            try {
              senhaAdmin = await window.solicitarSenhaAdministrador({
                titulo: 'Autorização para estorno TEF',
                mensagem: 'Operador sem permissão de estorno. Informe a senha de um administrador para continuar.'
              });
            } catch (authErr) {
              notify(
                authErr && authErr.message === 'Operação cancelada.'
                  ? 'Autorização cancelada. Estorno não iniciado.'
                  : (authErr && authErr.message) || 'Falha na autorização administrativa.',
                'info'
              );
              btnIniciar.disabled = false;
              btnIniciar.dataset.emAndamento = '0';
              return;
            }
            ({ response, data } = await enviarEstorno(senhaAdmin));
            if (response.status === 403 || response.status === 401) {
              notify(
                data.mensagem || data.error || 'Senha administrativa inválida ou sem permissão.',
                'danger'
              );
              btnIniciar.disabled = false;
              btnIniciar.dataset.emAndamento = '0';
              return;
            }
          }

          const box = document.getElementById('estPdvResultado');
          box.classList.remove('d-none');
          const caminhoResp = alvoOperacional
            ? 'operacional'
            : (data?.caminho || data?.modo || 'tef28');
          const goEstadoResp = alvoOperacional
            ? '—'
            : normalizarEstadoGo(
              data?.goEstReal?.go?.status || data?.goEstReal?.estado || lblGoEstado?.textContent
            );
          box.innerHTML = `
            <div class="mb-2"><strong>Estado:</strong> ${escapeHtml(data.estado_rotulo || data.estado || '—')}</div>
            <div class="mb-2"><strong>Código:</strong> <code>${escapeHtml(data.codigo || response.status)}</code></div>
            <div class="mb-2">${escapeHtml(data.mensagem || '')}</div>
            ${alvoOperacional ? '' : `<div class="mb-2 small">GO ledger: <code>${escapeHtml(goEstadoResp)}</code>
              · autorização segurança: <strong>${data.autorizacao_seguranca === true ? 'SIM' : 'NÃO'}</strong>
              · execução financeira: <strong>${data.execucao_financeira === true ? 'SIM' : 'NÃO'}</strong>
            </div>`}
            <div class="mb-2 small">DLL chamada: <strong>${data.dll_chamada === true ? 'SIM' : 'NÃO'}</strong>
              · Venda cancelada: <strong>${data.venda_cancelada === true ? 'SIM' : 'NÃO'}</strong>
              · cancelConfirmed: <strong>${data.cancelConfirmed === true ? 'SIM' : 'NÃO'}</strong>
              · caminho: <strong>${escapeHtml(String(caminhoResp))}</strong>
            </div>
            <div class="mb-1 fw-bold">Mensagens do Client (99 ≠ aprovação)</div>
            ${renderMensagens(data.mensagens_client)}
          `;
          if (lblGoEstado && data?.goEstReal) {
            lblGoEstado.textContent = normalizarEstadoGo(
              data.goEstReal.go?.status || data.goEstReal.estado
            );
          }

          const estConfirmado = data.cancelConfirmed === true
            || data.codigo === 'DESTAXA_EST_CONFIRMADO'
            || String(data.estado_rotulo || data.estado || '').toUpperCase().includes('ESTORNO CONFIRMADO')
            || data.est_executado === true;
          if (estConfirmado) {
            notify(
              alvoOperacional
                ? 'EST operacional confirmado (00 + finaliza). Venda não cancelada automaticamente.'
                : 'EST TEF-28 confirmado (00 + finaliza). Venda não cancelada automaticamente.',
              'success'
            );
            btnIniciar.disabled = true;
            btnIniciar.textContent = alvoPixAutorizado ? 'Devolução concluída' : 'EST concluído';
            btnIniciar.title = alvoPixAutorizado
              ? 'Devolução PIX já concluída'
              : 'EST já confirmado — não iniciar novamente';
            const chk = document.getElementById('chkConfirmarOperadorEst');
            if (chk) chk.disabled = true;
          } else if (data.codigo === 'TEF28_EST_AMBIENTE_SEM_DRIVER'
            || data.codigo === 'DESTAXA_EST_AMBIENTE_SEM_DRIVER') {
            notify('Driver Destaxa indisponível no servidor.', 'warning');
            btnIniciar.disabled = false;
          } else {
            notify(data.mensagem || 'EST não confirmado.', 'warning');
            btnIniciar.disabled = false;
          }
        } catch (err) {
          notify(`Falha ao chamar EST: ${err && err.message ? err.message : err}`, 'danger');
          btnIniciar.disabled = false;
        }
        btnIniciar.dataset.emAndamento = '0';
        atualizarRotulosMenuEstornoHistorico().catch(() => {});
      });
    }

    modalEl.addEventListener('hidden.bs.modal', () => removerModal(), { once: true });
  }

  /**
   * Wrapper seguro do clique do menu — nunca fica silencioso.
   */
  function abrirEstornoTefPdvSeguro(vendaId, opcoes = {}) {
    try {
      const p = abrirEstornoTefPdv(vendaId, opcoes);
      if (p && typeof p.then === 'function') {
        p.catch((err) => {
          console.error('[EST PDV] abrirEstornoTefPdv', err);
          notify(`EST: ${err && err.message ? err.message : err}`, 'danger');
        });
      }
      return p;
    } catch (err) {
      console.error('[EST PDV] abrirEstornoTefPdvSeguro', err);
      notify(`EST: ${err && err.message ? err.message : err}`, 'danger');
      return null;
    }
  }

  async function tentarContornoEstReal(vendaId) {
    const { data } = await fetchJson('/tef/estorno/iniciar', {
      method: 'POST',
      body: JSON.stringify({
        modo: 'real',
        forcar_real: true,
        confirmar_operador: true,
        venda_id: Number(vendaId) || null
      })
    });
    return data;
  }

  const api = Object.freeze({
    abrirEstornoTefPdv,
    abrirEstornoTefPdvSeguro,
    tentarContornoEstReal,
    atualizarRotulosMenuEstornoHistorico,
    normalizarEstadoGo,
    extrairEstadoGo,
    renderConsultaRuntimeReadOnly,
    renderizarResultadoRuntimeReadOnly,
    FRASE_GO_TEF37_PADRAO,
    ALVO_GO_TEF37,
    ESTADOS_ORDEM
  });

  root.PdvTefEstornoUi = api;
  root.abrirEstornoTefPdv = abrirEstornoTefPdv;
  root.abrirEstornoTefPdvSeguro = abrirEstornoTefPdvSeguro;
  root.atualizarRotulosMenuEstornoHistorico = atualizarRotulosMenuEstornoHistorico;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
}(typeof window !== 'undefined' ? window : global));
