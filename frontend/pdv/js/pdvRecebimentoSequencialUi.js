/**
 * SEQ-02-S1 / COR-01 — UI de recebimento sequencial (Split Tender).
 * Painel esquerdo (resumo) + cartões de forma (direita) + modal de valor.
 * COR-01: PIX identifica provedor (TEF Destaxa vs Mercado Pago bloqueado);
 * botão explícito de recuperação de operação inconclusiva.
 */
(function (root) {
  'use strict';

  function formatarBRL(valor) {
    const n = Number(valor);
    const safe = Number.isFinite(n) ? n : 0;
    return `R$ ${safe.toFixed(2).replace('.', ',')}`;
  }

  function escapeHtml(texto) {
    return String(texto == null ? '' : texto)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function iconeForma(forma) {
    const icones = {
      dinheiro: 'fa-money-bill-wave',
      pix: 'fa-qrcode',
      pix_tef: 'fa-qrcode',
      cartao_debito: 'fa-credit-card',
      cartao_credito: 'fa-credit-card',
      prazo: 'fa-calendar-alt'
    };
    return icones[String(forma || '').toLowerCase()] || 'fa-wallet';
  }

  function montarListaHtml(operacoesConfirmadas) {
    const ops = Array.isArray(operacoesConfirmadas) ? operacoesConfirmadas : [];
    if (!ops.length) {
      return '<div class="pdv-seq-lista-vazia opacity-75">Nenhum pagamento confirmado ainda.</div>';
    }
    return ops.map((op) => {
      const id = op.idLocal ? `<small class="opacity-75 d-block">${escapeHtml(op.idLocal)}</small>` : '';
      return `
        <div class="pdv-seq-item">
          <span class="pdv-seq-item-icone"><i class="fas ${iconeForma(op.forma_pagamento)}" aria-hidden="true"></i></span>
          <div class="pdv-seq-item-descricao">
            <div class="fw-semibold">${escapeHtml(op.rotulo || op.forma_pagamento || '')}</div>
            <small class="pdv-seq-item-status"><span aria-hidden="true"></span>${escapeHtml(op.situacao || 'Confirmado')}</small>
            ${id}
          </div>
          <div class="pdv-seq-item-valor">${formatarBRL(op.valor)}</div>
        </div>`;
    }).join('');
  }

  function montarBotaoPixTef(opcoesPix) {
    const pixTef = (opcoesPix && opcoesPix.pixTef) || {};
    const disponivel = pixTef.disponivel === true;
    const rotulo = escapeHtml(pixTef.rotulo || 'PIX TEF (Destaxa)');
    if (disponivel) {
      return `
        <button type="button" class="pdv-seq-forma-card pdv-seq-forma-pix"
            data-seq-forma="pix_tef" data-seq-provedor="destaxa_tef"
            onclick="PdvRecebimentoSequencialUi.escolherForma('pix_tef')">
            <span class="pdv-seq-forma-icone"><i class="fas fa-qrcode" aria-hidden="true"></i></span>
            <strong>PIX</strong>
            <small class="pdv-seq-forma-detalhe">Provedor: Destaxa TEF</small>
            <span class="pdv-seq-atalho">2</span>
        </button>`;
    }
    return `
      <button type="button" class="pdv-seq-forma-card pdv-seq-forma-pix disabled"
          data-seq-forma="pix_tef" data-seq-provedor="destaxa_tef" data-seq-bloqueado="1"
          disabled aria-disabled="true"
          title="${escapeHtml(pixTef.motivo || 'PIX TEF indisponível')}"
          onclick="PdvRecebimentoSequencialUi.escolherForma('pix_tef')">
        <span class="pdv-seq-forma-icone"><i class="fas fa-qrcode" aria-hidden="true"></i></span>
        <strong>PIX</strong>
        <small class="pdv-seq-forma-detalhe">${escapeHtml(pixTef.motivo || rotulo || 'Indisponível')}</small>
        <span class="pdv-seq-atalho">2</span>
      </button>`;
  }

  function montarBotaoPixMercadoPago(opcoesPix) {
    const mp = (opcoesPix && opcoesPix.mercadoPago) || {};
    const motivo = escapeHtml(mp.motivo
      || 'PIX Mercado Pago não disponível para pagamento parcial.');
    return `
      <button type="button" class="pdv-seq-forma-card pdv-seq-forma-pix pdv-seq-forma-oculta disabled"
          data-seq-forma="pix" data-seq-provedor="mercado_pago" data-seq-bloqueado="1"
          disabled aria-disabled="true"
          title="${motivo}"
          onclick="PdvRecebimentoSequencialUi.escolherForma('pix')">
        <span class="pdv-seq-forma-icone"><i class="fas fa-qrcode" aria-hidden="true"></i></span>
        <strong>PIX Mercado Pago</strong>
        <small class="pdv-seq-forma-detalhe">Parcial indisponível nesta tela</small>
        <span class="pdv-seq-atalho">—</span>
      </button>`;
  }

  function montarIndicadoresHtml(visao) {
    const v = visao || {};
    if (v.exigeRecuperacaoInconclusiva) {
      const chave = v.inconclusivaPendente && v.inconclusivaPendente.idempotency_key
        ? 'Use Recuperar operação (mesma chave).'
        : 'Chave ausente — recuperação obrigatória; não inicie nova cobrança.';
      return `⚠ Operação TEF inconclusiva. ${chave}`;
    }
    if (v.aguardandoConfirmacaoMultiTef) {
      return 'Saldo zerado com eletrônico — confirmação multi-TEF aguarda S3.';
    }
    if (v.podeFinalizar) {
      return '✓ Composição quitada — pronta para finalizar.';
    }
    return 'Confirme cada pagamento para reduzir o saldo.';
  }

  function montarBotaoRecuperacaoHtml(visao) {
    const v = visao || {};
    if (!v.exigeRecuperacaoInconclusiva) return '';
    const temChave = !!(v.inconclusivaPendente && v.inconclusivaPendente.idempotency_key);
    if (!temChave) {
      return `
        <div class="col-12">
          <div class="alert alert-warning mb-0 py-2 small">
            Operação inconclusiva sem chave comprovada. Não inicie nova cobrança — solicite recuperação.
          </div>
        </div>`;
    }
    const valor = formatarBRL(v.inconclusivaPendente.valor);
    return `
      <div class="col-12">
        <button type="button" class="btn btn-warning w-100"
          data-seq-acao="recuperar-inconclusivo"
          onclick="PdvRecebimentoSequencialUi.recuperarInconclusivo()">
          Recuperar operação inconclusiva (${valor}) — mesma chave
        </button>
        <small class="text-muted d-block mt-1">Não gera nova cobrança automática. Reutiliza a idempotency_key registrada.</small>
      </div>`;
  }

  function montarHtmlModalRecebimento(visao, opcoesUi) {
    const v = visao || {};
    const opts = opcoesUi || {};
    const opcoesPix = opts.pix || opts.disponibilidadePix || {};
    const total = formatarBRL(v.totalVenda);
    const aberto = formatarBRL(v.valorEmAberto);
    const recebido = formatarBRL(v.totalConfirmado);
    const pct = Number(v.percentualRecebido || 0);
    const quantidadePagamentos = Array.isArray(v.operacoesConfirmadas) ? v.operacoesConfirmadas.length : 0;
    const lista = montarListaHtml(v.operacoesConfirmadas);
    const indicadores = montarIndicadoresHtml(v);
    const recuperacao = montarBotaoRecuperacaoHtml(v);

    return `
      <div class="modal" id="modalPagamentoPDV" tabindex="-1"
           data-bs-backdrop="static" data-bs-keyboard="false">
        <div class="modal-dialog modal-dialog-centered modal-xl pdv-seq-dialog">
          <div class="modal-content border-0 shadow-lg pdv-seq-modal-content">
            <div class="modal-body p-0 position-relative">
              <div class="pdv-seq-layout">
                <aside class="pdv-seq-painel-esquerdo">
                  <div class="pdv-seq-brand">
                    <span class="pdv-seq-brand-icone"><i class="fas fa-cash-register" aria-hidden="true"></i></span>
                    <div>
                      <div class="pdv-seq-titulo">Recebimento da Venda</div>
                      <div class="pdv-seq-subtitulo">Selecione a forma de pagamento</div>
                    </div>
                  </div>

                  <div class="pdv-seq-metric pdv-seq-metric-total">
                    <small><i class="fas fa-shopping-bag" aria-hidden="true"></i> TOTAL DA VENDA</small>
                    <div class="pdv-seq-metric-valor" id="pdvSeqTotalVenda">${total}</div>
                  </div>

                  <div class="pdv-seq-metric pdv-seq-metric-aberto">
                    <small aria-label="Valor em aberto"><i class="fas fa-coins" aria-hidden="true"></i> VALOR EM ABERTO</small>
                    <div class="pdv-seq-metric-valor pdv-seq-em-aberto" id="pdvSeqEmAberto">${aberto}</div>
                  </div>

                  <section class="pdv-seq-pagamentos">
                    <div class="pdv-seq-lista-titulo" id="pdvSeqPagamentosTitulo">
                      Pagamentos realizados (${quantidadePagamentos})
                    </div>
                    <div class="pdv-seq-lista" id="pdvSeqListaPagamentos">${lista}</div>
                  </section>

                  <div class="pdv-seq-indicadores" id="pdvSeqIndicadores">${escapeHtml(indicadores)}</div>
                  <div id="pdvSeqRecuperacaoHost" class="pdv-seq-recuperacao">${recuperacao}</div>
                  <div class="pdv-seq-progresso">
                    <div class="pdv-seq-progresso-label">
                      <span id="pdvSeqRecebidoLabel">Recebido ${recebido}</span>
                      <strong id="pdvSeqPercentual">${pct.toFixed(0)}%</strong>
                    </div>
                    <div class="progress pdv-seq-progress-bar" role="progressbar"
                      aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100">
                      <div class="progress-bar bg-success" id="pdvSeqProgressFill"
                        style="width:${Math.max(0, Math.min(100, pct))}%"></div>
                    </div>
                  </div>
                </aside>

                <section class="pdv-seq-painel-direito" aria-label="Formas de pagamento">
                  <div class="pdv-seq-formas-grid" id="pdvSeqFormasGrid">
                    <button type="button" class="pdv-seq-forma-card pdv-seq-forma-dinheiro"
                        data-seq-forma="dinheiro" onclick="PdvRecebimentoSequencialUi.escolherForma('dinheiro')">
                      <span class="pdv-seq-forma-icone"><i class="fas fa-money-bill-wave" aria-hidden="true"></i></span>
                      <strong>Dinheiro</strong><span class="pdv-seq-atalho">1</span>
                    </button>
                    ${montarBotaoPixTef(opcoesPix)}
                    ${montarBotaoPixMercadoPago(opcoesPix)}
                    <button type="button" class="pdv-seq-forma-card pdv-seq-forma-debito"
                        data-seq-forma="cartao_debito" onclick="PdvRecebimentoSequencialUi.escolherForma('cartao_debito')">
                      <span class="pdv-seq-forma-icone"><i class="fas fa-credit-card" aria-hidden="true"></i></span>
                      <strong>Débito</strong><span class="pdv-seq-atalho">3</span>
                    </button>
                    <button type="button" class="pdv-seq-forma-card pdv-seq-forma-credito"
                        data-seq-forma="cartao_credito" onclick="PdvRecebimentoSequencialUi.escolherForma('cartao_credito')">
                      <span class="pdv-seq-forma-icone"><i class="fas fa-credit-card" aria-hidden="true"></i></span>
                      <strong>Crédito</strong><span class="pdv-seq-atalho">4</span>
                    </button>
                    <button type="button" class="pdv-seq-forma-card pdv-seq-forma-prazo"
                        data-seq-forma="prazo" onclick="PdvRecebimentoSequencialUi.escolherForma('prazo')">
                      <span class="pdv-seq-forma-icone"><i class="fas fa-calendar-alt" aria-hidden="true"></i></span>
                      <strong>A Prazo</strong><span class="pdv-seq-atalho">5</span>
                    </button>
                  </div>

                  <button type="button" class="pdv-seq-cancelar"
                    onclick="PdvRecebimentoSequencialUi.cancelarTela()">
                    <i class="fas fa-times-circle" aria-hidden="true"></i>
                    <strong>Cancelar</strong>
                    <span class="pdv-seq-atalho">ESC</span>
                  </button>
                </section>
              </div>
            </div>
          </div>
        </div>
      </div>`;
  }

  function montarHtmlModalValor(visao, forma) {
    const aberto = formatarBRL(visao && visao.valorEmAberto);
    const rotulo = (root.PdvPagamentoSequencial && root.PdvPagamentoSequencial.rotuloForma)
      ? root.PdvPagamentoSequencial.rotuloForma(forma)
      : String(forma || '');
    const ehCredito = String(forma) === 'cartao_credito' || String(forma) === 'credito';
    const parcelasHtml = ehCredito
      ? `<div class="mb-3">
           <label class="form-label fw-semibold" for="pdvSeqParcelasCredito">Parcelas (1 a 12)</label>
           <select id="pdvSeqParcelasCredito" class="form-select form-select-lg">
             ${Array.from({ length: 12 }, (_, i) => {
               const n = i + 1;
               const label = n === 1 ? '1x à vista' : `${n}x (estabelecimento)`;
               return `<option value="${n}">${label}</option>`;
             }).join('')}
           </select>
           <div class="border rounded p-2 mt-2 bg-light">
             <small class="text-muted d-block">Valor por parcela</small>
             <div class="fw-bold text-primary" id="pdvSeqParcelasResumo">1x de ${aberto}</div>
           </div>
           <small class="text-muted">1x = à vista · 2x a 12x = parcelado estabelecimento (sem juros).</small>
         </div>`
      : '';
    const avisoPix = String(forma) === 'pix_tef'
      ? `<div class="alert alert-info border mb-3 py-2 small">
           Provedor desta operação: <strong>PIX TEF (Destaxa)</strong> — não é Mercado Pago.
         </div>`
      : '';

    // Painel interno (NÃO é segundo modal Bootstrap — aninhamento fazia o PDV “escapar”).
    return `
      <div id="modalValorSeqPDV" class="pdv-seq-valor-overlay" role="dialog" aria-modal="true"
           aria-label="Valor — ${escapeHtml(rotulo)}">
        <div class="pdv-seq-valor-card">
          <div class="pdv-seq-valor-header">
            <h5 class="mb-0">Valor — ${escapeHtml(rotulo)}</h5>
            <button type="button" class="btn-close" aria-label="Fechar"
              onclick="PdvRecebimentoSequencialUi.cancelarValor()"></button>
          </div>
          <div class="pdv-seq-valor-body">
            <div class="alert alert-light border mb-3">
              Saldo em aberto: <strong id="pdvSeqModalSaldo">${aberto}</strong>
            </div>
            ${avisoPix}
            <div class="mb-3">
              <label class="form-label fw-semibold" for="pdvSeqValorInput">Valor desta operação</label>
              <input type="number" step="0.01" min="0.01" class="form-control form-control-lg"
                id="pdvSeqValorInput" inputmode="decimal" placeholder="0,00">
            </div>
            ${parcelasHtml}
            <div id="pdvSeqValorErro" class="text-danger small d-none"></div>
          </div>
          <div class="pdv-seq-valor-footer">
            <button type="button" class="btn btn-outline-secondary"
              onclick="PdvRecebimentoSequencialUi.cancelarValor()">Cancelar</button>
            <button type="button" class="btn btn-primary" id="pdvSeqBtnConfirmarValor"
              onclick="PdvRecebimentoSequencialUi.confirmarValor()">Confirmar</button>
          </div>
        </div>
      </div>`;
  }

  function atualizarPainel(visao) {
    const v = visao || {};
    const elTotal = document.getElementById('pdvSeqTotalVenda');
    const elAberto = document.getElementById('pdvSeqEmAberto');
    const elLista = document.getElementById('pdvSeqListaPagamentos');
    const elPct = document.getElementById('pdvSeqPercentual');
    const elFill = document.getElementById('pdvSeqProgressFill');
    const elInd = document.getElementById('pdvSeqIndicadores');
    const elRec = document.getElementById('pdvSeqRecuperacaoHost');
    const elCount = document.getElementById('pdvSeqPagamentosTitulo');
    const elReceived = document.getElementById('pdvSeqRecebidoLabel');
    const ops = Array.isArray(v.operacoesConfirmadas) ? v.operacoesConfirmadas : [];
    if (elTotal) elTotal.textContent = formatarBRL(v.totalVenda);
    if (elAberto) elAberto.textContent = formatarBRL(v.valorEmAberto);
    if (elLista) elLista.innerHTML = montarListaHtml(ops);
    if (elPct) elPct.textContent = `${Number(v.percentualRecebido || 0).toFixed(0)}%`;
    if (elCount) elCount.textContent = `Pagamentos realizados (${ops.length})`;
    if (elReceived) elReceived.textContent = `Recebido ${formatarBRL(v.totalConfirmado)}`;
    if (elFill) {
      const pct = Math.max(0, Math.min(100, Number(v.percentualRecebido || 0)));
      elFill.style.width = `${pct}%`;
    }
    if (elInd) elInd.textContent = montarIndicadoresHtml(v);
    if (elRec) elRec.innerHTML = montarBotaoRecuperacaoHtml(v);
  }

  root.PdvRecebimentoSequencialUi = {
    formatarBRL,
    montarHtmlModalRecebimento,
    montarHtmlModalValor,
    atualizarPainel,
    montarListaHtml,
    montarBotaoPixTef,
    montarBotaoPixMercadoPago,
    montarIndicadoresHtml,
    montarBotaoRecuperacaoHtml,
    /** Hooks preenchidos por pdv.js */
    escolherForma() {},
    confirmarValor() {},
    cancelarValor() {},
    cancelarTela() {},
    recuperarInconclusivo() {}
  };
}(typeof window !== 'undefined' ? window : globalThis));
