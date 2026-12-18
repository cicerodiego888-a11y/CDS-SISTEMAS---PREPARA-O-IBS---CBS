# Pendência formal — Confirmação de CPF no PinPad (CPF-13)

**Destinatário:** suporte / engenharia Destaxa (V$Pague / biblioteca TEF)  
**Remetente:** CDS Sistemas  
**Data:** 2026-12-18  
**Assunto:** Confirmação do CPF digitado pelo cliente **diretamente no PinPad** (CONFIRMAR / CORRIGIR / CANCELAR)

---

## Contexto

Implementamos a operação `CPF` do **Novo Fluxo** (documentação RTF/DOCX, seção 6):

1. `iniciaTransacaoDestaxa` com `operacao=CPF` e `coleta_pinpad_formato=1`
2. Loop `continuaTransacaoDestaxa` com entrada vazia enquanto `99`
3. Retorno `00` com `informacao=<11 dígitos>`
4. `finalizaTransacaoDestaxa(0)` para encerrar a coleta

A confirmação **CONFIRMAR / CORRIGIR / CANCELAR** hoje ocorre na **tela do PDV** (após a coleta), porque o material disponível **não descreve** uma etapa de conferência no PinPad nesse fluxo.

Não utilizamos `mensagem=CPFC+` (legado dos exemplos C#/Java), alinhados ao Novo Fluxo.

---

## Perguntas (resposta por escrito, com referência documental)

1. No **Novo Fluxo** (`coleta_pinpad_formato=1`), o PinPad apresenta ao cliente uma tela de **conferência do CPF digitado** com opções oficiais?
2. Em caso afirmativo:
   - Quais são as opções exatas (rótulos / teclas)?
   - Em qual momento do ciclo (antes do `00`, entre `99` e `00`, após `informacao`)?
   - Quais códigos / campos de `saida` a automação deve interpretar para CONFIRMAR, CORRIGIR e CANCELAR?
   - A correção reinicia a digitação no mesmo ciclo ou exige novo `iniciaTransacaoDestaxa`?
3. Existe operação, parâmetro de entrada ou mensagem oficial (distinta de `CPFC+`) para **exibir** o CPF no PinPad e **receber a decisão** do cliente?
4. O envio de `mensagem=CPFC+` após a coleta ainda é **necessário**, **opcional** ou **obsoleto** no Novo Fluxo?
5. Cancelamento pelo cliente no PinPad durante a digitação/conferência retorna quais códigos (`03`, `04`, `09`, outro)?
6. Timeout durante a conferência (se existir) retorna `08` ou outro código?
7. Há exemplo oficial (C, C#, Java ou RTF) da sequência completa **com confirmação no PinPad**?

Pedimos citar o documento e a seção (versão da biblioteca / Client) que sustentam a resposta.

---

## O que **não** faremos até a resposta

- Não inventaremos comando / mensagem / código de retorno.
- Não reabilitaremos `CPFC+` sem comprovação do Novo Fluxo.
- Não declararemos confirmação no PinPad como funcionalidade entregue.
- Manteremos a confirmação no computador (CPF-07) como caminho seguro atual.
