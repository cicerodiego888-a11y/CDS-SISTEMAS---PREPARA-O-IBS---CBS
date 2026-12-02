# TEF24-EST-IMPLEMENTAÇÃO — Ciclo EST mockado (Biblioteca Destaxa)

**Data:** 2026-12-01  
**Fontes:** `Biblioteca de Integração Destaxa.docx` (APIs pp.10–19; exemplos cancelamento pp.24–25), pacote 1.83, RTF §§4–5  
**Modo:** técnico + mocks — **sem EST real**, sem CRT, sem alterar TEF-14/venda 86, sem banco oficial, sem commit  
**Flag:** `estornoComercialHabilitadoNoCds=false`

---

## Resumo

Contrato EST alinhado à biblioteca oficial; orquestrador mockado `inicia → continua(99)* → 00 → finaliza(0)=00`.  
`CANCELAMENTO OK` com `99` **não** confirma. Timeout/`A0`/`A1`/EST anterior não resolvido **bloqueiam**. Prazo: **mesmo dia**.

---

## Arquivos alterados / criados

| Arquivo | Papel |
|---------|--------|
| `backend/services/tef/destaxa/destaxaEstContrato.js` | Contrato oficial, prazo mesmo dia, H-EST atualizados |
| `backend/services/tef/destaxa/destaxaEstCicloOrquestracao.js` | **Novo** — ciclo EST mockável |
| `backend/services/tef/destaxa/destaxaCancelamentoPolitica.js` | Campos oficiais + prazo; flag comercial **off** |
| `tests/tef/tef-24-est-implementacao-ciclo.test.js` | **Novo** — testes obrigatórios do ciclo |
| `tests/tef/tef-24-contrato-oficial-est.test.js` | Ajustado ao contrato atualizado |
| `docs/homologacao/tef/SPRINT-TEF-24/RELATORIO-EST-IMPLEMENTACAO.md` | Este relatório |

---

## Critérios H-EST

| ID | Contrato técnico | Pendência comercial |
|----|------------------|---------------------|
| H-EST-01 | **OK** — formatos `yyyy-MM-dd` / `dd/MM/yy` / `dd/MM/yyyy` | Preferência do estabelecimento em PinPad real |
| H-EST-02 | **OK** — data/NSU/valor em inicia ou coleta 99 | — |
| H-EST-03 | **OK** — 99 continua; 00+finaliza0 confirma; timeout/A0/A1 não | — |
| H-EST-04 | **OK** — exemplos Biblioteca 4 e 5 | Evidência física homologação |
| H-EST-05 | **OK** — autorização só trilha CDS | — |
| H-EST-06 | **Pendente** — flag comercial off | PO + Destaxa para habilitar execução real |
| H-EST-07 | **OK** — prazo mesmo dia | Exceção fora do dia, se Destaxa autorizar |

---

## Estados finais possíveis

| Estado | Quando |
|--------|--------|
| `NAO_SOLICITADO` | Bloqueio pré-ciclo (flag/payload/prazo/driver) |
| `ESTORNO_SOLICITADO` | `00` sem finaliza OK, ou finaliza ≠ `00` |
| `ESTORNO_CONFIRMADO` | `00` + `finaliza(0)=00` |
| `ESTORNO_RECUSADO` | Códigos 03/04/05/09/FF (e afins) |
| `ESTORNO_DESCONHECIDO_OU_TIMEOUT` | 08/F1/FE/A0/A1 / limite continue / EST anterior aberto |
| `ESTORNO_JA_REALIZADO` | Sinal de idempotência (mock/reconciliação) |
| `TRANSACAO_ORIGINAL_NAO_LOCALIZADA` | Sinal explícito (mock) |

`financialState=CANCELLED` **somente** com `cancelConfirmed=true`.

---

## Testes

| Suite | Resultado |
|-------|-----------|
| `tef-24-est-implementacao-ciclo.test.js` | **14 ok** |
| `tef-24-contrato-oficial-est.test.js` | **13 ok** |
| `tef-23-integridade-cancelamento-tef-aprovada.test.js` | **9 ok** |
| `tef-21-reconciliacao-inexistent.test.js` | **8 ok** |

Cenários cobertos: payload pré-informado; coleta interativa; vários 99; CANCELAMENTO OK≠conclusão; 00+finaliza confirma; finaliza falha; timeout+bloqueio retry; fora do dia; A0/A1; regressões.

---

## Pendências para homologação

1. Manter `estornoComercialHabilitadoNoCds=false` até PO/Destaxa.  
2. Evidência física PinPad/Client (fluxos 4 e 5).  
3. Wiring UI/PDV do ciclo (fora desta sprint mock).  
4. Persistência em `tef_transacoes` / payload estorno **após** liberação (sem tocar TEF-14 agora).  
5. Confirmar com Destaxa qualquer exceção ao prazo “mesmo dia”.

**Veredito:** implementação técnica EST **mockada e testada** · execução real **bloqueada** · **não homologar comercialmente nesta sprint**.
