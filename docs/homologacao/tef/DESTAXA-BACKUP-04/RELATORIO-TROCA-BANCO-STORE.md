# DESTAXA-BACKUP-04 — Rastreamento da troca do banco e store TEF

**Data:** 2026-12-07  
**Tipo:** somente leitura (FS + SQLite `readOnly`)  
**PO:** informou substituição do banco da instalação atual pelo banco do computador antigo  
**Descriptografia / Host / PDV / permits / escrita:** **não**

---

## 1. Veredito em uma linha

O store histórico `875ecf8a…` (fingerprint TEF `1c6d56245ac4e501` na MRT-50.58) **pertence ao mesmo ambiente** do banco de homologação Destaxa (20 TEFs, TEF19/20, PinPad COM5) que hoje está em `dados-bc stire novo`. O diretório oficial `dados` atual carrega **outro** banco + **outro** store — combinação incompatível com a linha MRT/KEY-RECOVERY.

---

## 2. Caminhos e linha do tempo de filesystem

| Diretório | ctime (UTC) | Papel aparente |
| --- | --- | --- |
| `...\MercantilFiscal\dados-bc stire novo` | 2026-12-03T23:51:57Z | Cópia/renomeação do ambiente local de homologação |
| `...\MercantilFiscal\dados` | 2026-12-03T23:52:17Z | Diretório oficial atual (`DB_DIR` padrão) |

`dados-BC` literal continua **ausente** (BACKUP-02).

Padrão de cópia: arquivos dentro de ambos os diretórios têm **ctime ≈ 03/12** e **mtime mais antigo** (Nov) — típico de cópia/renomeação preservando mtime.

### Stores `.tef-signing-key.v1`

| Local | SHA-256 | mtime (UTC) | ctime (UTC) |
| --- | --- | --- | --- |
| `dados\` (oficial agora) | `ceb5fe40fb4ae164…` | 2026-11-13T16:01:04Z | 2026-12-03T23:52:17Z |
| `dados-bc stire novo\` | `875ecf8addf7a0ad…` | 2026-11-06T04:45:58Z | 2026-12-03T23:51:57Z |

### Bancos `mercadao.db`

| Local | Tamanho | SHA-256 | mtime (UTC) |
| --- | ---: | --- | --- |
| `dados\` | 20 398 080 | `40d99145ea7dd6e9…` | 2026-11-30T13:13:04Z |
| `dados-bc stire novo\` | 52 191 232 | `decd94101e6e1bb0…` | 2026-12-07T15:46:57Z (+ WAL/SHM hoje) |

Nenhum backup em `dados\backups` replica o SHA do oficial nem do BC.

---

## 3. Conteúdo TEF (readonly) — prova de identidade do banco

Fonte: `EVIDENCIA-DBS-RO.json` (`DatabaseSync` readOnly).

| Métrica | `dados` (oficial agora) | `dados-bc stire novo` |
| --- | --- | --- |
| `tef_transacoes` | **1** (`pendente`, id=1, 2026-10-30) | **20** (ids 1–20) |
| Status | só pendente | 9 aprovado / 6 negado / 4 nao_realizada / 1 erro |
| TEF 19 / 20 | ausentes | 19=`erro` pix_tef; 20=`nao_realizada` (upd **2026-12-07 14:04:34** = DESTAXA-TESTES-04) |
| `vendas` | 3 | 124 |
| PinPad id=1 | **COM4** | **COM5** (alinhado a DESTAXA-TESTES-09) |

Conclusão: o banco que sustentou DESTAXA-TESTES-01…10 / KEY-RECOVERY **não** é o `mercadao.db` atualmente em `dados`; é o de **`dados-bc stire novo`**.

---

## 4. Qual diretório era o ambiente antigo (MRT)

### MRT-50.58 / 50.59 (usuário Windows `cicer`)

| Artefato | Valor histórico |
| --- | --- |
| Path da chave | `C:\ProgramData\MercantilFiscal\dados\.tef-signing-key.v1` |
| SHA store | `875ECF8ADDF7A0ADDCCA778A7FADC157A275D8F81C66B68805A2DCED95459167` |
| mtime | ≈ 2026-11-06T04:45:56Z |
| Fingerprint chave | `1c6d56245ac4e501` |
| userData | `C:\Users\cicer\AppData\Roaming\cds-sistemas-erp` |
| Local State SHA | `26052081177AE4A83BD43FE0AB2C435330D8A252D03EF7595BD3C66C1AC86040` |
| Recriptografia | **Não** (`chaveRecriptografada=false`) |

Esse SHA/mtime do store MRT-50.58 é **idêntico** ao arquivo que hoje está em **`dados-bc stire novo\.tef-signing-key.v1`**.

### KEY-RECOVERY-01 (usuário `User`, hoje)

| Item | Registro |
| --- | --- |
| Store medido como oficial | prefixo `875ecf8addf7a0ad` (ainda sob path `dados`) |
| Decrypt no perfil ERP atual | **Falhou** (store órfão no OSCrypt `User`) |
| Marcador atual | `FIRST_INSTALL` em `%APPDATA%\cds-sistemas-erp` |
| Local State atual SHA | `091505273D27B03C…` ≠ MRT `26052081…` |

Entre KEY-RECOVERY-01 e esta sprint, o arquivo `875ecf8a…` **deixou** o path `dados` e aparece no BC; `dados` passou a exibir store `ceb5fe40…` e banco de 1 TEF.

---

## 5. Banco antigo e store histórico foram copiados juntos?

| Par | Evidência | Conclusão |
| --- | --- | --- |
| BC: DB 52 MB + store `875ecf8a…` | DB contém TEF19/20 + COM5; store = MRT-50.58 | **Sim — mesmo ambiente de homologação/cicer** |
| Oficial agora: DB 20 MB + store `ceb5fe40…` | DB sem TEF19/20, COM4, 1 pendente | **Par distinto** (provável origem “computador antigo” / outro perfil) |
| `mbc-secret-store.key` | Hashes diferentes nos dois dirs; sem uso no código TEF | Irrelevante para identidade TEF |

Não há indício de que o CDS **gerou** um store novo após a troca de hoje: o store `ceb5fe40…` tem mtime **13/11**, não timestamp de 07/12. O soft-fail FIRST_INSTALL (pré-17H) também **não** grava store novo quando o arquivo já existe e só falha o decrypt.

---

## 6. userData / Electron / Windows

| Época | Usuário OS | userData | Local State | Store em `dados` |
| --- | --- | --- | --- | --- |
| MRT-50.58 (07/11) | `cicer` | `cds-sistemas-erp` (cicer) | `26052081…` | `875ecf8a…` recuperável |
| Pós 03–04/12 | `User` | `cds-sistemas-erp` (User), modo **FIRST_INSTALL** | `09150527…` | `875ecf8a…` órfão (KEY-RECOVERY) |
| Agora (07/12 tarde) | `User` | Idem FIRST_INSTALL | `09150527…` | `ceb5fe40…` (outro ciphertext) + DB trocado |

A mudança de contexto Windows/`userData` explica a órfão DPAPI do store `875ecf8a…`. A **divergência adicional** oficial×BC é a **troca física** banco+store no path `dados` após as medições da manhã.

---

## 7. Hipótese operacional coerente com o relato do PO

1. Ambiente de homologação Destaxa (MRT + TESTES) usava `dados` com store `875ecf8a…` e banco rico (20 TEFs).  
2. Migração para usuário `User` + FIRST_INSTALL (03–04/12) quebrou o decrypt do store sem regenerá-lo.  
3. PO substituiu o banco da instalação atual pelo do computador antigo → o path `dados` passou a refletir o **par** DB pequeno + store `ceb5fe40…`.  
4. O ambiente de homologação (DB 52 MB + store `875ecf8a…` + COM5) foi preservado sob **`dados-bc stire novo`**.

Isso alinha o aviso do PO com as divergências medidas em BACKUP-02/04.

---

## 8. Resposta às perguntas do escopo

| # | Pergunta | Resposta |
| --- | --- | --- |
| 1 | Histórico `dados` vs BC | Dualidade desde ≈03/12; BC = homologação; `dados` atual = outro par pós-troca |
| 2 | Criação/alteração do store | `875ecf8a…` desde 06/11 (MRT); `ceb5fe40…` mtime 13/11; sem geração evidenciada em 07/12 |
| 3 | Diretório do ambiente antigo MRT | Path lógico `dados` na época; bytes do store agora em **BC** |
| 4 | Banco antigo + store histórico juntos? | **Sim** no BC (homologação). O “banco do PC antigo” em `dados` veio com **outro** store |
| 5 | CDS criou store novo após troca? | **Não evidenciado** |
| 6 | Mudança userData/Windows? | **Sim** (`cicer`→`User`, Local State `26052081`→`09150527`, FIRST_INSTALL) |
| 7 | Relação MRT/KEY-RECOVERY | Store MRT = BC; KEY-RECOVERY mediu órfão ainda em `dados` antes da troca de hoje |

---

## 9. Próxima possibilidade legítima de recuperação

1. **Não** tratar o store `ceb5fe40…` em `dados` como a chave MRT `1c6d56245ac4e501` sem prova de fingerprint.  
2. Candidato legítimo ao segredo histórico:  
   `dados-bc stire novo\.tef-signing-key.v1` (`875ecf8a…`), **pareado** ao banco de homologação no mesmo diretório.  
3. Recuperação ainda exige **origem DPAPI/sessão `cicer` ou custódia do segredo** (KEY-RECOVERY-01 permanece válido: User atual não abre o ciphertext).  
4. Decisão PO necessária **antes** de qualquer rewrap/decrypt autorizado:  
   - qual diretório deve ser o `DB_DIR` oficial da homologação;  
   - se o banco BC deve voltar a `dados` **junto** com o store `875ecf8a…` (par inseparável).  
5. Até lá: **não** iniciar Host/PDV/permits; **não** gerar chave nova; preservar BC intacto.

---

## 10. Restrições respeitadas

Somente leitura; sem escrita no banco; stores/banco não alterados; sem decrypt/geração/Host/PDV/permits/finance; worktree preservado.

**Artefatos:** `EVIDENCIA-DBS-RO.json`, `snap-dbs-ro.js`.

**Fim DESTAXA-BACKUP-04 — store histórico e banco de homologação coexistem em `dados-bc stire novo`; `dados` oficial atual é outro par pós-troca.**
