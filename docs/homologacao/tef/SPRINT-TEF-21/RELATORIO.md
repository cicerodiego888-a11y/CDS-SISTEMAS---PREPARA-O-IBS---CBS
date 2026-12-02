# SPRINT-TEF-21 — Reconciliação oficial INEXISTENT (TEF-13)

**Data:** 2026-12-01  
**Objetivo:** aceitar `financialState=INEXISTENT` no fluxo oficial e reconciliar a TEF-13 como **não cobrada**, liberando exclusividade para nova CRT manual.

---

## Bloco A — Correção do contrato

| Camada | Mudança |
|--------|---------|
| `TefManager.STATUS_POR_RECONCILIACAO` | `INEXISTENT` → `nao_realizada` |
| `destaxaNativeHostProtocolo` | claims release/commit aceitam `INEXISTENT` / `nao_realizada` |
| `tefReconciliationEvidence.ESTADOS_POR_STATUS` | `INEXISTENT` → `nao_realizada` (assinatura de autorização) |
| `tefPendenciasService` | comentário alinhado ao fluxo oficial |
| Path admin 51.27 / `criarTransacaoExclusiva` | **intocados** |

Ajustes descobertos na execução operacional:

1. Bootstrap prévio exige host READY → `prepararHostParaReconciliacao` antes do bootstrap (host frio sem CRT).  
2. Payload UNKNOWN da TEF-13 sem `persistencia.fingerprint` → fingerprint estável derivado da `idempotency_key` (SHA-256 truncado) para fechar identidade.

---

## Bloco B — Testes

```text
node tests/tef/tef-21-reconciliacao-inexistent.test.js   → 8 ok (pré-execução)
node tests/tef/tef-destaxa-51-23-reconciliacao-matriz.test.js → 12 ok
node tests/tef/tef-14-pendencias-orfas.test.js → 11 ok
```

---

## Bloco C — Execução oficial (concluída)

| Item | Resultado |
|------|-----------|
| Ambiente | Electron CDS (Diego autenticado), API `127.0.0.1:3001` |
| Chamada | `POST /api/tef/transacao/13/reconciliar` via DevTools (Bearer session) |
| Payload | `financialState=INEXISTENT`, `confirmacao_explicita=true`, observação GO |
| HTTP | **200** `sucesso:true` |
| Status TEF-13 | **`nao_realizada`** |
| `financialState` | **`INEXISTENT`** |
| `travaLiberada` | **true** |
| Pendentes | **0** (`bloqueioGlobalAtivo: false`) |
| Venda 83 | preservada (`venda_id=83`; status cancelada) |
| NSU / autorização | null |
| CRT / pagamento | **não** iniciados |

Evidências: `EXEC-RECONCILIAR-TEF13-INEXISTENT.json`, `VERIFY-TEF13-APOS-RECONC.json`.

### Arquivos alterados nesta sprint

- `backend/services/tef/TefManager.js`
- `backend/services/tef/tefPendenciasService.js`
- `backend/services/tef/destaxa/destaxaNativeHostProtocolo.js`
- `backend/services/tef/tefReconciliationEvidence.js`
- `tests/tef/tef-21-reconciliacao-inexistent.test.js`
- `tests/tef/tef-destaxa-51-23-reconciliacao-matriz.test.js`
- `docs/homologacao/tef/SPRINT-TEF-21/*`

---

## Veredito

# LIBERADO PARA NOVA CRT MANUAL

TEF-13 terminal `nao_realizada` (INEXISTENT); exclusividade liberada; venda 83 não reutilizar. Abrir **nova venda** ≠ 83 e iniciar manualmente o teste de R$ 1,00.
