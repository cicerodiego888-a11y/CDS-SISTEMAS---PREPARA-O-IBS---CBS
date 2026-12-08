# DESTAXA-TESTES-13A — Correção do contrato do Adapter e validação de auditoria

**Data:** 2026-12-07  
**Tipo:** Correção localizada + testes  
**Pré-condição:** DESTAXA-TESTES-13 (auditoria / ressalvas)  
**Banco oficial / TEF #1 / stores / chave:** **não modificados**  
**Operações financeiras reais / permits de produção / decrypt / rewrap / migrations / commit / push:** **Não**

---

## 1. Objetivo cumprido

Eliminar as três ressalvas da auditoria DESTAXA-TESTES-13:

1. `lerPayloadTransacao` não converte mais payload ilegível em `{}` silencioso.
2. Deduplicação de auditoria validada em concorrência e após reinício (via `tef_logs`, sem schema novo).
3. `mrt-45-protecao-unknown.test.js` executado em harness criptográfico/bootstrap válido — **PASS**.

---

## 2. Bloco A — Contrato do Adapter

### Comportamento corrigido

`tefAdapterCiclo.lerPayloadTransacao`:

| Entrada | Antes (13) | Depois (13A) |
| --- | --- | --- |
| Linha com `payloadIndecifravel` / `_payloadError` | `{}` | Marcador `criarMarcadorLeituraIndecifravel` |
| Objeto já marcado indecifravel | `{}` / objeto cru | Marcador explícito |
| Ciphertext com falha de decrypt | `{}` | Marcador com código da falha |
| Payload JSON/objeto válido | Intacta | Intacta (sem mudança) |
| `payload_retorno` ausente / `null` | `{}` | `{}` (ausência ≠ ilegível) |

Marcador: `payloadIndecifravel: true`, `integridadePayload: INDECIFRAVEL`, `_payloadError`, `_tefPayloadIntegridade` — **sem** `financialState`.

### Consumidores e compatibilidade

| Consumidor | Resposta ao marcador |
| --- | --- |
| `mesclarPayloadPreservandoIdentidade` | Throw / bloqueio |
| `hidratarContinuidade` / `extrairIdentidade` (adapter ciclo) | Fail-closed `TEF_PAYLOAD_INDECIFRAVEL` |
| `TefManager` (`_registrarResultadoTardio`, `reconciliarResultadoTardio`, continuidade, pós-adapter) | `exigirPayloadFinanceiroLegivel` / `ehMarcadorLeituraIndecifravel` |
| `DestaxaRealAdapter` / guards externas | Já recusavam ilegível (13) — preservado |
| Listagens soft-fail (`tefRepository`) | Continua marcador de listagem; sem `{}` financeiro falso via adapter |

Payload válido: comportamento anterior mantido (assert dedicado em `tef-payload-integridade-13a.test.js`).

---

## 3. Bloco B — Deduplicação da auditoria

Módulo: `backend/services/tef/tefPayloadIntegridade.js`

| Camada | Mecanismo |
| --- | --- |
| Memória | Map `(transacaoId\|codigoFalha\|origemConsulta)` → `correlacaoId` |
| Concorrência | Map `_inflightAuditoria` — chamadas simultâneas compartilham o mesmo `correlacaoId` |
| Reinício | `hidratarDedupAuditoriaPayloadIndecifravel` + consulta opcional a `tef_logs` via `consultarAuditoriaPayloadIndecifravel` / `definirConsultaPersistenteAuditoriaPayloadIndecifravel` |
| Schema | **Nenhuma** tabela/migration — reutiliza `tef_logs` existente |
| Conteúdo | Sem plaintext, segredo ou ciphertext |

Testes 13A: concorrência, hidratação pós-reinício, consulta persistente evitando reinsert, ausência de material criptográfico no payload de auditoria.

---

## 4. Bloco C — MRT-45

### Causa da falha anterior (`TEF_CRIPTOGRAFIA_INDISPONIVEL`)

Harness sem:

1. `TEF_ENCRYPTION_KEY` (64 hex) no processo de teste;
2. Provedor de `SECURITY_BOOTSTRAP` (`TefManager` ligado ao `DestaxaNativeHostClient`);
3. (após correção cripto) fixture pendente + `_nativeHostIntent` / `_emExecucao` para o gate de permit one-shot no path IPC;
4. Espelhamento de `_registrarBloqueioSeInconclusivo` no path in-process que chama `_executarNativa` direto (necessário para `RECONCILE` exigir auth e não `HOST_SECURITY_BOOTSTRAP_REQUIRED`).

### Correção de harness (somente teste isolado)

Arquivo: `tests/tef/mrt-45-protecao-unknown.test.js`

- `DB_DIR` temporário (já existente) — **banco oficial não usado**.
- `DESTAXA_REAL_TRANSACTION_ENABLED=0`.
- Chave Ed25519 derivável aleatória (não é chave de produção / store oficial).
- `TefManager` como bootstrap provider.
- Fixture pendente no DB temp + intent `TX_START` apenas no mock IPC.
- `marcarHostBloqueadoAposUnknown` para o bloco RECONCILE in-process.

### Resultado real

```text
node --test tests/tef/mrt-45-protecao-unknown.test.js
→ 1 pass / 0 fail (≈42s)
```

Critérios de aceite do MRT-45 **não** foram relaxados.

---

## 5. Código tocado

- `backend/services/tef/tefAdapterCiclo.js` — contrato `lerPayloadTransacao` + guards consumidores internos
- `backend/services/tef/tefPayloadIntegridade.js` — marcador, dedup memória/inflight/persistente
- `backend/services/tef/tefRepository.js` — `consultarAuditoriaPayloadIndecifravel` (infra existente)
- `backend/services/tef/TefManager.js` / guards / adapter — compatibilidade com marcador (já na 13; reforços 13A)
- `tests/tef/tef-payload-integridade-13a.test.js` (**novo**/estendido)
- `tests/tef/mrt-45-protecao-unknown.test.js` — harness isolado

---

## 6. Testes

```text
node --test tests/tef/tef-payload-integridade-13.test.js \
  tests/tef/tef-payload-integridade-13a.test.js \
  tests/tef/tefExternalOperationRecovery.test.js \
  tests/tef/tefRepository-transactions.test.js
→ 39 pass / 0 fail

node --test tests/tef/mrt-45-protecao-unknown.test.js
→ 1 pass / 0 fail
```

---

## 7. Restrições cumpridas

| Restrição | Status |
| --- | --- |
| Sem TX financeira real / venda real | OK |
| Sem permits/leases de produção | OK (somente fixture/mock no harness MRT-45) |
| Sem decrypt/rewrap/rotação de chave | OK |
| Sem alterar TEF #1 / ciphertext histórico | OK |
| Sem banco oficial / WAL / SHM | OK (`DB_DIR` temp no MRT-45) |
| Sem migrations / seeds / commit / push | OK |

---

## 8. Aceite

| Critério | Status |
| --- | --- |
| 1. Ilegível nunca vira `{}` silencioso | OK |
| 2. Consumidores respeitam integridade | OK |
| 3. Payload válido intacto | OK |
| 4. Dedup concorrência + reinício | OK |
| 5. Auditoria sem material cripto | OK |
| 6. MRT-45 em ambiente válido | OK — **PASS** |
| 7. Regressão TEF | OK — 39/39 |
| 8. Relatório neste path | Este arquivo |

**Parar. Aguardar auditoria do Tech Lead.**
