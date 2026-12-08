# DESTAXA-PIX-02 — Consolidação do contrato PIX Destaxa

**Data:** 2026-12-08  
**Modo:** documental + conferência de código (sem Host/DLL/PinPad/permit/cobrança/estorno)  
**Gate / allowlist / débito / crédito / banco:** **não** alterados

---

## Veredito

| Item | Estado |
| --- | --- |
| D-06 | **ABERTO** — resposta oficial **não localizada**; **não** marcada RESPONDIDO |
| Fluxo PIX no código (99 → 00 → persistir → FINALIZE) | **CONFERIDO** |
| Recuperação de pendência | **CONFERIDO** (bloqueia nova cobrança) |
| Timeout | **CONFERIDO** (TIMEOUT/UNKNOWN; sem aprovação; sem retry `TX_START`) |
| Estorno | **DOCUMENTADO** (cartão `EST`; PIX ≠ `EST` no CDS TEF-28) |
| Prontidão pré-check 1º PIX real | **PARCIAL** — código ok; contrato D-06 e permit/PO ainda faltam |

---

## 1. Atualizar D-06

| Campo | Valor |
| --- | --- |
| Situação na matriz 51.71 | **ABERTO** (inalterada) |
| Resposta original preservada | **Não** — artefato ausente |
| Evidência desta busca | `EVIDENCIA-D06-BUSCA.json` |

**Regra aplicada:** não inventar texto Destaxa. Sem anexo/protocolo, D-06 **não** pode ir para RESPONDIDO.

**Ação PO:** colar/anexar a resposta oficial em `DESTAXA-PIX-02/` (ex.: `RESPOSTA-DESTAXA-D06.md` + print/PDF). Só então atualizar a matriz com ressalvas literais.

---

## 2. Fluxo documentado × código (conferido)

| Etapa | Código | Resultado |
| --- | --- | --- |
| `TX_START` `operacao=PIX` | `DestaxaRealAdapter` → `buildPixInput` (`transacao_valor`) → `executarCicloCrt` / bridge | OK |
| `99` + QR | `extrairQrPixDaAcao` / `ehExibicaoQrPix`; ack `displayAck` (`pix_qr_ack`); **99 ≠ aprovação** | OK |
| `TX_CONTINUE` | loop no orquestrador; `continuarPagamento` (sem novo `TX_START`) | OK |
| `00` NSU + TXID | `transacao_autorizacao` → txid; evidências 00 | OK |
| Persistência antes de `TX_FINALIZE(0)` | `_persistirEvidenciasRetorno00` + `validarEvidenciasPixParaFinalize` (NSU **e** TXID) | OK |

Fontes locais de contrato (não substituem D-06): RTF §3 / docs/06 citados em `SPRINT-51.70` e comentários do código.

---

## 3. Recuperação de pendência (após reinício / A1 / UNKNOWN)

| Comportamento exigido | Implementação | OK? |
| --- | --- | --- |
| Não iniciar nova cobrança | `DestaxaNativeHost._autorizarOperacaoTransacional`: se `blockedIdentities.size > 0` → `TX_START` recusado | Sim |
| Não converter pendência em aprovação | `financialState` UNKNOWN / A1 → inconclusivo/`BLOCKED`; sem `sucesso` por default | Sim |
| Não descartar identidade | mapa `blockedIdentities` no bootstrap; `transactionId` preservado | Sim |
| Bloquear até tratamento seguro | estado bootstrap `BLOCKED`; CONTINUE/FINALIZE da id bloqueada → `HOST_RECONCILIATION_PENDING` | Sim |

Código-chave: `DestaxaNativeHost.js` (`_autorizarOperacaoTransacional`, `_registrarBloqueioSeInconclusivo`).

---

## 4. Timeout

| Regra | Estado no CDS |
| --- | --- |
| Código Destaxa `08` / aborto por tempo (ex. resposta `78` + mensagem) | `CLASSIFICACAO_CODIGO.TIMEOUT`, `timeoutAbortClient: true` (`destaxaProtocolo.js`) |
| Aprovação presumida | **Não** |
| Retry automático de `TX_START` | **Não** (`retryAllowed: false`; header do orquestrador) |
| Semântica | Timeout → **inconclusivo / TIMEOUT**, não sucesso; distinto de `finaliza(9)` e de EST comercial (`Timeout ≠ cancelamento` no sentido de estorno confirmado) |
| Label “cancelamento por expiração” | **Pendente do texto D-06** — docs locais dizem que o Client pode cancelar a coleta por `timeout`; o CDS **não** afirma estorno/aprovação só por expirar |

Nenhuma alteração de código nesta sprint (sem inventar semântica Destaxa ausente).

---

## 5. Estorno — funções e parâmetros (sem execução)

### Cartão — operação DLL `EST`

| Item | Valor |
| --- | --- |
| Funções CDS | `destaxaEstContrato.js`, `destaxaEstCicloOrquestracao.js`, `destaxaEstPdvService.iniciarEstornoPdv` / homologação TEF-28 |
| Entrada DLL (fluxo rápido) | `transacao_data`, `transacao_nsu`, `transacao_valor` |
| Alternativa | coleta `99` dos mesmos campos |
| Fechamento | `00` + `finalizaTransacaoDestaxa(0)` |
| Gate | `estornoComercialHabilitadoNoCds = false` (execução real bloqueada) |
| Pendência documental | **D-02 / D-03** ainda abertos (formato data / vigência entrada) |

### PIX — não usa `EST` Destaxa no TEF-28 CDS

| Item | Valor |
| --- | --- |
| Slot | `TEF27-PIX` — `proibeChamarEstDestaxa: true` (`destaxaHomologacaoTef27Permit.js`) |
| Função | `iniciarDevolucaoPixHomologacaoTef28` — consome permit `DEVOLUCAO_PIX`; **não** chama DLL EST |
| RTF local | exemplo de “cancelamento do PIX” no fluxo EST genérico (data/NSU/valor) — **sem** confirmação D-06 de que esse é o caminho oficial na 1.83 |
| `finaliza(9)` | aborta corrente; **não** é estorno comercial |

---

## 6. Prontidão para o pré-check do 1º PIX real

| Pré-requisito | Estado |
| --- | --- |
| Software ciclo PIX | Pronto (conferido) |
| Client / `.conf` (PIX-01) | Presentes na última checagem RO |
| D-06 RESPONDIDO + evidência | **Falta** |
| Permit TEF-28 PIX ISSUED + PO | **Falta** (não emitir nesta sprint) |
| Host/PinPad pré-check ao vivo | Ainda não autorizado nesta sprint |

**Conclusão:** pré-check operacional pode ser planejado, mas **não** está liberado até anexar D-06 e autorização PO/permit. Débito/crédito permanecem intactos.

---

## Artefatos

- `RELATORIO.md` (este)
- `EVIDENCIA-D06-BUSCA.json`

**Não feito (de propósito):** Host, permit, gate, cobrança, estorno real, commit/push, alteração de matriz D-06 para RESPONDIDO.
