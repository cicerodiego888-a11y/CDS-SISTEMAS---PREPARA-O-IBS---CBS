/**
 * TEF-IMPRESSÃO-01 — sequência contínua na impressora de cupom do PDV:
 * lojista → portador → DANFE (após NFC-e autorizada).
 *
 * - Não altera texto das vias TEF.
 * - Não imprime DANFE antes da autorização.
 * - Fila serializada; não duplica etapas já concluídas.
 */
(function (global) {
  'use strict';

  const sessoes = new Map();
  let cadeia = Promise.resolve();

  function apiBase() {
    return typeof API_URL !== 'undefined' ? API_URL : '/api';
  }

  function tokenAuth() {
    try {
      return localStorage.getItem('token') || '';
    } catch (_) {
      return '';
    }
  }

  function chaveSessao(vendaId, transacaoId) {
    const v = Number(vendaId);
    if (Number.isFinite(v) && v > 0) return `venda:${v}`;
    const t = Number(transacaoId);
    if (Number.isFinite(t) && t > 0) return `tx:${t}`;
    return null;
  }

  function enfileirarLocal(fn) {
    const exec = () => Promise.resolve().then(fn);
    const p = cadeia.then(exec, exec);
    cadeia = p.then(() => undefined, () => undefined);
    return p;
  }

  function montarHtmlViaLocal(titulo, texto, papelMm) {
    if (typeof global.montarHtmlViaTefContinua === 'function') {
      return global.montarHtmlViaTefContinua({ titulo, texto, papelMm });
    }
    const esc = (s) => String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
    const mm = Number(papelMm) === 58 ? 58 : 80;
    const util = mm === 58 ? 48 : 72;
    return `<!DOCTYPE html><html><head><meta charset="UTF-8"><style>
@page{size:${mm}mm auto;margin:0}
body{margin:0;width:${util}mm;font-family:Consolas,monospace;font-size:${mm === 58 ? '8.5px' : '10px'};font-weight:600}
.t{text-align:center;font-weight:800;font-size:${mm === 58 ? '10px' : '12px'};margin-bottom:1mm}
pre{white-space:pre-wrap;margin:0;word-break:break-word}
.m{text-align:center;font-weight:800;margin-top:1.6mm;font-size:9px}
</style></head><body>
<div class="t">${esc(titulo)}</div><hr>
<pre>${esc(texto)}</pre>
<div class="m">CDS SISTEMAS</div>
</body></html>`;
  }

  async function obterDeviceName() {
    if (typeof global.obterDeviceNameImpressoraCupom === 'function') {
      return global.obterDeviceNameImpressoraCupom();
    }
    return null;
  }

  async function imprimirHtmlSilencioso(html, deviceName) {
    if (global.electronAPI && typeof global.electronAPI.imprimirDANFESilencioso === 'function') {
      const r = await global.electronAPI.imprimirDANFESilencioso(html, deviceName);
      if (r && r.sucesso === false) {
        return { sucesso: false, motivo: r.motivo || 'falha-impressao' };
      }
      return { sucesso: true };
    }
    // Sem Electron: não inventa sucesso.
    return { sucesso: false, motivo: 'electron-ausente' };
  }

  async function buscarVias(transacaoId) {
    const response = await fetch(`${apiBase()}/tef/transacao/${Number(transacaoId)}/reimprimir`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenAuth()}`
      },
      body: JSON.stringify({ tipo: 'todos' })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.sucesso !== true) {
      const err = new Error(data.error || data.mensagem || 'Vias TEF indisponíveis.');
      err.codigo = data.codigo || 'TEF_VIAS_AUSENTES';
      throw err;
    }
    return {
      cliente: data.comprovanteCliente || null,
      loja: data.comprovanteLoja || null,
      nsu: data.nsu || null
    };
  }

  /**
   * Após aprovação CRT/PIX: recupera vias e arma a sessão.
   * Se não aguarda DANFE, imprime só loja→cliente na hora.
   */
  async function armarAposTef(opcoes = {}) {
    const vendaId = Number(opcoes.vendaId || 0);
    const transacaoId = Number(opcoes.transacaoId || 0);
    const key = chaveSessao(vendaId, transacaoId);
    if (!key || !(transacaoId > 0)) {
      return { ok: false, codigo: 'SESSAO_INVALIDA' };
    }

    let vias;
    try {
      vias = await buscarVias(transacaoId);
    } catch (err) {
      console.error('[IMPRESSAO-CONTINUA] falha ao recuperar vias', err);
      return {
        ok: false,
        codigo: err.codigo || 'TEF_VIAS_AUSENTES',
        mensagem: err.message
      };
    }

    const sessao = {
      key,
      vendaId: vendaId > 0 ? vendaId : null,
      transacaoId,
      vias,
      aguardarDanfe: opcoes.aguardarDanfe === true,
      concluidas: new Set(),
      status: 'armada',
      pendencia: null
    };
    sessoes.set(key, sessao);
    if (vendaId > 0) sessoes.set(`venda:${vendaId}`, sessao);

    if (!sessao.aguardarDanfe) {
      return flushSequencia({ sessao, htmlDanfe: null });
    }

    console.log('[IMPRESSAO-CONTINUA] sessão armada; aguardando NFC-e', {
      vendaId,
      transacaoId
    });
    return { ok: true, codigo: 'AGUARDANDO_DANFE', sessaoKey: key };
  }

  function obterSessao(vendaId, transacaoId) {
    const key = chaveSessao(vendaId, transacaoId);
    if (!key) return null;
    return sessoes.get(key) || null;
  }

  function temSessaoPendenteDanfe(vendaId) {
    const s = obterSessao(vendaId, null);
    return !!(s && s.aguardarDanfe === true && s.status === 'armada');
  }

  async function flushSequencia({ sessao, htmlDanfe }) {
    return enfileirarLocal(async () => {
      const deviceName = await obterDeviceName();
      if (!deviceName) {
        sessao.status = 'pendencia';
        sessao.pendencia = 'SEM_IMPRESSORA_CUPOM';
        console.warn('[IMPRESSAO-CONTINUA] impressora de cupom ausente');
        if (typeof showNotification === 'function') {
          showNotification(
            'Comprovantes TEF pendentes: configure a impressora de cupom do PDV.',
            'warning'
          );
        }
        return {
          ok: false,
          codigo: 'SEM_IMPRESSORA_CUPOM',
          pendencia: true,
          concluidas: [...sessao.concluidas]
        };
      }

      const etapas = [];
      if (sessao.vias && sessao.vias.loja && !sessao.concluidas.has('loja')) {
        etapas.push({
          id: 'loja',
          html: montarHtmlViaLocal('VIA ESTABELECIMENTO', sessao.vias.loja)
        });
      }
      if (sessao.vias && sessao.vias.cliente && !sessao.concluidas.has('cliente')) {
        etapas.push({
          id: 'cliente',
          html: montarHtmlViaLocal('VIA PORTADOR', sessao.vias.cliente)
        });
      }
      if (htmlDanfe && sessao.aguardarDanfe && !sessao.concluidas.has('danfe')) {
        etapas.push({ id: 'danfe', html: String(htmlDanfe) });
      }

      if (!etapas.length) {
        sessao.status = 'concluida';
        return {
          ok: true,
          codigo: 'NADA_A_IMPRIMIR',
          concluidas: [...sessao.concluidas]
        };
      }

      const resultados = [];
      for (const etapa of etapas) {
        const r = await imprimirHtmlSilencioso(etapa.html, deviceName);
        if (r.sucesso === true) {
          sessao.concluidas.add(etapa.id);
          resultados.push({ id: etapa.id, status: 'concluido' });
          console.log('[IMPRESSAO-CONTINUA] etapa ok', etapa.id);
        } else {
          sessao.status = 'pendencia';
          sessao.pendencia = r.motivo || 'FALHA_IMPRESSAO';
          resultados.push({
            id: etapa.id,
            status: 'falha',
            motivo: r.motivo || 'FALHA_IMPRESSAO'
          });
          console.error('[IMPRESSAO-CONTINUA] etapa falhou', etapa.id, r.motivo);
          if (typeof showNotification === 'function') {
            showNotification(
              `Falha ao imprimir ${etapa.id}. Etapas concluídas não serão repetidas.`,
              'warning'
            );
          }
          return {
            ok: false,
            codigo: 'IMPRESSAO_FALHOU',
            pendencia: true,
            etapas: resultados,
            concluidas: [...sessao.concluidas],
            impressora: deviceName
          };
        }
      }

      sessao.status = 'concluida';
      sessao.pendencia = null;
      return {
        ok: true,
        codigo: 'IMPRESSAO_OK',
        etapas: resultados,
        concluidas: [...sessao.concluidas],
        impressora: deviceName
      };
    });
  }

  /** NFC-e autorizada: loja → cliente → DANFE (pula o que já saiu). */
  async function aposNfceAutorizada(opcoes = {}) {
    const vendaId = Number(opcoes.vendaId || 0);
    const sessao = obterSessao(vendaId, opcoes.transacaoId);
    if (!sessao) {
      return { ok: false, codigo: 'SESSAO_AUSENTE' };
    }
    const htmlDanfe = opcoes.htmlDanfe || null;
    if (!htmlDanfe) {
      return { ok: false, codigo: 'DANFE_HTML_AUSENTE' };
    }
    return flushSequencia({ sessao, htmlDanfe });
  }

  /** NFC-e rejeitada / venda sem fiscal: imprime só vias pendentes. */
  async function aposSemDanfeAutorizado(opcoes = {}) {
    const vendaId = Number(opcoes.vendaId || 0);
    const sessao = obterSessao(vendaId, opcoes.transacaoId);
    if (!sessao) {
      return { ok: false, codigo: 'SESSAO_AUSENTE' };
    }
    sessao.aguardarDanfe = false;
    return flushSequencia({ sessao, htmlDanfe: null });
  }

  /** Retry controlado: só etapas ainda não concluídas. */
  async function retomarPendencia(opcoes = {}) {
    const sessao = obterSessao(opcoes.vendaId, opcoes.transacaoId);
    if (!sessao) return { ok: false, codigo: 'SESSAO_AUSENTE' };
    return flushSequencia({
      sessao,
      htmlDanfe: opcoes.htmlDanfe || null
    });
  }

  function limparSessao(vendaId) {
    const s = obterSessao(vendaId, null);
    if (!s) return;
    sessoes.delete(s.key);
    if (s.vendaId) sessoes.delete(`venda:${s.vendaId}`);
    if (s.transacaoId) sessoes.delete(`tx:${s.transacaoId}`);
  }

  function _resetParaTestes() {
    sessoes.clear();
    cadeia = Promise.resolve();
  }

  const api = {
    armarAposTef,
    aposNfceAutorizada,
    aposSemDanfeAutorizado,
    retomarPendencia,
    temSessaoPendenteDanfe,
    obterSessao,
    limparSessao,
    montarHtmlViaLocal,
    _resetParaTestes
  };

  global.ImpressaoContinuaTefDanfe = api;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
}(typeof window !== 'undefined' ? window : global));
