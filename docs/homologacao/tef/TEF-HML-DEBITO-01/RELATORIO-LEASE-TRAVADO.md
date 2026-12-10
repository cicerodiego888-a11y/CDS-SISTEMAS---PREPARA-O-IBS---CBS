# TEF-HML-DEBITO-01 — Lease `singleton:instalacao` travado na 2ª cobrança crédito

**Data:** 2026-12-09  
**Sintoma:** `Terminal TEF singleton:instalacao já ocupado (lease lease_631c62b3e8c39967)` + “Resultado desconhecido”  
**Venda afetada:** #68 (R$ 12,37 crédito, `aguardando_pagamento`)  
**Venda OK anterior:** #67 / TEF #37 (R$ 5,99 crédito, `concluida` / `aprovado`)

---

## Causa raiz (banco + logs)

1. TEF #37 adquiriu `lease_631c62b3e8c39967` (15:49:29).
2. CRT retornou **99/OPCAO** → `autorizar()` fechou o HTTP com continuidade e registrou  
   `MRT06_LEASE` → **MARCAR_INCONCLUSIVO** (15:49:38) — lease permanece, sem timeout.
3. PDV concluiu via `/tef/continuar` → **aprovado** (15:49:49); venda #67 quitada.
4. **`continuarAutorizacao` não liberava o lease** após o desfecho final.
5. 2ª cobrança (#68) falhou ao adquirir o singleton Destaxa.

Evidência RO: `EVIDENCIA-LEASE-RO.json`.

---

## Correção aplicada (código)

| Arquivo | Mudança |
|---|---|
| `backend/services/tef/TefManager.js` | Guarda `leaseId` na continuidade 99; em desfecho final do `/continuar`, libera lease (`liberarAposReconciliacao` / `liberar`) |
| `backend/rotas/tef.js` | `POST /api/tef/terminal/liberar-lease-pos-pagamento` — desbloqueio admin com TX+venda confirmadas (sem CRT) |
| `tests/tef/tef-lease-liberacao-pos-continuidade.test.js` | Garante 2ª aquisição após liberação pós-inconclusivo |

**Não** altera `OPERACOES_REAIS_PERMITIDAS`, gates globais, chaves, migrations nem apaga logs.

---

## O que fazer agora (operador)

1. Feche o modal da venda #68 (“Cancelar tentativa” / Fechar).  
2. **Reinicie o CDS/Electron** (o lease preso está na memória do processo atual; o patch só carrega no boot).  
3. Abra **venda nova** de crédito (ou débito) — não reutilize a #68 se estiver suja.  
4. Se ainda aparecer “já ocupado” após o restart com o patch:
   ```http
   POST /api/tef/terminal/liberar-lease-pos-pagamento
   { "lease_id": "lease_631c62b3e8c39967", "tef_transacao_id": 37, "venda_id": 67 }
   ```
   (senha admin / `cancelar_tef`)

---

## Não declarar

Homologação Destaxa **não** concluída por este incidente; apenas desbloqueio + correção preventiva da 2ª cobrança após continuidade 99.
