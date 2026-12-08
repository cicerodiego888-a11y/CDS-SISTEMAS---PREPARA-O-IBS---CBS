# DESTAXA-BACKUP-02 — Comparação dos stores históricos

**Data:** 2026-12-07  
**Tipo:** somente leitura (metadados / SHA-256 / formato)  
**Escopo:** `C:\ProgramData\MercantilFiscal\dados` e cópias correlatas  
**Descriptografia:** **não** executada  
**Host / PDV / permits / cobrança / escrita:** **não**

---

## 1. Achado de caminho

| Caminho pedido | Resultado |
| --- | --- |
| `...\MercantilFiscal\dados-BC\` | **Ausente** |
| Candidato homônimo encontrado | `C:\ProgramData\MercantilFiscal\dados-bc stire novo\` |

Toda a comparação “BC” abaixo usa **`dados-bc stire novo`**, preservado integralmente (sem cópia para o oficial).

---

## 2. Inventário e hashes

### 2.1 `.tef-signing-key.v1`

| Local | Existe | Tamanho | mtime (UTC) | SHA-256 |
| --- | --- | ---: | --- | --- |
| `dados\.tef-signing-key.v1` (**oficial**) | Sim | 191 B | 2026-11-13T16:01:04Z | `ceb5fe40fb4ae1647d1c6f5b24c1bf8958a68401fef1d5a8ad9fe0618588c8d6` |
| `dados-bc stire novo\.tef-signing-key.v1` | Sim | 191 B | 2026-11-06T04:45:58Z | `875ecf8addf7a0addcca778a7fadc157a275d8f81c66b68805a2dced95459167` |

**Mesmo arquivo?** **Não** (`mesmoArquivo=false`).

Observação de continuidade: em DESTAXA-KEY-RECOVERY-01 o store oficial foi medido com prefixo SHA `875ecf8addf7a0ad` e mtime alinhado a **2026-11-06**. Esse fingerprint bate com o arquivo agora em **`dados-bc stire novo`**, não com o oficial atual (`ceb5fe40…` / 13-nov).

### 2.2 `mbc-secret-store.key`

| Local | Existe | Tamanho | mtime (UTC) | SHA-256 |
| --- | --- | ---: | --- | --- |
| `dados\mbc-secret-store.key` | Sim | 64 B | 2026-11-14T00:16:06Z | `cfb5063ebab4414b87d960fc41b321effe0658b301cc7ca8c3caa83c0f38d1b0` |
| `dados-bc stire novo\mbc-secret-store.key` | Sim | 64 B | 2026-10-20T00:51:10Z | `e493d0abd41f2c44a52a822d20ef149b98395b9c06ab2c247fa7d222f0473e2a` |

**Mesmo arquivo?** **Não**.

---

## 3. Formato (sem imprimir conteúdo)

### `.tef-signing-key.v1` (oficial e BC)

| Campo | Oficial | BC (`dados-bc stire novo`) |
| --- | --- | --- |
| JSON | Sim | Sim |
| Chaves | `algoritmo`, `ciphertext`, `versao` | Idem |
| `versao` | 1 | 1 |
| `algoritmo` | `electron-safeStorage` | `electron-safeStorage` |
| `ciphertext` length | 128 | 128 |
| ciphertext base64-like | Sim | Sim |

Contrato idêntico ao provisioner TEF (`tefSigningKeyProvisioner.js` / `KEY_FILENAME=.tef-signing-key.v1`). Ciphertexts **diferentes** (hashes de arquivo distintos).

### `mbc-secret-store.key`

| Campo | Oficial `dados` | BC |
| --- | --- | --- |
| JSON | Não | Não |
| ASCII imprimível | Sim | Sim |
| Formato aparente | 64 chars hex ASCII | 64 chars hex ASCII |
| Nulos UTF-8 | Não | Não |

Nenhum campo `algoritmo`/`ciphertext`/`versao` — **não** é o store `electron-safeStorage` v1 do TEF.

---

## 4. Finalidade no código CDS

| Arquivo | Referência no repositório | Conclusão |
| --- | --- | --- |
| `.tef-signing-key.v1` | `backend/services/tef/tefSigningKeyProvisioner.js` — store oficial da `TEF_ENCRYPTION_KEY` via Electron `safeStorage` | **Chave TEF / assinatura-reconciliação** |
| `mbc-secret-store.key` | **Nenhuma** referência em `backend/**/*.js` (grep `mbc-secret`, `secret-store`, `MBC_`) | **Não** é consumido pelo pipeline TEF atual |
| Documentação prévia | `docs/build/MRT-50.23-COMPATIBILIDADE-CRIPTOGRAFICA-HISTORICA.md` | Já classificava `mbc-secret-store.key` (64 B) como **sem evidência** de ser chave TEF |

Não interpretar o `.key` de 64 hex como `TEF_ENCRYPTION_KEY` sem autorização explícita e prova de vínculo.

---

## 5. Pasta `dados\backups`

| Item | Resultado |
| --- | --- |
| Cópias de `.tef-signing-key.v1` | **Nenhuma** |
| Cópias de `mbc-secret-store.key` | **Nenhuma** |
| Conteúdo observado | Backups `.db` / `.db.gz` PDV e variantes `mercadao*.db` (não inspecionados financeiramente) |

---

## 6. Pasta `dados\config`

| Arquivo | Tamanho | mtime (UTC) | Material Electron / TEF signing? |
| --- | ---: | --- | --- |
| `config-servidor.json` | 38 B | 2026-10-29T20:07:32Z | Não (`modo`, `porta`) |
| `configuracoes.json` | 1625 B | 2026-11-14T00:16:20Z | Sem campos de provisionamento `safeStorage` / `.tef-signing-key`; há nomes de licença/PIX de produto (não store TEF) |

`dados-BC\config` / `dados-bc stire novo\config`: não inventariado como fonte de Local State Electron nesta sprint.

---

## 7. Outras cópias no ProgramData (contexto)

Existem múltiplos `.tef-signing-key.v1` sob pastas `dados-*` de outras lojas (hashes distintos do oficial e do BC). Nenhuma foi promovida. Quarentena Menezes permanece distinta. Esta sprint **não** usa essas cópias.

---

## 8. Recomendação da próxima etapa

1. Tratar **`dados-bc stire novo\.tef-signing-key.v1`** (`875ecf8a…`, mtime 06-nov) como **candidato histórico** ao store órfão medido em KEY-RECOVERY-01 — **não** copiar para `dados` sem sprint autorizada.  
2. Investigar **por que** o oficial atual (`ceb5fe40…`, 13-nov) diverge do fingerprint KEY-RECOVERY (possível substituição/rewrap parcial ou troca de diretório) **antes** de qualquer decrypt.  
3. Manter `mbc-secret-store.key` fora do fluxo TEF até prova de vínculo; se o PO autorizar teste isolado, fazê-lo em sprint própria, sem gravar no store oficial.  
4. Próxima sprint candidata: **decrypt controlado somente leitura** do candidato BC e/ou oficial no perfil Electron autorizado, com fingerprint `1c6d56245ac4e501` como aceite — ainda dependente de origem DPAPI legítima.  
5. Continuar **sem** Host, permits ou cobrança até rewrap validado.

---

## 9. Restrições respeitadas

- Somente leitura; sem descriptografar.  
- Sem sobrescrever/copiar para o store oficial.  
- Sem gerar chave; sem Host/PDV/permits/finance.  
- `dados-bc stire novo` preservado.  
- Sem consulta financeira ao banco.  
- Sem commit/push/reset.

**Fim DESTAXA-BACKUP-02 — comparação concluída; stores TEF oficial ≠ BC; `mbc-secret-store.key` não é store TEF no código CDS.**
