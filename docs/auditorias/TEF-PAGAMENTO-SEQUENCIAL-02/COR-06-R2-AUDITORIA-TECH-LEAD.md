# COR-06-R2 — AUDITORIA INDEPENDENTE TECH LEAD
## Validação da correção estrutural da autoridade SQLite

**Data:** 2026-12-10  
**Modo:** SOMENTE LEITURA — sem correções, sem COR-07, sem S3, sem migration/TX real/SEFAZ/commit  
**Escopo:** implementação R2 (`sqliteConnectionAuthority.js`, `sqliteTxCompat.js`, instalação em `database.js`), inventário de consumidores, testes isolados, política de handles  
**Referências:** `COR-06-R2-RELATORIO.md`, `COR-06-AUDITORIA-TECH-LEAD.md` (REPROVADA)

---

## VEREDICTO: APROVADA COM RESSALVAS NÃO BLOQUEANTES

A COR-06-R2 **resolve os bloqueios P0/P1 estruturais** da auditoria anterior (perda de ALS após `await BEGIN`, `beginSyncWindow` global, bypass público via `originais`/`restaurarContextoTx`, lacunas graves de `exec`/comentários/`finalize`, e ausência de API única de propriedade).

A serialização do **singleton** está comprovada por inspeção + **75/75** testes reexecutados nesta auditoria em banco isolado.

**Não encerrar S2.** **Não autorizar S3 / COR-07.**  
Ressalvas abaixo **não** reabrem os P0 anteriores, mas devem constar do aceite e de qualquer COR futura fora deste ciclo.

---

## 1. Propriedade transacional (inspeção)

### 1.1 Instalação

| Item | Evidência | Avaliação |
|---|---|---|
| Envelope outermost | `database.js` chama `aplicarAutoridadeTransacionalSqlite` **após** certificação SQL e PerformanceMonitor | OK |
| Métodos cobertos | `run/get/all/each/exec/prepare` (+ stmt `run/get/all/each/finalize`) + `serialize` | OK |
| Token ALS | `isOwner` = `store.txId === activeTxId` apenas | OK — **sem** `beginSyncWindow` |
| API preferida | `withSqliteTransaction` / `withImmediateSqliteTransaction` com ALS do corpo ao COMMIT/ROLLBACK | OK |
| Liberação | `releaseTx` em settle de COMMIT/ROLLBACK; ROLLBACK em `catch` de `withTransaction` | OK |
| Nested dono | rejeição `SQLITE_TX_NESTED_REJECTED` + msg canônica | OK |
| Alien | DML/COMMIT/ROLLBACK/`finalize` deferidos até `releaseTx` | OK (teste R2 alien) |

### 1.2 Ciclo de vida ALS

| Cenário | Comportamento observado (inspeção) | Risco |
|---|---|---|
| `withSqliteTransaction` | BEGIN → `storage.run(store, work)` → COMMIT/ROLLBACK no mesmo store | Baixo |
| `serialize` | sessão com `txId: null`; BEGIN adota token na sessão; concorrente **defere** (não herda `activeTxId`) | Baixo — correção crítica vs nested falso |
| Callback SQLite | `bindCallback` religa store do dono | Baixo |
| `setTimeout` sob callback do dono | ALS Node propaga — DML/COMMIT permanecem donos sem restore manual | Baixo em cadeia típica |
| `Promise.all` cross-módulo | Waiters + defer; testes COR-06/R2 | Baixo no singleton |
| Caller externo assume dono | Sem restore público; sem janela sync | Mitigado; ver achado R2-02 |

### 1.3 Lacuna residual de desenho (`ownerStoreForBind`)

Após `claimBeginSync`, se **não** há store ALS, o envelope atribui o token ao callback (`txHeld && !store`). Isso é **necessário** para BEGIN fora de `serialize`/`withTransaction`, e `handleOther` só chega a `invokeOriginal` se já `isOwner` — portanto DML alienígena síncrono **não** recebe o token.

Avaliação: aceitável; risco residual baixo (P2) se no futuro algum caminho chamar `invokeOriginal` sem a guarda de `isOwner`.

---

## 2. Inventário de consumidores × relatório R2

### 2.1 Singleton — `await BEGIN` / helpers async

| Consumidor | Estado real | Relatório R2 |
|---|---|---|
| `VendaAguardandoTefService` | `createLegacyTxAwareHelpers` + BEGIN via compat; restore = no-op | 4.2 — **OK** |
| `VendaFinanceiroService` | `withImmediateSqliteTransaction` | 4.1 — **OK** |
| `PedidoRepository` | `withImmediateSqliteTransaction` | 4.1 — **OK** |
| `estoqueSaldosPublico` | `withImmediateSqliteTransaction` | 4.1 — **OK** |
| `reservasPublico` | join se `isOwner`, senão `withImmediate` | 4.1 — **OK** |
| `FechamentoFiscal*` / `NfceHistorico*` | `emTx` + `createLegacyTxAwareRun/Get/All` | 4.1/4.2 — **OK** |
| `FechamentoFiscalPreparacaoService` | ainda `await run(BEGIN)` via compat + get/all cientes | 4.2 — **OK** |
| Importação (`importer`, `quantidadeUpdater`) | compat run/get/all | 4.1/4.2 — **OK** |
| `MotorFinalizacaoVenda` / `duplicarDevolucaoCompra` | helpers cientes | 4.1/4.2 — **OK** |
| `rotas/tef.js` TEF-65 | `withImmediateSqliteTransaction` | 4.1 — **OK** |

**Nenhum `await BEGIN` no singleton sem ponte compat ou `withImmediate` foi encontrado** nesta revarredura (diferente da auditoria COR-06 original).

### 2.2 Singleton — `serialize` + callbacks

Confirmados e alinhados a 4.3:

- `VendaPagamentoService`, `VendaCancelamentoService`, `VendaDevolucaoService`
- `PdvPrecoCadastroService`, `CriarVendaEntregaService`
- `rotas/caixa.js`, `financeiro.js`, `contas_receber.js`, `compras.js`
- `ProdutoEmbalagemService` (`BEGIN TRANSACTION` em serialize)

**Nota de inventário (não bloqueante):** `rotas/produtos.js` também abre `BEGIN IMMEDIATE` em **callback direto** (fora de `serialize` em trecho de POST). Continua coberto pelo envelope + bind de callback; o relatório R2 agrupa sob “serialize + callbacks” de forma **ligeiramente imprecisa**, mas o caminho não está desprotegido.

### 2.3 Fora do singleton (política A)

| Handle | Autoridade? | Relatório |
|---|---|---|
| `tefRepository` 2ª conexão | Não | 4.4 — OK |
| Destaxa continuidade / PIX loop | Não (`new sqlite3.Database`) | 4.4 — OK |
| Reconciliadores / recuperação admin | Não (`DatabaseSync`) | 4.4 — OK |
| RTC `persistirTributosRtc` | Não | 4.4 — OK |
| `rotas/tef.js` trechos `DatabaseSync` | Não | coerente com A |

**Política `A_SINGLETON_ONLY`:** presente em código (`politicaHandles`), snapshot e documentação R2. Nenhum consumidor secundário inspecionado afirma estar sob a autoridade do singleton de forma enganosa nos comentários de política R2; o risco é operacional (BUSY/WAL), não de falsa propriedade ALS.

---

## 3. Serviços reais × testes (classificação rigorosa)

| Cenário pedido / coberto | Classificação | Evidência |
|---|---|---|
| `persistirAguardandoTefSequencial` | **A — função real** | R2 + COR-06 |
| `VendaFinanceiroService.cancelarFinanceiroVenda` | **A — função real** | R2 |
| `estoqueSaldosPublico.executarEmTransacao` | **A — função real** | R2 |
| SEQ-02 × “Pagamento” | **B — harness** `txPagamentoRealStyle` (serialize+BEGIN+timer) | R2 — **não** chama `VendaPagamentoService` |
| SEQ-02 × “Cancelamento” | **B — harness** | idem |
| SEQ-02 × “Caixa” | **B — harness** | idem |
| API / classify / exec / stmt | **C — estrutural** | R2 |
| COR-03/04/05 | **A/C mistos** do escopo stamp/concorrência (não autoridade global) | regressão |

O relatório R2 **admite** harness em §8.3. O briefing R2 autorizava harness fiel quando o serviço real não isola sem TEF/caixa/SEFAZ.  
**Conclusão:** TL-COR06-03 deixa de ser bloqueador **desde que** não se apresente harness como execução de `VendaPagamentoService` / cancelamento / caixa reais — o que esta auditoria **não** faz. Cobertura A para pagamento/cancelamento/caixa **permanece incompleta** (ressalva).

Não há teste A para: `PedidoRepository`, `FechamentoFiscalService`, `NfceHistoricoOficialService`, rotas reais de caixa/compras/CR nesta suíte.

---

## 4. sqliteTxCompat (legado)

### 4.1 Mecânica

1. `await BEGIN` → inicia `withImmediateSqliteTransaction` e **suspende** o corpo em `await gate`.  
2. Resolve o Promise do BEGIN ao chamador **com TX já sob ALS interno**.  
3. DML/`get`/`all` reentram via `storage.run(pending.store, …)`.  
4. `COMMIT` → `resolveBody()` → withTx faz COMMIT real.  
5. `ROLLBACK` → `rejectBody` → withTx faz ROLLBACK.  
6. Nested legado (`pending` já existe) → rejeição controlada.

**Não há espera circular** no caminho feliz: o chamador não aguarda a si mesmo; aguarda o gate interno.

### 4.2 Riscos

| Risco | Avaliação |
|---|---|
| Exceção entre BEGIN e COMMIT **sem** `ROLLBACK` no `catch` | **Hang**: gate nunca fecha; `txHeld` permanece; fila de waiters cresce | Ver achado R2-03 |
| `get`/`all` sem helper ciente | Evitado nos arquivos migrados (agora usam Get/All compat) | Mitigado |
| Sempre `IMMEDIATE` mesmo se SQL for `BEGIN` deferred | Semântica ligeiramente mais agressiva | P2 cosmético nos sites atuais (usam IMMEDIATE) |

Caminhos SEQ-02 / Fechamento Preparação / importação inspecionados possuem `try/finally` ou `catch` com ROLLBACK — adequados.

---

## 5. Statements e `exec`

| Requisito | Evidência | Status |
|---|---|---|
| Comentários bloco/linha | `stripSqlNoise`; teste R2 | OK |
| `BEGIN /*x*/ IMMEDIATE` | classifica BEGIN | OK |
| `exec` batch com TX | rejeição `SQLITE_TX_EXEC_BATCH_UNSUPPORTED` | OK fail-closed |
| prepare antes / run na TX | teste R2 + `handleOther` na execução | OK |
| run alien durante TX | defer | OK |
| `finalize` alien | envelopado + defer | OK |
| Batch `exec` multi **sem** TX keywords | passa ao native sem tracking por statement | Aceitável / residual baixo |

---

## 6. Testes — reexecução desta auditoria

**Ambiente:** `CDS_TEST_ISOLAR_BANCO=1`, `NODE_ENV=test` (temp DB — não oficial).  
**Modo:** sequencial por arquivo. **Sem alteração** de testes ou código.

| Suite | Resultado |
|---|---|
| `seq-02-s2-cor-06-r2-autoridade-estrutural.test.js` | **11/11** |
| `seq-02-s2-cor-06-serializacao-global-sqlite.test.js` | **12/12** |
| `seq-02-s2-cor-03-stamp-server.test.js` | **13/13** |
| `seq-02-s2-cor-04-autoridade-isolamento.test.js` | **27/27** |
| `seq-02-s2-cor-05-concorrencia-persistencia.test.js` | **12/12** |
| **Total** | **75/75** |

### Dependência de timers / restore

- Suítes R2/COR-06 usam `setTimeout`/`sleep` em harnesses.  
- **Não** dependem mais de `restaurarContextoTx` (API pública ausente; no-op nos testes COR-06).  
- Funcionamento com timer apoia-se na **propagação ALS** do Node a partir do callback do dono — válido, porém sensível a refatorações que quebrem o async resource.  
- Asserções temporais (`alienDone` após 25 ms) são **potencialmente flaky** sob carga extrema (P2).

Reprodutibilidade nesta máquina/auditoria: **confirmada (75/75).**

---

## 7. Matriz TL-COR06-01…08 (fechamento)

| ID anterior | Status pós-R2 | Notas |
|---|---|---|
| TL-COR06-01 | **Resolvido** | withTx + compat; inventário singleton limpo |
| TL-COR06-02 | **Resolvido** | janela sync eliminada; teste alien |
| TL-COR06-03 | **Parcial / ressalva** | A para SEQ-02/financeiro/estoque; B para pag/canc/caixa |
| TL-COR06-04 | **Resolvido** | classify + exec fail-closed |
| TL-COR06-05 | **Resolvido na API pública** | residual: API interna/`storage` export (R2-02) |
| TL-COR06-06 | **Resolvido** | `finalize` envelopado |
| TL-COR06-07 | **Aceito formalmente (A)** | documentado; não bloqueia |
| TL-COR06-08 | **Resolvido na superfície de negócio** | sem restore público; residual enter via export interno |

---

## 8. Achados desta auditoria

### TL-COR06-R2-01 — Harness B ainda substitui serviços reais de Pagamento/Cancelamento/Caixa

| Campo | Conteúdo |
|---|---|
| **Prioridade** | **P1** (não bloqueante ao critério R2 com harness documentado) |
| **Arquivo** | `tests/vendas/seq-02-s2-cor-06-r2-autoridade-estrutural.test.js` |
| **Evidência** | `txPagamentoRealStyle` / `txCancelamentoRealStyle` / `txCaixaRealStyle` — não importam os services |
| **Reprodução** | Inspeção do teste × `VendaPagamentoService.js` |
| **Impacto** | Não prova regressão dentro da lógica de negócio desses services; prova o padrão serialize+BEGIN no singleton |
| **Bloqueia COR-06-R2?** | **Não** (autorizado + documentado); bloqueia alegação de “serviço real completo” |

### TL-COR06-R2-02 — Superfície interna exportável (`storage`, `obterAutoridadeInterna`)

| Campo | Conteúdo |
|---|---|
| **Prioridade** | **P2** |
| **Arquivo** | `sqliteConnectionAuthority.js` `module.exports` |
| **Evidência** | Export de `storage` e `obterAutoridadeInterna` (WeakMap com `_originaisForTests` / `_enterOwnerForTests`) |
| **Reprodução** | `require('.../sqliteConnectionAuthority')` + `storage.enterWith({ txId: auth.getActiveTxId() })` ou `_originaisForTests.run` |
| **Impacto** | Bypass consciente por código que importe o módulo; não é caminho típico de rotas |
| **Bloqueia?** | **Não** |

### TL-COR06-R2-03 — Legado compat: exceção sem ROLLBACK pode prender a TX

| Campo | Conteúdo |
|---|---|
| **Prioridade** | **P1** residual |
| **Arquivo** | `sqliteTxCompat.js` (`await gate` dentro de `withImmediateSqliteTransaction`) |
| **Evidência** | Inspeção: gate só fecha em COMMIT/ROLLBACK legado |
| **Reprodução** | `await run(BEGIN)` → throw sem `catch` com ROLLBACK → hang + `txHeld` |
| **Impacto** | Deadlock global do singleton se algum consumidor legado omitir ROLLBACK |
| **Bloqueia?** | **Não** para sites migrados inspecionados (têm catch); risco de regressão futura |

### TL-COR06-R2-04 — Inventário R2 omite precisão de `produtos.js` (BEGIN callback fora de serialize)

| Campo | Conteúdo |
|---|---|
| **Prioridade** | **P3** documentação |
| **Arquivo** | `rotas/produtos.js` (~2514) |
| **Evidência** | `db.run('BEGIN IMMEDIATE', cb)` sem `serialize` no trecho |
| **Impacto** | Nenhum desprotegido; apenas imprecisão do relatório |
| **Bloqueia?** | **Não** |

### TL-COR06-R2-05 — Asserções temporais em testes de defer alienígena

| Campo | Conteúdo |
|---|---|
| **Prioridade** | **P2** |
| **Arquivo** | testes R2/COR-06 |
| **Evidência** | `sleep(25)` + `alienDone === false` |
| **Impacto** | Flake teórico; nesta reexecução: estável |
| **Bloqueia?** | **Não** |

---

## 9. Critérios de aceite R2 × auditoria

| # | Critério | Veredito auditoria |
|---|---|---|
| 1 | `await BEGIN` com propriedade | **OK** (withTx/compat) |
| 2 | Sem auto-deadlock | **OK** nos caminhos cobertos; residual R2-03 |
| 3 | Sem DML alien na janela sync | **OK** (janela removida) |
| 4 | Serviços reais nos testes | **Parcial** — A + B documentado |
| 5 | `exec` sem dessincronizar | **OK** |
| 6 | Statements na execução | **OK** |
| 7 | Bypass originais na API de negócio | **OK** pública; residual R2-02 |
| 8 | Política handles | **OK** `A_SINGLETON_ONLY` |
| 9 | Regressões 03/04/05 (+06/R2) | **OK 75/75** reexecutados |
| 10 | Worktree / DB oficial | **OK** (isolado; sem commit/push) |

---

## 10. Restrições cumpridas

- Sem alteração de implementação/testes/schema.  
- Sem migration, banco oficial, TEF/NativeHost/DLL, SEFAZ, financeiro real.  
- Sem commit/push/reset/descarte.  
- COR-07 / S3 não iniciados.  
- Única entrega: este relatório.

---

## 11. Conclusão

| Pergunta | Resposta |
|---|---|
| Os bloqueios TL-COR06-01/02/04/05/06/08 foram efetivamente resolvidos? | **Sim** (com residual P2 de superfície interna) |
| TL-COR06-03? | **Parcialmente** — suficiente sob a cláusula de harness do briefing R2 |
| TL-COR06-07? | **Aceito** como política A |
| Pode-se declarar COR-06-R2 estruturalmente válida? | **Sim, com ressalvas não bloqueantes** |
| Encerrar S2 / liberar S3? | **Não** |

**VEREDICTO FINAL: APROVADA COM RESSALVAS NÃO BLOQUEANTES.**
