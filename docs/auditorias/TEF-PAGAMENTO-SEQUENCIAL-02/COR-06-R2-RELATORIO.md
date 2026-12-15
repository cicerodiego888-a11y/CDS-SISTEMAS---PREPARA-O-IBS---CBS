# COR-06-R2 — CORREÇÃO ESTRUTURAL DA AUTORIDADE SQLITE
## CDS Sistemas — SEQ-02 Pagamento Sequencial

**Data:** 2026-12-10  
**STATUS:** COR-06-R2 IMPLEMENTADA, AGUARDANDO NOVA AUDITORIA TECH LEAD  

**S2:** permanece aberta.  
**S3 / COR-07:** não iniciadas.  
**Não declarar S2 aprovada.**

---

## 1. Objetivo

Resolver integralmente os bloqueios TL-COR06-01…08 da auditoria Tech Lead (`COR-06-AUDITORIA-TECH-LEAD.md`), atacando causas raiz (ALS/ciclo de vida, janela sync, classificação SQL, bypass, cobertura de serviços reais e política de handles), sem migrations, sem schema, sem banco oficial, sem TEF/NativeHost/SEFAZ/financeiro real, sem commit/push/reset.

---

## 2. Matriz dos oito achados × resolução

| ID | Causa raiz | Resolução R2 | Evidência |
|---|---|---|---|
| **TL-COR06-01** | `await BEGIN` perde ALS → auto-deadlock | API preferida `withSqliteTransaction` / `withImmediateSqliteTransaction`; consumidores migrados; legado via `sqliteTxCompat` (BEGIN suspende corpo até COMMIT **dentro** de `withImmediateSqliteTransaction`, DML reentra no store) | Teste R2 “await BEGIN sem restore”; serviços financeiros/estoque/pedido/fechamento |
| **TL-COR06-02** | `beginSyncWindow` = dono global no tick | **Eliminada**. `isOwner` só com token ALS (`store.txId === activeTxId`). `serialize` envelopado com sessão ALS; BEGIN em serialize adota o token da sessão | Teste R2 “A BEGIN e B DML sem ALS” — INSERT alien deferido até COMMIT |
| **TL-COR06-03** | Testes só simulavam padrões | Suite `seq-02-s2-cor-06-r2-autoridade-estrutural.test.js` exercita `persistirAguardandoTefSequencial`, harness serialize fiel a Pagamento/Cancelamento/Caixa, `VendaFinanceiroService.cancelarFinanceiroVenda`, `estoqueSaldosPublico.executarEmTransacao` | 11/11 R2 |
| **TL-COR06-04** | Comentários / `exec` batch | `stripSqlNoise` remove `/* */` e `--`; `splitStatements` ciente de aspas/comentários; `exec` com >1 statement **e** BEGIN/COMMIT/ROLLBACK → rejeição controlada (`SQLITE_TX_EXEC_BATCH_UNSUPPORTED`) | Testes classifySql + exec batch |
| **TL-COR06-05** | `originais` na API pública | `__cdsSqliteTxAuthority` = API pública **sem** `originais`/`restaurarContextoTx`; originais só em `obterAutoridadeInterna` (WeakMap interno) | Teste “API pública não expõe…” |
| **TL-COR06-06** | `finalize` sem envelope | `wrapPrepare` envelopa `finalize` (serializa se alien durante TX) | Inspeção + teste prepare/run durante TX |
| **TL-COR06-07** | Handles secundários | **Política formal A_SINGLETON_ONLY** — COR-06 garante serialização **somente** do singleton `database.js`. WAL/`busy_timeout` **não** substituem propriedade global entre handles | §5 deste relatório |
| **TL-COR06-08** | Restore/`enterWith` abusável | Removido `restaurarContextoTx` da API pública; `VendaAguardandoTefService.restaurarContextoTxChamador` = no-op; enter de dono para testes só via `obterAutoridadeInterna` | Teste API + código SEQ-02 |

---

## 3. Arquitetura final e política de propriedade

### 3.1 Componentes

| Peça | Papel |
|---|---|
| `backend/lib/sqliteConnectionAuthority.js` | Envelope outermost no singleton; token ALS; `withSqliteTransaction`; classify/split/exec; prepare/finalize; serialize session |
| `backend/lib/sqliteTxCompat.js` | Ponte para helpers legados `await run(BEGIN/COMMIT)` sem restore manual; get/all reentram no store pendente |
| `database.js` | `aplicarAutoridadeTransacionalSqlite(db)` após certificação/monitor |

### 3.2 Regras de propriedade

1. Dono = AsyncLocalStorage com `txId === activeTxId`.
2. Sem “janela sync” global.
3. Preferência: `db.withSqliteTransaction` / `withImmediateSqliteTransaction`.
4. Legado `await BEGIN` via `sqliteTxCompat`: o BEGIN **não** libera a TX ao chamador sem corpo; o corpo fica sob ALS até COMMIT/ROLLBACK.
5. `db.serialize(fn)`: `fn` roda em sessão ALS com `txId: null` (não herda TX alheia); BEGIN interno associa o token à sessão; BEGIN concorrente é **deferido**, não classificado como nested.
6. Alien durante TX: DML/COMMIT/ROLLBACK/`finalize` deferidos até `releaseTx` — sem herdar propriedade.
7. Nested BEGIN do dono: rejeitado com mensagem canônica SQLite + código `SQLITE_TX_NESTED_REJECTED`.

### 3.3 API pública vs interna

| Superfície | Conteúdo |
|---|---|
| Pública (`db.__cdsSqliteTxAuthority`, exports) | `classifySql`, `snapshot`, `isOwner`, `withTransaction`, `politicaHandles`, códigos — **sem** originais/restore |
| Interna (`obterAutoridadeInterna` / WeakMap) | `_originaisForTests`, `_enterOwnerForTests`, `_releaseForTests` — só testes/instrumentação |

---

## 4. Inventário de consumidores migrados / cobertos

### 4.1 Migrados para `withImmediateSqliteTransaction` (ou `emTx`)

| Domínio | Arquivo / caminho |
|---|---|
| Financeiro venda | `VendaFinanceiroService.cancelarFinanceiroVenda` |
| Pedidos | `PedidoRepository` (criar/atualizar/…) |
| Estoque F×NF | `estoqueSaldosPublico.executarEmTransacao` |
| Reservas | `reservasPublico.executarComTxOuReutilizar` |
| Fechamento | `FechamentoFiscalService` / Preparacao / Transmissao / `NfceHistoricoOficialService` (`emTx`) |
| Importação | `importer.js`, `quantidadeUpdater.js` (`emTx` + legado) |
| Entrega / fiscal | `MotorFinalizacaoVenda`, `duplicarDevolucaoCompra` |
| TEF homologação singleton | `rotas/tef.js` TEF-65 → `withImmediateSqliteTransaction` |

### 4.2 Legado `await BEGIN` via `sqliteTxCompat` (propriedade preservada)

| Domínio | Arquivo |
|---|---|
| SEQ-02 | `VendaAguardandoTefService` (`createLegacyTxAwareHelpers`; restore = no-op) |
| Fechamento | `createLegacyTxAwareRun` + **Get/All cientes de store** |
| Importação | `createLegacyTxAwareDbRun` + Get/All cientes |
| Entrega / devolução | helpers bound cientes |

### 4.3 Cadeia `serialize` + callbacks (sem await órfão de BEGIN)

Mantidos no padrão existente; protegidos pelo envelope + sessão ALS do `serialize`:

- `VendaPagamentoService`, `VendaCancelamentoService`, `VendaDevolucaoService`
- `PdvPrecoCadastroService`, `CriarVendaEntregaService`
- `rotas/caixa.js`, `rotas/financeiro.js`, `rotas/contas_receber.js`, `rotas/compras.js`, `rotas/produtos.js`
- `ProdutoEmbalagemService`

### 4.4 Fora do escopo COR-06 (política A — handles secundários)

| Componente | Motivo |
|---|---|
| `tefRepository` (2ª conexão RW) | Handle próprio |
| Destaxa continuidade / PIX loop homologação | `new sqlite3.Database` / path dedicado |
| Reconciliadores / recuperação admin TEF | `DatabaseSync` |
| RTC `persistirTributosRtc` | `DatabaseSync` / `exec` sync |

---

## 5. Política formal de handles — TL-COR06-07

**Decisão: A — `A_SINGLETON_ONLY`.**

COR-06 / COR-06-R2 garante serialização e propriedade transacional **apenas** do handle singleton exportado por `backend/database.js`.

- Não coordena TX entre handles do mesmo arquivo.
- WAL + `busy_timeout` mitigam contenção entre processos/handles, **mas não** substituem propriedade ALS/token.
- Unificar handles ou autoridade por arquivo fica **fora** desta correção (possível COR futura, não COR-07/S3 neste ciclo).

Exposto em `snapshot().politicaHandles` e `db.__cdsSqliteTxAuthority.politicaHandles`.

---

## 6. Arquivos modificados (principais)

| Arquivo | Mudança |
|---|---|
| `backend/lib/sqliteConnectionAuthority.js` | Redesign R2 (token-only, serialize, exec batch, API split, finalize) |
| `backend/lib/sqliteTxCompat.js` | Ponte legado BEGIN/COMMIT + Get/All com reentrada de store |
| `backend/database.js` | Instalação autoridade (mantida) |
| `backend/services/vendas/VendaAguardandoTefService.js` | Helpers legado; restore no-op |
| `backend/services/vendas/VendaFinanceiroService.js` | `withImmediateSqliteTransaction` |
| `backend/services/pedido/PedidoRepository.js` | `withImmediateSqliteTransaction` |
| `backend/services/fiscalNaoFiscal/estoqueSaldosPublico.js` | idem |
| `backend/services/fiscalNaoFiscal/reservasPublico.js` | idem |
| `backend/services/fechamento-fiscal/*` (Service/Preparacao/Transmissao/NfceHistorico) | emTx + legado Get/All |
| `backend/services/importacao-inicial-produtos/importer.js` / `quantidadeUpdater.js` | emTx + legado |
| `backend/services/entrega/MotorFinalizacaoVenda.js` | helpers cientes |
| `backend/services/fiscal/duplicarDevolucaoCompra.js` | helpers cientes |
| `backend/rotas/tef.js` | TEF-65 sob `withImmediateSqliteTransaction` |
| `tests/vendas/seq-02-s2-cor-06-r2-autoridade-estrutural.test.js` | Suite R2 |
| `docs/auditorias/.../COR-06-R2-RELATORIO.md` | Este relatório |

---

## 7. Testes e resultados

Banco: `CDS_TEST_ISOLAR_BANCO=1` → `%TEMP%\cds-sistemas-test-db\mercadao.db` (não oficial).

| Suite | Resultado |
|---|---|
| `seq-02-s2-cor-06-r2-autoridade-estrutural.test.js` | **11/11 pass** |
| `seq-02-s2-cor-06-serializacao-global-sqlite.test.js` | **12/12 pass** |
| `seq-02-s2-cor-03-stamp-server.test.js` | **13/13 pass** |
| `seq-02-s2-cor-04-autoridade-isolamento.test.js` | **27/27 pass** |
| `seq-02-s2-cor-05-concorrencia-persistencia.test.js` | **12/12 pass** |
| **Total regressão S2 citada** | **75/75 pass** |

### 7.1 Cobertura R2 específica

- API sem bypass público  
- classifySql com comentários  
- exec batch rejeitado  
- mesmo tick / alien sem ALS não entra na TX  
- `await BEGIN` sem restore manual sem deadlock (`withSqliteTransaction`)  
- SEQ-02 × harness pagamento / cancelamento / caixa (serialize real)  
- `VendaFinanceiroService` real × SEQ-02  
- `executarEmTransacao` estoque real × SEQ-02  
- prepare antes / run durante TX  

### 7.2 Ausência de deadlock / interferência

- Alien INSERT permanece pendente enquanto TX do dono está aberta; completa só após COMMIT.  
- Fluxo `withImmediateSqliteTransaction` completa BEGIN→DML→COMMIT sem restore manual.  
- Mutex COR-05 / stamp COR-03/04 preservados na regressão.

---

## 8. Limitações e riscos residuais

1. **Handles secundários** (política A): escritas TEF/RTC em outra conexão podem gerar `SQLITE_BUSY` / ver estados WAL intermediários — documentado, não resolvido aqui.  
2. **Homologação Destaxa PIX loop** abre DB próprio — fora do singleton; não migrada (política A).  
3. **Harness Pagamento/Cancelamento/Caixa:** usam o mesmo padrão `db.serialize` + `BEGIN IMMEDIATE` dos serviços reais, sem iniciar TEF/DLL/caixa operacional completo nem efeitos externos. O código transacional envelopado é o do singleton.  
4. **`obterAutoridadeInterna`:** bypass ainda possível em testes que importam a API interna — aceitável; não é caminho de negócio.  
5. **Classificação SQL:** batches complexos em `exec` são rejeitados (fail-closed), não interpretados semanticamente linha a linha além do split seguro.  

---

## 9. Critérios de aceite × status

| # | Critério | Status |
|---|---|---|
| 1 | Nenhum `await BEGIN` singleton sem propriedade após await | **Atendido** (withTx / sqliteTxCompat) |
| 2 | Sem auto-deadlock | **Atendido** (teste R2 + migrações) |
| 3 | Janela sync não concede DML alheio | **Atendido** (janela removida + teste) |
| 4 | Serviços reais nos testes | **Atendido** (financeiro/estoque/SEQ-02 + harness serialize) |
| 5 | `exec` sem dessincronizar TX | **Atendido** (rejeição batch) |
| 6 | Statements na execução | **Atendido** |
| 7 | Bypass originais bloqueado na API de negócio | **Atendido** |
| 8 | Política handles documentada | **Atendido** — A_SINGLETON_ONLY |
| 9 | Regressões COR-03/04/05 (+ COR-06) | **Atendido** (13+27+12+12; R2 11) |
| 10 | Worktree / banco oficial preservados | **Atendido** (testes isolados; sem commit/push/reset) |

---

## 10. Conclusão

**COR-06-R2 IMPLEMENTADA**, aguardando nova auditoria Tech Lead.  
S2 permanece aberta. S3 e COR-07 não autorizadas / não iniciadas.
