# DESTAXA-TESTES-09 — Primeiro débito real pelo PDV

**Data:** 2026-12-07  
**Autorização PO:** concedida (débito Destaxa, R$ 1,00, 1 operação, canal PDV, COM5)  
**Conclusão:** **DÉBITO PDV NÃO EXECUTADO**  
**Cobrança real:** **Não**  
**NSU / autorização / persistência:** **N/A**

Worktree preservado; banco oficial apenas; sem commit/push/reset; TEF19 **não** classificada como resolvida.

---

## 1. Resultado dos gates

| Gate | Resultado |
| --- | --- |
| 1 Preservação / diagnóstico RO | **APROVADO** |
| 2 PinPad COM4 → **COM5** | **APROVADO** |
| 3 Segurança (pendentes / 01C / TEF19–20) | **APROVADO*** |
| 4 Native Host (`HOST_READY` + `VALIDATED`) | **BLOQUEADO** |
| 5 Permit débito TEF-28 | **BLOQUEADO** |
| 6 Débito PDV R$ 1,00 | **NÃO EXECUTADO** |

\*Pendentes `[]`; TEF20 `nao_realizada`; TEF19 permanece `erro` inconclusiva (sem NSU/auth), fora de `listarTransacoesPendentes`.

**Parada:** Gate 4 (bootstrap Host falhou) e Gate 5 (ledger/permit ausentes) — **sem cobrança**.

---

## 2. Alteração PinPad (autorizada)

| Campo | Antes | Depois |
| --- | --- | --- |
| `tef_pinpads.id` | 1 | 1 |
| `porta_com` | **COM4** | **COM5** |
| `UPDATE` changes | — | **1** |
| Outros pinpads | — | nenhum |

Runtime confirmado antes/depois:

- `SERIALCOMM`: `USBSER000 → COM5`
- `Win32_SerialPort`: COM5 **OK** — PPC-920/930 CDC
- VID/PID: `1753:C902` instância `…&3`

Evidência: `EVIDENCIA-PINPAD-COM5.json`.

---

## 3. Gate de segurança

| Item | Estado |
| --- | --- |
| Pendentes | **[]** |
| `blockedIdentities` (diagnóstico) | **[]** → `VALIDATED` |
| TEF 20 | `nao_realizada` |
| TEF 19 | `erro` / sem NSU/auth — **não** reconciliada |
| Store `.tef-signing-key.v1` | Presente (`electron-safeStorage` v1) |
| Ledger TEF-28 | **Ausente** |

Evidência: `EVIDENCIA-SEGURANCA-RO.json`.

---

## 4. Gate Native Host — **BLOQUEADO**

| Pré-check | Estado |
| --- | --- |
| Client V$Pague | **UP** (PID 5676) |
| `.conf` Destaxa | **Presente** |
| CDS/Electron | **UP** (API `127.0.0.1:3001`, HTTP 401 sem token = backend vivo) |
| Host READY ao vivo | **Não** |

Último ciclo observability (`destaxa-nativehost-observability.jsonl`):

| UTC | Evento |
| --- | --- |
| 14:56:09 | `HOST_READY` (pid Host **15328**) |
| 14:56:19 | kill — motivo **`bootstrap de segurança falhou`** → `CRASHED` |

Não há sessão Host viva com `securityState=VALIDATED` nem claims capturáveis nesta sprint.  
PID 15328 **não** está em execução.

**Gate 4 falhou → cobrança PDV não iniciada.**

---

## 5. Gate permit débito — **BLOQUEADO**

| Item | Estado |
| --- | --- |
| `destaxa-homologacao-tef28.json` | **Ausente** |
| Slot / lease / permit ISSUED débito | **Não verificável** |
| Emissão oficial via API | Requer autenticação (`401 Acesso negado`); **não** fabricado no banco |
| Ampliação allowlist global | **Não** |

**Gate 5 falhou → cobrança PDV não iniciada.**

---

## 6. Teste PDV — **NÃO EXECUTADO**

| Pergunta | Resposta |
| --- | --- |
| Venda PDV iniciada? | **Não** |
| Comunicação PinPad COM5 exercitada? | **Não** (proibido sem Host/permit) |
| Cobrança real? | **Não** |
| Retorno financeiro / NSU / auth | **N/A** |
| Comprovantes / `finaliza(0)` | **N/A** |
| PIX / crédito / 2ª tentativa / estorno | **Não** |

---

## 7. Restrições respeitadas

- Uma operação máxima — **zero** realizadas.  
- Só débito no escopo autorizado — sem PIX/crédito.  
- Sem mock financeiro.  
- Sem banco temporário / sem alteração histórica TEF (exceto PinPad id=1 COM5).  
- Sem enfraquecer recovery/bootstrap.  
- Worktree preservado.

---

## 8. Bloqueios a resolver (PO / operação)

1. **Native Host:** diagnosticar e corrigir falha de bootstrap pós-`HOST_READY` (último motivo: *bootstrap de segurança falhou* em 14:56Z) até obter `VALIDATED` + `blockedIdentities=[]` estáveis.  
2. **Permit débito:** ativar sessão TEF-28 pelo fluxo oficial autenticado (slot/lease/permit ISSUED tipado R$ 1,00) — sem fabricar JSON no disco.  
3. Só então repetir o débito **único** pelo PDV com COM5.

---

## 9. Artefatos

| Arquivo | Conteúdo |
| --- | --- |
| `EVIDENCIA-PINPAD-COM5.json` | COM4→COM5 |
| `EVIDENCIA-SEGURANCA-RO.json` | Pendentes / TEF19–20 / key store |
| `EVIDENCIA-HOST-PERMIT.json` | Host crash + ledger ausente |
| `aplicar-pinpad-com5.js` / `coletar-seguranca-ro.js` | Scripts desta sprint |
| Este relatório | Síntese |

**Fim DESTAXA-TESTES-09 — débito PDV não executado (Host + permit bloqueados).**
