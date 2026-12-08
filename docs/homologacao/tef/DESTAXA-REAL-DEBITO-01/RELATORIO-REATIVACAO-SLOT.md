# DESTAXA-REAL-DEBITO-01 — Slot desacoplado

**Data:** 2026-12-07T22:44:53Z  
**Causa:** `TEF27-DEBITO` preso à venda **#6** (`PRONTO_PAGAMENTO`).

Evidência: `EVIDENCIA-REATIVACAO-SLOT.json`

---

## Ação

| Antes | Depois |
| --- | --- |
| sessão `sessao_bed2704ea13ebd2f17129eea` | encerrada |
| débito → venda #6 | — |
| — | sessão `sessao_2e66b069cc6e3de74a991a90` **ATIVA** |
| — | débito `AGUARDANDO_VINCULO`, vendaId `null`, permit **ISSUED** |

Gate global OFF. Sem DLL / sem venda.

---

## Operador

1. Abrir **venda nova** de R$ 1,00 (não precisa ser a #6).
2. Pagar em **débito**.
3. Aceitar TEF-53 (Sim).
