# COR-07 — Composição fiscal no pagamento sequencial

**Data:** 2026-12-10  
**Status:** Implementada; aguardando auditoria técnica posterior.  
**S2:** permanece aberta; este relatório não declara S2 aprovada.  
**S3 / confirmação multi-TEF:** não iniciadas.

## Causa raiz e correção

O sequenciador conserva pagamentos em dinheiro já confirmados e a operação eletrônica atualmente em autorização. Porém, o payload usado para o pré-cálculo fiscal sequencial enviava `pagamentos: []`. Isso descartava a composição dos meios de pagamento que o fluxo unitário fornece ao Motor; com a política fiscal/comercial vigente, a parcela em dinheiro influencia o valor fiscal efetivo. A persistência recalculava os valores no servidor, mas recebia uma lista vazia e, portanto, não reproduzia a mesma entrada do fluxo legado.

O sequenciador agora exporta os pagamentos confirmados e inclui a operação eletrônica em curso somente para o pré-cálculo. O PDV usa essa lista ao chamar o pré-cálculo e a envia no contrato sequencial. A persistência continua recalculando no servidor e substitui os valores/parcelas fiscais enviados pelo cliente. Não há atribuição automática do total operacional a `valor_fiscal`.

O primeiro fixture misto desta correção também estava incorreto: configurava o item como exclusivamente fiscal. O cenário foi ajustado para um produto com disponibilidade fiscal e gerencial, vendendo quantidade que permite uma composição realmente mista; não foi alterada a regra de estoque.

## Regra adotada e origem

A fonte oficial é `calcularDistribuicaoFiscalOficial`, que usa o mesmo `distribuirItensVendaComValorFiscalEfetivo` empregado pelo pré-cálculo do pagamento unitário em `VendaPagamentoService`. A regra considera saldos disponíveis F×NF, intenção fiscal, pagamentos, política MPFC/MIDP e ajustes comerciais. Os valores líquidos dos itens compõem o cabeçalho; a persistência rejeita divergência entre valor fiscal + gerencial e total operacional.

Assim permanecem distintas:

- **Fiscal:** valor fiscal líquido calculado pelo Motor.
- **Gerencial/não fiscal:** valor não fiscal líquido calculado pelo Motor.
- **Operacional:** total integral da venda, independente dos recebimentos já confirmados.

O fluxo unitário não foi alterado. O pagamento unitário integral continua delegado ao caminho legado. As transações do teste de confirmação são simuladas e a emissão fiscal usa um stub local.

## Consistência e limites da confirmação

Teste sequencial com venda operacional de R$ 40,00, dinheiro confirmado de R$ 10,00 e eletrônico simulado de R$ 30,00: o Motor calcula R$ 30,00 fiscal e R$ 10,00 gerencial. Cabeçalho, parcelas dos itens e resposta persistida coincidem numericamente.

A tentativa de confirmar essa venda sequencial continua bloqueada pela proteção existente: a venda permanece aguardando e não são criados recebimentos. Isso é intencional nesta etapa; implementar confirmação multi-TEF iniciaria S3 e está fora do escopo autorizado.

No cenário unitário legado, o teste persiste R$ 50,00 fiscais e confirma com uma transação TEF simulada de R$ 50,00. A confirmação, o recebimento, o pagamento e o valor recebido pelo stub fiscal conferem com os valores persistidos.

## Testes executados

### Casos COR-07 — `seq-02-s2-cor-07-composicao-fiscal.test.js`

| Caso | Resultado |
|---|---|
| 1. Venda 100% fiscal | Aprovado: R$ 50,00 fiscal, R$ 0,00 gerencial |
| 2. Venda 100% gerencial e payload cliente incorreto | Aprovado: R$ 0,00 fiscal, R$ 30,00 gerencial |
| 3. Composição fiscal/gerencial | Aprovado: R$ 32,00 fiscal, R$ 8,00 gerencial sem recebimentos detalhados |
| 4. Dinheiro parcial | Aprovado: dinheiro de R$ 10,00 confirmado; saldo aberto de R$ 30,00 |
| 5. Eletrônico parcial simulado | Aprovado: dinheiro R$ 10,00 + eletrônico R$ 30,00 resultam em R$ 30,00 fiscal e R$ 10,00 gerencial; sem confirmação multi-TEF |
| 6. Unitário integral | Aprovado: delegação ao legado; R$ 50,00 persistido, recebido e utilizado pelo stub fiscal |
| 7. F12/isolation | Aprovado: venda gerencial de R$ 30,00 não é promovida a fiscal |
| 8. Fiscal diferente do total operacional | Aprovado: payload malformado não controla o valor fiscal |
| 9. Persistência e confirmação sequencial | Aprovado: payload, cabeçalho e itens coincidem; confirmação sequencial bloqueada sem alterar a venda |

**Resultado COR-07: 9/9 aprovados.**

### Regressões

Executado com `node --test --test-concurrency=1` nas sete suites abaixo: **94/94 aprovados, 0 falhas, 0 cancelados**.

- `tests/pdv/seq-02-s1-pagamento-sequencial.test.js`
- `tests/pdv/seq-02-s2-pagamento-eletronico-parcial.test.js`
- `tests/vendas/f12-vendas-isolamento.test.js`
- `tests/pdv/f12-exibicao-somente-a.test.js`
- `tests/vendas/fiscal-402-desconto-pagamento.test.js`
- `tests/vendas/tef-confirmacao-emissao-nfce.test.js`
- `tests/vendas/seq-02-s2-cor-07-composicao-fiscal.test.js`

A suíte F12 requereu atualização do mock de `VendaAguardandoTefService` para fornecer os novos handlers registrados na rota. Sem isso, o router falhava ao carregar antes de executar os casos. Com o mock alinhado, todos os 13 casos F12 passaram.

## Arquivos alterados nesta entrega

- `frontend/pdv/js/pdvPagamentoSequencial.js` — exportação numérica de pagamentos para pré-cálculo, incluindo a operação eletrônica em curso.
- `frontend/pdv/js/pdv.js` — envia os valores sequenciais ao pré-cálculo fiscal.
- `tests/vendas/seq-02-s2-cor-07-composicao-fiscal.test.js` — nove casos funcionais com valores e persistência.
- `tests/vendas/f12-vendas-isolamento.test.js` — mock compatível com os handlers adicionados à rota sequencial.
- `docs/auditorias/TEF-PAGAMENTO-SEQUENCIAL-02/COR-07-RELATORIO.md` — este relatório.

## Pendências e riscos residuais

- Confirmação final de composição com múltiplas operações eletrônicas permanece pendente de S3/autorização específica.
- Se a primeira autorização eletrônica for recusada ou o operador alterar depois a divisão/valor dos recebimentos, a composição inicialmente persistida pode não representar a divisão final. O bloqueio atual impede sua confirmação fiscal; a recomposição antes da confirmação deve ser definida e testada em S3.
- O teste verifica as regras com banco isolado e simulações; não comprova integração com adquirente/TEF real.
- A composição permanece sujeita às disponibilidades e à política MPFC/MIDP configuradas no ambiente, conforme o comportamento do fluxo unitário.
- Auditoria técnica posterior ainda é necessária. Não declarar S2 aprovada automaticamente.

## Restrições confirmadas

- Não houve transação financeira ou operação TEF real.
- Não houve inicialização de NativeHost, carga de DLL ou ativação de gates/permits.
- Não houve emissão nem transmissão de documento à SEFAZ.
- Os testes usaram o banco isolado `%TEMP%\\cds-sistemas-test-db\\mercadao.db`; o banco oficial não foi alterado.
- Nenhuma migration foi criada e o MIDP não foi alterado.
- S3 e confirmação multi-TEF não foram implementadas.
