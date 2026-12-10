# TEF-HML-KEY-03 — Precheck criptográfico isolado

**Data:** 2026-12-09  
**Resultado:** **PRECHECK_CRIPTO_OK**  
**Homologação Destaxa:** **não** aprovada (somente validação da chave vigente)

---

## 1. Hash verificado

| Item | Valor |
|---|---|
| Store | `C:\ProgramData\MercantilFiscal\dados\.tef-signing-key.v1` |
| SHA-256 | `f7565c7feae1254238c8b78fcc2c45656e1b5d122dd1df1badf16b3a1f8b6060` |
| Prefixo documentado | `f7565c7f…` — **OK** |
| Match exato KEY-01/04 | **OK** |

Pré-condição de hash conferida **antes** do decrypt no harness; divergência abortaria o processo.

---

## 2. Fingerprint obtido

| Item | Valor |
|---|---|
| Fingerprint | `abfd6c4be7598aa8` |
| Esperado | `abfd6c4be7598aa8` |
| Match | **true** |
| Método | `sha256-decrypted-key-bytes-truncated-16` |
| Perfil Electron | `C:\Users\User\AppData\Roaming\cds-sistemas-erp` |
| safeStorage | **disponível** |

---

## 3. Assinatura e validação (memória)

| Item | Resultado |
|---|---|
| `obterChavePublica()` | OK (prefixo `MCowBQYDK2VwAyEAhtcMixA/tzucv4GD…`, len 60) |
| Claims | `criarClaimsEvidencia` · `TEF_RECONCILIACAO_LIBERADA` · `INEXISTENT` / `nao_realizada` |
| Assinado | **true** |
| Validado (`validarEvidencia`) | **true** |
| Persistido em banco/arquivo | **false** |

---

## 4. Encerramento

- `encerradoImediatamente: true`
- Exit code Electron harness: **0**
- `TEF_ENCRYPTION_KEY` removida do processo ao final
- Segredo **não** exportado

---

## 5. Componentes operacionais

| Componente | Iniciado? |
|---|---|
| `npm start` | Não |
| `electron-erp.js` / `electron-pdv.js` | Não |
| `backend/server` | Não |
| TefManager | Não |
| NativeHost / V$Pague / DLL | Não |
| Gates / permits / leases / sessões | Não |
| Transações / estornos / vendas | Não |

Execução: apenas  
`node_modules\.bin\electron.cmd docs\homologacao\tef\TEF-HML-KEY-02\precheck-cripto-isolado.js`  
com `TEF_HML_KEY_03_EXECUTE=1`.

---

## 6. Evidência

- `docs/homologacao/tef/TEF-HML-KEY-03/EVIDENCIA-PRECHECK-CRIPTO.json`  
- stdout capturado em `precheck-stdout.json` (mesmo conteúdo sem segredo)

**Fim TEF-HML-KEY-03 — chave vigente validada em isolamento.**
