# SEQ-02-S2-COR-05 — Serialização e concorrência da persistência

**Data:** 2026-12-10  
**Status:** COR-05 IMPLEMENTADA — **AGUARDAR AUDITORIA TECH LEAD**  
**S3:** **NÃO AUTORIZADA / NÃO INICIADA**  
**Referência:** `SEQ-02-S2-COR-04-AUDITORIA-TECH-LEAD.md`

---

## 1. Causa raiz do conflito transacional

| Fato | Detalhe |
|---|---|
| Conexão | Singleton `sqlite3.Database` em `backend/database.js` |
| PRAGMAs | `busy_timeout=30000`, `journal_mode=WAL`, `foreign_keys=ON` |
| Sintoma | Race em `persistirAguardandoTef`: 500 `cannot commit - no transaction is active`; sequencial concorrente falhava em «Falha ao confirmar stamp sequencial persistido» |
| Mecânica | Duas requisições async intercalavam `BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK` **na mesma conexão**. O `ROLLBACK` (ou `beginImmediateSafe` limpando TX “órfã”) de A abortava a TX de B. Leituras de confirmação de stamp viam estado inconsistente. |
| UNIQUE serial | `resolverRespostaAposConflitoIdempotencia` estava correta; a falha era de **ciclo de vida da TX**, não da regra de negócio. |

---

## 2. Arquitetura escolhida

**Alternativa A — Serialização controlada (fila/mutex in-process)**

- Função `withSharedSqliteConnLock` em `VendaAguardandoTefService.js` (padrão análogo a `withLockQueued` do lock fiscal).
- Seção exclusiva cobre: lookup de idempotência + `BEGIN`…`COMMIT`/`ROLLBACK` em:
  - `persistirAguardandoTef`
  - TX de `confirmarPagamentoTef`
  - TX de `cancelarVendaAguardandoTefInterno`
- Liberação da fila no `finally` (sucesso ou erro).

**Alternativa B rejeitada:** o Electron/backend depende do singleton de `database.js`; abrir conexão por operação quebraria o ciclo de vida atual (init/PRAGMA/migration/readiness).

---

## 3. Escopo de concorrência protegido

| Escopo | Protegido? |
|---|---|
| Conexão SQLite compartilhada **no processo** | **Sim** (fila) |
| Múltiplas requisições HTTP no mesmo processo Node | **Sim** |
| Multiprocesso / segunda instância Electron | **Não declarado** — apenas WAL + `busy_timeout` do SQLite; **sem** evidência de mutex entre processos |

---

## 4. Arquivos alterados

| Arquivo | Alteração |
|---|---|
| `backend/services/vendas/VendaAguardandoTefService.js` | `withSharedSqliteConnLock`; persistência/confirm/cancel na fila |
| `tests/vendas/seq-02-s2-cor-05-concorrencia-persistencia.test.js` | **Novo** — race real + JWT rota `tef.js` |
| `docs/.../SEQ-02-S2-COR-05-RELATORIO.md` | Este relatório |

**Preservados:** COR-03 stamp/gates/merge/cancel histórico; COR-04 flag interna, rejeição de contrato legado, resolver UNIQUE, escopo GET.

---

## 5–7. Testes HTTP concorrentes / persistência / evidência DB

Arquivo: `tests/vendas/seq-02-s2-cor-05-concorrencia-persistencia.test.js`  
Infra: `CDS_TEST_ISOLAR_BANCO=1` + `persistirAguardandoTef*` real + asserts no SQLite temporário.

| # | Cenário | Resultado |
|---|---|---|
| 1 | 2× sequencial `Promise.all` mesma chave | Ambos 200 stamped; **1** venda; **1** item; stamp no JSON |
| 2 | 2× unitário simultâneo | Ambos 200; 1 venda; sem stamp |
| 3 | Sequencial após unitário (mesma chave) | 409 conflito de modo; DB sem stamp |
| 4 | Duas chaves em paralelo | 2 vendas distintas |
| 5 | Falha FK mid-TX | 500 + **0** vendas na chave (rollback) |
| 6 | Persistência após falha | Nova chave sequencial OK |
| 7 | Fingerprint divergente | 409 |

Não usa apenas `resolverRespostaAposConflitoIdempotencia` como prova.

---

## 8. Teste JWT na rota real

Mesmo arquivo, describe GET:

- `app.use('/api/tef', require('backend/rotas/tef'))` — **router real**
- `verificarToken` + `jwt.sign` com `getJwtSecret()`
- Autorizado (sessão/terminal) → 200 + stamp
- Outro escopo → 403 sem NSU/stamp/transações/status
- Sem token → 401
- Query `empresa_id` não eleva

---

## 9. Empresa/unidade — pendência documentada

| Achado | Status |
|---|---|
| Schema padrão `vendas` sem `empresa_id` / `unidade_id` | Confirmado via `PRAGMA table_info` no teste |
| JWT de login sem claims empresa/unidade | Mantido (não inventados) |
| Isolamento aprovado operacional | **terminal / caixa_sessão / operador** (COR-04) |
| Isolamento multiempresa/unidade | **Não aprovado** nesta sprint — sem migration |

---

## 10. Regressão e totais

```text
node --test tests/pdv/seq-02-s1-*.test.js tests/pdv/seq-02-s2-*.test.js \
  tests/vendas/seq-02-s2-cor-03-stamp-server.test.js \
  tests/vendas/seq-02-s2-cor-04-autoridade-isolamento.test.js \
  tests/vendas/seq-02-s2-cor-05-concorrencia-persistencia.test.js
```

| Métrica | Valor |
|---|---|
| **tests** | **119** |
| **pass** | **119** |
| **fail** | **0** |
| COR-05 isolado | 12 pass |

---

## 11. Confirmações de restrição

| Item | Status |
|---|---|
| S3 / multi-TEF / N pagamentos / estoque / NFC-e / MIDP | **Não** |
| CRT / Destaxa / PIX / NativeHost / SEFAZ | **Não** |
| Migration / schema / banco oficial | **Não** |
| Commit / push / reset | **Não** |
| Worktree | **Preservada** |

---

**STATUS FINAL: COR-05 IMPLEMENTADA — AGUARDAR AUDITORIA TECH LEAD.**  
**Não declarar S2 aprovada. Não iniciar S3.**
