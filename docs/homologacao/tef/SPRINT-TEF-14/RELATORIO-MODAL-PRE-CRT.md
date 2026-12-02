# TEF-14 UX — Correção do modal no bloqueio pré-CRT

**Data:** 2026-12-01  
**Prioridade:** P0  
**Escopo:** regressão visual do modal “Processando pagamento TEF...” após bloqueio TEF-14.

---

## Causa raiz comprovada

O PDV **já notificava** `AUTORIZACAO_NAO_INICIADA` (mensagem correta + toast TEF-14).  
A máquina visual marcava `autorizacaoNaoIniciada=true`, `indeterminado=false`, `encerrarStream=true`.

O bug estava em `pdvTefProcessamentoModal.pintar()`: o ramo `else` **reativava** a barra `progress-bar-animated` sempre que o estado não era `concluido` / recusa / cancelamento / `bloqueioRecuperacao`.  
`autorizacaoNaoIniciada` **não** entrava nesse conjunto → modal com título “Processando…” e barra animada, apesar do texto “Pagamento não iniciado…”.

Não é falha Destaxa/SSE obrigatória: o fluxo HTTP pré-CRT basta; SSE não é emitido nesse caminho.

---

## Correção

| Arquivo | Mudança |
| --- | --- |
| `frontend/pdv/js/pdvTefProcessamentoModal.js` | Oculta barra animada em pré-CRT; título “Pagamento TEF não iniciado” |
| `frontend/pdv/js/pdvTefProgressoVisual.js` | Reconhece `DESTAXA_AMBIENTE_*`; etapas não ficam “ativas” no pré-CRT |
| `frontend/pdv/js/pdv.js` | Fecha stream no pré-CRT; remove toast duplicado no fluxo A/misto |

---

## Testes

```text
node --test tests/tef/tef-14-modal-bloqueio-pre-crt.test.js \
  tests/tef/pdv-tef-progresso-visual.test.js \
  tests/tef/tef-14-prevalidacao-ambiente.test.js \
  tests/tef/tef-cancelar-tentativa-pagamento.test.js \
  tests/tef/tef-13-timeout-cloud-classificacao.test.js
```

Resultado esperado: todos passando (modal 11/11 + regressões).

---

## Confirmações

- Bloqueio TEF-14 pré-CRT permanece ativo (adapter antes de LOAD/INIT).
- Gate financeiro: OFF (`DESTAXA_REAL_TRANSACTION_ENABLED=0`).
- Sem CRT/TX real, sem NativeHost/PinPad de pagamento, sem commit.
- UNKNOWN continua distinto do pré-CRT e bloqueia nova cobrança.
