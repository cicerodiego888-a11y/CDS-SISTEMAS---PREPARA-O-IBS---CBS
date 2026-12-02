# SPRINT TEF-17 — Bloqueio TX_CONTINUE após leitura do cartão

**Prioridade:** P0  
**Data:** 2026-12-01  
**Escopo:** forense + causa raiz + correção cirúrgica (sem enfraquecer o gate TX_CONTINUE)  
**Transação preservada:** TEF `id=13` / venda `id=83` (sem reconciliação, sem nova cobrança)

---

## Bloco A — Auditoria forense (TEF 13 × V$Pague)

Correlação por horário (CDS UTC / V$Pague BRT = UTC−3) e `transactionId=13` / `vspg-id-839aab6c`.

| # | Horário | Fonte | Evento |
|---|---------|-------|--------|
| 1 | 14:58:05.343Z / 11:58:05 | CDS + V$Pague | `TX_START` CRT débito R$ 1,00 (venda 83) |
| 2 | 14:58:10.579Z / 11:58:10.546 | CDS + V$Pague | Retorno **99 COLETA** — `transacao_cartao_numero` / “Aguarde … cartão no PIN-Pad” |
| 3 | 14:58:10.584–.674Z | CDS | `pinpad_ack_vazio` + **1º TX_CONTINUE** (`informacao=''`) — persistência OK |
| 4 | 11:58:11–18 | V$Pague | CKE/GCR — **cartão lido** (VISA ELECTRON BIN 496068); PinPad “Processando …” |
| 5 | 14:58:20.777Z | CDS | 1º CONTINUE retorna **99 DISPLAY** (após ~10 s, cartão já lido) |
| 6 | 14:58:20.781Z | CDS | `pinpad_ack_vazio` tipado **DISPLAY** — **sem** evento `continuidade.tx_continue` seguinte |
| 7 | 14:58:20 (CDS UI) | PDV | `Resultado TEF inconclusivo` + `TX_CONTINUE bloqueado: reserva durável, identidade e resposta não foram confirmadas` → **UNKNOWN** |
| 8 | 12:00:20–29 | V$Pague | ~2 min depois: erro de janela → “RETIRE O CARTAO” → **78** “cancelada pela Aplicação Comercial” |
| 9 | pós-bloqueio | CDS | **Não** há TX_CONTINUE/FINALIZE tardio; Client encerrou sozinho com 78 |

### Respostas às perguntas do Bloco A

1. **TX_START:** enviado; retorno **99** COLETA (cartão).  
2. **99:** sim — 1º COLETA; 2º DISPLAY após leitura.  
3. **Cartão lido:** sim — CKE + GCR “Cartão lido com sucesso” (~11:58:18).  
4. **CDS persistiu antes do 2º CONTINUE?** A confirmação pré-CONTINUE falhou no deep-equal da **resposta** (ver Bloco B). O 2º CONTINUE **não** foi despachado.  
5. **Requisito que falhou:** **resposta** (formato confirmado ≠ formato reservado/persistido). Reserva e identidade do 1º passo estavam ok; o bloqueio genérico mascara a divergência de shape.  
6. **Modal:** não alterou identidade nem ordenação dos eventos CRT.  
7. **SSE:** sem evidência de perda/associação incorreta no ciclo 13; o ciclo parou no gate de persistência.  
8. **Resposta tardia do Client:** sim — após o bloqueio CDS, V$Pague ainda processou ~2 min e devolveu 78; CDS não reabriu CONTINUE.

---

## Bloco B — Causa raiz

**Causa comprovada:** divergência de shape da resposta de continuidade para **DISPLAY** tratado como PinPad.

1. `resolverRespostaContinuidade` emitia `{ informacao: '' }` (`origem=pinpad_ack_vazio`) para DISPLAY com mensagem/chave de cartão.  
2. `validarRespostaOperador` / `validarContinuidadeCompleta` **sempre** normalizam DISPLAY para `{ displayAck: true }`.  
3. `_persistirRespostaContinuidade` gravava/reservava `displayAck`.  
4. `_persistirAntesContinue` exigia `isDeepStrictEqual(resultado.resposta, resposta)` → **falha**.  
5. Mensagem genérica: *“reserva durável, identidade e resposta não foram confirmadas”* — o item que falhou foi a **confirmação da resposta**.  
6. PinPad já tinha o cartão e aguardava o próximo CONTINUE; CDS abortou em UNKNOWN sem FINALIZE(9) e sem retry (comportamento correto do gate).  
7. Client timeout → 78 “cancelada pela Aplicação Comercial”.

**Não é:** perda de identidade da TEF 13; falha isolada de reserva no 1º CONTINUE; regressão do modal; falha primária Destaxa/V$Pague na leitura do cartão; SSE.

**O bloqueio TX_CONTINUE em si está correto** e foi preservado.

---

## Bloco C — Correção (sem enfraquecer o gate)

### Mudanças

Arquivo: `backend/services/tef/destaxa/destaxaCrtCicloOrquestracao.js`

1. DISPLAY (incl. PinPad por mensagem) resolve para **`{ displayAck: true }`**, alinhado ao contrato — DLL continua com entrada vazia.  
2. COLETA PinPad permanece `{ informacao: '' }`.  
3. `respostasContinuidadeEquivalentes` — equivalência estreita só entre acks vazios (`displayAck` / `entradaVazia` / `informacao:''`), **sem** liberar identidade/reserva incompletas.  
4. Despacho IPC usa **`persistencia.resposta`** (reservada/confirmada), não o rascunho pré-contrato.

### Preservado

- Reserva durável one-shot  
- Identidade exata da transação  
- Confirmação da resposta  
- Proteção UNKNOWN  
- Proibição de retry automático  
- Ausência de FINALIZE(9) automático  

### Testes

`tests/tef/tef-17-tx-continue-apos-cartao.test.js` — **9/9 OK**

- 99 após solicitação de cartão (COLETA)  
- cartão/DISPLAY com resposta persistida (displayAck)  
- regressão deep-equal com persistência contratual  
- resposta ausente  
- identidade ausente  
- reserva não persistida  
- SSE/Client tardio sem reenviar CONTINUE  
- UNKNOWN sem nova cobrança / sem FINALIZE(9)  
- equivalência de ack vazio sem enfraquecer guards  

Regressão: `tef-destaxa-cancelamento-prematuro-crt.test.js` — 11/11 OK.

### Transação atual

Leitura somente (`_diag-readonly.mjs` / `diag-forense.json`):

- TEF **13** permanece `pendente`, venda **83** `aguardando_pagamento`  
- Nenhuma alteração/reconciliação/nova CRT nesta sprint  
- Logs não apagados  

### Arquivos

| Arquivo | Ação |
|---------|------|
| `backend/services/tef/destaxa/destaxaCrtCicloOrquestracao.js` | Correção |
| `tests/tef/tef-17-tx-continue-apos-cartao.test.js` | Novo |
| `docs/homologacao/tef/SPRINT-TEF-17/RELATORIO.md` | Este relatório |
| `docs/homologacao/tef/SPRINT-TEF-17/diag-forense.json` | Evidência readonly |
| `docs/homologacao/tef/SPRINT-TEF-17/_diag-readonly.mjs` | Script forense |

**Commit:** não realizado (restrito).  
**CRT/PinPad/NativeHost pagamento:** não executados nesta sprint.
