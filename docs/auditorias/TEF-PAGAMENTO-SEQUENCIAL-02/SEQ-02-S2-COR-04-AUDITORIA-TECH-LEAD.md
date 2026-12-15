# SEQ-02-S2-COR-04 — AUDITORIA TECH LEAD

**Data:** 2026-12-10  
**Modo:** SOMENTE LEITURA (código/testes do repositório não alterados)  
**Referências:** `SEQ-02-S2-COR-04-RELATORIO.md`, `SEQ-02-S2-COR-03-AUDITORIA-TECH-LEAD.md`  
**S3:** **NÃO AUTORIZADA / NÃO INICIADA**

---

## STATUS FINAL: REPROVADA — CORREÇÕES/EVIDÊNCIAS NECESSÁRIAS

A COR-04 **corrige a exclusividade do stamp** e o **tratamento lógico UNIQUE serializado**, e o **GET real** isola por terminal/sessão/operador com JWT. Porém a evidência obrigatória de **concorrência simultânea** falhou na sondagem isolada (HTTP 500 / TX compartilhada), e **empresa/unidade** não são exercitáveis no schema padrão. Isso impede o encerramento da S2.

---

## 0. Restrições observadas

| Restrição | Cumprimento |
|---|---|
| Não alterar código/testes do projeto | Cumprido |
| Não migration / schema / banco oficial | Cumprido |
| Sem TEF/PIX/NativeHost/SEFAZ/commit | Cumprido |
| Worktree preservada | Cumprido |

**Sondagens ad-hoc de auditoria** (fora do repositório, banco `CDS_TEST_ISOLAR_BANCO`):

- Router real GET + JWT  
- Persistência sequencial unitária  
- `Promise.all` concorrente em `persistirAguardandoTef*`  

---

## 1. Exclusividade do contrato

### 1.1 Rastreamento de chamadas

| Símbolo | Onde aparece (backend) | Papel |
|---|---|---|
| `__seq02StampAutorizado = true` | **Somente** `persistirAguardandoTefSequencial` | Flag interna |
| `stampSequencialAutorizadoNaRequisicao` | Lê **apenas** `req.__seq02StampAutorizado === true` | Gate |
| `autorizar_stamp_sequencial` | `montarRespostaPendente` + call site em `persistirAguardandoTef` | Único meio de chamar `aplicarStamp…` na persistência |
| `aplicarStampComposicaoSequencial` | Definição em `composicaoSequencialStamp.js`; uso produção via `montarRespostaPendente` | Não há outro caller de produção |
| `persistirAguardandoTefSequencial` | `POST /vendas/aguardando-tef-sequencial` (`vendas.js`) | Entrada dedicada |
| `persistirAguardandoTef` | Mesmo service; também `VendaPagamentoService` (`flagAguardar` → legado) | Compartilhado |

Nenhum middleware encontrado que copie body/query para `req.__seq02StampAutorizado`. Cliente **não** define a flag via JSON.

### 1.2 Fluxo

```text
POST /api/vendas/aguardando-tef-sequencial
  → persistirAguardandoTefSequencial
       força aguardar + contrato SEQ_02
       valida ehContratoPersistenciaSequencial
       req.__seq02StampAutorizado = true
  → persistirAguardandoTef
       sequencialAutorizado = flag && contrato
       montarRespostaPendente({ autorizar_stamp_sequencial })
       UPDATE json + confirmação de stamp + COMMIT

POST /api/vendas + aguardar + contrato
  → VendaPagamentoService → persistirAguardandoTef
       SEM flag → 400 CONTRATO_SEQUENCIAL_ROTA_INVALIDA (antes de INSERT)
```

### 1.3 Critérios

| # | Critério | Resultado | Evidência |
|---|---|---|---|
| 1 | Só handler dedicado define a flag | **APROVADO** | Grep backend: única atribuição `= true` em `persistirAguardandoTefSequencial` |
| 2 | Cliente/middleware não preservam autorização indevida | **APROVADO** | Flag não vem do body; `autorizar_stamp_sequencial` só no extras server |
| 3 | `POST /vendas` rejeita contrato antes de persistir | **APROVADO** | Early return 400; teste COR-04 #3 chama `persistirAguardandoTef` → `CONTRATO_SEQUENCIAL_ROTA_INVALIDA` |
| 4 | Dedicado valida contrato + aguardar | **APROVADO** | Força ambos + `ehContratoPersistenciaSequencial`; sondagem single-seq → 200 + stamp no DB |
| 5 | Nenhum outro caminho grava stamp | **APROVADO** | Único `aplicarStamp` de produção atrás de `autorizar_stamp_sequencial` |

**Seção 1: APROVADO**

---

## 2. Concorrência UNIQUE

### 2.1 Lógica `resolverRespostaAposConflitoIdempotencia`

| Cenário | Resultado lógico (testes + inspeção) | Classificação |
|---|---|---|
| Mesma chave / mesmo modo sequencial (já stamped) | 200 canônico stamped | **APROVADO** (função) |
| Mesma chave / mesmo modo unitário | 200 sem stamp | **APROVADO** (função) |
| Colisão sequencial × unitário | 409 `IDEMPOTENCIA_CONFLITO_MODO_RECEBIMENTO` | **APROVADO** |
| Fingerprints diferentes | 409 `CHAVE_IDEMPOTENCIA_VENDA_REUTILIZADA` | **APROVADO** |
| Stamp existente / ausente | Sem inventar stamp; sem promoção | **APROVADO** |
| Catch UNIQUE source | Não chama `aplicarStamp` em memória | **APROVADO** (código) |

### 2.2 Evidência obrigatória — requisições simultâneas (banco isolado)

Sondagem: dois `persistirAguardandoTef*` em `Promise.all` na mesma conexão SQLite do app.

| Caso | Resultado observado |
|---|---|
| 2× sequencial mesma chave | Ambos **500** `VENDA_AGUARDANDO_TEF_FALHA` — *«Falha ao confirmar stamp sequencial persistido.»*; **nenhuma** venda na chave |
| 2× unitário mesma chave | Um **200** OK; outro **500** — *«cannot commit - no transaction is active»* |
| Unitário depois sequencial (serial) | Unitário 200; sequencial **409** conflito de modo; DB sem stamp; **sem promoção** |

**Single-seq controlado (não concorrente):** HTTP 200 stamped **e** DB stamped (HTTP ≡ banco) — OK.

### 2.3 Avaliação

| Critério | Resultado |
|---|---|
| Nenhuma resposta stamped com stamp inexistente no DB (nos casos que retornaram stamped) | **APROVADO** no single-seq; sob race **não** houve stamped falso (ambos falharam) |
| Requisições simultâneas com recuperação idempotente estável | **REPROVADO** |
| Falha de leitura/atualização na recuperação sob concorrência | **REPROVADO** (TX compartilhada / confirmação de stamp instável sob paralelismo) |

**Seção 2: REPROVADO** (lógica serial OK; concorrência real não aprovável)

---

## 3. Isolamento do GET TEF (rota real)

### 3.1 Cadeia real auditada

```text
GET /api/tef/venda/:vendaId/transacoes
  → verificarToken (JWT → req.user)
  → resolverEscopoUsuarioAutenticado(req)  // só req.user
  → SELECT vendas (terminal_id, caixa_sessao_id, operador_id, …)
  → PRAGMA table_info → extras empresa_id/unidade_id/filial_id se existirem
  → avaliarEscopoLeituraVenda
       deny → 403 {sucesso, codigo, error} sem TEF/NSU/stamp
       allow → SELECT tef_transacoes + payload completo
```

### 3.2 Sondagem router real + JWT (DB isolado)

| Caso | Status | Observação |
|---|---|---|
| JWT mesma sessão/terminal | **200** | stamp + transações |
| JWT outro terminal/sessão | **403** `VENDA_ESCOPO_NEGADO` | keys só `sucesso/codigo/error`; **sem** NSU/stamp/tx/status |
| Query `?empresa_id=` | não eleva | 200 quando escopo JWT já ok |
| Sem token | **401** | `verificarToken` |
| Venda inexistente | **404** | |
| Colunas `empresa_id` / `unidade_id` / `filial_id` | **ausentes** no schema isolado padrão | |

### 3.3 Critérios

| Critério | Resultado |
|---|---|
| `verificarToken` + `req.user` real | **APROVADO** |
| Escopo JWT (não query/body) | **APROVADO** |
| Isolamento terminal/sessão/operador | **APROVADO** (sondagem real) |
| Isolamento empresa/unidade quando schema oferece | **PENDENTE DE EVIDÊNCIA** (colunas inexistentes; JWT de login também não embute `empresa_id`) |
| Sem vazamento em 403 | **APROVADO** |
| Harness COR-04 que replica política | **Não conta** como integração da rota — usado só como regressão auxiliar |

**Seção 3: APROVADO com ressalva PENDENTE em empresa/unidade**

---

## 4. Testes e regressão

### Comando reexecutado

```text
node --test tests/pdv/seq-02-s1-*.test.js tests/pdv/seq-02-s2-*.test.js \
  tests/vendas/seq-02-s2-cor-03-stamp-server.test.js \
  tests/vendas/seq-02-s2-cor-04-autoridade-isolamento.test.js
→ tests 107 / pass 107 / fail 0
```

### Classificação da suíte (não misturar tipos)

| Categoria | O que entra | Qtde aprox. | Serve como prova COR-04? |
|---|---|---|---|
| Funções puras / máquina PDV | S1, S2 orquestrador, stamp helpers, escopo puro, UNIQUE resolver | maioria (~70+) | Parcial |
| Source / estrutural (`assert.match`) | COR-01/02/03/04 trechos de arquivo | vários | **Não** integração |
| HTTP harness (réplica de política) | COR-04 describe “HTTP integração isolada” | 6 | **Não** = rota real |
| Persistência/TX real na suíte | praticamente ausente | ~0 | Insuficiente |
| Concorrência na suíte | só função + source | 0 real | **Não** |
| Autorização multiempresa/unidade na suíte | funções + harness | sem schema | Parcial |
| Regressão S1–COR-03 | suites anteriores | ~80 | Regressão OK |

**Sondagens de auditoria (fora da suíte):** GET router real + JWT; single-seq persist; race `Promise.all` — estas **sim** informam as seções 2–3.

---

## 5. Falhas / lacunas que bloqueiam S2

1. **Concorrência real** em `persistirAguardandoTef` na conexão SQLite compartilhada: 500 sob `Promise.all` (confirmação de stamp / `cannot commit - no transaction is active`). Não há evidência de recuperação UNIQUE estável sob carga paralela.  
2. **Empresa/unidade** no GET: código preparado via PRAGMA, mas schema padrão **sem** colunas e JWT de login **sem** claims — evidência multiempresa **pendente**.  
3. Suíte automatizada do repositório **ainda** não inclui integração da rota `tef.js` com JWT nem race de persistência (harness ≠ rota).

---

## 6. O que está efetivo e deve ser preservado

- Exclusividade do stamp (flag interna + 400 na rota legada).  
- Resolver canônico UNIQUE sem inventar stamp / sem promoção unitário↔sequencial (caminho **serial**).  
- Single-seq: HTTP stamped ≡ DB stamped.  
- GET real: JWT + escopo PDV + 403 sem vazamento.  
- Gates COR-03, merge, cancelamento com histórico (regressão 107 PASS).

---

## 7. Decisão

| Pergunta | Resposta |
|---|---|
| Encerrar S2? | **NÃO** |
| Iniciar S3? | **NÃO** |
| Status | **REPROVADA — CORREÇÕES/EVIDÊNCIAS NECESSÁRIAS** |

**Próximo passo sugerido (orientação, sem implementar aqui):** endurecer serialização/fila na persistência aguardando TEF (ou conexão/TX por request) até a race retornar idempotente estável; acrescentar teste de integração da rota GET real + JWT na suíte; quando houver colunas/claims empresa-unidade, cobrir negativo multiempresa.

**Não iniciar S3.**
