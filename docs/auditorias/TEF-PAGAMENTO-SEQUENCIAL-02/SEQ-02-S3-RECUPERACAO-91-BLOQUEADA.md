# Recuperação da venda 91 — execução interrompida

## Autorização

A recuperação foi autorizada pelo Product Owner.

## Pré-validação realizada

- Venda 91 existe.
- Status da venda: `aguardando_pagamento`.
- Status de pagamento: `aguardando_pagamento`.
- Venda não cancelada.
- Total: R$ 25,00.
- TEF 48 existe.
- Status TEF: `aprovado`.
- Vínculo: `tef_transacoes.venda_id = 91`.
- Valor: R$ 12,00.
- NSU: `3282`.
- Autorização: `211139`.
- Chave: `pdv-op-5450abc4-33df-403b-9980-e863c8185d23`.
- `venda_pagamentos`: 0 linhas.
- `venda_recebimentos`: 0 linhas.
- Estoque não foi consultado nem alterado.

## Bloqueio de execução

O Electron oficial tentou iniciar o backend em `3001`, mas o startup foi encerrado antes de abrir o serviço:

`TEF_CHAVE_DESCRIPTOGRAFIA_FALHOU`

Etapa:

`provisionamento-da-chave`

## Operações não executadas

Não foi chamada a recomposição/conciliação.

Não foi criada linha em `venda_pagamentos`.

Não foi criada linha em `venda_recebimentos`.

Não foi criado novo TEF.

Não houve nova cobrança.

Não houve cancelamento, estorno, baixa de estoque ou emissão fiscal.

Não houve alteração no banco oficial.

## Segundo estado verificado

Após a tentativa de startup:

- Venda 91 permaneceu `aguardando_pagamento`.
- TEF 48 permaneceu `aprovado`.
- `venda_pagamentos` permaneceu com 0 linhas.
- `venda_recebimentos` permaneceu com 0 linhas.

## Próxima ação necessária

Corrigir/restaurar a chave criptográfica TEF do perfil PDV oficial. Após o backend subir novamente e a pré-validação comprovar todas as condições, a conciliação poderá ser executada uma única vez pelo serviço oficial.
