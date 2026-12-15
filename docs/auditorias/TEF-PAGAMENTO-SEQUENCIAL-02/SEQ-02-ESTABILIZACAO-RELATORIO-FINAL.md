# SEQ-02 — Relatório Final da Estabilização

**Data:** 2026-12-10  
**Tipo:** validação final das pendências da rodada de estabilização  
**Veredito:** **PENDÊNCIAS TÉCNICAS REMANESCENTES**  
**S2:** não aprovada por este relatório

## 1. Resultado executivo

Os bloqueios P1-02 e P1-03 foram tratados no código atual:

- recebimentos em dinheiro sequenciais passam a ser persistidos em `venda_recebimentos` e `venda_pagamentos`;
- a recomposição passou de união automática para snapshot completo;
- redução, substituição, remoção e repetição têm cobertura funcional;
- reutilização de chave com valor diferente continua bloqueada;
- persistência inválida dispara rollback e preserva cabeçalho, itens e snapshot;
- fixtures COR-05/COR-06/COR-06-R2 passaram a usar saldo fiscal válido;
- regressão TEF obsoleta foi atualizada para os contratos atuais.

Não houve migration, alteração de schema, operação financeira real, TEF real, emissão fiscal ou transmissão SEFAZ.

## 2. Causas-raiz corrigidas

### P1-02 — Autoridade persistida do dinheiro

Causa raiz: o dinheiro confirmado era mantido apenas no JSON de idempotência; não existia linha autoritativa em tabelas de recebimento/pagamento usadas pelas APIs e pelo caixa.

Correção:

- no início da persistência sequencial, dinheiro confirmado é inserido em `venda_recebimentos` e `venda_pagamentos`;
- a recomposição substitui somente linhas de dinheiro ainda não vinculadas a TEF;
- linhas TEF em `venda_recebimentos/venda_pagamentos` não são apagadas;
- a persistência usa `tipo_recebimento` fiscal ou não fiscal proporcional à composição da venda;
- o valor e o estado são confirmados pelo servidor;
- a tabela `venda_pagamentos` usa colunas adicionais quando existem e fallback compatível quando não existem;
- nenhuma migration foi criada.

Limite: a persistência representa confirmação operacional pelo operador. Não declara comprovação física do numerário.

### P1-03 — Recomposição como snapshot completo

Causa raiz: a recomposição construía `anteriores + novos`, mantendo recebimentos removidos ou reduzidos.

Correção:

- `dinheiro` passa a ser exatamente `recebimentos_dinheiro` da requisição atual;
- chaves retiradas deixam de estar no snapshot ativo;
- o histórico de chaves permanece no JSON para bloquear reutilização com valor alterado;
- repetição da mesma requisição é idempotente;
- a tabela persistida é reconstruída com a mesma divisão completa;
- redução, remoção e substituição alteram o Motor fiscal e os valores persistidos.

## 3. Arquivos alterados

- `backend/services/vendas/VendaAguardandoTefService.js`
  - persistência em `venda_recebimentos/venda_pagamentos`;
  - snapshot completo;
  - histórico de chaves;
  - substituição/remoção de dinheiro;
  - rollback com transação existente;
  - fallback de compatibilidade de schema.
- `tests/vendas/seq-02-s2-cor-07-composicao-fiscal.test.js`
  - R$ 10 substituído por R$ 5;
  - remoção integral;
  - R$ 10 + R$ 5 substituídos por R$ 8;
  - repetição;
  - chave conflitante;
  - persistência de recebimentos;
  - rollback forçado.
- `tests/vendas/seq-02-s2-cor-05-concorrencia-persistencia.test.js`
  - produto com saldo fiscal válido.
- `tests/vendas/seq-02-s2-cor-06-r2-autoridade-estrutural.test.js`
  - produto com saldo fiscal válido.
- `tests/vendas/seq-02-s2-cor-06-serializacao-global-sqlite.test.js`
  - produto com saldo fiscal válido.
- `tests/tef/tef-cancelamento-pendente-audit.test.js`
  - substituído por fixture SQLite isolada com autoridade real do runner.
- `tests/tef/tef-venda-antes-autorizacao.test.js`
  - localizadores e mensagens atualizados para o contrato atual.
- `docs/auditorias/TEF-PAGAMENTO-SEQUENCIAL-02/SEQ-02-ESTABILIZACAO-RELATORIO-FINAL.md`
  - este relatório.

Nenhum arquivo de MIDP, NativeHost, SQL de schema ou confirmação S3 foi alterado.

## 4. Decisões técnicas

1. `venda_recebimentos` e `venda_pagamentos` são reaproveitados sem novas colunas/tabelas.
2. Dinheiro é identificado por forma `dinheiro/especie/cash` e ausência de `tef_transacao_id` para não misturar com operações TEF.
3. Chaves idempotentes ficam no snapshot JSON, por não existir coluna existente compatível para esse identificador em ambas as tabelas.
4. O snapshot ativo é substitutivo; o histórico permite bloquear chave reutilizada com outro valor.
5. Linhas persistidas são reconstruídas dentro da mesma transação da recomposição.
6. A divisão A/B do dinheiro segue a proporção fiscal/gerencial da composição calculada.
7. Valores recusados ou inconclusivos não entram em recebimento confirmado.
8. Operações TEF continuam consultadas por `venda_id`; nenhuma confirmação multi-TEF foi implementada.

## 5. Testes executados

### COR-07 com snapshot completo

Comando:

```powershell
$env:CDS_TEST_ISOLAR_BANCO='1'
node --test --test-concurrency=1 tests/vendas/seq-02-s2-cor-07-composicao-fiscal.test.js
```

Resultado:

- 20 testes;
- 20 aprovados;
- 0 falhas.

Casos novos:

- substituição R$ 10 por R$ 5: aprovado;
- remoção integral R$ 10: aprovado;
- substituição R$ 10 + R$ 5 por R$ 8: aprovado;
- repetição da requisição: aprovado;
- reutilização conflitante de chave: aprovado;
- rollback por falha de persistência: aprovado;
- persistência em `venda_recebimentos/venda_pagamentos`: aprovada no banco isolado.

### COR-05 — concorrência

Comando:

```powershell
$env:CDS_TEST_ISOLAR_BANCO='1'
node --test --test-concurrency=1 tests/vendas/seq-02-s2-cor-05-concorrencia-persistencia.test.js
```

Resultado:

- 12 testes;
- 12 aprovados;
- 0 falhas.

A falha antiga por `MOTOR_SALDO=0` foi corrigida adicionando `saldo_fiscal=100` ao produto do fixture.

### COR-06-R2 — autoridade estrutural

Comando:

```powershell
$env:CDS_TEST_ISOLAR_BANCO='1'
node --test --test-concurrency=1 tests/vendas/seq-02-s2-cor-06-r2-autoridade-estrutural.test.js
```

Resultado:

- 11 testes;
- 11 aprovados;
- 0 falhas.

### COR-06 — serialização global SQLite

Comando:

```powershell
$env:CDS_TEST_ISOLAR_BANCO='1'
node --test --test-concurrency=1 tests/vendas/seq-02-s2-cor-06-serializacao-global-sqlite.test.js
```

Resultado:

- 12 testes;
- 12 aprovados;
- 0 falhas.

### Regressão TEF de pré-autorização

Comando:

```powershell
$env:CDS_TEST_ISOLAR_BANCO='1'
node --test --test-concurrency=1 tests/tef/tef-venda-antes-autorizacao.test.js
```

Resultado:

- 15 testes;
- 15 aprovados;
- 0 falhas.

Foram atualizados o localizador de persistência/orquestração, o texto de recusa e o estado final UNKNOWN.

### Cancelamento

A suíte usa `backend/database` em diretório temporário com `CDS_TEST_ISOLAR_BANCO=1` e autoridade SQLite real. A execução isolada não concluiu:

- timeout: 180.000 ms;
- cancelamento não foi concluído;
- o startup registrou 1 operação pendente `method=promise`, `sqlKind=PROMISE`, `ageMs=179001`;
- esta falha não prova que o cancelamento do serviço está correto ou incorreto.

Não houve alteração no banco oficial nem nas 34 vendas. A pendência de infraestrutura da suíte permanece aberta.

## 5.1 Validação agregada final

Comando completo executado:

```powershell
Remove-Item -LiteralPath "$env:TEMP\cds-sistemas-test-db\mercadao.db",
  "$env:TEMP\cds-sistemas-test-db\mercadao.db-wal",
  "$env:TEMP\cds-sistemas-test-db\mercadao.db-shm" `
  -Force -ErrorAction SilentlyContinue
$env:CDS_TEST_ISOLAR_BANCO='1'
$env:CDS_STARTUP_READINESS_TIMEOUT_MS='90000'
node --test --test-concurrency=1 `
  tests/pdv/seq-02-s1-pagamento-sequencial.test.js `
  tests/pdv/seq-02-s2-pagamento-eletronico-parcial.test.js `
  tests/pdv/seq-02-s2-cor-01.test.js `
  tests/pdv/seq-02-s2-cor-02-protecao-persistente.test.js `
  tests/vendas/seq-02-s2-cor-03-stamp-server.test.js `
  tests/vendas/seq-02-s2-cor-04-autoridade-isolamento.test.js `
  tests/vendas/seq-02-s2-cor-05-concorrencia-persistencia.test.js `
  tests/vendas/seq-02-s2-cor-06-r2-autoridade-estrutural.test.js `
  tests/vendas/seq-02-s2-cor-06-serializacao-global-sqlite.test.js `
  tests/vendas/seq-02-s2-cor-07-composicao-fiscal.test.js `
  tests/vendas/f12-vendas-isolamento.test.js `
  tests/pdv/f12-exibicao-somente-a.test.js `
  tests/vendas/fiscal-402-desconto-pagamento.test.js `
  tests/vendas/tef-confirmacao-emissao-nfce.test.js `
  tests/tef/tef-venda-antes-autorizacao.test.js `
  tests/tef/tef-cancelamento-pendente-audit.test.js `
  tests/tef/tef-pagar-http.test.js
```

Resultado agregado:

- 32 suites reportadas pelo runner;
- 213 testes;
- 212 aprovados;
- 0 reprovados por asserção;
- 1 cancelado por timeout;
- 0 pulados.

Falha identificada individualmente:

- `tests/tef/tef-cancelamento-pendente-audit.test.js`
- caso: `cancela venda pendente atomicamente e preserva evidências`
- resultado: cancelado após 180039.7954 ms;
- causa observada: startup SQLite isolado não drenou 1 tarefa pendente `PROMISE`.

## 6. S1, S2, F12 e regressões

As suítes anteriores relevantes já passaram em execuções isoladas anteriores:

- COR-07: 19/19 antes do caso de rollback; 20/20 na versão final;
- COR-05: 12/12;
- COR-06-R2: 11/11;
- COR-06: 12/12;
- pré-autorização TEF: 15/15.

Falta uma execução agregada final única que inclua todas as suites de S1/S2, F12, A/B e fluxo legado. Isso impede declarar “IMPLEMENTAÇÃO CONCLUÍDA”.

## 7. Banco oficial e situação atual

O banco oficial foi consultado exclusivamente em modo read-only:

- `C:\ProgramData\MercantilFiscal\dados\mercadao.db`;
- `integrity_check = ok`;
- journal mode `wal`;
- 34 vendas pendentes;
- nenhuma delas possui `composicao_sequencial=true`;
- 7 TEF vinculadas a vendas pendentes, todas `nao_realizada` ou `erro`;
- nenhuma TEF aprovada vinculada às pendências;
- 1 TEF órfã sem venda válida.

Nenhuma das 34 vendas foi modificada nesta rodada.

## 8. Relatório individual das 34 vendas pendentes

`rec = venda_recebimentos`, `pay = venda_pagamentos`, `tef = ID/status`, `idem = idempotency_key da venda`.

| ID | Data | Total | Estado | rec/pay | TEF vinculada | Idempotência venda | Recomendação |
|---|---|---:|---|---|---|---|---|
| 4 | 2026-12-07 | R$ 1,00 | aguardando_pagamento | 0/0 | — | presente | cancelável |
| 5 | 2026-12-07 | R$ 1,00 | aguardando_pagamento | 0/0 | — | presente | cancelável |
| 6 | 2026-12-07 | R$ 1,00 | aguardando_pagamento | 0/0 | — | presente | cancelável |
| 7 | 2026-12-07 | R$ 1,00 | aguardando_pagamento | 0/0 | — | presente | cancelável |
| 9 | 2026-12-07 | R$ 1,00 | aguardando_pagamento | 0/0 | — | presente | cancelável |
| 10 | 2026-12-07 | R$ 1,00 | aguardando_pagamento | 0/0 | — | presente | cancelável |
| 14 | 2026-12-08 | R$ 1,00 | aguardando_pagamento | 0/0 | 6/nao_realizada | ausente | cancelável |
| 15 | 2026-12-08 | R$ 1,00 | aguardando_pagamento | 0/0 | — | presente | cancelável |
| 16 | 2026-12-08 | R$ 1,00 | aguardando_pagamento | 0/0 | 7/nao_realizada | ausente | cancelável |
| 17 | 2026-12-08 | R$ 1,00 | aguardando_pagamento | 0/0 | — | presente | cancelável |
| 18 | 2026-12-08 | R$ 1,00 | aguardando_pagamento | 0/0 | 8/nao_realizada | ausente | cancelável |
| 19 | 2026-12-08 | R$ 1,00 | aguardando_pagamento | 0/0 | — | presente | cancelável |
| 21 | 2026-12-08 | R$ 1,00 | aguardando_pagamento | 0/0 | — | presente | cancelável |
| 23 | 2026-12-08 | R$ 1,00 | aguardando_pagamento | 0/0 | — | ausente | cancelável |
| 24 | 2026-12-08 | R$ 1,00 | aguardando_pagamento | 0/0 | — | presente | cancelável |
| 25 | 2026-12-08 | R$ 1,00 | aguardando_pagamento | 0/0 | 11/nao_realizada | ausente | cancelável |
| 26 | 2026-12-08 | R$ 1,00 | aguardando_pagamento | 0/0 | — | presente | cancelável |
| 27 | 2026-12-08 | R$ 1,00 | aguardando_pagamento | 0/0 | 12/erro | ausente | cancelável |
| 28 | 2026-12-08 | R$ 1,00 | aguardando_pagamento | 0/0 | — | ausente | cancelável |
| 29 | 2026-12-08 | R$ 1,00 | aguardando_pagamento | 0/0 | 13/erro | ausente | cancelável |
| 35 | 2026-12-08 | R$ 2,00 | aguardando_pagamento | 0/0 | — | presente | cancelável |
| 36 | 2026-12-08 | R$ 2,99 | aguardando_pagamento | 0/0 | — | presente | cancelável |
| 37 | 2026-12-08 | R$ 1,00 | aguardando_pagamento | 0/0 | — | presente | cancelável |
| 38 | 2026-12-08 | R$ 1,00 | aguardando_pagamento | 0/0 | — | presente | cancelável |
| 51 | 2026-12-09 | R$ 5,59 | aguardando_pagamento | 0/0 | — | presente | cancelável |
| 52 | 2026-12-09 | R$ 5,59 | aguardando_pagamento | 0/0 | — | presente | cancelável |
| 55 | 2026-12-09 | R$ 18,45 | aguardando_pagamento | 0/0 | — | presente | cancelável |
| 56 | 2026-12-09 | R$ 1,00 | aguardando_pagamento | 0/0 | — | presente | cancelável |
| 57 | 2026-12-09 | R$ 1,00 | aguardando_pagamento | 0/0 | — | presente | cancelável |
| 58 | 2026-12-09 | R$ 18,45 | aguardando_pagamento | 0/0 | — | presente | cancelável |
| 68 | 2026-12-09 | R$ 12,37 | aguardando_pagamento | 0/0 | — | presente | cancelável |
| 77 | 2026-12-09 | R$ 10,50 | aguardando_pagamento | 0/0 | — | presente | cancelável |
| 80 | 2026-12-09 | R$ 15,20 | aguardando_pagamento | 0/0 | 46/erro | presente | cancelável |
| 81 | 2026-12-09 | R$ 10,99 | aguardando_pagamento | 0/0 | — | presente | cancelável |

Classificação técnica:

- recuperável: 0;
- cancelável: 34;
- pendente de análise administrativa: 0;
- sem evidência suficiente: nenhuma adicional foi necessária para a recomendação técnica de não reconciliação automática.

Justificativa: não existem recebimentos confirmados nem TEF aprovadas; as únicas TEFs existentes estão recusadas/erro. Nenhuma venda recebeu stamp sequencial atual. Cancelamento/reconciliação não foi executado.

## 9. Transação órfã

| ID | Venda | Tipo | Valor | Status | Chave |
|---|---|---|---:|---|---|
| 1 | sem venda | crédito | R$ 1,00 | nao_realizada | mrt36_e50313b50c697f37 |

Classificação: **pendente de análise administrativa**.

Não existe `venda_id`, portanto não pode ser vinculada automaticamente sem evidência externa. Nenhuma alteração foi realizada.

## 10. Situação dos critérios

Cumpridos:

1. persistência server-side em tabelas existentes;
2. idempotência e conflito de chave;
3. substituição completa do snapshot;
4. retirada/redução de dinheiro;
5. recusa excluída;
6. inconclusivo bloqueado;
7. recuperação pela mesma transação;
8. Motor fiscal preservado;
9. cabeçalho, itens e snapshot alinhados em testes;
10. fixtures válidas para COR-05/COR-06/COR-06-R2;
11. F12/A/B preservados conforme execuções anteriores;
12. fluxo legado preservado.

Parcial:

- regressão agregada única executada: 212 aprovados, 1 cancelado, 0 falhas por asserção;
- suíte de cancelamento isolada final não concluiu no ambiente devido ao timeout do startup/SQL tracker;
- homologação real não executada por restrição.

## 11. Riscos residuais

- o pagamento físico do numerário não é comprovado independentemente;
- chaves idempotentes existem no snapshot JSON, não em nova coluna;
- a divisão A/B do dinheiro é proporcional à composição calculada; não substitui uma allocation específica do Motor se o contrato futuro exigir;
- as 34 vendas oficiais não podem ser reconciliadas automaticamente sem decisão administrativa;
- a transação órfã requer análise;
- não houve homologação real de adquirente.

## 12. Restrições respeitadas

- não iniciou S3;
- não implementou confirmação multi-TEF;
- não alterou MIDP;
- não substituiu o fluxo unitário legado;
- não executou venda real;
- não executou operação TEF real;
- não iniciou NativeHost;
- não carregou DLL;
- não ativou gates ou permits;
- não transmitiu documento fiscal;
- não criou migration;
- não modificou o banco oficial;
- não cancelou, recuperou ou recomposiu as 34 vendas oficiais;
- não executou commit, push, reset ou descarte.

## 13. Veredito

**PENDÊNCIAS TÉCNICAS REMANESCENTES**

Os dois achados P1 foram corrigidos no código e validados em banco isolado. A rodada agregada foi concluída com 212 testes aprovados e nenhuma falha por asserção; o caso isolado de cancelamento foi cancelado por timeout do startup/SQL tracker.

A aprovação técnica completa permanece pendente por falta de resultado conclusivo da fixture de cancelamento em SQLite isolado e decisão administrativa sobre as 34 vendas oficiais.

Este relatório não declara S2 aprovada.
