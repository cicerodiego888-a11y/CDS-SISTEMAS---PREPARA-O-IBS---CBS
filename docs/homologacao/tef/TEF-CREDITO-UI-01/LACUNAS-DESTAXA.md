# TEF-CREDITO-UI-01 — Lacunas backend / Destaxa

Documentação apenas neste arquivo. Protocolo CRT atualizado em **TEF-CREDITO-PROTOCOLO-01**.

## O que o PDV envia

Após o modal, o fluxo simples de crédito chama `processarPagamentoTEF(tipo, valor, parcelas)` com:

- `parcelas = 1` → crédito à vista  
- `parcelas = 2..12` → parcelado **estabelecimento** (sem juros no CDS)

O body de `POST /tef/pagar` já inclui `parcelas` (campo existente).

## Protocolo CRT (após TEF-CREDITO-PROTOCOLO-01)

| Item | Situação |
|---|---|
| `buildCrtInput` → `Credito` + `A vista` / `Parcelado` | OK conforme `parcelas` |
| `transacao_parcela=<n>` (2–12) | **Enviado** quando Parcelado |
| `transacao_financiado=Estabelecimento` | **Enviado** quando Parcelado |
| Parcelado administradora | **Fora de escopo** (recusado se solicitado) |

Com parcela + financiado na entrada, o Client tende a **não** pedir forma/financiador via 99; ainda pode pedir cartão/senha e outras coletas.

## Homologação pendente

- Validar no pinpad/CRT real: 1x à vista e N× estabelecimento com a quantidade do modal.  
- Relatório de protocolo: `docs/homologacao/tef/TEF-CREDITO-PROTOCOLO-01/RELATORIO.md`.
