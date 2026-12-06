# TEF-60 — Liberação administrativa PIX pré-TX (TEF-19 / venda 105)

**Modo:** administrativo auditável · sem TX financeira · gate OFF  
**Referência:** TEF-59 (auditoria) + padrão TEF-57 (liberação de slot)

## Objetivo

Resolver a tentativa PIX TEF-19 / venda 105 cujo permit foi consumido, mas cuja execução foi recusada antes de `TX_START`.

## Escopo executado

1. Serviço `liberarPixPreTxTef60` no ledger TEF-28.
2. Orquestrador `destaxaHomologacaoTef60LiberacaoPix.js` (evidências DB + lease FORCAR_ADMIN).
3. Rota `POST /tef/homologacao-tef28/liberar-pix-tef60`.
4. `IDS_PROIBIDOS`: venda **105** e TEF **19**.
5. Testes de segurança/regressão.

## Proibições respeitadas

- Sem pagamento, `TX_START`, DLL financeira, `FINALIZE`, EST ou estorno.
- Gate global permanece OFF.
- Permit consumido **revogado** (BLOQUEADO / `REVOGADO_PRE_TX`) — **não reutilizável**.
- Sem emissão automática de permit novo.
- Sem alteração direta de tabelas/ledger fora dos serviços oficiais.
- Venda **105 permanece pendente** (não cancelada nesta sprint).
- Ciclo CRT/HostBridge **não** corrigido nesta sprint.
- Slots DÉBITO/CRÉDITO e sessão inalterados (exceto auditoria no PIX).

## Critérios de aceite

| Critério | Status |
|----------|--------|
| Liberação só com evidência explícita de ausência de TX | OK |
| Bloqueio se TX_START / NSU/TXID / pagamento / inconclusivo real | OK |
| Permit antigo revogado e não reutilizável | OK |
| Slot → `AGUARDANDO_VINCULO`, `vendaId=null` | OK |
| Débito/crédito/sessão preservados | OK |
| Gate OFF | OK |
| Testes aprovados | OK (`tef-60-liberacao-pix-pre-tx.test.js`) |

## Arquivos

- `backend/services/tef/destaxa/destaxaHomologacaoTef28Ativacao.js` — `liberarPixPreTxTef60`
- `backend/services/tef/destaxa/destaxaHomologacaoTef60LiberacaoPix.js` — orquestração
- `backend/services/tef/destaxa/destaxaHomologacaoTef27Permit.js` — IDS_PROIBIDOS
- `backend/rotas/tef.js` — rota TEF-60
- `tests/tef/tef-60-liberacao-pix-pre-tx.test.js`
- `docs/homologacao/tef/SPRINT-TEF-60/` (este relatório + JSON de execução)

## Frase obrigatória

`CONFIRMO LIBERACAO TEF60 PIX 19 PRE TX`

## Execução oficial (2026-12-02T14:00:14Z)

JSON: `EXEC-LIBERACAO-PIX-PRE-TX.json`

### Antes → Depois

| Artefato | Antes | Depois |
|----------|-------|--------|
| Slot `TEF27-PIX` | `PAGAMENTO_EM_CURSO`, vendaId=105 | `AGUARDANDO_VINCULO`, vendaId=**null** |
| Permit PAGAMENTO | `permit_03a2b39a…` **CONSUMED** | **BLOQUEADO** / `REVOGADO_PRE_TX` (não reutilizável) |
| Permit DEVOLUCAO_PIX | ISSUED | BLOQUEADO (`TEF60_PIX_PAGAMENTO_NAO_REALIZADO`) |
| Venda 105 | `aguardando_pagamento`, cancelada=0 | **inalterada** (pendente) |
| TEF 19 | `erro`, NSU/autorização null | **inalterada** (sem write DB) |
| Débito | AGUARDANDO_VINCULO / ISSUED | **preservado** |
| Crédito | PAGAMENTO_EM_CURSO / venda 102 | **preservado** |
| Sessão | ATIVA `sessao_86236a…` | ATIVA (mesma) |
| Gate | OFF | OFF |
| Permit novo | — | **não emitido** |
| Lease `lease_48c74c…` | inconclusivo (Electron) | tentativa `FORCAR_ADMIN` neste processo Node → `LEASE_NAO_ENCONTRADO` (memória não compartilhada; reinício/PDV limpa ou liberar via rota no processo do app) |

### Confirmação de segurança

- **Nenhuma** operação financeira real (`TX_START` / DLL financeira / FINALIZE / EST / SEFAZ).
- **Nenhum** cancelamento da venda 105.
- **Nenhum** permit novo.
- Gate global **OFF**.
- Auditoria ledger: evento `tef60.pix_liberado_pre_tx`.

### Testes

```text
node tests/tef/tef-60-liberacao-pix-pre-tx.test.js
→ 10 ok, 0 falha(s)
```
