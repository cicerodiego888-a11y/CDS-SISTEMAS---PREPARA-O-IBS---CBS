# DESTAXA-REAL-DEBITO-01 — Gate financeiro indeterminado

**Data:** 2026-12-07T23:40:23Z / PDV reiniciado 23:40:46Z

Evidências: `EVIDENCIA-GATE-INDETERMINADO.json`, `EVIDENCIA-TEF2-VENDA8-RO.json`

---

## Banner anterior (`PRONTO_REVERSAO`)

Não era bloqueio “vazio”: o **débito real já tinha sido aprovado**.

| Item | Valor |
| --- | --- |
| Venda | **#8** concluída / quitada |
| TEF | **#2** `aprovado` — NSU `3088` / auth `211139` |
| Slot | `PRONTO_REVERSAO` / PAGAMENTO `CONSUMED` |

Sessão TEF-28 **encerrada** (permits restantes revogados) para sair do caminho TEF-53.

---

## Gate

| Escopo | Valor |
| --- | --- |
| User `DESTAXA_REAL_TRANSACTION_ENABLED` | **`1`** (persistente) |
| Processo PDV (boot) | sincronizado `{ antes: '1', depois: '1' }` |
| Duração | **indeterminada** até alguém desligar |

---

## Restrições que continuam no adapter

- Valor: **somente R$ 1,00**
- Operação via gate: **CRT** (débito homologação)
- PIX: ainda exige permit TEF-28 tipado (sessão agora encerrada)
