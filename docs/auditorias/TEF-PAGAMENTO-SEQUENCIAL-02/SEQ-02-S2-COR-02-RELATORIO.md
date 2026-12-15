# SEQ-02-S2-COR-02 — Proteção persistente da venda multi-TEF pendente

**Data:** 2026-12-10  
**Status:** CORREÇÃO CONCLUÍDA — **AGUARDAR AUDITORIA DO TECH LEAD**  
**S3:** **NÃO AUTORIZADA / NÃO INICIADA**

---

## 1. Investigação inicial (somente leitura)

### Lacuna encontrada

| Capacidade | Situação pré-COR-02 |
|---|---|
| Venda `aguardando_pagamento` | Existe (`persistirVendaAguardandoTef`) |
| N `tef_transacoes` com `venda_id` + `aprovado` | Existe no DB |
| `GET /vendas/:id` | Existe (status da venda) |
| `GET /tef/venda/:id/comprovantes` | Só lê `venda_pagamentos` (vazio até confirmar) |
| `GET /tef/transacoes-pendentes` | Só `status=pendente` — **exclui aprovados** |
| `GET /tef/transacoes/recentes` | Frágil (janela/limit) |
| Flag backend “composicao_sequencial” | **Não existe** |
| `__pdvSeqAguardaConfirmacaoMultiTef` | Só `window` — **morre no F5** |
| `cds_pdv_venda_aberta` | Restaura carrinho — **sem venda_id TEF** |

**Conclusão:** nenhuma API existente listava TEFs aprovados de uma venda ainda aguardando. Não se pode presumir que toda `aguardando_pagamento` seja multi-TEF sequencial (unitário TEF também usa esse status).

### Menor solução adotada

1. **Hint não-autoritativo** em `localStorage` (`cds_pdv_seq_multi_tef_hint:{uid}`) — só aponta `vendaId` + `composicaoSequencial: true`.  
2. **Endpoint somente leitura** (sem migration/schema):  
   `GET /api/tef/venda/:vendaId/transacoes`  
   → status da venda + linhas de `tef_transacoes` + flags derivadas.  
3. **Rehidratação** no boot do PDV e antes de finalizações legadas: hint + comprovação backend → recria a marca em memória.  
4. Sem hint sequencial → **não bloqueia** (protege unitário aguardando TEF).

---

## 2. Solução — proteção após reload

```
marcarComposicaoSequencialEletronicaPendentePdv(vendaId)
  → window.__pdvSeqAguardaConfirmacaoMultiTef = { ativo, vendaId, ... }
  → PdvSeqMultiTefProtecao.salvarHint({ vendaId, composicaoSequencial: true })

F5 / reentrada
  → window limpo; hint permanece
  → inicializarPDV → rehidratarProtecaoSequencialMultiTefPdv()
       lerHint → GET /tef/venda/:id/transacoes
       avaliarRehidratacao(hint, estado)
       se aguardando + TEF aprovado + hint sequencial → remarcar window
```

| Requisito | Atendimento |
|---|---|
| Sobrevive F5 | Sim (hint + API) |
| Abandono tela sequencial | Sim (hint + marca; limparSessão já remarcaria) |
| Reentrada PDV | Sim (`inicializarPDV`) |
| `venda_id` correta | Hint + checagem de divergência com backend |
| Não bloquear sem eletrônico pendente | Sem hint ou sem TEF aprovado → não protege |
| Não só `window` | Hint + API autoritativa do estado |
| Não só localStorage autoritativo | Hint insuficiente sem backend |
| Sem segunda venda / sem mudar financeiro-fiscal | Endpoint GET; só leitura |

---

## 3. Proteção dos fluxos

| Fluxo | Tratamento COR-02 |
|---|---|
| `confirmarVendaComTefPdv` (legado/misto/unitário) | `await garantirProtecao…` + bloqueio se marca |
| Pagamento não fiscal | Mesmo guard — não conclui composição multi-TEF |
| Cancelamento `cancelar-aguardando-tef` | **Permitido** (legítimo); após sucesso → limpa marca + hint |
| Liberação definitiva pós-confirmação multi | **S3** — não inventada aqui |

`confirmarPagamentoTef` (backend) **não** foi alterado (restrição explícita).

---

## 4. Ciclo de vida da proteção

| Evento | Ação |
|---|---|
| Eletrônico aprovado na sequência | Marca + hint |
| F5 / reentrada | Rehidrata se backend comprova |
| Venda deixa de aguardar | Avaliação pede `limparHint` |
| Cancelamento aguardando OK | Limpa marca + hint |
| Confirmação multi-TEF | **S3** — `limparMarca…` / hint (contrato documentado na auditoria COR-01) |

Não há liberação fictícia após “confirmação multi” nesta correção.

---

## 5. Arquivos alterados / criados

| Arquivo | Papel |
|---|---|
| `backend/rotas/tef.js` | `GET /venda/:vendaId/transacoes` (readonly) |
| `frontend/pdv/js/pdvSeqMultiTefProtecao.js` | **Novo** — hint + avaliação pura |
| `frontend/pdv/js/pdv.js` | Marca+hint, rehidratação, guards NF/confirm, limpeza pós-cancel |
| `frontend/pdv/index.html` | Script do módulo |
| `tests/pdv/seq-02-s2-cor-02-protecao-persistente.test.js` | **Novo** |
| `docs/.../SEQ-02-S2-COR-02-RELATORIO.md` | Este relatório |

**Não alterados:** `confirmarPagamentoTef`, Destaxa, CRT, gates, schema, MIDP, motor fiscal, NativeHost/DLL.

---

## 6. Testes e resultados

```
node --test tests/pdv/seq-02-s1-pagamento-sequencial.test.js \
  tests/pdv/seq-02-s2-pagamento-eletronico-parcial.test.js \
  tests/pdv/seq-02-s2-cor-01.test.js \
  tests/pdv/seq-02-s2-cor-02-protecao-persistente.test.js
```

| Suite | Resultado |
|---|---|
| S1 + S2 + COR-01 (regressão) | **59 PASS** |
| COR-02 | **8 PASS** |
| **Total** | **67 PASS / 0 FAIL** |

Cobertura COR-02:

1. Proteção após reload (hint + reavaliação)  
2. `venda_id` correta / divergente  
3. Sem eletrônico pendente → não bloqueia  
4. Multi-TEF pendente bloqueada após “reload”  
5. Reentrada PDV (contrato boot)  
6. Endpoints alternativos (contrato guards)  
7. Cancelamento legítimo separado  
8. (+ hint/backend ausente / venda não aguardando)

---

## 7. Limitações restantes

1. **S3** — confirmação multi-TEF / liberação oficial pós-confirm.  
2. Sem flag server-side `composicao_sequencial`: sem hint (outro browser/perfil/limpeza de storage) a proteção **não** reaparece — evita falso positivo em unitário.  
3. Endpoint novo é readonly; HML com DB real não exercitado nesta sprint.  
4. Backend `confirmarPagamentoTef` continua sem gate sequencial (restrição COR-02) — defesa principal no PDV + rehidratação.

---

## 8. Confirmações

| Item | Status |
|---|---|
| Schema / migration / banco oficial | **Não** |
| TX TEF/PIX / NativeHost / DLL / SEFAZ | **Não** |
| `confirmarPagamentoTef` / multi-pagamento definitivo | **Não alterado** |
| Commit / push / reset | **Não** |
| S3 | **Não iniciada** |
| Worktree | **Preservada** |

---

**STATUS FINAL: AGUARDAR AUDITORIA DO TECH LEAD. S3 NÃO AUTORIZADA.**
