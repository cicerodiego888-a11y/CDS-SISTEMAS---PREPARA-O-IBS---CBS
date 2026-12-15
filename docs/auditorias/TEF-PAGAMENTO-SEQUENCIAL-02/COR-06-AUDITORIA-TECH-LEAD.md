# COR-06 — AUDITORIA TECH LEAD COMPLEMENTAR
## Validação da autoridade transacional SQLite

**Data:** 2026-12-10  
**Modo:** SOMENTE LEITURA — sem correções, sem COR-07, sem S3, sem migration/TX real/SEFAZ/commit  
**Escopo:** `sqliteConnectionAuthority.js` + instalação em `database.js` + consumidores reais do inventário  
**Referência de entrega:** `COR-06-RELATORIO.md`

---

## VEREDICTO: REPROVADA

A autoridade **melhora** a serialização do handle singleton e os testes isolados COR-06 (12/12) + regressão COR-03/04/05 (52/52) são válidos no que cobrem.  
Porém **não comprova** proteção segura de **todos** os consumidores do singleton em execução real: a propriedade depende de ALS/`restaurarContextoTx` que **quase só o SEQ-02** aplica; a maioria dos fluxos `await BEGIN` do inventário permanece exposta a **auto-deadlock**; a janela sync concede `isOwner` global no tick; `exec`/classificação SQL e statements têm lacunas; conexões secundárias continuam fora da autoridade.

**Encerramento da COR-06: BLOQUEADO** até correção dos achados P0/P1 abaixo (ou evidência empírica nova que os refute).  
**S2:** não encerrar. **S3 / COR-07:** não autorizados.

---

## 1. Cobertura da conexão (inspeção estática)

### 1.1 O que está envelopado

| Método | Coberto? | Evidência |
|---|---|---|
| `db.run/get/all` | Sim | `wrapMethod` em `aplicarAutoridadeTransacionalSqlite` |
| `db.each` | Sim (se existir) | Condicional |
| `db.exec` | Sim | `wrapExecFixed` — classifica só o **primeiro** statement |
| `db.prepare` → `stmt.run/get/all/each` | Parcial | `wrapPrepare`; **`finalize` não envelopado** |
| `db.serialize` | Indireto | Não wrappado; depende de `run` envelope + `beginSyncWindow` |
| Instalação outermost | Sim | `database.js` após certificação e PerformanceMonitor |

### 1.2 Caminhos alternativos / bypass

| Caminho | Risco | Tipo de evidência |
|---|---|---|
| `db.__cdsSqliteTxAuthority.originais.*` | Bypass total do envelope | Inspeção — API exposta no objeto autoridade |
| Handle secundário (`new sqlite3.Database`, `DatabaseSync`) | Fora da autoridade | Inspeção — ver §5 |
| Referência capturada a `db.run` **antes** da linha de instalação | Teórico em require circular durante load de `database.js` | Inspeção — risco residual; após load completo, `db.run` no export é o envelope |
| `db.insertSafe` | Usa `db.run`/`db.all` em runtime | Inspeção — passa pelo envelope pós-instalação |

### 1.3 Classificação SQL

`classifySql` remove apenas comentário de bloco **no início**; casa `BEGIN/COMMIT/END/ROLLBACK` “puros”.

Lacunas (inspeção):

- Comentário no meio (`BEGIN /*x*/ IMMEDIATE`) → classificado como `OTHER` → SQLite abre TX **sem** `txHeld`.
- `--` line comments não tratados.
- `db.exec` com múltiplas instruções: só a primeira define o kind; o batch nativo pode `COMMIT` internamente enquanto a autoridade ainda acha TX aberta (ou o inverso).

---

## 2. AsyncLocalStorage — verificação crítica

### 2.1 Mecânica atual

| Peça | Papel |
|---|---|
| `claimBeginSync` | `txHeld` + `activeTxId` + `beginSyncWindow` (1 tick) — **sem** `enterWith` no claim |
| `bindCallback` | Religa callbacks SQLite com store `{ txId, via: 'callback' }` (ou captura `activeTxId` se TX aberta) |
| `restaurarContextoTx` | `enterWith` com `via: 'restored'` — **obrigatório** após `await BEGIN` no async do **chamador** |
| `isOwner` | ALS match **ou** `beginSyncWindow > 0` |

Evidência empírica do próprio COR-06: `VendaAguardandoTefService` precisou de `restaurarContextoTxChamador()` após cada `await beginImmediateSafe()` — prova de que o ALS **não** sobrevive ao `await BEGIN` de forma confiável sem restore manual.

### 2.2 Mapa por consumidor (singleton)

| Consumidor | Padrão pós-BEGIN | Restore ALS? | Avaliação |
|---|---|---|---|
| `VendaAguardandoTefService` | `await BEGIN` + DML async | **Sim** (`restaurarContextoTxChamador`) | Adequado no caminho SEQ-02 |
| `VendaPagamentoService` | `serialize` + BEGIN fire-and-forget + callbacks | Implícito via `bindCallback` na cadeia | Provável OK em cadeia pura; **timers/`await` sem restore = risco** |
| `VendaCancelamentoService` | idem serialize + callbacks; chama financeiro com `gerenciarTransacao: false` | Cadeia de callback | Provável OK na cadeia observada |
| `VendaDevolucaoService` | serialize + BEGIN | Cadeia | Idem |
| `VendaFinanceiroService.cancelarFinanceiroVenda` | `await BEGIN` → `await` DML → COMMIT | **Não** | **P0** auto-deadlock potencial |
| `PedidoRepository` (criar/atualizar/…) | `await BEGIN` → loops `await run` | **Não** | **P0** |
| `estoqueSaldosPublico.executarEmTransacao` | `await BEGIN` → `await work` | **Não** | **P0** |
| `reservasPublico.executarComTxOuReutilizar` | `await BEGIN` ou join nested | Nested msg OK; restore se própria TX | **P1** se própria TX sem restore |
| `FechamentoFiscal*` / `NfceHistorico*` | `await run(BEGIN)` | **Não** | **P0** |
| `PdvPrecoCadastroService` | BEGIN com callback | Cadeia callback | Provável OK |
| `CriarVendaEntregaService` / `MotorFinalizacaoVenda` | callback / await | Verificar caso a caso | **P1** evidência incompleta |
| `rotas/caixa`, `compras`, `financeiro`, `contas_receber`, `produtos` | serialize / callbacks | Cadeia | Provável OK se sem `await` órfão |
| Importação inicial / embalagem | await / serialize | Misto | **P1** |
| SEQ-02 testes COR-06 | simulações + **`restaurarTxSeAberta` manual** | Sim nos testes | Não prova produção sem restore |

### 2.3 Vazamento / confusão de dono

| Risco | Avaliação |
|---|---|
| `enterWith` no claim vazando para `Promise.all` | Mitigado (claim sem enterWith) |
| `beginSyncWindow` → **qualquer** chamada no mesmo tick é `isOwner` | **P1/P0** — módulo B pode DML dentro da TX de A no mesmo turno |
| `bindCallback` captura `activeTxId` se `txHeld` mesmo sem store | Consolida dono em callbacks agendados na janela; reforça confusão se alien passar na janela |
| Auto-espera indefinida | `txHeld && !isOwner` → defer até `releaseTx`; dono sem ALS nunca dá COMMIT → **deadlock** |

---

## 3. Propriedade dos statements

| Cenário | Comportamento esperado pela implementação | Evidência |
|---|---|---|
| Prepare antes do BEGIN, `stmt.run` durante TX | `handleOther` no **run** — checa dono na execução | Inspeção — OK em desenho |
| Stmt de um módulo executado por outro durante TX alheia | Deve deferir se `!isOwner` | Inspeção — depende de ALS/janela |
| Após COMMIT/ROLLBACK | `txHeld` falso — DML livre | Inspeção |
| Callback do stmt dispara outra op | Depende de `bindCallback` | Inspeção |
| `stmt.finalize` | **Não interceptado** | Inspeção — **P2** (baixo para TX, mas incompleto vs requisito) |
| `prepare('BEGIN IMMEDIATE'); stmt.run()` | kindFixo BEGIN no run do statement | Inspeção — coberto se prepare passou pelo wrap |

**Testes COR-06:** não cobrem prepare/statement cross-módulo. Lacuna → proposta §6.

---

## 4. Concorrência real entre módulos

| Cenário pedido | O que existe | Tipo | Conclusão |
|---|---|---|---|
| SEQ-02 × estilo Pagamento | Teste COR-06 #1 com **simulação** + restore em timer | Teste aprovado (simulado) | **Evidência insuficiente** para `VendaPagamentoService` real |
| SEQ-02 × estilo Cancelamento | Teste #2 simulado | Teste aprovado (simulado) | Idem |
| SEQ-02 × estilo Caixa | Teste #3 simulado | Teste aprovado (simulado) | Idem |
| Pagamento × financeiro | Não exercido | Evidência insuficiente | Risco: financeiro `await BEGIN` sem restore |
| Estoque × vendas | Não exercido | Evidência insuficiente | `executarEmTransacao` sem restore |
| Fiscal × vendas | Não exercido | Evidência insuficiente | `FechamentoFiscal*` sem restore |
| Dois BEGIN IMMEDIATE | Teste #4 simulado | Teste aprovado | Serialização de BEGIN no handle: OK no cenário de teste |

Integridade de dados nos testes COR-06: **aprovada no probe/`vendas` isolados**.  
Integridade nos fluxos **reais** de serviço: **não comprovada** nesta auditoria (somente leitura; sem TX real).

---

## 5. Conexões secundárias

| Handle | Origem | Autoridade COR-06? |
|---|---|---|
| Singleton `database.js` | Processo app | **Sim** |
| `tefRepository` 2ª conexão RW | `new sqlite3.Database(db.dbPath)` + `busy_timeout` | **Não** |
| Destaxa continuidade / PIX loop / bootstrap | Novas conexões sqlite3 | **Não** |
| Reconciliadores / recuperação admin | `DatabaseSync` (`node:sqlite`) | **Não** |
| RTC `persistirTributosRtc` | DatabaseSync / exec sync | **Não** |

Avaliação:

- Concorrência entre handles → WAL + `busy_timeout=30000` no singleton; secundárias definem pragmas próprios em trechos.
- `SQLITE_BUSY` / `LOCKED` possíveis entre handles; **a autoridade do singleton não serializa** esses escritores.
- Leitura de estados intermediários / recuperação: fora do envelope COR-06.
- **Não se afirma** que COR-06 protege handles externos.

---

## 6. Matriz de achados

### TL-COR06-01 — Consumidores `await BEGIN` sem restore ALS (auto-deadlock)

| Campo | Conteúdo |
|---|---|
| **ID** | TL-COR06-01 |
| **Prioridade** | **P0** |
| **Arquivo / função** | Ex.: `VendaFinanceiroService.cancelarFinanceiroVenda`; `PedidoRepository.criarPedido`; `estoqueSaldosPublico.executarEmTransacao`; `FechamentoFiscalService` (vários `await run(BEGIN)`); importação; etc. |
| **Evidência** | SEQ-02 precisou `restaurarContextoTxChamador`; os demais **não** chamam restore; `isOwner` após `await` tende a falso → DML/COMMIT deferidos até `releaseTx` que nunca vem |
| **Reprodução** | Isolado: `await db.run(BEGIN)` → `await db.run(INSERT)` **sem** `restaurarContextoTx` no async do chamador, com autoridade instalada |
| **Consequência** | Hang do request/processo; TX aberta; fila de waiters cresce; SEQ-02 e demais módulos bloqueados |
| **Critério de correção** | Todo caminho `await BEGIN` no singleton restaura ALS no chamador **ou** a autoridade restaura automaticamente no settle do BEGIN para o async resource correto **ou** API única `withSqliteTransaction` migrada em todos os sites |
| **Bloqueia COR-06?** | **Sim** |

### TL-COR06-02 — `beginSyncWindow` torna qualquer caller “dono” no mesmo tick

| Campo | Conteúdo |
|---|---|
| **ID** | TL-COR06-02 |
| **Prioridade** | **P1** (P0 se carga alta no mesmo turno) |
| **Arquivo / função** | `sqliteConnectionAuthority.js` → `isOwner` / `claimBeginSync` |
| **Evidência** | `if (txHeld && beginSyncWindow > 0) return true` sem identificar o módulo |
| **Reprodução** | Mesmo tick: A faz `BEGIN`; B faz `INSERT` sem ser o claimer |
| **Consequência** | DML de B entra na TX de A; COMMIT de A confirma escrita alheia |
| **Critério de correção** | Janela sync amarrada a token/asyncId do claimer **ou** envelopar `serialize` **ou** exigir callback/ALS sem isOwner global |
| **Bloqueia COR-06?** | **Sim** (critério “nenhum módulo finaliza/interfere na TX de outro”) |

### TL-COR06-03 — Testes COR-06 não exercitam serviços reais cross-módulo

| Campo | Conteúdo |
|---|---|
| **ID** | TL-COR06-03 |
| **Prioridade** | **P1** |
| **Arquivo / função** | `tests/vendas/seq-02-s2-cor-06-*.test.js` vs `VendaPagamentoService` / `VendaCancelamentoService` / `rotas/caixa.js` |
| **Evidência** | Helpers `txEstiloPagamento/Cancelamento/Caixa`; timers chamam `restaurarTxSeAberta()` — produção não chama |
| **Reprodução** | Comparar teste #1–3 com código real dos serviços |
| **Consequência** | Falsa confiança de cobertura “cross-módulo real” |
| **Critério de correção** | Testes isolados invocando funções exportadas reais (ou harness sem TEF/SEFAZ) + asserts de estado |
| **Bloqueia COR-06?** | **Sim** para aceite “fluxos reais” do briefing desta auditoria |

### TL-COR06-04 — `classifySql` / `exec` multi-statement incompletos

| Campo | Conteúdo |
|---|---|
| **ID** | TL-COR06-04 |
| **Prioridade** | **P1** |
| **Arquivo / função** | `classifySql`, `wrapExecFixed` |
| **Evidência** | Só strip de `/* */` inicial; `exec` classifica o primeiro segmento |
| **Reprodução** | `BEGIN /*x*/ IMMEDIATE` ou `exec('BEGIN; INSERT; COMMIT')` |
| **Consequência** | Estado `txHeld` dessincronizado do SQLite; bypass parcial de propriedade |
| **Critério de correção** | Normalização robusta; rejeitar ou parsear batches; alinhar release ao efeito real |
| **Bloqueia COR-06?** | **Sim** se `exec`/SQL não canônico for caminho usado; senão P1 operacional |

### TL-COR06-05 — Bypass via `originais` expostos

| Campo | Conteúdo |
|---|---|
| **ID** | TL-COR06-05 |
| **Prioridade** | **P2** |
| **Arquivo / função** | `api.originais` em `__cdsSqliteTxAuthority` |
| **Evidência** | Objeto retornado contém `run/get/all/...` originais |
| **Reprodução** | `db.__cdsSqliteTxAuthority.originais.run('BEGIN')` |
| **Consequência** | Contorna autoridade |
| **Critério de correção** | Não exportar originais (ou só em flag de teste) |
| **Bloqueia COR-06?** | Não (não é caminho de negócio atual) |

### TL-COR06-06 — `Statement.finalize` sem envelope

| Campo | Conteúdo |
|---|---|
| **ID** | TL-COR06-06 |
| **Prioridade** | **P2** |
| **Arquivo / função** | `wrapPrepare` |
| **Evidência** | Loop só `run/get/all/each` |
| **Reprodução** | `stmt.finalize()` durante TX |
| **Consequência** | Baixa para COMMIT cruzado; incompleto vs requisito explícito do briefing |
| **Critério de correção** | Envelopar `finalize` (e documentar no-op de TX) |
| **Bloqueia COR-06?** | Não |

### TL-COR06-07 — Handles secundários no mesmo arquivo DB

| Campo | Conteúdo |
|---|---|
| **ID** | TL-COR06-07 |
| **Prioridade** | **P1** (escopo / expectativa) |
| **Arquivo / função** | `tefRepository`, Destaxa, reconciliadores `DatabaseSync`, RTC |
| **Evidência** | `new sqlite3.Database(db.dbPath)` / DatabaseSync — sem `aplicarAutoridadeTransacionalSqlite` |
| **Reprodução** | Escrita TEF em 2ª conexão durante TX singleton |
| **Consequência** | BUSY/LOCKED/WAL races; leitura de estado intermediário; fora do mutex in-process |
| **Critério de correção** | Política explícita (aceitar WAL-only **ou** unificar handle **ou** autoridade por arquivo) documentada no aceite |
| **Bloqueia COR-06?** | **Não** para “singleton only”; **Sim** se o aceite exigir serialização global do **arquivo** |

### TL-COR06-08 — Restauração ALS / `enterWith` abusável

| Campo | Conteúdo |
|---|---|
| **ID** | TL-COR06-08 |
| **Prioridade** | **P2** |
| **Arquivo / função** | `restaurarContextoTx` |
| **Evidência** | Qualquer código com `txHeld` pode `enterWith` e virar “dono” |
| **Reprodução** | Alien chama `db.__cdsSqliteTxAuthority.restaurarContextoTx()` então `COMMIT` |
| **Consequência** | Roubo de propriedade |
| **Critério de correção** | Restore interno/automatico; não expor ou amarrar a secret/token do claim |
| **Bloqueia COR-06?** | Não (abuso consciente); reforça fragilidade do modelo |

---

## 7. Classificação da evidência COR-06 existente

| Item | Classificação |
|---|---|
| Testes COR-06 #0–11 | **Teste executado e aprovado** (banco isolado; em grande parte **simulado**) |
| Regressão COR-03/04/05 (52) | **Teste executado e aprovado** — não prova serialização global cross-módulo real |
| Envelope run/get/all/exec/prepare | **Inspeção estática** — presente |
| ALS em todos os consumidores | **Inspeção estática** — **falha de cobertura** (TL-COR06-01) |
| Fluxos reais Pagamento/Cancelamento/Caixa × SEQ-02 | **Evidência insuficiente** |
| Statements prepare×execução | **Evidência insuficiente** / inspeção parcial |
| Handles secundários | **Inspeção estática** — fora da autoridade |
| Auto-deadlock await | **Risco potencial** com forte base no próprio fix SEQ-02 |

---

## 8. Proposta de testes adicionais (NÃO IMPLEMENTAR agora)

1. **Await sem restore:** `await BEGIN` + `await INSERT` sem `restaurarContextoTx` → deve completar **ou** falhar de forma controlada; hoje espera-se hang (provar TL-COR06-01).
2. **Serviço real:** `persistirAguardandoTefSequencial` ∥ caminho exportável de `VendaPagamentoService` / cancelamento / abertura caixa (DB isolado, sem TEF/SEFAZ).
3. **Janela sync:** mesmo tick `BEGIN` (A) + `INSERT` (B) → B não deve persistir dentro da TX de A.
4. **Statements:** `prepare(INSERT)` antes do BEGIN; `stmt.run` durante TX de outro módulo; após COMMIT.
5. **`exec` batch** e `BEGIN` com comentário interno.
6. **Segunda conexão** `sqlite3` no mesmo `dbPath` escrevendo durante TX singleton → documentar BUSY/WAL (não exigir autoridade no 2º handle sem decisão de arquitetura).
7. **Sem restore em timer:** simular pagamento **sem** `restaurarTxSeAberta` após `setTimeout` → detectar deadlock/regressão.

---

## 9. Restrições cumpridas nesta auditoria

- Sem correção de código / sem COR-07 / sem S3.
- Sem TX real, financeiro real, NativeHost/DLL, SEFAZ.
- Sem commit/push/reset/descarte.
- Banco oficial, schema, WAL/SHM, worktree e evidências preservados.
- Única entrega escrita: este relatório de auditoria.

---

## 10. Conclusão

| Pergunta do briefing | Resposta |
|---|---|
| A autoridade protege todos os consumidores do singleton em execução real? | **Não comprovado — indícios de que não** |
| Pode-se encerrar COR-06? | **Não** |
| Classificação | **REPROVADA** |

**Próximo passo sugerido (fora desta auditoria):** autorizar correção focada em TL-COR06-01/02/03/04 (restore automático ou migração `withSqliteTransaction` + fechar janela sync + testes em serviços reais), depois reauditoria. Não iniciar S3.
