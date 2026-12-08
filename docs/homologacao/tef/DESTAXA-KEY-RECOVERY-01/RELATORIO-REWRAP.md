# DESTAXA-KEY-RECOVERY-01 — Rewrap controlado da chave TEF

**Data:** 2026-12-07  
**Estação:** Windows user `User`  
**Fingerprint histórico alvo:** `1c6d56245ac4e501`  
**Store oficial:** `C:\ProgramData\MercantilFiscal\dados\.tef-signing-key.v1`  
**Classificação:** **BLOQUEADO**

Nenhum rewrap foi executado. Nenhuma chave nova foi gerada. Store original **não** alterado. Sem permits, PDV, cobrança, commit/push/reset.

---

## 1. Diagnóstico inicial

| Origem avaliada | Disponível? | Resultado |
| --- | --- | --- |
| Sessão Windows histórica `cicer` (`...\cicer\...\cds-sistemas-erp\Local State`) | **Não** | Path ausente |
| Projeto legado `C:\CDS-SISTEMAS-MULT-CAIXAS C-INTLIGENTE` | **Não** | Path ausente |
| Perfil ERP atual (`cds-sistemas-erp`, marcador `FIRST_INSTALL`) | Sim | `safeStorage` roundtrip OK; decrypt do store oficial **FALHOU** (`TEF_CHAVE_DESCRIPTOGRAFIA_FALHOU`) |
| Custódia em `process.env.TEF_ENCRYPTION_KEY` | **Não** | Ausente |
| Custódia em arquivos de homolog (`.env` / vault / key / hex) | **Não** | 0 arquivos |
| Agent stores (pessoal / sprint) | **Não** | Sem referência a segredo ou custódia |
| Quarentena `dados-MERCANTIL MENEZES\...\.tef-signing-key.v1` | Arquivo existe | Ciphertext **distinto**; sem contexto DPAPI capaz de abri-lo → **não** é custódia do segredo |
| Local State MRT sealed (`26052081…`) | — | **Não reexecutado** (já reprovado em DESTAXA-TESTES-10; sem nova evidência) |

Conclusão do diagnóstico: **não** existe sessão histórica utilizável nesta máquina nem custódia controlada do segredo original verificável no ambiente atual.

Artefato: `EVIDENCIA-ORIGENS.json`.

---

## 2. Condição para rewrap

| Critério | Estado |
| --- | --- |
| Sessão histórica autorizada capaz de descriptografar o store | **Ausente** |
| Custódia controlada do segredo original | **Ausente** |
| Rewrap autorizado a prosseguir | **Não** |

**Parada obrigatória aplicada:** sem origem legítima, recuperação **não** foi improvisada.

---

## 3. Rewrap

| Etapa | Resultado |
| --- | --- |
| Backup do store original | **Não aplicável** (rewrap não iniciado) |
| Decrypt no contexto autorizado | **Não executado** |
| Recriptografia no `safeStorage` ERP atual | **Não executado** |
| Gravação atômica do novo store | **Não executado** |
| Store oficial após a sprint | **Inalterado** (mtime 2026-11-06; meta `fileSha256Prefix=875ecf8addf7a0ad`) |

---

## 4. Fingerprint / validação

| Item | Resultado |
| --- | --- |
| Fingerprint antes (histórico documentado MRT-50.58/59) | `1c6d56245ac4e501` (referência) |
| Fingerprint depois | **N/A** — rewrap não ocorreu |
| Identidade chave antes/depois | **Não comprovável** sem origem |
| Decrypt do (novo) store no Electron atual | **N/A** |
| Reinicialização Electron validada | **Não** (sem rewrap; sem restart desta sprint) |
| Provisionamento `TEF_ENCRYPTION_KEY` | Continua **indisponível** no perfil atual |
| `obterChavePublica()` | **Indisponível** sem segredo |
| Bootstrap de segurança | **Não revalidado ao vivo** nesta sprint (sem chave) |
| Recovery 01C / `blockedIdentities` | **Não alterados** |
| Operação financeira | **Nenhuma** |

---

## 5. Estado do bootstrap (pós-diagnóstico)

Sem mudança operacional em relação a DESTAXA-TESTES-10:

- Host **não** alcança `securityState=VALIDATED` sem chave.  
- Client agora recusa spawn sem chave pública (correção TESTES-10) — fail-closed preservado.  
- Esta sprint **não** iniciou Native Host, permits nem PDV.

---

## 6. Restrições respeitadas

- Sem geração de chave nova.  
- Sem apagar/substituir store original.  
- Sem contorno de DPAPI/OSCrypt.  
- Sem cópia de material de outro perfil.  
- Sem alteração de recovery / 01C / blockedIdentities.  
- Sem permits / PDV / débito / crédito / PIX / cancelamento / estorno.  
- Sem banco temporário.  
- Worktree preservado; sem commit, push ou reset.  
- Sem exposição de chave, plaintext ou ciphertext completo em logs/relatório.

---

## 7. Pendências para o PO

1. Disponibilizar **origem legítima** da mesma `TEF_ENCRYPTION_KEY` histórica, por uma das vias:  
   - sessão Windows do titular histórico capaz de abrir o store; **ou**  
   - custódia controlada do segredo original (fingerprint esperado `1c6d56245ac4e501`).  
2. Com a origem presente, autorizar nova execução de **DESTAXA-KEY-RECOVERY-01** (rewrap + validação de restart).  
3. Só após aceite do rewrap: retomar Host `VALIDATED` e, em sprint própria, permits/PDV.

**Decisão desta sprint:** **BLOQUEADO** — aguardar decisão/custódia do PO.

---

## 8. Critérios de aceite

| # | Critério | Status |
| --- | ---: | --- |
| 1 | Origem legítima da chave documentada | **FALHOU** (ausente) |
| 2 | Fingerprint antes/depois idêntico | **NÃO APLICÁVEL** |
| 3 | Novo store descriptografável pelo Electron atual | **NÃO APLICÁVEL** |
| 4 | Reinicialização validada | **NÃO APLICÁVEL** |
| 5 | Chave pública disponível | **FALHOU** |
| 6 | Nenhum segredo exposto | **OK** |
| 7 | Nenhuma operação financeira | **OK** |

**Fim DESTAXA-KEY-RECOVERY-01 — BLOQUEADO por ausência de origem legítima da chave.**
