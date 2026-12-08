# DESTAXA-REAL-DEBITO-01 — Nova tentativa (pós PinPad)

**Data:** 2026-12-07T22:42:30Z

---

## Reconciliação

**Não necessária.**

| Checagem | Resultado |
| --- | --- |
| Slot `TEF27-DEBITO` | `PRONTO_PAGAMENTO` |
| Permit PAGAMENTO | **ISSUED** (não consumido) |
| `tefTransacaoId` | `null` |
| TEF pendentes | **0** |
| Lease terminal | liberado (`falha confirmada`) |

A tentativa falhou **antes** de consumir o permit (mismatch COM4/COM5). Nada a reconciliar no ledger/TEF.

---

## Liberação

| Item | Estado |
| --- | --- |
| Gate global | OFF |
| Sessão TEF-28 | ATIVA |
| Permit débito | já liberado (mesmo ISSUED) |
| PinPad DB/HW | **COM5** (gate APROVADO) |

Não foi preciso emitir novo permit.

---

## Operador

1. No PDV, na venda **#6** (R$ 1,00), repetir **débito**.
2. Aceitar liberação TEF-53 (Sim).
3. Só débito — sem crédito/PIX.
