'use strict';

/**
 * MRT-22 — UI/contrato de continuidade CRT Destaxa no PDV.
 * DISPLAY → auto-ack (backend). COLETA/OPCAO → modal operador → POST /tef/continuar.
 */
(function (root) {
  const TIPOS = Object.freeze({
    DISPLAY: 'DISPLAY',
    COLETA: 'COLETA',
    OPCAO: 'OPCAO'
  });

  function normalizarAcao(acao) {
    if (!acao || typeof acao !== 'object') {
      return { tipo: null, mensagem: '', opcoes: [], reconhecida: false };
    }
    const tipo = String(acao.tipo || '').toUpperCase() || null;
    const opcoes = Array.isArray(acao.opcoes)
      ? acao.opcoes.map((o) => String(o).trim()).filter(Boolean)
      : [];
    const tipoDado = acao.tipoDado || null;
    let mensagem = String(acao.mensagem || '');
    // DESTAXA-PIX-14 — não usar marcador "QRCODE" isolado; preferir payload já extraído pelo backend.
    if (/^QRCODE$/i.test(mensagem.trim())) {
      mensagem = '';
    }
    const tipoQr = String(tipoDado || '').toUpperCase();
    const tokensTipo = tipoQr.split(/[|;]/).map((t) => t.trim()).filter(Boolean);
    const ehPng = tokensTipo.includes('PNG') || tipoQr === 'PNG';
    const ehTxt = tokensTipo.includes('TXT') || tipoQr === 'TXT';
    const copiaCola = acao.pix_copia_cola
      || (ehTxt && mensagem && !/^QRCODE$/i.test(mensagem) ? mensagem : null)
      || (/^00020\d/.test(mensagem.trim()) ? mensagem : null);
    const pngB64 = acao.pix_qr_png_base64
      || (ehPng && mensagem && !/^QRCODE$/i.test(mensagem) && !/^00020\d/.test(mensagem)
        ? mensagem
        : null);
    const exibirQr = acao.exibir_qr_tela === true
      || Boolean(copiaCola)
      || Boolean(pngB64);
    return {
      tipo,
      mensagem,
      opcoes,
      tipoDado,
      mascara: acao.mascara || null,
      chave: acao.chave || null,
      timeout: acao.timeout || null,
      pix_copia_cola: copiaCola,
      pix_qr_png_base64: pngB64,
      exibir_qr_tela: exibirQr,
      reconhecida: tipo === TIPOS.DISPLAY || tipo === TIPOS.COLETA || tipo === TIPOS.OPCAO
    };
  }

  function ehExibicaoQrPix(acao) {
    const a = normalizarAcao(acao);
    return a.exibir_qr_tela === true;
  }

  function normalizarLocalExibicaoQrPix(valor) {
    const bruto = String(valor == null ? '' : valor).trim().toUpperCase();
    const s = bruto.replace(/\s+/g, '_');
    if (
      s === 'TELA_DO_COMPUTADOR'
      || s === 'TELA_COMPUTADOR'
      || s === 'TELA'
      || s === 'PINPAD_+_COMPUTADOR'
      || s === 'PINPAD_COMPUTADOR'
      || bruto === 'PINPAD + COMPUTADOR'
      || bruto === 'TELA DO COMPUTADOR'
    ) {
      return 'TELA_DO_COMPUTADOR';
    }
    return 'PINPAD';
  }

  async function obterLocalExibicaoQrPix(contexto = {}) {
    if (contexto.pixQrLocalExibicao != null) {
      const local = normalizarLocalExibicaoQrPix(contexto.pixQrLocalExibicao);
      contexto._pixQrLocalExibicaoDiag = {
        ok: true,
        fonte: 'contexto',
        valor: local,
        bruto: contexto.pixQrLocalExibicao
      };
      return local;
    }
    if (contexto._pixQrLocalExibicaoCache) {
      return contexto._pixQrLocalExibicaoCache;
    }
    const apiUrl = contexto.apiUrl;
    const token = contexto.token || '';
    if (!apiUrl) {
      contexto._pixQrLocalExibicaoDiag = {
        ok: false,
        fonte: 'sem_apiUrl',
        fallback: 'PINPAD',
        motivo: 'apiUrl ausente — compatibilidade PINPAD'
      };
      try {
        console.warn('[DESTAXA-PIX-14] preferência QR: apiUrl ausente — fallback PINPAD');
      } catch (_) { /* ignore */ }
      return 'PINPAD';
    }
    try {
      const response = await fetch(`${apiUrl}/tef/configuracao`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` }
      });
      if (!response.ok) {
        contexto._pixQrLocalExibicaoDiag = {
          ok: false,
          fonte: 'GET /tef/configuracao',
          httpStatus: response.status,
          fallback: 'PINPAD',
          motivo: 'HTTP não OK — não confundir com preferência explícita PINPAD'
        };
        try {
          console.warn(
            '[DESTAXA-PIX-14] preferência QR: GET /tef/configuracao HTTP',
            response.status,
            '— fallback PINPAD (compatibilidade)'
          );
        } catch (_) { /* ignore */ }
        return 'PINPAD';
      }
      const data = await response.json().catch(() => null);
      if (!data || typeof data !== 'object') {
        contexto._pixQrLocalExibicaoDiag = {
          ok: false,
          fonte: 'GET /tef/configuracao',
          httpStatus: response.status,
          fallback: 'PINPAD',
          motivo: 'JSON inválido'
        };
        try {
          console.warn('[DESTAXA-PIX-14] preferência QR: JSON inválido — fallback PINPAD');
        } catch (_) { /* ignore */ }
        return 'PINPAD';
      }
      const local = normalizarLocalExibicaoQrPix(data.pixQrLocalExibicao);
      contexto._pixQrLocalExibicaoCache = local;
      contexto._pixQrLocalExibicaoDiag = {
        ok: true,
        fonte: 'GET /tef/configuracao',
        valor: local,
        bruto: data.pixQrLocalExibicao
      };
      return local;
    } catch (err) {
      contexto._pixQrLocalExibicaoDiag = {
        ok: false,
        fonte: 'GET /tef/configuracao',
        fallback: 'PINPAD',
        motivo: 'falha_comunicacao',
        erro: err && err.message ? String(err.message) : 'erro'
      };
      try {
        console.warn(
          '[DESTAXA-PIX-14] preferência QR: falha de comunicação — fallback PINPAD',
          err && err.message
        );
      } catch (_) { /* ignore */ }
      return 'PINPAD';
    }
  }

  function ehContinuidade(resultado) {
    if (!resultado || typeof resultado !== 'object') return false;
    if (resultado.requerContinuacao === true) return true;
    const codigo = String(resultado.codigo || '').toUpperCase();
    return codigo === 'DESTAXA_CICLO_CONTINUIDADE_SEM_RESPOSTA'
      || (codigo === '99' && resultado.sucesso !== true);
  }

  /** COLETA no PinPad (cartão/senha) — ack vazio; não digitar PAN no PDV (51.05 / MRT-50.74). */
  function ehColetaPinPad(acao) {
    const a = normalizarAcao(acao);
    const chave = String(a.chave || '').toLowerCase();
    if (/cartao|senha|pin|track|emv|chip|aproxim|transacao_cartao/.test(chave)) return true;
    const msg = String(a.mensagem || '').toLowerCase();
    return /aproxime|insira|passe o cart|aguarde a senha|digite a senha|pin-pad|pinpad/.test(msg);
  }

  function validarResposta(acao, valor) {
    const a = normalizarAcao(acao);
    if (a.tipo === TIPOS.DISPLAY || !a.tipo) {
      return { ok: true, resposta: { displayAck: true } };
    }
    if (a.tipo === TIPOS.COLETA) {
      if (ehColetaPinPad(a)) {
        const texto = valor == null ? '' : String(valor);
        return { ok: true, resposta: { informacao: texto }, pinpadAck: true };
      }
      if (ehExibicaoQrPix(a)) {
        return { ok: true, resposta: { displayAck: true }, pixQrAck: true };
      }
      const texto = valor == null ? '' : String(valor).trim();
      if (!texto) {
        return { ok: false, codigo: 'DESTAXA_PDV_COLETA_VAZIA', mensagem: 'Informe o valor solicitado.' };
      }
      return { ok: true, resposta: { informacao: texto } };
    }
    if (a.tipo === TIPOS.OPCAO) {
      const escolhida = valor == null ? '' : String(valor).trim();
      if (!escolhida) {
        return { ok: false, codigo: 'DESTAXA_PDV_OPCAO_AUSENTE', mensagem: 'Selecione uma opção.' };
      }
      if (a.opcoes.length && a.opcoes.indexOf(escolhida) < 0) {
        return {
          ok: false,
          codigo: 'DESTAXA_PDV_OPCAO_INVALIDA',
          mensagem: 'Opção inválida para o provedor.'
        };
      }
      return { ok: true, resposta: { informacao: escolhida } };
    }
    return { ok: false, codigo: 'DESTAXA_PDV_ACAO_DESCONHECIDA', mensagem: 'Tipo de continuidade não suportado.' };
  }

  function ambienteSemUi() {
    try {
      return typeof document === 'undefined'
        || typeof $ === 'undefined'
        || typeof $.fn === 'undefined';
    } catch (_) {
      return true;
    }
  }

  function normalizarModalidadeCtx(valor) {
    return String(valor == null ? '' : valor)
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9_]/g, '');
  }

  /**
   * Destaxa/Userede no crédito pede OPCAO "Produto"
   * (Credito-Userede | Private Label-Userede). Operador de caixa não deve ver isso:
   * sempre Userede da modalidade; nunca Private Label.
   */
  function resolverOpcaoProdutoAutomatica(acao, contexto = {}) {
    const a = normalizarAcao(acao);
    if (a.tipo !== TIPOS.OPCAO || !Array.isArray(a.opcoes) || a.opcoes.length === 0) {
      return null;
    }
    const chave = String(a.chave || '').toLowerCase();
    const msg = String(a.mensagem || '').toLowerCase();
    const pareceProduto = chave === 'transacao_produto'
      || msg === 'produto'
      || a.opcoes.some((o) => /^(credito|debito)[-_\s]/i.test(String(o))
        || /userede/i.test(String(o))
        || /private\s*label/i.test(String(o)));
    if (!pareceProduto) return null;

    const lista = a.opcoes.map((o) => String(o).trim()).filter(Boolean);
    const semPrivate = lista.filter((o) => !/private\s*label/i.test(o));
    const escolher = (predicado) => {
      const preferida = semPrivate.find((o) => predicado(o));
      if (preferida) return preferida;
      return lista.find((o) => predicado(o)) || null;
    };

    const mod = normalizarModalidadeCtx(contexto.modalidade || contexto.tipo || contexto.forma);
    if (mod.includes('credito') || mod.includes('credit')) {
      const credito = escolher((o) => /^credito\b/i.test(o));
      if (credito) return credito;
    }
    if (mod.includes('debito') || mod.includes('debit')) {
      const debito = escolher((o) => /^debito\b/i.test(o));
      if (debito) return debito;
    }

    const creditos = semPrivate.filter((o) => /^credito\b/i.test(o));
    const debitos = semPrivate.filter((o) => /^debito\b/i.test(o));
    // Caixa: se só há Credito-* (além de Private Label), fecha sozinho.
    if (creditos.length >= 1 && debitos.length === 0) return creditos[0];
    if (debitos.length >= 1 && creditos.length === 0) return debitos[0];
    if (semPrivate.length === 1) return semPrivate[0];
    // Empate crédito+débito sem modalidade: preferir Credito-Userede (homolog/rede).
    if (creditos.length >= 1) return creditos[0];
    return semPrivate[0] || lista[0] || null;
  }

  function solicitarRespostaOperador(acao, contexto = {}) {
    const a = normalizarAcao(acao);

    // Produto Userede: nunca abre tela para o caixa.
    if (a.tipo === TIPOS.OPCAO) {
      const autoProduto = resolverOpcaoProdutoAutomatica(a, contexto);
      if (autoProduto) {
        const validado = validarResposta(a, autoProduto);
        if (validado.ok) {
          try {
            if (typeof console !== 'undefined' && console.info) {
              console.info('[TEF-CONTINUIDADE] OPCAO produto automática (sem modal)', {
                chave: a.chave,
                mensagem: a.mensagem,
                escolhida: autoProduto
              });
            }
          } catch (_) { /* ignore */ }
          return Promise.resolve({
            ok: true,
            resposta: validado.resposta,
            cancelado: false,
            automatico: true,
            opcaoAutomatica: autoProduto
          });
        }
      }
    }

    // MRT-38 — sem TTY/UI: falha explícita (não descartar coleta em silêncio)
    if (ambienteSemUi()) {
      return Promise.resolve({
        ok: false,
        cancelado: false,
        codigo: 'DESTAXA_PDV_SEM_TTY',
        mensagem: 'PDV sem UI/TTY — OPCAO/COLETA exige operador; continuidade não pode seguir oculta',
        retryAllowed: false
      });
    }
    return new Promise((resolve) => {
      const id = `tef-cont-${Date.now()}`;
      let submetido = false;
      const $overlay = $(`
        <div id="${id}" class="modal fade" tabindex="-1" data-backdrop="static" data-keyboard="false"
             style="z-index:10650;">
          <div class="modal-dialog modal-dialog-centered">
            <div class="modal-content">
              <div class="modal-header">
                <h5 class="modal-title">TEF — Continuação</h5>
              </div>
              <div class="modal-body">
                <p class="tef-cont-msg mb-3"></p>
                <div class="tef-cont-corpo"></div>
                <div class="text-danger small tef-cont-erro" style="display:none;"></div>
              </div>
              <div class="modal-footer">
                <button type="button" class="btn btn-primary tef-cont-ok">Confirmar</button>
              </div>
            </div>
          </div>
        </div>
      `);

      $('body').append($overlay);
      // Acima do modal "Processando pagamento TEF" (bootstrap ~1050).
      $overlay.css('z-index', 10650);
      $overlay.on('shown.bs.modal', () => {
        try {
          $('.modal-backdrop').last().css('z-index', 10640);
        } catch (_) { /* ignore */ }
      });
      $overlay.find('.tef-cont-msg').text(a.mensagem || 'Informação solicitada pelo TEF.');

      const $corpo = $overlay.find('.tef-cont-corpo');
      let leitor = () => null;

      if (a.tipo === TIPOS.OPCAO) {
        const $sel = $('<select class="form-control tef-cont-select"></select>');
        $sel.append('<option value="">Selecione...</option>');
        (a.opcoes || []).forEach((op) => {
          $sel.append($('<option></option>').attr('value', op).text(op));
        });
        $corpo.append($sel);
        leitor = () => $sel.val();
      } else {
        const $inp = $('<input type="text" class="form-control tef-cont-input" autocomplete="off" />');
        if (a.mascara) $inp.attr('placeholder', String(a.mascara));
        $corpo.append($inp);
        leitor = () => $inp.val();
        setTimeout(() => $inp.trigger('focus'), 300);
      }

      let resolvido = false;
      const concluir = (resultado) => {
        if (resolvido) return;
        resolvido = true;
        resolve(resultado);
      };
      const fechar = (resultado) => {
        try {
          $overlay.modal('hide');
        } catch (_) { /* ignore */ }
        setTimeout(() => $overlay.remove(), 400);
        concluir(resultado);
      };

      $overlay.find('.tef-cont-ok').on('click', () => {
        if (submetido) return;
        const bruto = leitor();
        const v = validarResposta(a, bruto);
        if (!v.ok) {
          $overlay.find('.tef-cont-erro').text(v.mensagem).show();
          return;
        }
        submetido = true;
        fechar({ ok: true, resposta: v.resposta, cancelado: false });
      });

      // Sem botão cancelar financeiro — operador só confirma (evita EST/cancel comercial)
      $overlay.on('hidden.bs.modal', () => {
        if (!submetido) {
          concluir({
            ok: false,
            cancelado: true,
            codigo: 'DESTAXA_PDV_SEM_OPERADOR',
            mensagem: 'Operador fechou a continuidade sem responder',
            retryAllowed: false
          });
        }
      });

      // Timeout Destaxa se declarado; senão teto PDV 90s (< 120s V$Pague) — 51.05
      const timeoutDeclarado = Number(a.timeout);
      const timeoutSeg = (Number.isFinite(timeoutDeclarado) && timeoutDeclarado > 0)
        ? timeoutDeclarado
        : 90;
      setTimeout(() => {
        if (submetido) return;
        submetido = true;
        fechar({
          ok: false,
          cancelado: false,
          codigo: 'DESTAXA_CONTINUIDADE_TIMEOUT',
          mensagem: `Timeout de coleta (${timeoutSeg}s) no PDV — continuidade interrompida; UNKNOWN; sem retry`,
          retryAllowed: false
        });
      }, timeoutSeg * 1000);

      $overlay.modal('show');
    });
  }

  async function postContinuar(apiUrl, token, pedido) {
    const response = await fetch(`${apiUrl}/tef/continuar`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token || ''}`
      },
      body: JSON.stringify(pedido)
    });
    const data = await response.json().catch(() => ({}));
    return { response, data };
  }

  /**
   * Loop de continuidade até conclusivo/inconclusivo.
   * Preserva transacao_id e idempotency_key; nunca chama /tef/pagar de novo.
   */
  async function conduzirContinuidade(resultadoInicial, contexto = {}) {
    let atual = resultadoInicial;
    const apiUrl = contexto.apiUrl;
    const token = contexto.token || '';
    const idempotencyKey = contexto.idempotencyKey || atual.idempotency_key || null;
    const vendaId = contexto.vendaId != null ? contexto.vendaId : null;
    const maxPassos = contexto.maxPassos || 32;
    let passos = 0;
    // MRT-40 — usa API exportada (permite stub de postContinuar/solicitarRespostaOperador em testes)
    const api = () => root.PdvTefContinuidade || {};
    const postFn = (...args) => (api().postContinuar || postContinuar)(...args);
    const solicitarFn = (...args) => (api().solicitarRespostaOperador || solicitarRespostaOperador)(...args);

    if (ambienteSemUi() && contexto.permitirHeadless !== true) {
      return {
        ...atual,
        sucesso: false,
        status: 'pendente',
        codigo: 'DESTAXA_PDV_SEM_TTY',
        mensagem: 'Continuidade TEF bloqueada: PDV sem UI/TTY — coleta não descartada',
        requerContinuacao: true,
        retryAllowed: false,
        idempotency_key: idempotencyKey
      };
    }

    while (ehContinuidade(atual) && passos < maxPassos) {
      passos += 1;
      const acao = normalizarAcao(atual.acao);
      const ModalTefVoo = root.PdvTefProcessamentoModal;
      if (ModalTefVoo && typeof ModalTefVoo.reexibir === 'function') {
        try { ModalTefVoo.reexibir(); } catch (_) { /* ignore */ }
      }
      if (ModalTefVoo && typeof ModalTefVoo.notificar === 'function') {
        try {
          ModalTefVoo.notificar({
            tipo: 'PROCESSANDO',
            fonte: 'local',
            mensagem: 'Aguardando na maquineta. Não feche esta tela.',
            transacaoId: atual.transacao_id || atual.transacaoId || null
          });
        } catch (_) { /* ignore */ }
      }
      if (acao.tipo === TIPOS.COLETA && ehExibicaoQrPix(acao)) {
        // DESTAXA-PIX-12 — displayAck sempre (PinPad via Client). CDS só decide canvas adicional no PC.
        // PINPAD: sem modal PC. TELA_DO_COMPUTADOR (= PINPAD+COMPUTADOR na UI): exibirQrPix (payload DLL intacto).
        const localQr = await obterLocalExibicaoQrPix(contexto);
        const ModalTef = root.PdvTefProcessamentoModal;
        if (localQr === 'TELA_DO_COMPUTADOR'
          && ModalTef && typeof ModalTef.exibirQrPix === 'function') {
          ModalTef.exibirQrPix({
            pix_copia_cola: acao.pix_copia_cola || atual.pix_copia_cola,
            pix_qr_png_base64: acao.pix_qr_png_base64 || atual.pix_qr_png_base64,
            mensagem: acao.mensagem,
            valor: contexto.valor != null ? contexto.valor : (atual.valor || atual.transacao_valor),
            vendaId,
            vendaCodigo: contexto.vendaCodigo || null
          });
        }
        try {
          const { response, data } = await postFn(apiUrl, token, {
            transacao_id: atual.transacao_id || atual.transacaoId,
            idempotency_key: idempotencyKey,
            venda_id: vendaId,
            resposta_continuidade: { displayAck: true },
            acao,
            solicitadaEm: atual.solicitadaEm || atual.continuidade?.solicitadaEm
          });
          atual = { ...data, httpStatus: response.status, idempotency_key: idempotencyKey };
          continue;
        } catch (err) {
          return {
            ...atual,
            sucesso: false,
            codigo: 'TEF_NETWORK',
            mensagem: err.message || 'Falha de rede na continuidade PIX QR',
            requerContinuacao: true,
            retryAllowed: false,
            idempotency_key: idempotencyKey
          };
        }
      }
      if (acao.tipo === TIPOS.DISPLAY || (acao.tipo === TIPOS.COLETA && ehColetaPinPad(acao))) {
        // DISPLAY ou COLETA PinPad: ack imediato (informacao vazia no PinPad) — 51.05
        const respostaContinuidade = acao.tipo === TIPOS.DISPLAY
          ? { displayAck: true }
          : { informacao: '' };
        try {
          const { response, data } = await postFn(apiUrl, token, {
            transacao_id: atual.transacao_id || atual.transacaoId,
            idempotency_key: idempotencyKey,
            venda_id: vendaId,
            resposta_continuidade: respostaContinuidade,
            acao,
            solicitadaEm: atual.solicitadaEm || atual.continuidade?.solicitadaEm
          });
          const payload = data && typeof data === 'object' ? data : {};
          payload.idempotency_key = payload.idempotency_key || idempotencyKey;
          atual = { ...payload, httpStatus: response?.status };
        } catch (err) {
          return {
            ...atual,
            sucesso: false,
            status: 'pendente',
            codigo: 'DESTAXA_PDV_FALHA_COMUNICACAO',
            mensagem: err?.message || 'Falha de comunicação no ack de continuidade',
            requerContinuacao: true,
            inconclusivo: true,
            retryAllowed: false,
            idempotency_key: idempotencyKey
          };
        }
        continue;
      }

      // Crédito Destaxa: OPCAO de produto alinhada à modalidade — sem esperar modal.
      if (acao.tipo === TIPOS.OPCAO) {
        const autoProduto = resolverOpcaoProdutoAutomatica(acao, contexto);
        if (autoProduto) {
          const validado = validarResposta(acao, autoProduto);
          if (validado.ok) {
            try {
              if (typeof console !== 'undefined' && console.info) {
                console.info('[TEF-CONTINUIDADE] OPCAO produto auto', {
                  chave: acao.chave,
                  escolhida: autoProduto,
                  modalidade: contexto.modalidade || contexto.tipo || null
                });
              }
              const ModalTefAuto = root.PdvTefProcessamentoModal;
              if (ModalTefAuto && typeof ModalTefAuto.notificar === 'function') {
                ModalTefAuto.notificar({
                  tipo: 'PROCESSANDO',
                  fonte: 'local',
                  mensagem: `Produto TEF: ${autoProduto}`,
                  transacaoId: atual.transacao_id || atual.transacaoId || null
                });
              }
              const { response, data } = await postFn(apiUrl, token, {
                transacao_id: atual.transacao_id || atual.transacaoId,
                idempotency_key: idempotencyKey,
                venda_id: vendaId,
                resposta_continuidade: validado.resposta,
                acao,
                solicitadaEm: atual.solicitadaEm || atual.continuidade?.solicitadaEm
              });
              const payload = data && typeof data === 'object' ? data : {};
              payload.idempotency_key = payload.idempotency_key || idempotencyKey;
              atual = { ...payload, httpStatus: response?.status };
              continue;
            } catch (err) {
              return {
                ...atual,
                sucesso: false,
                status: 'pendente',
                codigo: 'DESTAXA_PDV_FALHA_COMUNICACAO',
                mensagem: err?.message || 'Falha de comunicação ao continuar TEF — sem nova cobrança',
                requerContinuacao: true,
                inconclusivo: true,
                retryAllowed: false,
                reconciliacaoObrigatoria: true,
                idempotency_key: idempotencyKey
              };
            }
          }
        }
        const ModalTefOp = root.PdvTefProcessamentoModal;
        if (ModalTefOp && typeof ModalTefOp.notificar === 'function') {
          ModalTefOp.notificar({
            tipo: 'PROCESSANDO',
            fonte: 'local',
            mensagem: acao.mensagem || 'Selecione a opção solicitada pelo TEF…',
            transacaoId: atual.transacao_id || atual.transacaoId || null
          });
        }
      }

      const coleta = await solicitarFn(acao, contexto);
      if (!coleta || coleta.ok !== true) {
        return {
          ...atual,
          sucesso: false,
          status: 'pendente',
          // MRT-40 — preservar código específico (timeout / SEM_TTY / sem operador)
          codigo: coleta?.codigo || 'DESTAXA_PDV_SEM_RESPOSTA',
          mensagem: coleta?.mensagem || 'Operador não respondeu à continuidade TEF',
          requerContinuacao: true,
          inconclusivo: coleta?.codigo === 'DESTAXA_CONTINUIDADE_TIMEOUT',
          retryAllowed: false,
          idempotency_key: idempotencyKey
        };
      }

      let response;
      let data;
      try {
        ({ response, data } = await postFn(apiUrl, token, {
          transacao_id: atual.transacao_id || atual.transacaoId,
          idempotency_key: idempotencyKey,
          venda_id: vendaId,
          resposta_continuidade: coleta.resposta,
          acao,
          solicitadaEm: atual.solicitadaEm || atual.continuidade?.solicitadaEm
        }));
      } catch (err) {
        return {
          ...atual,
          sucesso: false,
          status: 'pendente',
          codigo: 'DESTAXA_PDV_FALHA_COMUNICACAO',
          mensagem: err?.message || 'Falha de comunicação ao continuar TEF — sem nova cobrança',
          requerContinuacao: true,
          inconclusivo: true,
          retryAllowed: false,
          reconciliacaoObrigatoria: true,
          idempotency_key: idempotencyKey
        };
      }
      data = data && typeof data === 'object' ? data : {};
      data.idempotency_key = data.idempotency_key || idempotencyKey;
      atual = { ...data, httpStatus: response?.status };
    }

    return atual;
  }

  /**
   * MRT-40 — Reabertura do PDV: remonta resultado 99/OPCAO a partir da
   * continuidade persistida (SQLite), sem novo /tef/pagar nem TX_START.
   */
  function montarResultadoContinuidadePendente({
    transacao_id,
    transacaoId,
    idempotency_key,
    continuidade
  } = {}) {
    const id = transacao_id != null ? transacao_id : transacaoId;
    const cont = continuidade && typeof continuidade === 'object' ? continuidade : null;
    const sol = cont?.solicitacao99;
    if (id == null || String(id).trim() === '') {
      return {
        ok: false,
        codigo: 'TEF_CONTINUIDADE_SEM_TRANSACAO',
        mensagem: 'transacao_id obrigatório para reabrir continuidade'
      };
    }
    if (!sol || !sol.acao) {
      return {
        ok: false,
        codigo: 'DESTAXA_CONTINUIDADE_SEM_SOLICITACAO',
        mensagem: 'Nenhuma solicitação 99/OPCAO persistida para reabrir'
      };
    }
    if (cont.estado === 'TIMEOUT' || cont.estado === 'PERDA_COMUNICACAO') {
      return {
        ok: false,
        codigo: cont.estado === 'TIMEOUT'
          ? 'DESTAXA_CONTINUIDADE_TIMEOUT'
          : 'DESTAXA_CONTINUIDADE_PERDA_COMUNICACAO',
        mensagem: `Continuidade em estado ${cont.estado} — reabertura bloqueada`,
        retryAllowed: false
      };
    }
    const acao = normalizarAcao(sol.acao);
    return {
      ok: true,
      resultado: {
        sucesso: false,
        status: 'pendente',
        requerContinuacao: true,
        codigo: '99',
        acao,
        solicitadaEm: sol.solicitadaEm,
        mensagem: acao.mensagem || sol.mensagem || 'Continuidade TEF pendente — responda as opções',
        transacao_id: Number(id) || id,
        transacaoId: String(id),
        idempotency_key: idempotency_key || cont.identidade?.idempotency_key || null,
        continuidadeRecuperada: true
      }
    };
  }

  root.PdvTefContinuidade = {
    TIPOS,
    normalizarAcao,
    ehContinuidade,
    ehExibicaoQrPix,
    normalizarLocalExibicaoQrPix,
    obterLocalExibicaoQrPix,
    validarResposta,
    ehColetaPinPad,
    resolverOpcaoProdutoAutomatica,
    solicitarRespostaOperador,
    conduzirContinuidade,
    postContinuar,
    montarResultadoContinuidadePendente,
    ambienteSemUi
  };
})(typeof window !== 'undefined' ? window : globalThis);
