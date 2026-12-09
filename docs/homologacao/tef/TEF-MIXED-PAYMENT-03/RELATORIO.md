# TEF-MIXED-PAYMENT-03 — Continuidade A→B e confirmações TEF

**Prioridade:** Alta  
**Depende de:** TEF-MIXED-PAYMENT-02 (preservada)  
**Restrições:** sem NativeHost/DLL, SEFAZ, cobrança real, permit/gate, migration, commit.

---

## Achados corrigidos (MIXED-01 A/B/C)

### A — Confirmações TEF duplicadas
**Causa:** `pedirLiberacaoGateHomologacao` e `pedirConfirmacaoOperador` abriam dois `window.confirm` na mesma cobrança.  
**Correção:** um único diálogo na liberação do gate; a 2ª função reutiliza essa decisão (`_liberacaoGateConfirmada`) e ainda envia `confirmacao_manual_operador: true` / `liberar_gate_homologacao` ao backend.  
**Arquivo:** `frontend/pdv/js/pdvTef28Homologacao.js`

### B — Título hardcoded “Preparando pagamento PIX...”
**Causa:** string fixa PIX independentemente da modalidade.  
**Correção:** `tituloPreparacaoModalidade` → DÉBITO / CRÉDITO / PIX. Fluxos Destaxa PIX específicos não foram alterados.  
**Arquivo:** `frontend/pdv/js/pdvTef28Homologacao.js`

### C — Retorno antecipado pulava Recebimento B
**Causa:** após `confirmar-tef`, o PDV finalizava a venda e fazia `return` antes de B; o backend gravava `status_pagamento = quitada` mesmo com `valor_nao_fiscal > 0`.  
**Correção:**
1. Backend (`VendaAguardandoTefService.confirmarPagamentoTef`): se `valor_nao_fiscal > 0` → `aguardando_nao_fiscal` (não quitada); NFC-e só quando quitada.
2. PDV (`continuarAposRecebimentoATefPdv`): após A, chama `iniciarFluxoPosVendaComNaoFiscal` → modal B → `POST .../pagamento-nao-fiscal`.
**Arquivos:** `backend/services/vendas/VendaAguardandoTefService.js`, `frontend/pdv/js/pdv.js`

---

## Estados

| Momento | status | status_pagamento |
|---------|--------|------------------|
| Pré-TEF | `aguardando_pagamento` | `aguardando_pagamento` |
| Pós A (com NF) | `concluida` | `aguardando_nao_fiscal` |
| Pós B | `concluida` | `quitada` |
| Pós A (só fiscal) | `concluida` | `quitada` |

Retomada idempotente: mesma TEF + `aguardando_nao_fiscal` → 200 sem nova cobrança.

---

## Testes

| Suite | Resultado |
|-------|-----------|
| `tests/tef/tef-mixed-payment-03-continuidade-ab.test.js` (A–L) | pass |
| MIXED-02 isolamento | pass |
| Fluxo A→B PDV | pass |
| TEF-28 rearme | pass |
| Confirmação TEF → NFC-e | pass |
| Idempotência pagamento NF | pass |

Cenário ref. R$ 2,99 = 1,00 + 1,99: `decidirFluxo` abre A+B; confirmar-tef não quita com NF pendente; PDV abre B automaticamente.

---

## Evidências de aceite

- Continuidade A→B: `continuarAposRecebimentoATefPdv` → `iniciarFluxoPosVendaComNaoFiscal`.
- Saldo pendente impede quitada: `statusPagamentoPosA = aguardando_nao_fiscal`.
- Uma confirmação manual: 2º `confirm` não dispara na mesma cobrança.
- Débito/crédito não mostram “Preparando pagamento PIX...”.

---

## Pendências adicionais no escopo

1. **Pagamento misto (várias formas no mesmo checkout):** o caminho `ehPagamentoMisto` agora também encaminha B via o mesmo helper; validar em homologação operacional se parcelas não-TEF do misto cobrem integralmente o NF.
2. **NFC-e após B:** emissão deslocada para `pagamento-nao-fiscal` quando há NF — alinhar expectativa de tempo de cupom fiscal na operação.
3. Achados MIXED-01 além de A/B/C (se houver) permanecem fora desta sprint.
4. Reinício do Electron necessário para carregar PDV/TEF-28 atualizados em runtime.
5. `tef-28-liberacao-restrita-homologacao` pode falhar com `LEDGER_NOT_FOUND` se o ledger TEF-28 não estiver inicializado no ambiente de teste (não introduzido por esta sprint; rearme unitário passou).
