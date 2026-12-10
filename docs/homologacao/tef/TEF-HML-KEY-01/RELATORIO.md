# TEF-HML-KEY-01 — Auditoria de recuperação e integridade da chave TEF

**Tipo:** auditoria **read-only** (sem recuperação, sem rotação, sem ambiente real)  
**Data:** 2026-12-09  
**Estação:** `DESKTOP-0S2VI75` / usuário Windows `User`  
**Perfil Electron:** `C:\Users\User\AppData\Roaming\cds-sistemas-erp`  
**Homologação Destaxa:** **não** aprovada nesta sprint  

---

## 1. Mecanismo oficial (código)

| Peça | Função |
|---|---|
| `backend/services/tef/tefSigningKeyProvisioner.js` | Store oficial `.tef-signing-key.v1` (`algoritmo=electron-safeStorage`, `versao=1`, `ciphertext` base64); `lerChaveTefPersistida` / `provisionarChaveTef` |
| Electron `safeStorage` (DPAPI/OSCrypt no Windows) | Único caminho oficial de encrypt/decrypt do ciphertext |
| `process.env.TEF_ENCRYPTION_KEY` | Segredo 64 hex injetado **somente** após decrypt do store no boot Electron; alimenta crypto + evidências |
| `backend/services/crypto/cryptoService.js` | AES-256-CBC de payloads TEF; exige `TEF_ENCRYPTION_KEY` |
| `backend/services/tef/tefReconciliationEvidence.js` | Deriva Ed25519 via HMAC-SHA256 do segredo → `obterChavePublica()` / assinar / `validarEvidencia` |
| Fingerprint operacional | `sha256(bytes da chave hex decodificada).slice(0,16)` — método `sha256-decrypted-key-bytes-truncated-16` |

Fluxo: **arquivo store → safeStorage.decryptString → TEF_ENCRYPTION_KEY → cryptoService + obterChavePublica()**.

Não há fallback em texto claro. Ambiente divergente do store → `TEF_CHAVE_AMBIENTE_DIVERGENTE`. Decrypt falho → `TEF_CHAVE_DESCRIPTOGRAFIA_FALHOU`.

---

## 2. Diagnóstico do estado atual (somente leitura)

### 2.1 Stores ativos

| Path | SHA-256 (completo) | SHA16 | Formato |
|---|---|---|---|
| `C:\ProgramData\MercantilFiscal\dados\.tef-signing-key.v1` | `f7565c7feae1254238c8b78fcc2c45656e1b5d122dd1df1badf16b3a1f8b6060` | `f7565c7feae12542` | `electron-safeStorage` v1, 95 bytes ciphertext |
| `C:\ProgramData\MercantilFiscal\dados-bc stire novo\.tef-signing-key.v1` | **idêntico** | `f7565c7feae12542` | idem |

Confere com KEY-RECOVERY-04 (`EVIDENCIA-CHAVE-NOVA.json`) e DESTAXA-REAL-DEBITO-01 `EVIDENCIA-PRECHECK-RO.json` (`keyMatchesRecovery04: true`).

### 2.2 Quarentena / backups legítimos (ciphertext histórico)

| Artefato | SHA16 | Papel |
|---|---|---|
| `dados\_quarentena-tef-chave\.tef-signing-key.v1.*.bak` | `ceb5fe40fb4ae164` | Store oficial **anterior** (órfão) |
| `dados-bc…\_quarentena-tef-chave\.tef-signing-key.v1.*.bak` | `875ecf8addf7a0ad` | Store BC **histórico** (alvo KEY-RECOVERY-03) |
| `docs/.../KEY-RECOVERY-04/backups/*.bak` | mesmos SHA16 | Cópia documental dos órfãos |

Backups **existem e são compatíveis em formato**, mas são **ciphertext DPAPI de outro perfil/conta** — não abrem no `safeStorage` do `User` atual (provado em KEY-RECOVERY-03).

### 2.3 `TEF_ENCRYPTION_KEY`

| Contexto | Estado |
|---|---|
| Shell desta auditoria | **não definida** (`ENV_TEF_ENCRYPTION_KEY_SET=False`) |
| Contrato runtime | Só deve existir **após** `lerChaveTefPersistida` no boot Electron |
| Alteração nesta sprint | **Nenhuma** |

### 2.4 DPAPI / OSCrypt / perfil

- `userData` Electron presente; `Local State` presente.
- Titular histórico `cicer`: **ausente** do SAM (KEY-RECOVERY-02/03) → OSCrypt da chave antiga inacessível (`NTE_BAD_KEY_STATE`).
- Store ativo atual foi gerado no `safeStorage` do perfil `User` / `cds-sistemas-erp` (KEY-RECOVERY-04).

### 2.5 Fingerprints

| ID | Fingerprint | Disponibilidade |
|---|---|---|
| **Histórica** | `1c6d56245ac4e501` | **Indisponível** — ciphertext órfão preservado; decrypt/rewrap falhou; SSD/conta perdidos |
| **Atual (pós KEY-RECOVERY-04)** | `abfd6c4be7598aa8` | **Disponível** via store ativo SHA `f7565c7f…` (evidência oficial de criação + decryptOk na geração) |

Nesta sprint **não** foi feito novo decrypt Electron (evitar iniciar ambiente real / alterar env). A correspondência store→fingerprint atual apoia-se na cadeia documental KEY-RECOVERY-04 + identidade binária do arquivo ainda intacta.

### 2.6 `obterChavePublica` / validação de evidências

- Pública Ed25519 é função determinística do segredo (`derivarChavePrivada` → SPKI base64).
- Evidências assinadas com `1c6d…` **não** validam com a pública derivada de `abfd…`.
- Evidências pós-KEY-RECOVERY-04 (ex.: NFC-e 12 / testes com `chaveFp: abfd6c4be7598aa8`) alinham-se à chave **nova**.
- Ciphertexts de payload AES gerados com a chave antiga permanecem **indecifráveis** com a nova (já tratado operacionalmente em DESTAXA-TESTES-11 como `PAYLOAD_INDECIFRAVEL` / descarte controlado).

---

## 3. Integridade e continuidade

| Pergunta | Resposta |
|---|---|
| Qual chave está efetivamente disponível? | A **nova** (`abfd6c4be7598aa8`), store `f7565c7f…` |
| A chave antiga pode ser recuperada? | **Não**, com o material desta estação |
| Evidências antigas continuam verificáveis? | **Somente** se a chave antiga for recuperada no futuro; **hoje: não** com a chave ativa |
| Risco de perda de continuidade? | **Já materializado** na rotação KEY-RECOVERY-04 (autorizada PO) — cadeia antiga vs nova é **descontínua** |
| Rewrap sem invalidar evidências? | Rewrap do ciphertext **antigo** → perfil `User`: **impossível** sem segredo/`cicer`. Rewrap da chave **nova** entre diretórios `dados`/`dados-bc`: já feito e idêntico — **não** restaura evidências antigas |

**Regra:** não declarar evidência antiga válida usando a chave nova.

---

## 4. Possibilidade de recuperação

### Chave antiga (`1c6d56245ac4e501`)

**Impossibilidade técnica nesta estação**, salvo entrega futura de:

1. custódia do segredo 64-hex com fingerprint `1c6d56245ac4e501`, **ou**
2. sessão Windows do titular histórico com DPAPI intacto capaz de abrir store `875ecf8a…` / `ceb5fe40…`.

Sem isso, **não executar rewrap** do material órfão.

### Chave atual (`abfd6c4be7598aa8`)

Já provisionada e gravada. Recuperação = boot Electron oficial com `lerChaveTefPersistida` (fora do escopo desta sprint).

---

## 5. Plano seguro (não executado)

### 5.A — Se o PO entregar material da chave antiga

1. Harness de **probe-only** (KEY-RECOVERY-03 `probe-decrypt-rewrap.js` modo leitura): decrypt → fingerprint **obrigatório** `1c6d56245ac4e501`.
2. Backup adicional dos stores ativos e órfãos (hash documentado).
3. Decisão PO explícita: (i) arquivo/custódia só para **validar** evidências históricas offline, **ou** (ii) rewrap controlado — **sabendo** que coexistência de duas identidades exige política de dual-key / arquivo de evidências, não “substituição silenciosa”.
4. **Não** sobrescrever store ativo `f7565c7f…` sem autorização e janela de manutenção.
5. Evidências novas continuam assinadas só com a chave ativa documentada.

### 5.B — Rotação / operação sob chave atual (cenário vigente)

1. Tratar `abfd6c4be7598aa8` como **identidade TEF vigente**.
2. Preservar para sempre: quarantena `ceb5fe40…` / `875ecf8a…` + backups KEY-RECOVERY-04 + relatórios KEY-RECOVERY-02/03/04.
3. Manter marcação de payloads/evidências pré-rotação como **não verificáveis com a chave vigente**.
4. Qualquer nova rotação futura: autorização PO, backup, fingerprint antes/depois, dual-registro de evidências — **nunca** revalidar o passado com fingerprint novo.
5. Boot/normalização Electron (`npm start` / provisioner) fica para sprint operacional **separada** — não nesta auditoria.

---

## 6. Evidências preservadas (não apagadas)

- Stores ativos `dados` + `dados-bc` (SHA `f7565c7f…`)
- Quarentena ProgramData (`ceb5fe40…`, `875ecf8a…`)
- `docs/homologacao/tef/KEY-RECOVERY-04/backups/`
- Relatórios/JSON: KEY-RECOVERY-02/03/04, DESTAXA-TESTES-11/12, DESTAXA-REAL-DEBITO-01 precheck

---

## 7. Confirmações desta sprint

| Item | Status |
|---|---|
| Criar / substituir / rotacionar chave | **Não** |
| Sobrescrever ciphertext / `.tef-signing-key.v1` | **Não** |
| Alterar `TEF_ENCRYPTION_KEY` | **Não** |
| NativeHost / DLL / Client / gates / permits / sessões | **Não** |
| Operações financeiras | **Não** |
| Banco oficial / migrations | **Não** |
| Commit / push / reset | **Não** |
| Worktree preservada | **Sim** |

---

## 8. Conclusão (critério de aceite)

Diagnóstico **conclusivo**:

- Chave **efetiva** = pós KEY-RECOVERY-04, fingerprint **`abfd6c4be7598aa8`**, store **`f7565c7f…`**.
- Chave **antiga** `1c6d56245ac4e501` = **irrecuperável** com o material atual; ciphertext histórico **preservado**.
- Continuidade criptográfica antiga/nova = **quebrada** (esperado pós-rotação); evidências antigas **não** devem ser declaradas válidas com a chave nova.
- Plano de recuperação antiga e de operação sob chave vigente = **documentado, não executado**.

**Fim TEF-HML-KEY-01 — auditoria apenas.**
