# SEQ-02-S2-COR-03 — Investigação de autoridade server-side

**Tipo:** investigação técnica somente leitura  
**Data:** 2026-12-10  
**Objetivo:** determinar como o backend pode reconhecer e proteger composição sequencial multi-TEF **sem** depender de `localStorage` ou `window`.  
**STATUS FINAL: AGUARDAR DECISÃO DO TECH LEAD. NÃO IMPLEMENTAR COR-03. NÃO INICIAR S3.**

---

## 0. Escopo e restrições

| Restrição | Cumprimento |
|---|---|
| Não alterar código / schema / migration | Cumprido |
| Não TX real / NativeHost / DLL / SEFAZ | Cumprido |
| Não alterar gates / CRT / Destaxa | Cumprido |
| Não commit / push / reset | Cumprido |
| Worktree preservada | Cumprido |

**Artefatos inspecionados:** `backend/rotas/tef.js`, `backend/rotas/vendas.js`, `VendaAguardandoTefService.js`, `VendaPagamentoService.js` (pagamento não fiscal), schema/`database.js` (colunas relevantes), `pdv.js` / orquestrador sequencial (payload de persistência), COR-02 (`PdvSeqMultiTefProtecao`, `GET /tef/venda/:id/transacoes`).

---

## 1. Respostas objetivas

### 1. Existe campo persistido que identifique inequivocamente uma composição sequencial?

**Não.**

| Candidato | Conteúdo atual | Identifica sequencial? |
|---|---|---|
| `vendas.status` / `status_pagamento` | `aguardando_pagamento` | Não — também unitário TEF |
| `vendas.forma_pagamento` | Sequencial envia `'misto'` | Não — legado misto também |
| `vendas.origem` | `'PDV'` | Não |
| `vendas.tef_transacao_id` | `NULL` até confirmar | Não |
| `venda_pagamentos` | Vazio até `confirmar-tef` | Não |
| `tef_transacoes` | N linhas por `venda_id` | Heurística fraca (ver §1.4) |
| `idempotency_response_json` | Cache de resposta pendente (`aguardar_autorizacao_tef`, totais, fiscal) | **Não contém** `composicao_sequencial` hoje |
| Hint COR-02 | `localStorage` | Client-only — fora do escopo de autoridade server-side |

Evidência: `montarRespostaPendente` (`VendaAguardandoTefService.js` ~138–158) não grava flag de composição; `montarPayloadVendaAguardandoTefSequencialPdv` (`pdv.js`) envia `forma_pagamento: 'misto'`, `pagamentos: []`, sem stamp sequencial.

---

### 2. É possível distinguir unitário aguardando TEF de composição sequencial?

**Não de forma inequívoca com o estado atual do banco.**

Ambos podem apresentar:

- `status` / `status_pagamento` = `aguardando_pagamento`
- `venda_pagamentos` / `venda_recebimentos` vazios
- uma ou mais linhas em `tef_transacoes` com `venda_id` preenchido

Pistas fracas (não autoritativas):

| Sinal | Unitário típico | Sequencial típico | Colisão |
|---|---|---|---|
| `forma_pagamento` | `cartao_*` / `pix_tef` | `misto` | Legado misto |
| Body `pagamentos` no POST | Pode trazer linhas | `[]` | Body **ignorado** no path `persistirAguardandoTef` |
| COUNT TEF `aprovado` | 0–1 | 1–N | Ver §1.4 |

---

### 3. É possível identificar composição com apenas uma operação eletrônica parcial?

**Não por identidade; só por heurística incompleta.**

- COUNT(`aprovado`) = 1 → idêntico ao unitário mid-confirm (TEF aprovado, ainda não `confirmar-tef`).
- Heurística melhor: `SUM(valor dos aprovados) < valor_fiscal` enquanto aguarda → **não** é o contrato unitário atual (que exige TEF com valor = `valor_fiscal` em `confirmarPagamentoTef` ~559–565).
- Falha quando a única fatia eletrônica cobre **todo** o `valor_fiscal` (resto em dinheiro/NF ainda não modelado no servidor).

Sem stamp persistido, parcial única permanece ambígua.

---

### 4. A quantidade de `tef_transacoes` basta? Casos em que não

**Não.**

| Caso | COUNT(`aprovado`) | Interpretação errada se COUNT fosse regra |
|---|---|---|
| Unitário: TEF aprovado, operador ainda não confirmou | **1** | Falso “sequencial parcial” |
| Sequencial: 1 débito parcial aprovado | **1** | Indistinguível do unitário |
| Sequencial: 2+ TEFs aprovados, venda aguardando | **≥2** | Sugere multi, mas não prova “sequencial PDV” (misto legado / anomalia) |
| Unitário: recusa + nova tentativa (`liberar-forma-tef` preserva linhas) | 1 aprovado + N negados | COUNT total alto sem ser sequencial |
| Só recusas / timeout sem aprovação | **0** | Não há “pendente de confirmação multi” |
| Anomalia: dois aprovados unitários | **≥2** | Falso positivo de multi |

COR-02 já documenta `eh_multi_tef_aprovado` (`quantidade_aprovados >= 2`) como **heurística informativa**, não prova de composição.

---

### 5. Existe metadado já disponível sem migration?

**Sim — extensão de JSON existente; não há flag pronta hoje.**

| Campo existente | Adequação sem migration |
|---|---|
| **`vendas.idempotency_response_json`** | **Melhor candidato** — já escrito no persistir aguardando; JSON extensível; lido em idempotência/confirm |
| `auditoria.detalhes` | Trilha, não chave de gate confiável sozinha |
| `tef_transacoes.payload_retorno` | Evidência TEF criptografada / retorno — domínio errado |
| `mpfc_politica_snapshot` / `observacao_entrega` | Domínio errado / abuso |
| `origem` | Canal (`PDV`), não composição |

**Conclusão:** é possível **registrar** a informação sem migration **desde que** o POST de aguardar passe a incluir um intent explícito e o backend o grave em `idempotency_response_json` (ou espelho em `montarRespostaPendente`). Isso **ainda não existe** — seria implementação futura (não COR-03).

---

### 6. É possível validar a composição no backend antes de `confirmarPagamentoTef`?

**Somente após existir stamp (ou regra S3 completa).**

Hoje `confirmarPagamentoTef` (`VendaAguardandoTefService.js` ~419+):

1. Exige um único `tef_transacao_id` no body  
2. Venda em `aguardando_pagamento`  
3. TEF `aprovado`  
4. **`tef.valor === venda.valor_fiscal`** (centavos)  
5. Grava **um** pagamento/recebimento A e conclui a venda  

Efeitos:

- Fatias parciais (`valor ≠ valor_fiscal`) **já falham** com `TEF_VALOR_DIVERGENTE` — proteção parcial acidental.  
- Se a composição tiver **um** TEF aprovado no valor fiscal total, o backend **confirma como unitário** — buraco para sequencial “1 eletrônico = total”.  
- Sem stamp, não há como recusar “esta venda é sequencial; use S3”.

Validação pré-confirm **viável depois** de stamp + regras (ex.: se `composicao_sequencial`, recusar caminho mono / exigir soma N TEFs — escopo S3).

---

### 7. Como impedir que outro endpoint finalize a mesma venda?

| Endpoint | Estado atual vs sequencial aguardando | O que faltaria (conceitual) |
|---|---|---|
| `POST /vendas/:id/confirmar-tef` | Principal risco se TEF = `valor_fiscal` | Gate por stamp + política S3 |
| `POST /vendas/:id/pagamento-nao-fiscal` | Exige `venda.status === 'concluida'` — **não** finaliza enquanto só `aguardando_pagamento` | Gate adicional **após** confirm indevido |
| `POST /vendas/:id/cancelar-aguardando-tef` | Cancela (não “finaliza quitada”) | Manter permitido; limpar stamp |
| `POST /vendas/:id/liberar-forma-tef` | Não quita; bloqueia se TEF ainda `aprovado`/`pendente` | Manter; estorno para aprovado |
| Confirmação genérica de venda | Depende de outros paths | Auditar qualquer POST que mude `status`→`concluida` |

Defesa em profundidade (futuro): stamp server-side + gate em **todos** os finalizadores, não só no PDV.

---

### 8. Como preservar cancelamento legítimo e recuperação?

| Necessidade | Mecanismo atual | Direção server-side |
|---|---|---|
| Cancelar venda aguardando | `cancelarAguardandoPorRecusa` — exige `aguardando_pagamento`; default **não** apaga TEFs (preserva evidência) | Continuar **não** bloqueado por stamp sequencial |
| Encerramento admin sem TEF | Flag `exigirSemTefNemPagamento` bloqueia se houver TEF/pagamentos | Manter |
| Liberar forma após recusa | `liberar-forma-tef` | Manter |
| Aprovado exige estorno | Código `TEF_APROVADO_EXIGE_ESTORNO` em liberar | Manter — cancel de venda ≠ estorno automático |
| Recuperação F5 | COR-02: hint + `GET /tef/venda/:id/transacoes` | Substituir autoridade do hint por stamp em `idempotency_response_json` exposto no GET |
| Retry TEF inconclusivo | `idempotency_key` em `tef_transacoes` + máquina PDV | Sem nova venda (`garantirVendaAguardando`) |

---

## 2. Mapa do estado atual (síntese)

```
POST /vendas (aguardar_autorizacao_tef)
  → vendas: aguardando_pagamento, tef_transacao_id NULL, pagamentos NÃO inseridos
  → idempotency_response_json = montarRespostaPendente (sem flag sequencial)

N × processarPagamentoTEF
  → tef_transacoes (aprovado|negado|…) com venda_id
  → PDV sessão + hint COR-02 (client)

POST confirmar-tef (mono)
  → 1 TEF valor == valor_fiscal → concluida + 1 venda_pagamento

GET /tef/venda/:id/transacoes (COR-02)
  → snapshot readonly; eh_multi_tef_aprovado = heurística
```

---

## 3. Alternativas técnicas (não implementar)

Classificação relativa (1 = mais favorável no critério).

| # | Alternativa | Segurança | Compat. unitário | Migration | Impacto DB oficial | Impacto legado | Testes isolados | Riscos principais |
|---|---|---|---|---|---|---|---|---|
| **A** | Stamp `composicao_sequencial` (+ opcional plano) em **`idempotency_response_json`** no POST sequencial; gate em `confirmar-tef` / expor no GET | Alta | Alta (ausência = unitário) | **Não** | Baixo (JSON) | Baixo se só path sequencial seta | Altos | Stamp omitido no client → sem proteção; precisa contrato de body confiável |
| **B** | Coluna dedicada `vendas.composicao_sequencial` / `modo_recebimento` | Muito alta | Alta c/ default | **Sim** | Médio | Médio (deploy/schema) | Altos | Ciclo de migration/homologação |
| **C** | Gate só por `SUM(aprovados.valor)` vs `valor_fiscal` (sem stamp) | Média | Alta p/ parcial ≠ total | Não | Nenhum | Baixo | Altos | Falso negativo se 1 TEF = total fiscal; não prova “sequencial” |
| **D** | `COUNT(aprovado) ≥ 2` ⇒ sequencial | Baixa | Quebra unitário mid / bordas | Não | Nenhum | Arriscado | Fáceis e fracos | Falsos +/− (§1.4) |
| **E** | Pré-inserir `venda_pagamentos` “planejados” no aguardar | Alta p/ forma da composição | Média (consumidores assumem pós-confirm) | Talvez | Médio | Médio | Médios | Mudança semântica de pagamentos |
| **F** | Só auditoria (`auditoria.detalhes`) | Baixa p/ gate | Alta | Não | Baixo | Baixo | Médios | Race / ausência de linha |
| **G** | Manter só COR-02 (localStorage + GET) | Baixa sem storage / outro perfil | Alta | Não | Nenhum | Nenhum | Já cobertos | Sem autoridade server-side |

### Recomendação técnica fundamentada

**Preferir A (stamp em `idempotency_response_json`) combinada com C (checagens de soma/quantidade) como defesa em profundidade**, em sprint futura autorizada — **não nesta investigação**.

Motivos:

1. **Sem migration** e reutiliza canal já persistido no aguardar.  
2. Distingue unitário (sem stamp) de sequencial (stamp explícito no POST do orquestrador).  
3. Permite ao backend **recusar** `confirmar-tef` mono quando a venda é sequencial — fecha o buraco “1 TEF = valor_fiscal”.  
4. Permite ao `GET .../transacoes` devolver `composicao_sequencial: true` como autoridade pós-F5, aposentando a dependência do hint.  
5. Cancelamento legítimo permanece ortogonal ao stamp (limpar stamp/hint após cancel OK).  
6. Confirmação multi-pagamento / estoque / NFC-e continua **S3**.

**Não recomendar D** como regra de negócio.  
**B** é superior em modelagem se o Tech Lead aceitar migration no banco oficial.  
**G** insuficiente para o objetivo desta COR-03 (autoridade server-side).

---

## 4. Riscos se nada for feito no servidor

1. Cliente sem hint (F5 + limpeza de storage / outro browser) → proteção COR-02 não rehidrata.  
2. Chamada direta à API `confirmar-tef` com TEF de valor fiscal total em venda “sequencial” → quitação indevida.  
3. Heurísticas COUNT/SUM sozinhas geram falsos positivos/negativos e conflituam com unitário.  
4. S3 sem stamp herdará a mesma ambiguidade.

---

## 5. Fora de escopo / não realizado

- Implementação de qualquer alternativa A–G  
- Alteração de `confirmarPagamentoTef`  
- Migration / schema  
- S3 (confirmação multi-TEF)  
- TX reais / NativeHost / SEFAZ / commit  

---

## 6. Confirmações

| Item | Status |
|---|---|
| Código alterado | **Não** |
| Schema / banco oficial | **Não** |
| COR-03 implementada | **Não** |
| S3 iniciada | **Não** |

---

**STATUS FINAL: AGUARDAR DECISÃO DO TECH LEAD. NÃO IMPLEMENTAR COR-03. NÃO INICIAR S3.**
