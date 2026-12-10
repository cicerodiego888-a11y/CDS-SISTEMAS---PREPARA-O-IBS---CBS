'use strict';

/**
 * TEF-CREDITO-UI-01 — Modal simples de parcelas no crédito (PDV).
 * 1x = à vista; 2–12x = parcelado estabelecimento (sem juros).
 * Não trata parcelado administradora.
 */
(function (root) {
  const PARCELAS_MIN = 1;
  const PARCELAS_MAX = 12;

  function toCentavos(valorReais) {
    const n = Number(valorReais);
    if (!Number.isFinite(n) || n < 0) return 0;
    return Math.round(n * 100);
  }

  function fromCentavos(centavos) {
    return Math.round(Number(centavos) || 0) / 100;
  }

  function formatarBRL(valorReais) {
    const n = Number(valorReais);
    const safe = Number.isFinite(n) ? n : 0;
    return `R$ ${safe.toFixed(2).replace('.', ',')}`;
  }

  /**
   * Distribui o total em N parcelas (centavos) cuja soma = total.
   * Parcelas 1..(N-1) recebem floor; a última absorve o resto.
   */
  function distribuirParcelasCentavos(totalCentavos, quantidade) {
    const total = Math.max(0, Math.trunc(Number(totalCentavos) || 0));
    const n = Math.trunc(Number(quantidade) || 0);
    if (!Number.isInteger(n) || n < PARCELAS_MIN || n > PARCELAS_MAX) {
      return { ok: false, valoresCentavos: [], totalCentavos: total };
    }
    if (n === 1) {
      return { ok: true, valoresCentavos: [total], totalCentavos: total };
    }
    const base = Math.floor(total / n);
    const resto = total - base * n;
    const valores = Array.from({ length: n }, () => base);
    valores[n - 1] = base + resto;
    return { ok: true, valoresCentavos: valores, totalCentavos: total };
  }

  function validarQuantidadeParcelas(quantidade) {
    const n = Math.trunc(Number(quantidade));
    return Number.isInteger(n) && n >= PARCELAS_MIN && n <= PARCELAS_MAX ? n : null;
  }

  function resumoParcelas(valoresCentavos) {
    const valores = Array.isArray(valoresCentavos) ? valoresCentavos : [];
    const n = valores.length;
    if (n < 1) return '';
    const primeiro = valores[0];
    const ultimo = valores[n - 1];
    if (primeiro === ultimo) {
      return `${n}x de ${formatarBRL(fromCentavos(primeiro))}`;
    }
    return `${n}x · ${n - 1}× ${formatarBRL(fromCentavos(primeiro))} + 1× ${formatarBRL(fromCentavos(ultimo))}`;
  }

  function montarEstadoParcelas(totalReais, quantidade) {
    const qtd = validarQuantidadeParcelas(quantidade);
    const totalCentavos = toCentavos(totalReais);
    if (qtd == null) {
      return {
        ok: false,
        quantidade: null,
        totalCentavos,
        totalReais: fromCentavos(totalCentavos),
        valoresCentavos: [],
        resumo: '',
        modalidade: null
      };
    }
    const dist = distribuirParcelasCentavos(totalCentavos, qtd);
    const soma = dist.valoresCentavos.reduce((a, b) => a + b, 0);
    return {
      ok: dist.ok === true && soma === totalCentavos,
      quantidade: qtd,
      totalCentavos,
      totalReais: fromCentavos(totalCentavos),
      valoresCentavos: dist.valoresCentavos,
      resumo: resumoParcelas(dist.valoresCentavos),
      modalidade: qtd === 1 ? 'avista' : 'parcelado_estabelecimento'
    };
  }

  /**
   * Abre modal Bootstrap leve. Depende de jQuery + bootstrap no PDV.
   * @param {{ total: number, padrao?: number, onConfirm: (n:number)=>void, onCancel?: ()=>void }} opts
   */
  function abrirModalParcelasCredito(opts = {}) {
    const total = Number(opts.total);
    const padrao = validarQuantidadeParcelas(opts.padrao != null ? opts.padrao : 1) || 1;
    const onConfirm = typeof opts.onConfirm === 'function' ? opts.onConfirm : null;
    const onCancel = typeof opts.onCancel === 'function' ? opts.onCancel : null;
    const $ = root.jQuery || root.$;

    if (!onConfirm) {
      throw new Error('abrirModalParcelasCredito exige onConfirm');
    }
    if (typeof $ !== 'function') {
      throw new Error('jQuery indisponível para modal de parcelas crédito');
    }

    const opcoes = Array.from({ length: PARCELAS_MAX }, (_, i) => {
      const n = i + 1;
      const selected = n === padrao ? ' selected' : '';
      return `<option value="${n}"${selected}>${n}x</option>`;
    }).join('');

    const estadoInicial = montarEstadoParcelas(total, padrao);

    $('#modalParcelasCreditoPDV').remove();
    $('#modal-container').append(`
      <div class="modal fade" id="modalParcelasCreditoPDV" tabindex="-1" data-bs-backdrop="static">
        <div class="modal-dialog modal-dialog-centered" style="max-width:380px;">
          <div class="modal-content border-0 shadow" style="border-radius:12px;overflow:hidden;">
            <div class="modal-header py-2 px-3 text-white" style="background:#1e3a5f;">
              <h6 class="modal-title mb-0 fw-bold">Crédito — parcelas</h6>
              <button type="button" class="btn-close btn-close-white" data-bs-dismiss="modal" aria-label="Fechar" id="btnFecharParcelasCredito"></button>
            </div>
            <div class="modal-body p-3">
              <div class="d-flex justify-content-between align-items-baseline mb-3">
                <span class="text-muted small">Total</span>
                <strong id="parcelasCreditoTotal" style="font-size:1.25rem;">${formatarBRL(estadoInicial.totalReais)}</strong>
              </div>
              <label class="form-label fw-bold mb-1" for="selectParcelasCreditoPDV">Parcelas</label>
              <select id="selectParcelasCreditoPDV" class="form-select form-select-lg mb-3">
                ${opcoes}
              </select>
              <div class="alert alert-light border mb-0 py-2 text-center">
                <div class="text-muted small mb-1">Valor por parcela</div>
                <div id="parcelasCreditoResumo" class="fw-bold" style="font-size:1.1rem;color:#1e3a5f;">
                  ${estadoInicial.resumo}
                </div>
              </div>
              <p class="text-muted small mt-2 mb-0">
                1x = à vista · 2x a 12x = parcelado estabelecimento (sem juros).
              </p>
            </div>
            <div class="modal-footer py-2 px-3">
              <button type="button" class="btn btn-outline-secondary" id="btnCancelarParcelasCredito">Cancelar</button>
              <button type="button" class="btn btn-primary" id="btnConfirmarParcelasCredito">Confirmar</button>
            </div>
          </div>
        </div>
      </div>
    `);

    const modalEl = document.getElementById('modalParcelasCreditoPDV');
    const ModalCtor = root.bootstrap && root.bootstrap.Modal
      ? root.bootstrap.Modal
      : null;
    if (!ModalCtor || !modalEl) {
      throw new Error('Bootstrap Modal indisponível para parcelas crédito');
    }
    const modal = new ModalCtor(modalEl);

    function atualizarResumo() {
      const qtd = validarQuantidadeParcelas($('#selectParcelasCreditoPDV').val());
      const estado = montarEstadoParcelas(total, qtd);
      $('#parcelasCreditoTotal').text(formatarBRL(estado.totalReais));
      $('#parcelasCreditoResumo').text(estado.ok ? estado.resumo : 'Selecione 1x a 12x');
      $('#btnConfirmarParcelasCredito').prop('disabled', !estado.ok);
      return estado;
    }

    let decidido = false;

    $('#selectParcelasCreditoPDV').on('change.tefCreditoUi', atualizarResumo);

    $('#btnConfirmarParcelasCredito').on('click.tefCreditoUi', () => {
      const estado = atualizarResumo();
      if (!estado.ok || estado.quantidade == null) {
        return;
      }
      decidido = true;
      modal.hide();
      onConfirm(estado.quantidade);
    });

    function cancelar() {
      if (decidido) return;
      decidido = true;
      if (onCancel) onCancel();
    }

    $('#btnCancelarParcelasCredito').on('click.tefCreditoUi', () => {
      modal.hide();
    });
    $('#btnFecharParcelasCredito').on('click.tefCreditoUi', () => {
      /* dismiss já fecha; hidden.bs.modal trata cancel */
    });

    $(modalEl).one('hidden.bs.modal.tefCreditoUi', () => {
      $('#selectParcelasCreditoPDV').off('.tefCreditoUi');
      $('#btnConfirmarParcelasCredito').off('.tefCreditoUi');
      $('#btnCancelarParcelasCredito').off('.tefCreditoUi');
      $('#btnFecharParcelasCredito').off('.tefCreditoUi');
      $(modalEl).remove();
      if (!decidido) cancelar();
    });

    atualizarResumo();
    modal.show();
    return { modal, atualizarResumo };
  }

  const api = {
    PARCELAS_MIN,
    PARCELAS_MAX,
    toCentavos,
    fromCentavos,
    formatarBRL,
    distribuirParcelasCentavos,
    validarQuantidadeParcelas,
    resumoParcelas,
    montarEstadoParcelas,
    abrirModalParcelasCredito
  };

  root.PdvCreditoParcelas = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
}(typeof window !== 'undefined' ? window : globalThis));
