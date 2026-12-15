# SEQ-02 — Auditoria Consolidada de Estabilização e Fechamento da S2

**Data:** 2026-12-10  
**Natureza:** auditoria técnica consolidada, somente diagnóstico  
**Veredito:** **REPROVADA PARA ESTABILIZAÇÃO**  
**S2:** não aprovada; este relatório não representa aprovação da S2  
**S3:** não iniciada

## 1. Escopo e metodologia

Esta auditoria verificou o estado atual do código e a referência oficial sem instalar, iniciar, alterar ou transmitir dados a sistemas externos.

Métodos utilizados:

- leitura estática dos módulos PDV, rota de vendas, rota TEF, serviços sequenciais, Motor fiscal e autoridade SQLite;
- leitura direta em modo `OPEN_READONLY` do banco oficial `C:\ProgramData\MercantilFiscal\dados\mercadao.db`;
- consulta de integridade, schema, índices, vendas pendentes, transações TEF e consistência entre valores;
- revisão dos relatórios históricos S1, S2 e COR-01 a COR-07-AUD;
- execução de suítes isoladas em `CDS_TEST_ISOLAR_BANCO=1`;
- distinção entre falha reproduzível, falha de fixture e regressão somente textual.

Não foram executadas migrations, inicializadores contra o banco oficial, operações financeiras reais, autorizações TEF reais, NativeHost, DLL, gates, permits, emissão fiscal ou transmissão SEFAZ. Nenhum commit, push ou descarte foi realizado.

## 2. Banco oficial

### Resultado da leitura

Banco consultado:

- `C:\ProgramData\MercantilFiscal\dados\mercadao.db`
- modo usado: somente leitura, SQLite URI `mode=ro`;
- `PRAGMA integrity_check`: `ok`;
- journal mode: `wal`;
- tabelas relevantes existentes: `vendas`, `vendas_itens`, `venda_recebimentos`, `venda_pagamentos`, `tef_transacoes`, `caixas`, `caixa_sessoes`, `terminais`, `usuarios`;
- índices únicos relevantes:
  - `idx_vendas_idempotency_key`;
  - `idx_tef_transacoes_idempotency_key`;
  - `idx_venda_pagamentos_tef_transacao_unica`.

Não existe tabela de migration identificada pelo padrão consultado (`*migrat*`, `schema*`, `database*`). Isso não permite reconstruir historicamente a origem de todas as DDL; permite apenas afirmar que o estado atual não expõe uma tabela de controle desse padrão.

Dados encontrados:

- 81 vendas;
- 34 vendas em `aguardando_pagamento`;
- 46 transações TEF;
- 36 transações TEF aprovadas;
- 5 transações `nao_realizada`;
- 4 transações `erro`;
- 52 recebimentos;
- 46 pagamentos.

Das 34 vendas pendentes, nenhuma possui `composicao_sequencial=true` no snapshot atual:

- 34/34 sem stamp sequencial;
- 7 transações TEF vinculadas a vendas pendentes;
- 7 operações pendentes são todas `nao_realizada` ou `erro`;
- nenhuma operação vinculada pendente está aprovada;
- 1 transação TEF órfã, sem `venda_id` válido, ID 1, tipo `credito`, valor R$ 1, status `nao_realizada`.

Os registros pendentes têm a aparência de vendas aguardando criadas antes da proteção/stamp atual, mas não é possível comprovar sua origem histórica pela leitura atual. Não há evidência suficiente para afirmar automaticamente que a transação foi migrada ou que o registro pertence ao ciclo sequencial atual.

### Investigação do “Alteração aplicada”

O texto de log existe no inicializador/schema em `backend/database.js` e em `database.js`. Ele é emitido quando o código tenta executar verificações/ALTER/CREATE durante a inicialização. A leitura direta não encontrou prova histórica, journal ou tabela de migration que permita atribuir uma alteração específica ao banco oficial.

Conclusão: o estado atual está estruturalmente íntegro segundo `integrity_check`, mas não é possível comprovar historicamente quais alterações “Alteração aplicada” ocorreram no passado sem logs de inicialização e snapshot anterior. Não foi executada qualquer migration nesta auditoria.

## 3. Histórico das correções

O histórico indica evolução fragmentada dos seguintes controles:

- COR-01: máquinas e integração parcial de PIX/eletrônico;
- COR-02: proteção persistente da composição sequencial;
- COR-03: stamp server-side e contrato de persistência;
- COR-04: exclusividade da autoridade do servidor;
- COR-05: concorrência e idempotência da persistência;
- COR-06/COR-06-R2: autoridade transacional da conexão SQLite singleton;
- COR-07: uso do Motor fiscal oficial e separação dos valores;
- COR-07-AUD: recusa, inconclusão, recuperação, divisão e recomposição.

Implementações anteriores passaram em partes das suítes específicas, mas esta auditoria não aceita aprovação apenas por implementação ou teste isolado. Foram verificadas inconsistências atuais no código e nos testes, não só as conclusões dos relatórios.

## 4. Situação real dos requisitos

### A. Orquestração dos pagamentos

Comprovado:

- dinheiro parcial e integral;
- repetição da mesma modalidade;
- PIX TEF e cartão em operações parciais simuladas;
- atualização de saldo em aberto;
- delegação unitária integral ao legado;
- bloqueio de finalização com eletrônico confirmado até S3.

Parcial:

- múltiplas operações independentes têm testes funcionais, mas não há homologação real de adquirente;
- concorrência tem controle de autoridade, mas partes das suítes COR-05/COR-06 falharam por fixture insuficiente e precisam ser estabilizadas.

### B. Ciclo de vida TEF

Comprovado por código e testes isolados:

- transação aprovada vinculada à venda;
- recusa excluída da composição;
- timeout/inconclusivo bloqueia composição;
- recuperação pela mesma chave;
- idempotência de transação;
- nova tentativa após recusa;
- prevenção básica de cobrança automática após inconclusivo;
- vínculo server-side por `venda_id`.

Pendente como homologação real:

- operação real de adquirente;
- validação real do estado externo após timeout;
- regressão operacional em pinpad/terminal.

### C. Composição fiscal

Comprovado:

- Motor oficial `calcularDistribuicaoFiscalOficial`;
- recebimentos em dinheiro normalizados no servidor;
- eletrônico aprovado consultado em `tef_transacoes`;
- recusa excluída;
- inconclusivo bloqueia composição;
- recomposição de cabeçalho e itens;
- bloqueio de confirmação com composição inválida;
- preservação estrutural de F12 e fluxo A/B.

Parcial:

- o servidor aceita uma lista de dinheiro informada pelo PDV, mas não possui ledger independente de entrega física;
- não persiste o dinheiro confirmado como `venda_recebimentos/venda_pagamentos`; o estado é mantido no `idempotency_response_json`.

### D. Persistência e SQLite

Comprovado:

- a autoridade global foi implementada no singleton;
- transação da recomposição é `BEGIN IMMEDIATE`;
- cálculo Motor ocorre fora da transação;
- revalidação ocorre antes do commit;
- rollback explícito existe em falhas da recomposição;
- índices únicos protegem chave de venda e chave TEF.

Parcial:

- suítes COR-05, COR-06-R2 e COR-06 falham em casos que dependem de produto com saldo fiscal adequado;
- a suíte de cancelamento direto falha quando mock não instala autoridade transacional;
- a compatibilidade com outros módulos deve ser comprovada em fixture correto, não só por testes estruturais;
- os 34 registros pendentes oficiais não possuem stamp atual e não podem ser confirmados como migrados ou reconciliados.

### E. Isolamento e segurança

Comprovado no código atual:

- middleware de caixa/PDV nas rotas sequenciais;
- escopo de caixa, sessão, terminal e operador;
- JWT testado em integrações reais isoladas;
- venda, chave TEF e transações consultadas por `venda_id`;
- confirmação bloqueada por composição inválida;
- proteção contra payload eletrônico arbitrário na recomposição.

Parcial:

- o esquema oficial não possui uma relação formal completa de empresa/unidade em todas as entidades usadas pelo S2;
- o servidor confia no evento de dinheiro enviado pelo PDV sem prova física independente.

### F. Duplicidade e fluxo legado

Comprovado:

- venda sequencial vinculada a `venda_id`;
- chave única de venda e TEF;
- pagamento unitário integral continua delegado ao legado;
- sessão não associa venda unitária quando não persistiu;
- bloqueio da finalização duplicada pela venda já vinculada.

Parcial:

- uma recomposição de dinheiro não substitui a composição anterior: novas listas são incorporadas como união de chaves;
- retirar um recebimento ou substituir uma divisão sem reutilizar a mesma chave não invalida automaticamente o snapshot anterior;
- só é rejeitada a reutilização da mesma chave com outro valor.

## 5. Achados classificados

### P0 — risco crítico

Nenhum achado P0 foi confirmado por evidência reproduzível no escopo atual.

### P1 — falhas que comprometem requisitos aprovados

**P1-01 — Pendências oficiais sem o stamp/stamp atual**

- Evidência: 34 vendas oficiais pendentes; 34/34 sem `composicao_sequencial=true`.
- Impacto: o servidor atual pode bloquear recomposição/confirmação por não haver proteção ativa ou histórico atual.
- Causa raiz: ausência de um processo comprovado de migração/reconciliação dos registros pendentes da implementação anterior.
- Bloqueia encerramento: sim, até definir política única de recuperação para cada venda pendente.

**P1-02 — Dinheiro persistido somente no snapshot, não como recebimento oficial**

- Evidência: recomposição atualiza snapshot/JSON e cabeçalho/itens, mas não cria `venda_recebimentos` ou `venda_pagamentos` para o dinheiro.
- Impacto: não há autoridade persistida independente comprovando que o dinheiro foi recebido.
- Causa raiz: ausência de ledger/recebimento server-side para dinheiro sequencial.
- Bloqueia encerramento: exige decisão: criar persistência específica ou aceitar formalmente como ressalva aprovada.

**P1-03 — Remoção/substituição da divisão de dinheiro não recomputa como estado completo**

- Evidência: `recomporComposicaoFiscalSequencial` começa pelos `anteriores` e faz união das novas chaves; não remove chaves ausentes da nova requisição.
- Impacto: uma composição com R$ 10 pode conservar R$ 10 depois de o frontend informar que o recebimento passou a R$ 5 sem reaproveitar a mesma chave.
- Causa raiz: a requisição é tratada como delta/aditivo, mas a lógica precisa de snapshot completo ou de versão/tombstone explícita.
- Bloqueio: impede afirmar que toda alteração da divisão invalida corretamente a composição anterior.

### P2 — riscos não bloqueantes com contorno

**P2-01 — 34 pendências oficiais incluem 7 transações de erro/recusa sem aprovação**

- Evidência: 7 transações vinculadas são `nao_realizada` ou `erro`; nenhuma aprovada.
- Risco: operadores podem permanecer em vendas pendentes sem fluxo definido de cancelamento/liberação.
- Contorno: cancelar ou recuperar individualmente conforme política existente.

**P2-02 — Uma transação TEF órfã**

- Evidência: ID 1 sem `venda_id`.
- Risco: operação antiga não reconciliável automaticamente.
- Contorno: análise administrativa por idempotency key, sem reutilização automática.

**P2-03 — Suíte de cancelamento direto usa mock sem autoridade SQLite**

- Evidência: `tef-cancelamento-pendente-audit.test.js` falha com `autoridade não instalada no db`, enquanto o banco real do backend instala a autoridade.
- Risco: o teste não representa o runtime real e pode mascarar regressões.
- Contorno: substituir mock por fixture que instala/encapsula o singleton.

**P2-04 — COR-05, COR-06-R2 e COR-06 usam produto sem saldo fiscal**

- Evidência isolada: diversos casos recebem `MOTOR_SALDO: Disponível: 0`.
- Risco: a suíte não valida concorrência, pois aborta antes da persistência correta.
- Contorno: criar produto isolado com estoque/saldo fiscal válido.

**P2-05 — Teste TEF antigo espera textos/ordem obsoletos**

- Evidência:
  - teste procura ordem antiga `persistirVendaAguardandoTefPdv(dados)`;
  - texto atual é “Pagamento não aprovado”, não “recusado”;
  - texto UNKNOWN intermediário não contém “não tente cobrar novamente”.
- Risco: regressão real de UX pode passar despercebida ou testes relevantes podem falhar.
- Contorno: atualizar testes para os textos/hand-offs atuais sem alterar comportamento legado.

### P3 — melhoria/documentação

- Documentar formalmente a política de snapshot completo versus delta de recebimentos.
- Documentar o procedimento para vendas pendentes legadas.
- Separar fixtures estruturais de testes funcionais com dados reais isolados.
- Registrar evidência/read-only da consulta ao banco oficial em relatório de homologação.
- Atualizar relatórios antigos que afirmam aprovação sem registrar falhas encontradas.

## 6. Evidências de testes

### Comandos exatos

#### Auditoria read-only do banco oficial

O relatório foi produzido por scripts temporários que abriram o SQLite diretamente com:

```text
sqlite3.OPEN_READONLY | sqlite3.OPEN_URI
file:C:\ProgramData\MercantilFiscal\dados\mercadao.db?mode=ro
```

Nenhum desses scripts carregou `backend/database` nem chamou inicializador/schema.

#### Suíte consolidada anteriormente executada

```powershell
$env:CDS_TEST_ISOLAR_BANCO='1'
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
  tests/tef/tef-venda-antes-autorizacao.test.js `
  tests/tef/tef-ciclo-comercial-regressao.test.js `
  tests/tef/tef-cancelamento-pendente-audit.test.js `
  tests/tef/tef-pagar-http.test.js
```

Resultado agregado da execução conjunta:

- 182 testes;
- 165 aprovados;
- 17 falhas;
- 24 suites.

As falhas não devem ser interpretadas isoladamente como 17 defeitos de produto: parte delas deriva dos fixtures insuficientes e da mistura de processos descrita abaixo.

#### Suítes executadas isoladamente

```powershell
$env:CDS_TEST_ISOLAR_BANCO='1'
node --test --test-concurrency=1 tests/vendas/seq-02-s2-cor-05-concorrencia-persistencia.test.js
```

Resultado: 12 testes; 8 aprovados; 4 falhas. Todas as quatro falhas reais da parte COR-05 recebem `MOTOR_SALDO` ou 400 em vez do 200/409 esperado, por falta de saldo fiscal no produto do fixture.

```powershell
$env:CDS_TEST_ISOLAR_BANCO='1'
node --test --test-concurrency=1 tests/vendas/seq-02-s2-cor-06-r2-autoridade-estrutural.test.js
```

Resultado: 11 testes; 6 aprovados; 5 falhas; as interações sequencial falham antes da persistência por saldo fiscal igual a zero.

```powershell
$env:CDS_TEST_ISOLAR_BANCO='1'
node --test --test-concurrency=1 tests/vendas/seq-02-s2-cor-06-serializacao-global-sqlite.test.js
```

Resultado: 12 testes; 6 aprovados; 6 falhas; 4 persistências/interações sequenciais falham por `MOTOR_SALDO`, enquanto testes de autoridade estrutural passam.

```powershell
$env:CDS_TEST_ISOLAR_BANCO='1'
node --test --test-concurrency=1 tests/tef/tef-cancelamento-pendente-audit.test.js
```

Resultado: 0 aprovados; 1 falha; mock não instala autoridade transacional.

```powershell
$env:CDS_TEST_ISOLAR_BANCO='1'
node --test --test-concurrency=1 tests/tef/tef-venda-antes-autorizacao.test.js
```

Resultado: 12 aprovados; 3 falhas:

1. ordem PDV antiga não encontrada no texto atual;
2. texto de recusa é “Pagamento não aprovado”, não “Pagamento recusado”;
3. mensagem UNKNOWN intermediária não contém a frase “não tente cobrar novamente”.

### Suíte funcional COR-07/COR-07-AUD

Execução isolada anterior: 129 testes aprovados, 0 falhas, em 22 suites.

Nesta execução consolidada, a suíte COR-07 passou integralmente (16/16).

### Testes não executados

Não foram executadas homologações reais de adquirente, operação real de pinpad, NativeHost/DLL, gates/permits, operações financeiras reais, NFC-e real ou transmissão SEFAZ.

Não foi executada restauração/homologação das 34 vendas pendentes oficiais.

Não foram executados testes destrutivos contra o banco oficial.

## 7. Riscos aceitos e pendências

Riscos aceitos somente como contingência temporária:

- confirmação sequencial multi-TEF continua fora do escopo e bloqueada;
- não há homologação operacional real;
- isolamento fiscal F12 depende da configuração oficial;
- o Motor usa a política MPFC/MIDP vigente.

Pendências de estabilização:

- reconciliar ou remover a ambiguidade das 34 vendas pendentes oficiais;
- definir persistência e autoridade independente do dinheiro sequencial;
- corrigir snapshot completo de divisão em dinheiro;
- corrigir fixtures das suítes COR-05/COR-06;
- atualizar suite TEF antiga;
- validar cancelamento com autoridade real.

## 8. Plano único de estabilização

### Rodada única proposta

**Bloco A — autoridade do recebimento**

1. Definir se dinheiro sequencial será persistido em `venda_recebimentos/venda_pagamentos` ou em um ledger específico autorizado.
2. Incluir identidade, estado, origem, escopo e chave idempotente no recebimento persistido.
3. Fazer recomposição server-side aceitar snapshot completo ou delta versionado.

**Bloco B — recomposição como estado completo**

1. Invalidar composição anterior antes de substituir/reduzir divisão.
2. Rejeitar conflito quando chave nova aponta a outro valor.
3. Remover do snapshot chaves que deixam de estar no snapshot completo.
4. Recalcular cabeçalho, itens e hash após cada mudança válida.

**Bloco C — pendências oficiais**

1. Criar relatório individual das 34 vendas pendentes.
2. Reconciliar 7 TEF vinculadas e 1 órfã.
3. Definir cancelamento ou recuperação sem cobrança automática.
4. Não criar migration sem autorização separada.

**Bloco D — estabilização de testes**

1. Corrigir fixtures COR-05/COR-06 com produto que tenha saldo fiscal.
2. Instalar autoridade SQLite no mock de cancelamento.
3. Atualizar textos e localizadores obsoletos da suíte TEF.
4. Adicionar teste funcional de retirada/redução de dinheiro.
5. Adicionar teste de persistência real em banco isolado para recebimentos.

## 9. Contagem consolidada

Para os requisitos nomeados nas seções A–F:

- requisitos comprovados: **30/40**;
- requisitos parcialmente comprovados: **8/40**;
- requisitos pendentes de homologação ou reconcilição: **2/40**;
- achados P0: **0**;
- achados P1: **3**;
- achados P2: **5**;
- achados P3: **5**.

Os dois requisitos pendentes são:

1. homologação operacional real de adquirente/terminal;
2. reconcilição das vendas pendentes oficiais e das transações sem venda.

## 10. Critérios objetivos de encerramento da S2

A S2 só poderá ser reapresentada para aprovação quando todos os itens abaixo forem comprovados:

1. todas as 34 vendas pendentes oficiais tiverem decisão individual documentada de cancelamento, recuperação ou migração autorizada;
2. nenhum TEF aprovado pendente estiver sem composição válida;
3. nenhuma transação órfã continuar sem análise;
4. recebimentos de dinheiro forem persistidos em fonte server-side verificável;
5. a recomposição substituir corretamente uma divisão alterada;
6. recusa não gerar pagamento confirmado;
7. inconclusivo bloquear cobrança nova e permitir recuperação da mesma chave;
8. cabeçalho, itens e snapshot tiverem valores fiscais/gerenciais coerentes;
9. confirmação continuar bloqueada enquanto composição incompleta ou inválida;
10. COR-05, COR-06-R2, COR-06 e cancelamento passarem em banco isolado com dados válidos;
11. nenhuma suíte relevante falhar por fixture obsoleta;
12. F12 e fluxo A/B tiverem regressão aprovada;
13. todas as suítes forem executadas sem TEF/NativeHost/DLL/SEFAZ reais;
14. auditoria final confirmar ausência de alteração no banco oficial.

## 11. Veredito

**REPROVADA PARA ESTABILIZAÇÃO.**

Motivos objetivos:

- 34 vendas pendentes no banco oficial não possuem stamp atual;
- não há ledger persistido comprovável para dinheiro sequencial;
- alteração/removal da divisão não está implementada como substituição completa;
- três suítes críticas de concorrência/SQLite exigem correção de fixtures antes de serem consideradas evidência;
- uma suíte de cancelamento não representa a autoridade real do runtime.

Este veredito não aprova a S2. A aprovação depende da execução do plano único e de auditoria final independente.
