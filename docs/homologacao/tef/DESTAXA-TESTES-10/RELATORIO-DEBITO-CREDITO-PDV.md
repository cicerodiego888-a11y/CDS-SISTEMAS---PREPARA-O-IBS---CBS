# DESTAXA-TESTES-10 — Recuperação Host + Débito e Crédito real pelo PDV

**Data:** 2026-12-07  
**Provedor:** Destaxa DLL 1.83  
**Canal autorizado:** PDV oficial CDS  
**PinPad:** COM5 (VID/PID `1753:C902`)  
**Autorização PO:** 1 débito + 1 crédito, até R$ 1,00 cada (total máx. R$ 2,00)  
**Banco:** exclusivamente `C:\ProgramData\MercantilFiscal\dados\mercadao.db`

## Veredito

| Modalidade | Classificação |
| --- | --- |
| Native Host (`READY` + `VALIDATED`) | **BLOQUEADO** |
| Débito PDV | **NÃO EXECUTADO** |
| Crédito PDV | **NÃO EXECUTADO** |
| Cobranças reais efetivas | **0** |

Worktree preservado; sem commit/push/reset; sem banco temporário; sem PIX; sem mock financeiro; recovery 01C e gates de segurança **não** enfraquecidos; allowlist global **não** ampliada.

---

## 1. Causa raiz do Native Host (`HOST_READY → bootstrap falhou → CRASHED`)

### 1.1 Condição exata

1. Store `.tef-signing-key.v1` existe (`electron-safeStorage` v1, ciphertextLen=128, mtime 2026-11-06).  
2. No perfil ERP atual (`cds-sistemas-erp`, marcador `FIRST_INSTALL`), `safeStorage` **faz roundtrip** encrypt/decrypt, mas **falha** ao descriptografar o ciphertext do store:  
   `TEF_CHAVE_DESCRIPTOGRAFIA_FALHOU` / *Error while decrypting the ciphertext provided to safeStorage.decryptString.*  
3. Com marcador `FIRST_INSTALL`, o startup Electron **segue sem** `TEF_ENCRYPTION_KEY` (soft-fail).  
4. `TefManager` sobe com `_configuracaoCriptografica.disponivel=false` (sem `obterChavePublica()`).  
5. Host ainda era spawnado → `HOST_READY` → `_criarBootstrapSeguranca` / provider falha → client mata o processo com motivo genérico `bootstrap de segurança falhou`.

Último ciclo observado (jsonl): `2026-12-07T14:56:09Z` `HOST_READY` (pid 15328) → `14:56:19Z` kill → `CRASHED`.

### 1.2 Evidências de chave e descriptografia

| Checagem | Resultado |
| --- | --- |
| Store presente / formato | OK |
| Roundtrip `safeStorage` (perfil ERP atual) | OK |
| Decrypt do store oficial | **FALHOU** |
| Decrypt via Local State MRT sealed (`26052081…`) | **FALHOU** (`NTE_BAD_KEY_STATE` / 0x8009000B no OSCrypt) |
| Roaming histórico `C:\Users\cicer\...` | **Ausente** nesta estação |
| MRT-50.58 | chave `RECOVERED` sob usuário **cicer**, `chaveRecriptografada=false`, fingerprint `1c6d56245ac4e501` |

Conclusão: ciphertext do store ficou **órfão** do contexto DPAPI/OSCrypt do Windows user atual (`User`). Sem o segredo original (ou sessão do titular histórico), **não** há rewrap seguro possível nesta sprint.

Artefato: `EVIDENCIA-CHAVE-ORFA.json`, `EVIDENCIA-PAYLOADS-RO.json`, diagnósticos Electron em `diag-*.js`.

### 1.3 Claims / recovery / TEF19

| Item | Estado |
| --- | --- |
| Pendentes (`status=pendente`) | **[]** |
| TEF 20 | `nao_realizada` / INEXISTENT (TESTES-04) |
| TEF 19 | `erro` / pix_tef / sem NSU-auth — **não** reconciliada; fora de `listarTransacoesPendentes` |
| Ids com `RECONCILIACAO_RESULTADO_TARDIO` | 6, 7, 13 (histórico) |
| Claims ao vivo `VALIDATED` | **Não obtidos** (sem chave → bootstrap não completa) |
| Liberação indevida de identidade inconclusiva | **Não** — fail-closed; nenhuma identidade liberada |

### 1.4 Correção aplicada (somente causa comprovada no client)

Arquivo: `backend/services/tef/destaxa/DestaxaNativeHostClient.js`

1. **Pré-spawn:** se não houver `reconciliationPublicKey`, **não** inicia o Host; registra `host.security.bootstrap.failed` com `TEF_CRIPTOGRAFIA_INDISPONIVEL` (evita `HOST_READY` → kill opaco).  
2. **Pós-ready:** kill/observability passam a incluir a **mensagem detalhada** do bootstrap (não só o motivo genérico).

**Não** feito (preservaria recovery / não contorna gate):

- Gerar nova `TEF_ENCRYPTION_KEY` com evidências históricas presentes.  
- Apagar/substituir store sem rewrap do segredo original.  
- Tratar mock como evidência financeira.  
- Enfraquecer 01C / `blockedIdentities`.

### 1.5 Correção operacional pendente (PO)

Reproteger a **mesma** chave TEF no `safeStorage` do usuário Windows atual (rewrap), a partir de:

- sessão/conta que ainda consiga abrir o ciphertext histórico, **ou**  
- custódia controlada do segredo original (fingerprint histórico `1c6d56245ac4e501`),  

depois reiniciar ERP/PDV e só então repetir Host até `securityState=VALIDATED` com `blockedIdentities` coerente.

---

## 2. PinPad e Client

| Item | Resultado |
| --- | --- |
| `SERIALCOMM` | `USBSER000 → COM5` |
| `Win32_SerialPort` | COM5 **OK** — PPC-920/930 CDC |
| Cadastro `tef_pinpads.id=1` | `porta_com=COM5`, habilitado/ativo |
| V$Pague Client | **UP** (PID 5676) |
| `.conf` Destaxa | **Presente** |
| Comunicação financeira PinPad | **Não exercitada** (Host/permit bloqueados) |

Sem divergência de porta/cadastro — gate PinPad **OK**; cobrança ainda bloqueada pelos gates Host/permit.

---

## 3. Ledger / slot / lease / permits

| Item | Débito | Crédito |
| --- | --- | --- |
| Ledger TEF-28 em disco | **Ausente** | **Ausente** |
| Slot / lease | Não verificável | Não verificável |
| Permit tipado ISSUED | **Não** | **Não** |
| Emissão oficial autenticada | Não fabricada / não inserida no banco | Idem |
| Reuso cruzado débito↔crédito | **Não** | **Não** |

---

## 4. Gate final (antes de operação)

| Gate | Débito | Crédito |
| --- | --- | --- |
| Host READY + claims `VALIDATED` | **FALHOU** | **FALHOU** |
| PinPad COM5 | OK | OK |
| Recovery sem liberação indevida | OK (fail-closed) | OK |
| V$Pague conectado | OK | OK |
| Permit próprio tipado ≤ R$ 1,00 | **FALHOU** | **FALHOU** |
| Slot/lease | **FALHOU** | **FALHOU** |
| Sem operação financeira em andamento | OK | OK |

Cada modalidade permanece com gate próprio; nenhuma usou autorização da outra.

---

## 5. Testes reais PDV

### Operação 1 — Débito

**NÃO EXECUTADA** — parada no gate Host/permit.  
NSU / autorização / comprovante / persistência / `finaliza(0)`: **N/A**.

### Operação 2 — Crédito

**NÃO EXECUTADA** — débito não concluiu; crédito independente também bloqueado pelos mesmos gates Host + ausência de permit de crédito.  
NSU / autorização / comprovante / persistência / `finaliza(0)`: **N/A**.

Quantidade efetiva de cobranças: **0** (≤ limites PO).

---

## 6. Restrições respeitadas

- Máx. 1 débito + 1 crédito reais → **zero** realizados.  
- ≤ R$ 1,00 / operação; total ≤ R$ 2,00.  
- Somente Destaxa; somente canal PDV oficial (não iniciado).  
- Sem PIX, sem estorno/cancelamento, sem retry automático.  
- Sem mock como evidência financeira.  
- Sem banco temporário; histórico TEF não reescrito nesta sprint.  
- Sem commit / push / reset; worktree preservado.

---

## 7. Artefatos

| Arquivo | Conteúdo |
| --- | --- |
| `EVIDENCIA-CHAVE-ORFA.json` | Causa raiz safeStorage / store órfão |
| `EVIDENCIA-PAYLOADS-RO.json` | Payloads/TEF19–20/pinpad (RO) |
| `EVIDENCIA-CHAVE-ETAPA1.json` | Tentativa Local State MRT |
| `EVIDENCIA-CHAVE-PERFIS.json` | Decrypt falhou em erp/default/license |
| `diag-ro-payloads.js` / `diag-bootstrap-electron.js` / `diag-chave-perfis.js` | Diagnósticos |
| `recuperar-chave-etapa1-ler.js` | Tentativa de leitura com Local State sealed (falhou; temp removido) |
| Este relatório | Síntese DESTAXA-TESTES-10 |

---

## 8. Próximo passo autorizado (fora desta sprint se PO preferir nova autorização)

1. Rewrap operacional da chave TEF no usuário Windows atual (sem gerar chave nova se evidências históricas precisam do segredo original).  
2. Reiniciar CDS → confirmar log de provisionamento **sem** dump de segredo → Host `READY` + `VALIDATED`.  
3. Emitir permits TEF-28 tipados (débito e crédito) pelo fluxo oficial.  
4. Executar no máximo 1 débito e 1 crédito de R$ 1,00 pelo PDV, com gates separados.

**Fim DESTAXA-TESTES-10 — Host bloqueado por chave safeStorage órfã; débito e crédito não executados.**
