# Incidente SEQ-02/S3 — Venda 91 e TEF 48

## Estado do incidente

**Não houve recuperação executada.**

Não foi criada nova operação TEF, não houve alteração da venda 91, não houve baixa de estoque, não houve emissão fiscal e não houve alteração do banco oficial nesta análise.

## Evidências financeiras

- Venda: 91
- Código: `VND-AGT-20261211175539-614`
- Status da venda: `aguardando_pagamento`
- Status de pagamento: `aguardando_pagamento`
- Total operacional: R$ 25,00
- Valor fiscal: R$ 25,00
- Transação TEF: 48
- Modalidade: cartão de débito
- Valor aprovado: R$ 12,00
- Status TEF: `aprovado`
- NSU: `3282`
- Autorização: `211139`
- Adquirente: `Userede`
- Bandeira: `Visa`
- Chave canônica: `pdv-op-5450abc4-33df-403b-9980-e863c8185d23`
- Resultado financeiro: `CONFIRMED_SUCCESS`
- Resultado Destaxa: código `00`

## Vínculos persistidos

- `tef_transacoes.id=48` possui `venda_id=91`.
- Não existe linha em `venda_pagamentos` para venda 91.
- Não existe linha em `venda_recebimentos` para venda 91.
- `vendas.tef_transacao_id` continua `NULL`.
- A composição sequencial contém TEF 48 aprovado e está marcada válida.
- O saldo operacional permanece R$ 13,00.

## Slot TEF-28

- Sessão ativa.
- Slot débito em `PRONTO_REVERSAO`.
- Permit débito `CONSUMED`.
- Resultado confirmado.
- Venda vinculada: 91.
- TEF vinculado: 48.
- Permit efetivo: R$ 12,00.

`PRONTO_REVERSAO` significa que a fase de pagamento confirmou e que o fluxo de reversão está preparado. Não confirma a conclusão comercial da venda nem substitui os registros em `venda_pagamentos` e `venda_recebimentos`.

## Divergência R$ 12,00 / R$ 1,00

R$ 1,00 é referência histórica da sessão inicial, não teto máximo. O código atual aceita valores positivos inteiros em centavos.

Ao consumir o permit, o valor efetivo foi sincronizado no slot e no permit:

- Permit inicial: R$ 1,00;
- Permit efetivo: R$ 12,00;
- Estado após autorização: `CONSUMED`;
- Resultado: confirmado.

R$ 12,00 não foi rejeitado por extrapolar R$ 1,00.

## Causa raiz

A recomposição sequencial atualizava o snapshot/fiscal e registrava o TEF aprovado na composição, mas não criava linhas comerciais individuais em `venda_pagamentos` e `venda_recebimentos`.

O fluxo posterior ao retorno aprovado executava recomposição, mas não havia serviço que persistisse o eletrônico parcial. Assim:

1. A autorização ocorreu e foi persistida.
2. O TEF 48 ficou vinculado à venda 91.
3. O slot foi reconciliado como confirmado.
4. O snapshot sequencial ficou válido.
5. As tabelas comerciais não receberam linhas correspondentes.
6. A interface não recebeu um registro comercial confirmado para continuar.

## Correção preparada

A recomposição em `VendaAguardandoTefService.js` passou a sincronizar pagamentos eletrônicos aprovados dentro da mesma transação da recomposição:

- consulta transações aprovadas vinculadas à venda;
- verifica se `venda_recebimentos` já possui o TEF;
- verifica se `venda_pagamentos` já possui o TEF;
- cria apenas linhas ausentes;
- usa o TEF como fonte da forma, valor, NSU, autorização e adquirente;
- mantém idempotência por `venda_id + tef_transacao_id`;
- aloca tipo fiscal/não fiscal sem fechar a venda;
- não baixa estoque;
- não altera o status da venda;
- não dispara emissão fiscal.

Repetição da recomposição não duplica linhas.

## Continuidade da interface

A UI recebeu notificação explícita de persistência e vínculo após recomposição válida.

O re-hidratação da proteção sequencial no frontend também acionará recomposição antes de marcar a continuidade da sessão.

## Teste preparado

Adicionado teste isolado representando venda R$25, débito aprovado R$12:

- mantém venda `aguardando_pagamento`;
- mantém total R$25;
- cria uma linha de R$12 em `venda_pagamentos`;
- cria uma linha de R$12 em `venda_recebimentos`;
- repete recomposição sem duplicar;
- não cria reserva/baixa de estoque;
- mantém R$13 em aberto.

Resultado da suíte: 12 aprovados, 0 falhas.

## Nenhuma execução nesta fase

Não foi executada recuperação da venda 91.

Não foi criado novo pagamento, permit ou transação.

Não houve nova cobrança TEF, baixa de estoque, emissão fiscal ou alteração no banco oficial.
