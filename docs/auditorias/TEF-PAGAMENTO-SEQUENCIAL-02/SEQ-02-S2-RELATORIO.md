# SEQ-02-S2 — Pagamentos eletrônicos parciais

**Data:** 2026-12-10  
**Sprint:** SEQ-02-S2 (autorizada no escopo do pedido)  
**Referência:** `docs/auditorias/TEF-PAGAMENTO-SEQUENCIAL-02/RELATORIO.md` + S1  
**Status:** AGUARDAR AUDITORIA DO TECH LEAD — **não iniciar S3**

---

## 1. Arquivos criados e alterados

### Criados

| Arquivo | Papel |
|---|---|
| `frontend/pdv/js/pdvPagamentoSequencialEletronico.js` | Orquestração parcial: 1× persistência + `processarPagamentoTEF` injetável |
| `tests/pdv/seq-02-s2-pagamento-eletronico-parcial.test.js` | 16 casos isolados S2 + regressão S1 |
| `docs/auditorias/TEF-PAGAMENTO-SEQUENCIAL-02/SEQ-02-S2-RELATORIO.md` | Este relatório |

### Alterados

| Arquivo | Mudança |
|---|---|
| `frontend/pdv/js/pdvPagamentoSequencial.js` | `AUTORIZAR_ELETRONICO`, `registrarEletronicoAprovado`, `vendaId` / persistências, `aguardandoConfirmacaoMultiTef`, `podeFinalizar` bloqueia se houver eletrônico |
| `frontend/pdv/js/pdv.js` | `executarEletronicoParcialSequencialPdv`, payload aguardando TEF, handoff S2; **não** chama `confirmarVendaComTefPdv` no multi |
| `frontend/pdv/index.html` | Script do orquestrador |
| `tests/pdv/seq-02-s1-pagamento-sequencial.test.js` | Expectativa S1 alinhada a `AUTORIZAR_ELETRONICO` (sem cobrança até orquestrar) |

**Não alterados:** `DestaxaRealAdapter`, CRT, TEF-28 ledger/gates/permits, `confirmarPagamentoTef`, MIDP, motor fiscal, schema/DB oficial.

---

## 2. Fluxo implementado

```
Flag ON + forma eletrônica + valor < total (ou restante com confirmados)
  → informarValor → AUTORIZAR_ELETRONICO (emCurso=true)
  → Orq.garantirVendaAguardando
       · se sem vendaId: persistirVendaAguardandoTefPdv UMA vez
       · senão: reutiliza vendaId
  → processarPagamentoTEF(tipo, valor, parcelas, { venda_id, novaOperacao })
       · prep TEF-28 / idempotência / CRT existentes (inalterados)
  → aprovado → registrarEletronicoAprovado (NSU, aut, idemp, tef_transacao_id)
  → recusa → registrarRecusa (saldo intacto)
  → inconclusivo → registrarInconclusivo (chave preservada; sem nova cobrança auto)
  → saldo 0 + eletrônico → AGUARDA S3 (podeFinalizar=false; sem confirmar-tef)

Unitário (valor = total, sem confirmados) → DELEGAR_UNITARIO → selecionarPagamentoPDV (legado)
Dinheiro-only quitado → finalizarComposicaoSequencialDinheiroPdv (S1)
Flag OFF → legado integral
```

---

## 3. Testes executados e resultados

```
node --test tests/pdv/seq-02-s1-pagamento-sequencial.test.js tests/pdv/seq-02-s2-pagamento-eletronico-parcial.test.js
```

| Suite | Resultado |
|---|---|
| S1 | 25 PASS |
| S2 eletrônico parcial | 14 PASS |
| S2 regressão S1 | 2 PASS |
| **Total** | **41 PASS / 0 FAIL** |

Cobertura dos itens obrigatórios:

| # | Caso | Status |
|---|---|---|
| 1 | Dois débitos mesma venda | PASS |
| 2 | Débito + PIX TEF | PASS |
| 3 | 1ª OK / 2ª recusada | PASS |
| 4 | 1ª OK / 2ª timeout | PASS |
| 5 | Preserva 1ª após falha 2ª | PASS |
| 6 | `novaOperacao` após aprovada | PASS |
| 7 | Reuso chave inconclusiva | PASS |
| 8 | Rearme TEF-28 via prep existente | PASS (contrato) |
| 9 | Mesma `venda_id` | PASS |
| 10 | Uma persistência | PASS |
| 11 | Sem confirmação multi-TEF | PASS |
| 12 | Saldo correto | PASS |
| 13 | Recusa sem reduzir saldo | PASS |
| 14 | Flag OFF legado | PASS |
| 15 | Regressão S1 | PASS |

---

## 4. Evidências de persistência e vínculo

- `garantirVendaAguardando`: segunda chamada não invoca `persistirVendaAguardandoTef` (`persistiuAgora=false`).
- Contador `persistenciasVenda` / `obterContagemPersistenciasVenda()` = 1 após N TEFs.
- Todas as `processarPagamentoTEF` recebem o mesmo `opcoes.venda_id`.
- Sessão: `definirVendaId` rejeita vínculo divergente.

---

## 5. Evidências de idempotência e recuperação

- Após confirmado: `novaOperacao: true` na próxima fatia (nova chave via `TefIdempotencia` existente).
- Inconclusivo: registra `idempotency_key`; recuperação passa a mesma chave com `novaOperacao: false`.
- Orquestrador **não** gera cobrança automática pós-timeout.

---

## 6. Falhas encontradas e correções

| Achado | Correção |
|---|---|
| S1 bloqueava eletrônico com `ELETRONICO_PARCIAL_BLOQUEADO` | Substituído por `AUTORIZAR_ELETRONICO` + orquestrador |
| Risco de finalizar multi no saldo zero | `podeFinalizar()` = false se `temEletronicoConfirmado`; UI informa S3 |
| Teste S2#15 spawn aninhado vazio no Windows | Regressão S1 inline (contratos + máquina) |
| `classificarRetornoTef` precedência timeout | Normalização explícita de `codigo` |

---

## 7. Limitações restantes (S3+)

1. **S3:** `confirmarPagamentoTef` / N `venda_pagamentos` / estoque / NFC-e para composição multi-TEF.  
2. PIX Mercado Pago parcial: S2 usa caminho TEF (`pix_tef`) no orquestrador.  
3. Homologação CE com TX real: fora desta sprint.  
4. Recuperação UI a partir de inconclusivo (botão “retomar mesma chave”): mecanismo de chave pronto; UX dedicada pode evoluir.

---

## 8. Confirmações explícitas

| Item | Confirmação |
|---|---|
| Transação TEF/PIX real | **Não executada** |
| NativeHost / DLL Destaxa | **Não iniciados** |
| SEFAZ | **Sem transmissão** |
| Migrations / banco oficial | **Sem alteração de schema** |
| Gates / permits / allowlist | **Intocados** |
| MIDP / motor fiscal | **Intocados** |
| Commit / push / reset | **Não realizados** |
| Confirmação multi-TEF final | **Não executada** (reserva S3) |
| Worktree pré-existente | **Preservada** |

---

## Critérios de aceite S2

| Critério | Status |
|---|---|
| Eletrônicos parciais nos testes isolados | OK |
| Mesma venda em todas as operações | OK |
| Persistência única | OK |
| Falhas não apagam confirmados | OK |
| Idempotência / recuperação | OK |
| Sem finalização multi-TEF indevida | OK |
| Flag OFF legado | OK |
| Regressão S1 | OK (41/41 com S2) |
| Documentação | OK |

**STATUS FINAL: AGUARDAR AUDITORIA DO TECH LEAD.**  
**S3 não iniciada.**
