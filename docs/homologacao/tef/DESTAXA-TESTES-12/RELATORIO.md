# DESTAXA-TESTES-12 — Auditoria de integridade pós-KEY-RECOVERY

**Data:** 2026-12-07  
**Tipo:** Auditoria **read-only**  
**Banco:** `C:\ProgramData\MercantilFiscal\dados\mercadao.db`  
**Escopo:** efeitos da DESTAXA-TESTES-11 + KEY-RECOVERY-04  
**Operações financeiras / decrypt / rewrap / escrita em DB / alteração de código:** **Não**

Evidência RO desta sprint: `EVIDENCIA-AUDIT-RO-TEF1.json` (consulta `readOnly:true`; sem decrypt de `payload_retorno`).

---

## Resumo executivo

| Bloco | Veredito |
| --- | --- |
| A Soft-fail | **Aprovado com ressalvas** — ilegível permanece marcado; não vira payload “vazio válido”; ainda alimenta bloqueio enquanto houver ciphertext/pendência |
| B TEF #1 | **Inconclusiva (externa)** / **parcialmente sustentada no CDS** — `nao_realizada` operacional sem consulta Destaxa; logs CDS mostram CRT incompleto sem NSU/auth |
| C Ciphertext | **Reprovado em rastreabilidade** — só `plen=2849`; sem hash do blob, sem backup do ciphertext; descarte sem PO explícito dedicado |
| D Nova chave | **Aprovado** — PO `CRIAR NOVA`, fingerprint `abfd6c4be7598aa8`, store oficial documentado |
| E Host | **Aprovado** — `INIT_CLIENT=00` + `SECURITY_BOOTSTRAP_VALIDATED` **não** liberam TX sem permit/gate |

---

## 1. Matriz de segurança do soft-fail (Bloco A)

### 1.1 O que o código faz

Arquivo: `backend/services/tef/tefRepository.js`

| Função | Em falha de decrypt |
| --- | --- |
| `decodificarPayloadsTransacao` (usada por `listarTransacoesPendentes` / `listarTransacoesFinalizadas`) | Empurra linha com `payload_retorno = { financialState: 'UNKNOWN', payloadIndecifravel: true }`, `_payloadError`, `payloadIndecifravel: true` — **não** aborta a listagem |
| `obterTransacaoPorId` | Mesmo marcador sintético + preserva `payload_retorno_criptografado` |
| `listarOperacoesExternasParaRecuperacao` (pré-existente) | `payload_retorno: null` + `_payloadError` → `TEF_EXTERNAL_OPERATION_PAYLOAD_UNREADABLE` em `tefExternalOperationRecovery` |

### 1.2 Matriz de comprovação

| Critério | Resultado | Fundamentação |
| --- | --- | --- |
| 1. Payload ilegível explicitamente identificado | **Sim** | Flags `_payloadError` + `payloadIndecifravel` (listagens) ou `_payloadError` (externas) |
| 2. Decrypt fail ≠ payload válido vazio | **Sim (com ressalva)** | Não retorna `{}` / `null` silencioso nas listagens; retorna **marcador sintético** com `financialState: 'UNKNOWN'`. Ressalva: é um objeto “parecido” com payload — consumidor que ignore as flags pode interpretar como UNKNOWN legítimo |
| 3. Externas inconclusivas continuam bloqueadas | **Sim, enquanto ciphertext existir** | `_payloadError` → inconsistência `TEF_EXTERNAL_OPERATION_PAYLOAD_UNREADABLE` → entra em `pendencias` → trava/`blockedIdentities` (prova: `DESTAXA-TESTES-11/EVIDENCIA-BLOCKED.json`) |
| 4. Ilegível não autoriza FINALIZE/captura/estorno/reconciliação | **Sim no caminho Host nativo** | TX exige permit one-shot + `_autorizarOperacaoTransacional`; RECONCILE exige auth assinada + identidade em `_blockedFinancialIdentities`. Soft-fail **não** inventa `status=aprovado` nem NSU. EST tipado só aceita linha `aprovado` |
| 5. Soft-fail não elimina pendências financeiras | **Sim** | Linha `pendente` ilegível **permanece** em `listarTransacoesPendentes` e no bootstrap como bloqueio. A remoção do bloqueio na TESTES-11 veio de **ações administrativas** (status + NULL), não do soft-fail |
| 6. Logs preservam id + motivo | **Parcial** | Soft-fail em si **não grava** `tef_logs` por linha ilegível. Identidade/motivo ficam nos campos da linha em memória e nas evidências de sprint (`EVIDENCIA-BLOCKED`, logs admin `#8`/`#11`) |

### 1.3 Consumidores relevantes

- `TefManager._criarBootstrapSeguranca` / `_recarregarPendenciasImpl` — usam `listarTransacoesPendentes` + `listarOperacoesExternasParaRecuperacao`; ilegível → bloqueio.
- `TefManager` EST (`obterTransacaoPorId`) — só promove linha se `status === 'aprovado'`.
- `tefExternalOperationRecovery.construirRelatorioOperacoesExternas` — único consumidor explícito de `_payloadError` encontrado no backend TEF.

**Ressalva estrutural:** nenhum outro módulo consulta `payloadIndecifravel` por nome. A defesa depende de `_payloadError` (externas) ou de a linha permanecer `pendente`/`UNKNOWN` no bootstrap.

**Pendência A:** soft-fail — **aprovada com ressalvas** (marcador sintético; ausência de log automático por decrypt fail; nenhum guard global por `payloadIndecifravel`).

---

## 2. Parecer TEF #1 (Bloco B)

### 2.1 Identidade e estados

| Campo | Antes (TESTES-11) | Depois (RO agora) |
| --- | --- | --- |
| `id` | 1 | 1 |
| `status` | `pendente` | `nao_realizada` |
| `tipo` / `valor` | `credito` / `1` | idem |
| `idempotency_key` | `mrt36_e50313b50c697f37` | idem |
| `codigo_transacao` | `1` | `1` |
| `nsu` / `autorizacao` / comprovantes | — | **null / 0** |
| `payload_retorno` | ciphertext `plen=2849` | **NULL** |
| `venda_id` | null | null |

Fonte antes: `DESTAXA-TESTES-11/EVIDENCIA-ENCERRAR-PENDENTE.json`.  
Fonte agora: `EVIDENCIA-AUDIT-RO-TEF1.json`.

### 2.2 Histórico CDS (logs plaintext — sem decrypt)

| id log | tipo | Achado |
| --- | --- | --- |
| 1 | `INICIO` | Persistida antes Adapter/DLL; CRT; lease `lease_e0d501d66cfdbc8d` |
| 2 | `CICLO_CRT` | `TX_START` → `codigoDestaxa: "99"`, `sucesso: false`, `finalizado: false` |
| 3 | `DECISAO_RETRY` | `DESTAXA_CICLO_CONTINUIDADE_SEM_RESPOSTA`; `financialState: PENDING`; `retryAllowed: false` |
| 4 | `RETORNO` | **“99 não é aprovação”**; `nsu: null`; `autorizacao: null`; `sucesso: false` |
| 5 | `MRT06_LEASE` | Tentativa marcar inconclusivo; `LEASE_NAO_ENCONTRADO` |
| 6–7 | `TEF_RESULTADO_PENDENTE_RECUPERADO` | Recuperação 2026-10-30/31 |
| 8 | `RECONCILIACAO_ADMINISTRATIVA_KEY_RECOVERY` | Encerramento admin TESTES-11 |
| 9–10 | `TEF_RESULTADO_PENDENTE_RECUPERADO` | Após status `nao_realizada`, ainda trava via payload ilegível |
| 11 | `PAYLOAD_CIPHERTEXT_DESCARTADO_KEY_RECOVERY` | Descarte do blob |

### 2.3 Operação externa / Destaxa

| Pergunta | Achado |
| --- | --- |
| Identificador externo Destaxa (NSU/auth/operationId de captura) | **Ausente** nos campos da linha e nos logs legíveis |
| Evidência de aprovação | **Não** — CRT parou em `99` / continuidade sem resposta |
| FINALIZE DLL | **Não** nos logs; script admin declara `semFinalizeDll` |
| Consulta/confirmação Destaxa na TESTES-11 | **Não executada** |
| Registro admin | **Sim** — log `#8` `RECONCILIACAO_ADMINISTRATIVA_KEY_RECOVERY` |

### 2.4 Classificação

- **No CDS:** há evidência forte de ciclo **não aprovado** (sem NSU/auth, `99`, mensagem explícita de não-aprovação). Compatível com abandono de CRT/MRT, não com captura concluída.
- **Na Destaxa (adquirente):** **sem prova positiva de inexistência** de sessão/operação remanescente — classificar como **INCONCLUSIVA externa**.
- O rótulo admin `financialState: INEXISTENT` no log `#8` é **além** do que a evidência externa comprova; no CDS o último estado financeiro explícito era `PENDING`/`UNKNOWN`.

**Parecer:** `nao_realizada` é **aceitável como encerramento operacional CDS** para destravar bootstrap, **desde que** a operação continue marcada como **inconclusiva quanto à confirmação Destaxa**. Não tratar como INEXISTENT auditável no adquirente sem consulta autorizada futura.

**Pendência B:** TEF #1 — **inconclusiva** (confirmação externa) / **parcialmente aprovada** (ausência de aprovação no CDS).

---

## 3. Rastreabilidade do ciphertext descartado (Bloco C)

| Item | Achado |
| --- | --- |
| Valor anterior recuperável | **Não** (blob não preservado) |
| Evidência imutável do conteúdo | **Não** |
| Backup do ciphertext | **Não encontrado** |
| Hash SHA do ciphertext | **Não registrado** — apenas `plenAntes: 2849` |
| Trilha de alteração → NULL | **Sim** — log `#11` + `EVIDENCIA-DESCARTAR-CIPHERTEXT.json` (`2026-12-07 20:04:02`) |
| Autorização PO dedicada ao descarte | **Não** — log cita `autorizacaoPo: CRIAR_NOVA` (KEY-RECOVERY-04); descarte foi ato da TESTES-11 para remover `PAYLOAD_UNREADABLE` |

**Efeito de segurança:** com ciphertext presente + ilegível, o sistema **bloqueava** (`EVIDENCIA-BLOCKED`). Após NULL, a inconsistência `PAYLOAD_UNREADABLE` deixa de existir para a linha `#1` — o fail-closed criptográfico foi **substituído** por decisão administrativa.

**Pendência C:** rastreabilidade do blob — **reprovada**. Trilha de *que* houve descarte — **aprovada**. Governança PO do descarte — **reprovada / ausente**.

---

## 4. Governança da nova identidade (Bloco D)

| Item | Evidência |
| --- | --- |
| Autorização | PO verbal/escrito na KEY-RECOVERY-04: **`CRIAR NOVA`** (`docs/.../KEY-RECOVERY-04/RELATORIO.md`) |
| Momento | `2026-12-07T19:57:37.878Z` (`EVIDENCIA-CHAVE-NOVA.json`) |
| Fingerprint | `abfd6c4be7598aa8` (`sha256-decrypted-key-bytes-truncated-16`) |
| Store oficial `dados` | `C:\ProgramData\MercantilFiscal\dados\.tef-signing-key.v1` |
| SHA-256 do store atual (RO) | `f7565c7feae1254238c8b78fcc2c45656e1b5d122dd1df1badf16b3a1f8b6060` — **bate** com evidência KEY-RECOVERY-04 |
| Também gravado em | `dados-bc stire novo\.tef-signing-key.v1` (mesmo SHA) |
| Quarentena store antigo `dados` | SHA `ceb5fe40…` em `_quarentena-tef-chave\` + cópia em `KEY-RECOVERY-04/backups/dados__tef-signing-key.v1.…bak` |
| Segredo exportado | **Não** |
| Separação histórica | Fingerprint antiga `1c6d56245ac4e501` substituída; relatório KEY-RECOVERY-04: evidências assinadas com chave antiga **não validam** |
| Esta auditoria | Não gerou/rotacionou chave |

**Pendência D:** governança da chave nova — **aprovada**.

---

## 5. Native Host — VALIDATED sem autorização financeira implícita (Bloco E)

Fonte: `DESTAXA-TESTES-11/EVIDENCIA-BOOTSTRAP-HOST.json` + leitura estática de `DestaxaNativeHost.js` / `DestaxaNativeHostClient.js` / `destaxaConstantes.js`.

| Controle | Comprovação |
| --- | --- |
| `SECURITY_BOOTSTRAP_VALIDATED` | Presente pós-LOAD/INIT na evidência TESTES-11; `blockedIdentitiesCount: 0` |
| `blockedIdentities` | Vazio no sucesso; com ilegível/ciphertext era 1 (`EVIDENCIA-BLOCKED`) |
| Comandos TX | `_autorizarOperacaoTransacional`: exige bootstrap VALIDATED/BLOCKED + **permit** matching operation/transactionId one-shot; `TX_START` recusado se mapa bloqueado ≠ vazio |
| Gate `DESTAXA_REAL_TRANSACTION_ENABLED` | Evidência TESTES-11: `gateReal: false` / env `0`. Gate real só com `=1` |
| Payload ilegível | Bloqueia via recovery externa enquanto ciphertext existir |
| Permits / leases | Permit no claims; lease histórico TEF #1 falhou (`LEASE_NAO_ENCONTRADO`); INIT não emite permit financeiro |
| `INIT_CLIENT = 00` | Inicializa Client/DLL; **não** chama `iniciaTransacao` / CONTINUE / FINALIZE; STATUS com `operacaoAtiva: null` |

Trecho contratual (`destaxaConstantes.js`): Client inicializado **não** implica PinPad nem transação liberada; gate financeiro explícito para inicia/continua/finaliza reais.

**Pendência E:** Host validado sem auth financeira implícita — **aprovada**.

---

## 6. Pendências classificadas

| ID | Tema | Classificação |
| --- | --- | --- |
| A1 | Soft-fail identifica ilegível e não vira payload vazio | **Aprovada** (ressalva: marcador sintético) |
| A2 | Soft-fail sozinho não remove bloqueio financeiro | **Aprovada** |
| A3 | Guard global por `payloadIndecifravel` em todos os consumidores | **Inconclusiva / gap** — só externas usam `_payloadError` de forma explícita |
| A4 | Log automático em `tef_logs` a cada decrypt fail | **Reprovada** (ausente) |
| B1 | Ausência de aprovação CDS na TEF #1 | **Aprovada** (logs 2–4) |
| B2 | `nao_realizada` = INEXISTENT Destaxa comprovado | **Reprovada** / **inconclusiva externa** |
| B3 | Registro `RECONCILIACAO_ADMINISTRATIVA_KEY_RECOVERY` | **Aprovada** (existe) |
| C1 | Hash/backup do ciphertext antes do NULL | **Reprovada** |
| C2 | Trilha auditável do descarte | **Aprovada** |
| C3 | PO explícito para descarte do blob | **Reprovada** |
| D1 | Chave nova + fingerprint + store `dados` | **Aprovada** |
| E1 | INIT/VALIDATED ≠ liberação financeira | **Aprovada** |

---

## 7. Restrições cumpridas nesta sprint

- Somente leitura no banco (`DatabaseSync` `readOnly: true`).
- Sem alteração de WAL/SHM/código/stores/ciphertext.
- Sem decrypt/rewrap, permits, leases, FINALIZE, vendas ou migrations.
- Sem commit/push.

---

## 8. Conclusão

A DESTAXA-TESTES-11 restaurou bootstrap Destaxa após KEY-RECOVERY-04 com soft-fail **fail-closed enquanto a pendência/ciphertext ilegível existiam**, e com Host **VALIDATED + INIT 00 sem autorização financeira implícita**.

Os pontos fracos de integridade são de **governança e forense**, não de abertura financeira automática:

1. TEF #1 encerrada como `nao_realizada` **sem** confirmação Destaxa → manter como **inconclusiva externa**.
2. Ciphertext descartado **sem** hash/backup e **sem** PO dedicado → **lacuna forense**.
3. Soft-fail OK para não derrubar o bootstrap, com ressalva do marcador sintético `UNKNOWN`.

**Parar aqui.** Nenhuma alteração de código ou dados nesta sprint.
