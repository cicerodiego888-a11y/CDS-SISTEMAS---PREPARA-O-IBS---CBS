'use strict';
const http = require('http');

http.get('http://127.0.0.1:9222/json/list', (res) => {
  let d = '';
  res.on('data', (c) => { d += c; });
  res.on('end', () => {
    const pages = JSON.parse(d);
    const pdv = pages.find((p) => /pdv/i.test(p.url || '') || /PDV/i.test(p.title || ''));
    if (!pdv) {
      console.log('no-pdv');
      return;
    }
    const ws = new WebSocket(pdv.webSocketDebuggerUrl);
    let id = 0;
    const send = (method, params) => new Promise((resolve, reject) => {
      const mid = ++id;
      const onMsg = (ev) => {
        const raw = ev && ev.data != null ? ev.data : ev;
        const msg = JSON.parse(typeof raw === 'string' ? raw : String(raw));
        if (msg.id !== mid) return;
        ws.removeEventListener('message', onMsg);
        if (msg.error) reject(msg.error);
        else resolve(msg.result);
      };
      ws.addEventListener('message', onMsg);
      ws.send(JSON.stringify({ id: mid, method, params }));
    });
    ws.addEventListener('open', async () => {
      try {
        const expr = `(function(){
          try { if (window.pdvDestravarUiAposDesfechoTef) pdvDestravarUiAposDesfechoTef(); } catch (e) {}
          try {
            var t = document.getElementById('pdv-tef-processamento-modal');
            if (t) { t.classList.remove('show'); t.style.display = 'none'; }
            var backs = [].slice.call(document.querySelectorAll('.modal-backdrop'));
            var m = document.getElementById('modalPagamentoPDV');
            if (m && m.classList.contains('show')) backs.slice(1).forEach(function(b){ b.remove(); });
            else backs.forEach(function(b){ b.remove(); });
            window.__tefPagamentoEmAndamento = false;
          } catch (e) {}
          return {
            ok: true,
            recebimento: !!(document.getElementById('modalPagamentoPDV')
              && document.getElementById('modalPagamentoPDV').classList.contains('show')),
            atalhos: window.__pdvRecebimentoAtalhosAtivos === true
          };
        })()`;
        const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
        console.log(JSON.stringify((r && r.result) || r));
        await send('Page.reload', { ignoreCache: true });
        console.log('reloaded');
      } catch (e) {
        console.error(e);
      }
      ws.close();
    });
  });
}).on('error', (e) => console.error(e));
