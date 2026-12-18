'use strict';

/**
 * Modal de processamento TEF alimentado por eventos reais (SSE + fluxo PDV).
 * Não avança etapas por timer e não inventa porcentagem.
 */
(function (root) {
  const Visual = root.PdvTefProgressoVisual;
  if (!Visual) {
    console.error('PdvTefProgressoVisual ausente');
    return;
  }

  let sessao = null;
  let eventSource = null;
  let modalId = 'pdv-tef-processamento-modal';
  let fechamentoPermitido = false;
  let streamGeracao = 0;
  let streamListeners = null;
  let autoFecharTimer = null;
  let stallWatchdogTimer = null;
  let stallIniciadoEm = 0;
  let cancelamentoEmAndamento = false;
  /** Cartão: se ficar só em "Aguardando comunicação" sem desfecho, encerra (evita PDV morto). */
  const STALL_COMUNICACAO_MS = 95000;
  /**
   * PIX: Destaxa mantém o QR na pinpad ~196s; backend espera 270s.
   * 95s fechava o modal com QR ainda ativo.
   */
  const STALL_COMUNICACAO_PIX_MS = 300000;
  /** Teto absoluto do progresso PIX (backend 270s + margem). */
  const STALL_PIX_TETO_MS = 360000;

  function modalidadeEhPix() {
    const mod = String(
      (sessao && (sessao.modalidade || sessao.tipo))
      || (root.__pdvTefModalidadePix === true ? 'pix' : '')
      || ''
    ).toLowerCase();
    return mod.includes('pix') || root.__pdvTefModalidadePix === true;
  }

  function resolverStallComunicacaoMs() {
    return modalidadeEhPix() ? STALL_COMUNICACAO_PIX_MS : STALL_COMUNICACAO_MS;
  }

  function aguardandoMaquinetaOuQr(snap) {
    if (!snap) return false;
    if (snap.etapa === 'PROCESSANDO' || snap.etapaAtual === 'PROCESSANDO') return true;
    const msg = String(snap.mensagem || '');
    return /maquineta|QR PIX|pagamento PIX|leitura do QR/i.test(msg);
  }

  function cancelarAutoFechar() {
    if (autoFecharTimer) {
      clearTimeout(autoFecharTimer);
      autoFecharTimer = null;
    }
  }

  function cancelarStallWatchdog() {
    if (stallWatchdogTimer) {
      clearTimeout(stallWatchdogTimer);
      stallWatchdogTimer = null;
    }
  }

  function agendarStallWatchdogComunicacao() {
    cancelarStallWatchdog();
    if (!stallIniciadoEm) stallIniciadoEm = Date.now();
    const limiteMs = resolverStallComunicacaoMs();
    stallWatchdogTimer = setTimeout(() => {
      stallWatchdogTimer = null;
      if (!sessao) return;
      const snap = Visual.snapshot(sessao);
      if (!snap || snap.encerrarStream || snap.concluido || snap.permitirNovaTentativa) return;
      const decorrido = Date.now() - (stallIniciadoEm || Date.now());
      // PIX ainda no HTTP/pinpad: não fechar antes do teto Destaxa.
      if (modalidadeEhPix()
        && decorrido < STALL_PIX_TETO_MS
        && (root.__tefPagamentoEmAndamento === true || aguardandoMaquinetaOuQr(snap))) {
        agendarStallWatchdogComunicacao();
        return;
      }
      const msg = String(snap.mensagem || '');
      const aindaComunicacao = msg.indexOf('Aguardando comunicação') >= 0
        || snap.etapaAtual === 'AGUARDANDO_COMUNICACAO'
        || snap.etapa === 'AGUARDANDO_COMUNICACAO'
        || (modalidadeEhPix() && aguardandoMaquinetaOuQr(snap));
      if (!aindaComunicacao) return;
      try {
        notificar({
          tipo: 'TIMEOUT',
          codigo: 'TIMEOUT_COMUNICACAO_STALL',
          financialState: 'UNKNOWN',
          fonte: 'local',
          mensagem: modalidadeEhPix()
            ? 'Tempo esgotado aguardando o PIX na maquineta. Se o QR ainda estiver na pinpad, aguarde o fim no aparelho e não cobre de novo.'
            : 'Comunicação TEF sem resposta — tente novamente. Se o pinpad aprovou, reconcilie o NSU.'
        });
      } catch (_) { /* ignore */ }
      fechamentoPermitido = true;
      agendarAutoEncerrarDesfecho();
    }, limiteMs);
  }

  /** Sucesso comercial: fecha sozinho — operador não precisa clicar em Fechar. */
  function agendarAutoFecharConcluido() {
    cancelarAutoFechar();
    cancelarStallWatchdog();
    autoFecharTimer = setTimeout(() => {
      autoFecharTimer = null;
      try {
        encerrar();
      } catch (_) { /* ignore */ }
    }, 700);
  }

  /**
   * Recusa/cancelamento (PIX 09, cartão negado): encerra de verdade (backdrop+body).
   * Só `hide` deixava overlay invisível engolindo clique no PDV.
   */
  function agendarAutoEncerrarDesfecho() {
    cancelarAutoFechar();
    cancelarStallWatchdog();
    autoFecharTimer = setTimeout(() => {
      autoFecharTimer = null;
      try {
        encerrar();
      } catch (_) { /* ignore */ }
    }, 700);
  }

  function formatarValor(valor) {
    return Number(valor || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
  }

  function rotuloModalidade(tipo) {
    const t = String(tipo || '').toLowerCase();
    if (t.includes('credito')) return 'Cartão de crédito';
    if (t.includes('debito') || t.includes('débito')) return 'Cartão de débito';
    if (t.includes('pix')) return 'PIX TEF';
    return tipo || 'TEF';
  }

  function garantirModal() {
    let el = document.getElementById(modalId);
    if (el) return el;
    el = document.createElement('div');
    el.id = modalId;
    el.className = 'modal fade';
    el.tabIndex = -1;
    el.setAttribute('data-bs-backdrop', 'static');
    el.setAttribute('data-bs-keyboard', 'false');
    el.innerHTML = `
      <div class="modal-dialog modal-dialog-centered">
        <div class="modal-content border-0 shadow">
          <div class="modal-header bg-dark text-white">
            <h5 class="modal-title mb-0">Processando pagamento TEF</h5>
          </div>
          <div class="modal-body">
            <div class="d-flex justify-content-between mb-2">
              <div><strong>Valor</strong><div class="tef-proc-valor"></div></div>
              <div class="text-end"><strong>Modalidade</strong><div class="tef-proc-modalidade"></div></div>
            </div>
            <div class="mb-3"><strong>Terminal</strong><div class="tef-proc-terminal text-muted"></div></div>
            <div class="tef-proc-mensagem fw-semibold mb-3" role="status" aria-live="polite"></div>
            <div class="tef-proc-qr d-none mb-3 text-center">
              <div class="tef-proc-qr-meta small text-muted mb-2"></div>
              <div class="tef-proc-qr-canvas border rounded p-2 d-inline-flex align-items-center justify-content-center bg-light" style="min-width:200px;min-height:200px;"></div>
              <div class="small text-muted mt-2">Escaneie o QR PIX no aplicativo do banco</div>
              <textarea class="form-control form-control-sm mt-2 tef-proc-qr-copia" rows="2" readonly style="font-size:0.65rem;"></textarea>
            </div>
            <div class="progress mb-3 tef-proc-barra" style="height: 8px;">
              <div class="progress-bar progress-bar-striped progress-bar-animated w-100" role="progressbar"></div>
            </div>
            <ol class="tef-proc-etapas list-unstyled mb-0"></ol>
          </div>
          <div class="modal-footer tef-proc-footer">
            <button type="button" class="btn btn-outline-danger tef-proc-cancelar-tentativa">Cancelar tentativa</button>
            <button type="button" class="btn btn-secondary tef-proc-fechar">Fechar</button>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(el);
    el.querySelector('.tef-proc-fechar').addEventListener('click', () => fechar(true));
    el.querySelector('.tef-proc-cancelar-tentativa').addEventListener('click', () => {
      if (typeof root.__pdvCancelarTentativaTef === 'function') {
        root.__pdvCancelarTentativaTef();
      } else {
        notificar({
          tipo: 'CANCELADO',
          financialState: 'CONFIRMED_CANCELLED',
          fonte: 'local'
        });
        fechar(true);
      }
    });
    return el;
  }

  function tituloModal(snap) {
    if (snap.autorizacaoNaoIniciada) return 'Pagamento TEF não iniciado';
    if (snap.bloqueioRecuperacao || snap.verificando) return 'Resultado TEF inconclusivo';
    if (snap.resultadoFinanceiro === 'CONFIRMED_DENIED') return 'Pagamento TEF recusado';
    if (snap.resultadoFinanceiro === 'CONFIRMED_CANCELLED') return 'Pagamento TEF cancelado';
    if (snap.concluido) return 'Pagamento TEF concluído';
    if (snap.resultadoFinanceiro === 'CONFIRMED_SUCCESS') return 'Pagamento TEF aprovado';
    return 'Processando pagamento TEF';
  }

  function deveOcultarBarraProcessamento(snap) {
    // Pré-CRT e desfechos confirmados: sem barra animada.
    // UNKNOWN intermediário (verificando sem bloqueioRecuperacao) mantém animação.
    if (snap.autorizacaoNaoIniciada === true) return true;
    if (snap.concluido === true) return true;
    if (snap.bloqueioRecuperacao === true) return true;
    if (snap.resultadoFinanceiro === 'CONFIRMED_DENIED') return true;
    if (snap.resultadoFinanceiro === 'CONFIRMED_CANCELLED') return true;
    if (snap.permitirNovaTentativa === true && !snap.verificando && !snap.indeterminado) return true;
    if (!snap.indeterminado && !snap.verificando) return true;
    return false;
  }

  function pintar(snap) {
    const el = garantirModal();
    const titulo = el.querySelector('.modal-title');
    if (titulo) titulo.textContent = tituloModal(snap);
    el.querySelector('.tef-proc-valor').textContent = formatarValor(snap.valor);
    el.querySelector('.tef-proc-modalidade').textContent = rotuloModalidade(snap.modalidade);
    el.querySelector('.tef-proc-terminal').textContent = snap.terminal || 'Terminal TEF';
    el.querySelector('.tef-proc-mensagem').textContent = snap.mensagem || '';
    const barra = el.querySelector('.tef-proc-barra .progress-bar');
    if (deveOcultarBarraProcessamento(snap)) {
      barra.classList.remove('progress-bar-animated', 'progress-bar-striped');
      el.querySelector('.tef-proc-barra').classList.add('d-none');
    } else {
      barra.classList.add('progress-bar-animated', 'progress-bar-striped');
      barra.style.width = '100%';
      el.querySelector('.tef-proc-barra').classList.remove('d-none');
    }

    const lista = el.querySelector('.tef-proc-etapas');
    lista.innerHTML = (snap.etapas || []).map((etapa) => {
      let marca = '○';
      let classe = 'text-muted';
      if (etapa.concluida) {
        marca = '●';
        classe = 'text-success';
      } else if (etapa.ativa) {
        marca = snap.indeterminado ? '◌' : '●';
        classe = snap.verificando ? 'text-warning' : 'text-primary';
      }
      return `<li class="${classe} small mb-1">${marca} ${rotuloEtapa(etapa.nome)}</li>`;
    }).join('');

    const footer = el.querySelector('.tef-proc-footer');
    const btnCancelar = el.querySelector('.tef-proc-cancelar-tentativa');
    // Sempre visível: “comunicação” sem botão = tela morta / overlay invisível.
    footer.classList.remove('d-none');
    fechamentoPermitido = true;
    if (btnCancelar) {
      btnCancelar.classList.remove('d-none');
      // Durante abort PIX o clique era engolido sem feedback — manter desabilitado.
      btnCancelar.disabled = cancelamentoEmAndamento === true
        || root.__pdvCancelarTentativaTefEmAndamento === true;
      btnCancelar.textContent = btnCancelar.disabled
        ? 'Cancelando...'
        : 'Cancelar tentativa';
    }
    const btnFechar = el.querySelector('.tef-proc-fechar');
    if (btnFechar) btnFechar.disabled = false;

    // Após aprovação/desfecho, QR deixa de ser necessário no mesmo modal.
    if (snap.resultadoFinanceiro === 'CONFIRMED_SUCCESS'
      || snap.resultadoFinanceiro === 'CONFIRMED_DENIED'
      || snap.resultadoFinanceiro === 'CONFIRMED_CANCELLED'
      || snap.concluido === true) {
      const blocoQr = el.querySelector('.tef-proc-qr');
      if (blocoQr) blocoQr.classList.add('d-none');
    }

    if (snap.concluido === true) {
      agendarAutoFecharConcluido();
    } else if (
      snap.resultadoFinanceiro === 'CONFIRMED_DENIED'
      || snap.resultadoFinanceiro === 'CONFIRMED_CANCELLED'
      || snap.autorizacaoNaoIniciada === true
    ) {
      agendarAutoEncerrarDesfecho();
    } else {
      cancelarAutoFechar();
    }
  }

  function rotuloEtapa(nome) {
    const mapa = {
      ENVIANDO: 'Envio ao terminal',
      AGUARDANDO_COMUNICACAO: 'Comunicação',
      AGUARDANDO_CARTAO: 'Cartão / PinPad',
      PROCESSANDO: 'Processamento TEF',
      RESULTADO_RECEBIDO: 'Resultado financeiro',
      PERSISTINDO_VENDA: 'Persistência da venda',
      VINCULADO: 'Vínculo TEF ↔ venda',
      CONCLUIDO: 'Conclusão comercial'
    };
    return mapa[nome] || nome;
  }

  function elevarSobreRecebimento(el) {
    if (!el) return;
    el.style.zIndex = '1080';
    if (el.parentElement) el.parentElement.appendChild(el);
    const backs = document.querySelectorAll('.modal-backdrop');
    const ultimo = backs.length ? backs[backs.length - 1] : null;
    if (ultimo) ultimo.style.zIndex = '1070';
  }

  function mostrarBootstrap(el) {
    if (root.bootstrap && root.bootstrap.Modal) {
      const instancia = root.bootstrap.Modal.getOrCreateInstance(el, {
        backdrop: 'static',
        keyboard: false
      });
      instancia.show();
      elevarSobreRecebimento(el);
      setTimeout(() => elevarSobreRecebimento(el), 0);
      return;
    }
    if (typeof $ !== 'undefined' && $.fn && $.fn.modal) {
      $(el).modal({ backdrop: 'static', keyboard: false, show: true });
      elevarSobreRecebimento(el);
    }
  }

  function esconderBootstrap(el) {
    if (root.bootstrap && root.bootstrap.Modal) {
      const instancia = root.bootstrap.Modal.getInstance(el);
      if (instancia) instancia.hide();
      return;
    }
    if (typeof $ !== 'undefined' && $.fn && $.fn.modal) {
      $(el).modal('hide');
    }
  }

  function abrirStream(apiUrl, token) {
    fecharStream();
    if (typeof EventSource === 'undefined') return null;
    const base = String(apiUrl || '').replace(/\/$/, '');
    const url = `${base}/tef/eventos${token ? `?access_token=${encodeURIComponent(token)}` : ''}`;
    const geracao = ++streamGeracao;
    try {
      eventSource = new EventSource(url);
    } catch (_) {
      eventSource = null;
      return null;
    }
    const encaminhar = (nome, data) => {
      if (geracao !== streamGeracao || !eventSource) return;
      let payload = {};
      try {
        payload = typeof data === 'string' ? JSON.parse(data) : (data || {});
      } catch (_) {
        payload = {};
      }
      // Teste 17 — vínculo antecipado: backend emite tipo=VINCULO_IDENTIDADE no SSE
      // antes do retorno de /tef/pagar para Cancelar tentativa ter transacaoId.
      const tipoSse = payload.tipo === 'VINCULO_IDENTIDADE'
        ? 'VINCULO_IDENTIDADE'
        : (payload.estado || nome);
      const tid = payload.transacaoId != null ? payload.transacaoId : payload.transacao_id;
      if (tipoSse === 'VINCULO_IDENTIDADE' && tid != null) {
        root.__pdvTefTransacaoIdAtual = tid;
      }
      notificar({
        tipo: tipoSse,
        codigo: payload.codigo,
        financialState: payload.financialState,
        transacaoId: tid,
        timestamp: payload.timestamp,
        fonte: 'sse'
      });
    };
    const onConectado = (ev) => encaminhar('CONECTADO', ev.data);
    const onEstado = (ev) => encaminhar('estado', ev.data);
    const onPinpad = (ev) => encaminhar('pinpad', ev.data);
    const onErro = (ev) => {
      if (geracao !== streamGeracao || !eventSource) return;
      let payload = {};
      try { payload = JSON.parse(ev.data || '{}'); } catch (_) {}
      notificar({
        tipo: 'ERRO_COMUNICACAO',
        codigo: payload.codigo || 'ERRO_COMUNICACAO',
        financialState: payload.financialState || 'UNKNOWN',
        transacaoId: payload.transacaoId != null ? payload.transacaoId : payload.transacao_id,
        fonte: 'sse'
      });
    };
    const onError = () => {
      // Mantém o modal; não inventa etapa. A espera continua pelo HTTP.
    };
    eventSource.addEventListener('conectado', onConectado);
    eventSource.addEventListener('estado', onEstado);
    eventSource.addEventListener('pinpad', onPinpad);
    eventSource.addEventListener('erro', onErro);
    eventSource.onerror = onError;
    streamListeners = { onConectado, onEstado, onPinpad, onErro, onError, geracao };
    return eventSource;
  }

  function fecharStream() {
    streamGeracao += 1;
    if (eventSource) {
      try {
        if (streamListeners) {
          eventSource.removeEventListener('conectado', streamListeners.onConectado);
          eventSource.removeEventListener('estado', streamListeners.onEstado);
          eventSource.removeEventListener('pinpad', streamListeners.onPinpad);
          eventSource.removeEventListener('erro', streamListeners.onErro);
          eventSource.onerror = null;
        }
        eventSource.close();
      } catch (_) {}
      eventSource = null;
    }
    streamListeners = null;
  }

  function iniciar(contexto = {}) {
    cancelarAutoFechar();
    cancelarStallWatchdog();
    stallIniciadoEm = Date.now();
    fecharStream();
    sessao = Visual.criarSessao({
      valor: contexto.valor,
      modalidade: contexto.modalidade || contexto.tipo,
      terminal: contexto.terminal || contexto.terminalNome || localStorage.getItem('terminalNome') || 'Terminal TEF',
      transacaoId: contexto.transacaoId != null ? contexto.transacaoId : null
    });
    fechamentoPermitido = false;
    const el = garantirModal();
    pintar(Visual.aplicarEvento(sessao, { tipo: 'ENVIANDO', fonte: 'local' }));
    mostrarBootstrap(el);
    abrirStream(contexto.apiUrl || root.API_URL, contexto.token || localStorage.getItem('token') || '');
    agendarStallWatchdogComunicacao();
    return snapshotAtual();
  }

  function notificar(evento) {
    if (!sessao) return null;
    const snap = Visual.aplicarEvento(sessao, evento || {});
    pintar(snap);
    if (snap.encerrarStream) {
      fecharStream();
      fechamentoPermitido = true;
      cancelarStallWatchdog();
    } else if (aguardandoMaquinetaOuQr(snap)) {
      // QR / pinpad ativo: SSE "Aguardando comunicação" não pode rearmar o corte curto.
      cancelarStallWatchdog();
      if (modalidadeEhPix()) agendarStallWatchdogComunicacao();
    } else {
      const msg = String(snap.mensagem || '');
      const aindaComunicacao = msg.indexOf('Aguardando comunicação') >= 0
        || snap.etapaAtual === 'AGUARDANDO_COMUNICACAO'
        || snap.etapa === 'AGUARDANDO_COMUNICACAO';
      if (aindaComunicacao) agendarStallWatchdogComunicacao();
      else cancelarStallWatchdog();
    }
    return snap;
  }

  /**
   * PIX-TEF-01 — QR oficial Destaxa (mensagem/tipo TXT|PNG) no modal enquanto a DLL aguarda.
   * Não chama /pix/* (Mercado Pago/Stone).
   */
  function ocultarQrPix() {
    const el = document.getElementById(modalId);
    if (!el) return;
    const bloco = el.querySelector('.tef-proc-qr');
    if (bloco) bloco.classList.add('d-none');
  }

  async function exibirQrPix(dados = {}) {
    const el = garantirModal();
    const bloco = el.querySelector('.tef-proc-qr');
    const canvas = el.querySelector('.tef-proc-qr-canvas');
    const copia = el.querySelector('.tef-proc-qr-copia');
    const meta = el.querySelector('.tef-proc-qr-meta');
    if (!bloco || !canvas) return;
    bloco.classList.remove('d-none');
    const copiaCola = dados.pix_copia_cola || '';
    const pngBase64 = dados.pix_qr_png_base64 || '';
    if (meta) {
      const partes = [];
      if (dados.valor != null && dados.valor !== '') {
        const n = Number(dados.valor);
        partes.push(`Valor: R$ ${Number.isFinite(n) ? n.toFixed(2) : String(dados.valor)}`);
      }
      if (dados.vendaCodigo) partes.push(`Venda: ${dados.vendaCodigo}`);
      else if (dados.vendaId != null) partes.push(`Venda #${dados.vendaId}`);
      meta.textContent = partes.join(' · ');
      meta.classList.toggle('d-none', partes.length === 0);
    }
    if (copia) copia.value = copiaCola || '';
    if (typeof root.renderizarQrPixTefNoElemento === 'function') {
      await root.renderizarQrPixTefNoElemento(canvas, { copiaCola, pngBase64 });
    } else if (pngBase64) {
      const src = String(pngBase64).startsWith('data:')
        ? pngBase64
        : `data:image/png;base64,${pngBase64}`;
      canvas.innerHTML = `<img src="${src}" alt="QR PIX TEF" style="width:240px;height:240px;">`;
    } else if (copiaCola) {
      try {
        const req = typeof root.require === 'function' ? root.require : null;
        const QRCode = req ? req('qrcode') : null;
        if (QRCode && typeof QRCode.toDataURL === 'function') {
          const url = await QRCode.toDataURL(copiaCola, { width: 240, margin: 1 });
          canvas.innerHTML = `<img src="${url}" alt="QR PIX TEF" style="width:240px;height:240px;">`;
        } else {
          canvas.innerHTML = `<div class="small text-break p-2">${copiaCola}</div>`;
        }
      } catch (_) {
        canvas.innerHTML = `<div class="small text-break p-2">${copiaCola}</div>`;
      }
    }
    if (dados.mensagem) {
      el.querySelector('.tef-proc-mensagem').textContent = 'Aguardando pagamento PIX no aplicativo bancário…';
    }
    notificar({
      tipo: 'PROCESSANDO',
      fonte: 'local',
      mensagem: 'QR PIX TEF exibido — aguardando confirmação Destaxa'
    });
  }

  function snapshotAtual() {
    return sessao ? Visual.snapshot(sessao) : null;
  }

  /**
   * Reabre o progresso se a guarda de overlay o escondeu no meio da cobrança.
   * Não reinicia a sessão e não mexe em desfecho já concluído.
   */
  function reexibir() {
    const snap = snapshotAtual();
    if (!snap) return false;
    if (snap.concluido === true || snap.permitirNovaTentativa === true || snap.autorizacaoNaoIniciada === true) {
      return false;
    }
    const el = garantirModal();
    if (!el.classList.contains('show')) mostrarBootstrap(el);
    else elevarSobreRecebimento(el);
    return true;
  }

  function fechar(forcar) {
    const snap = snapshotAtual();
    // Fechar = apenas visual; não altera estado financeiro.
    if (!forcar && snap && !snap.concluido && !snap.verificando && !snap.permitirNovaTentativa
      && !snap.autorizacaoNaoIniciada
      && !snap.bloqueioRecuperacao
      && !snap.permitirCancelarTentativa
      && snap.mensagem !== Visual.MENSAGENS.FALHA_VENDA
      && snap.mensagem !== Visual.MENSAGENS.AUTORIZACAO_NAO_INICIADA
      && snap.mensagem !== Visual.MENSAGENS.BLOQUEIO_UNKNOWN_FINAL) {
      return false;
    }
    if (!fechamentoPermitido && !forcar) return false;
    // Desfecho terminal / forçar: encerrar limpa backdrop (hide sozinho deixava PDV morto).
    const desfechoTerminal = Boolean(snap && (
      snap.concluido
      || snap.permitirNovaTentativa
      || snap.autorizacaoNaoIniciada
      || snap.bloqueioRecuperacao
      || snap.resultadoFinanceiro === 'CONFIRMED_DENIED'
      || snap.resultadoFinanceiro === 'CONFIRMED_CANCELLED'
    ));
    if (forcar || desfechoTerminal) {
      encerrar();
      return true;
    }
    cancelarAutoFechar();
    fecharStream();
    const el = document.getElementById(modalId);
    if (el) esconderBootstrap(el);
    return true;
  }

  function encerrar() {
    cancelarAutoFechar();
    cancelarStallWatchdog();
    fecharStream();
    fechamentoPermitido = true;
    const el = document.getElementById(modalId);
    if (el) {
      esconderBootstrap(el);
      // Força offline imediato — não depender só da animação Bootstrap.
      // Overlay fantasma pós-venda (crédito/NFC-e) engolia todos os cliques do PDV.
      el.classList.remove('show', 'showing');
      el.style.display = 'none';
      el.setAttribute('aria-hidden', 'true');
      el.removeAttribute('aria-modal');
      try {
        if (root.bootstrap && root.bootstrap.Modal) {
          const inst = root.bootstrap.Modal.getInstance(el);
          if (inst && typeof inst.dispose === 'function') inst.dispose();
        }
      } catch (_) { /* ignore */ }
    }
    sessao = null;
    const limparBackdropSeLivre = () => {
      try {
        const outroModalAberto = document.querySelector('.modal.show');
        const backdrops = Array.from(document.querySelectorAll('.modal-backdrop'));
        if (!outroModalAberto) {
          backdrops.forEach((b) => b.remove());
          document.body.classList.remove('modal-open');
          document.body.style.removeProperty('overflow');
          document.body.style.removeProperty('padding-right');
        } else if (backdrops.length > 1) {
          backdrops.slice(1).forEach((b) => b.remove());
        }
      } catch (_) { /* ignore */ }
    };
    limparBackdropSeLivre();
    setTimeout(limparBackdropSeLivre, 0);
    setTimeout(limparBackdropSeLivre, 100);
  }

  function marcarCancelamentoEmAndamento(ativo) {
    cancelamentoEmAndamento = ativo === true;
    const el = document.getElementById(modalId);
    const btn = el && el.querySelector('.tef-proc-cancelar-tentativa');
    if (btn) {
      btn.disabled = cancelamentoEmAndamento;
      btn.textContent = cancelamentoEmAndamento ? 'Cancelando...' : 'Cancelar tentativa';
    }
  }

  root.PdvTefProcessamentoModal = {
    iniciar,
    notificar,
    exibirQrPix,
    ocultarQrPix,
    snapshot: snapshotAtual,
    reexibir,
    fechar,
    encerrar,
    marcarCancelamentoEmAndamento,
    _fecharStream: fecharStream,
    _streamAtivo: () => Boolean(eventSource),
    _streamGeracao: () => streamGeracao
  };
}(typeof window !== 'undefined' ? window : globalThis));
