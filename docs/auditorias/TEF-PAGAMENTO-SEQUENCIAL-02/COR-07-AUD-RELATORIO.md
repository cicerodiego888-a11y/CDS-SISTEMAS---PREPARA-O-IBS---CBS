# COR-07-AUD — Auditoria complementar da composição fiscal sequencial

**Data:** 2026-12-10  
**Resultado:** correções implementadas e testes automatizados aprovados; pendente auditoria técnica independente.  
**S2:** não aprovada por este relatório.  
**S3 / confirmação multi-TEF:** não iniciadas nem implementadas.

## Escopo e conclusão

Foi auditado o fluxo entre PDV, rota de persistência sequencial, transações TEF, Motor de distribuição fiscal, gravação da venda e bloqueios de confirmação. A inconsistência central era que a composição podia refletir dados enviados pelo cliente e permanecer válida depois que o pagamento eletrônico mudava de estado.

Agora o servidor aceita na composição somente recebimentos em dinheiro com formato, valor, chave idempotente e soma validados. O dinheiro é registrado no snapshot da venda com estado e origem definidos no servidor. Valores eletrônicos não são aceitos da lista do cliente: são consultados em `tef_transacoes` vinculadas à venda, e apenas transações aprovadas entram na soma. Recusa é excluída; estados pendentes ou desconhecidos tornam a composição inválida até recuperação.

Após resultado/recuperação TEF, o PDV solicita recomposição. O servidor usa o Motor oficial, atualiza cabeçalho, itens e snapshot/hash persistidos e revalida o escopo e as entradas dentro de transação SQLite antes do commit. A confirmação fiscal continua bloqueada quando a composição está inválida e a confirmação sequencial com eletrônico continua bloqueada pela proteção existente de S3.

## Causas-raiz e correções

| Falha | Causa raiz | Correção |
|---|---|---|
| Valores eletrônicos fornecidos pelo frontend podiam influenciar a composição sem aprovação | O pré-cálculo tratava a lista do cliente como fonte de pagamentos | O contrato sequencial aceita somente dinheiro; pagamentos eletrônicos são obtidos pelo servidor na tabela `tef_transacoes`, associados à venda |
| Recusa podia ser contada ou deixar valores fiscais antigos | Não havia recomposição vinculada ao resultado/status final da operação | Recusadas são excluídas; após recusa, aprovação ou recuperação, o cliente solicita recomposição |
| Estado inconclusivo podia permitir reutilização ou nova cobrança | Não havia bloqueio explícito por transação pendente nem recuperação idempotente | Estado desconhecido/pending invalida a composição; confirmação retorna `SEQ_COMPOSICAO_FISCAL_INVALIDA`; recuperação reutiliza a mesma chave e transação |
| Repetições e mudança de valor podiam duplicar recebimentos | Não havia identidade imutável por evento de dinheiro | Chaves idempotentes únicas; repetição idêntica é idempotente, reutilização da chave com outro valor retorna `RECEBIMENTO_DINHEIRO_IDEMPOTENCIA_CONFLITO` |
| Cálculo podia ser persistido usando entradas que mudaram concorrentemente | Não havia revalidação entre calcular e gravar o snapshot | O servidor calcula fora da transação para evitar deadlock e, antes de gravar, inicia transação imediata e confere novamente venda, escopo, recebimentos e transações TEF |
| Persistência não garantia alinhamento entre composição e itens | Valores do cabeçalho podiam divergir das parcelas dos itens ou do total | Motor oficial recalcula valores; cabeçalho e itens são gravados juntos; a composição não é marcada válida se não fechar com o total operacional |
| Dinheiro podia concluir pelo fluxo unitário apesar de já existir venda sequencial pendente | Depois de recusa, saldo zero e ausência de TEF aprovado tornavam a máquina elegível ao finalizador de dinheiro legado | A máquina agora impede a delegação ao legado quando já está vinculada a uma venda sequencial; dinheiro sem venda sequencial persistida mantém o comportamento legado |

## Regra fiscal e origem

A origem oficial continua sendo `calcularDistribuicaoFiscalOficial`, que usa o Motor compartilhado com o pré-cálculo unitário legado em `VendaPagamentoService`. A alteração não substitui nem modifica o fluxo unitário. O valor fiscal, o valor gerencial/não fiscal e o total operacional permanecem separados; `valor_fiscal` não é preenchido automaticamente com o total.

Os recebimentos do cálculo são:

- dinheiro confirmado registrado no snapshot da venda, normalizado no servidor;
- operações eletrônicas aprovadas consultadas pelo servidor na tabela `tef_transacoes`;
- nenhuma transação recusada;
- nenhuma transação inconclusiva como pagamento confirmado.

A recomposição grava os valores fiscais e gerenciais no cabeçalho e nos itens, além do estado e hash da composição no snapshot persistido. O total operacional da venda não é reduzido pelo saldo ainda não recebido.

## Contrato, persistência e bloqueios

- A rota `POST /:id/recompor-composicao-sequencial` é protegida pelo middleware de caixa/PDV.
- A recomposição valida a venda pendente e seu escopo de caixa, sessão, terminal e operador. Teste com terminal divergente retorna `403 ESCOPO_VENDA_SEQUENCIAL_DIVERGENTE` e não altera os valores fiscais persistidos.
- Recebimento eletrônico fornecido diretamente pelo cliente é rejeitado (`RECEBIMENTO_DINHEIRO_INVALIDO`); não cria venda.
- Recusa eletrônica não é somada. Transação pendente/desconhecida invalida a composição e bloqueia confirmação.
- Recuperação altera o estado da transação existente no teste isolado e recomputa sem inserir cobrança duplicada.
- Composição válida de venda sequencial não libera confirmação multi-TEF. Essa funcionalidade permanece fora do escopo e bloqueada.
- Nenhuma migration foi criada.

## Testes COR-07-AUD — resultados individuais

Todos os casos abaixo passaram no arquivo `tests/vendas/seq-02-s2-cor-07-composicao-fiscal.test.js`, usando SQLite de teste isolado e operações TEF simuladas:

| Caso | Verificação e resultado |
|---|---|
| 1 — Venda 100% fiscal | Aprovado: `R$ 50,00` fiscal, `R$ 0,00` gerencial; itens e cabeçalho alinhados |
| 2 — Venda 100% gerencial | Aprovado: `R$ 0,00` fiscal e `R$ 30,00` gerencial, mesmo com valor fiscal incorreto enviado pelo cliente |
| 3 — Composição mista | Aprovado: item de `R$ 40,00` recomposto em `R$ 32,00` fiscal e `R$ 8,00` gerencial |
| 4 — Dinheiro parcial | Aprovado: recebimento de `R$ 10,00` confirmado em venda de `R$ 40,00`; saldo aberto `R$ 30,00` |
| 5 — Eletrônico simulado | Aprovado: dinheiro de `R$ 10,00` e TEF simulado de `R$ 30,00`; total permanece `R$ 40,00`; nenhuma confirmação multi-TEF |
| 6 — Unitário integral | Aprovado: delegação ao fluxo legado; persistência, recebimento, pagamento e valor fiscal usado pelo stub são `R$ 50,00` |
| 7 — F12/isolation | Aprovado: venda gerencial de `R$ 30,00` permanece com `R$ 0,00` fiscal |
| 8 — Não copiar total para fiscal | Aprovado: em venda de `R$ 40,00` mista, valor fiscal retornado é menor que o total e há parcela gerencial |
| 9 — Enviado/persistido/resposta/confirmação | Aprovado: valores oficiais, cabeçalho, itens e resposta persistida coincidem; confirmação sequencial retorna `409` e mantém a venda aguardando |
| 10 — Cartão arbitrário do cliente | Aprovado: cartão enviado como “confirmado” é rejeitado com `400`; nenhuma venda é criada |
| 11 — Dinheiro confirmado + TEF recusado | Aprovado: dinheiro de `R$ 10,00` é mantido, TEF recusado de `R$ 30,00` não é somado e a composição fecha com o total operacional |
| 12 — TEF inconclusivo e recuperação | Aprovado: `pendente` invalida a composição e bloqueia confirmação; recuperação aprova a mesma transação, mantendo exatamente uma linha TEF |
| 13 — Nova tentativa após recusa | Aprovado: tentativa recusada de `R$ 30,00` não entra; somente nova operação aprovada de `R$ 20,00` é registrada na composição |
| 14 — Mudança da divisão em dinheiro | Aprovado: recebimentos de `R$ 10,00` e `R$ 5,00` persistem uma vez; repetição não duplica; mudar a mesma chave de `R$ 5,00` para `R$ 6,00` retorna `409` |
| 15 — Recomposição persistida | Aprovado: cabeçalho, soma dos itens, resposta e total operacional coincidem após aprovação TEF simulada |
| 16 — Escopo divergente | Aprovado: terminal divergente retorna `403` e os valores fiscais antes/depois permanecem iguais |

**COR-07-AUD funcional: 16/16 casos aprovados.**

## Regressões e validação

Executado com `CDS_TEST_ISOLAR_BANCO=1` e `node --test --test-concurrency=1`, em uma única execução:

| Suite | Resultado |
|---|---|
| `tests/vendas/seq-02-s2-cor-07-composicao-fiscal.test.js` | 16 aprovados |
| `tests/pdv/seq-02-s1-pagamento-sequencial.test.js` | Aprovada |
| `tests/pdv/seq-02-s2-pagamento-eletronico-parcial.test.js` | Aprovada |
| `tests/pdv/seq-02-s2-cor-01.test.js` | Aprovada, incluindo dois casos de prevenção de duplicidade |
| `tests/pdv/seq-02-s2-cor-02-protecao-persistente.test.js` | Aprovada |
| `tests/vendas/f12-vendas-isolamento.test.js` | Aprovada |
| `tests/pdv/f12-exibicao-somente-a.test.js` | Aprovada |
| `tests/vendas/fiscal-402-desconto-pagamento.test.js` | Aprovada |
| `tests/vendas/tef-confirmacao-emissao-nfce.test.js` | Aprovada com mocks |

Casos adicionais de proteção de duplicidade:

- Venda já persistida, dinheiro acumulado de `R$ 10,00 + R$ 30,00` e saldo zero: pode finalizar na máquina, mas não pode delegar ao fluxo unitário (`podeFinalizarDinheiroNoLegado() === false`).
- Recebimento em dinheiro sem venda sequencial previamente persistida: segue elegível à finalização legada.

**Resultado agregado:** 129 testes aprovados, 0 falhas, 0 cancelados, em 22 suites. O teste F12 que simula indisponibilidade do estado global registra erro esperado no log e passa verificando o bloqueio fail-closed.

`node --check` passou para os arquivos JavaScript alterados: serviço de venda, rota de vendas, orquestrador sequencial, módulo de pagamentos sequenciais e `pdv.js`.

## Arquivos desta implementação

- `backend/services/vendas/VendaAguardandoTefService.js` — validação dos recebimentos, fonte TEF, recomposição oficial, persistência/hash e bloqueios.
- `backend/rotas/vendas.js` — rota dedicada de recomposição com middleware de caixa/PDV.
- `frontend/pdv/js/pdvPagamentoSequencial.js` — exportação idempotente apenas do dinheiro confirmado e proteção contra delegação legada com venda pendente.
- `frontend/pdv/js/pdvPagamentoSequencialEletronico.js` — sincronização/recomposição após resultados e recuperação.
- `frontend/pdv/js/pdv.js` — chamada da rota, integração da recomposição e bloqueio de delegação unitária quando já há venda sequencial persistida.
- `tests/vendas/seq-02-s2-cor-07-composicao-fiscal.test.js` — 16 casos funcionais com banco isolado.
- `tests/pdv/seq-02-s2-cor-01.test.js` — mock da nova dependência e regressões para prevenção de duplicidade.
- `tests/pdv/seq-02-s2-pagamento-eletronico-parcial.test.js` — mock da nova dependência.
- `tests/vendas/f12-vendas-isolamento.test.js` — mock da rota/serviço de recomposição.
- `docs/auditorias/TEF-PAGAMENTO-SEQUENCIAL-02/COR-07-AUD-RELATORIO.md` — este relatório.

## Riscos residuais e desvios

1. **Dinheiro sem comprovante independente:** não existe nesta alteração um ledger separado que comprove fisicamente a entrega do dinheiro. O servidor valida forma, valor, limite, chave, origem PDV, escopo e imutabilidade do evento, mas o evento inicial ainda é informado pelo cliente autenticado. Portanto, os testes comprovam persistência e validação do contrato, não a entrega física do numerário. Não foi criada tabela nem migration.
2. **Recuperação inconclusiva:** uma operação permanece bloqueada até recuperar o resultado da mesma transação. Não há nova cobrança automática, mas a indisponibilidade do provedor pode manter a venda pendente.
3. **Sem confirmação sequencial:** mesmo com composição revalidada, pagamento sequencial com TEF permanece aguardando confirmação multi-TEF, deliberadamente fora do escopo. Não declarar S2 aprovada.
4. **Dinheiro completa o total após recusa:** a delegação ao legado é bloqueada se a venda sequencial já foi persistida, prevenindo venda duplicada. Esta etapa não automatiza cancelamento/estorno da venda pendente nem confirmação unitária substitutiva; o operador precisa resolver a pendência por fluxo autorizado antes de iniciar outra venda.
5. **Acesso diagnóstico anterior ao banco oficial:** em uma etapa anterior, uma importação de rota fora do ambiente isolado abriu `C:\ProgramData\MercantilFiscal\dados\mercadao.db` e executou verificações de inicialização/schema; os logs reportaram “Alteração aplicada”. Não é possível certificar, sem snapshot anterior/posterior, que o schema oficial permaneceu inalterado. A execução de testes desta validação usou somente `C:\Users\User\AppData\Local\Temp\cds-sistemas-test-db\mercadao.db`. Nenhum acesso adicional ao banco oficial foi feito nesta validação.
6. **Sem teste de adquirente:** transações foram simuladas no banco isolado; integração e comportamento real do provedor não foram exercitados.

## Restrições e declaração final

- Não foi implementada confirmação multi-TEF nem iniciado S3.
- MIDP e fluxo unitário legado não foram alterados.
- Nenhuma migration foi criada.
- Não houve transação financeira ou operação TEF real; não foi iniciado NativeHost nem carregada DLL.
- Não houve emissão ou transmissão de documento à SEFAZ.
- Os testes usaram o banco temporário isolado. Devido ao acesso diagnóstico anterior descrito acima, **não é possível confirmar que o banco oficial não sofreu qualquer alteração de schema**; não se afirma conformidade absoluta com essa restrição.
- Este relatório não aprova S2 nem COR-07-AUD. A aprovação depende de auditoria técnica posterior.
