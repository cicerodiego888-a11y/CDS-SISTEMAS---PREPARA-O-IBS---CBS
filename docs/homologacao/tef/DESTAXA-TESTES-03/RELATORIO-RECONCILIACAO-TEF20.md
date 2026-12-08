# DESTAXA-TESTES-03 — Reconciliação controlada da identidade TEF 20

**Data:** 2026-12-07  
**Tipo:** diagnóstico READ-ONLY (preparação de reconciliação)  
**Alvo:** `tef_transacoes.id = 20`  
**Escrita no banco:** **nenhuma** (inclui sem alterar id=20, venda, ledger)  
**Parecer financeiro proposto:** **INEXISTENT** → estado operacional terminal **`nao_realizada`**

Proibições respeitadas: sem cobrança/cancelamento/EST/FINALIZE; sem liberar Host/slots/leases/permits; fail-closed preservado; sem banco temporário.

---

## 1. Veredito

| Pergunta | Resposta |
| --- | --- |
| Houve autorização financeira Destaxa? | **Não há evidência** de NSU, TXID, autorização, vias ou retorno `00` |
| Houve comunicação DLL com sucesso financeiro? | **Não demonstrada**; Host observability na janela não registra `TX_START` ok ligado ao id 20; log V$Pague do dia **sem** linhas PIX/NSU/txid |
| O que é a TEF 20? | Linha **órfã de smoke/teste** (`codigo_transacao`/`idempotency_key` = **`smoke1`**), `pix_tef`, `pendente`, sem `venda_id` |
| Estado terminal correto (proposto) | **`nao_realizada`** com classificação financeira **`INEXISTENT`** (não confundir com cancelamento/estorno na adquirente) |
| Pode o PO autorizar escrita agora? | Só após aceite deste relatório; **esta sprint não escreve** |

---

## 2. Identidade 20 — rastreamento completo (readonly)

Fonte: `C:\ProgramData\MercantilFiscal\dados\mercadao.db` (`sqlite3.OPEN_READONLY`).

| Campo | Valor |
| --- | --- |
| `id` | **20** |
| `status` | **`pendente`** |
| `provedor` | `DESTAXA` |
| `tipo` | **`pix_tef`** |
| `valor` / `parcelas` | `1` / `1` |
| `venda_id` | **`null`** |
| `nsu` | **`null`** |
| `autorizacao` | **`null`** |
| `codigo_transacao` | **`smoke1`** |
| `idempotency_key` | **`smoke1`** |
| `codigo_resposta` / `mensagem_resposta` | `null` / `null` |
| `adquirente` / `bandeira` | `null` / `null` |
| `comprovante_cliente` / `_estabelecimento` | lengths **0** / **0** |
| `payload_retorno` | length **97**, formato cifrado (`iv:cipher…`); **não** descriptografado nesta sprint |
| `reversao_executada` | `0` |
| `data_hora` / `criado_em` / `atualizado_em` | todos **`2026-12-05 19:59:21`** (sem evolução posterior) |

### 2.1 Logs CDS da transação

| Fonte | Resultado |
| --- | --- |
| `tef_logs` WHERE `transacao_id = 20` | **0 linhas** |

Sem trilha de fases (START/CONTINUE/FINALIZE/erro operacional) no ledger de logs TEF.

### 2.2 Vizinhos (contexto, sem alteração)

| id | status | tipo | venda | NSU | auth | payload_len | via1_len |
| ---: | --- | --- | ---: | --- | --- | ---: | ---: |
| 15–16 | aprovado | débito | 87/96 | 2906/2915 | 211139 | ~16k | 1057 |
| 17 | nao_realizada | crédito | 97 | — | — | 5057 | 0 |
| 18 | aprovado | crédito | 102 | 2928 | 211139 | ~28k | 1057 |
| 19 | **erro** | pix_tef | **105** | — | — | 3905 | 0 |
| **20** | **pendente** | pix_tef | **—** | — | — | **97** | **0** |

TEF **19** é a tentativa PIX ligada à venda 105 (TEF-60). TEF **20** é registro **posterior** e **desconectado** de venda.

---

## 3. Correlação temporal / Destaxa / ledger / venda

### 3.1 Observability Native Host / TEF-28

Arquivo: `%LOCALAPPDATA%\CDS-SISTEMAS\logs\destaxa-nativehost-observability.jsonl`

Na janela **2026-12-05 ~19:50–20:17Z** (≈ `19:59:21` local da TEF 20):

- Sessões com operadores de **teste**: `teste-recuperacao-persistente`, `teste-permit-persistente`.
- Slot `TEF27-PIX` vinculado a **`vendaId: 9101`** (fixture de testes unitários — `tef-recovery-persistence.test.js`, etc.).
- Vários `tef28.permit.consumido` com **`tefTransacaoId: null`**, `modalidade: pix`, `valorCentavos: 100`.
- **Nenhum** evento com `tefTransacaoId: 20` ou `transactionId: "20"`.
- `vendaId: 9101` **não existe** em `vendas` do banco oficial (consulta readonly → ausente).

Interpretação: atividade de **harness/persistência de ledger de teste** na mesma tarde; consumo de permit **sem** amarrar TEF real 20.

### 3.2 Log V$Pague 2026-12-05

Arquivo arquivado `vspague-client-2026-12-05.0.gz` (descompactação readonly em `%TEMP%`).

Conteúdo útil: **apenas reinícios do Client** (08:05, 14:39, 22:51).  
Busca por `PIX` / `NSU` / `txid` / `iniciaTransacao` / retornos `00`/`99`: **sem ocorrências de transação financeira**.

### 3.3 Venda oficial

| Venda | Estado atual (readonly) | Ligação com TEF 20 |
| --- | --- | --- |
| 105 | `cancelada` (histórico TEF-19 / TEF-60) | **Não** ligada a id 20 (`venda_id` null) |
| 9101 | **inexistente** no DB oficial | Só aparece em testes/observability |

### 3.4 Ledger TEF-28 em disco

Arquivo padrão `destaxa-homologacao-tef28.json` sob `%LOCALAPPDATA%\CDS-SISTEMAS\tef\`: **ausente** (já em TESTES-02). Estado de slot **não** reconfirmável ao vivo; evidência de 05/12 fica no jsonl acima.

---

## 4. Autorização financeira / DLL — evidência ou ausência

| Critério de autorização real | TEF 20 | Evidência |
| --- | --- | --- |
| NSU | Ausente | coluna `nsu` null |
| Autorização / TXID | Ausente | `autorizacao` null; sem campo txid preenchido |
| Código resposta adquirente | Ausente | `codigo_resposta` null |
| Vias comprovante | Ausentes | lengths 0 |
| Payload operacional rico | Não | 97 bytes cifrados vs ~16–28k nas CRT aprovadas |
| Logs TEF | Ausentes | 0 rows em `tef_logs` |
| Log V$Pague do dia | Sem TX | archive 05/12 só boot |
| Host `TX_START` ok para id 20 | Não encontrado | observability sem vínculo |
| Identificadores | **`smoke1`** | marca explícita de smoke/teste |

**Conclusão:** ausência documentada de autorização financeira e de ciclo DLL bem-sucedido para a identidade 20.  
(Não se afirma “DLL nunca foi tocada em absoluto no SO”; afirma-se que **não há prova** de autorização Destaxa atrelada a este id.)

---

## 5. Estado terminal proposto

| Dimensão | Valor proposto | Justificativa |
| --- | --- | --- |
| Status operacional CDS | **`nao_realizada`** | Padrão INEXISTENT já usado (ex. TEF-51.27 / TEF-54): operação **não** existiu na adquirente |
| Estado financeiro | **`INEXISTENT`** | Sem NSU/auth/vias; não é `CONFIRMED_SUCCESS` / `CANCELLED` / estorno |
| O que **não** é | `aprovado`, `cancelado` via EST, `erro` com TX parcial comprovada | Faltam provas de tentativa financeira real; `smoke1` + órfão |
| Efeito no Host após (futura) escrita autorizada | Sai de `listarTransacoesPendentes` → deixa de alimentar `blockedIdentities` → desbloqueia `TX_START` no ramo fail-closed | Contrato TESTES-02 |

**Lacuna residual (não bloqueia a classificação INEXISTENT):** conteúdo exato do `payload_retorno` cifrado (97 B) **não** foi aberto nesta sprint (sem descriptografia). Mesmo se for envelope mínimo de criação, **não** há NSU/auth/vias em colunas canônicas — insuficiente para alegar cobrança.

---

## 6. Procedimento mínimo de reconciliação (NÃO executar agora)

Aguardando **autorização explícita do PO**. Manter fail-closed até a escrita administrativa.

### 6.1 Pré-condições

1. PO confirma: TEF 20 = smoke/órfã **sem** cobrança Destaxa a preservar.  
2. Confirmar de novo (readonly) imediatamente antes da escrita: `nsu`/`autorizacao` ainda null; sem vias; status ainda `pendente`.  
3. **Não** iniciar Host/DLL/Client para “testar” a 20.  
4. **Não** EST / FINALIZE / nova PIX / débito / crédito.  
5. Gate financeiro permanece OFF; sem emissão de permits.

### 6.2 Passos (sprint futura autorizada)

1. Sprint dedicada tipo **reconciliação administrativa INEXISTENT** para **id=20** (o serviço 51.27 está hardcoded para id=1 — **não** reutilizar às cegas; criar/adaptar com allowlist **só 20** + frase PO).  
2. Frase obrigatória sugerida (exemplo):  
   `CONFIRMO RECONCILIACAO INEXISTENT TEF20 SMOKE1 SEM NSU SEM AUTORIZACAO`  
3. Transição atômica: `pendente` → `nao_realizada`, gravar auditoria em `tef_logs` (`RECONCILIACAO_ADMINISTRATIVA_INEXISTENTE` ou tipo equivalente) com operador, observação, evidências deste relatório.  
4. **Não** alterar vendas; **não** tocar ledger TEF-28 salvo auditoria explícita se PO exigir.  
5. Pós-check readonly: `listarTransacoesPendentes` **não** retorna 20; bootstrap com `blockedIdentities` sem `"20"`.  
6. Só então autorizar pré-check Host (TESTES-02 §5) para novas cobranças.

### 6.3 Se o PO discordar da classificação

Se houver suspeita de PIX pago na adquirente: **parar**; obter extrato/NSU Destaxa **antes** de qualquer `nao_realizada`. Com as evidências atuais do CDS/V$Pague, essa hipótese **não** está sustentada.

---

## 7. Critérios de aceite

| Critério | Status |
| --- | --- |
| Identidade 20 completamente rastreada | **Atendido** (§2–3) |
| Evidência de autorização ou ausência | **Atendido** — **ausência** documentada (§4) |
| Estado financeiro proposto e justificado | **Atendido** — `INEXISTENT` / `nao_realizada` (§5) |
| Procedimento de reconciliação | **Atendido** (§6) — sem execução |
| Nenhuma escrita no banco | **Atendido** |

**Parar e aguardar autorização do Product Owner para qualquer alteração persistente.**

---

## 8. Referências

- `docs/homologacao/tef/DESTAXA-TESTES-02/RELATORIO-HOST-PINPAD.md`  
- `backend/services/tef/tefRepository.js` — `consultarPendentes` (`status='pendente'`)  
- `backend/services/tef/tefReconciliacaoAdministrativaInexistente.js` — padrão INEXISTENT (id=1 histórico)  
- `backend/services/tef/destaxa/DestaxaNativeHost.js` — bloqueio de `TX_START` com `blockedIdentities`  
- `%LOCALAPPDATA%\CDS-SISTEMAS\logs\destaxa-nativehost-observability.jsonl`  
- `C:\VBI\V$Pague\Client\logs\archived\vspague-client-2026-12-05.0.gz`  
- `tests/tef/tef-recovery-persistence.test.js` — operadores/`venda_id` 9101  
