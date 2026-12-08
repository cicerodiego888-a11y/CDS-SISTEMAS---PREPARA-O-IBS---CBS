# CDS-STARTUP-PERF-03 — Diagnóstico DATABASE_OPENING → BACKEND_READY

**Data:** 2026-12-07  
**Tipo:** diagnóstico somente leitura (sem otimização)  
**Parecer para Tech Lead:** **PRONTO PARA AUDITORIA** — aguardar autorização antes de sprint corretiva  
**Escopo respeitado:** sem alteração de schema/migrations/seeds/dados; sem banco temporário; sem escrita diagnóstica; sem mudança em `backend/database.js`, TEF, fiscal, XML, SEFAZ ou frontend; worktree preservado; timeouts não elevados.

---

## 1. Veredito

Os ~**16,8 s** entre `DATABASE_OPENING` e `BACKEND_READY` (sessão PERF-01) concentram-se no **caminho de inicialização SQLite sequencial**, não em MIP/HTTP pós-banco.

Em boot saudável instrumentado, o banco fica pronto em ~**4,0 s**, quase todo consumido pelo **dreno da fila `db.serialize`** (~550–650 SQL enfileirados por migrations/seeds), medido indiretamente por `CATEGORY_NORMALIZATION`, `DATABASE_CHECK`, `F12_POLICY` e `SQL_TRACKER_DRAIN`.  
Os timers `MIGRATION_END` / `SEED_END` medem **apenas o enqueue**, não a execução SQL.

A variação de **abertura** do arquivo SQLite (0,2 s saudável vs **10,3 s** sob contenção) explica sozinha a maior parte da diferença entre o baseline ~4 s e a parede ~16,8 s.

---

## 2. Fluxo inspecionado (ordem real)

```
sqlite3.Database(open)
  → DATABASE_OPENING
  → PRAGMA busy_timeout / journal_mode=WAL / foreign_keys
  → db.serialize:
       criarTabelas + MIIP + schema legado + ALTER pós-criação + migração caixa
         → stage MIGRATION (fim = enqueue)
       seeds / configs / colunas / recuperações fiscais
         → stage SEED (fim = enqueue; pendingSql ≈ 650)
       normalizarProdutosCategoriaEspecial (promise tracked)
       executarMigracaoF12Policy (promise tracked)
       SELECT 1 → DATABASE_CHECK → SQL_TRACKER_DRAIN (whenIdle)
  → DATABASE_READY  (database.js)
  → runWhenDatabaseReady (server.js):
       MIP hydration (opcional, não bloqueia listen em falha)
       server.listen → HTTP_LISTENING
  → Electron aguardarListening → BACKEND_READY
```

Fontes de código: `backend/database.js` (`inicializarBanco`, open/PRAGMA/drain), `backend/databaseReadiness.js` (`completeInitializationWhenIdle`, `trackRequiredInitializationTask`), `backend/server.js` (`runWhenDatabaseReady` → MIP → listen), `electron-common.js` (`BACKEND_READY` após listening), `backend/lib/migracaoF12Policy.js`, `backend/services/categorias/normalizacaoProdutosCategoriaEspecial.js`.

---

## 3. Cronologia medida

### 3.1 Parede alvo — sessão PERF-01 `2671495f-4102-4891-b78b-d85c30bac1bc`

| Marco | Timestamp (UTC) | `durationMs` (t0 Electron) |
| --- | --- | ---: |
| `DATABASE_OPENING` (START) | 2026-12-07T02:56:32.107Z | 15 006 |
| `BACKEND_READY` | 2026-12-07T02:56:48.907Z | 31 807 |
| **Δ OPEN → READY** | | **16 800 ms (~16,8 s)** |

`BACKEND_STARTING` em 02:56:32.115Z (`durationMs` 15 015) — praticamente no mesmo instante do open.  
**Limitação:** ENDs de stage (`PRAGMA`/`MIGRATION`/`F12`/…) desta sessão **não** sobreviveram no terminal recuperado (volume de log). A decomposição interna usa a sessão instrumentada completa abaixo.

### 3.2 Baseline instrumentado — sessão `941a289f-19bf-4197-bc2f-52b34e14b878` (sucesso)

| # | Etapa | Início (UTC) | Fim (UTC) | Duração | `pendingSql` no END | Interpretação |
| ---: | --- | --- | --- | ---: | ---: | --- |
| 1 | `DATABASE_OPENING` | 01:55:36.684* | 01:55:36.898 | **214 ms** | 0 | Abertura saudável (`databaseOpenMs` 192) |
| 2 | `PRAGMA` | 01:55:36.899 | 01:55:36.953 | **54 ms** | 1 | 3 PRAGMAs — custo baixo |
| 3 | `MIGRATION` | 01:55:36.996 | 01:55:37.437 | **441 ms** | **557** | **Enqueue** de DDL; SQL ainda não drenado |
| 4 | `SEED` | 01:55:37.437 | 01:55:37.545 | **108 ms** | **656** | **Enqueue** de seeds; pico de fila |
| 5 | `CATEGORY_NORMALIZATION` | 01:55:37.545 | 01:55:39.960 | **2 415 ms** | 68 | `produtosAlterados: 0` — duração ≈ espera na fila |
| 6 | `DATABASE_CHECK` (`SELECT 1`) | 01:55:37.547 | 01:55:39.961 | **2 414 ms** | 67 | Mesma barreira de fila |
| 7 | `F12_POLICY` | 01:55:37.546 | 01:55:40.693 | **3 147 ms** | 1 | **Última barreira async** do init |
| 8 | `SQL_TRACKER_DRAIN` | 01:55:39.961 | 01:55:40.696 | **735 ms** | 0 | Espera idle (F12 + residual) |
| 9 | `DATABASE_READY` | — | 01:55:40.696 | **`databaseDurationMs` 4 013** | 0 | Open → ready |

\*Início inferido de `startedAt` do stage.

**Ordem de término no caminho crítico:** CATEGORY/CHECK (~+2,4 s após seed) → DRAIN inicia → F12 termina (~+3,1 s) → DRAIN/READY.

Soma das etapas “nominais” MIGRATION+SEED (**549 ms**) **não** explica o wall; o wall pós-open é ~**3,8 s** de **execução serial** da fila.

### 3.3 Anomalia de open — sessão `5a08db9a-4527-4517-a02b-e50ec54fdc83` (falhou depois)

| Etapa | Duração | Nota |
| --- | ---: | --- |
| `DATABASE_OPENING` | **10 320 ms** | Open sozinho; sem erro reportado no END |
| `PRAGMA` | 29 ms | |
| `MIGRATION` (enqueue) | 154 ms | pending **553** |
| `SEED` (enqueue) | 33 ms | pending **652** |
| `CATEGORY_NORMALIZATION` | 1 035 ms | pending 67; `produtosAlterados: 0` |
| `DATABASE_CHECK` | 1 055 ms | |
| `SQL_TRACKER_DRAIN` | 11 ms → **FAIL** | `SQLITE_ERROR: no such column: idempotency_key` |

Evidência: a abertura pode consumir **~10 s** do orçamento de ~16,8 s **antes** de qualquer DDL útil. Esta sessão não chegou a `BACKEND_READY` (falha de schema no drain — fora do escopo corretivo desta sprint, apenas contexto).

### 3.4 Pós-`DATABASE_READY` (até `BACKEND_READY`)

Código: MIP opcional (`runOptionalStartupStep`) → `server.listen` → Electron `aguardarListening` → `BACKEND_READY`.

No baseline `941a`, `DATABASE_READY` ocorreu com `databaseDurationMs` **4013**. Eventos `MIP_HYDRATION_*` / `HTTP_LISTENING` dessa sessão não estavam no recorte de log recuperado; pelo desenho do código, MIP+listen são **ordens de grandeza menores** que o dreno SQL quando a flag já está no banco.  
Na parede PERF-01 (**16,8 s**), a fatia dominante permanece o intervalo open→ready do SQLite (open variável + fila), não o listen.

---

## 4. Inventário estático da carga SQL (sem executar)

Contagem em `backend/database.js` (somente leitura do fonte):

| Padrão | Ocorrências |
| --- | ---: |
| `CREATE TABLE` | 97 |
| `ALTER TABLE` | 403 |
| `CREATE … INDEX` | 93 |
| **DDL aproximado** | **~593** |

Alinha com `pendingSqlOperations` **553–557** ao fim de `MIGRATION` e **652–656** ao fim de `SEED` (DDL + seeds/UPDATEs/PRAGMA table_info enfileirados).

---

## 5. Causas do tempo elevado (com evidência)

### Causa A — Fila serial de ~650 SQL (principal no boot saudável)

- `db.serialize` + dezenas de `CREATE`/`ALTER`/`INDEX`/seeds enfileirados a cada boot.
- `MIGRATION_END` / `SEED_END` fecham com **centenas de pending** → medição enganosa se lida como “migration/seed concluídos”.
- `CATEGORY` (0 alterações), `CHECK` e `F12` **iniciam** logo após o enqueue, mas **só avançam** quando a fila libera — suas durações (~2,4–3,1 s) são **proxy do dreno**, não custo intrínseco isolado.
- `SQL_TRACKER_DRAIN` (735 ms no baseline) cobre o residual após `CHECK`, tipicamente até F12 idle.

### Causa B — Variância da abertura SQLite (principal na parede ~16,8 s)

- Saudável: **214 ms** (`941a`).
- Contenção: **10 320 ms** (`5a08`), ainda com `openError: false`.
- PERF-01 (**16,8 s** OPEN→READY) é **compatível** com open lento (~10 s) + dreno/init (~4 s) + margem MIP/listen, mesmo sem `OPENING_END` recuperado nessa sessão.

### Causa C — Barreiras obrigatórias na prontidão

- `registrarTarefaObrigatoriaInicializacao` rastreia F12 e category no SQL tracker; `completeInitializationWhenIdle` só libera `DATABASE_READY` com fila ociosa.
- Logo, F12/category **estão no caminho crítico** de `BACKEND_READY`, ainda que idempotentes / no-op (`produtosAlterados: 0`).

### Não-causas / custo baixo nesta barreira

| Item | Evidência |
| --- | --- |
| PRAGMAs de boot | 29–54 ms |
| Enqueue migration/seed (CPU JS) | 33–441 ms (não é o wall SQL) |
| MIP + `listen` | pós-ready; não sustentam sozinhos 16,8 s |

---

## 6. Arquivos inspecionados

| Arquivo | Papel no diagnóstico |
| --- | --- |
| `backend/database.js` | Open, PRAGMA, `inicializarBanco`, stages, drain → `DATABASE_READY` |
| `backend/databaseReadiness.js` | Tracker, idle drain, `runWhenDatabaseReady` |
| `backend/server.js` | Gate pós-DB, MIP, `HTTP_LISTENING` |
| `electron-common.js` | `BACKEND_READY` após listening |
| `backend/lib/migracaoF12Policy.js` | Trabalho F12 no caminho crítico |
| `backend/services/categorias/normalizacaoProdutosCategoriaEspecial.js` | Category no caminho crítico |
| Logs `[CDS-STARTUP]` sessões `2671495f`, `941a289f`, `5a08db9a` | Evidências de duração |
| Relatório PERF-01 (mesma sessão `2671495f`) | Parede 16,8 s OPEN→READY |

**Nenhum arquivo de produto foi modificado nesta sprint.**

---

## 7. Evidências-chave (trechos)

```text
# PERF-01 — parede 16,8 s
DATABASE_OPENING  2026-12-07T02:56:32.107Z  durationMs=15006  startupId=2671495f-...
BACKEND_READY     2026-12-07T02:56:48.907Z  durationMs=31807  startupId=2671495f-...

# Baseline — DATABASE_READY ~4,0 s; F12 3147 ms; pending 656 após SEED
SEED_END          pendingSqlOperations=656  durationMs=108   startupId=941a289f-...
F12_POLICY_END    durationMs=3147           pendingSql=1     startupId=941a289f-...
DATABASE_READY    databaseDurationMs=4013                    startupId=941a289f-...

# Anomalia — open 10,3 s
DATABASE_OPENING_END  durationMs=10320  databaseOpenMs=10319  startupId=5a08db9a-...
```

---

## 8. Recomendação objetiva (sprint corretiva futura)

**Não implementar agora.** Após auditoria/autorização do Tech Lead, priorizar nesta ordem:

1. **Reduzir trabalho no-op no boot quente**  
   Gate de schema/versão (ou “já migrado”) para pular `ALTER`/`CREATE`/`INDEX` e seeds idempotentes quando o schema já está atual — hoje ~650 statements sequenciais por subida. Maior ganho esperado no baseline ~4 s.

2. **Tirar F12 + normalização de categoria do caminho crítico de listen** (ou short-circuit comprovado)  
   Ambos já são majoritariamente espera de fila / no-op; mover para pós-`HTTP_LISTENING` com readiness explícita só se o contrato de negócio permitir — senão, pelo menos detectar “já aplicado” em &lt;10 ms.

3. **Diagnosticar e eliminar open &gt;1 s**  
   Garantir único writer, sem segundo Electron/processo no mesmo DB, e checar contenção WAL/antivirus na pasta do banco oficial. Open de ~10 s transforma sozinho o intervalo OPEN→READY na ordem dos ~16 s.

4. **Telemetria**  
   Tratar `pendingSqlOperations` em `MIGRATION_END`/`SEED_END` como sinal de “ainda não drenado”; opcionalmente emitir `*_SQL_DRAINED` para não confundir enqueue com I/O.

5. **Não** subir `CDS_STARTUP_READINESS_TIMEOUT_MS` / timeouts como “otimização”.

Pacotes sugeridos para o TL (mutuamente encaixáveis):  
- **PERF-04A** — schema gate / skip DDL no-op (maior impacto baseline)  
- **PERF-04B** — defer/skip F12+category no critical path  
- **PERF-04C** — hardening anti-contenção de open (impacto nas paredes ~16 s)

---

## 9. Critérios de aceite (esta sprint)

| Critério | Status |
| --- | --- |
| Cronologia completa OPEN → READY | Atendida (parede PERF-01 + stages `941a` + anomalia open `5a08`) |
| Duração individual das operações | Atendida (tabela §3.2) |
| Causas sustentadas por evidência | Atendidas (§5 A/B/C) |
| Sem alteração funcional / persistência | Atendido |
| Recomendação objetiva para sprint corretiva | Atendida (§8) |

**Otimizações de DDL/F12 (04A/04B): não implementadas nesta entrega.**

---

## 10. Adendo — incidente `SQLITE_STARTUP_TIMEOUT` + correção PERF-04C (autorizada)

**Sessão:** `a7e4bf20-2845-4916-82b7-1345fafd679f` (2026-12-07)  
**Sintoma:** diálogo “Erro ao iniciar o backend” / `SQLITE_STARTUP_TIMEOUT` / 60 000 ms.  
**Estágio:** permaneceu em `DATABASE_OPENING` (`pendingSql: 0`). Open nativo completou depois com `databaseOpenMs ≈ 136 862` e callback `skipped`.

**Causa imediata confirmada:** contenção na **abertura** do `mercadao.db`, não o dreno dos ~650 SQL.  
**Bug agravante:** open tardio após falha fazia `return` sem `db.close()`, podendo deixar handle/lock para a próxima subida.

**Correção aplicada (PERF-04C, sem subir timeout, sem schema/seed):**
1. `backend/database.js` — open tardio após readiness terminal → `DATABASE_LATE_OPEN_AFTER_FAILURE` + `db.close()`; aviso `DATABASE_OPEN_SLOW` aos 5 s.
2. `backend/server.js` — `falharStartupBackend` sempre chama `closeDatabaseAfterStartupFailure` (incluindo falha durante open).
3. `electron-common.js` — `requestSingleInstanceLock()` para evitar 2ª instância no mesmo DB.

**Fora desta correção:** custo baseline ~4 s do dreno DDL/seeds (04A/04B) permanece.
