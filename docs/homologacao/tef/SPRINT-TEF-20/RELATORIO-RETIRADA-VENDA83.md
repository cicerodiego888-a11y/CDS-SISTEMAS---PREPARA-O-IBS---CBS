# Retirada da venda 83 do fluxo de homologação

**Data:** 2026-12-01  
**CRT / pagamento real:** não executados  
**TEF-13:** preservada integralmente  

---

## 1. Cancelamento/arquivamento oficial da venda 83

| Item | Resultado |
|------|-----------|
| Fluxo oficial | `POST /vendas/:id/cancelar-aguardando-tef` → `cancelarAguardandoPorRecusa` (UPDATE soft; **não** DELETE) |
| Estado encontrado | Já `status=cancelada` / `cancelada=1`; `status_pagamento` ainda `aguardando_pagamento` |
| Executado agora | Mesmo `UPDATE` oficial: `status` + `status_pagamento` → `cancelada` (`changes=1`) |
| Exclusão física | **Não** |

Evidência: `EXEC-CANCELAR-AGUARDANDO-83.json`

---

## 2. Preservação TEF-13

| Campo | Após procedimento |
|-------|-------------------|
| id / venda_id | 13 / 83 |
| status | `pendente` (inalterado) |
| payload / idempotency | intactos (`tefPreservada: true`) |
| logs | 9 eventos preservados (INICIO…MRT06_LEASE) |
| NSU / autorização | null / null |

**Não** houve `UPDATE tef_transacoes`.  
**Não** houve remoção de `criarTransacaoExclusiva`.

---

## 3–5. Confirmação Destaxa e conciliação

A confirmação verbal “está tudo certo” **não** classifica o resultado financeiro da TEF-13 (aprovação / negação / cancelamento / ausência de cobrança).

Sem evidência oficial explícita de “não gerou cobrança” + GO de `financialState`, **não** foi executado `POST /api/tef/transacao/13/reconciliar`.

TEF-13 permanece **inconclusiva** (`pendente` / UNKNOWN).

---

## 6. Venda 83 fora da operação

Sim — soft-cancelada; histórico e vínculo `tef_transacoes.venda_id=83` mantidos.  
Proteção financeira global **ativa** enquanto id 13 estiver `pendente`.

`liberar-forma-tef` continua recusando nova cobrança com TEF `pendente` (`TEF_RESULTADO_DESCONHECIDO`).

---

## 7. Nova venda de homologação TEF?

| Pergunta | Resposta |
|----------|----------|
| Abrir nova venda comercial (carrinho) | **Sim** (venda 83 não é mais o alvo operacional) |
| Autorizar TEF / CRT R$ 1,00 na nova venda | **Não** — bloqueio de exclusividade por TEF-13 `pendente` |

Para liberar CRT em nova venda: reconciliar TEF-13 pelo fluxo oficial (`PLANO-RECONCILIACAO-TEF13.md`) com classificação Destaxa + autorização explícita do `financialState`.
