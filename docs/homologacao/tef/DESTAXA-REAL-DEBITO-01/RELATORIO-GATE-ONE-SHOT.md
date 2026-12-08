# DESTAXA-REAL-DEBITO-01 — Liberação financeira one-shot

**Data:** 2026-12-07T22:34:30Z  
**Modo:** Autorização excepcional (gate global **OFF**)  
**Venda pelo Cursor:** **Não**

Evidência: `EVIDENCIA-GATE-ONE-SHOT-EMITIDO.json`

---

## Estado

| Item | Valor |
| --- | --- |
| `DESTAXA_REAL_TRANSACTION_ENABLED` | **OFF** (proposital) |
| Autorização | `0ea50bc6c54c367602d114828f19601a` |
| Status | **ISSUED** |
| Operação | CRT |
| Valor | R$ 1,00 (100 centavos) |
| Tipos | débito / cartão débito |
| Expira | 2026-12-07T23:04:30Z (~30 min) |
| Retry após consumo | **Não** |
| PIX / crédito / estorno | **Proibidos** neste permit |

---

## Como o operador usa

1. Abrir o CDS PDV no banco `dados` (gate global continua OFF).
2. Fazer **uma** venda de **R$ 1,00** em **débito**.
3. Na 1ª tentativa o permit passa a **CONSUMED** — segunda tentativa fica bloqueada.

Não ligar `DESTAXA_REAL_TRANSACTION_ENABLED=1` (abriria CRT R$1 de forma contínua).
