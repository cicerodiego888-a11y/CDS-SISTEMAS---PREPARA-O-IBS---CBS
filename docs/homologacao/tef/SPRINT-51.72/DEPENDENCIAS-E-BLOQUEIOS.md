# Dependências e bloqueios — Sprint 51.72

**Data:** 2026-11-30  
**Base:** matriz em `MATRIZ-PRONTIDAO.md`  
**Dúvidas:** D-02 a D-09 permanecem abertas, conforme `docs/homologacao/tef/SPRINT-51.71/MATRIZ-PENDENCIAS.md`  
**Regra:** esta sprint não responde contrato em aberto. Onde a Destaxa ainda não confirmou o ponto, o bloqueio fica na dúvida, não numa suposição.

Quatro naturezas, usadas separadas:

| Natureza | Significado nesta sprint |
| --- | --- |
| Implementação CDS | O fluxo que o enunciado pede não está no caminho executável do CDS |
| Documentação Destaxa | D-02 a D-09, ainda sem resposta escrita do fornecedor |
| Equipamento ou ambiente | PinPad, V$PagueClient, DLL, rede, cartão ou estação de homologação |
| Evidência de homologação | O cenário pode ter código e ainda não tem o artefato que o formulário pede |

Um teste pode carregar mais de uma natureza. A coluna “bloqueio que impede avançar agora” é a primeira que precisa cair.

---

## 1. Dúvidas D-02 a D-09 e os testes que elas travam

| ID | Assunto que permanece sem resposta | Testes atingidos | O que esta sprint não decidiu |
| --- | --- | --- | --- |
| D-02 | Formato de `transacao_data` no EST | 09, 10 e a etapa de estorno do 08 | Qual dos formatos locais vale na entrada |
| D-03 | Se data, NSU e valor entram em `iniciaTransacaoDestaxa`, se a coleta `99` substitui essa entrada, quais retornos fecham o estorno, e se o mesmo fluxo vale para cartão e PIX | 09, 10 e a etapa de estorno do 08 | Montar a chamada de EST |
| D-04 | Parâmetros, bandeiras, identificador, validade e retornos de `PRE` | 11 | Tratar o checkbox de configuração como pré-autorização |
| D-05 | Se a captura é operação independente, e com qual nome, assinatura e identificador | 12 | Usar `PRE` como captura |
| D-06 | Vigência do contrato de PIX na DLL 1.83, formato do QR, `txid`, identificador de estorno, timeout e resposta que não chega | 05, 07, 10, 16 e 17 | Habilitar `PIX` na lista real ou reutilizar a cobrança do PDV |
| D-07 | Fluxo de CPF no PinPad: `coleta_pinpad_formato=1`, retorno em `informacao`, `CPFC+` | 24 | Chamar a operação `CPF` |
| D-08 | `multi_transacao=1`, reinício do Client, `finaliza(0)` e `finaliza(9)` do grupo, `A0`/`A1`, queda e recusa de uma perna | 06, 07, 13 e 14 | Enviar `multi_transacao` ou usar a tela de pagamento misto como prova |
| D-09 | Sequencial comercial diário: quem gera, qual campo, início em zero, meia-noite, reinício do CDS, reconexão e relação com o NSU | Critério 3, transversal às vendas | Criar contador |

D-01 está confirmado documentalmente na Sprint 51.71 e não entra nesta lista.

---

## 2. Bloqueio por teste

| Nº | Implementação CDS | Documentação Destaxa | Equipamento ou ambiente | Evidência | O que impede avançar agora |
| --- | --- | --- | --- | --- | --- |
| 01 | Gate real só R$ 1,00 em débito | D-09 no critério geral | PinPad, Client, DLL e cartões para a cota que falta | 2 de 5; vias não estão em arquivo anexável | Evidência e gate de valor |
| 02 | Sem fluxo pré-datado | — | Cartão, se um dia for feito | 0 | Implementação |
| 03 | Crédito recusado no caminho real | — | PinPad e cartão de crédito, depois da liberação | 0 | Implementação (gate) |
| 04 | Sem `transacao_parcela` e sem `transacao_financiado`; gate de débito | Divergência markdown 1.83 × DOCX/RTF já registrada na 51.70; não é uma dúvida D numerada | PinPad e cartão, depois dos campos | 0 | Implementação |
| 05 | `PIX` mapeado e recusado | D-06 | QR / PinPad, depois do contrato | 0 | Documentação e lista real |
| 06 | `multi_transacao` ausente na entrada do Client | D-08 | Dois cartões, depois do contrato | 0 | Documentação |
| 07 | Sem PIX DLL e sem multi-transação | D-06 e D-08 | Cartão e QR, depois dos dois contratos | 0 | Documentação |
| 08 | Credencial implementada; a sequência pede estorno | D-02 e D-03 na etapa de estorno | Tela do operador para o vídeo | 0 visuais | Evidência visual; o estorno segue bloqueado |
| 09 | EST desligado; a rota não coleta Valor, Data e NSU para a DLL | D-02 e D-03 | PinPad e venda de origem, depois do contrato | 0 | Documentação |
| 10 | Sem PIX DLL e sem EST | D-02, D-03 e D-06 | QR e comprovante, depois dos contratos | 0 | Documentação |
| 11 | Sem chamada `PRE` | D-04 | Cartão, depois do contrato | 0 | Documentação |
| 12 | Sem captura | D-05 | Depende do 11 | 0 | Documentação |
| 13 | Sem multi-transação e sem cenário de processo encerrado no segundo cartão | D-08 | Dois cartões e fechamento de sistema, depois do contrato | 0 | Documentação |
| 14 | Sem multi-transação e sem corte de rede no segundo cartão | D-08 | Dois cartões e rede controlada, depois do contrato | 0 | Documentação |
| 15 | Classificação do código `08` existe; o roteiro do PinPad não foi executado | — | PinPad, DLL e Client | 0 | Evidência física |
| 16 | Sem QR Destaxa | D-06 | QR, depois do contrato | 0 | Documentação |
| 17 | Sem cancelamento de leitura de QR Destaxa | D-06 | QR, depois do contrato | 0 | Documentação |
| 18 | Pré-check de PinPad ausente existe; o débito oficial é R$ 100,00 e o gate aceita R$ 1,00 | — | PinPad desconectado | 0 | Evidência física, com o valor do enunciado ainda incompatível com o gate |
| 19 | Pré-check de Client parado e classificação de `F1` existem | — | V$PagueClient fechado | 0 | Evidência física |
| 20 | Erro de rede fica `UNKNOWN` | — | PinPad e rede cortada na senha | 0 | Evidência física |
| 21 | `03`/`04`/`09` ficam recusa confirmada | — | PinPad e cartão removido em “Processando” | 0 | Evidência física |
| 22 | Reimpressão TEF responde não suportada | A interface de quatro exports não mostrou função de reimpressão na leitura da 51.70. Não há dúvida D específica | Impressora, se a função passar a existir | 0 | Implementação |
| 23 | A rota por id usa o mesmo método não suportado | A mesma lacuna de superfície do 22 | Impressora e uma venda de origem | 0 | Implementação |
| 24 | Operação `CPF` não é chamada | D-07 | PinPad, e o enunciado já limita o teste a Background e DLL | 0 | Documentação |
| 25 | Depois do comprovante o ciclo confirma com `finaliza(0)`. Não há desistência do operador nesse ponto | — | Cartão, quando o fluxo de não confirmação existir | 0 | Implementação |

---

## 3. O que fica de cada lado

### Só documentação Destaxa, antes de código novo

05, 06, 07, 09, 10, 11, 12, 13, 14, 16, 17 e 24. O 08 depende da Destaxa na parte do estorno. O critério 3 depende de D-09 em qualquer venda que venha a ser declarada no pacote.

### Implementação CDS, com contrato já suficiente para o próximo desenho ou com lacuna local já descrita

01, no gate de R$ 1,00.  
03, no gate que recusa crédito.  
04, nos campos de parcela e financiador, sem eleger a fonte divergente.  
02, 22, 23 e 25, no fluxo que o enunciado descreve e o CDS ainda não oferece.  
08, no print ou vídeo, que é evidência, e na sequência de estorno, que volta para D-02 e D-03.  
15, 18, 19, 20 e 21 têm classificação ou pré-check e ainda exigem a execução do enunciado.

### Evidência que o repositório já sustenta, e o limite dela

Duas vendas de débito, R$ 1,00, NSU 2338 e 2348, comprovantes persistidos com 1057 caracteres em cada via. Isso é histórico de homologação. A cota do teste 01 é cinco, com vias utilizáveis no formulário. Nenhuma outra linha do roteiro tem execução correspondente.

---

## 4. Prontidão física

Nenhum item desta seção foi executado na Sprint 51.72. A tabela diz o que uma sessão futura precisa ter. Presença de equipamento na estação, registrada em sprints antigas, não conta como execução do roteiro.

| Recurso | Testes que dependem dele | Situação nesta sprint |
| --- | --- | --- |
| PinPad físico | 01, 02, 03, 04, 06, 08, 09, 11, 13, 14, 15, 18, 20, 21, 24, 25 | Não acessado. COM4 não foi aberto |
| V$PagueClient | Todos os testes que chamam a DLL, e em especial o 19, que pede o Client fechado | Não iniciado |
| DLL Destaxa 1.83 | Todos os testes de transação e de falha de protocolo | Não carregada |
| Rede controlada | 14 e 20. O 19 é falha com o Client, distinta de queda de internet | Não alterada |
| Cartões de bandeiras diferentes | 01, 03, 04 e, se forem feitos, 02, 06, 09, 21 e 25. O roteiro recomenda bandeiras e valores diferentes | Não utilizados. As duas vendas localizadas são R$ 1,00 e não comprovam bandeiras diversas |
| Comprovantes, primeira e segunda via | 01, 02, 03, 04, 05, 06, 07, 09, 10, 11 e 12 | Das vendas 66 e 67, o repositório guarda o tamanho e o fato da persistência cifrada. Não há via pronta para o formulário |
| Vídeo ou captura de tela | 08, na última questão; 25, mensagem ao operador depois de “Transação Aprovada”; 13 e 14, se um dia forem executados em vez de declarados não implementados | 0 arquivos |
| Log do ambiente de homologação | Questão final: pasta `C:\VBI\V$Pague\Client\logs`. O critério 4 cita `C:\VBI\V$Pague\Client\Logs\vspague-client.log`. O roteiro também pede limpar o log antes e executar no mesmo dia | Log não lido, não apagado e não anexado |

PIX Destaxa (05, 07, 10, 16, 17) depende de QR da DLL. O QR da cobrança `POST /pix/criar-cobranca` é outro mecanismo e não abastece essa coluna.

---

## 5. Separação explícita pedida pelo roteiro

| Afirmação que a matriz recusa | Onde está o limite |
| --- | --- |
| PIX do PDV cobre o teste 05 ou o teste 10 | `iniciarPixAutomaticoPDV` chama `/pix/criar-cobranca` |
| `finaliza(9)` cobre o teste 09 ou o teste 10 | A política TEF-17 marca esse código como aborto da transação corrente. EST permanece desligado |
| `finaliza(0)` da NSU 2338 cobre o teste 25 | Essa chamada confirmou a venda. O teste 25 pede não confirmação depois do comprovante |
| Pagamento misto da tela cobre 06, 07, 13 ou 14 | `montarEntradaClient` não envia `multi_transacao` |
| Checkbox de pré-autorização cobre o teste 11 | Não há `iniciaTransacaoDestaxa` com `PRE` |
| Botão de reimpressão da configuração TEF cobre 22 ou 23 | O adapter responde reimpressão não suportada |
| CPF da nota cobre o teste 24 | A coleta é de tela fiscal. A operação `CPF` da DLL não é chamada |
| Duas vendas de R$ 1,00 fecham o teste 01 | A cota é cinco, e o gate impede os valores diferentes recomendados |
