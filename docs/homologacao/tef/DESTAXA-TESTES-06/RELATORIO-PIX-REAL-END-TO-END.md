# DESTAXA-TESTES-06 — PIX real end-to-end

**Data:** 2026-12-07  
**Conclusão da sprint:** **PIX REAL NÃO EXECUTADO** — resultado objetivo **BLOQUEADO** (Gate D / D-06)  
**Valor autorizado:** R$ 1,00 · **Cobranças realizadas nesta sprint:** **0**  
**Banco:** oficial `C:\ProgramData\MercantilFiscal\dados\mercadao.db`  
**Homologação completa TEF / débito / crédito:** **não declarada**

---

## 1. Veredito por eixo

| Eixo | Resultado |
| --- | --- |
| Reconciliação de segurança | **APROVADO*** |
| PinPad | **APROVADO** |
| Chave e descriptografia | **BLOQUEADO** |
| Native Host | **BLOQUEADO** |
| Contrato PIX (D-06) | **BLOQUEADO** |
| Permit PIX | **BLOQUEADO** |
| PIX real R$ 1,00 | **NÃO EXECUTADO** |
| Persistência financeira | **NÃO EXECUTADO** |

\*Pendentes clássicos vazios; TEF 20 reconciliada; regressão 01C **5/5 pass**. Ressalva: TEF **19** permanece `erro` sem NSU/auth — **não** tratada como resolvida; não entra em `listarTransacoesPendentes`. Descriptografia de payloads no processo diagnóstico sem Electron = fail-closed (ver §3).

**Motivo de parada antes da cobrança:** Gate **D** — resposta formal Destaxa **D-06 ausente**; contrato PIX DLL 1.83 **não** inventado; permit PIX tipado **não** emitido.

---

## 2. Etapa A — Segurança

### 2.1 Identidades

| ID | Status | Achado |
| ---: | --- | --- |
| **20** | `nao_realizada` | TESTES-04 INEXISTENT; fora de pendentes |
| **19** | `erro` / `pix_tef` / venda **105** `cancelada` | Sem NSU/autorização; logs INICIO→CICLO_CRT→RETORNO→DECISAO_RETRY→MRT06_LEASE; **status `erro` ≠ reconciliada** |
| Pendentes `status='pendente'` | **[]** | Diagnóstico `blockedIdentities=[]` / `VALIDATED` (eixo clássico) |

### 2.2 Caminho recovery → bootstrap

Código inspecionado:

`listarOperacoesExternasParaRecuperacao` → `construirRelatorioOperacoesExternas` → `_recarregarPendenciasImpl` → `_criarBootstrapSeguranca` → `blockedIdentities`.

- Ops externas inconclusivas / inconsistências com `bloqueiaNovasAutorizacoes` entram em `_pendencias` e são projetadas em `linhasParaBloqueio` (01C).  
- Host recusa `TX_START` se `blockedIdentities.size > 0`.  
- Testes: `tests/tef/destaxa-recovery-01c-bootstrap-externas.test.js` — **5 pass / 0 fail** (banco isolado de teste; TEF oficial reconfirmado intacto: 20 linhas, TEF20 `nao_realizada`).

### 2.3 Consulta externas (diagnóstico sem chave Electron)

Sem `TEF_ENCRYPTION_KEY` no processo RO, **todos** os 20 payloads cifrados classificam-se `TEF_EXTERNAL_OPERATION_PAYLOAD_UNREADABLE` → fail-closed (**bloqueariam** bootstrap). Isso **não** é o estado Electron real; confirma o mecanismo. Validação com chave = Gate C (**não executado** após Gate D).

Evidências: `EVIDENCIA-GATE-A-BASE.json`, `EVIDENCIA-GATE-A-EXTERNAS.json`.

**Gate A:** aprovado no eixo clássico + 01C; Host/chave ficam para sprint com D-06.

---

## 3. Etapa B — PinPad (**APROVADO**)

| Item | Valor |
| --- | --- |
| Runtime | Somente **COM5** em `Win32_SerialPort` / `SERIALCOMM` |
| VID/PID | `VID_1753&PID_C902` instância `…&3` |
| Cadastro pré | `tef_pinpads.id=1` `GERTEC_PPC930` **`porta_com=COM4`** |
| Cadastro pós | **`porta_com=COM5`** |
| Alterado em (UTC) | `2026-12-07T14:27:52.580Z` |
| `UPDATE` changes | **1** |
| Outros pinpads | nenhum |

COM3/COM4 residual no Enum USB **não** estão em `SERIALCOMM` — sem ambiguidade da porta operacional. Comunicação com o dispositivo **não** testada (fora do gate B).

Evidência: `EVIDENCIA-GATE-B-PINPAD.json`.

**Gate B:** **APROVADO**.

---

## 4. Etapa C — Chave / Bootstrap (**BLOQUEADO / não executado**)

| Pré-check passivo | Estado |
| --- | --- |
| Client V$Pague | UP (PID 5676, desde 07/12 09:59:59) |
| `.conf` Destaxa 07/12 | PRESENTE (88 754 B, mtime 10:00:04) |
| Store `.tef-signing-key.v1` | PRESENTE (formato `electron-safeStorage` v1) |
| CDS/Electron iniciado nesta sprint | **Não** |
| Native Host / `HOST_READY` / claims | **Não** |
| Descriptografia com chave de produção | **Não** |

**Motivo:** após Gate D **BLOQUEADO**, a sprint **encerra sem cobrança** e **não** inicia Host (evita risco operacional sem caminho PIX autorizado).

**Gate C:** **BLOQUEADO** (não verificado ao vivo).

---

## 5. Etapa D — Contrato e permit PIX (**BLOQUEADO**)

| Requisito | Resultado |
| --- | --- |
| Resposta formal D-06 Destaxa | **AUSENTE** |
| Protocolo de envio arquivado | **AUSENTE** (checklist 51.73 ☐) |
| CNPJ no texto de envio | Placeholder aberto |
| Contrato QR / TXID / 99 / 00 / timeout / consulta / inconclusiva / estorno | **Não confirmado** por escrito para DLL 1.83 |
| Ledger TEF-28 | **Ausente** em disco |
| Permit PIX tipado ISSUED | **Não verificável / não emitido** |
| Ampliação `OPERACOES_REAIS_PERMITIDAS` | **Não** (permanece `['CRT']`) |

Fontes: `SPRINT-51.71/PENDENCIAS-FORMAIS-DESTAXA.md` §4; `MATRIZ-PENDENCIAS.md` D-06 **ABERTO**; `SPRINT-51.73/CHECKLIST-PO.md`; `EVIDENCIA-GATE-D-D06.json`.

**Gate D:** **BLOQUEADO** → **sem cobrança**. Contrato **não** inventado a partir do RTF.

---

## 6. Etapa E — PIX real (**NÃO EXECUTADO**)

Parâmetros autorizados (R$ 1,00 × 1) **não** aplicados. Nenhuma TX_START, QR, `00`, TXID, `finaliza(0)`, débito ou crédito.

---

## 7. Restrições respeitadas

- Banco oficial apenas; sem temp DB para cobrança.  
- Sem mock como evidência de PIX real.  
- Sem segunda cobrança / estorno / cancelamento financeiro.  
- Sem allowlist global ampliada.  
- Sem commit/push/reset.  
- Worktree de produto: sem enfraquecer recovery/bootstrap; único write operacional = **PinPad COM5**.  
- Teste 01C usou isolamento de teste; TEF oficial revalidado (20 txs, logs 292, TEF20 intacta).

---

## 8. O que falta para um próximo PIX real (PO)

1. Enviar/arquivar `PENDENCIAS-FORMAIS-DESTAXA.md` e obter **resposta escrita D-06**.  
2. Anexar a resposta e atualizar matriz D-06 → RESPONDIDO.  
3. Emitir **permit PIX** tipado TEF-28 (uso único, R$ 1,00) sem ampliar allowlist global.  
4. Autorizar Gate C: subir CDS/Electron, validar chave/`HOST_READY`/`VALIDATED`.  
5. Só então repetir Etapa E (uma cobrança).

---

## 9. Artefatos

| Arquivo | Conteúdo |
| --- | --- |
| `EVIDENCIA-GATE-A-BASE.json` | Pendentes, TEF19/20, pinpad pré |
| `EVIDENCIA-GATE-A-EXTERNAS.json` | Relatório externas + fail-closed sem chave |
| `EVIDENCIA-GATE-B-PINPAD.json` | COM4→COM5 |
| `EVIDENCIA-GATE-D-D06.json` | Bloqueio contrato/permit |
| `coletar-gate-a-ro.js` / `…-externas-ro.js` / `aplicar-gate-b-pinpad-com5.js` | Coletores/aplicador desta sprint |
| Este relatório | Síntese |

---

## 10. Aceite

| Critério de aceite PIX REAL APROVADO | Status |
| --- | --- |
| Bootstrap seguro ao vivo | **Não** |
| Native Host operacional | **Não** |
| PinPad alinhado | **Sim** (COM5) |
| Contrato PIX formal | **Não** |
| Permit PIX válido | **Não** |
| Cobrança R$ 1,00 + retorno + persistência | **Não** |

**Sprint encerrada sem PIX real. Aguardando D-06 + autorização PO para retomar Host/cobrança.**
