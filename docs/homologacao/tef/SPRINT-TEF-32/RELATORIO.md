# TEF-32 — Carregamento da UI EST no Histórico de Vendas

**Data:** 2026-12-01  
**Modo:** correção de bootstrap frontend (sem execução financeira)  
**Evidência:** alerta `UI EST não carregada (pdvTefEstornoUi.js).` no Histórico  
**Restrições:** sem CRT · sem EST real · sem evento fiscal · gates comerciais OFF · sem commit

---

## Causa raiz

O menu EST é renderizado por `frontend/shared/js/vendasHistoricoUi.js` (compartilhado).

No **ERP**, a página Histórico (`vendas`) carregava apenas:

- `/shared/js/vendasHistoricoUi.js`
- `/erp/js/vendas.js`

**Não** carregava `/pdv/js/pdvTefEstornoUi.js`.

Resultado: `abrirEstornoTefPdv` / `abrirEstornoTefPdvSeguro` ficavam `undefined` → o clique caía no fallback e exibia o alerta, sem abrir o modal de diagnóstico.

O arquivo existia (`frontend/pdv/js/pdvTefEstornoUi.js`), o PDV `index.html` já o incluía, e o static `/pdv/js/...` responde 200 — o buraco era o **ERP page script map**, não 404/sintaxe/CSP do arquivo em si.

---

## Correção (arquivo / trecho)

| Arquivo | Mudança |
|---------|---------|
| `frontend/erp/js/app.js` | `CDS_ERP_PAGE_SCRIPTS.vendas` e `.fiscal` passam a incluir `/pdv/js/pdvTefEstornoUi.js` |
| `frontend/erp/index.html` | lazy tag `application/cds-lazy` para `pdvTefEstornoUi.js` |
| `frontend/shared/js/vendasHistoricoUi.js` | `acionarEstornoTefHistorico` + carga dinâmica do script se ausente; onclick usa essa função |
| `frontend/pdv/js/vendas.js` | cancelamento TEF usa `acionarEstornoTefHistorico` |
| `tests/tef/tef-32-carregamento-ui-est-historico.test.js` | **Novo** |

Comportamento após o fix:

- Histórico ERP/PDV carrega a UI EST.
- Clique em EST bloqueado abre o **diagnóstico** (passos pendentes), sem mock/legado.
- EST **não** inicia automaticamente.

---

## Testes

| Suite | Resultado |
|-------|-----------|
| TEF-32 | **6 ok** |
| TEF-31 | **7 ok** |
| TEF-30 | **9 ok** |
| TEF-26 | **20 ok** |

TEF-32 cobre: existência do arquivo, inclusão PDV/ERP, export/`acionarEstornoTefHistorico`, HTTP 200 do static, UI sem rota mock.

**Nota operacional:** reiniciar o Electron (`npm start`) ou recarregar o ERP para limpar lazy cache antigo antes de validar na UI.

---

## Estado final

- Alerta de UI não carregada: **causa eliminada** (script no mapa ERP + fallback dinâmico).  
- Diagnóstico bloqueado: permanece (sessão/sync/gate — TEF-31).  
- Sem CRT, sem EST real, `estornoComercialHabilitadoNoCds=false`.

**Veredito:**  
**TEF-32 APROVADO — UI EST CARREGADA NO HISTÓRICO · DIAGNÓSTICO ABRÍVEL · SEM EST EXECUTADO**
