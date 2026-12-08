# DESTAXA-TESTES-13C — Integridade do registro persistente de payload indecifrável

**Data:** 2026-12-07  
**Tipo:** Correção localizada (auditoria) + testes isolados  
**Pré-requisito:** DESTAXA-TESTES-13B  
**Banco oficial / TEF #1 / stores / decrypt / rewrap / permits / TX real / migrations / commit / push:** **Não**

---

## 1. Objetivo cumprido

Eliminar a divergência entre deduplicação em memória e persistência efetiva da auditoria de payload indecifrável, sem enfraquecer guards financeiros e sem wiring artificial no `TefManager` (default lazy preservado).

---

## 2. Correções (A–E)

### A. Retorno verdadeiro da persistência

`RESULTADO_AUDITORIA`:

| Código | Significado |
| --- | --- |
| `AUDITORIA_PENDENTE` | Tentativa em andamento (retorno **síncrono** máximo para ocorrência nova / inflight) |
| `AUDITORIA_PERSISTIDA` | `registrarLog` confirmou gravação |
| `AUDITORIA_JA_EXISTENTE` | Já confirmado em memória **ou** encontrado em `tef_logs` |
| `AUDITORIA_FALHOU` | Consulta indisponível ou gravação falhou |

- Campo `registrado: true` **somente** quando `resultado === AUDITORIA_PERSISTIDA`.
- Confirmação assíncrona via `promise` (compartilhada entre concorrentes).
- `persistenciaConfirmada` distingue dedup local de trilha persistida.

### B. Falha de gravação

- Marcador **confirmado** em `_dedupAuditoria` só após sucesso (ou `JA_EXISTENTE` via consulta/hidratação).
- Inflight liberado em falha → **nova tentativa** permitida.
- Sem “sucesso fantasma” de dedup após `registrarLog` falhar.

### C. Falha de consulta

- `consultarAuditoriaPayloadIndecifravel` / default lazy distinguem:
  - `{ disponivel: true, existe: false|true }`
  - `{ disponivel: false, … }` / erro de infra
- Indisponibilidade **não** dispara insert assumindo ausência.
- Resultado operacional `AUDITORIA_FALHOU` / `CONSULTA_INDISPONIVEL` **sem** material criptográfico.

### D. Deduplicação

- Chave preservada: `(transacaoId, codigoFalha, origemConsulta)`.
- Concorrência: `_inflightAuditoria` + `promise` compartilhada.
- Pós-reinício: consulta a `tef_logs` (default lazy) → `AUDITORIA_JA_EXISTENTE` sem reinsert.
- Memória confirmada ≠ afirmação antecipada de persistência no retorno síncrono de ocorrência nova.

### E. Segurança / guards

- Payload de auditoria: `correlacaoId`, `codigoFalha`, `origemConsulta`, `integridadePayload`, `registradoEm`, `idempotency_key`, opcionalmente `resultadoOperacional`/`motivo` em falha.
- Sem plaintext / ciphertext / chave.
- `payloadIndecifravel` e status financeiro **inalterados** pelo sucesso/falha da auditoria.
- `exigirPayloadFinanceiroLegivel` permanece fail-closed mesmo com `AUDITORIA_FALHOU`.

Default lazy (`_consultaPersistente === undefined` → `obterConsultaPersistentePadrao`) **preservado**. Sem configuração no `TefManager`.

---

## 3. Arquivos alterados

| Arquivo | Mudança |
| --- | --- |
| `backend/services/tef/tefPayloadIntegridade.js` | Pipeline async verdadeiro; resultados A–E; emit com callback |
| `backend/services/tef/tefRepository.js` | Consulta retorna `disponivel`; erro ≠ ausência |
| `tests/tef/tef-payload-integridade-13.test.js` | Ajuste ao contrato async |
| `tests/tef/tef-payload-integridade-13a.test.js` | Ajuste ao contrato async + `disponivel` |
| `tests/tef/tef-payload-integridade-13c.test.js` | **Novo** — cenários 1–11 (mocks isolados) |
| `docs/homologacao/tef/DESTAXA-TESTES-13C/RELATORIO.md` | Este relatório |

---

## 4. Testes executados

```text
node --test tests/tef/tef-payload-integridade-13.test.js \
  tests/tef/tef-payload-integridade-13a.test.js \
  tests/tef/tef-payload-integridade-13c.test.js \
  tests/tef/tefExternalOperationRecovery.test.js \
  tests/tef/tefRepository-transactions.test.js
→ 50 pass / 0 fail

node --test tests/tef/mrt-45-protecao-unknown.test.js
→ 1 pass / 0 fail
```

| Obrigatório | Evidência |
| --- | --- |
| 1. Primeira ocorrência confirmada | 13C-1 |
| 2. Já existente em `tef_logs` (mock) | 13C-2 |
| 3. Falha de consulta | 13C-3 |
| 4. Falha de gravação | 13C-4 |
| 5. Retry após falha | 13C-5 |
| 6. Concorrência | 13C-6 |
| 7. Reinício após persistência | 13C-7 |
| 8. Reinício após gravação malsucedida | 13C-8 |
| 9. Sem dados criptográficos | 13C-9 |
| 10. Regressão 13 + 13A | pack acima |
| 11. Regressão MRT-45 | PASS isolado (não homologa banco oficial) |

**Nota:** resultados unitários/mocks **não** constituem homologação do banco oficial.

---

## 5. Restrições cumpridas

Sem acesso/modificação ao banco oficial, WAL/SHM, migrations/seeds/schema, TEF #1, stores de chave, decrypt/rework, permits/leases/TX reais, commit/push. Worktree pré-existente preservado. Sem wiring artificial no `TefManager`.

---

## 6. Aceite

| Critério | Status |
| --- | --- |
| Nenhum sucesso antes da confirmação efetiva | OK |
| Falha de gravação não mascara ausência | OK |
| Nova tentativa sem duplicação descontrolada | OK |
| Dedup após reinício | OK |
| Guards financeiros inalterados/independentes | OK |
| Testes e regressões | OK (50 + MRT-45) |
| Relatório | Este arquivo |

**Parar. Aguardar auditoria do Tech Lead. Não iniciar a etapa seguinte.**
