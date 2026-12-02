# TEF-38 — Verificação final de erros do fluxo EST

**Data:** 2026-12-01  
**Alvo:** venda **87** / TEF **15** / NSU **2906** / auth **211139** / R$ **1,00**  
**EST / CRT / fiscal / Destaxa reversão:** **não executados**  
**Ledger oficial / gates / permit venda 87:** **inalterados**  
**Testes:** mocks + ledger de teste apenas  

---

## 1) Causa raiz — `SdkDetector is not a constructor`

| Item | Detalhe |
|------|---------|
| **Arquivo export** | `backend/services/tef/sdkDetector.js` |
| **Export real** | `module.exports = new SDKDetector()` → **singleton (instância)** |
| **Uso incorreto** | `new SdkDetector()` / `new (require('…/sdkDetector'))()` no fluxo EST |
| **Por que falha** | Em Node, `new` sobre objeto que não é classe/função construtora → `TypeError: … is not a constructor` |
| **Não é** | pacote/versão diferente no Electron; renderer vs main; falha de INIT interrompendo diagnóstico |
| **Correção** | `const detector = ctx.sdkDetector \|\| require('../sdkDetector');` — usar a instância; **nunca** `new` |

Arquivo corrigido: `backend/services/tef/destaxa/destaxaEstPdvService.js` (`garantirInitClientDestaxaParaEst`).

---

## 2) GO ISSUED — formulário de emissão

Quando o ledger reporta GO `ISSUED` (ou `CONSUMED`):

- Botão **Autorizar GO** fica **desabilitado** (“GO ISSUED — emissão bloqueada”).
- Alerta mostra o GO existente (`goId`).
- Painel de frase/confirmação **não abre** no clique.
- Anti double-click: `dataset.emAndamento` em emissão GO e em **Iniciar EST**.
- Slot `CONCLUIDO` → botão EST desabilitado (“EST concluído”).

Arquivo: `frontend/pdv/js/pdvTefEstornoUi.js`.

---

## 3) Ordem validada (mocks)

`LOAD` → `INIT_CLIENT=00` → `ENABLE_REAL` → autorização manual → `TX_START`  
(`SECURITY_BOOTSTRAP` / `txStartAutorizado` **não** é evidência de TX_START financeiro.)

---

## 4) Cenários testados (mocks)

Suite: `tests/tef/tef-38-verificacao-final-est.test.js` — **17 ok, 0 falha(s)**

| # | Cenário | Resultado |
|---|---------|-----------|
| — | SdkDetector singleton / `new` falha | OK |
| 1 | Native Host indisponível / não READY | OK |
| 2 | DLL ausente / inválida | OK |
| 3 | LOAD falha | OK |
| 4 | INIT_CLIENT ≠ 00 | OK |
| 5 | Client já 00 — não repetir INIT | OK |
| 6 | V$PagueClient ausente | OK |
| 7 | GO AUSENTE / ISSUED / CONSUMED / permit expirado / bloqueado | OK |
| 8 | Permit EST ISSUED / CONSUMED / expirado | OK |
| 9 | Falha pré-TX_START — rollback GO/permit | OK |
| 10 | Resultado DESCONHECIDO — bloqueia retry / reconciliação | OK |
| 11 | HTTP 400/500 — UI com código/mensagem reais | OK |
| 12 | Reinício — ledger consistente | OK |
| 13 | Clique duplo / GO_JA_ISSUED | OK |
| 14 | GO ISSUED — UI sem reemissão | OK |
| 15 | EST CONCLUIDO — bloqueia nova reversão | OK |
| — | Ordem LOAD→INIT→ENABLE; SECURITY≠TX | OK |

Suites auxiliares: `tef-38-ui-go-est-real` **10 ok**; `tef-38-init-client-antes-enable-real` **7 ok**.

---

## 5) Arquivos alterados

| Arquivo | Mudança |
|---------|---------|
| `backend/services/tef/destaxa/destaxaEstPdvService.js` | Fix SdkDetector (singleton) |
| `frontend/pdv/js/pdvTefEstornoUi.js` | GO ISSUED UI + anti double-click + EST concluído |
| `tests/tef/tef-38-verificacao-final-est.test.js` | **novo** — cenários 1–15 |
| `tests/tef/tef-38-ui-go-est-real.test.js` | asserção GO ISSUED UI |
| `docs/homologacao/tef/SPRINT-TEF-38/RELATORIO.md` | este relatório |

---

## 6) Veredito

Defeitos comprovados corrigidos: **SdkDetector constructor** e **UI reemissão com GO ISSUED**.  
Sem execução financeira, sem alteração de ledger oficial/gates/permit da venda 87, sem emissão/consumo de GO real nesta verificação.
