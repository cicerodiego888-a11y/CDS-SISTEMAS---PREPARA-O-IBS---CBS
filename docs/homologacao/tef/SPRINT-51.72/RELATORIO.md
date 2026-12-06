# SPRINT 51.72 — Matriz de prontidão da certificação Destaxa

**Data:** 2026-11-30  
**Tipo:** auditoria somente leitura  
**Projeto:** CDS Sistemas — TEF Destaxa DLL 1.83  
**Sprints de base:** 51.69, 51.70 e 51.71  
**Parecer:** o CDS não tem, no repositório, um teste oficial pronto para certificar.

A matriz verificável está em `MATRIZ-PRONTIDAO.md`. As naturezas de bloqueio estão em `DEPENDENCIAS-E-BLOQUEIOS.md`.

Nenhuma operação financeira foi executada. Código de produção, banco, configuração, DLL, NativeHost, V$PagueClient, COM4 e PinPad não foram alterados nem inicializados. O formulário oficial não foi preenchido nem enviado. Nenhuma evidência foi criada artificialmente. O banco não foi aberto para procurar NSU.

---

## 1. O que o CDS já consegue sustentar

O caminho real da DLL aceita CRT de débito a R$ 1,00, confirma com `finalizaTransacaoDestaxa(0)` e persiste as duas vias. O repositório documenta duas operações nesse estado:

| Venda | NSU | Valor | Confirmação |
| --- | --- | --- | --- |
| 66, TEF 3 | 2338 | R$ 1,00 | `finaliza(0)` na Sprint 51.47 |
| 67, TEF 4 | 2348 | R$ 1,00 | código `00`, `CONFIRMED_SUCCESS`, Sprint 51.53 |

A validação de credencial do cancelamento está no backend e no PDV, com suíte em `tests/tef/tef-51-67-protecao-admin-cancelamento.test.js`. Timeout (`08`), Client ausente, PinPad ausente, falha de rede e recusa (`03`, `04`, `09`) têm classificação no código. Nada disso foi executado como item do formulário.

## 2. O que o CDS ainda não consegue certificar

Nenhum dos 25 testes fecha a evidência pedida.

O teste 01 pede cinco débitos aprovados e confirmados, com vias e com valor e NSU. Há duas vendas, as duas de R$ 1,00, e o gate recusa qualquer outro valor. NSU 2349 não está nos artefatos.

Crédito à vista, crédito parcelado, PIX da DLL, estorno de cartão, estorno de PIX, timeout de QR, cancelamento de QR e desfazimento depois do comprovante não têm execução. O PIX de cobrança do PDV permanece fora dos testes 05, 07 e 10. `finaliza(9)` permanece aborto da transação corrente e permanece fora dos testes 09, 10 e 25.

O critério 3, sequencial diário iniciado em zero, continua em D-09. Nenhum contador foi criado.

---

## 3. Contagem

Fonte da classe: sumário do formulário, 15 obrigatórios e 10 opcionais.

| Grupo | Pronto | Parcial | Bloqueado | Não iniciado | Total |
| --- | ---: | ---: | ---: | ---: | ---: |
| Obrigatórios | 0 | 7 | 8 | 0 | 15 |
| Opcionais | 0 | 0 | 7 | 3 | 10 |
| Total | 0 | 7 | 15 | 3 | 25 |

Obrigatórios parciais: 01, 08, 15, 18, 19, 20, 21.  
Obrigatórios bloqueados: 03, 04, 05, 09, 10, 16, 17, 25.

Opcionais com asterisco, que pedem resposta mesmo sem a função: 13, 14, 22, 23 e 24.  
Opcionais sem asterisco: 02, 06, 07, 11 e 12.

Evidência suficiente para o formulário: nenhum teste.  
Evidência histórica insuficiente, e mesmo assim a única de venda aprovada: teste 01, 2 de 5.

---

## 4. De quem depende cada bloqueio

**Destaxa, D-02 a D-09.**  
D-02 e D-03 travam o estorno dos testes 09 e 10, e a etapa de estorno do 08.  
D-04 trava o 11. D-05 trava o 12.  
D-06 trava 05, 07, 10, 16 e 17.  
D-07 trava o 24.  
D-08 trava 06, 07, 13 e 14.  
D-09 trava o critério do sequencial em qualquer declaração de pacote certificado.

**Implementação CDS.**  
Gate de R$ 1,00 e de só débito (01, 03, 04, 18). Lista real só CRT (05 e, com D-06, o PIX). Coleta de Valor, Data e NSU e EST desligado (09). Ausência de não confirmação depois do comprovante (25). Ausência de pré-datado (02) e de reimpressão TEF (22, 23).

**Homologação física.**  
Cota do débito, credencial em vídeo, timeout de cartão, PinPad desconectado, Client fechado, internet cortada na senha e cartão removido em “Processando” (01, 08, 15, 18, 19, 20, 21). QR, vários cartões, pré-autorização e estorno só entram nessa fila depois do contrato e do código.

---

## 5. Validação desta sprint

| Conferência | Resultado |
| --- | --- |
| 25 testes presentes, com a numeração do sumário | Sim |
| 15 obrigatórios e 10 opcionais | Sim |
| Asterisco separado da classe do sumário | Sim. Divergem em 13, 14, 22, 23 e 24 |
| Cada prontidão tem justificativa na matriz | Sim |
| Produção, banco, configuração e ambiente financeiro alterados | Não |
| Operação financeira, DLL, NativeHost, Client, COM4 ou PinPad executados | Não |
| Evidência fictícia ou transação aprovada sem artefato | Não. NSU 2349 ficou de fora |
| Formulário preenchido ou enviado | Não |

---

## 6. Recomendação da próxima sprint

Sprint 51.73, documental e administrativa: o Product Owner envia o texto já pronto em `docs/homologacao/tef/SPRINT-51.71/PENDENCIAS-FORMAIS-DESTAXA.md` e arquiva data, canal e protocolo. O objeto é a resposta escrita de D-02 a D-09.

Sem essa resposta, os obrigatórios 05, 09, 10, 16 e 17, o estorno pedido no 08 e o sequencial do critério 3 continuam sem contrato para implementar. A sprint 51.73 não habilita EST, não amplia `OPERACOES_REAIS_PERMITIDAS`, não cria sequencial, não executa CRT e não preenche o formulário.

Os testes parciais que já têm código (01, 08, 15, 18, 19, 20 e 21) ficam para uma sprint posterior, com autorização explícita de homologação física. Completar cinco débitos de R$ 1,00 agora não fecharia o teste 01: o roteiro recomenda valores diferentes, o gate impede esses valores, e D-09 continua aberto.
