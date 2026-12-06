# TEF-34 — Reconciliar RECUSADO + comprovar Native Host EST

**Data:** 2026-12-01  
**Alvo:** venda **87** / TEF **15** (NSU 2906 · Auth 211139)  
**EST real nesta sprint:** **não executado**  
**CRT / NFC-e / cancelamento:** **não**

---

## 1) Causa do permit EST `CONSUMED` + slot `RECUSADO`

| Campo | Valor |
|-------|-------|
| Quando | `2026-12-01T20:29:04.264Z` |
| Permit | `permit_f50bae621e613e00fcd96ba8` |
| Resultado ledger | `RECUSADO` |
| Mensagem | `EST não concluído — código Destaxa HOST_SECURITY_OPERATION_BLOCKED.` |

### Sequência no observability (`destaxa-nativehost-observability.jsonl`)

1. `STATUS`
2. **`LOAD` ok** (DLL carregada no Native Host — 63 ms)
3. `STATUS`
4. **`permit.consumido`** (fase EST)
5. `SECURITY_BOOTSTRAP`
6. **`fase.recusada`**

**Não há `TX_START` / `nativa.inicio` de TX entre o consumo e a recusa.**  
O cliente Native Host bloqueou em `_sincronizarBootstrapSeguranca` (`permitAuthorized=false` → `HOST_SECURITY_OPERATION_BLOCKED`) **antes** de enviar a operação transacional ao host.

| Chamada | Ocorreu? |
|---------|----------|
| LOAD (biblioteca no host) | sim |
| TX_START / inicia EST na DLL | **não** |
| CRT | **não** |
| Reversão Destaxa / rede | **não** |
| Cancelamento venda/NFC-e | **não** |

Conclusão financeira: **nenhuma reversão ocorreu**. O CRT original (TEF 15 aprovada) permanece.

A mensagem anterior “permit não consumido” referia-se a falhas **antes** do `resolverDriver` com sucesso; após TEF-33 o resolver passou no LOAD e o fluxo consumiu o permit **antes** do bloqueio de segurança — defeito corrigido nesta sprint (ver §4).

---

## 2) Reconciliação administrativa (auditada)

Função: `reconciliarEstRecusadoSemTxFinanceiraTef34`  
Frase: `CONFIRMO RECONCILIACAO TEF34 EST SEM TX FINANCEIRA`  
Evento: `tef34.reconciliacao_admin_est_sem_tx`

| Antes | Depois |
|-------|--------|
| `estado=RECUSADO` | **`PRONTO_REVERSAO`** |
| EST `CONSUMED` / `RECUSADO` | EST **`ISSUED`** (novo `permit_1bd6c4fd950c5be50e3f6bb0`) |
| PAGAMENTO `CONSUMED` | inalterado |

Evidência: `evidencia-reconciliacao-tef34.json`.

---

## 3) Native Host / `dllLoaded` / contrato EST

### O que o runtime comprovou (20:29)

- Bridge/Host: **ok** (utilityProcess + bootstrap)
- **`LOAD` ok** → DLL oficial carregável no processo Electron (`libdll-integracao-tef.dll` x64)
- Contrato wrapper HostBridge (`inicia/continua/finaliza`): montável (`native_host_bridge`)

### Por que o modal ainda pode mostrar `dllLoaded=não`

Após restart, a DLL **não permanece** carregada até um `LOAD`. O diagnóstico TEF-34 no `/estorno/status` passa a tentar **LOAD não financeiro** (`permitirLoadDiagnostico`) e expõe `causaDllLoadedFalse`.

### Limitação oficial (bloqueio real do EST)

`TefManager._criarBootstrapSeguranca` só emite permit de `TX_START` com:

- `_emExecucao.has(transactionId)`
- `nativeHostIntent` com `allowedOperations` contendo `TX_START`
- linha “pendente” no ciclo CRT

O caminho TEF-28 EST via `DestaxaHostBridge` **direto** não registra esse intent. Resultado: **`HOST_SECURITY_OPERATION_BLOCKED` antes da DLL**.

**Componente/API necessário (oficial, não inventado):** executar o ciclo EST sob o mesmo envelope de segurança do CRT (`TefManager` + `_nativeHostIntent.run` + autorização tipada TEF-28 para `TX_START` de operação `EST`), ou endpoint/adapter oficial de cancelamento/EST que já registre intent.  
Não há exports in-process no processo principal; não foi criado wrapper fictício além do proxy HostBridge já alinhado ao CRT.

Diagnóstico agora distingue:

| Campo | Significado |
|-------|-------------|
| `bridgeConectado` | HostBridge/adapter |
| `dllLoaded` | DLL no Native Host |
| `contratoEstDisponivel` | inicia/continua/finaliza montados |
| `segurancaTxStart.autorizavel` | bootstrap autorizaria TX_START |
| `driverProntoParaEst` | **todos** os anteriores |

`bridge=ok` **sozinho não** marca driver pronto.

---

## 4) Correções de código

| Item | Mudança |
|------|---------|
| Ledger | reconciliação admin TEF-34 + rota `POST /homologacao-tef28/reconciliar-est-sem-tx` |
| EST start | **não consome permit** se `segurancaTxStart` bloquear (`TEF28_EST_SEGURANCA_BLOQUEADA`) |
| Diagnóstico | causa `dllLoaded`, host state, contrato, segurança, permit ledger |
| UI | exibe causa dll / contrato / seg. TX_START / host |

---

## 5) Critérios TEF-34

| # | Critério | Status |
|---|----------|--------|
| 1 | Causa do CONSUMED reconciliada | **OK** (pré-DLL / segurança) |
| 2 | Slot não RECUSADO indevidamente | **OK** → `PRONTO_REVERSAO` |
| 3 | DLL carregável no Electron | **OK** (LOAD 20:29); reconfirmar após restart via modal |
| 4 | Contrato EST no HostBridge | **OK** (superfície); **TX_START segurança ainda bloqueada** |
| 5 | Diagnóstico sem mock | **OK** |
| 6 | Nenhum EST real nesta sprint | **OK** |

**Veredito:** ledger e diagnóstico OK; **não** pedir EST ao operador até existir autorização oficial de `TX_START` EST no `TefManager` (limitação §3).  
`driverProntoParaEst` permanece **false** enquanto `segurancaTxStart.autorizavel=false`.

---

## Testes

| Suite | Resultado |
|-------|-----------|
| `tef-34-reconciliacao-est-sem-tx.test.js` | **5 ok** |

Reinicie o Electron para carregar o código TEF-34 antes de abrir o modal (só diagnóstico; sem EST).
