# DESTAXA-REAL-DEBITO-01 — Liberação crédito (TEF-28)

**Data:** 2026-12-07 (UTC-3)  
**Pedido:** liberar crédito agora  
**DLL/CRT/venda:** **não** executados neste passo

## Veredito

| Item | Estado |
| --- | --- |
| Gate User `DESTAXA_REAL_TRANSACTION_ENABLED` | **OFF** (removido) |
| Sessão TEF-28 | **ATIVA** `sessao_1ad8df9c2b2cf3e68f830995` |
| Slot `TEF27-CREDITO` | **AGUARDANDO_VINCULO** / permit **ISSUED** |
| Slot `TEF27-DEBITO` | também ISSUED (efeito colateral TEF-58) |
| PIX | **não** liberado |

## Como tentar

1. Reiniciar o PDV (`npm start`) **sem** `DESTAXA_REAL_TRANSACTION_ENABLED=1`.
2. Criar venda **nova** de **R$ 1,00** com **cartão crédito** (≠ 86/87/97/99).
3. Pagar no PDV — vínculo TEF-53 no slot `TEF27-CREDITO` (permit uso único).

## Evidência

`EVIDENCIA-LIBERACAO-CREDITO.json`
