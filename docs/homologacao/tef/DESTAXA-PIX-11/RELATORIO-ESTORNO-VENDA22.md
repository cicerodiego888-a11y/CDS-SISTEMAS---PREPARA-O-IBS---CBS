# DESTAXA-PIX-11 — Estorno PIX venda 22 + correção ERP

## Resultado

| Item | Status |
|------|--------|
| Sync PIX → TEF27-PIX | OK |
| Devolução Destaxa (NSU 27106) | **CONFIRMADO** (`DESTAXA_EST_CONFIRMADO`, DLL=sim) |
| NFC-e #8 | **cancelada** (cStat 135, prot. `223261109835478`) |
| Venda 22 | `cancelada` / `cancelada=1` |
| TEF 10 | `estornada` |

## Correção ERP (próxima vez no menu)

1. Diagnóstico/menu PIX usa **TEF27-PIX** / `DEVOLUCAO_PIX` (não mais EST/DEBITO).
2. Botão **Sincronizar PIX confirmado** + **Iniciar devolução PIX TEF-28** sem exigir GO TEF-37 (alvo 87).
3. Ciclo Destaxa responde **Sim** na confirmação de cancelamento (evita código 09).
4. Rota: `POST /api/tef/homologacao-tef28/sincronizar-pix-confirmado` e `POST /api/tef/homologacao-tef28/pix/devolucao`.

## Evidências

- `EVIDENCIA-DEVOLUCAO-API-22.json` — sync + devolução confirmada
- `EVIDENCIA-NFCE-8-CANCELADA.json` — cancelamento SEFAZ
- Scripts: `executar-devolucao-via-api.js`, `cancelar-nfce-8-venda22.js`

## Observação operacional

Reinicie o ERP/Electron após o deploy deste código para carregar a UI e o ciclo com confirmação `Sim`.
