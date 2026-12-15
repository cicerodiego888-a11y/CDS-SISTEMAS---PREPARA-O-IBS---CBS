# SEQ-02/S3 — Validação final da conciliação eletrônica

## Veredito

**CORREÇÃO APROVADA PARA RECUPERAÇÃO CONTROLADA**

Não houve recuperação da venda 91, operação TEF real, alteração do banco oficial, baixa de estoque ou emissão fiscal.

## Escopo auditado

- `backend/services/vendas/VendaAguardandoTefService.js`
- `frontend/pdv/js/pdv.js`
- `tests/pdv/seq-02-s3-confirmacao-multi-tef.test.js`

## Atomicidade

A recomposição permanece dentro da transação SQLite existente:

1. snapshot e transações são consultados;
2. itens e composição fiscal são recalculados;
3. recebimentos em dinheiro são substituídos;
4. linhas eletrônicas são conciliadas;
5. cabeçalho fiscal/gerencial é atualizado;
6. snapshot é atualizado;
7. `COMMIT` é executado uma única vez.

Qualquer exceção chama `ROLLBACK`, preservando o estado anterior das quatro áreas:

- venda/cabeçalho;
- itens;
- `venda_recebimentos`;
- `venda_pagamentos`;
- `idempotency_response_json`.

## Evidências de rollback

Testes isolados com triggers forçados:

| Falha simulada | Resultado |
|---|---|
| INSERT em `venda_recebimentos` | rollback, 0 linhas recebimento, 0 linhas pagamento |
| INSERT em `venda_pagamentos` | rollback, snapshot permanece igual ao anterior |
| UPDATE do snapshot da venda | rollback, recebimentos e pagamentos não persistem |

Os três casos foram aprovados em SQLite temporário.

## Concorrência e idempotência

Testado com duas recomposições simultâneas da mesma venda:

- nenhuma duplicação;
- uma linha em `venda_recebimentos`;
- uma linha em `venda_pagamentos`;
- venda permanece aguardando;
- saldo residual preservado.

Repetição pós-sucesso não duplica nem altera o resultado comercial.

## Integridade TEF

Casos validados:

- duas operações TEF aprovadas na mesma venda;
- NSU preservado;
- autorização preservada;
- modalidade preservada;
- valor individual preservado;
- transações recusadas não promovidas;
- transações inconclusivas não promovidas;
- TEF vinculado a outra venda não promovido;
- linha comercial divergente bloqueada;
- duas linhas comerciais da mesma transação bloqueadas como duplicidade.

## Regressões executadas

Resultados individuais:

| Suite | Resultado |
|---|---:|
| Conciliação S3 ampliada | 20/20 |
| S1 pagamento sequencial | 25/25 |
| S2 PDV/proteção/parcial | 44/44 |
| COR-07 composição fiscal | 20/20 |
| `node --check` | aprovado |
| `git diff --check` nos arquivos alterados | aprovado |

## Arquivos alterados

- `backend/services/vendas/VendaAguardandoTefService.js`
- `frontend/pdv/js/pdv.js`
- `tests/pdv/seq-02-s3-confirmacao-multi-tef.test.js`

O relatório da venda 91 permanece em:

- `docs/auditorias/TEF-PAGAMENTO-SEQUENCIAL-02/SEQ-02-S3-INCIDENTE-91-RECUPERACAO.md`

## Limites preservados

- Venda 91 não foi recuperada.
- Banco oficial não foi escrito.
- Nenhuma operação TEF nova foi iniciada.
- Nenhum permit foi consumido.
- Nenhum estoque foi baixado.
- Nenhuma NFC-e foi emitida.
- Nenhum NativeHost/DLL foi iniciado.
- Nenhum commit/push foi realizado.
