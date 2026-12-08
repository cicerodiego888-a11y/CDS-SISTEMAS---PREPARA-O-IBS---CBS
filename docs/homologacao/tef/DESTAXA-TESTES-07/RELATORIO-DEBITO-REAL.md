# DESTAXA-TESTES-07 — Homologação débito real

**Data:** 2026-12-07  
**Branch:** `main` (worktree preservado; sem reset/checkout/commit/push)  
**Banco:** oficial `C:\ProgramData\MercantilFiscal\dados\mercadao.db`  
**Conclusão:** **DÉBITO REAL NÃO EXECUTADO** — parado no **Gate 2 (COM4)**  
**Cobranças nesta sprint:** **0**  
**PIX / crédito:** não executados

---

## 1. Classificação dos gates

| Gate | Tema | Resultado |
| --- | --- | --- |
| **1** | Preservação / identidades / permits (RO) | **APROVADO*** |
| **2** | PinPad **COM4** operacional + cadastro | **BLOQUEADO** |
| **3** | Chave / Native Host | **NÃO VERIFICÁVEL** (não iniciado) |
| **4** | Permit débito TEF-28 | **BLOQUEADO** (ledger ausente; etapa não alcançada) |
| **5** | Cobrança débito R$ 1,00 | **NÃO EXECUTADO** |

\*Pendentes `[]` → diagnóstico `blockedIdentities=[]` / `VALIDATED`. Ressalva: TEF **19** `erro` sem NSU/auth **não** tratada como reconciliada; não bloqueia a fila clássica.

---

## 2. Passo 1 — Preservação e diagnóstico

| Item | Evidência |
| --- | --- |
| Projeto / branch | Worktree oficial; `main` tracking `origin/main` |
| Worktree | Alterações locais **preservadas** (RTC/PERF/TESTES docs/código) |
| Banco | Somente oficial; **sem** temp DB |
| Pendentes | **0** |
| TEF 20 | `nao_realizada` (TESTES-04) |
| TEF 19 | `erro` / pix_tef / venda 105 `cancelada` — residual documentado |
| Aprovados órfãos | **0** |
| Ledger TEF-28 | **Ausente** (`destaxa-homologacao-tef28.json` = False) |
| Client V$Pague | UP (PID 5676) |
| `.conf` Destaxa | Presente |

Evidência: `EVIDENCIA-GATE1-RO.json`.

**Gate 1:** **APROVADO** (eixo clássico). Sem identidade `pendente` bloqueando. TEF19 permanece ressalva, não inventada como resolvida.

---

## 3. Passo 2 — PinPad COM4 (**BLOQUEADO**)

### 3.1 Runtime Windows

| Porta | `SERIALCOMM` | `Win32_SerialPort` | Instância USB |
| --- | --- | --- | --- |
| **COM5** | **Sim** (`USBSER000`) | **OK** — PPC-920/930 CDC | `VID_1753&PID_C902\…&3` |
| **COM4** | **Não** | Ausente | `…&4` só `PortName` residual (ghost) |
| COM3 | Não | Ausente | ConfigFlags 32 |

**COM4 não está comprovadamente ativa.**

### 3.2 Cadastro CDS

| Campo | Valor |
| --- | --- |
| `tef_pinpads.id` | 1 |
| Modelo | Gertec **PPC930** / `GERTEC_PPC930` |
| `porta_com` **antes desta sprint** | **COM5** (definida em DESTAXA-TESTES-06) |
| `porta_com` **final nesta sprint** | **COM5** (**inalterada**) |
| Alteração nesta sprint | **Nenhuma** (regra: se COM4 inativa, não alterar) |

### 3.3 Decisão Gate 2

Exigência da sprint: cadastro e dispositivo operacional devem corresponder à **COM4**.

| Critério | Status |
| --- | --- |
| COM4 presente e operacional | **Falso** |
| Alinhar cadastro para COM4 | **Não executado** (proibido sob COM4 inativa) |
| Comunicação financeira PinPad | **Não** |

Evidência: `EVIDENCIA-GATE2-COM4.json`.

**Gate 2: BLOQUEADO → interrupção antes de Host e cobrança.**

---

## 4. Passos 3–5 — Não executados

| Passo | Motivo |
| --- | --- |
| 3 CDS/Electron / chave / Host | Gate 2 falhou — não iniciar |
| 4 Permit débito | Não alcançado; ledger TEF-28 já ausente em RO |
| 5 Débito real R$ 1,00 | Gates 2/4 não aprovados — **0** cobranças |

Sem NSU, autorização, comprovantes ou `finaliza(0)` nesta sprint.

---

## 5. Restrições respeitadas

- Uma cobrança máxima autorizada — **zero** realizadas.  
- Só débito no escopo — sem PIX/crédito.  
- Sem mock como evidência real.  
- Sem banco temporário / sem alteração de histórico TEF.  
- Sem enfraquecer gates / sem ampliar allowlist.  
- Worktree preservado; sem commit/push/reset.  
- Cadastro PinPad **não** forçado para COM4.

---

## 6. Próximo desbloqueio (PO / operação)

1. Estabilizar o USB Gertec para que **COM4** volte a ser a porta **OK** em `SERIALCOMM`/`Win32_SerialPort`, **ou**  
2. Emitir nova sprint que autorize homologação com a porta **efetivamente ativa** (hoje **COM5**) e o cadastro correspondente.  
3. Com Gate 2 ok: Gate 3 (Host) → Gate 4 (permit débito TEF-28 ISSUED) → uma cobrança R$ 1,00.

---

## 7. Artefatos

| Arquivo | Conteúdo |
| --- | --- |
| `EVIDENCIA-GATE1-RO.json` | Diagnóstico TEF / pinpad |
| `EVIDENCIA-GATE2-COM4.json` | Enumeração COM + decisão |
| `coletar-gate1-ro.js` | Coletor RO |
| Este relatório | Síntese |

**Fim DESTAXA-TESTES-07 — débito real não executado.**
