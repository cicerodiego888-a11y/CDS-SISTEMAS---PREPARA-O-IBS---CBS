# DESTAXA-REAL-DEBITO-01 — Ledger TEF-28 / sessão

**Data:** 2026-12-07T22:37:20Z  
**Causa do banner:** `LEDGER_NOT_FOUND` — arquivo TEF-28 ausente; com gate OFF o PDV bloqueia R$1,00 antes do one-shot excepcional.

Evidência: `EVIDENCIA-TEF28-LEDGER-ATIVADO.json`

---

## Correção

| Item | Valor |
| --- | --- |
| Gate global | **OFF** |
| Ledger | criado via `inicializarLedgerTef28Legitimo` |
| Sessão | `sessao_bed2704ea13ebd2f17129eea` **ATIVA** |
| Slot débito | `TEF27-DEBITO` — PAGAMENTO **ISSUED** (`permit_ab89b9a4e7bec8335a966570`) |
| DLL / venda | **não** executadas |

---

## Operador

1. No PDV (subtotal R$ 1,00), repetir **débito**.
2. Aceitar liberação TEF-53 (Sim) e confirmações.
3. Usar **somente débito** neste escopo PO (crédito/PIX têm permit na sessão — não usar).
