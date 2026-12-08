# KEY-RECOVERY-02 — Inventário de custódia (somente leitura)

**Data:** 2026-12-07  
**Estação:** Windows user `User`  
**Fingerprint histórico alvo:** `1c6d56245ac4e501`  
**Store histórico alvo (SHA-256):** `875ecf8addf7a0addcca778a7fadc157a275d8f81c66b68805a2dced95459167`  
**Local State MRT alvo (SHA-256):** `26052081177ae4a83bd43fe0ab2c435330d8a252d03ef7595bd3c66c1ac86040`  
**Classificação:** **BLOQUEADO PARA RECUPERAÇÃO**  
**Decrypt / rewrap / Host / permits / ops financeiras / commit:** **não executados**

---

## 1. Objetivo e limites

Inventariar materiais históricos de custódia e evidenciar correspondência (ou ausência) com a chave MRT/`875ecf8a…`, **sem** descriptografar, rewrap, gerar chave ou alterar arquivos sensíveis.

Artefatos: `EVIDENCIA-INVENTARIO-RAW.json`, `EVIDENCIA-SEALED-LOCALSTATE.json`, `EVIDENCIA-MATRIZ.json`.

---

## 2. Hashes e caminhos confirmados (RO)

| Artefato | Path | SHA-256 | mtime (UTC) |
| --- | --- | --- | --- |
| Store histórico (homolog BC) | `C:\ProgramData\MercantilFiscal\dados-bc stire novo\.tef-signing-key.v1` | `875ecf8addf7a0addcca778a7fadc157a275d8f81c66b68805a2dced95459167` | 2026-11-06T04:45:58Z |
| Store oficial atual | `C:\ProgramData\MercantilFiscal\dados\.tef-signing-key.v1` | `ceb5fe40fb4ae1647d1c6f5b24c1bf8958a68401fef1d5a8ad9fe0618588c8d6` | 2026-11-13T16:01:04Z |
| Local State User (ERP) | `C:\Users\User\AppData\Roaming\cds-sistemas-erp\Local State` | `091505273d27b03cdf7654212ea77a5f42ae02c0329defb7ba721b111cf6204a` | 2026-12-04T00:13:01Z |
| Local State sealed MRT | `docs/homologacao/tef/MRT-50.58-20261107T191330Z/sealed/Local State` | `26052081177ae4a83bd43fe0ab2c435330d8a252d03ef7595bd3c66c1ac86040` | cópia docs |
| Local State cicer `cds-sistemas` | `E:\Users\cicer\AppData\Roaming\cds-sistemas\Local State` | `7a7d5da958ab26f3eae63291a97f6a7924064250fab81c26e3c3cb025764e75a` | 2026-06-15T14:08:53Z |
| Marker FIRST_INSTALL | `...\cds-sistemas-erp\.cds-tef-crypto-context.json` | `c137283e2137d5a3…` | 2026-12-04T00:34:29Z |
| NTUSER cicer (hive) | `E:\Users\cicer\NTUSER.DAT` | `a54f2830076a96a8…` | 2026-12-03T17:20:01Z |

Cópias adicionais do Local State MRT (`26052081…`) existem sob `docs/homologacao/tef/MRT-50.{58,59,65,68,69,74}/…` (mesmo SHA).

---

## 3. Achados principais

### 3.1 Conta e sessão `cicer`

| Check | Resultado |
| --- | --- |
| Conta local SAM `cicer` | **AUSENTE** (`Get-LocalUser` / ProfileList só `User`) |
| `C:\Users\cicer` | **AUSENTE** |
| `E:\Users\cicer` | **ENCONTRADO** (resíduo de home / AppData / `NTUSER.DAT`) |
| `E:\Users\cicer\...\cds-sistemas-erp` | **AUSENTE** |
| Local State MRT vivo sob cicer | **AUSENTE** |

Há material residual em `E:\Users\cicer`, porém **sem** userData ERP histórico e **sem** conta Windows ativa. Isso **não** constitui sessão legítima utilizável neste sprint.

### 3.2 Stores

- Único store com SHA `875ecf8a…`: **`dados-bc stire novo`** (par de homologação).  
- `dados` oficial carrega store **distinto** `ceb5fe40…`.  
- Demais lojas sob `ProgramData\MercantilFiscal\dados-*` têm stores com hashes diferentes (inventário em `EVIDENCIA-INVENTARIO-RAW.json`).  
- Nenhuma cópia constitui **custódia do segredo em claro**.

### 3.3 Local State / OSCrypt

- Sealed MRT `26052081…` **encontrado** nos docs.  
- Usabilidade sob `User` já reprovada em DESTAXA-TESTES-10 (`NTE_BAD_KEY_STATE`) — **não reexecutado**.  
- Local State atual `09150527…` é do perfil FIRST_INSTALL de `User` — **distinto** do MRT.

### 3.4 Custódia controlada do segredo

| Fonte | Status |
| --- | --- |
| `TEF_ENCRYPTION_KEY` (Process/User/Machine) | **AUSENTE** |
| Arquivos `.env` / vault / pem / key sob homolog TEF | **AUSENTE** |
| Agent stores Cursor | **AUSENTE** (sem referência a segredo/custódia) |
| Projeto legado `C:\CDS-SISTEMAS-MULT-CAIXAS C-INTLIGENTE` | **AUSENTE** |

---

## 4. Matriz de evidências

| ID | Item | Status |
| --- | --- | --- |
| conta-windows-cicer | Conta local Windows `cicer` | **AUSENTE** |
| perfil-cicer-C | `C:\Users\cicer` | **AUSENTE** |
| perfil-cicer-E | `E:\Users\cicer` (resíduo) | **ENCONTRADO** |
| userdata-cicer-erp | userData `cds-sistemas-erp` em cicer | **AUSENTE** |
| localstate-cicer-erp-mrt | Local State MRT vivo em cicer | **AUSENTE** |
| localstate-cicer-cds | Local State `cds-sistemas` em E:\cicer | **ENCONTRADO (distinto)** |
| ntuser-cicer | `NTUSER.DAT` cicer | **ENCONTRADO — inutilizável sem conta** |
| localstate-sealed-mrt | Sealed Local State docs (`26052081…`) | **ENCONTRADO** |
| localstate-sealed-usabilidade | Sealed LS como origem sob User | **AUSENTE como origem** |
| localstate-user-atual | Local State ERP User | **ENCONTRADO (distinto)** |
| store-historico-bc | Store `875ecf8a…` | **ENCONTRADO** |
| store-oficial-dados | Store `ceb5fe40…` | **ENCONTRADO (distinto)** |
| correspondencia-store-fingerprint | `875ecf8a` ↔ `1c6d56245ac4e501` | **INCONCLUSIVO sem decrypt** |
| env-TEF_ENCRYPTION_KEY | Custódia env | **AUSENTE** |
| arquivos-custodia | Custódia em arquivo | **AUSENTE** |
| agent-stores | Agent stores | **AUSENTE** |
| projeto-legado / windows.old | Paths legados | **AUSENTE** |

---

## 5. Correspondência chave histórica × custódia

| Hipótese | Evidência | Veredito |
| --- | --- | --- |
| Ciphertext histórico ainda existe | Store BC = SHA MRT/`875ecf8a…` | **Sim (arquivo)** |
| Fingerprint `1c6d56245ac4e501` revalidado agora | Exigiria decrypt — **proibido** | **Inconclusivo** |
| Local State MRT disponível como arquivo | Sealed docs = `26052081…` | **Sim (arquivo)** |
| Local State MRT + DPAPI User abrem o store | TESTES-10: `NTE_BAD_KEY_STATE` | **Não** |
| Sessão `cicer` capaz de abrir o store | Conta SAM ausente; userData ERP ausente | **Não** |
| Segredo plaintext em custódia controlada | Env/arquivos/agent stores | **Não** |

**Conclusão:** há **material cifrado histórico** e **cópias de Local State MRT**, mas **não** há origem legítima verificável do segredo neste ambiente. Recuperação criptográfica permanece bloqueada.

---

## 6. Próxima decisão necessária (PO)

1. **Disponibilizar origem legítima**, por uma das vias:  
   - recriar/ativar sessão Windows do titular histórico com capacidade DPAPI/OSCrypt para o store `875ecf8a…`; **ou**  
   - entregar custódia controlada do segredo original com fingerprint esperado `1c6d56245ac4e501`.  
2. Com a origem presente, **autorizar expressamente** sprint de decrypt/rewrap (ex.: KEY-RECOVERY-03 / retomada KEY-RECOVERY-01).  
3. Só após rewrap aceito: Host `VALIDATED` e, em sprint própria, permits/PDV.

**Esta sprint não autoriza nem executa recuperação criptográfica.**

---

## 7. Restrições respeitadas

Somente leitura · sem decrypt · sem rewrap · sem gerar/substituir chave · sem alterar Local State/banco/WAL/SHM · sem Native Host · sem permits/leases · sem ops financeiras · sem commit/push.

**Fim KEY-RECOVERY-02 — BLOQUEADO PARA RECUPERAÇÃO; aguardar decisão/custódia do PO.**
