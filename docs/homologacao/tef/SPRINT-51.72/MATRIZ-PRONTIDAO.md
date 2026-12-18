# Matriz de prontidão — Sprint 51.72

**Data:** 2026-11-30  
**Tipo:** auditoria somente leitura  
**Projeto:** CDS Sistemas — TEF Destaxa DLL 1.83  
**Roteiro:** Destaxa - Certificação - Roteiro de Testes, transcrito em `docs/homologacao/tef/SPRINT-51.71/ROTEIRO-OFICIAL.md`  
**Parecer:** nenhum dos 25 testes está pronto para o formulário.

A classificação obrigatório/opcional é a do sumário do formulário. O asterisco é outra marca: indica pergunta obrigatória para enviar o formulário. As duas colunas foram preservadas onde divergem.

Pronto, nesta matriz, exige o fluxo completo do enunciado e a evidência na quantidade e no tipo que o roteiro pede. Método, rota, constante ou teste automatizado não fecham um item.

Nenhuma operação financeira foi executada. O banco não foi aberto. DLL, NativeHost, V$PagueClient, COM4 e PinPad não foram acionados. Nenhuma evidência foi fabricada.

---

## 1. Fontes conferidas no código e nos artefatos

Relatórios anteriores foram ponto de partida. Cada conclusão abaixo foi reencontrada no código ou em arquivo de homologação já versionado.

| Fonte | O que foi confirmado agora |
| --- | --- |
| `ROTEIRO-OFICIAL.md` | 25 testes, 15 obrigatórios, 10 opcionais, asteriscos, quantidades e evidências |
| `destaxaConstantes.js` | `OPERACOES_REAIS_PERMITIDAS = ['CRT']`; valor de homologação = 100 centavos; operações `PIX`, `PRE`, `EST`, `CPF` existem como constantes |
| `destaxaHomologacaoDebitoPolitica.js` | Caminho real aceita só `cartao_debito` e `debito` |
| `destaxaProtocolo.js` | Débito vira `A vista`. Crédito sem parcela extra vira `A vista`. `parcelas > 1` vira `Parcelado`. `Pré-datado` só entra se o chamador já enviar esse literal |
| `DestaxaRealAdapter.js` | `prepararAutorizacao` recusa operação fora de CRT, valor diferente de R$ 1,00 e modalidade que não seja débito. `pix_tef` resolve para `PIX` e é recusado antes da DLL. `cancelarPagamento` devolve a política segura e não chama EST |
| `destaxaCancelamentoPolitica.js` | `estornoComercialHabilitadoNoCds = false`. `finalizaTransacaoDestaxa(9)` está registrado como aborto da transação corrente |
| `destaxaCrtCicloOrquestracao.js` | Depois do retorno `00`, o ciclo envia `finalizaTransacaoDestaxa(0)` |
| `tefRecuperacaoProtocolarTx3.js` | O path de recuperação da TX 3 recusa `confirmacao=9` |
| `destaxaMapeamentoTerminal.js` | `iniciaClientDestaxa` recebe versão, aplicação, log e, se existirem, estabelecimento, loja e terminal. A string não contém `multi_transacao` |
| `tefFinancialSafetyPolicy.js` | `00` sucesso; `03`/`04`/`09` recusa confirmada; `08` e falha de rede ficam `UNKNOWN`, sem retry; `F1` cai no ramo desconhecido, também `UNKNOWN` |
| `backend/rotas/tef.js` e `frontend/pdv/js/pdv.js` | Cancelamento passa por `cancelar_tef` ou senha administrativa. O corpo do `POST /cancelar` pede `transacao_id` e motivo |
| `frontend/pdv/js/pdv.js` | `iniciarPixAutomaticoPDV` chama `POST /pix/criar-cobranca`. Pagamento misto da tela não envia `multi_transacao` |
| `BaseAdapter.js` | `reimprimirComprovante` responde `suportado: false`. `DestaxaRealAdapter` não substitui o método |
| Relatórios 51.47, 51.50, 51.53 e 51.56 | Duas vendas de débito aprovadas e confirmadas, ambas de R$ 1,00 |

---

## 2. Contagem

| Grupo | Pronto | Parcial | Bloqueado | Não iniciado | Total |
| --- | ---: | ---: | ---: | ---: | ---: |
| Obrigatórios | 0 | 7 | 8 | 0 | 15 |
| Opcionais | 0 | 0 | 7 | 3 | 10 |
| Total | 0 | 7 | 15 | 3 | 25 |

Obrigatórios parciais: 01, 08, 15, 18, 19, 20 e 21.  
Obrigatórios bloqueados: 03, 04, 05, 09, 10, 16, 17 e 25.  
Opcionais bloqueados: 06, 07, 11, 12, 13, 14 e 24.  
Opcionais não iniciados: 02, 22 e 23.

Nenhum teste tem evidência suficiente para preencher o formulário. O teste 01 é o único com venda Destaxa aprovada e confirmada localizada no repositório, e a cota pedida é cinco.

O critério 3 do roteiro — sequencial comercial iniciado em zero todos os dias — continua sem campo, sem gerador e sem resposta da Destaxa (D-09). Esse critério atravessa as vendas. Não foi usado para rebaixar um teste que já tem caminho próprio, e também não autoriza declarar o pacote certificado.

---

## 3. Quadro dos 25 testes

| Nº | Nome oficial | Classe | Asterisco | Implementação | Exigida | Localizada | Prontidão | Bloqueio principal |
| --- | --- | --- | --- | --- | ---: | ---: | --- | --- |
| 01 | Débito | Obrigatório | Sim | Parcial | 5 | 2 | Parcial | Evidência e gate de R$ 1,00 |
| 02 | Débito Pré-Datado | Opcional | Não | Ausente | 5 | 0 | Não iniciado | Implementação CDS |
| 03 | Crédito à vista | Obrigatório | Sim | Parcial | 5 | 0 | Bloqueado | Gate só débito |
| 04 | Crédito Parcelado Estabelecimento e/ou Administradora | Obrigatório | Sim | Parcial | 5 | 0 | Bloqueado | Gate só débito; parcela e financiador ausentes na entrada |
| 05 | PIX | Obrigatório | Sim | Parcial | 5 | 0 | Bloqueado | D-06 e lista real só CRT |
| 06 | Venda Múltipla - Cartão | Opcional | Não | Ausente | 1 | 0 | Bloqueado | D-08 |
| 07 | Venda Múltiplos Pagamentos (Cartão - PIX) | Opcional | Não | Ausente | 1 | 0 | Bloqueado | D-06 e D-08 |
| 08 | Validação de Credenciais para o Cancelamento | Obrigatório | Sim | Parcial | 1 | 0 | Parcial | Estorno ainda bloqueado; falta print ou vídeo |
| 09 | Cancelamento/Estorno Cartão | Obrigatório | Sim | Parcial | 1 | 0 | Bloqueado | D-02 e D-03 |
| 10 | Cancelamento/Estorno PIX | Obrigatório | Sim | Ausente | 1 | 0 | Bloqueado | D-02, D-03 e D-06 |
| 11 | Pré-Autorização - Solicitar | Opcional | Não | Ausente | 1 | 0 | Bloqueado | D-04 |
| 12 | Pré-Autorização - Capturar | Opcional | Não | Ausente | 1 | 0 | Bloqueado | D-05 |
| 13 | Múltiplos Cartões Fechamento do Sistema | Opcional | Sim | Ausente | 1 | 0 | Bloqueado | D-08 |
| 14 | Múltiplos Cartões Desconectar Rede | Opcional | Sim | Ausente | 1 | 0 | Bloqueado | D-08 |
| 15 | Timeout na Leitura/Aproximação do cartão | Obrigatório | Sim | Parcial | 1 | 0 | Parcial | Homologação física |
| 16 | Timeout na Leitura do QrCode | Obrigatório | Sim | Ausente | 1 | 0 | Bloqueado | D-06 |
| 17 | Cancelar Leitura do QrCode | Obrigatório | Sim | Presente | 1 | 0 | Parcial | D-06 + `DESTAXA_PIX_ABORT_REAL_ENABLED=1` p/ evidência física |
| 18 | Falha de Conexão com Pinpad | Obrigatório | Sim | Parcial | 1 | 0 | Parcial | Homologação física e valor oficial R$ 100,00 |
| 19 | Falha de Comunicação com Client | Obrigatório | Sim | Parcial | 1 | 0 | Parcial | Homologação física |
| 20 | Falha de Conectividade | Obrigatório | Sim | Parcial | 1 | 0 | Parcial | Homologação física |
| 21 | Venda Negada | Obrigatório | Sim | Parcial | 1 | 0 | Parcial | Homologação física |
| 22 | Função Adm - Reimprimir Último Comprovante | Opcional | Sim | Ausente | 3 | 0 | Não iniciado | Implementação CDS |
| 23 | Função Adm - Reimprimir Comprovante Específico | Opcional | Sim | Ausente | 3 | 0 | Não iniciado | Implementação CDS |
| 24 | Função Adm - Coleta CPF | Opcional | Sim | Ausente | 1 | 0 | Bloqueado | D-07 |
| 25 | Venda seguida de desfazimento, sem confirmação | Obrigatório | Sim | Parcial | 1 | 0 | Bloqueado | Fluxo após o comprovante |

“Localizada” conta só evidência do roteiro: venda aprovada e confirmada com as duas vias, ou a execução do cenário pedido. Teste de código entra na coluna de implementação, não nessa conta.

---

## 4. Vendas de débito localizadas

Estas duas linhas são o único conjunto de CRT Destaxa aprovada e confirmada encontrado nos relatórios do repositório. O banco não foi reaberto nesta sprint.

| Venda | TEF | NSU | Autorização | Valor | Confirmação documentada | Comprovantes |
| --- | --- | --- | --- | --- | --- | --- |
| 66 | 3 | 2338 | 211139 | R$ 1,00 | `finalizaTransacaoDestaxa(0)` na Sprint 51.47 | cliente e estabelecimento, 1057 caracteres cada, persistidos cifrados (`SPRINT-51.50`) |
| 67 | 4 | 2348 | 211139 | R$ 1,00 | `CONFIRMED_SUCCESS`, código `00`, Sprint 51.53 | cliente e estabelecimento, 1057 caracteres, distintos da TX 3 |

As duas autorizações repetem o código 211139. A Sprint 51.53 registrou que a TX 4 é outra operação, com NSU e comprovante próprios. `bandeira` e `adquirente` da TX 4 estavam nulos nesse diagnóstico. Não há arquivo de via impressa pronto para anexar ao formulário. Não há cinco pares `valor - NSU`.

NSU 2349 e venda 68 aparecem só como citação no enunciado da Sprint 51.69. Não há artefato correspondente em `docs/homologacao`. Não entram na conta.

A primeira tentativa (TEF 2, venda 65) está em `TEF-DESTAXA-PRIMEIRA-VENDA/RELATORIO-EXECUCAO.md`: timeout de 30 segundos, `financialState=UNKNOWN`, NSU nulo, comprovante nulo. Relatórios posteriores registram o status CDS `negado`, ainda sem NSU. Essa linha não é venda aprovada do teste 01 e não é a negativa do teste 21.

---

## 5. Testes obrigatórios

### 01 — Débito

| Campo | Registro |
| --- | --- |
| Teste | 01 — Débito. Questão: Débito à Vista |
| Classificação | Obrigatório |
| Resposta exigida | Sim |
| Implementação CDS | Parcial |
| Evidência localizada | Vendas 66 e 67, seções 4 deste arquivo. Teste de literal: `tests/tef/mrt-50-73-crt-literal-debito.test.js` |
| Evidência exigida | 5 vendas aprovadas e confirmadas. Primeira e segunda via. Valor e NSU no formato `Venda1 = 12.00 - 000000;` |
| Evidência localizada (qtd) | 2 vendas. 0 pacotes de vias prontos para o formulário |
| Prontidão | Parcial |
| Dependência | Evidência de homologação. Código: o caminho real só aceita R$ 1,00. Equipamento, para completar a cota. D-09 no critério geral de sequencial |
| Próxima ação | Completar a cota só em sessão autorizada, com valores distintos e as duas vias, depois que o gate deixar de fixar R$ 1,00. As duas vendas já registradas permanecem duas |

O CRT de débito existe: `transacao_tipo_cartao=Debito`, `transacao_pagamento=A vista`, ciclo até `finaliza(0)`. `prepararAutorizacao` recusa qualquer valor que não seja 100 centavos e qualquer modalidade que não seja débito. O exemplo do roteiro é R$ 12,00, e a recomendação é valor diferente em cada venda. O gate atual impede esse roteiro.

### 03 — Crédito à vista

| Campo | Registro |
| --- | --- |
| Teste | 03 — Crédito à vista |
| Classificação | Obrigatório |
| Resposta exigida | Sim |
| Implementação CDS | Parcial |
| Evidência localizada | Mapper em `destaxaProtocolo.js`: crédito sem parcela extra produz `Credito` e `A vista`. Nenhuma venda de crédito aprovada nos artefatos |
| Evidência exigida | 5 vendas aprovadas e confirmadas, duas vias, valor e NSU |
| Evidência localizada (qtd) | 0 |
| Prontidão | Bloqueado |
| Dependência | Código: `validarContextoHomologacaoDebito` recusa crédito antes da DLL. Homologação física depois da liberação |
| Próxima ação | Tratar o mapper como preparação de entrada. A venda de crédito à vista continua fora do caminho real |

### 04 — Crédito parcelado

| Campo | Registro |
| --- | --- |
| Teste | 04 — Crédito Parcelado Estabelecimento e/ou Administradora |
| Classificação | Obrigatório |
| Resposta exigida | Sim |
| Implementação CDS | Parcial |
| Evidência localizada | `tests/tef/mrt-50-73-crt-literal-debito.test.js` afirma crédito em 3 parcelas como `Credito` + `Parcelado`. A entrada montada por `buildCrtInput` não inclui `transacao_parcela` nem `transacao_financiado` |
| Evidência exigida | 5 vendas. Se estabelecimento e administradora forem os dois implementados, 5 de cada. Duas vias, valor e NSU |
| Evidência localizada (qtd) | 0 |
| Prontidão | Bloqueado |
| Dependência | Código: gate de débito e ausência dos dois campos. A Sprint 51.70 já registrou que o markdown 1.83 não traz esses campos e que o DOCX/RTF traz. Esta sprint não escolhe qual fonte prevalece |
| Próxima ação | Não declarar parcelado pronto. A distinção Estabelecimento/Administradora ainda não sai na entrada CRT |

### 05 — PIX Destaxa

| Campo | Registro |
| --- | --- |
| Teste | 05 — PIX |
| Classificação | Obrigatório |
| Resposta exigida | Sim |
| Implementação CDS | Parcial |
| Evidência localizada | `DestaxaRealAdapter._resolverOperacao` mapeia `pix_tef` para `PIX`. `OPERACOES_REAIS_PERMITIDAS` recusa a operação. `tests/tef/tef-ppc930-10-pix-http422.test.js` cobre a recusa sem chamada financeira |
| Evidência exigida | 5 vendas PIX aprovadas e confirmadas, duas vias, valor e NSU |
| Evidência localizada (qtd) | 0 |
| Prontidão | Bloqueado |
| Dependência | D-06. Código: a lista real continua só com CRT. PinPad ou QR, só depois do contrato |
| Próxima ação | Manter a recusa. A cobrança `POST /pix/criar-cobranca` do PDV fica fora deste teste |

### 08 — Validação de credenciais para o cancelamento

| Campo | Registro |
| --- | --- |
| Teste | 08 — Validação de Credenciais para o Cancelamento |
| Classificação | Obrigatório |
| Resposta exigida | Sim |
| Implementação CDS | Parcial |
| Evidência localizada | Permissão `cancelar_tef` em `backend/middleware/auth.js`. Middleware em `backend/rotas/tef.js`. Senha do PDV só depois de HTTP 403 com `requer_senha_admin` (`frontend/pdv/js/pdv.js`). Suíte `tests/tef/tef-51-67-protecao-admin-cancelamento.test.js`, 16 casos aninhados |
| Evidência exigida | Uma venda seguida do estorno, descrição de como a credencial foi capturada, e print ou vídeo na última questão do formulário |
| Evidência localizada (qtd) | 0 prints ou vídeos |
| Prontidão | Parcial |
| Dependência | Evidência visual. O enunciado também pede o estorno, que depende de D-02 e D-03 |
| Próxima ação | A credencial pode ser mostrada na recusa do cancelamento, sem ligar EST. O item do formulário só fecha com o print ou vídeo e com o estorno do teste 09 |

### 09 — Cancelamento/estorno de cartão

| Campo | Registro |
| --- | --- |
| Teste | 09 — Cancelamento/Estorno Cartão |
| Classificação | Obrigatório |
| Resposta exigida | Sim |
| Implementação CDS | Parcial |
| Evidência localizada | `estornoComercialHabilitadoNoCds = false` em `destaxaCancelamentoPolitica.js`. `DestaxaRealAdapter.cancelarPagamento` não chama a DLL. `POST /api/tef/cancelar` recebe `transacao_id` e motivo |
| Evidência exigida | Cancelar a venda aprovada no cartão. A automação solicita Valor, Data e NSU. Duas vias. Valor e NSU |
| Evidência localizada (qtd) | 0 |
| Prontidão | Bloqueado |
| Dependência | D-02 (formato de `transacao_data`) e D-03 (entrada oficial de EST, coleta `99` e retornos). Código: a tela não coleta Valor, Data e NSU para a DLL. Homologação, depois do contrato |
| Próxima ação | Manter o estorno desligado. `finalizaTransacaoDestaxa(9)` permanece aborto da transação corrente e não preenche este teste |

### 10 — Cancelamento/estorno de PIX

| Campo | Registro |
| --- | --- |
| Teste | 10 — Cancelamento/Estorno PIX |
| Classificação | Obrigatório |
| Resposta exigida | Sim |
| Implementação CDS | Ausente |
| Evidência localizada | Nenhuma chamada de estorno PIX pela DLL. A cobrança PIX do PDV não é a operação `PIX` |
| Evidência exigida | Estornar a venda aprovada no PIX. Solicitar Valor, Data e NSU. Duas vias |
| Evidência localizada (qtd) | 0 |
| Prontidão | Bloqueado |
| Dependência | D-06, D-02 e D-03. O material local da Sprint 51.70 mostra uma mensagem de cancelamento de PIX dentro do fluxo genérico de estorno. Esta sprint não transforma essa frase em contrato de estorno PIX |
| Próxima ação | Não usar estorno de cobrança fora da DLL como resposta deste teste |

### 15 — Timeout de leitura/aproximação

| Campo | Registro |
| --- | --- |
| Teste | 15 — Timeout na Leitura/Aproximação do cartão |
| Classificação | Obrigatório |
| Resposta exigida | Sim |
| Implementação CDS | Parcial |
| Evidência localizada | Código `08` classificado como timeout e `UNKNOWN`, sem retry, em `tefFinancialSafetyPolicy.js` e `destaxaProtocolo.js`. Coberto em `tests/tef/tef-destaxa-05-financial-safety.test.js` e `tests/tef/mrt-19-validacao-final-crt.test.js` |
| Evidência exigida | Uma execução: iniciar cartão e não aproximar nem inserir. Tratar o timeout, devolver o erro e finalizar. Escolha do formulário: sucesso ou “Teste não realizado” |
| Evidência localizada (qtd) | 0 execuções desse roteiro |
| Prontidão | Parcial |
| Dependência | PinPad, DLL, V$PagueClient e evidência. A TEF 2 foi timeout operacional de 30 segundos do CDS, com NSU nulo. Esse registro não é o item 15 |
| Próxima ação | Demonstração guiada no PinPad, em sessão autorizada, sem aproximar o cartão |

### 16 — Timeout de leitura do QR Code

| Campo | Registro |
| --- | --- |
| Teste | 16 — Timeout na Leitura do QrCode |
| Classificação | Obrigatório |
| Resposta exigida | Sim |
| Implementação CDS | Ausente |
| Evidência localizada | A operação `PIX` é recusada antes da DLL. Não há QR Destaxa para expirar |
| Evidência exigida | Iniciar PIX, exibir o QR e não lê-lo até o timeout |
| Evidência localizada (qtd) | 0 |
| Prontidão | Bloqueado |
| Dependência | D-06 e a mesma lista que bloqueia o teste 05. Timeout genérico de cartão não substitui este item |
| Próxima ação | Esperar o contrato do PIX DLL antes de qualquer timeout de QR |

### 17 — Cancelamento da leitura do QR Code

| Campo | Registro |
| --- | --- |
| Teste | 17 — Cancelar Leitura do QrCode |
| Classificação | Obrigatório |
| Resposta exigida | Sim |
| Implementação CDS | Presente (PIX-15 + sinal de abort no ciclo QR / Teste 17) |
| Evidência localizada | Código: `Cancelar tentativa` → `POST /tef/abortar-pix` → FINALIZE(9) no mesmo ciclo; testes isolados `teste-17-cancelar-qr-pix.test.js`. Sem evidência filmada Destaxa ainda |
| Evidência exigida | Iniciar PIX e cancelar quando o QR aparecer |
| Evidência localizada (qtd) | 0 (física); cobertura de código isolada |
| Prontidão | Parcial (apto em código; evidência oficial bloqueada) |
| Dependência | D-06; `DESTAXA_PIX_ABORT_REAL_ENABLED=1` na janela de homologação (auditoria TL) |
| Próxima ação | Homologação física com gate de abort ON + captura de log V$Pague mostrando `finaliza(9)` |

### 18 — Falha de conexão com PinPad

| Campo | Registro |
| --- | --- |
| Teste | 18 — Falha de conexão com Pinpad |
| Classificação | Obrigatório |
| Resposta exigida | Sim |
| Implementação CDS | Parcial |
| Evidência localizada | `prepararAutorizacao` recusa PinPad ausente com `DESTAXA_PINPAD_NAO_DETECTADO`, depois das travas de operação, valor e modalidade. Detecção em `tests/tef/tef-02-deteccao-ppc930.test.js` e pré-check em `tests/tef/tef-ppc930-05-precheck.test.js` |
| Evidência exigida | PinPad desconectado e débito de R$ 100,00. A aplicação trata a falha de conexão |
| Evidência localizada (qtd) | 0 |
| Prontidão | Parcial |
| Dependência | Equipamento. Código: o valor oficial R$ 100,00 é recusado pelo gate de R$ 1,00 antes da checagem do PinPad |
| Próxima ação | O pré-check de PinPad ausente já existe para o envelope de R$ 1,00. O enunciado oficial, em R$ 100,00, ainda não tem execução |

### 19 — Falha de comunicação com Client

| Campo | Registro |
| --- | --- |
| Teste | 19 — Falha de Comunicação com Client |
| Classificação | Obrigatório |
| Resposta exigida | Sim |
| Implementação CDS | Parcial |
| Evidência localizada | Pré-check `DESTAXA_VSPAGUE_INDISPONIVEL` quando o V$PagueClient não está ativo. Código `F1` permanece `UNKNOWN` em `tests/tef/mrt-45-protecao-unknown.test.js` |
| Evidência exigida | Fechar o V$PagueClient e solicitar uma venda. A aplicação devolve o cenário de falha com o Client |
| Evidência localizada (qtd) | 0 |
| Prontidão | Parcial |
| Dependência | Ambiente com o Client instalado, sem iniciá-lo nesta sprint, e evidência da mensagem ao operador |
| Próxima ação | Sessão autorizada com o Client fechado, registrando a mensagem devolvida. O pré-check de código não substitui essa evidência |

### 20 — Falha de conectividade

| Campo | Registro |
| --- | --- |
| Teste | 20 — Falha de Conectividade |
| Classificação | Obrigatório |
| Resposta exigida | Sim |
| Implementação CDS | Parcial |
| Evidência localizada | Erro de rede classificado como `UNKNOWN`, sem retry, em `tefFinancialSafetyPolicy.js`. A MRT-50.75, citada na Sprint 51.69, é falha de Identificar com o Partner Cloud, não este roteiro |
| Evidência exigida | Na senha do PinPad, desconectar a internet e devolver o cenário de interrupção |
| Evidência localizada (qtd) | 0 |
| Prontidão | Parcial |
| Dependência | PinPad, rede controlada e evidência |
| Próxima ação | Demonstração no momento da senha, em sessão autorizada. Classificador de rede não é a evidência do formulário |

### 21 — Venda negada

| Campo | Registro |
| --- | --- |
| Teste | 21 — Venda negada |
| Classificação | Obrigatório |
| Resposta exigida | Sim |
| Implementação CDS | Parcial |
| Evidência localizada | Códigos `03`, `04` e `09` vão para `CONFIRMED_DENIED`, sem retry. A TEF 2 não tem NSU e nasceu como timeout |
| Evidência exigida | Débito. Remover o cartão quando o PinPad mostrar “Processando”, produzindo a negativa de cartão removido |
| Evidência localizada (qtd) | 0 |
| Prontidão | Parcial |
| Dependência | PinPad, cartão e evidência da negativa nesse momento |
| Próxima ação | Uma execução do roteiro de cartão removido. Timeout e cancelamento pelo Client ficam fora deste item |

### 25 — Venda seguida de desfazimento, sem confirmação

| Campo | Registro |
| --- | --- |
| Teste | 25 — Realize uma venda e faça o desfazimento na sequência (não confirmação) |
| Classificação | Obrigatório |
| Resposta exigida | Sim |
| Implementação CDS | Parcial |
| Evidência localizada | `FINALIZACAO_CANCELAR = 9` em `destaxaConstantes.js`. O ciclo CRT, após o `00`, chama `finalizarTransacaoDestaxa(FINALIZACAO_CONFIRMAR)` em `destaxaCrtCicloOrquestracao.js`. A recuperação da TX 3 recusa `confirmacao=9`. A política TEF-17 separa esse aborto da operação `EST` |
| Evidência exigida | Venda no cartão. Depois dos dados do comprovante, não imprimir e enviar a não confirmação. Vídeo ou print da mensagem ao operador depois de “Transação Aprovada” e do desfazimento. Alternativa do formulário: “Automação não permite Desfazimento” |
| Evidência localizada (qtd) | 0 |
| Prontidão | Bloqueado |
| Dependência | Código: não há desistência do operador depois que o comprovante volta. Evidência de vídeo ou print. Equipamento, quando o fluxo existir |
| Próxima ação | Manter `finaliza(0)` no sucesso do ciclo. Tratar uma futura não confirmação como desfazimento da transação corrente. O estorno comercial do teste 09 continua em outro contrato |

A confirmação `finaliza(0)` da NSU 2338, Sprint 51.47, é o oposto do que o teste 25 pede.

---

## 6. Testes opcionais

Pergunta com asterisco, nestes opcionais, exige resposta no envio mesmo quando a função não existe. A resposta honesta disponível hoje, quando o Product Owner for preencher, é “Função não implementada” nos testes 13, 14, 22, 23 e 24. Esta sprint não preenche o formulário.

| Nº | Implementação | Por que não está implementado | Asterisco | Prontidão | Próxima ação |
| --- | --- | --- | --- | --- | --- |
| 02 | Ausente | O mapper de débito força `A vista`. Não há fluxo de débito pré-datado no PDV nem venda | Não | Não iniciado | Decisão de produto antes de código. A pergunta não bloqueia o envio |
| 06 | Ausente | A tela de pagamento misto não envia `multi_transacao=1`. D-08 aberto | Não | Bloqueado | Aguardar D-08. A tela do PDV fica fora do teste |
| 07 | Ausente | Cartão + PIX da tela usa `POST /pix/criar-cobranca` e não a operação `PIX` da DLL, e também não arma multi-transação. D-06 e D-08 abertos | Não | Bloqueado | Aguardar os dois contratos. Não contar o pagamento misto atual |
| 11 | Ausente | Constante `PRE` e checkbox em `frontend/erp/js/configuracao_tef.js`. Nenhuma chamada `iniciaTransacaoDestaxa` com `PRE`. D-04 aberto | Não | Bloqueado | O checkbox não é pré-autorização executada |
| 12 | Ausente | Nenhuma operação de captura no adaptador. D-05 aberto. O enunciado repete o texto do teste 11 | Não | Bloqueado | Não assumir que `PRE` captura |
| 13 | Ausente | Sem `multi_transacao`. Idempotência de uma transação não cobre venda de R$ 100,00 em vários cartões com o sistema fechado na senha do segundo | Sim | Bloqueado | Resposta de formulário, no futuro: função não implementada, até existir o modo e o cenário |
| 14 | Ausente | O mesmo modo ausente. Queda de rede de uma transação não é venda de R$ 200,00 em vários cartões com a rede cortada na segunda senha | Sim | Bloqueado | A mesma resposta formal do teste 13 |
| 22 | Ausente | `reimprimirComprovante` do adapter-base responde não suportado. A DLL examinada expõe quatro funções, sem export de reimpressão. Cupom fiscal da venda é outro documento | Sim | Não iniciado | Não tratar o botão de `configuracao_tef.js` como reimpressão TEF. No formulário futuro, função não implementada |
| 23 | Ausente | A rota de reimpressão por id cai no mesmo método não suportado. Não há captura de Data, NSU e Valor para reimpressão Destaxa | Sim | Não iniciado | A mesma posição do teste 22, para as três vias: Lojista, Portador e Todos |
| 24 | Ausente | `OPERACOES.CPF` é constante. Não há chamada com `coleta_pinpad_formato`. O CPF/CNPJ da nota no PDV é dado fiscal de tela. D-07 aberto. O enunciado limita o teste a Background e DLL; a modalidade do CDS é DLL | Sim | Bloqueado | Aguardar D-07. No formulário futuro, função não implementada enquanto a chamada não existir |

Evidência de roteiro dos dez opcionais: 0.

---

## 7. Critério geral do sequencial

O critério 3 do roteiro diz que a automação envia um sequencial iniciado em zero todos os dias. D-09 continua aberto: o contrato de entrada 1.83 não nomeia o campo, o gerador, a meia-noite, o reinício do CDS nem a reconexão do Client. `transacao_nsu` é identificador devolvido. `nativeSeq` é IPC interno. Nenhum contador comercial foi criado nesta sprint e nenhum existe no código pesquisado (`sequencialComercial` não aparece em `backend/services/tef`).

Esse critério não foi respondido por analogia.
