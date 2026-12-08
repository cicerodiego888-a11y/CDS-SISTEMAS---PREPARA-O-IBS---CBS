# DESTAXA-17H-01 — Auditoria executiva e plano de correção

**Data:** 2026-12-07  
**Prazo PO:** 07/12/2026 17h  
**Projeto:** CDS Sistemas — Destaxa DLL 1.83  
**Banco oficial:** `C:\ProgramData\MercantilFiscal\dados\mercadao.db`  
**Veredito:** **BLOCKED**

Nenhuma cobrança, PIX, débito, crédito, EST, Native Host vivo, permit/ledger fabricado ou operação SEFAZ. Worktree preservado; sem commit/push/reset. Chave histórica **não** regenerada; store `.tef-signing-key.v1` **não** sobrescrito.

---

## 1. Estado real do checkout

Fontes mais recentes (sem repetir testes já aprovados):

| Fonte | Parecer herdado | Delta nesta auditoria |
| --- | --- | --- |
| SPRINT-51.71 | Roteiro 25 testes recuperado; D-02…D-09 **ABERTOS** | Inalterado |
| SPRINT-51.72 | 0/25 prontos para formulário; 7 parciais / 15 bloqueados / 3 não iniciados | Inalterado (código) |
| SPRINT-51.73 | Pacote documental PO; envio D-02…D-09 **sem protocolo** | Inalterado |
| DESTAXA-TESTES-09 | Débito PDV **NÃO EXECUTADO** (Host + permit) | COM5 OK mantém; Host ainda bloqueado |
| DESTAXA-TESTES-10 | Host CRASHED pós-READY; causa: chave órfã; 0 cobranças | Pré-spawn sem chave pública **já no código**; reforçado nesta sprint |
| DESTAXA-KEY-RECOVERY-01 | Rewrap **BLOQUEADO** (sem origem legítima) | Inalterado — **parada obrigatória** |
| DESTAXA-PIX-01 | PIX **BLOCKED** (D-06 + allowlist só CRT) | Inalterado |

### Runtime observado agora (readonly)

| Item | Estado |
| --- | --- |
| Store `.tef-signing-key.v1` | Presente; decrypt no perfil ERP atual **falha** |
| Marcador perfil | `FIRST_INSTALL` |
| `TEF_ENCRYPTION_KEY` no ambiente de diagnóstico | Ausente |
| Ledger TEF-28 | **Ausente** |
| V$Pague Client | **UP** (PID 5676) |
| `*.conf` sob `C:\VBI\V$Pague` | **0** (divergente de TESTES-09 que via `.conf` presente) |
| PinPad cadastro | COM5 (TESTES-09) — não reexercitado financeiramente |
| `OPERACOES_REAIS_PERMITIDAS` | `['CRT']` |

---

## 2. Causas raiz dos bloqueios

| ID | Bloqueio | Causa raiz | Sob controle CDS? |
| --- | --- | --- | --- |
| B1 | Host sem `VALIDATED` | Ciphertext do store amarrado a contexto DPAPI/OSCrypt histórico (`cicer`); usuário atual não descriptografa | **Não** (exige origem/custódia — KEY-RECOVERY) |
| B2 | Soft-fail FIRST_INSTALL mascarava store órfão | `electron-common` tratava `TEF_CHAVE_DESCRIPTOGRAFIA_FALHOU` como soft mesmo com store presente → ERP sobe sem chave | **Sim** — **corrigido** nesta sprint |
| B3 | Kill opaco pós-`HOST_READY` | Spawn sem chave pública → bootstrap falhava | **Sim** — corrigido em TESTES-10 (pré-spawn); regressão 17H-01 |
| B4 | Permits / ledger TEF-28 | Ledger ausente; emissão oficial autenticada não fabricável | Parcial CDS (fluxo existe) + **PO** (sessão autenticada) + **B1** |
| B5 | Crédito / parcelado no caminho real | Gate homologação só débito + valor R$ 1,00 (`destaxaHomologacaoDebitoPolitica` / `DestaxaRealAdapter`) | **PO** (liberar política) — não alterado |
| B6 | PIX DLL | D-06 aberto + allowlist só CRT | **Destaxa** + **PO** |
| B7 | EST / estorno / PRE / captura / multi / CPF / sequencial | D-02…D-09 sem resposta escrita | **Destaxa** + **PO** (envio) |
| B8 | `.conf` Destaxa | Contagem 0 nesta auditoria | **Operação** / ambiente |
| B9 | Cota formulário (5× por modalidade, vias, vídeo) | Evidência operacional insuficiente (só 2 débitos históricos R$ 1,00) | Homologação física + gates |

Recovery 01C / `blockedIdentities` / fail-closed de externas: **preservados**; não enfraquecidos.

---

## 3. Correções realizadas (independentes da chave)

| # | Arquivo | Função / trecho | Causa | Correção |
| ---: | --- | --- | --- | --- |
| 1 | `backend/services/tef/tefSigningKeyProvisioner.js` | `avaliarSoftFailFirstInstallSemTef` (**nova**) | Soft-fail FIRST_INSTALL aplicava-se a decrypt falho mesmo com store presente | Se `storeExiste` e código ∈ {DESCRIPTOGRAFIA, VERIFICACAO, INVALIDA} → **hard-fail** |
| 2 | `electron-common.js` | `prepararChaveCriptograficaTef` (catch) | Soft-continue opaco com store órfão | Usa `avaliarSoftFailFirstInstallSemTef` + checagem de existência do store |
| 3 | `DestaxaNativeHostClient.js` | `_iniciar` pré-spawn + logs bootstrap (TESTES-10, mantido) | Spawn sem `reconciliationPublicKey` | Recusa spawn; evento `host.security.bootstrap.failed` |

**Não alterado (proibido / fora de escopo):** geração de chave nova; overwrite do store; allowlist `OPERACOES_REAIS_PERMITIDAS`; Recovery 01C; ledger/permits fabricados; gates de valor/modalidade sem PO.

---

## 4. Testes executados

| Suíte | Resultado |
| --- | --- |
| `tests/tef/destaxa-17h-01-fail-closed-chave-host.test.js` | **6/6 pass** |
| `tests/tef/hotfix-first-install-contexto-tef.test.js` | **7/7 pass** |
| `tests/tef/mrt-50-17-provisionamento-chave.test.js` | **13/13 pass** |

Nenhum teste financeiro / Host vivo / PDV nesta sprint.

---

## 5. Matriz dos 15 obrigatórios

Legenda: **CODIGO** = caminho no software; **EVID** = evidência operacional do formulário; status herdado de 51.72 atualizado com B1/B8.

| Nº | Nome | Código | Evid. form. | Status 17H-01 | Bloqueio dominante |
| --- | --- | --- | --- | --- | --- |
| 01 | Débito | Parcial (CRT + R$ 1,00) | 2/5 históricas | **BLOQUEADO_CHAVE** / parcial código | B1 + cota física + gate valor |
| 03 | Crédito à vista | Mapper parcial; gate só débito | 0 | **BLOQUEADO_PO** (+ chave) | Política CDS + B1 |
| 04 | Crédito parcelado | Mapper parcial; gate | 0 | **BLOQUEADO_PO** (+ chave) | Política CDS + B1 |
| 05 | PIX | Ciclo 99/00 documentado; allowlist CRT | 0 | **BLOQUEADO_DESTAXA** | D-06 + allowlist |
| 08 | Credenciais cancelamento | Código + testes admin | 0 vídeo | **PARCIAL** | Estorno D-02/03; evidência física |
| 09 | Estorno cartão | EST desligado | 0 | **BLOQUEADO_DESTAXA** | D-02, D-03 |
| 10 | Estorno PIX | Ausente / bloqueado | 0 | **BLOQUEADO_DESTAXA** | D-02, D-03, D-06 |
| 15 | Timeout leitura cartão | Classificação código | 0 | **PARCIAL** | Homologação física (+ B1) |
| 16 | Timeout QR | Dependente PIX | 0 | **BLOQUEADO_DESTAXA** | D-06 |
| 17 | Cancelar QR | Dependente PIX | 0 | **BLOQUEADO_DESTAXA** | D-06 |
| 18 | Falha PinPad | Classificação código | 0 | **PARCIAL** | Física (+ valor roteiro) |
| 19 | Falha Client | Classificação código | 0 | **PARCIAL** | Física (+ B8 conf) |
| 20 | Falha conectividade | Classificação código | 0 | **PARCIAL** | Física |
| 21 | Venda negada | Classificação código | 0 | **PARCIAL** | Física |
| 25 | Desfazimento pós-aprovação | Parcial; `finaliza(9)` ≠ estorno | 0 | **BLOQUEADO_PO** / código | Fluxo pós-comprovante |

**Nenhum obrigatório = APROVADO para formulário.**

---

## 6. Matriz dos 10 opcionais

| Nº | Nome | Status 17H-01 | Bloqueio dominante |
| --- | --- | --- | --- |
| 02 | Débito pré-datado | **AUSENTE** / não iniciado | Implementação CDS |
| 06 | Venda múltipla cartão | **BLOQUEADO_DESTAXA** | D-08 |
| 07 | Cartão + PIX | **BLOQUEADO_DESTAXA** | D-06, D-08 |
| 11 | Pré-autorização solicitar | **BLOQUEADO_DESTAXA** | D-04 |
| 12 | Pré-autorização capturar | **BLOQUEADO_DESTAXA** | D-05 |
| 13 | Multi — fechar sistema | **BLOQUEADO_DESTAXA** | D-08 (* pergunta Forms) |
| 14 | Multi — desconectar rede | **BLOQUEADO_DESTAXA** | D-08 (*) |
| 22 | Reimprimir último | **AUSENTE** / não iniciado | CDS (`reimprimir` não suportado) |
| 23 | Reimprimir específico | **AUSENTE** / não iniciado | CDS |
| 24 | Coleta CPF PinPad | **BLOQUEADO_DESTAXA** | D-07 (*) |

---

## 7. Pendências Destaxa (contrato)

| ID | Assunto | Situação |
| --- | --- | --- |
| D-02 | Formato `transacao_data` EST | **ABERTO** |
| D-03 | Entrada oficial EST (NSU/valor/data) + retornos | **ABERTO** |
| D-04 | Contrato PRE | **ABERTO** |
| D-05 | Operação de captura | **ABERTO** |
| D-06 | Contrato PIX DLL 1.83 (QR/txid/timeout/estorno) | **ABERTO** |
| D-07 | Coleta CPF PinPad | **ABERTO** |
| D-08 | `multi_transacao` | **ABERTO** |
| D-09 | Sequencial diário (critério 3) | **ABERTO** |

Texto de envio: `SPRINT-51.71/PENDENCIAS-FORMAIS-DESTAXA.md`. Protocolo de envio: **ainda ausente** (51.73).

---

## 8. Pendências PO

1. **Custódia / sessão** para rewrap da mesma chave (`fingerprint` histórico `1c6d56245ac4e501`) — gate **B1**.  
2. Enviar e arquivar protocolo D-02…D-09.  
3. Decidir liberação de política de crédito/parcelado (e valores ≠ R$ 1,00) para cota do roteiro.  
4. Autorizar sessão física (Host após chave; permits TEF-28; PinPad; Client; `.conf`).  
5. Autorizar cobranças só com frase/escopo explícitos (não nesta sprint).  
6. Restaurar/validar `.conf` Destaxa sob `C:\VBI\V$Pague` (hoje 0 arquivos).

---

## 9. Condições para iniciar homologação física

Ordem mínima (todas necessárias):

1. Rewrap validado (KEY-RECOVERY aceite) → `TEF_ENCRYPTION_KEY` + `obterChavePublica()` no Electron atual.  
2. Restart ERP/PDV → Host `READY` + `securityState=VALIDATED` (ou `BLOCKED` só com identidades reais, sem liberação indevida).  
3. Client UP + `.conf` presente/validado + PinPad COM alinhado.  
4. Ledger/slot/lease/permits TEF-28 emitidos pelo fluxo oficial (sem fabricar).  
5. Respostas Destaxa para os testes que dependem de D-02…D-09 (ou declaração formal “não implementado” onde o Forms permitir).  
6. Autorização PO por modalidade e quantidade.

**Não** iniciar Host “para ver” sem bootstrap seguro. **Não** tratar HTTP 200 / `NOT_VERIFIABLE` como aprovado.

---

## 10. Veredito

| Dimensão | Resultado |
| --- | --- |
| Correções CDS independentes da chave | **Feitas** (soft-fail órfão + regressões; pré-spawn mantido) |
| Pronto para formulário Destaxa (25) | **Não** (0 testes com evidência suficiente) |
| Pronto para homologação física imediata | **Não** |
| **Veredito consolidado** | **BLOCKED** |

Motivo em uma linha: chave histórica irrecuperável nesta estação + D-02…D-09 abertos + permits/ledger/conf ausentes impedem qualquer evidência real de certificação até decisão do PO e da Destaxa.

---

## 11. Artefatos

| Arquivo | Papel |
| --- | --- |
| Este relatório | Diagnóstico executivo 17H-01 |
| `tests/tef/destaxa-17h-01-fail-closed-chave-host.test.js` | Regressões fail-closed |
| `tefSigningKeyProvisioner.js` / `electron-common.js` | Soft-fail endurecido |
| `DestaxaNativeHostClient.js` | Pré-spawn (TESTES-10) |
| Relatórios 51.71–73, TESTES-09/10, KEY-RECOVERY-01, PIX-01 | Estado inicial |

**Fim DESTAXA-17H-01 — BLOCKED; correções fail-closed aplicadas; gates de chave e autorização financeira respeitados.**
