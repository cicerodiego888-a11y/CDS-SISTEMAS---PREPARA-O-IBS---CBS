# CG-FISCAL-02 — Validação da chave CSC no Electron

**Data:** 2026-12-07  
**Tipo:** auditoria + provas controladas (sem SEFAZ, sem NFC-e, sem escrita no banco oficial)  
**Arquitetura TEF:** **não alterada**  
**Worktree:** preservado  

---

## 1. Veredito por critério

| # | Critério | Classificação |
| ---: | --- | --- |
| 1 | Origem `TEF_ENCRYPTION_KEY` no fluxo oficial Electron → backend | **APROVADO** |
| 2 | Integração com `safeStorage` | **APROVADO** (código + store em disco) |
| 3 | Disponibilidade da chave após init / reinício **ao vivo** | **NÃO VERIFICÁVEL** (CDS/Electron não iniciado nesta sprint) |
| 4 | `cscCrypto.js` usa a mesma chave para gravar e ler | **APROVADO** |
| 5 | Chave ausente/inválida impede gravação sem exposição | **APROVADO** |
| 6 | Legado plaintext restrito + migração GCM em validar/substituir | **APROVADO** |
| 7 | Isolamento homologação × produção | **APROVADO** |
| 8 | Logs / HTTP / erros sem CSC nem material criptográfico | **APROVADO** (código + testes) |

**Síntese:** contrato criptográfico CSC↔Electron está **provado em código e testes**. Sessão Electron real (provisionamento live + reinício de app) permanece **NÃO VERIFICÁVEL** até o Tech Lead autorizar boot controlado.

---

## 2. Rastreamento oficial da chave

```
electron-common.js
  ├─ boot: delete process.env.TEF_ENCRYPTION_KEY   // limpa env herdado
  ├─ configurarPerfilTef (userData / Local State)
  ├─ exigirChaveCriptograficaTef()
  │     └─ provisionarChaveTef({ safeStorage, dbDir })
  │           ├─ lê/grava .tef-signing-key.v1 via safeStorage.encryptString/decryptString
  │           └─ env.TEF_ENCRYPTION_KEY = segredoPersistido  (hex 64)
  └─ iniciarBackendLocal()
        ├─ await exigirChaveCriptograficaTef()
        └─ require('./backend/server')   // mesmo processo Node/Electron
              └─ cscCrypto.obterChaveServidor() lê process.env.TEF_ENCRYPTION_KEY
```

Evidências de código:

| Arquivo | Papel |
| --- | --- |
| `electron-common.js` L38, L64, L368–383, L482–487 | Limpa env; provisiona; só então sobe o backend |
| `backend/services/tef/tefSigningKeyProvisioner.js` | `safeStorage` obrigatório; store `electron-safeStorage` v1; seta `TEF_ENCRYPTION_KEY` |
| `backend/services/fiscal/cscCrypto.js` | Única fonte: `process.env.TEF_ENCRYPTION_KEY` |
| `backend/services/crypto/cryptoService.js` | Mesma variável de ambiente (CBC TEF × GCM CSC) |

Ordem crítica: **chave antes do `server`** — o Express fiscal herda o env já provisionado no processo principal.

---

## 3. `safeStorage` e store em disco (READ-ONLY)

Inspeção metadata-only (sem descriptografar segredo):

| Campo | Valor |
| --- | --- |
| Path | `C:\ProgramData\MercantilFiscal\dados\.tef-signing-key.v1` |
| Existe | **Sim** |
| `algoritmo` | `electron-safeStorage` |
| `versao` | `1` |
| `ciphertext` length | 128 |
| Conteúdo é hex64 plaintext? | **Não** |

Falhas de provisionamento apagam `TEF_ENCRYPTION_KEY` do env (`electron-common.js` / `provisionarChaveTef` catch) — fail-closed alinhado ao CSC.

---

## 4. Provas executadas (sem banco oficial)

Arquivo: `docs/homologacao/fiscal/CG-FISCAL-02/auditar-chave-csc-electron.test.js`  
Store: **Map em memória** (sem SQLite / sem temp `mercadao.db`).

```
node --test docs/homologacao/fiscal/CG-FISCAL-02/auditar-chave-csc-electron.test.js
→ 8 pass / 0 fail
```

| Teste | Resultado |
| --- | --- |
| Mesma `TEF_ENCRYPTION_KEY` para `cryptoService` e `cscCrypto` | pass |
| Re-set env (simula reinício de contexto) + leitura | pass |
| Chave ausente → gravação bloqueada, mensagem sem token | pass |
| Chave inválida / chave dev proibida | pass |
| Chave diferente → decrypt falha (`FISCAL_CSC_DECRYPT_FAILED`) | pass |
| Legado plaintext → GCM na `validarCsc` | pass |
| Homolog ≠ produção + bloqueio token cruzado | pass |
| Status JSON sem CSC / sem chave / sem ciphertext | pass |

Regressão CG-FISCAL-01: **8/8 pass** (reexecutada).

---

## 5. Detalhamento dos critérios 5–8

### 5.1 Ausência / invalidade

- `FISCAL_CSC_CRYPTO_KEY_UNAVAILABLE` / `…_INVALID`  
- `cadastrarOuSubstituirCsc` aborta **antes** de `setConfiguracao`  
- Mensagem de erro **não** inclui o token informado  

### 5.2 Legado plaintext

- `resolverTokenEmClaro` ainda lê plaintext (compatibilidade)  
- `validarCsc` / substituição regrava com `cscgcm1:` (AES-GCM)  
- **Nenhuma** migração rodada no banco oficial nesta sprint  

### 5.3 Isolamento ambientes

- Chaves distintas: `fiscal_token_csc` × `fiscal_token_csc_homologacao`  
- `FISCAL_CSC_TOKEN_CRUZADO` se o token for idêntico ao do outro ambiente  

### 5.4 Exposição

| Canal | Controle |
| --- | --- |
| `GET /api/fiscal/config` | `redigirConfigFiscalParaCliente` remove tokens/senha |
| `GET /api/fiscal/csc/status` | só flags/máscaras/meta |
| `PUT /api/fiscal/config` | rejeita chaves CSC |
| Auditoria | registra ambiente/status, **sem** token |
| `configService` | `console.log` do mapa fiscal **removido** na CG-FISCAL-01 |
| Logs Electron de provisionamento | origem/modo/módulo — **sem** hex da chave |

---

## 6. O que **não** foi feito (restrito)

- Não iniciar CDS/Electron ao vivo  
- Não emitir NFC-e / não falar com SEFAZ  
- Não substituir CSC real do cliente  
- Não migrar tokens no `mercadao.db` oficial  
- Não criar banco temporário  
- Não alterar arquitetura TEF / provisioner  

---

## 7. Pendência para o Tech Lead

Para fechar o critério **3** (disponibilidade pós-init/reinício **ao vivo**):

1. Autorizar um boot ERP Electron controlado.  
2. Confirmar log `[TEF] Chave TEF provisionada…` sem dump de segredo.  
3. Exercitar `GET /api/fiscal/csc/status` → `criptografia.disponivel=true`.  
4. Reiniciar o app e repetir o status (mesma chave via `safeStorage`).  
5. **Sem** gravar CSC real de cliente.

Até lá: critério 3 permanece **NÃO VERIFICÁVEL**; demais critérios **APROVADOS** por código + testes.

---

## 8. Artefatos

| Arquivo | Uso |
| --- | --- |
| `auditar-chave-csc-electron.test.js` | Matriz de prova CG-02 |
| Este relatório | Entrega |
| CG-FISCAL-01 `RELATORIO-TECNICO.md` | Contexto de implementação CSC |

**Parar após a auditoria. Aguardando aprovação do Tech Lead.**
