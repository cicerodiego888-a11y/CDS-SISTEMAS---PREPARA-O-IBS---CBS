# COR-06 — SERIALIZAÇÃO GLOBAL DA CONEXÃO SQLITE
## CDS Sistemas — SEQ-02 Pagamento Sequencial

**Data:** 2026-12-10  
**Autoridade:** implementação exclusiva COR-06 (P0 / bloqueador S2)  
**STATUS:** COR-06 IMPLEMENTADA, AGUARDANDO AUDITORIA TECH LEAD  

**Não declarar S2 aprovada. Não liberar S3. COR-07 não iniciada.**

---

## 1. Objetivo

Eliminar interferência transacional entre módulos que compartilham a conexão SQLite singleton (`backend/database.js`), de modo que:

- nenhuma TX alheia faça `COMMIT`/`ROLLBACK` cruzado;
- não exista caminho de `BEGIN`/`COMMIT`/`ROLLBACK` na conexão singleton que contorne a autoridade;
- o mutex opt-in exclusivo do SEQ-02 (COR-05) deixe de ser a única proteção;
- `ROLLBACK` cego de TX sem propriedade comprovada seja eliminado.

---

## 2. Inventário — antes

### 2.1 Singleton

| Item | Estado pré-COR-06 |
|---|---|
| Handle | Um `sqlite3.Database` por processo (`database.js`) |
| WAL / `busy_timeout` | Sim / 30000 |
| Certificação SQL | `aplicarCertificacaoSql` (outer wraps run/get/all/prepare) |
| Mutex COR-05 | **Somente** `VendaAguardandoTefService.withSharedSqliteConnLock` |
| `beginImmediateSafe` | Em falha “TX já ativa”, fazia **ROLLBACK cego** e reabria BEGIN |

### 2.2 Consumidores de TX na conexão singleton (inventário)

Arquivos com `BEGIN` / `BEGIN IMMEDIATE` / `BEGIN TRANSACTION` no backend (pré/pós — mesmos sites de chamada; a autoridade passa a interceptá-los no handle):

| Domínio | Arquivos |
|---|---|
| SEQ-02 / vendas | `VendaAguardandoTefService`, `VendaPagamentoService`, `VendaCancelamentoService`, `VendaFinanceiroService`, `VendaDevolucaoService`, `PdvPrecoCadastroService` |
| Caixa / financeiro / CR | `rotas/caixa.js`, `rotas/financeiro.js`, `rotas/contas_receber.js` |
| Compras / produtos | `rotas/compras.js`, `rotas/produtos.js`, importação inicial, `ProdutoEmbalagemService` |
| Entrega | `CriarVendaEntregaService`, `MotorFinalizacaoVenda` |
| Fiscal / estoque / F×NF | `FechamentoFiscal*`, `NfceHistoricoOficialService`, `estoqueSaldosPublico`, `reservasPublico`, `duplicarDevolucaoCompra` |
| Pedido / comercial | `PedidoRepository`, `MotorComercialService` |
| TEF (singleton) | `rotas/tef.js` (trechos), fluxos que usam `require('../../database')` |
| Destaxa (quando usa singleton) | `destaxaContinuidadePersistencia`, etc. |

### 2.3 Conexões adicionais (fora do singleton — documentadas, não “integradas” como mesmo handle)

| Componente | Observação |
|---|---|
| `tefRepository` | Frequentemente abre **2ª conexão** RW para evidências/transações TEF |
| Reconciliadores administrativos TEF | `prepare('BEGIN IMMEDIATE')` em handle próprio / dedicado |
| RTC `persistirTributosRtc` | API sync (`DatabaseSync` / `db.exec`) — **não** é o `sqlite3` singleton async |
| Locks locais (ex.: `FechamentoFiscalTransmissaoService.comLockTransmitir`) | Mutex por `fechamentoId`; agora **subordinado** à serialização do handle quando usam o singleton |

### 2.4 Riscos pré-COR-06 (confirmados na auditoria geral)

- TX de pagamento/cancelamento/caixa intercalava `BEGIN`/`ROLLBACK` com SEQ-02 na mesma conexão.
- `beginImmediateSafe` podia dar `ROLLBACK` em TX que não era do serviço.
- Reentrância do mutex COR-05 sem política explícita (risco de deadlock).
- Os 119 testes pré-existentes **não** provavam serialização global.

---

## 3. Arquitetura transacional adotada

### 3.1 Autoridade central

**Arquivo:** `backend/lib/sqliteConnectionAuthority.js`  
**Instalação:** `aplicarAutoridadeTransacionalSqlite(db)` no final de `database.js` (**outermost**, depois de certificação SQL e PerformanceMonitor).

Instrumenta no singleton: `run`, `get`, `all`, `each`, `exec`, `prepare` (+ statements).

```text
Chamador (qualquer módulo)
    → db.run/get/all/exec/prepare  (envelope COR-06)
        → certificação SQL / monitor
            → sqlite3 nativo
```

### 3.2 Propriedade e ciclo de vida

| Evento | Comportamento |
|---|---|
| `BEGIN` / `BEGIN IMMEDIATE` | Reivindica TX (`txHeld` + `activeTxId`). Terceiros com TX aberta **aguardam** liberação (não intercalam). |
| DML/SELECT durante TX | Só o **dono** (ALS / janela sync pós-BEGIN). Terceiros aguardam. |
| `COMMIT` / `ROLLBACK` | Somente dono. Terceiro **não executa** na TX alheia; após liberação, tentativa órfã é rejeitada (`SQLITE_TX_*_SEM_DONO`). |
| BEGIN aninhado (mesmo dono, ALS de trabalho) | Rejeitado com mensagem SQLite-compatível + `SQLITE_TX_NESTED_REJECTED` (permite join opt-in em `reservasPublico`). |
| Erro no BEGIN | Libera propriedade; conexão não fica “presa”. |
| Erro no COMMIT/ROLLBACK | Libera propriedade após tentativa (evita hold infinito). |

### 3.3 Reentrância / aninhamento (política explícita)

1. **Join consciente:** `db.withSqliteTransaction(fn)` — se já somos donos, executa `fn` sem novo `BEGIN` (`joined: true`).
2. **BEGIN aninhado cru:** rejeição controlada (sem deadlock; sem ROLLBACK cego).
3. **Janela sync (`beginSyncWindow`):** cobre o padrão `db.serialize(() => { db.run('BEGIN'); db.run('INSERT'); })` **sem** `enterWith` no claim (que vazaria ALS para siblings de `Promise.all`).
4. **ALS:** callbacks SQLite são religados com `AsyncLocalStorage`; após `await BEGIN` o chamador deve restaurar contexto (`restaurarContextoTx` / `restaurarContextoTxChamador` no SEQ-02).

### 3.4 API pública adicional no singleton

- `db.withSqliteTransaction(fn, { immediate })`
- `db.withSqliteConnectionLock(fn)`
- `db.__cdsSqliteTxAuthority` (snapshot / testes)

Contratos públicos dos serviços de venda foram preservados.

### 3.5 O que COR-06 **não** é

- Não é mutex só do SEQ-02.
- Não basta um mutex em `database.js` deixando `db.run('BEGIN')` sem interceptação — o envelope **impede bypass** no handle instrumentado.
- Não migra conexões secundárias TEF/RTC sync para o mesmo objeto (são handles distintos; inventariadas).

---

## 4. Arquivos modificados

| Arquivo | Mudança |
|---|---|
| `backend/lib/sqliteConnectionAuthority.js` | **Novo** — autoridade transacional |
| `backend/database.js` | Instala autoridade outermost no singleton |
| `backend/services/vendas/VendaAguardandoTefService.js` | Remove mutex COR-05 + ROLLBACK cego; BEGIN via autoridade; restore ALS no chamador; `withSharedSqliteConnLock` vira delegação compat |
| `backend/services/fiscalNaoFiscal/reservasPublico.js` | Reconhece `SQLITE_TX_NESTED_REJECTED` no join de TX |
| `tests/vendas/seq-02-s2-cor-06-serializacao-global-sqlite.test.js` | **Novo** — testes 0–11 cross-módulo |
| `docs/auditorias/.../COR-06-RELATORIO.md` | Este relatório |

**Sem** migration, **sem** alteração de schema, **sem** commit/push, **sem** TEF/SEFAZ/financeiro real, **sem** tocar o banco oficial.

---

## 5. Inventário — depois

| Item | Estado pós-COR-06 |
|---|---|
| Toda TX no singleton | Passa pelo envelope (`classifySql` em BEGIN/COMMIT/ROLLBACK) |
| Bypass `db.run('BEGIN')` no singleton | **Impossível** sem usar `originais` internos (não exportados na API de negócio) |
| Mutex opt-in SEQ-02 | Removido como autoridade; export compat delega a `withSqliteConnectionLock` |
| ROLLBACK cego COR-05 | Removido |
| Locks paralelos sem compartilhar autoridade | Não introduzidos |
| Conexões extras TEF/RTC | Continuam separadas (WAL entre processos/handles); inventariadas |

---

## 6. Testes executados

### 6.1 COR-06 (banco isolado `CDS_TEST_ISOLAR_BANCO=1`)

Arquivo: `tests/vendas/seq-02-s2-cor-06-serializacao-global-sqlite.test.js`

| # | Cenário | Resultado |
|---|---|---|
| 0 | Autoridade instalada; `db.run` envelopado | PASS |
| 1 | SEQ-02 × TX estilo `VendaPagamentoService` | PASS |
| 2 | SEQ-02 × TX estilo cancelamento | PASS |
| 3 | SEQ-02 × TX estilo caixa | PASS |
| 4 | Dois módulos BEGIN simultâneos | PASS |
| 5 | Exceção/rollback de um módulo não corrompe o outro | PASS |
| 6 | ROLLBACK só do proprietário (alien rejeitado) | PASS |
| 7 | BEGIN externo ainda passa pela autoridade (stats) | PASS |
| 8 | `withSqliteTransaction` × SEQ-02 async | PASS |
| 9 | Política aninhada (join + BEGIN rejeitado) | PASS |
| 10 | Reentrância sem deadlock | PASS |
| 11 | Rajada concorrente | PASS |

**Suíte COR-06:** 12 pass / 0 fail.

Evidência de concorrência: asserts de estado em `vendas` (stamp/status) e tabela `cor06_probe` (persistência/rollback), não apenas presença de strings.

### 6.2 Regressão COR-03 + COR-04 + COR-05

| Suíte | Resultado |
|---|---|
| `seq-02-s2-cor-03-stamp-server.test.js` + `cor-04` + `cor-05` | **52 pass / 0 fail** |

---

## 7. Pendências e limitações

1. **Conexões não-singleton** (TEF repo 2ª conexão, reconciliadores dedicados, RTC `DatabaseSync`) não compartilham o mesmo objeto JS — serialização é por handle; contenção entre handles continua via WAL/`busy_timeout`.
2. **Restore ALS após `await BEGIN`:** serviços async que abrem TX com Promise devem restaurar contexto no async do chamador (padrão aplicado em `VendaAguardandoTefService`). Callback/`serialize` nativo permanece coberto por bind de callback + janela sync.
3. **`restaurarContextoTx` é poder interno** — uso incorreto por código de teste/terceiros poderia reivindicar ALS; não faz parte da API de negócio.
4. **Locks de domínio** (ex. transmitir fechamento) continuam válidos para lógica de negócio; não substituem a autoridade do handle.
5. **S2** permanece **não encerrada** até auditoria Tech Lead de COR-06 (e demais P1 da auditoria geral).
6. **S3 / COR-07** não autorizados / não iniciados.

---

## 8. Confirmações de restrição

- Nenhuma operação real de venda/TEF/SEFAZ/financeiro/caixa oficial.
- Nenhum NativeHost / DLL / pinpad.
- Nenhuma migration / alteração de schema.
- Banco oficial não utilizado (`CDS_TEST_ISOLAR_BANCO=1` → temp).
- Sem commit, push, reset ou descarte de worktree.
- WAL/SHM/logs/evidências existentes preservados.

---

## 9. Status final

**COR-06 IMPLEMENTADA, AGUARDANDO AUDITORIA TECH LEAD.**

S2: **não aprovada neste relatório.**  
S3: **não liberada.**  
COR-07: **não iniciada.**
