# T25-READY-01 — Prontidão para Teste 25 Destaxa

**Data:** 2026-12-18  
**Tipo:** auditoria técnica somente leitura  
**Objetivo:** determinar se o CDS está apto a executar o Teste 25 (venda + aprovação + comprovante sem imprimir + não confirmação/desfazimento).  
**Escopo desta sprint:** inspeção de código, contratos e testes isolados. **Não** houve venda real, DLL/NativeHost real, impressão, NFC-e, migration, commit nem alteração de produção.

---

## Veredito

### **NÃO APTO**

O CDS **não** está tecnicamente preparado para o Teste 25.

Bloqueador principal: após o retorno `00` com comprovante, o ciclo CRT **sempre** executa `finalizarTransacaoDestaxa(FINALIZACAO_CONFIRMAR)` (`confirmacao=0`). Não existe janela pós-comprovante em que a transação permaneça aprovada e **pendente** de decisão do operador para enviar `finaliza(9)`.

Esta conclusão **autoriza apenas** o registro da lacuna e o planejamento de correção futura. **Não** autoriza executar automaticamente uma transação real de homologação do Teste 25.

---

## Classificação por requisito

| ID | Requisito | Classificação | Evidência resumida |
|---|---|---|---|
| A1 | Recebimento da aprovação `00` | **APROVADO** | Ciclo CRT fecha sucesso conclusivo e extrai evidências antes do FINALIZE |
| A2 | Transação aprovada permanece pendente de confirmação | **REPROVADO** | Imediatamente após evidências, emite `TX_FINALIZE` com `FINALIZACAO_CONFIRMAR` |
| A3 | Método de não confirmação pós-comprovante (CRT) | **REPROVADO** | Não há hold/UI/API PDV para `finaliza(9)` após `00` de venda |
| A4 | Comando oficial à DLL (`confirmacao=9`) | **APROVADO** (contrato) / **REPROVADO** (caminho T25) | Constante e bridge existem; usados em abort PIX/QR e recuperação — **não** no pós-`00` CRT |
| A5 | Retorno que confirma desfazimento no fluxo T25 | **PENDENTE** | Sem caminho T25 executável; códigos gerais `00`/`09`/`9` aparecem em abort PIX |
| A6 | Timeout / comunicação interrompida / resposta desconhecida | **APROVADO** | Política CRT: UNKNOWN sem `finaliza(9)` automático; PDV bloqueia nova cobrança |
| A7 | Risco de duplicar desfazimento no T25 | **NÃO APLICÁVEL** | Não há caminho T25; duplicidade não se materializa nesse cenário |
| A8 | `finaliza(0)` ≠ prova de não confirmação | **APROVADO** | Explicitamente separado em TEF-17 / matriz 51.72 |
| B1 | Comprovante recuperável após aprovação | **APROVADO** | `buscarVias(transacaoId)` em `impressaoContinuaTefDanfe.js` |
| B2 | Impressão automática antes da decisão final T25 | **REPROVADO** | Não fiscal: `armarAposTef` → `flushSequencia` imediato; decisão financeira já foi `0` |
| B3 | Não confirmação impede impressão | **REPROVADO** | Sem hook de não confirmação → `limparSessao` |
| B4 | Impressão indevida lojista/portador/DANFE | **REPROVADO** (risco) | Vias podem sair no pós-TEF; DANFE no pós-NFC-e — ambos após `finaliza(0)` |
| B5 | Descarte seguro da sessão após desfazimento | **PENDENTE** | `limparSessao` existe; **não** amarrada a fluxo T25 |
| B6 | Compatibilidade T25 × impressão contínua | **REPROVADO** | Contínua assume pós-aprovação confirmada; T25 exige sem impressão até desfazimento |
| C1 | Venda sem conclusão até confirmação financeira | **REPROVADO** | Confirmação financeira (`0`) ocorre dentro do ciclo TEF antes do retorno ao PDV |
| C2 | Pagamento não confirmado ≠ definitivamente aprovado | **REPROVADO** | PDV trata retorno como `APROVADO` / `CONFIRMED_SUCCESS` após ciclo completo |
| C3 | Venda não finalizada indevidamente no T25 | **REPROVADO** | Fluxo normal segue para `confirmar-tef` / fiscal após “aprovado” |
| C4 | Sem baixa de estoque / emissão fiscal prematura *relativa ao T25* | **REPROVADO** | Prematuridade é relativa à decisão de desfazimento, que nunca chega ao operador |
| C5 | Resposta desconhecida bloqueia nova cobrança | **APROVADO** | PDV: “Aguardar reconciliação. Nenhuma nova cobrança.” |
| C6 | Mecanismo de reconciliação para UNKNOWN | **APROVADO** | `reconciliacaoObrigatoria`, recovery TX3 (só `confirmacao=0`) |
| D1 | Mensagem clara pós-aprovação **antes** da confirmação final | **REPROVADO** | Modal notifica `APROVADO` só depois do ciclo com `finaliza(0)` |
| D2 | Operador informa desistência do cliente | **REPROVADO** | Sem UI/ação de desistência pós-comprovante |
| D3 | Fluxo permite acionar não confirmação | **REPROVADO** | Sem endpoint/ação CRT pós-`00` para `9` |
| D4 | UI apresenta resultado real do desfazimento | **REPROVADO** | Sem fluxo → sem mensagem de desfecho T25 |
| D5 | Falhas/timeouts ≠ sucesso | **APROVADO** | UNKNOWN/TIMEOUT não viram `APROVADO` |
| E1 | Comando oficial de não confirmação | **APROVADO** | `finalizaTransacaoDestaxa(9)` / `FINALIZACAO_CANCELAR=9` (docs/08 + exemplos, via 51.24) |
| E2 | Momento correto de execução | **APROVADO** (contrato) | Após comprovante; escolha `0` confirmar ou `9` cancelar/desfazer |
| E3 | Código de retorno esperado do desfazimento | **PENDENTE** | Docs confirmam comando; tabela de sucesso específico do T25 não foi revalidada fisicamente aqui |
| E4 | Diferença finalização / cancelamento / desfazimento / EST | **APROVADO** | TEF-17: `finaliza(9)` aborta tx corrente ≠ `EST` estorno comercial |
| E5 | Timeout e falha de comunicação | **APROVADO** (alto nível) | Códigos `08`/`A0`/`A1`/`F*` tratados; UNKNOWN sem retry automático |
| E6 | Compatibilidade DLL 1.83 x64 + V$Pague 5.0.0 no T25 | **PENDENTE** | Ambiente/versão não revalidados nesta sprint; irrelevante enquanto o fluxo CDS estiver bloqueado |

---

## 1. Arquivos inspecionados

| Camada | Arquivo |
|---|---|
| PDV | `frontend/pdv/js/pdv.js` |
| Modal TEF | `frontend/pdv/js/pdvTefProcessamentoModal.js` |
| Impressão contínua | `frontend/shared/js/impressaoContinuaTefDanfe.js` |
| Ciclo CRT | `backend/services/tef/destaxa/destaxaCrtCicloOrquestracao.js` |
| Orquestrador | `backend/services/tef/destaxa/destaxaTransacaoOrquestrador.js` |
| Constantes | `backend/services/tef/destaxa/destaxaConstantes.js` |
| Bridge / protocolo | `DestaxaHostBridge.js`, `destaxaNativeHostProtocolo.js`, `DestaxaNativeHost.js` |
| Adapter | `backend/services/tef/adapters/DestaxaRealAdapter.js` |
| Política cancelamento | `destaxaCancelamentoPolitica.js` (TEF-17) |
| Recovery | `tefRecuperacaoProtocolarTx3.js`, runner TX3 |
| Matriz | `docs/homologacao/tef/SPRINT-51.72/MATRIZ-PRONTIDAO.md` §25 |
| Auditoria fluxo | `docs/homologacao/tef/TEF-DESTAXA-51.24/TEF-DESTAXA-51.24-RELATORIO.md` |

*(Rotas de impressão / `fiscalImpressao.js` / fila: cobertas indiretamente via armamento contínuo pós-TEF; sem execução de impressão real.)*

---

## 2. Fluxo real identificado (CDS hoje)

```text
PDV processarPagamentoTEF
  → TefManager / DestaxaRealAdapter.autorizarPagamento
    → ciclo CRT (TX_START → TX_CONTINUE* enquanto 99)
      → retorno 00 (NSU, autorização, comprovantes)
      → persistir evidências 00
      → TX_FINALIZE confirmacao=0   ← confirmação financeira AUTOMÁTICA
      → retorno sucesso ao PDV
  → Modal TEF: tipo APROVADO / CONFIRMED_SUCCESS
  → ImpressaoContinuaTefDanfe.armarAposTef
        ├─ não fiscal: flush loja→portador imediatamente
        └─ fiscal: aguarda NFC-e → loja→portador→DANFE
  → confirmarVendaComTefPdv → POST /vendas/:id/confirmar-tef
```

### O que o Teste 25 exige (contrato Destaxa)

```text
inicia/continua… → 00 + comprovante
  → NÃO imprimir
  → operador: cliente desistiu
  → finalizaTransacaoDestaxa(9)   ← não confirmação / desfazimento
  → validar retorno Destaxa
  → venda NÃO concluída; sem baixa/fiscal indevidos
```

### Lacuna estrutural

Entre o `00` e o `finaliza(*)`, o CDS **não** devolve controle ao operador. O ponto de decisão `0|9` dos exemplos oficiais (`ask_and_do_confirmation`) **não** existe no PDV CRT.

---

## 3. Sequência de chamadas (aprovaçao → finalize)

1. Host: `TX_START` / `iniciaTransacaoDestaxa` (CRT).  
2. Host: `TX_CONTINUE` enquanto código `99`.  
3. Código `00` conclusivo → `extrairEvidenciasRetorno00` + persistência.  
4. `emitir('TX_FINALIZE', { confirmacao: FINALIZACAO_CONFIRMAR })`.  
5. `bridge.finalizarTransacaoDestaxa(FINALIZACAO_CONFIRMAR, { transactionId })` → protocolo `TX_FINALIZE` com `{ confirmacao: 0 }`.  
6. Sucesso → PDV marca aprovado e arma impressão.

Referência direta:

```1744:1793:backend/services/tef/destaxa/destaxaCrtCicloOrquestracao.js
  // TEF-DESTAXA-51.25 — preservar evidências do 00 ANTES de FINALIZE(0)
  const resultadoInicio = atual;
  ...
  emitir('TX_FINALIZE', { confirmacao: FINALIZACAO_CONFIRMAR });
  const finalizado = await bridge.finalizarTransacaoDestaxa(FINALIZACAO_CONFIRMAR, { transactionId });
```

`FINALIZACAO_CANCELAR` **existe** no mesmo módulo, mas nos caminhos de **abort QR PIX** / cancelamento de leitura — não como desistência pós-comprovante de venda CRT.

---

## 4. Contrato Destaxa comprovado

Fonte consolidada em TEF-DESTAXA-51.24 (docs oficiais Destaxa + exemplos):

| Item | Valor comprovado |
|---|---|
| Confirmar | `finalizaTransacaoDestaxa(0)` / `TRANSACTION_CONFIRM_CODE` |
| Cancelar/desfazer (tx corrente) | `finalizaTransacaoDestaxa(9)` / `TRANSACTION_CANCEL_CODE` |
| Momento | Após ciclo `99`→`00` com comprovantes; doc menciona impressão **antes** da finalização no fluxo “feliz” — T25 é a variante **sem** impressão + `9` |
| EST / Teste 09 | Contrato **distinto**; `finaliza(9)` **não** é estorno comercial |

**Não inventado nesta sprint:** nenhum comando além de `0`/`9` para T25.

Matriz 51.72 §25 já classificava prontidão **Bloqueado** (“Fluxo após o comprovante”), alinhada a esta auditoria.

---

## 5. Relação aprovação × não confirmação × impressão

| Momento | Financeiro Destaxa | Impressão contínua | Comercial PDV |
|---|---|---|---|
| `00` recebido | Ainda pendente de `finaliza` | Comprovante já persistível/recuperável | Ainda não “aprovado” no modal |
| CDS atual pós-`00` | **`finaliza(0)` imediato** | Armamento / flush possível | Modal `APROVADO` + caminho `confirmar-tef` |
| T25 desejado pós-`00` | Hold → `finaliza(9)` | Sem impressão; descartar sessão | Sem conclusão / sem fiscal |

Consequência: a impressão contínua (TEF-IMPRESSÃO-01) está correta para o fluxo **confirmado**, mas **incompatível** com T25 enquanto o hold pós-`00` não existir. `limparSessao(vendaId)` está disponível, porém órfã do cenário de desfazimento.

---

## 6. Mensagens ao operador

| Momento | Comportamento atual | Adequação T25 |
|---|---|---|
| Durante `99` | Modal PROCESSANDO / continuidade | OK |
| Após ciclo com `finaliza(0)` | `APROVADO` + “Pagamento TEF aprovado.” | **Inadequado** — já confirma financeiramente |
| Desistência pós-comprovante | **Inexistente** | Bloqueador |
| UNKNOWN / timeout | Aviso de reconciliação; sem nova cobrança | OK (não é sucesso) |
| Resultado de `finaliza(9)` no CRT pós-`00` | **Inexistente** | Bloqueador |

---

## 7. Estado comercial e financeiro

- Após retorno TEF “aprovado”, o PDV considera pagamento **definitivo** (`CONFIRMED_SUCCESS`) e pode seguir para confirmação de venda / NFC-e / estoque conforme fluxo fiscal.  
- Não há estado intermediário “aprovado Destaxa, aguardando confirmação do operador”.  
- UNKNOWN bloqueia retry automático (adequado).  
- Recovery TX3 **recusa** `confirmacao=9` (caminho de recuperação só confirma `0`) — coerente com não usar recovery como desfazimento T25, mas reforça que `9` pós-aprovação **não** está no produto CRT.

---

## 8. Testes automatizados executados (isolados)

Nenhuma DLL real, NativeHost real ou transação financeira.

| Arquivo | Cenário | Resultado | Lacuna vs T25 |
|---|---|---|---|
| `tests/tef/tef-destaxa-cancelamento-prematuro-crt.test.js` | Não dispara `finaliza(9)` em ACTION_REQUIRED; aprovação pede `FINALIZE(0)` | **11/11 OK** | Cobre “não cancelar cedo”; **não** cobre hold + `9` pós-`00` |
| `tests/tef/tef-destaxa-51-45-recuperacao-protocolar-tx3.test.js` | TX3: `FINALIZE(9)` bloqueado | **12/12 OK** | Recovery ≠ T25 |
| `tests/tef/tef-14-prevalidacao-ambiente.test.js` | Ambiente / UNKNOWN sem FINALIZE(9) | **14/14 OK** | Pré-CRT / timeout; não T25 |
| `tests/tef/tef-destaxa-51-24-auditoria-fluxo.test.js` | Contrato 0/9; hashes/adapters | **Parcial** — falhas por drift (hash TefManager, asserts de fonte desatualizados; item 13 espera ausência de `finalizarTransacaoDestaxa(FINALIZACAO_CANCELAR)` no ciclo, mas o ciclo **já** contém cancelar para PIX abort) | Não prova T25; evidência de evolução do código vs snapshot do teste |
| `tests/tef/tef-17-cancelamento-destaxa.test.js` | EST ≠ `finaliza(9)`; política segura | **Parcial** — falhou em asserção TefManager (`cancelConfirmed`/`false` → `undefined`) por config cripto de teste | Reforça separação EST vs `9`; **não** cobre desistência pós-comprovante CRT |

**Lacuna de cobertura explícita:** não há teste automatizado que simule `00` → hold operador → `finaliza(9)` → venda não concluída → sem impressão.

---

## 9. Bloqueadores e ressalvas

### Bloqueadores (impedem homologação T25)

1. **`destaxaCrtCicloOrquestracao.js` — auto `FINALIZACAO_CONFIRMAR` após `00`**  
   - Comportamento: confirma financeiramente antes de devolver ao PDV.  
   - Risco: ao “desistir”, a operação correta deixa de ser não confirmação e passa a exigir **estorno/EST** (Teste 09) — fora do enunciado do 25.

2. **`frontend/pdv/js/pdv.js` — ausência de UI/fluxo de desistência pós-comprovante**  
   - Sem mensagem “Transação Aprovada — aguardando confirmação”, sem ação de não confirmação, sem exibição do retorno do desfazimento.

3. **Impressão contínua pós-TEF** (`impressaoContinuaTefDanfe.js` + armamento em `pdv.js`)  
   - Em não fiscal, imprime vias assim que o TEF retorna aprovado — conflita com “receber comprovante sem imprimir”.

4. **Estado comercial**  
   - Tratamento de sucesso completo permite `confirmar-tef` / fiscal após o ciclo — conclusão indevida sob a ótica do T25.

### Ressalvas (não mudam o veredito NÃO APTO)

- Contrato Destaxa `0`/`9` está claro e já espelhado em constantes/bridge.  
- Abort PIX com `finaliza(9)` **não** conta como evidência do Teste 25 de venda cartão.  
- Matriz 51.72 §25 já previa bloqueio; esta sprint **confirma** com inspeção atual.  
- Testes 51.24 / TEF-17 isolados com drift não invalidam o diagnóstico do ciclo CRT.

---

## 10. Evidências e referências de código

| Tema | Referência |
|---|---|
| Auto confirmação após `00` | `destaxaCrtCicloOrquestracao.js` ~1744–1793 |
| Constante `FINALIZACAO_CANCELAR = 9` | `destaxaConstantes.js` |
| Bridge `TX_FINALIZE` + `{ confirmacao }` | `DestaxaHostBridge.js` ~264–279 |
| Abort PIX usa `9` (outro cenário) | `destaxaCrtCicloOrquestracao.js` ~435–441 |
| PDV APROVADO + armamento impressão | `pdv.js` ~2823–2864 |
| Flush imediato não fiscal | `impressaoContinuaTefDanfe.js` ~110–145 |
| `limparSessao` sem caller T25 | `impressaoContinuaTefDanfe.js` ~292–298 |
| TEF-17: `finaliza(9)` ≠ EST | `DestaxaRealAdapter.cancelarPagamento` comentário ~2525–2529 |
| Matriz §25 Bloqueado | `SPRINT-51.72/MATRIZ-PRONTIDAO.md` ~324–338 |
| Contrato oficial 0/9 | `TEF-DESTAXA-51.24-RELATORIO.md` §4 |

---

## 11. Condição de encerramento

| Item | Status |
|---|---|
| Diagnóstico objetivo entregue | Sim |
| Código de produção alterado | **Não** |
| Teste 25 executado (venda/DLL/impressão) | **Não** |
| Veredito | **NÃO APTO** |
| Próximo passo autorizado por este relatório | Planejar implementação de hold pós-`00` + `finaliza(9)` + UI + bloqueio de impressão/conclusão; **nova** auditoria READY antes de homologação física |

---

*Fim do relatório T25-READY-01.*
