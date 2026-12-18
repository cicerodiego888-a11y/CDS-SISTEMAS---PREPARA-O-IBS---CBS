# DESTAXA-CPF-13 — Confirmação do CPF diretamente no PinPad

**Data:** 2026-12-18  
**Tipo:** auditoria de protocolo + encerramento sem implementação inventada  
**Objetivo desejado:** cliente CONFIRMAR / CORRIGIR / CANCELAR o CPF na maquineta, sem segunda confirmação no PC

---

## Veredito

**Não há comprovação oficial**, no material Destaxa disponível neste projeto, de uma etapa de **conferência no PinPad** (CONFIRMAR / CORRIGIR / CANCELAR) no **Novo Fluxo** da operação `CPF`.

Portanto a sprint **não foi implementada funcionalmente** no PinPad.

| Camada | Status |
|---|---|
| Auditoria documental Novo Fluxo §6 | **Concluída** — lacuna registrada |
| Implementação de confirmação no PinPad | **Não feita** (sem comando/retorno oficial) |
| Confirmação no computador (CPF-07) | **Preservada** — caminho seguro atual |
| Modalidade TECLADO | **Inalterada** |
| CRT / PIX / REPRINT / impressão contínua / CPF-12 | **Não alterados** |
| Homologação física PinPad | **Não aplicável** a esta entrega |

Pendência formal ao fornecedor: `PENDENCIA-FORMAL-DESTAXA.md`.

---

## Documentação consultada

| Fonte | Achado relevante |
|---|---|
| `docs/homologacao/tef/SPRINT-TEF-24/_extract-biblioteca-destaxa.txt` | Operação `CPF` = “Usar Pinpad para solicitar digitação”; `coleta_pinpad_formato=1` = fluxo atualizado; §6 “Coleta de CPF via Pinpad (Novo Fluxo)” — **sem** texto de menu CONFIRMAR/CORRIGIR/CANCELAR no trecho da seção |
| `docs/homologacao/tef/SPRINT-51.70/RELATORIO.md` | Sequência RTF §6: PinPad coleta → `continua` vazio → `informacao=<11 dígitos>` → `finaliza(0)`. Exemplos C#/Java ainda mostram `mensagem=CPFC+` (**divergência**); Novo Fluxo RTF **não** mostra `CPFC` |
| `docs/homologacao/tef/SPRINT-51.71/PENDENCIAS-FORMAIS-DESTAXA.md` | D-07 já pergunta se `CPFC+` ainda é necessário |
| `backend/services/tef/destaxa/destaxaCpfContrato.js` | `usaCpfcPlus: false`; fluxo `novo_fluxo_secao_6`; sem estados de conferência PinPad |
| `backend/services/tef/destaxa/destaxaCpfCicloOrquestracao.js` | Ciclo: inicia → 99/continua → 00+`informacao` → `finaliza(0)`; **bloqueia** CPFC+ |
| CPF-02 / CPF-07 / CPF-09 / CPF-11 / CPF-12 | Coleta PinPad + **confirmação no PC** antes de associar à venda |

### Comandos / retornos **comprovados** (Novo Fluxo)

| Passo | Oficial |
|---|---|
| `iniciaTransacaoDestaxa(CPF, coleta_pinpad_formato=1)` | Sim |
| `continuaTransacaoDestaxa("")` enquanto `99` | Sim |
| `00` + `informacao` com 11 dígitos | Sim |
| `finalizaTransacaoDestaxa(0)` encerra coleta | Sim |
| Cancelamento / timeout / comunicação (`03`/`04`/`09`/`08`/`F*`) | Tratados no ciclo CDS **sem** inventar `finaliza` |

### **Não comprovado**

| Item | Status |
|---|---|
| Tela PinPad “CPF correto?” com CONFIRMAR / CORRIGIR / CANCELAR | **Não documentado** no §6 disponível |
| Código/campo de saída específico da decisão do cliente na maquineta | **Ausente** |
| Operação alternativa de conferência (≠ `CPFC+`) | **Ausente** |
| Uso de `CPFC+` no Novo Fluxo | **Explicitamente evitado** no CDS; legado divergente nos exemplos C#/Java |

**Não se presume** que `CPFC+` implemente confirmação no PinPad no Novo Fluxo.

---

## Fluxo atual (mantido)

```text
F5 (modalidade PINPAD)
  → POST /tef/cpf/coletar-pinpad
  → ciclo Novo Fluxo (CPF + coleta_pinpad_formato=1)
  → CPF retorna em informacao
  → modal no computador: Confirmar | Corrigir | Cancelar   ← CPF-07
  → só após Confirmar: associarCpfConsumidorVendaPdv
  → NFC-e / DANFE (CPF-12)
```

TECLADO: inalterado.

---

## Arquivos modificados

| Arquivo | Ação |
|---|---|
| `docs/homologacao/tef/DESTAXA-CPF-13/RELATORIO.md` | **Novo** — este relatório |
| `docs/homologacao/tef/DESTAXA-CPF-13/PENDENCIA-FORMAL-DESTAXA.md` | **Novo** — pergunta formal ao fornecedor |
| `tests/tef/destaxa-cpf13-confirmacao-pinpad-protocolo.test.js` | **Novo** — 9 asserts de auditoria |

Nenhum arquivo de runtime TEF/PDV/fiscal foi alterado nesta sprint.

---

## Testes executados (mocks / isolados)

```text
node tests/tef/destaxa-cpf13-confirmacao-pinpad-protocolo.test.js  → 9 ok
node tests/tef/destaxa-cpf07-solicitacao-operador.test.js           → 14 ok
node tests/tef/destaxa-cpf02-ciclo-pinpad.test.js                   → 16 ok
```

| # | Cenário CPF-13 | Resultado |
|---|---|---|
| — | Confirmação PinPad (protocolo) | **Lacuna** — não implementável com docs atuais |
| 1–6 | Confirmado / corrigido / cancelado / timeout / falha / inválido **no PinPad** | **N/A** até resposta Destaxa |
| 7–10 | Associação só após confirmação (PC) / limpeza | Cobertos por CPF-07 (regressão OK) |
| 11–13 | Permissões / CRT-PIX / regressões CPF | Contrato + CPF-02/07 OK |

### Separação de evidências

| Tipo | Situação |
|---|---|
| Testes automatizados com mocks | Executados (auditoria + regressão) |
| Validação de código/contrato | Concluída |
| Validação real no PinPad | **Não executada** (restrito; sem suporte documental para a nova etapa) |
| Homologação operacional em loja | **Pendente** — depende da Destaxa |

---

## Limitações do protocolo

1. O Novo Fluxo documentado cobre **digitação segura** no PinPad e devolução de `informacao`, não a **decisão** do cliente sobre o valor digitado.  
2. Exemplos legados com `CPFC+` **divergem** do RTF §6; reativá-los sem resposta escrita seria especulação.  
3. Qualquer “confirmação” vista no PinPad durante digitação (UX da DLL/V$Pague) **não** está mapeada a códigos/campos consumíveis pela automação CDS no material versionado.

---

## Pendências

1. Resposta escrita da Destaxa às perguntas em `PENDENCIA-FORMAL-DESTAXA.md`.  
2. Se houver suporte oficial: nova sprint de implementação (capability CPF, sem CRT/PIX, sem `tef_transacoes`, sem segunda confirmação no PC).  
3. Homologação física PinPad somente após (2).

---

## Condição de encerramento (cumprida)

> Se a Destaxa não oferecer confirmação do CPF diretamente no PinPad no contrato disponível, encerrar a investigação com evidência documental e registrar a solicitação formal.

**Sprint CPF-13 encerrada como diagnóstico conclusivo + pendência formal.**  
Não declara funcionalidade de confirmação no PinPad entregue.
