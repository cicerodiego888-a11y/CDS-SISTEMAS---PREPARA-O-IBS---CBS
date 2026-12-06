# TEF-36 — Correção do bootstrap Native Host no EST

**Data:** 2026-12-01  
**Alvo:** venda **87** / TEF **15**  
**EST / CRT / fiscal reais:** **não executados**  
**Autorização de EST real:** **não concedida** nesta sprint  

---

## 1) Causa raiz

| Item | Valor |
|------|--------|
| Mensagem | `Recuperação/autorização do bootstrap falhou: Assignment to constant variable.` |
| Origem do wrap | `DestaxaNativeHostClient._enviarBootstrapSeguranca` (catch do provedor) |
| Arquivo | `backend/services/tef/TefManager.js` |
| Função | `_criarBootstrapSeguranca` |
| Variável | `linhaAtiva` |

No ramo TEF-35 (EST sobre TEF **aprovada**), a linha não está em `listarTransacoesPendentes`. O código resolve a TEF via `obterTransacaoPorId` e fazia:

```js
const linhaAtiva = /* find em pendências → null */;
// ...
linhaAtiva = linhaEst; // TypeError: Assignment to constant variable
```

O provedor lançava; o cliente marcava bootstrap failed, derrubava o host (`CRASHED` → UI `host: OFFLINE`) e o EST ficava `TEF28_EST_SEGURANCA_BLOQUEADA` **sem** consumir permit e **sem** DLL financeira — comportamento fail-closed correto, porém bloqueado por bug de linguagem.

---

## 2) Correção aplicada

1. `TefManager._criarBootstrapSeguranca`: `const linhaAtiva` → `let linhaAtiva` (reassignment legítima só no ramo EST aprovada).
2. `destaxaEstPdvService.iniciarEstornoHomologacaoTef28`: `sincronizarHostSeguranca === true` força sync de bootstrap mesmo em harness (padrão de teste sem a flag continua sem sync).
3. **Runtime Electron (evidência UI):** histórico abre EST sem `data-tef-id` → diagnóstico chamava envelope com `transactionId` nulo (`transactionId obrigatório para nativeHostIntent`) enquanto o iniciar usava fallback do slot (TEF 15) e retornava `TEF35_TX_START_AUTORIZADO_SEM_EXECUCAO`.
   - `montarStatusEstornoPdvCompleto` resolve TEF via vínculo/slot antes do diagnóstico.
   - `diagnosticarAutorizacaoTxStartEstTef28` falha soft sem id (não lança no envelope).
   - Bootstrap diagnóstico recupera host `CRASHED` via `reiniciar()`.
   - UI usa `tef_transacao_id` resolvido pelo servidor no refresh.

Sem bypass de `_emExecucao`, intent, bootstrap tipado, gate global, flag comercial, ledger financeiro, NFC-e, venda 87 ou TEF 15.

---

## 3) Testes

| Suite | Resultado |
|-------|-----------|
| `tef-36-bootstrap-linha-ativa-const.test.js` | **8 ok** |
| TEF-27 | **10 ok** |
| TEF-28 | **13 ok** |
| TEF-29 | **11 ok** |
| TEF-30 | **9 ok** |
| TEF-31 | **7 ok** |
| TEF-32 | **6 ok** |
| TEF-33 | **6 ok** |
| TEF-34 | **5 ok** |
| TEF-35 | **9 ok** |

Cobertura TEF-36: bootstrap sem `Assignment to constant variable`; bootstrap recusado → permit `ISSUED`; host offline → `TX_START` bloqueado; intent só no envelope; diagnóstico sem DLL/`TX_START`; zero CRT/EST.

---

## 4) Diagnóstico runtime Electron (aprovado)

Evidência na UI (venda **87** / TEF **15**), após os patches TEF-36:

| Campo | Valor |
|--------|--------|
| bridge | ok |
| dllLoaded | sim |
| contrato EST | ok |
| intent | **ok** |
| TX_START | **ok** |
| Bootstrap | `SECURITY_BOOTSTRAP autorizou TX_START EST TEF-28 (sem TX_START/DLL financeira)` |
| Código iniciar (sem GO) | `TEF35_TX_START_AUTORIZADO_SEM_EXECUCAO` |
| DLL / venda cancelada | **NÃO** |
| Permit EST | **ISSUED** / slot `PRONTO_REVERSAO` |

Nota: o rótulo `host: OFFLINE` na mesma tela era **stale** (lido antes do reinício do bootstrap). O diagnóstico agora relê o estado do cliente após o `SECURITY_BOOTSTRAP`.

---

## 5) Confirmações explícitas

| Item | Status |
|------|--------|
| CRT executado | **NÃO** |
| EST financeiro executado | **NÃO** |
| Operação fiscal / NFC-e | **NÃO** |
| Permit EST consumido | **NÃO** (ISSUED) |
| Reconciliação administrativa / novo permit | **NÃO** |
| Commit | **NÃO** |
| Autorização de tentativa financeira | **NÃO** — aguarda GO explícito (`permitirExecucaoEstReal`) |

**Veredito TEF-36:** diagnóstico runtime **aprovado**. Envelope oficial autoriza `TX_START` sem bypass e sem execução financeira. **EST real não autorizado** nesta sprint.
