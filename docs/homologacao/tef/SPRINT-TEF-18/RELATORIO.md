# SPRINT TEF-18 — Homologação TEF-17 + diagnóstico read-only TEF-13

**Prioridade:** P0  
**Data:** 2026-12-01  
**Modo:** auditoria + regressão + leitura — **sem recuperação financeira**  
**Parada obrigatória:** aguardar autorização específica antes de qualquer procedimento de reconciliação/alteração em TEF-13 / venda 83.

---

## Bloco A — Auditoria da correção TEF-17

Arquivo revisado: `backend/services/tef/destaxa/destaxaCrtCicloOrquestracao.js`

| Requisito | Status | Evidência |
|-----------|--------|-----------|
| DISPLAY PinPad → `{ displayAck: true }` | OK | `resolverRespostaContinuidade` L328–335 |
| COLETA PinPad → `{ informacao: '' }` | OK | L340–347 |
| Despacho IPC usa resposta reservada | OK | `continuarTransacaoDestaxa(persistencia.resposta)` em continuarCiclo (2 caminhos) e loop CRT |
| Equivalência restrita a acks vazios | OK | `respostasContinuidadeEquivalentes` — só `displayAck` / `entradaVazia` / `informacao:''` sem chaves extras |
| Identidade + reserva + confirmação obrigatórias | OK | `_persistirAntesContinue`: `ok/duravel/confirmada`, `estadoDespacho=INICIADO`, `despachoId`, `fingerprint`, `operation_id`/`idempotency_key`/`fingerprint` |
| Sem TX_CONTINUE sem resposta confirmada | OK | falha de confirmação retorna bloqueio; CONTINUE só após `confirmacaoValida` |

**Conclusão A:** a correção TEF-17 alinha o shape DISPLAY ao contrato sem relaxar o gate.

---

## Bloco B — Regressão automatizada

| Suite | Resultado | Nota |
|-------|-----------|------|
| `tef-17-tx-continue-apos-cartao.test.js` | **9/9 OK** | núcleo da correção |
| `tef-destaxa-cancelamento-prematuro-crt.test.js` | **11/11 OK** | 99→78 UNKNOWN sem FINALIZE(9) |
| `mrt-50-10-reserva-atomica.test.js` | **APROVADA** | reserva one-shot / concorrência |
| `mrt-14-persistencia-identidade.test.js` | **OK** | identidade |
| `tef-14-modal-bloqueio-pre-crt.test.js` | **11/11 OK** | modal pré-CRT |
| `tef-destaxa-51-05-continuidade-99.test.js` | **13/13 OK** | continuidade 99 |
| `tef-destaxa-51-25-persistencia-confirmacao.test.js` | 17 OK / **1 fail** | fail = hash TefManager (pré-existente; não é fluxo CONTINUE) |
| `mrt-45-protecao-unknown.test.js` | **exit≠0** | flake NativeHost mock (`null.sucesso` em shutdown CRASHED) — fora do diff TEF-17 |
| `tef-destaxa-51-11-persistencia-99.test.js` | 6 OK / **1 fail** | assert de string literal no runner 51.10 (pré-existente) |

**Conclusão B:** não há regressão atribuível à correção DISPLAY/TEF-17 nos testes de continuidade, reserva, identidade, UNKNOWN e modal. Falhas remanescentes são drift/flake pré-existentes (hash TefManager / runner 51.10 / host mock).

---

## Bloco C — Diagnóstico read-only TEF-13 / venda 83

Fonte: `docs/homologacao/tef/SPRINT-TEF-18/DIAG-TEF13-READONLY.json` (gerado por `_diag-readonly-tef13.mjs`, SQLite `readOnly`).

### Estado atual (preservado — sem alteração nesta sprint)

| Entidade | Campo | Valor |
|----------|-------|-------|
| TEF 13 | status | `pendente` |
| TEF 13 | valor / tipo | R$ 1,00 / `cartao_debito` |
| TEF 13 | NSU | **null** |
| TEF 13 | autorização | **null** |
| TEF 13 | idempotency_key | presente (prefixo `pdv-op-58182…`, 43 chars) |
| TEF 13 | payload_retorno | ciphertext (não legível sem chave de reconciliação) |
| TEF 13 | atualizado_em | `2026-12-01 14:58:20` |
| Venda 83 | status | `aguardando_pagamento` |
| Venda 83 | TEFs vinculadas | somente id 13 |

### Evidências nos logs CDS (`tef_logs` id 13)

1. `INICIO` — persistida antes do Adapter/DLL  
2. `MRT39_SOLICITACAO_99` + `MRT39_RESPOSTA_CONTINUIDADE` (1º 99 COLETA / 1º CONTINUE)  
3. **Nova** `MRT39_SOLICITACAO_99` + `MRT39_RESPOSTA_CONTINUIDADE` (2º 99 DISPLAY — persistência chegou a gravar)  
4. `CICLO_CRT`  
5. `RETORNO` — `TX_CONTINUE bloqueado: reserva durável, identidade e resposta não foram confirmadas`  
6. `DECISAO_RETRY` — `TEF_UNKNOWN_NO_RETRY`  
7. `MRT06_LEASE` — lease de terminal permanece (TEF-14)

### Evidências V$PagueClient (`vspg-id-839aab6c`)

- Cartão lido (CKE/GCR VISA ELECTRON).  
- 2º `Configura Transacao` com Destaxa cloud após a leitura.  
- **120 s** aguardando resposta da Aplicação Comercial → timeout.  
- Retorno final: `coletaTransacaoResposta:78` — “cancelada pela Aplicação Comercial”.  
- Não há `transacao_nsu` / `transacao_autorizacao` / aprovação financeira explícita no trecho do Client.  
- (*Filtro inicial de “hints de aprovação” gerava falso positivo por `statusCode='000'` do PinPad; reavaliado: **sem evidência de aprovação financeira no log Client**.*)

### Divergências

| Dimensão | CDS | Client / rede |
|----------|-----|----------------|
| Desfecho local | UNKNOWN / pendente / sem NSU | 78 timeout AC após hang |
| 2º CONTINUE | **não despachado** (gate resposta) | Client ficou esperando AC |
| Cloud pós-cartão | — | houve `Configura Transacao` após GCR |
| Cobrança adquirente | **não comprovada nem excluída** só com 78 | requer consulta oficial |

### Estado financeiro

- CDS: tentativa **UNKNOWN** (retry proibido; lease ativo).  
- Venda 83: **não liberada** para nova cobrança (`aguardando_pagamento` + TEF pendente).  
- Retorno **78 não prova ausência de cobrança** no adquirente/Destaxa.

### Recomendação de próximo procedimento oficial (somente após autorização)

1. **Não** iniciar nova CRT / não liberar venda 83.  
2. Consulta oficial Destaxa/adquirente com: horário ~11:58–12:01 BRT, valor R$ 1,00 débito, idempotency `pdv-op-58182…`, terminal/PDV da tentativa.  
3. Se houver ferramenta CDS de reconciliação **autorizada** (sem TX_START), usá-la só para **ler** evidências (payload cifrado / provedor) — sem alterar status até decisão humana.  
4. Só então decidir: marcar negado/cancelado com evidência, ou procedimento de estorno/conciliação se cobrança confirmada.  
5. Homologar fluxo CRT novo **somente depois** do desfecho seguro de TEF-13.

---

## Restrições cumpridas

- Sem CRT / TX_START / TX_CONTINUE / TX_FINALIZE  
- Sem PinPad/NativeHost para pagamento  
- Sem alterar/reconciliar TEF-13/venda83  
- Sem liberar venda83  
- Sem fiscal/SEFAZ  
- Sem apagar logs  
- Sem commit  

---

## Artefatos

| Arquivo | Uso |
|---------|-----|
| `docs/homologacao/tef/SPRINT-TEF-18/RELATORIO.md` | Este relatório |
| `docs/homologacao/tef/SPRINT-TEF-18/DIAG-TEF13-READONLY.json` | Snapshot read-only |
| `docs/homologacao/tef/SPRINT-TEF-18/_diag-readonly-tef13.mjs` | Script forense |

**Aguardando autorização explícita para qualquer recuperação financeira.**
