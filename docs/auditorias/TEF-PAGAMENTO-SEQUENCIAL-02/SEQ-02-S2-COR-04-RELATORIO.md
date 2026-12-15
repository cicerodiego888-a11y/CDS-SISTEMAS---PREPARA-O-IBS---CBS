# SEQ-02-S2-COR-04 — Correções de autoridade, concorrência e isolamento

**Data:** 2026-12-10  
**Status:** IMPLEMENTAÇÃO COR-04 CONCLUÍDA — **AGUARDAR AUDITORIA DO TECH LEAD**  
**S3:** **NÃO AUTORIZADA / NÃO INICIADA**  
**Referência:** `SEQ-02-S2-COR-03-AUDITORIA-TECH-LEAD.md`

---

## 1. Causa raiz de cada falha

| # | Falha (auditoria COR-03) | Causa raiz |
|---|---|---|
| 1 | Stamp via `POST /vendas` com contrato no body | `persistirAguardandoTef` tratava `ehContratoPersistenciaSequencial(body)` como autorização; a rota legada compartilha o mesmo serviço. |
| 2 | UNIQUE devolve resposta stamped sem gravar stamp | Catch UNIQUE montava stamp em memória (`aplicarStamp…`) e respondia 200 sem `UPDATE` / sem releitura canônica. |
| 3 | GET TEF sem isolamento | `GET /tef/venda/:id/transacoes` usava só `verificarToken` + `WHERE id = ?`, sem escopo JWT (empresa/unidade/terminal/sessão/operador). |

---

## 2. Arquivos e funções alterados

| Arquivo | Alteração |
|---|---|
| `backend/services/vendas/VendaAguardandoTefService.js` | Flag interna `__seq02StampAutorizado`; rejeição `CONTRATO_SEQUENCIAL_ROTA_INVALIDA`; `montarRespostaPendente` só stampa com `autorizar_stamp_sequencial`; `resolverRespostaAposConflitoIdempotencia`; confirmação de stamp pós-UPDATE; catch UNIQUE canônico |
| `backend/services/vendas/vendaEscopoAutorizacao.js` | **Novo** — `resolverEscopoUsuarioAutenticado`, `avaliarEscopoLeituraVenda` |
| `backend/rotas/tef.js` | GET transações aplica escopo antes de expor TEF/stamp |
| `tests/vendas/seq-02-s2-cor-03-stamp-server.test.js` | Ajuste ao novo extras `autorizar_stamp_sequencial` |
| `tests/vendas/seq-02-s2-cor-04-autoridade-isolamento.test.js` | **Novo** — exclusividade, UNIQUE, isolamento HTTP harness |

**Preservados:** `composicaoSequencialStamp.js` (merge/encerrar/gate), gates `confirmar-tef` / NF, cancelamento com histórico, PDV sequencial no endpoint dedicado, hint localStorage auxiliar.

---

## 3. Exclusividade do contrato (endpoint dedicado)

- Única origem que seta `req.__seq02StampAutorizado = true`: `persistirAguardandoTefSequencial` (`POST /api/vendas/aguardando-tef-sequencial`).
- `persistirAguardandoTef` (rota legada):
  - se body trouxer contrato sequencial **sem** a flag → **400** `CONTRATO_SEQUENCIAL_ROTA_INVALIDA` (não gera stamp);
  - stamp só se `flag interna && ehContratoPersistenciaSequencial(body)`.
- `montarRespostaPendente` **não** stampa por booleano/`contrato_recebimento` no extras; exige `autorizar_stamp_sequencial: true`.
- Fluxo unitário (`aguardar` sem contrato / sem flag) permanece sem stamp.

---

## 4. Corrida UNIQUE — HTTP ≡ banco

Após UNIQUE:

1. Reconsulta venda canônica por `idempotency_key`.
2. `resolverRespostaAposConflitoIdempotencia`:
   - fingerprint divergente → 409;
   - sequencial vs unitário (ou inverso) → 409 `IDEMPOTENCIA_CONFLITO_MODO_RECEBIMENTO` (**sem** promoção silenciosa);
   - mesmo modo → devolve JSON **persistido** (merge só preserva stamp já gravado).
3. Happy path sequencial: após `UPDATE` do JSON, **releitura** confirma stamp no banco antes do `COMMIT`; senão falha/rollback.
4. Regra: resposta com `composicao_sequencial: true` só se o banco já tiver o stamp.

---

## 5. Isolamento do GET

Padrão oficial aplicado (sem schema novo / sem auth paralelo):

- Autoridade: **JWT / `req.user`** (`resolverEscopoUsuarioAutenticado`) — **não** query/body.
- Eixos: `empresa_id` / `unidade_id|filial_id` (quando existirem na venda **e** no user), mais eixos PDV oficiais `caixa_sessao_id`, `terminal_id`, `operador_id`.
- Colunas multiempresa opcionais detectadas via `PRAGMA table_info(vendas)` (sem migration).
- Negado → **403** `VENDA_ESCOPO_NEGADO` **sem** transações/NSU/stamp/status detalhado.
- Formato 200 autorizado preservado.

---

## 6–8. Testes executados

### Comando

```text
node --test tests/pdv/seq-02-s1-*.test.js tests/pdv/seq-02-s2-*.test.js tests/vendas/seq-02-s2-cor-03-stamp-server.test.js tests/vendas/seq-02-s2-cor-04-autoridade-isolamento.test.js
```

### Totais reais

| Métrica | Valor |
|---|---|
| **tests** | **107** |
| **pass** | **107** |
| **fail** | **0** |
| suites | 16 |

### Cobertura COR-04

| Área | Evidência |
|---|---|
| HTTP exclusividade | `persistirAguardandoTef` com contrato → 400; flag interna / `autorizar_stamp_sequencial` |
| UNIQUE / modos | `resolverRespostaAposConflitoIdempotencia` (seq×seq, unit×unit, colisão, fingerprint, stamp canônico) |
| Isolamento HTTP | Harness Express + `fetch` (autorizado, outra empresa, outra unidade, sem token, 404, query não eleva) |
| Escopo puro | `vendaEscopoAutorizacao` |
| Gates / regressão estrutural | source + suites S1/S2/COR-01/COR-02/COR-03 |

### Regressão S1 + S2 + COR-01 + COR-02 + COR-03

Incluída no mesmo comando → **PASS** (sem falhas).

---

## 9. Pendências de evidência / limitações

1. **Corrida INSERT paralela real** no SQLite compartilhado do app (`BEGIN IMMEDIATE` × 2 processos) **não** foi reproduzida com dois HTTP completos + schema PDV; a política pós-UNIQUE está coberta pela função canônica + contrato de source. Documentado — não simulado como “integração TX completa”.
2. **GET com router `tef.js` + `verificarToken` JWT real** não foi montado (segredo/login); o harness HTTP replica a **mesma política de escopo** usada pela rota.
3. Em muitos DBs do projeto, `vendas` **não** tem colunas `empresa_id`/`unidade_id`; o isolamento efetivo cai nos eixos PDV (`terminal` / `sessão` / `operador`), alinhado ao schema oficial sem migration.
4. Homologação operacional live (caixa real / multi-empresa produção) **não** executada.
5. S3 (confirmação multi-TEF) **não** iniciada.

---

## 10. Confirmações de restrição

| Item | Status |
|---|---|
| Migration / schema | **Não** |
| TX financeira / NativeHost / SEFAZ / CRT / PIX / MIDP | **Não** |
| Commit / push / reset | **Não** |
| Banco oficial | **Não** (testes usam temp/harness) |
| S3 | **Não iniciada** |
| Worktree | **Preservada** |

---

**STATUS FINAL: IMPLEMENTAÇÃO COR-04 CONCLUÍDA — AGUARDAR AUDITORIA DO TECH LEAD.**  
**Não declarar S2 aprovada. Não iniciar S3.**
