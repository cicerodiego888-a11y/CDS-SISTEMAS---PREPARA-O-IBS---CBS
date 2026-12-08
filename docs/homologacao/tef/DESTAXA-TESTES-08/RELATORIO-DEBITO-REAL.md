# DESTAXA-TESTES-08 — Primeiro débito real Destaxa

**Data:** 2026-12-07  
**Branch:** `main` (worktree preservado; sem commit/push/reset)  
**Banco:** oficial `C:\ProgramData\MercantilFiscal\dados\mercadao.db`  
**Conclusão:** **DÉBITO REAL NÃO EXECUTADO** — parado no **Gate COM4**  
**Cobrança real nesta sprint:** **Não**  
**NSU / autorização / persistência de débito:** **N/A** (0 operações)

---

## 1. Classificação dos gates

| Gate | Resultado |
| --- | --- |
| Diagnóstico inicial (RO) | **APROVADO** |
| **COM4 operacional** | **BLOQUEADO** |
| Segurança (Host / claims) | **NÃO VERIFICÁVEL** (não iniciado) |
| Autorização débito TEF-28 | **NÃO VERIFICÁVEL** (não alcançado; ledger ausente em RO) |
| Cobrança débito R$ 1,00 | **NÃO EXECUTADO** |

---

## 2. Diagnóstico inicial

| Item | Evidência |
| --- | --- |
| Worktree | Alterações locais preservadas (`main`) |
| Banco | Somente oficial; sem temp DB |
| Pendentes | **[]** → `blockedIdentities` diagnóstico **[]** / `VALIDATED` |
| TEF 20 | `nao_realizada` (TESTES-04) |
| TEF 19 | `erro` / pix_tef / venda 105 `cancelada` — **mantida inconclusiva** (sem NSU/auth); não entra na fila `pendente` |
| Aprovados órfãos | **0** |
| Ledger TEF-28 | **Ausente** em disco |
| Client V$Pague | UP (PID 5676) |
| `.conf` Destaxa | Presente |

Evidência: `EVIDENCIA-GATE1-RO.json`.

---

## 3. Gate COM4 — **BLOQUEADO**

| Exigência | Resultado |
| --- | --- |
| COM4 em `SERIALCOMM` | **Não** (só `USBSER000 → COM5`) |
| COM4 em `Win32_SerialPort` | **Não** |
| VID/PID `1753:C902` | **Sim** (instância ativa em COM5) |
| Gertec PPC-920/930 | **Sim** (friendly name COM5) |
| Cadastro `tef_pinpads.id=1` = COM4 | Cadastro aponta **COM4**; runtime ativo é **COM5** |

Instâncias USB:

| Instância | PortName | Em SERIALCOMM |
| --- | --- | --- |
| `…&3` | **COM5** | **Sim** (OK) |
| `…&4` | COM4 | **Não** (residual) |
| `…&2` | COM3 | Não (ConfigFlags 32) |

**Decisão:** COM4 **não** está efetivamente operacional.  
**Ações proibidas respeitadas:** não forçar cadastro, **não** iniciar Host, **não** cobrar.

Evidência: `EVIDENCIA-GATE-COM4.json`.

---

## 4. Gates seguintes — não executados

| Passo | Motivo |
| --- | --- |
| CDS/Electron / chave / Native Host | Gate COM4 falhou |
| Permit débito / ledger TEF-28 | Não alcançado |
| Cobrança real / `finaliza(0)` | **0** cobranças |

---

## 5. Resultado financeiro explícito

| Pergunta | Resposta |
| --- | --- |
| Houve cobrança real? | **Não** |
| Resultado financeiro | **N/A** |
| NSU | **N/A** |
| Código de autorização | **N/A** |
| Persistência de débito | **N/A** |
| PIX / crédito / estorno | **Não executados** |

---

## 6. Restrições respeitadas

- Uma operação máxima autorizada — **zero** realizadas.  
- Sem mock como evidência.  
- Sem banco temporário / sem alteração histórica TEF.  
- Sem enfraquecer recovery/bootstrap.  
- Sem commit/push/reset.  
- TEF19 **não** marcada como resolvida.

---

## 7. Desbloqueio sugerido (PO)

1. Estabilizar USB para **COM4** voltar a `SERIALCOMM` + `Win32_SerialPort` OK, **ou**  
2. Autorizar sprint com a porta **efetivamente ativa** (hoje **COM5**) e cadastro alinhado.  
3. Só então Host → permit débito → uma cobrança R$ 1,00.

---

## 8. Artefatos

| Arquivo | Conteúdo |
| --- | --- |
| `EVIDENCIA-GATE1-RO.json` | TEF / pinpad / TEF19 |
| `EVIDENCIA-GATE-COM4.json` | Enumeração COM |
| `coletar-gate1-ro.js` | Coletor RO |
| Este relatório | Síntese |

**Fim DESTAXA-TESTES-08 — débito real não executado (bloqueio COM4).**
