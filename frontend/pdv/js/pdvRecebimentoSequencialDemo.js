/**
 * VISUAL-01 — visualização demonstrativa do recebimento sequencial.
 * Não persiste venda, não chama TEF e não inicia operação financeira.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.PdvRecebimentoSequencialDemo = api;
}(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  function round2(valor) {
    return Math.round((Number(valor) + Number.EPSILON) * 100) / 100;
  }

  function criarEstado(opcoes) {
    const totalVenda = round2(opcoes && opcoes.totalVenda != null ? opcoes.totalVenda : 150);
    let seq = 0;
    let operacoes = [{
      id: 'demo-inicial-dinheiro',
      forma: 'dinheiro',
      rotulo: 'Dinheiro',
      valor: 50,
      estado: 'confirmado',
      situacao: 'Confirmado'
    }];

    function recebido() {
      return round2(operacoes
        .filter((item) => item.estado === 'confirmado')
        .reduce((soma, item) => soma + Number(item.valor || 0), 0));
    }

    function visao() {
      const totalRecebido = recebido();
      return {
        demonstracao: true,
        totalVenda,
        valorRecebido: totalRecebido,
        valorEmAberto: round2(Math.max(0, totalVenda - totalRecebido)),
        percentualRecebido: totalVenda > 0
          ? Math.min(100, round2((totalRecebido / totalVenda) * 100))
          : 0,
        operacoes: operacoes.map((item) => ({ ...item }))
      };
    }

    function adicionar(forma, valor) {
      const f = String(forma || '').toLowerCase().trim();
      const v = round2(valor);
      if (!(v > 0)) return { ok: false, codigo: 'VALOR_INVALIDO', ...visao() };
      seq += 1;
      const rotulos = {
        dinheiro: 'Dinheiro',
        pix_tef: 'PIX',
        cartao_debito: 'Débito',
        cartao_credito: 'Crédito',
        prazo: 'A Prazo'
      };
      const eletrica = ['pix_tef', 'cartao_debito', 'cartao_credito'].includes(f);
      const confirmado = f === 'dinheiro' || f === 'prazo';
      const abertoAntes = Math.max(0, totalVenda - recebido());
      if (confirmado && v - abertoAntes > 0.009) {
        return { ok: false, codigo: 'VALOR_ACIMA_DO_SALDO', ...visao() };
      }
      const item = {
        id: `demo-${Date.now()}-${seq}`,
        forma: f,
        rotulo: rotulos[f] || f,
        valor: v,
        estado: confirmado ? 'confirmado' : 'pendente',
        situacao: confirmado ? 'Confirmado' : 'Operação pendente'
      };
      operacoes.push(item);
      return { ok: true, operacao: { ...item }, ...visao() };
    }

    function confirmar(id) {
      const item = operacoes.find((op) => op.id === id);
      if (!item) return { ok: false, codigo: 'OPERACAO_NAO_ENCONTRADA', ...visao() };
      const abertoAntes = Math.max(0, totalVenda - recebido());
      if (item.valor - abertoAntes > 0.009) {
        return { ok: false, codigo: 'VALOR_ACIMA_DO_SALDO', ...visao() };
      }
      item.estado = 'confirmado';
      item.situacao = 'Confirmado';
      return { ok: true, operacao: { ...item }, ...visao() };
    }

    function recusar(id) {
      const item = operacoes.find((op) => op.id === id);
      if (!item) return { ok: false, codigo: 'OPERACAO_NAO_ENCONTRADA', ...visao() };
      item.estado = 'recusado';
      item.situacao = 'Recusado';
      return { ok: true, operacao: { ...item }, ...visao() };
    }

    function remover(id) {
      const antes = operacoes.length;
      operacoes = operacoes.filter((op) => op.id !== id);
      if (operacoes.length === antes) {
        return { ok: false, codigo: 'OPERACAO_NAO_ENCONTRADA', ...visao() };
      }
      return { ok: true, ...visao() };
    }

    function reiniciar() {
      operacoes = [{
        id: 'demo-inicial-dinheiro',
        forma: 'dinheiro',
        rotulo: 'Dinheiro',
        valor: 50,
        estado: 'confirmado',
        situacao: 'Confirmado'
      }];
      seq = 0;
      return visao();
    }

    return { adicionar, confirmar, recusar, remover, reiniciar, visao };
  }

  function formatarBRL(valor) {
    return `R$ ${Number(valor || 0).toFixed(2).replace('.', ',')}`;
  }

  function escapeHtml(texto) {
    return String(texto == null ? '' : texto)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function iconSvg(tipo) {
    const icons = {
      dinheiro: '<svg viewBox="0 0 48 48" aria-hidden="true"><rect x="7" y="13" width="34" height="22" rx="5" fill="none" stroke="currentColor" stroke-width="3"/><circle cx="24" cy="24" r="5" fill="none" stroke="currentColor" stroke-width="3"/><path d="M12 18h7M29 30h7" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"/></svg>',
      pix: '<svg viewBox="0 0 48 48" aria-hidden="true"><g fill="currentColor"><path d="M12 12h9l5 5-5 5h-9l5-5z"/><path d="M36 12h-9l-5 5 5 5h9l-5-5z"/><path d="M12 36h9l5-5-5-5h-9l5 5z"/><path d="M36 36h-9l-5-5 5-5h9l-5 5z"/></g></svg>',
      debito: '<svg viewBox="0 0 48 48" aria-hidden="true"><rect x="6" y="10" width="36" height="28" rx="5" fill="none" stroke="currentColor" stroke-width="3"/><path d="M7 19h34M13 31h8" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"/></svg>',
      credito: '<svg viewBox="0 0 48 48" aria-hidden="true"><rect x="6" y="10" width="36" height="28" rx="5" fill="none" stroke="currentColor" stroke-width="3"/><path d="M7 19h34M13 31h8" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"/></svg>',
      prazo: '<svg viewBox="0 0 48 48" aria-hidden="true"><rect x="7" y="9" width="34" height="31" rx="5" fill="none" stroke="currentColor" stroke-width="3"/><path d="M7 18h34M16 6v8M32 6v8M15 27h3M23 27h3M31 27h3M15 34h3M23 34h3" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"/></svg>',
      venda: '<svg viewBox="0 0 48 48" aria-hidden="true"><path d="M13 16l3-9h16l3 9M9 16h30l-2 25H11z" fill="none" stroke="currentColor" stroke-width="3" stroke-linejoin="round"/><circle cx="34" cy="38" r="7" fill="#15376f" stroke="currentColor" stroke-width="3"/><path d="M34 34v8M30 38h8" stroke="white" stroke-width="2"/></svg>',
      recebimento: '<svg viewBox="0 0 48 48" aria-hidden="true"><rect x="7" y="9" width="34" height="25" rx="4" fill="none" stroke="currentColor" stroke-width="3"/><path d="M7 17h34M14 26h8" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"/><circle cx="36" cy="34" r="8" fill="#15376f" stroke="currentColor" stroke-width="3"/><path d="M32 34l3 3 5-6" fill="none" stroke="white" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg>',
      aberto: '<svg viewBox="0 0 48 48" aria-hidden="true"><ellipse cx="13" cy="35" rx="8" ry="4" fill="none" stroke="currentColor" stroke-width="3"/><path d="M5 35V26c0-2 4-4 8-4s8 2 8 4v9M5 31c0 2 4 4 8 4s8-2 8-4M5 26c0 2 4 4 8 4s8-2 8-4M21 29V20c0-2 4-4 8-4s8 2 8 4v9M21 25c0 2 4 4 8 4s8-2 8-4M21 20c0 2 4 4 8 4s8-2 8-4" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linejoin="round"/></svg>'
    };
    return icons[tipo] || '';
  }

  function abrir(opcoes) {
    const opts = opcoes || {};
    const estado = criarEstado({ totalVenda: 150 });
    const aoFechar = typeof opts.aoFechar === 'function' ? opts.aoFechar : () => {};

    function badge(item) {
      if (item.estado === 'confirmado') return 'success';
      if (item.estado === 'recusado') return 'danger';
      return 'warning';
    }

    function montarLista(v) {
      if (!v.operacoes.length) {
        return '<div class="pdv-demo-lista-vazia">Nenhum pagamento demonstrativo.</div>';
      }
      return v.operacoes.map((item) => {
        const acoes = item.estado === 'pendente'
          ? `
            <button type="button" class="pdv-demo-miniacao success" data-demo-confirmar="${escapeHtml(item.id)}">
              Confirmar
            </button>
            <button type="button" class="pdv-demo-miniacao danger" data-demo-recusar="${escapeHtml(item.id)}">
              Recusar
            </button>`
          : '';
        return `
          <div class="pdv-demo-item">
            <div class="pdv-demo-item-info">
              <span class="pdv-demo-item-icon ${item.estado === 'confirmado' ? 'confirmed' : item.estado === 'recusado' ? 'rejected' : 'pending'}">
                ${item.rotulo === 'PIX' ? iconSvg('pix') : item.rotulo === 'Dinheiro' ? iconSvg('dinheiro') : iconSvg('debito')}
              </span>
              <div>
                <strong>${escapeHtml(item.rotulo)}</strong>
                <small>${escapeHtml(item.situacao)}</small>
              </div>
            </div>
            <div class="pdv-demo-item-acoes">
              <strong>${formatarBRL(item.valor)}</strong>
              ${acoes}
              ${item.estado === 'confirmado' ? '<span class="pdv-demo-check">✓</span>' : ''}
              <button type="button" class="pdv-demo-remove" data-demo-remover="${escapeHtml(item.id)}"
                title="Remover pagamento demonstrativo">
                Remover
              </button>
            </div>
          </div>`;
      }).join('');
    }

    function montarHtml() {
      const v = estado.visao();
      return `
        <div class="modal fade" id="modalVisualizacaoSequencialPdv" tabindex="-1" aria-labelledby="pdvDemoTitulo" aria-modal="true">
          <div class="modal-dialog modal-dialog-centered modal-xl pdv-demo-dialog">
            <div class="modal-content border-0 shadow-lg pdv-demo-modal">
              <div class="modal-body p-0">
                <div class="pdv-demo-layout">
                  <aside class="pdv-demo-resumo">
                    <span class="pdv-demo-ambiente">MODO DEMONSTRATIVO — SEM OPERAÇÕES REAIS</span>
                    <div class="pdv-demo-brand">
                      <div class="pdv-demo-brand-icon">${iconSvg('recebimento')}</div>
                      <div>
                        <h5 id="pdvDemoTitulo">Recebimento da Venda</h5>
                        <small>Selecione a forma de pagamento</small>
                      </div>
                    </div>
                    <div class="pdv-demo-metric pdv-demo-metric-total">
                      <small>Total da venda</small>
                      <div class="pdv-demo-metric-row">
                        <span class="pdv-demo-metric-icon">▣</span>
                        <strong id="pdvDemoTotal">${formatarBRL(v.totalVenda)}</strong>
                      </div>
                    </div>
                    <div class="pdv-demo-metric pdv-demo-metric-open">
                      <small>Valor em aberto</small>
                      <div class="pdv-demo-metric-row">
                        <span class="pdv-demo-metric-icon">${iconSvg('aberto')}</span>
                        <strong id="pdvDemoAberto">${formatarBRL(v.valorEmAberto)}</strong>
                      </div>
                    </div>
                    <div class="pdv-demo-pagamentos">
                      <strong id="pdvDemoPaymentsCount">Pagamentos realizados (${v.operacoes.filter((op) => op.estado === 'confirmado').length})</strong>
                      <div id="pdvDemoLista" class="pdv-demo-lista">${montarLista(v)}</div>
                    </div>
                    <div class="pdv-demo-footer-progress">
                      <div class="pdv-demo-progress-label">
                        <span id="pdvDemoRecebidoLabel">Recebido: ${formatarBRL(v.valorRecebido)}</span>
                        <span id="pdvDemoPercentual">${v.percentualRecebido.toFixed(0)}%</span>
                      </div>
                      <div class="progress pdv-demo-progress" aria-label="Progresso demonstrativo">
                        <div class="progress-bar bg-success" id="pdvDemoProgressFill"
                          style="width:${v.percentualRecebido.toFixed(0)}%"></div>
                      </div>
                    </div>
                  </aside>
                  <section class="pdv-demo-conteudo">
                    <div class="pdv-demo-formas">
                      <button type="button" class="pdv-demo-forma" data-demo-forma="dinheiro">
                        <span class="pdv-demo-forma-icon dinheiro">${iconSvg('dinheiro')}</span>
                        <strong>Dinheiro</strong><small>1</small>
                      </button>
                      <button type="button" class="pdv-demo-forma" data-demo-forma="pix_tef">
                        <span class="pdv-demo-forma-icon pix">${iconSvg('pix')}</span>
                        <strong>PIX</strong><small>2</small>
                      </button>
                      <button type="button" class="pdv-demo-forma" data-demo-forma="cartao_debito">
                        <span class="pdv-demo-forma-icon debito">${iconSvg('debito')}</span>
                        <strong>Débito</strong><small>3</small>
                      </button>
                      <button type="button" class="pdv-demo-forma" data-demo-forma="cartao_credito">
                        <span class="pdv-demo-forma-icon credito">${iconSvg('credito')}</span>
                        <strong>Crédito</strong><small>4</small>
                      </button>
                      <button type="button" class="pdv-demo-forma" data-demo-forma="prazo">
                        <span class="pdv-demo-forma-icon prazo">${iconSvg('prazo')}</span>
                        <strong>A Prazo</strong><small>5</small>
                      </button>
                    </div>
                    <button type="button" class="pdv-demo-cancelar" data-demo-fechar>
                      <span>⊗</span><strong>Cancelar</strong><small>ESC</small>
                    </button>
                  </section>
                </div>
              </div>
            </div>
          </div>
        </div>`;
    }

    let container = document.getElementById('modal-container');
    if (!container) return { ok: false, codigo: 'CONTAINER_PDV_AUSENTE' };

    container.innerHTML = montarHtml();
    const modalEl = document.getElementById('modalVisualizacaoSequencialPdv');

    function atualizar() {
      const v = estado.visao();
      const aberto = document.getElementById('pdvDemoAberto');
      const pct = document.getElementById('pdvDemoPercentual');
      const fill = document.getElementById('pdvDemoProgressFill');
      const lista = document.getElementById('pdvDemoLista');
      const recebidoLabel = document.getElementById('pdvDemoRecebidoLabel');
      const count = document.getElementById('pdvDemoPaymentsCount');
      if (recebidoLabel) recebidoLabel.textContent = `Recebido: ${formatarBRL(v.valorRecebido)}`;
      if (aberto) aberto.textContent = formatarBRL(v.valorEmAberto);
      if (pct) pct.textContent = `${v.percentualRecebido.toFixed(0)}%`;
      if (fill) fill.style.width = `${v.percentualRecebido}%`;
      if (lista) lista.innerHTML = montarLista(v);
      if (count) {
        count.textContent = `Pagamentos realizados (${v.operacoes.filter((op) => op.estado === 'confirmado').length})`;
      }
    }

    modalEl.addEventListener('click', (event) => {
      const fechar = event.target.closest('[data-demo-fechar]');
      if (fechar) {
        if (typeof bootstrap !== 'undefined' && bootstrap.Modal) {
          const modal = bootstrap.Modal.getInstance(modalEl);
          if (modal) {
            modal.hide();
            return;
          }
        }
        modalEl.classList.remove('show');
        modalEl.style.display = 'none';
        document.querySelectorAll('.modal-backdrop').forEach((item) => item.remove());
        modalEl.remove();
        aoFechar();
        return;
      }
      const reiniciar = event.target.closest('[data-demo-reiniciar]');
      if (reiniciar) {
        estado.reiniciar();
        atualizar();
        return;
      }
      const forma = event.target.closest('[data-demo-forma]');
      if (forma) {
        estado.adicionar(forma.getAttribute('data-demo-forma'), 10);
        atualizar();
        return;
      }
      const confirmar = event.target.closest('[data-demo-confirmar]');
      if (confirmar) {
        estado.confirmar(confirmar.getAttribute('data-demo-confirmar'));
        atualizar();
        return;
      }
      const recusar = event.target.closest('[data-demo-recusar]');
      if (recusar) {
        estado.recusar(recusar.getAttribute('data-demo-recusar'));
        atualizar();
        return;
      }
      const remover = event.target.closest('[data-demo-remover]');
      if (remover) {
        estado.remover(remover.getAttribute('data-demo-remover'));
        atualizar();
      }
    });

    if (typeof bootstrap !== 'undefined' && bootstrap.Modal) {
      modalEl.addEventListener('hidden.bs.modal', () => {
        const el = document.getElementById('modalVisualizacaoSequencialPdv');
        if (el) el.remove();
        aoFechar();
      }, { once: true });

      const modal = bootstrap.Modal.getOrCreateInstance(modalEl, { backdrop: 'static', keyboard: true });
      modal.show();
    } else {
      modalEl.classList.add('show');
      modalEl.style.display = 'block';
      modalEl.setAttribute('role', 'dialog');
      modalEl.setAttribute('aria-modal', 'true');
    }
    return { ok: true, demonstracao: true, visao: estado.visao() };
  }

  return { criarEstado, abrir, formatarBRL };
}));
