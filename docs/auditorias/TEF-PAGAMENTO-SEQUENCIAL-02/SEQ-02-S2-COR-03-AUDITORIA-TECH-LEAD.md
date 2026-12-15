# SEQ-02-S2-COR-03 — AUDITORIA TECH LEAD (Stamp server-side)

**Data:** 2026-12-10  
**Modo:** SOMENTE LEITURA — nenhum arquivo de código alterado nesta etapa  
**Referências:** `SEQ-02-S2-COR-03-RELATORIO.md`, `SEQ-02-S2-COR-03-INVESTIGACAO.md`  
**S3:** **NÃO INICIADA / NÃO AUTORIZADA**

---

## STATUS FINAL: REPROVADA — CORREÇÕES NECESSÁRIAS

A implementação entrega o núcleo útil (stamp em `idempotency_response_json`, gates em `confirmar-tef` / NF, cancelamento com histórico, GET informativo). Porém **falha critérios obrigatórios** de exclusividade do contrato de entrada, consistência sob concorrência UNIQUE, isolamento empresa/unidade no GET e qualidade de evidência automatizada (HTTP/TX/auth).

---

## 0. Restrições observadas

| Restrição | Cumprimento |
|---|---|
| Não alterar código / testes | Cumprido |
| Não migration / schema | Cumprido |
| Não banco oficial / TX TEF-PIX / NativeHost / SEFAZ | Cumprido |
| Não commit / push / reset / checkout destrutivo | Cumprido |
| Worktree preservada | Cumprido |
| Não iniciar S3 | Cumprido |

**Testes reexecutados nesta auditoria (isolados):**

```text
node --test tests/pdv/seq-02-s1-*.test.js tests/pdv/seq-02-s2-*.test.js tests/vendas/seq-02-s2-cor-03-stamp-server.test.js
→ tests 80 / pass 80 / fail 0  (duration_ms ≈ 6191)
```

Obs.: o require de `VendaAguardandoTefService` abre DB temporário (`%TEMP%\cds-sistemas-test-db\mercadao.db`), **não** o banco oficial do projeto.

---

## 1. Arquivos e funções efetivamente rastreados

| Arquivo | Funções / trechos |
|---|---|
| `backend/services/vendas/composicaoSequencialStamp.js` | `ehContratoPersistenciaSequencial`, `aplicarStamp…`, `lerStamp…`, `mesclarPreservandoStamp`, `encerrarProtecao…`, `deveBloquearFinalizacaoUnitaria`, `resumirConsistenciaTef` |
| `backend/services/vendas/VendaAguardandoTefService.js` | `montarRespostaPendente`, `persistirAguardandoTefSequencial`, `persistirAguardandoTef` (idempotência + UNIQUE), `confirmarPagamentoTef` (gate), `cancelarVendaAguardandoTefInterno` (encerrar), exports |
| `backend/services/vendas/VendaPagamentoService.js` | desvio `flagAguardar` → `persistirAguardandoTef` em `POST /vendas`; caminhos `concluida`/estoque (sem stamp) |
| `backend/rotas/vendas.js` | `POST /aguardando-tef-sequencial`, `POST /:id/confirmar-tef`, `POST /:id/pagamento-nao-fiscal` (gate), cancelar/liberar |
| `backend/rotas/tef.js` | `GET /venda/:vendaId/transacoes` |
| `backend/middleware/validarCaixaAberto.js` | `validarCaixaSeOrigemPdv` / `validarCaixaAberto` |
| `frontend/pdv/js/pdv.js` | `persistirVendaAguardandoTefSequencialPdv` |
| `frontend/pdv/js/pdvSeqMultiTefProtecao.js` | rehidratação; hint localStorage auxiliar |
| Testes | `tests/vendas/seq-02-s2-cor-03-stamp-server.test.js` + regressões S1/S2/COR-01/COR-02 |

---

## 2. Fluxo completo do contrato até o stamp persistido

```text
PDV sequencial
  → persistirVendaAguardandoTefSequencialPdv
  → POST /api/vendas/aguardando-tef-sequencial (+ validarCaixaSeOrigemPdv)
  → persistirAguardandoTefSequencial
       força aguardar_autorizacao_tef=true
       força contrato_recebimento=SEQ_02_PAGAMENTO_SEQUENCIAL_PDV
  → persistirAguardandoTef
       sequencialPorContrato = ehContratoPersistenciaSequencial(body)
       BEGIN
         INSERT vendas (aguardando_pagamento, …)
         INSERT itens
         montarRespostaPendente(+ stamp se sequencialPorContrato)
         UPDATE idempotency_response_json
       COMMIT
  → resposta com composicao_sequencial / contrato / stamp_em
```

**Caminho paralelo (problema):** `POST /api/vendas` com `aguardar_autorizacao_tef` + contrato no body também entra em `persistirAguardandoTef` via `VendaPagamentoService` e **grava o mesmo stamp**, sem passar pelo endpoint dedicado.

---

## 3. Evidência de atomicidade e idempotência

| Cenário | Evidência | Classificação |
|---|---|---|
| Happy path INSERT + UPDATE JSON na mesma TX | `BEGIN` → INSERT → UPDATE `idempotency_response_json` → `COMMIT`; `catch` → `ROLLBACK` | **APROVADO** |
| Falha mid-TX | Rollback impede venda parcial | **APROVADO** (código); sem teste de integração TX | evidência automatizada **PENDENTE** |
| Idempotência mesma chave pendente | Lê existente; `mesclarPreservandoStamp`; se contrato e sem stamp, aplica e **UPDATE** JSON | **APROVADO** (com ressalva de upgrade unitário→sequencial) |
| Corrida UNIQUE `idempotency_key` | `catch` UNIQUE monta `respostaDup` com stamp em memória e **retorna 200 sem UPDATE no banco** (`VendaAguardandoTefService.js` ~428–440) | **REPROVADO** |
| JSON nulo / inválido | `parseJsonResposta` → null; `lerStamp` → proteção inativa | **APROVADO** |
| Props desconhecidas | merge preserva stamp sem apagar demais campos do novo objeto | **APROVADO** |
| Resposta idempotente vs stamp | caminho normal/idempotente alinhados; UNIQUE race pode **contradizer** (HTTP stamped, DB sem) | **REPROVADO** |

---

## 4. Matriz de finalizadores e gates

| Caminho | Altera status/estoque/quitação? | Consulta stamp antes de efeito irreversível? | Classificação |
|---|---|---|---|
| `POST /vendas/:id/confirmar-tef` → `confirmarPagamentoTef` | Sim (concluída, estoque, fiscal) | Sim — `deveBloquearFinalizacaoUnitaria` → 409 `SEQ_AGUARDA_CONFIRMACAO_MULTI_TEF` | **APROVADO** |
| `POST /vendas/:id/pagamento-nao-fiscal` | Sim (quitação NF / efeitos do serviço) | Sim — gate lê `idempotency_response_json` antes de seguir | **APROVADO** |
| `POST /vendas` (criar concluída / dinheiro etc.) | Sim | N/A para stamp (não é path aguardando sequencial); unitário legado | **NÃO APLICÁVEL** ao gate sequencial |
| `POST /vendas` + `aguardar` **com** contrato | Grava stamp (entrada) | — | Ver falha §A (entrada não exclusiva) |
| `POST /vendas/:id/liberar-forma-tef` | Não finaliza venda | Não exige stamp (libera tentativa) | **NÃO APLICÁVEL** como finalizador |
| `POST /vendas/:id/cancelar-aguardando-tef` | Cancela pendente | Após cancel confirmado, `encerrarProtecao…` | **APROVADO** (não é conclusão unitária) |
| Confirmação multi-TEF dedicada | — | — | **NÃO APLICÁVEL** (S3) |
| `GET /tef/venda/:id/transacoes` | Somente leitura | Expõe stamp; não finaliza | **NÃO APLICÁVEL** como finalizador |

**Regra:** venda sequencial com `protecao_ativa` **não** conclui pelos caminhos unitários rastreados (`confirmar-tef`, NF) — **APROVADO** nesses dois. Demais finalizadores genéricos de venda já concluída não foram encontrados como bypass do aguardando sequencial nesta auditoria.

---

## 5. Verificação de isolamento e autorização

| Ponto | Evidência | Classificação |
|---|---|---|
| Entrada sequencial | `validarCaixaSeOrigemPdv` (caixa se origem PDV); sem checagem explícita empresa/unidade da venda | **PENDENTE DE EVIDÊNCIA** (auth operacional multi-tenant) |
| `POST /:id/confirmar-tef` | Mesmo middleware de caixa | **PENDENTE DE EVIDÊNCIA** empresa/unidade |
| `GET /tef/venda/:vendaId/transacoes` | Apenas `verificarToken`; `SELECT … WHERE id = ?` **sem** filtro empresa/unidade/caixa | **REPROVADO** |
| PDV → endpoint dedicado | `persistirVendaAguardandoTefSequencialPdv` usa `/vendas/aguardando-tef-sequencial` | **APROVADO** (client) |

---

## 6. Checklist obrigatório (A–F)

### A. Contrato de entrada

| Item | Resultado | Evidência |
|---|---|---|
| Somente `POST …/aguardando-tef-sequencial` estabelece intenção | **REPROVADO** | `VendaPagamentoService` desvia `flagAguardar` → `persistirAguardandoTef`; contrato no body de `POST /vendas` também stampa |
| Validação exata `SEQ_02_PAGAMENTO_SEQUENCIAL_PDV` | **APROVADO** | `ehContratoPersistenciaSequencial` (trim/upper + exige `aguardar_autorizacao_tef`) |
| `composicao_sequencial: true` isolado não autentica | **APROVADO** | contrato ausente → `false`; `mesclarPreservandoStamp` remove booleano solto sem contrato |
| Endpoint unitário legado sem contrato não grava stamp | **APROVADO** | `sequencialPorContrato === false` → `montarRespostaPendente` sem stamp |
| Auth / autorização / empresa / unidade | **PENDENTE DE EVIDÊNCIA** / parcial | caixa PDV sim; empresa/unidade não evidenciados |

### B. Persistência e idempotência

| Item | Resultado |
|---|---|
| Atomicidade INSERT + stamp | **APROVADO** (happy path) |
| Preservação integral do JSON anterior (merge) | **APROVADO** |
| JSON inválido / nulo / props desconhecidas | **APROVADO** |
| Repetição / concorrência | **REPROVADO** (UNIQUE sem persistir stamp) |
| Resposta idempotente não perde/contradiz stamp | **REPROVADO** (race UNIQUE) |
| Rollback sem venda parcial | **APROVADO** (código) |

### C. Autoridade server-side

| Item | Resultado |
|---|---|
| Gates consultam stamp persistido | **APROVADO** |
| localStorage / payload FE / COUNT / `eh_multi_tef_aprovado` não são autoridade | **APROVADO** |
| Interpretação ativa/encerrada | **APROVADO** (`protecao_ativa = stamped && !encerrada`) |
| Updates genéricos / merge preservam stamp | **APROVADO** (`mesclarPreservandoStamp` nos updates de confirmação idempotente) |

### D. Finalizadores

| Item | Resultado |
|---|---|
| Matriz §4 | **APROVADO** nos finalizadores unitários críticos; multi confirmação = S3 |
| Sequencial ativa não conclui unitário | **APROVADO** (`confirmar-tef`, NF) |

### E. Cancelamento e recuperação

| Item | Resultado |
|---|---|
| Encerra proteção só após cancel confirmado | **APROVADO** (UPDATE cancel → encerrar → COMMIT) |
| Histórico do stamp preservado | **APROVADO** (`composicao_sequencial` permanece) |
| Falha / concorrência cancel | **APROVADO** parcial (`changes===0` → 409; rollback no catch) — sem teste de stress |
| TEF aprovado não estornado automaticamente | **APROVADO** (mensagem preserva evidências; estorno via fluxos existentes) |
| Recuperação inconclusiva / idempotência | **APROVADO** estrutural (PDV); **PENDENTE** homologação live |
| Cancel não elimina evidências | **APROVADO** |

### F. Endpoint GET de transações

| Item | Resultado |
|---|---|
| Autenticação | **APROVADO** parcial (`verificarToken`) |
| Autorização / isolamento empresa-unidade | **REPROVADO** |
| Dados do banco; campos informativos ≠ autoridade | **APROVADO** |
| Venda inexistente / JSON inválido / TX inconsistente | **APROVADO** (404; stamp false; soma informativa) |

---

## 7. Resultado real dos testes

| Comando | Totais |
|---|---|
| `node --test tests/pdv/seq-02-s1-*.test.js tests/pdv/seq-02-s2-*.test.js tests/vendas/seq-02-s2-cor-03-stamp-server.test.js` | **80 pass / 0 fail / 11 suites** |

| Suite (aprox.) | Papel |
|---|---|
| S1 + S2 + COR-01 + COR-02 | Regressão máquina/UI/orquestrador (majoritariamente unitário/mock) |
| COR-03 (13 testes) | Funções puras do stamp + **assert.match** em fontes (`pdv.js`, `vendas.js`, `tef.js`, service) |

**Qualidade da suíte vs. critérios da auditoria:**

| O que os testes exercitam | HTTP real | Persistência/TX | Auth empresa | Gates end-to-end |
|---|---|---|---|---|
| COR-03 | Não | Não (só helpers) | Não | Não (só função pura + string no source) |

Conclusão: **80/80 PASS não prova** atomicidade, concorrência UNIQUE, isolamento GET nem contrato HTTP exclusivo. Classificação da cobertura automatizada dos itens obrigatórios: **PENDENTE DE EVIDÊNCIA** / insuficiente para liberar S3.

---

## 8. Falhas encontradas (arquivo / função / evidência)

1. **Entrada não exclusiva** — `VendaPagamentoService.js` (~993–995) + `persistirAguardandoTef`  
   Qualquer `POST /vendas` com `aguardar_autorizacao_tef` + `contrato_recebimento=SEQ_02_…` grava stamp. Viola “somente endpoint dedicado”.

2. **Corrida UNIQUE sem persistir stamp** — `persistirAguardandoTef` catch UNIQUE (~428–440)  
   Resposta HTTP pode trazer `composicao_sequencial: true` enquanto `idempotency_response_json` no banco permanece sem stamp → gates posteriores **não bloqueiam**.

3. **GET sem isolamento multi-tenant** — `tef.js` `GET /venda/:vendaId/transacoes`  
   Token genérico + lookup só por `id`; expõe status TEF/stamp de qualquer venda conhecida.

4. **Testes não cobrem contratos obrigatórios de integração** — `seq-02-s2-cor-03-stamp-server.test.js`  
   Itens 1/4/12/13 são em grande parte source-match; item 1 chama `montarRespostaPendente` com `composicao_sequencial: true` (helper), não o pipeline HTTP do contrato.

---

## 9. Distinção de evidências

| Camada | Status nesta auditoria |
|---|---|
| Testes automatizados isolados (funções + strings + mocks PDV) | **80/80 PASS** |
| Validação de integração HTTP/DB/TX/auth | **Não executada** (e não coberta de forma adequada pelos testes atuais) |
| Homologação operacional (caixa real, TEF, multi-empresa) | **Não executada** — fora do escopo desta etapa |

---

## 10. Correções necessárias antes de S3 (orientação — sem implementar aqui)

1. Impedir stamp via `POST /vendas` legado (rejeitar contrato nessa rota **ou** exigir que só `persistirAguardandoTefSequencial` chame `aplicarStamp`).  
2. No catch UNIQUE, persistir stamp com `UPDATE` (mesma lógica do caminho idempotente) antes do `res.json`, ou reconsultar e não alegar stamp sem gravação.  
3. Restringir `GET /tef/venda/:id/transacoes` por empresa/unidade (e/ou sessão de caixa) alinhado ao restante do PDV.  
4. Ampliar testes: HTTP (supertest ou equivalente), TX atomicidade, race UNIQUE, auth negativa no GET — ainda sem banco oficial / TX financeira.

Itens **APROVADOS** (gates unitários, contrato string, booleano isolado, merge, cancelamento com histórico) podem ser preservados; não autorizam S3 sozinhos.

---

## 11. Decisão

| Critério | Valor |
|---|---|
| Liberar S3? | **NÃO** |
| Status | **REPROVADA — CORREÇÕES NECESSÁRIAS** |
| Próximo passo autorizado | Correções COR-03 (ou COR-04) + reauditoria Tech Lead |

**Não iniciar S3.**
