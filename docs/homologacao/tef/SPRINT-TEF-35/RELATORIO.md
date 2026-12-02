# TEF-35 — Envelope oficial TX_START para EST TEF-28

**Data:** 2026-12-01  
**Alvo:** venda **87** / TEF **15**  
**EST real:** **não executado**  
**CRT / NFC-e / flag comercial:** inalterados  

---

## 1) Auditoria do CRT (envelope)

No `TefManager.autorizar`:

1. Persistência da TEF (`pendente`)  
2. `_emExecucao.add(transactionId)`  
3. `_nativeHostIntent.run({ transactionId, allowedOperations: [TX_START, TX_CONTINUE, TX_FINALIZE] }, …)`  
4. Adapter chama HostBridge → cliente sincroniza `SECURITY_BOOTSTRAP` → host exige permit one-shot  
5. Só então `TX_START` é despachado  

`cancelarPagamento` do adapter **não** usa esse envelope e **não** executa EST Destaxa (política TEF-17).

---

## 2) API oficial introduzida

| API | Papel |
|-----|--------|
| `tefNativeHostIntentEst.js` | Intent tipado `purpose=TEF28_EST` + avaliação pura |
| `TefManager.runWithNativeHostIntent` | Envelope genérico `_emExecucao` + ALS |
| `TefManager.executarNoEnvelopeEstHomologacaoTef28` | Envelope EST homologação |
| `TefManager.diagnosticarAutorizacaoTxStartEstTef28` | Prova autorização (opcional `SECURITY_BOOTSTRAP`, sem TX_START/DLL) |
| Bootstrap `_criarBootstrapSeguranca` | Aceita TEF **aprovada** quando intent `TEF28_EST` está ativo |

Não há bypass de gate global, export inventado nem DLL fora do Native Host.

---

## 3) Ciclo do permit (corrigido)

1. Elegibilidade TEF-28 + confirmação manual  
2. Resolver driver (LOAD/STATUS — não financeiro)  
3. **Entrar no envelope** TefManager  
4. Diagnosticar autorização TX_START  
5. Se bloqueado → **permit intacto**  
6. Se autorizado nesta sprint → retorna `TEF35_TX_START_AUTORIZADO_SEM_EXECUCAO` **sem consumir permit e sem EST**  
7. Consumo + `executarCicloEst` só com `permitirExecucaoEstReal=true` (GO futuro)

---

## 4) Diagnóstico (campos separados)

- HostBridge conectado  
- DLL carregada  
- Contrato EST disponível  
- Contexto TefManager registrado  
- Intent autorizado  
- TX_START autorizado  
- `driverProntoParaEst` = todos acima  

Rota: `GET /api/tef/homologacao-tef28/driver-est/diagnostico?tef_transacao_id=15&sync_security=1`

---

## 5) Testes

| Suite | Resultado |
|-------|-----------|
| TEF-27 | **10 ok** |
| TEF-28 | **13 ok** |
| TEF-29 | **11 ok** |
| TEF-30 | **9 ok** |
| TEF-31 | **7 ok** |
| TEF-32 | **6 ok** |
| TEF-33 | **6 ok** |
| TEF-34 | **5 ok** |
| TEF-35 | **9 ok** |

Cobertura: sem intent; TEF não aprovada; confirmação manual; envelope autoriza sem consumir permit; diagnóstico sem DLL.

Evidência: `docs/homologacao/tef/SPRINT-TEF-35/evidencia-diagnostico-tef35.json`

---

## 6) Ledger oficial (pós TEF-34)

- Slot `TEF27-DEBITO`: **PRONTO_REVERSAO** / venda **87** / TEF **15**
- Permit EST: `permit_1bd6c4fd950c5be50e3f6bb0` — **ISSUED** (não consumido)
- Gates reais / flag comercial: **OFF**

---

## 7) Critério de conclusão

| Critério | Status |
|----------|--------|
| TX_START EST via fluxo oficial TefManager (intent+`_emExecucao`+bootstrap) | **OK** (harness + envelope; código `TEF35_TX_START_AUTORIZADO_SEM_EXECUCAO`) |
| Sem bypass / sem EST real nesta sprint | **OK** |
| Permit não consumido antes da autorização | **OK** |
| Runtime Electron com `SECURITY_BOOTSTRAP` + TEF 15 aprovada e **sem outras pendências** | **Confirmar no app** após restart (`Atualizar diagnóstico` / rota acima) |

**Veredito técnico:** integração de segurança implementada; EST financeiro **aguarda autorização explícita** de sprint (`permitirExecucaoEstReal`).  
Reinicie o Electron, rode o diagnóstico e **não** inicie EST até o GO.
