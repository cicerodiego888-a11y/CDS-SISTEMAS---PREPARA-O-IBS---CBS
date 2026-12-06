# TEF-27 — Liberação financeira restrita (scaffold desativado)

**Data:** 2026-12-01  
**Modo:** auditoria + proposta + scaffold OFF  
**Liberação operacional:** `LIBERACAO_OPERACIONAL_ATIVA=false`  
**Restrições:** sem CRT/EST/PIX real · sem NFC-e/SEFAZ · sem TEF-14/venda 86 · sem banco oficial · sem commit · sem `DESTAXA_REAL_TRANSACTION_ENABLED` global

---

## Veredito

**PLANO DE LIBERAÇÃO RESTRITA DOCUMENTADO E AVALIÁVEL — OPERACIONAL DESATIVADO.**  
Nenhuma operação financeira real foi autorizada ou executada. Proteções TEF-26 preservadas. Gates globais não ligados por este módulo.

---

## 1. Auditoria do gate atual

| Gate / mecanismo | Estado atual | Observação |
|------------------|--------------|------------|
| `DESTAXA_REAL_TRANSACTION_ENABLED` | OFF por padrão (`transacaoRealHabilitada()`) | Gate env global; TEF-27 **não** liga |
| `OPERACOES_REAIS_PERMITIDAS` | `['CRT']` | EST não está na lista global de reais |
| `estornoComercialHabilitadoNoCds` | `false` (congelado TEF-26) | EST PDV bloqueado; contorno recusado |
| One-shot `destaxaAutorizacaoExcepcional` | CRT débito R$1,00, ledger local | Base existente; hoje só débito |
| Política homologação débito | Restringe modalidade | Crédito exige extensão tipada |
| PIX | Canal separado | Sem EST Destaxa de cartão |
| Confirmação EST | `00` + `finalizaTransacaoDestaxa(0)=00` | TEF-24/25; `CANCELAMENTO OK` isolado ≠ confirmação |
| TEF-23 | Cancelamento comercial bloqueado sem EST | Mantido |
| NFC-e / SEFAZ | Manual pelo operador no PDV | Nenhum auto-cancelamento fiscal |

**Autorização:** parâmetros do cliente (`forcar_real`, override de flags) **não** contornam o gate (TEF-26 + TEF-27).

---

## 2. Proposta de liberação temporária e restrita

### Escopo (quando autorizado pelo operador)

| Slot | Modalidade | Pagamento | Estorno / devolução | Valor |
|------|------------|-----------|---------------------|-------|
| `TEF27-DEBITO` | cartão débito | CRT real | EST Destaxa real | R$ 1,00 |
| `TEF27-CREDITO` | cartão crédito | CRT real | EST Destaxa real | R$ 1,00 |
| `TEF27-PIX` | PIX | PIX real | Devolução PIX oficial (**sem** EST cartão) | R$ 1,00 |

- Total autorizado: **R$ 3,00** (3 × 100 centavos).  
- Cada venda nova no CDS PDV; NFC-e emitida/transmitida **manualmente**.  
- IDs proibidos: TEF **14**, venda **86**.  
- Confirmação manual obrigatória antes de cada fase (`PAGAMENTO` / `EST` / devolução PIX).

### Mecanismo proposto (ativação em sprint futura)

1. Estender one-shot (`destaxaAutorizacaoExcepcional`) para **3 permits tipados** (DEBITO/CREDITO/PIX), ledger local, anti-reuso.  
2. Consumir permit antes de CRT/PIX; EST consome vínculo à TEF aprovada do **mesmo** slot.  
3. PIX devolução: canal do provedor PIX — **nunca** `OPERACOES.EST` Destaxa.  
4. Preferir gate env **OFF** + permit; **não** habilitar `DESTAXA_REAL_TRANSACTION_ENABLED` global.  
5. Timeout / retorno inconsistente → bloquear novas tentativas e exigir reconciliação (TEF-21).  
6. **Não** cancelar fiscal automaticamente.

### Estado nesta sprint

`LIBERACAO_OPERACIONAL_ATIVA = false` → `permitidoExecutar` **sempre** `false`.  
Rotas só **inspecionam** e **avaliam**; não disparam DLL nem SEFAZ.

---

## 3. Arquivos alterados / criados

| Arquivo | Papel |
|---------|--------|
| `backend/services/tef/destaxa/destaxaHomologacaoTef27Permit.js` | **Novo** — plano, slots, avaliação, asserts (OFF) |
| `backend/rotas/tef.js` | `GET …/homologacao-tef27/status`, `POST …/homologacao-tef27/avaliar`; `tef27` em `/estorno/status` |
| `tests/tef/tef-27-liberacao-restrita-homologacao.test.js` | **Novo** — bloqueios + regressão EST |
| `docs/homologacao/tef/SPRINT-TEF-27/RELATORIO.md` | Este relatório |

**Não alterados:** banco oficial, TEF-14, venda 86, flag comercial EST, env global real.

---

## 4. Testes automatizados — caminhos não autorizados bloqueados

| Suite | Resultado |
|-------|-----------|
| `tef-27-liberacao-restrita-homologacao.test.js` | **10 ok** |
| TEF-26 | **20 ok** |
| TEF-25 | **9 ok** |
| TEF-24 ciclo + contrato | **14 + 13 ok** |
| TEF-23 | **9 ok** |
| TEF-21 | **8 ok** |

### Cobertura TEF-27

| Caso | Resultado |
|------|-----------|
| Liberação operacional OFF | `permitidoExecutar=false` |
| Contorno cliente (`forcar_real`, flags no body) | `TEF27_CONTORNO_CLIENTE_RECUSADO` |
| TEF-14 / venda 86 | `TEF27_TEF_PROIBIDA` / `TEF27_VENDA_PROIBIDA` |
| Valor ≠ R$ 1,00 | `TEF27_VALOR_FORA_DO_ESCOPO` |
| PIX + fase EST | `TEF27_PIX_SEM_EST_CARTAO` |
| `iniciarEstornoPdv({ modo:'real', forcar_real:true, tef:14 })` | `dll_chamada=false` (TEF-26) |
| Fonte módulo sem NativeHost/DLL/emitirNfce | Confirmado |

---

## 5. Confirmação explícita — DLL / SEFAZ

**Nenhuma DLL financeira Destaxa foi acionada nesta tarefa.**  
**Nenhuma comunicação com SEFAZ / emissão ou transmissão de NFC-e foi executada pelo código TEF-27.**  
**Nenhuma venda, CRT, EST, cobrança PIX ou devolução PIX foi realizada.**

Respostas de avaliação/status carregam `dll_chamada: false` e `sefaz_acionada: false`.  
Liberação operacional permanece **desativada** até revisão e autorização final do operador.

---

## Pendências (fora desta entrega)

- Autorização final do operador para ligar `LIBERACAO_OPERACIONAL_ATIVA` em sprint dedicada.  
- Implementação dos permits one-shot tipados (crédito + PIX) e wiring no orquestrador.  
- Execução operacional das 3 vendas reais de homologação (após GO).

**Veredito final:**  
**TEF-27 APROVADO COMO PREPARAÇÃO — LIBERAÇÃO OPERACIONAL OFF · GATES GLOBAIS INTACTOS · SEM EXECUÇÃO FINANCEIRA OU FISCAL**
